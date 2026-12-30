// app/api/cron/recurring-compliance/route.ts — Part B daily cron.
// Vercel Cron (vercel.json) calls GET with
// Authorization: Bearer <CRON_SECRET>; POST works too for manual
// triggering with the same secret. Fails closed exactly like
// /api/cron/invoice-reminders: no CRON_SECRET = 503, wrong = 401.
//
// Each run, in order (a failure in one step does not block the rest;
// the response reports each step):
//   1. Recurring billing: top up contract_invoice_schedule rows and
//      generate DRAFT invoices for due rows (auto-send only where an
//      admin enabled it). Idempotent — see lib/billing/generate.ts.
//   2. Contractor compliance expiry reminders (30/14/7/0 days) to
//      contractor + admins, deduped.
//   3. Company insurance/bonding expiry alerts (60/30/14/7/0) to
//      admins only, deduped.
// Escalating payment reminders stay on /api/cron/invoice-reminders.
import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import { createServiceClient } from "@/lib/supabase/service";
import { runRecurringGeneration } from "@/lib/billing/generate";
import { runComplianceReminders } from "@/lib/compliance/reminders";
import { runInsuranceAlerts } from "@/lib/insurance/alerts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const header = req.headers.get("authorization") ?? "";
  const presented = header.startsWith("Bearer ") ? header.slice(7) : "";
  const a = Buffer.from(presented);
  const b = Buffer.from(secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function run(req: NextRequest) {
  if (!process.env.CRON_SECRET) {
    return NextResponse.json(
      { error: "CRON_SECRET is not set in this environment — cron endpoint disabled" },
      { status: 503 }
    );
  }
  if (!authorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let svc: any;
  try {
    svc = createServiceClient();
  } catch {
    return NextResponse.json({ error: "Server configuration missing" }, { status: 500 });
  }

  const report: Record<string, unknown> = { ok: true };

  try {
    const gen = await runRecurringGeneration(svc);
    report.recurring = {
      configs: gen.configs,
      due: gen.due,
      generated: gen.results.filter((r) => r.outcome === "draft" || r.outcome === "auto_sent").length,
      autoSent: gen.results.filter((r) => r.outcome === "auto_sent").length,
      failed: gen.results.filter((r) => r.outcome === "failed").length,
    };
  } catch (e) {
    report.ok = false;
    report.recurring = { error: (e as Error).message };
    console.error("[cron recurring-compliance] recurring:", (e as Error).message);
  }

  try {
    report.compliance = await runComplianceReminders(svc);
  } catch (e) {
    report.ok = false;
    report.compliance = { error: (e as Error).message };
    console.error("[cron recurring-compliance] compliance:", (e as Error).message);
  }

  try {
    report.insurance = await runInsuranceAlerts(svc);
  } catch (e) {
    report.ok = false;
    report.insurance = { error: (e as Error).message };
    console.error("[cron recurring-compliance] insurance:", (e as Error).message);
  }

  return NextResponse.json(report, { status: report.ok ? 200 : 500 });
}

export async function GET(req: NextRequest) {
  return run(req);
}

export async function POST(req: NextRequest) {
  return run(req);
}
