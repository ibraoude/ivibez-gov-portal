// app/api/cron/invoice-reminders/route.ts — overdue invoice reminders
// (migration 0017). Vercel Cron (vercel.json, daily) calls GET with
// Authorization: Bearer <CRON_SECRET>. Fails closed: no CRON_SECRET in
// env = 503, wrong secret = 401. POST works too for manual triggering
// with the same secret.
//
// Each run: (1) flip sent/viewed/partially_paid invoices past due_date
// to overdue; (2) email invoiceReminderEmail (rotated signed link,
// Email Log) for overdue invoices whose last reminder was >= 7 days ago
// (or never), capped at 50 per run and 6 automatic reminders per
// invoice. Manual reminders (POST /api/invoices/[id]/reminder) are
// separate and not capped here.
import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import { createServiceClient } from "@/lib/supabase/service";
import { INVOICE_COLUMNS } from "@/lib/invoices/access";
import { emailInvoiceLink } from "@/lib/invoices/email";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BATCH_LIMIT = 50;
const REMINDER_INTERVAL_DAYS = 7;
const MAX_AUTO_REMINDERS = 6;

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

  const today = new Date().toISOString().slice(0, 10);
  const { data: flipped, error: flipErr } = await svc
    .from("invoices")
    .update({ status: "overdue" })
    .in("status", ["sent", "viewed", "partially_paid"])
    .lt("due_date", today)
    .gt("balance_due_cents", 0)
    .select("id");
  if (flipErr) {
    console.error("[cron invoice-reminders] overdue flip:", flipErr.message);
    return NextResponse.json({ error: "Failed to mark overdue invoices" }, { status: 500 });
  }

  const cutoff = new Date(
    Date.now() - REMINDER_INTERVAL_DAYS * 24 * 60 * 60 * 1000
  ).toISOString();
  const { data: due, error: dueErr } = await svc
    .from("invoices")
    .select(INVOICE_COLUMNS)
    .eq("status", "overdue")
    .gt("balance_due_cents", 0)
    .lt("reminder_count", MAX_AUTO_REMINDERS)
    .or(`last_reminder_at.is.null,last_reminder_at.lt.${cutoff}`)
    .order("due_date", { ascending: true })
    .limit(BATCH_LIMIT);
  if (dueErr) {
    console.error("[cron invoice-reminders] select:", dueErr.message);
    return NextResponse.json({ error: "Failed to load overdue invoices" }, { status: 500 });
  }

  let reminded = 0;
  let emailFailed = 0;
  for (const invoice of due ?? []) {
    if (!invoice.billing_email) continue;
    try {
      const { emailStatus } = await emailInvoiceLink({
        svc, invoice, kind: "reminder", sentBy: null, sentByEmail: null,
      });
      if (emailStatus === "sent") reminded += 1;
      else emailFailed += 1;
      // Stamp even on email failure so a broken mailbox is not retried
      // daily; the Email Log holds the failure for follow-up.
      await svc.from("invoices").update({
        last_reminder_at: new Date().toISOString(),
        reminder_count: (invoice.reminder_count ?? 0) + 1,
      }).eq("id", invoice.id);
    } catch (e) {
      emailFailed += 1;
      console.error("[cron invoice-reminders] invoice", invoice.id, (e as Error).message);
    }
  }

  return NextResponse.json({
    ok: true,
    markedOverdue: flipped?.length ?? 0,
    candidates: due?.length ?? 0,
    reminded,
    emailFailed,
  });
}

export async function GET(req: NextRequest) {
  return run(req);
}

export async function POST(req: NextRequest) {
  return run(req);
}
