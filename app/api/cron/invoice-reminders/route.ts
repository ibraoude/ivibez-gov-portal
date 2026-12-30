// app/api/cron/invoice-reminders/route.ts — overdue invoice reminders
// (migration 0017). Vercel Cron (vercel.json, daily) calls GET with
// Authorization: Bearer <CRON_SECRET>. Fails closed: no CRON_SECRET in
// env = 503, wrong secret = 401. POST works too for manual triggering
// with the same secret.
//
// Each run: (1) flip sent/viewed/partially_paid invoices past due_date
// to overdue; (2) escalating payment reminders (Part B,
// lib/billing/payment-reminders.ts): before due (-7/-3 days), on the
// due date, then after (+3/+7/+14/+30/+45/+60/+90) with escalating
// tone, rotated signed link, Email Log, deduped per stage in
// invoice_reminder_events. Manual reminders
// (POST /api/invoices/[id]/reminder) are separate; a manual reminder
// in the last 2 days suppresses the automatic one (due-today excepted).
import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import { createServiceClient } from "@/lib/supabase/service";
import { runPaymentReminders } from "@/lib/billing/payment-reminders";
import { recordCronRunFinish, recordCronRunStart } from "@/lib/monitoring";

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

  // Part C system health: record this run for the admin health page
  // (best-effort; missing cron_runs table never fails the job).
  const cronRunId = await recordCronRunStart(svc, "invoice-reminders");
  const today = new Date().toISOString().slice(0, 10);
  const { data: flipped, error: flipErr } = await svc
    .from("invoices")
    .update({ status: "overdue" })
    .in("status", ["sent", "viewed", "partially_paid"])
    .lt("due_date", today)
    .gt("balance_due_cents", 0)
    .select("id");
  if (flipErr) {
    await recordCronRunFinish(svc, cronRunId, "failed", {}, flipErr.message);
    console.error("[cron invoice-reminders] overdue flip:", flipErr.message);
    return NextResponse.json({ error: "Failed to mark overdue invoices" }, { status: 500 });
  }

  try {
    const reminders = await runPaymentReminders(svc);
    await recordCronRunFinish(svc, cronRunId, "success", {
      markedOverdue: flipped?.length ?? 0, ...reminders,
    });
    return NextResponse.json({
      ok: true,
      markedOverdue: flipped?.length ?? 0,
      ...reminders,
    });
  } catch (e) {
    await recordCronRunFinish(svc, cronRunId, "failed", {}, (e as Error).message);
    console.error("[cron invoice-reminders] reminders:", (e as Error).message);
    return NextResponse.json(
      { error: "Failed to send payment reminders", markedOverdue: flipped?.length ?? 0 },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  return run(req);
}

export async function POST(req: NextRequest) {
  return run(req);
}
