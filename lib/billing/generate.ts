/* eslint-disable @typescript-eslint/no-explicit-any -- Part B tables are not in generated Database types yet (same pattern as lib/invoices/access.ts). */
// lib/billing/generate.ts — server-only recurring invoice generation
// (Part B). Used by the cron (/api/cron/recurring-compliance) and the
// manual "Generate now" action on the contract billing API.
//
// Idempotency, three layers:
//   1. contract_invoice_schedule.generation_key is UNIQUE — a period
//      can only ever have one schedule row.
//   2. A due row is CLAIMED with a conditional update
//      (status 'scheduled' -> 'generated'); overlapping cron runs lose
//      the claim and skip. Invoice creation happens after the claim.
//   3. schedule.invoice_id is UNIQUE.
// If invoice creation fails after the claim, the row goes back to
// 'scheduled' with the error recorded (retry next run / manual), except
// contractor-recipient rows which are parked 'failed' for an admin —
// client invoices must never go to a contractor identity (0037).
//
// Auto-send (admin-only toggle on the config): the generated invoice is
// emailed with a signed pay link via emailInvoiceLink and marked sent.
// Email failure leaves it a DRAFT and alerts admins — never marked sent
// on a failed send. Without auto-send, admins + the assigned manager
// get an in-app notification + email that a draft is ready.
import { INVOICE_COLUMNS } from "@/lib/invoices/access";
import { emailInvoiceLink } from "@/lib/invoices/email";
import { emailIsContractor, profileIsContractor } from "@/lib/contractors/isolation";
import { ADMIN_EMAIL, sendRenderedEmail } from "@/lib/email/send";
import { recurringInvoiceAdminEmail } from "@/lib/email/gaps-b-templates";
import { createNotifications, orgAdminIds } from "@/lib/notifications/create";
import {
  SCHEDULE_COLUMNS,
  addDays,
  depositTotalCents,
  generationKey,
  periodLabel,
  periodTotalCents,
  planPeriods,
  termsLabel,
  todayUtc,
  type RecurringBillingRow,
  type ScheduleRow,
} from "./recurring";

const CONTRACT_COLUMNS =
  "id,org_id,title,contract_number,client_id,client_email,owner_id," +
  "source_crm_contact_id,crm_contact_id,service_request_id,source_request_id,status";

/** How many future schedule rows to keep materialised per contract. */
export const SCHEDULE_HORIZON = 12;

export interface GenerationResult {
  scheduleId: string;
  contractId: string;
  kind: string;
  outcome: "draft" | "auto_sent" | "failed" | "skipped_claimed";
  invoiceId?: string | null;
  invoiceNumber?: string | null;
  error?: string | null;
}

async function loadContract(svc: any, contractId: string): Promise<any | null> {
  let { data } = await svc
    .from("contracts").select(CONTRACT_COLUMNS).eq("id", contractId).maybeSingle();
  if (!data) {
    // Pre-0029 database without crm_contact_id.
    ({ data } = await svc
      .from("contracts")
      .select(CONTRACT_COLUMNS.replace(",crm_contact_id", ""))
      .eq("id", contractId).maybeSingle());
  }
  return data ?? null;
}

/**
 * Materialise schedule rows: the deposit row (once) + the next
 * SCHEDULE_HORIZON recurring periods that have no row yet. Existing
 * rows are never modified here (amount edits rebuild future rows in
 * the API route). Returns rows created.
 */
