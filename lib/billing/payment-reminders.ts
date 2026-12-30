/* eslint-disable @typescript-eslint/no-explicit-any -- invoice_reminder_events is not in generated Database types yet. */
// lib/billing/payment-reminders.ts — server-only escalating payment
// reminders (Part B): before due (-7, -3), on the due date, then
// after (+3, +7, +14, +30, +45, +60, +90) with escalating tone.
// Called by /api/cron/invoice-reminders (which keeps its overdue flip).
//
// Dedupe: invoice_reminder_events UNIQUE (invoice_id, stage) — the
// event row is inserted BEFORE emailing, so overlapping runs and
// re-runs can never send a stage twice. Only the CURRENT stage is
// sent (missed earlier stages are not backfilled after downtime).
// A manual reminder in the last 2 days suppresses the automatic one
// (except the due-today stage) so clients are not double-emailed.
// Each reminder rotates the signed pay link (same as manual remind),
// lands in the Email Log (related invoice), and notifies the client
// profile in-app when one exists. Contractor billing identities are
// skipped (0037) — client invoices never go to contractors.
import { INVOICE_COLUMNS } from "@/lib/invoices/access";
import { issueInvoiceLink } from "@/lib/invoices/token";
import { emailIsContractor, profileIsContractor } from "@/lib/contractors/isolation";
import { sendRenderedEmail } from "@/lib/email/send";
import {
  paymentReminderStageEmail,
  type ReminderTone,
} from "@/lib/email/gaps-b-templates";
import { createNotifications } from "@/lib/notifications/create";
import { diffDays, todayUtc } from "./recurring";

export interface ReminderStage {
  stage: string;
  /** Days past due at which this stage fires (negative = before due). */
  offset: number;
  tone: ReminderTone;
}

export const REMINDER_STAGES: ReminderStage[] = [
  { stage: "before_7", offset: -7, tone: "upcoming" },
  { stage: "before_3", offset: -3, tone: "upcoming" },
  { stage: "due_today", offset: 0, tone: "due_today" },
  { stage: "after_3", offset: 3, tone: "overdue" },
  { stage: "after_7", offset: 7, tone: "overdue" },
  { stage: "after_14", offset: 14, tone: "overdue" },
  { stage: "after_30", offset: 30, tone: "final" },
  { stage: "after_45", offset: 45, tone: "final" },
  { stage: "after_60", offset: 60, tone: "final" },
  { stage: "after_90", offset: 90, tone: "final" },
];

/** The stage in force for a given days-past-due, or null if too early. */
export function currentStage(daysPastDue: number): ReminderStage | null {
  let current: ReminderStage | null = null;
  for (const s of REMINDER_STAGES) {
    if (daysPastDue >= s.offset) current = s;
  }
  return current;
}

const REMINDABLE = ["sent", "viewed", "partially_paid", "overdue"];

export async function runPaymentReminders(
  svc: any,
  opts: { limit?: number; today?: string } = {}
): Promise<{
  candidates: number;
  reminded: number;
  emailFailed: number;
  skipped: number;
}> {
  const today = opts.today ?? todayUtc();
  // Window: due within 7 days .. any past due. Oldest due first.
  const windowStart = new Date(`${today}T00:00:00Z`);
  windowStart.setUTCDate(windowStart.getUTCDate() + 7);
  const { data: invoices, error } = await svc
    .from("invoices")
    .select(INVOICE_COLUMNS)
    .in("status", REMINDABLE)
    .gt("balance_due_cents", 0)
    .not("due_date", "is", null)
    .not("billing_email", "is", null)
    .lte("due_date", windowStart.toISOString().slice(0, 10))
    .order("due_date", { ascending: true })
    .limit(opts.limit ?? 100);
  if (error) throw new Error(`reminder candidates: ${error.message}`);

  let reminded = 0;
  let emailFailed = 0;
  let skipped = 0;

  for (const invoice of invoices ?? []) {
    const daysPastDue = diffDays(invoice.due_date, today);
    const stage = currentStage(daysPastDue);
    if (!stage) { skipped++; continue; }

    // Manual reminder very recently: don't pile on (due-today excepted).
    if (
      stage.stage !== "due_today" &&
      invoice.last_reminder_at &&
      Date.now() - new Date(invoice.last_reminder_at).getTime() < 2 * 864e5
    ) { skipped++; continue; }

    // Contractor isolation (0037).
    if (
      (await emailIsContractor(svc, invoice.billing_email)) ||
      (invoice.client_profile_id &&
        (await profileIsContractor(svc, invoice.client_profile_id)))
    ) { skipped++; continue; }

    // Claim the stage first — unique (invoice_id, stage) dedupes.
    const { data: claimed, error: claimErr } = await svc
      .from("invoice_reminder_events")
      .insert({
        org_id: invoice.org_id,
        invoice_id: invoice.id,
        stage: stage.stage,
        email_status: null,
      })
      .select("id");
    if (claimErr || !claimed?.length) { skipped++; continue; }

    let emailStatus = "failed";
    try {
      const link = await issueInvoiceLink(svc, invoice);
      const email = paymentReminderStageEmail({
        name: invoice.billing_name,
        invoiceNumber: invoice.invoice_number ?? "Invoice",
        balanceDueCents: invoice.balance_due_cents,
        dueDate: invoice.due_date,
        payUrl: link.payUrl,
        tone: stage.tone,
        daysPastDue,
      });
      emailStatus = await sendRenderedEmail({
        to: invoice.billing_email,
        email,
        template: `invoice_reminder_${stage.stage}`,
        organizationId: invoice.org_id,
        redactValues: [link.rawToken, link.payUrl],
        relatedType: "invoice",
        relatedId: invoice.id,
        crmContactId: invoice.crm_contact_id ?? null,
        recipientProfileId: invoice.client_profile_id ?? null,
      });
      if (invoice.client_profile_id) {
        await createNotifications(svc, {
          orgId: invoice.org_id,
          userIds: [invoice.client_profile_id],
          title: email.subject,
          link: "/client/invoices",
          type: `invoice_reminder_${stage.stage}`,
          relatedType: "invoice",
          relatedId: invoice.id,
        });
      }
    } catch (e) {
      console.error("[payment-reminders] invoice", invoice.id, (e as Error).message);
    }

    await svc.from("invoice_reminder_events")
      .update({ email_status: emailStatus })
      .eq("id", claimed[0].id);
    // Stamp like the old cron so manual/automatic cadence stays visible.
    await svc.from("invoices").update({
      last_reminder_at: new Date().toISOString(),
      reminder_count: (invoice.reminder_count ?? 0) + 1,
    }).eq("id", invoice.id);

    if (emailStatus === "sent") reminded++;
    else emailFailed++;
  }

  return {
    candidates: invoices?.length ?? 0,
    reminded,
    emailFailed,
    skipped,
  };
}
