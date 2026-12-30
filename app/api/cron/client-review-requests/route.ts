/* eslint-disable @typescript-eslint/no-explicit-any -- client_review_*
   tables are not in the generated Database types yet. */
// app/api/cron/client-review-requests — automatic satisfaction/review
// asks after contract completion / invoice paid. Same ask to EVERY
// client (no gating). Vercel Cron calls GET with
// Authorization: Bearer <CRON_SECRET>; fails closed without it.
// Parent: add to vercel.json crons, e.g.
//   { "path": "/api/cron/client-review-requests", "schedule": "0 15 * * *" }
//
// Each run scans recently completed contracts (status completed/closed
// or completion approved) and recently paid invoices, and creates the
// idempotent review request for any without one (one ask per contract;
// a paid invoice on a contract folds into that contract's ask).
// Lookback defaults to 14 days (REVIEW_REQUEST_LOOKBACK_DAYS) so the
// first run does not blast long-finished work — older clients can be
// asked manually from Client Reviews. Cap 50 asks per run.
import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { requestClientReview } from "@/lib/client-reviews/server";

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
      {
        error:
          "CRON_SECRET is not set in this environment — cron endpoint disabled",
      },
      { status: 503 }
    );
  }
  if (!authorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  let svc: any;
  try {
    svc = createServiceClient();
  } catch {
    return NextResponse.json(
      { error: "Server configuration missing" },
      { status: 500 }
    );
  }

  const lookbackDays = Math.min(
    90,
    Math.max(1, Number(process.env.REVIEW_REQUEST_LOOKBACK_DAYS) || 14)
  );
  const since = new Date(
    Date.now() - lookbackDays * 24 * 60 * 60 * 1000
  ).toISOString();

  const summary = {
    contractsScanned: 0,
    invoicesScanned: 0,
    created: 0,
    alreadyRequested: 0,
    skipped: 0,
    errors: 0,
  };
  const MAX_ASKS = 50;

  const { data: contracts, error: cErr } = await svc
    .from("contracts")
    .select("id,status,completion_status,updated_at")
    .or(
      "status.in.(completed,closed),completion_status.eq.approved"
    )
    .gte("updated_at", since)
    .order("updated_at", { ascending: false })
    .limit(200);
  if (cErr) {
    console.error("[cron client-review-requests] contracts:", cErr.message);
    return NextResponse.json(
      { error: "Failed to scan completed contracts" },
      { status: 500 }
    );
  }
  for (const c of contracts ?? []) {
    if (summary.created >= MAX_ASKS) break;
    summary.contractsScanned++;
    try {
      const r = await requestClientReview(svc, {
        contractId: c.id,
        trigger: "contract_completed",
      });
      if (r.created) summary.created++;
      else if (r.request) summary.alreadyRequested++;
      else summary.skipped++;
    } catch (e) {
      summary.errors++;
      console.error(
        "[cron client-review-requests] contract:",
        e instanceof Error ? e.message : e
      );
    }
  }

  const { data: invoices, error: iErr } = await svc
    .from("invoices")
    .select("id,status,paid_at")
    .eq("status", "paid")
    .gte("paid_at", since)
    .order("paid_at", { ascending: false })
    .limit(200);
  if (iErr) {
    console.error("[cron client-review-requests] invoices:", iErr.message);
    return NextResponse.json(
      { error: "Failed to scan paid invoices", summary },
      { status: 500 }
    );
  }
  for (const inv of invoices ?? []) {
    if (summary.created >= MAX_ASKS) break;
    summary.invoicesScanned++;
    try {
      const r = await requestClientReview(svc, {
        invoiceId: inv.id,
        trigger: "invoice_paid",
      });
      if (r.created) summary.created++;
      else if (r.request) summary.alreadyRequested++;
      else summary.skipped++;
    } catch (e) {
      summary.errors++;
      console.error(
        "[cron client-review-requests] invoice:",
        e instanceof Error ? e.message : e
      );
    }
  }

  return NextResponse.json({ ok: true, lookbackDays, summary });
}

export async function GET(req: NextRequest) {
  return run(req);
}
export async function POST(req: NextRequest) {
  return run(req);
}