export async function ensureScheduleRows(
  svc: any,
  config: RecurringBillingRow,
  createdBy?: string | null
): Promise<number> {
  if (!config.enabled) return 0;
  const rows: any[] = [];

  const deposit = depositTotalCents(config);
  if (deposit != null && deposit > 0 && !config.deposit_invoice_id) {
    rows.push({
      org_id: config.org_id,
      contract_id: config.contract_id,
      recurring_id: config.id,
      kind: "deposit",
      period_start: config.start_date,
      period_end: null,
      scheduled_date: config.start_date,
      due_date: addDays(config.start_date, config.payment_terms_days),
      amount_cents: deposit,
      description: `Deposit — ${config.description}`,
      label: `Deposit — ${config.description}`,
      status: "scheduled",
      generation_key: generationKey(config.contract_id, "deposit", config.start_date),
      created_by: createdBy ?? config.created_by ?? null,
    });
  }

  // Plan from index 0 but only insert periods without a row; the
  // unique generation_key + ignoreDuplicates makes this race-safe.
  // Cap the plan so a weekly contract started years ago stays bounded:
  // skip periods that ended more than 60 days ago unless never billed
  // (they surface as past-due scheduled rows for an admin decision).
  const planned = planPeriods(config, 0, 520);
  const cutoff = addDays(todayUtc(), -60);
  const upcoming = planned.filter((p) => p.period_end >= cutoff);
  for (const p of upcoming.slice(0, SCHEDULE_HORIZON + 4)) {
    rows.push({
      org_id: config.org_id,
      contract_id: config.contract_id,
      recurring_id: config.id,
      kind: "recurring",
      period_start: p.period_start,
      period_end: p.period_end,
      scheduled_date: p.scheduled_date,
      due_date: p.due_date,
      amount_cents: periodTotalCents(config),
      description: config.description,
      label: config.description,
      status: "scheduled",
      generation_key: generationKey(config.contract_id, "recurring", p.period_start),
      created_by: createdBy ?? config.created_by ?? null,
    });
  }
  if (!rows.length) return 0;
  const { data, error } = await svc
    .from("contract_invoice_schedule")
    .upsert(rows, { onConflict: "generation_key", ignoreDuplicates: true })
    .select("id");
  if (error) {
    console.error("[recurring] ensureScheduleRows:", error.message);
    return 0;
  }
  await refreshNextInvoiceDate(svc, config);
  return data?.length ?? 0;
}

export async function refreshNextInvoiceDate(
  svc: any,
  config: Pick<RecurringBillingRow, "id">
): Promise<void> {
  const { data } = await svc
    .from("contract_invoice_schedule")
    .select("scheduled_date")
    .eq("recurring_id", config.id)
    .eq("status", "scheduled")
    .order("scheduled_date", { ascending: true })
    .limit(1)
    .maybeSingle();
  await svc
    .from("contract_recurring_billing")
    .update({ next_invoice_date: data?.scheduled_date ?? null })
    .eq("id", config.id);
}

/** Resolve who the invoice is billed to (config > contract > CRM). */
async function resolveBilling(svc: any, config: RecurringBillingRow, contract: any) {
  let billingName = config.billing_name;
  let billingEmail = config.billing_email?.trim().toLowerCase() || null;
  const billingAddress = config.billing_address;
  const clientProfileId: string | null = contract?.client_id ?? null;
  const crmContactId: string | null =
    contract?.crm_contact_id ?? contract?.source_crm_contact_id ?? null;

  if (!billingEmail && contract?.client_email) {
    billingEmail = String(contract.client_email).trim().toLowerCase();
  }
  if ((!billingEmail || !billingName) && clientProfileId) {
    const { data: p } = await svc
      .from("profiles").select("email,full_name").eq("id", clientProfileId).maybeSingle();
    if (p) {
      billingEmail = billingEmail ?? p.email ?? null;
      billingName = billingName ?? p.full_name ?? null;
    }
  }
  if ((!billingEmail || !billingName) && crmContactId) {
    const { data: c } = await svc
      .from("crm_contacts").select("email,name,company,org_id")
      .eq("id", crmContactId).maybeSingle();
    if (c && c.org_id === config.org_id) {
      billingEmail = billingEmail ?? c.email ?? null;
      billingName = billingName ?? c.company ?? c.name ?? null;
    }
  }
  if (!billingEmail && (contract?.service_request_id || contract?.source_request_id)) {
    const { data: r } = await svc
      .from("service_requests").select("requester_email,form_data,org_id")
      .eq("id", contract.service_request_id ?? contract.source_request_id)
      .maybeSingle();
    if (r && r.org_id === config.org_id) {
      billingEmail = r.requester_email ?? null;
      if (!billingName && typeof r.form_data?.name === "string") {
        billingName = r.form_data.name;
      }
    }
  }
  return { billingName, billingEmail, billingAddress, clientProfileId, crmContactId };
}

/** Assigned manager for the invoice: config, else contract owner —
 *  only when that profile is owner/admin/manager in the org (0034). */
async function resolveAssignedTo(
  svc: any,
  config: RecurringBillingRow,
  contract: any
): Promise<string | null> {
  for (const candidate of [config.assigned_to, contract?.owner_id]) {
    if (!candidate) continue;
    const { data: p } = await svc
      .from("profiles").select("id,org_id,role").eq("id", candidate).maybeSingle();
    if (p && p.org_id === config.org_id
        && ["owner", "admin", "manager"].includes(p.role ?? "")) {
      return p.id;
    }
  }
  return null;
}

/** Admin + assigned-manager recipients (ids + emails) for alerts. */
async function alertRecipients(svc: any, orgId: string, assignedTo: string | null) {
  const adminIds = await orgAdminIds(svc, orgId);
  const ids = [...new Set([...adminIds, ...(assignedTo ? [assignedTo] : [])])];
  let emails: string[] = [];
  if (ids.length) {
    const { data } = await svc.from("profiles").select("id,email").in("id", ids);
    emails = [...new Set<string>(
      (data ?? [])
        .map((p: any) => String(p.email ?? "").trim().toLowerCase())
        .filter((e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))
    )];
  }
  if (!emails.length) emails = [ADMIN_EMAIL.toLowerCase()];
  return { ids, emails };
}

async function alertAdmins(
  svc: any,
  params: {
    config: RecurringBillingRow;
    contract: any;
    schedule: ScheduleRow;
    outcome: "draft" | "auto_sent" | "failed";
    invoice?: any | null;
    assignedTo: string | null;
    error?: string | null;
  }
): Promise<void> {
  try {
    const { ids, emails } = await alertRecipients(
      svc, params.config.org_id, params.assignedTo
    );
    const title =
      params.contract?.title || params.contract?.contract_number || "Contract";
    const email = recurringInvoiceAdminEmail({
      contractTitle: title,
      contractId: params.config.contract_id,
      invoiceNumber: params.invoice?.invoice_number ?? null,
      amountCents: params.schedule.amount_cents,
      kind: params.schedule.kind,
      outcome: params.outcome,
      periodLabel: periodLabel(params.schedule.period_start, params.schedule.period_end),
      dueDate: params.schedule.due_date,
      error: params.error ?? null,
    });
    await Promise.all(
      emails.map((to) =>
        sendRenderedEmail({
          to,
          email,
          template: `recurring_invoice_${params.outcome}`,
          organizationId: params.config.org_id,
          relatedType: "contract",
          relatedId: params.config.contract_id,
        })
      )
    );
    await createNotifications(svc, {
      orgId: params.config.org_id,
      userIds: ids,
      title: email.subject,
      body: params.error ?? undefined,
      link: `/contracts/${params.config.contract_id}/billing`,
      type: `recurring_invoice_${params.outcome}`,
      relatedType: "contract",
      relatedId: params.config.contract_id,
    });
  } catch (e) {
    console.error("[recurring] alertAdmins:", (e as Error).message);
  }
}

/**
 * Generate the invoice for one schedule row. Safe to call twice:
 * the claim update makes the second call a no-op.
 */
export async function generateScheduleRow(
  svc: any,
  scheduleId: string,
  opts: { actorId?: string | null; actorEmail?: string | null } = {}
): Promise<GenerationResult> {
  const { data: schedule } = await svc
    .from("contract_invoice_schedule").select(SCHEDULE_COLUMNS)
    .eq("id", scheduleId).maybeSingle();
  if (!schedule) {
    return { scheduleId, contractId: "", kind: "", outcome: "failed", error: "Schedule row not found" };
  }
  // Unified table (0033+0038): recurring_id IS NULL rows are
  // award-planned schedule rows, never cron/manual generation targets.
  if (!schedule.recurring_id) {
    return {
      scheduleId, contractId: schedule.contract_id, kind: schedule.kind ?? "",
      outcome: "skipped_claimed",
      error: "Award-planned schedule row (not recurring billing)",
    };
  }
  const base: GenerationResult = {
    scheduleId, contractId: schedule.contract_id, kind: schedule.kind,
    outcome: "failed",
  };
  if (schedule.status === "generated" && schedule.invoice_id) {
    return { ...base, outcome: "skipped_claimed", invoiceId: schedule.invoice_id };
  }
  if (!["scheduled", "failed"].includes(schedule.status)) {
    return { ...base, outcome: "skipped_claimed", error: `Schedule row is ${schedule.status}` };
  }

  const { data: config } = await svc
    .from("contract_recurring_billing").select("*")
    .eq("id", schedule.recurring_id).maybeSingle();
  if (!config) return { ...base, error: "Recurring billing config not found" };
  const contract = await loadContract(svc, schedule.contract_id);
  const assignedTo = await resolveAssignedTo(svc, config, contract);

  // Claim first (idempotent): only one runner flips scheduled/failed.
  const { data: claimed } = await svc
    .from("contract_invoice_schedule")
    .update({ status: "generated", generated_at: new Date().toISOString(), error: null })
    .eq("id", scheduleId)
    .in("status", ["scheduled", "failed"])
    .select("id");
  if (!claimed?.length) return { ...base, outcome: "skipped_claimed" };

  const fail = async (error: string, park: boolean): Promise<GenerationResult> => {
    await svc.from("contract_invoice_schedule")
      .update({ status: park ? "failed" : "scheduled", error })
      .eq("id", scheduleId);
    await alertAdmins(svc, {
      config, contract, schedule, outcome: "failed", assignedTo, error,
    });
    return { ...base, error };
  };

  try {
    const billing = await resolveBilling(svc, config, contract);
    // Contractor isolation (0037): never create a client invoice for a
    // contractor billing identity. Park for an admin to fix the client.
    if (
      (billing.billingEmail && (await emailIsContractor(svc, billing.billingEmail))) ||
      (billing.clientProfileId && (await profileIsContractor(svc, billing.clientProfileId)))
    ) {
      return fail(
        "Billing recipient is a contractor — client invoices are not issued to contractor logins. Fix the contract client / billing email, then Generate now.",
        true
      );
    }

    const isDeposit = schedule.kind === "deposit";
    const quantity = isDeposit ? 1 : Number(config.quantity) || 1;
    const unitCents = isDeposit
      ? schedule.amount_cents
      : config.amount_cents;
    const subtotal = Math.round(quantity * unitCents);
    const discount = isDeposit ? 0 : Math.min(config.discount_cents, subtotal);
    const tax = Math.round(((subtotal - discount) * config.tax_rate_bps) / 10000);
    const total = subtotal + tax - discount;
    const description = isDeposit
      ? schedule.description
      : `${schedule.description} (${periodLabel(schedule.period_start, schedule.period_end)})`;
    const notes = [
      config.notes,
      `Payment terms: ${termsLabel(config.payment_terms_days)}.`,
    ].filter(Boolean).join("\n");

    const { data: invoice, error: invErr } = await svc
      .from("invoices")
      .insert({
        org_id: config.org_id,
        status: "draft",
        currency: config.currency,
        client_profile_id: billing.clientProfileId,
        crm_contact_id: billing.crmContactId,
        contract_id: config.contract_id,
        service_request_id: contract?.service_request_id ?? contract?.source_request_id ?? null,
        billing_name: billing.billingName,
        billing_email: billing.billingEmail,
        billing_address: billing.billingAddress,
        assigned_to: assignedTo,
        created_by: opts.actorId ?? config.created_by ?? null,
        issue_date: schedule.scheduled_date,
        due_date: schedule.due_date,
        subtotal_cents: subtotal,
        tax_rate_bps: config.tax_rate_bps,
        tax_cents: tax,
        discount_cents: discount,
        total_cents: total,
        notes,
      })
      .select(INVOICE_COLUMNS)
      .single();
    if (invErr) return fail(`Invoice insert failed: ${invErr.message}`, false);

    const { error: liErr } = await svc.from("invoice_line_items").insert({
      invoice_id: invoice.id,
      org_id: config.org_id,
      description: description.slice(0, 500),
      quantity,
      unit_amount_cents: unitCents,
      amount_cents: subtotal,
      sort_order: 0,
    });
    if (liErr) {
      await svc.from("invoices").delete().eq("id", invoice.id);
      return fail(`Line item insert failed: ${liErr.message}`, false);
    }

    await svc.from("contract_invoice_schedule")
      .update({ invoice_id: invoice.id, error: null })
      .eq("id", scheduleId);
    if (isDeposit) {
      await svc.from("contract_recurring_billing")
        .update({ deposit_invoice_id: invoice.id })
        .eq("id", config.id);
    }

    // Auto-send (admin-enabled toggle): email signed pay link, then
    // mark sent only when the email actually went out.
    let outcome: "draft" | "auto_sent" = "draft";
    let autoError: string | null = null;
    if (config.auto_send && billing.billingEmail && total > 0) {
      try {
        const { emailStatus } = await emailInvoiceLink({
          svc, invoice, kind: "sent",
          sentBy: opts.actorId ?? null, sentByEmail: opts.actorEmail ?? null,
        });
        if (emailStatus === "sent") {
          const now = new Date().toISOString();
          await svc.from("invoices").update({
            status: schedule.due_date < todayUtc() ? "overdue" : "sent",
            sent_at: now,
          }).eq("id", invoice.id);
          await svc.from("contract_invoice_schedule")
            .update({ auto_sent_at: now }).eq("id", scheduleId);
          outcome = "auto_sent";
        } else {
          autoError = `Auto-send email ${emailStatus} — invoice left as draft for manual send (see Email Log).`;
        }
      } catch (e) {
        autoError = `Auto-send failed: ${(e as Error).message} — invoice left as draft.`;
      }
    } else if (config.auto_send && !billing.billingEmail) {
      autoError = "Auto-send is on but no billing email could be resolved — invoice left as draft.";
    }

    await alertAdmins(svc, {
      config, contract, schedule,
      outcome: autoError ? "failed" : outcome,
      invoice, assignedTo, error: autoError,
    });
    await refreshNextInvoiceDate(svc, config);
    return {
      ...base, outcome,
      invoiceId: invoice.id, invoiceNumber: invoice.invoice_number,
      error: autoError,
    };
  } catch (e) {
    return fail((e as Error).message, false);
  }
}

/**
 * Cron entry: top up schedule rows for every enabled config, then
 * generate every due row (scheduled_date <= today). Bounded per run.
 */
export async function runRecurringGeneration(
  svc: any,
  opts: { limit?: number; today?: string } = {}
): Promise<{ configs: number; due: number; results: GenerationResult[] }> {
  const today = opts.today ?? todayUtc();
  const { data: configs, error } = await svc
    .from("contract_recurring_billing").select("*").eq("enabled", true)
    .limit(500);
  if (error) throw new Error(`recurring configs: ${error.message}`);
  for (const config of configs ?? []) {
    await ensureScheduleRows(svc, config);
  }
  const { data: dueRows, error: dueErr } = await svc
    .from("contract_invoice_schedule")
    .select("id")
    .not("recurring_id", "is", null)
    .eq("status", "scheduled")
    .lte("scheduled_date", today)
    .order("scheduled_date", { ascending: true })
    .limit(opts.limit ?? 50);
  if (dueErr) throw new Error(`due schedule rows: ${dueErr.message}`);

  const results: GenerationResult[] = [];
  for (const row of dueRows ?? []) {
    results.push(await generateScheduleRow(svc, row.id));
  }
  return { configs: configs?.length ?? 0, due: dueRows?.length ?? 0, results };
}
