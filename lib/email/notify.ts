/* eslint-disable @typescript-eslint/no-explicit-any -- proposals/timesheets/expenses/email_logs are not in the generated Database types yet (0005/0011), same pattern as lib/email/send.ts. */
// lib/email/notify.ts — server-only wiring from status changes to the
// lib/email/templates.ts transactional emails.
//
// Rules enforced here, whatever the caller:
//   * The row is re-read with the service role and the CURRENT status
//     in the database decides whether/what to send — a client can only
//     say "this record changed", never who gets mail or what it says.
//   * Recipients are resolved from the record (proposal owner, contract
//     client/vendor, timesheet/expense employee), never from request
//     input. Self-notifications are skipped.
//   * No internal values to the wrong audience: proposal mail carries
//     no estimated/awarded values, contract mail no final_amount, and
//     timesheet mail hours only (never pay). An expense amount goes
//     only to the employee who submitted that expense.
//   * Every send goes through sendRenderedEmail (Email Log, 0011) and
//     failures are non-blocking: these helpers never throw.
//   * Repeat triggers for the same template+recipient+subject inside a
//     short window are deduped against email_logs, so a double-click or
//     a retried request does not double-email. If email_logs is not
//     readable yet (0011 not run) the send proceeds — the log insert
//     inside sendRenderedEmail is already best-effort.
//
// NOT wired here, deliberately: invoiceSentEmail / invoiceReminderEmail
// / paymentReceivedEmail. There is no invoices table and no client
// payment-receipt point in this app (client portal billing is
// contracts.final_amount/payment_status; contract_payments is a payout
// TO the vendor). Sending "we received your payment" for a vendor
// payout would be factually inverted, so those templates stay unused
// until real invoicing exists. Vendor payout is covered as a contract
// update ("Contract paid") with no amount.

import {
  welcomeEmail,
  proposalUpdateEmail,
  contractUpdateEmail,
  timesheetDecisionEmail,
  expenseDecisionEmail,
  type RenderedEmail,
} from "./templates";
import { sendRenderedEmail, type EmailSendStatus } from "./send";
import { captureError } from "@/lib/monitoring";
import { createServiceClient } from "@/lib/supabase/service";

export interface NotifyActor {
  id: string;
  email?: string | null;
  orgId?: string | null;
  role?: string | null;
  isPlatformAdmin?: boolean;
}

export type NotifyStatus = EmailSendStatus | "skipped";
export interface NotifyResult {
  status: NotifyStatus;
  reason?: string;
}

const MANAGER_ROLES = ["owner", "admin", "super_admin", "manager"];
const DEDUPE_MS = 15 * 60 * 1000;
const PAYMENT_DEDUPE_MS = 30 * 24 * 60 * 60 * 1000;

const skipped = (reason: string): NotifyResult => ({ status: "skipped", reason });

/**
 * Run a notify helper with a fresh service client, swallowing every
 * failure (including missing service-role env). For server routes that
 * already saved their change: email must never fail the request.
 */
export async function notifyBestEffort(
  kind: string,
  fn: (svc: any) => Promise<NotifyResult>
): Promise<NotifyResult> {
  try {
    return await fn(createServiceClient());
  } catch (e) {
    captureError(e, { route: "lib/email/notify", kind });
    return { status: "failed", reason: "exception" };
  }
}

function displayName(row: any): string | null {
  if (!row) return null;
  const name =
    row.full_name ||
    `${row.first_name ?? ""} ${row.last_name ?? ""}`.trim() ||
    null;
  return name || null;
}

async function profileContact(svc: any, id: string | null | undefined) {
  if (!id) return null;
  const { data } = await svc
    .from("profiles")
    .select("id,email,full_name,first_name,last_name,org_id,role")
    .eq("id", id)
    .maybeSingle();
  if (!data?.email) return null;
  return { id: data.id, email: String(data.email).toLowerCase(), name: displayName(data) };
}

async function employeeContact(svc: any, employeeId: string | null | undefined) {
  if (!employeeId) return null;
  const { data } = await svc
    .from("employees")
    .select("id,full_name,email,profile_id,org_id")
    .eq("id", employeeId)
    .maybeSingle();
  if (!data) return null;
  // Prefer the linked login's email; fall back to the roster email an
  // admin entered for an employee without a login.
  const linked = await profileContact(svc, data.profile_id);
  if (linked) return { ...linked, employeeId: data.id };
  if (!data.email) return null;
  return {
    id: data.profile_id ?? null,
    email: String(data.email).toLowerCase(),
    name: data.full_name ?? null,
    employeeId: data.id,
  };
}

async function alreadySent(
  svc: any,
  template: string,
  recipient: string,
  subject: string,
  withinMs: number | null
): Promise<boolean> {
  try {
    let query = svc
      .from("email_logs")
      .select("id")
      .eq("template", template)
      .eq("recipient", recipient)
      .eq("subject", subject)
      .in("status", ["sent", "not_configured"])
      .limit(1);
    if (withinMs != null) {
      query = query.gte("created_at", new Date(Date.now() - withinMs).toISOString());
    }
    const { data, error } = await query;
    if (error) return false; // 0011 not run yet: proceed, send still logs best-effort
    return Boolean(data?.length);
  } catch {
    return false;
  }
}

async function sendDeduped(
  svc: any,
  params: {
    to: string;
    email: RenderedEmail;
    template: string;
    organizationId?: string | null;
    actor?: NotifyActor | null;
    dedupeMs: number | null;
  }
): Promise<NotifyResult> {
  const to = params.to.trim().toLowerCase();
  if (!to) return skipped("no_recipient");
  if (await alreadySent(svc, params.template, to, params.email.subject, params.dedupeMs)) {
    return skipped("duplicate");
  }
  const status = await sendRenderedEmail({
    to,
    email: params.email,
    template: params.template,
    organizationId: params.organizationId ?? null,
    sentBy: params.actor?.id ?? null,
    sentByEmail: params.actor?.email ?? null,
  });
  return { status };
}

function actorCanAccessOrg(actor: NotifyActor, orgId: string | null | undefined): boolean {
  return Boolean(actor.isPlatformAdmin || (orgId && actor.orgId === orgId));
}

function fmtDate(value: string | null | undefined): string | null {
  if (!value) return null;
  // Date-only values (work_date) are parsed at UTC noon so the label
  // never shifts a day with the server timezone.
  const d = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Date(`${value}T12:00:00Z`)
    : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
  });
}

const label = (s: string) => s.replaceAll("_", " ");

/* ---------------- Welcome (once per address, ever) ---------------- */

export async function notifyWelcomeOnce(
  svc: any,
  params: { userId: string; email: string; name?: string | null; orgId?: string | null }
): Promise<NotifyResult> {
  try {
    if (!params.email) return skipped("no_recipient");
    return await sendDeduped(svc, {
      to: params.email,
      email: welcomeEmail({ name: params.name ?? null }),
      template: "welcome",
      organizationId: params.orgId ?? null,
      actor: { id: params.userId, email: params.email },
      dedupeMs: null, // ever: verification + invite-accept cannot double-send
    });
  } catch (e) {
    captureError(e, { route: "lib/email/notify", kind: "welcome" });
    return { status: "failed", reason: "exception" };
  }
}

/* ---------------- Proposal status -> proposal owner ---------------- */

const PROPOSAL_NOTIFY_STATUSES = [
  "in_review", "submitted", "won", "lost", "no_bid", "withdrawn",
];

export async function notifyProposalStatus(
  svc: any,
  proposalId: string,
  actor: NotifyActor
): Promise<NotifyResult> {
  try {
    const { data: p } = await svc.from("proposals").select("*").eq("id", proposalId).maybeSingle();
    if (!p) return skipped("not_found");
    if (!actorCanAccessOrg(actor, p.org_id)) return skipped("unauthorized");
    const isManager = MANAGER_ROLES.includes(actor.role ?? "");
    if (!actor.isPlatformAdmin && !isManager && p.owner_id !== actor.id && p.created_by !== actor.id) {
      return skipped("unauthorized");
    }
    if (!PROPOSAL_NOTIFY_STATUSES.includes(p.status)) return skipped("status_not_notified");
    if (!p.owner_id || p.owner_id === actor.id) return skipped("self_or_unassigned");
    const owner = await profileContact(svc, p.owner_id);
    if (!owner) return skipped("no_recipient");
    // No estimated/awarded values: a member owner must not see them.
    return await sendDeduped(svc, {
      to: owner.email,
      email: proposalUpdateEmail({
        name: owner.name,
        title: p.title || "Proposal",
        status: label(p.status),
        agency: p.agency ?? null,
        solicitation: p.solicitation_number ?? null,
        dueDate: fmtDate(p.due_at),
      }),
      template: "proposal_update",
      organizationId: p.org_id ?? null,
      actor,
      dedupeMs: DEDUPE_MS,
    });
  } catch (e) {
    captureError(e, { route: "lib/email/notify", kind: "proposal" });
    return { status: "failed", reason: "exception" };
  }
}

/* ---------------- Contract updates -> client / vendor / owner ---------------- */

async function loadContract(svc: any, contractId: string) {
  const { data } = await svc
    .from("contracts")
    // final_amount is deliberately never selected for email.
    .select(
      "id,org_id,title,contract_number,status,completion_status,payment_status," +
        "client_id,vendor_id,owner_id,paid_by"
    )
    .eq("id", contractId)
    .maybeSingle();
  return data ?? null;
}

async function contractRecipient(
  svc: any,
  contract: any,
  actor: NotifyActor,
  prefer: ("client_id" | "vendor_id" | "owner_id")[]
) {
  for (const field of prefer) {
    const id = contract[field];
    if (!id || id === actor.id) continue;
    const contact = await profileContact(svc, id);
    if (contact) return contact;
  }
  return null;
}

async function sendContractUpdate(
  svc: any,
  contract: any,
  statusLabel: string,
  actor: NotifyActor,
  prefer: ("client_id" | "vendor_id" | "owner_id")[],
  dedupeMs: number
): Promise<NotifyResult> {
  const recipient = await contractRecipient(svc, contract, actor, prefer);
  if (!recipient) return skipped("no_recipient");
  return sendDeduped(svc, {
    to: recipient.email,
    email: contractUpdateEmail({
      name: recipient.name,
      title: contract.title || contract.contract_number || "Contract",
      status: statusLabel,
      reference: contract.contract_number ?? null,
    }),
    template: "contract_update",
    organizationId: contract.org_id ?? null,
    actor,
    dedupeMs,
  });
}

const CONTRACT_NOTIFY_STATUSES = ["active", "at_risk", "completed", "closed", "terminated"];

/**
 * Contract lifecycle status change. `trusted` is for server routes that
 * already authorized the caller and verified the status actually
 * changed (contracts create/award/[id] PUT); the notifications endpoint
 * leaves it false and authorization is re-checked here.
 */
export async function notifyContractStatus(
  svc: any,
  contractId: string,
  actor: NotifyActor,
  options?: { trusted?: boolean }
): Promise<NotifyResult> {
  try {
    const contract = await loadContract(svc, contractId);
    if (!contract) return skipped("not_found");
    if (!options?.trusted) {
      if (!actorCanAccessOrg(actor, contract.org_id)) return skipped("unauthorized");
      const isManager = MANAGER_ROLES.includes(actor.role ?? "");
      if (!actor.isPlatformAdmin && !isManager && contract.owner_id !== actor.id) {
        return skipped("unauthorized");
      }
    }
    if (!CONTRACT_NOTIFY_STATUSES.includes(contract.status ?? "")) {
      return skipped("status_not_notified");
    }
    return await sendContractUpdate(
      svc, contract, label(contract.status), actor,
      ["client_id", "vendor_id", "owner_id"], DEDUPE_MS
    );
  } catch (e) {
    captureError(e, { route: "lib/email/notify", kind: "contract" });
    return { status: "failed", reason: "exception" };
  }
}

/** Completion review decision (approve / needs revision) -> vendor first. */
export async function notifyContractCompletion(
  svc: any,
  contractId: string,
  actor: NotifyActor
): Promise<NotifyResult> {
  try {
    const contract = await loadContract(svc, contractId);
    if (!contract) return skipped("not_found");
    if (!actorCanAccessOrg(actor, contract.org_id)) return skipped("unauthorized");
    const isManager = MANAGER_ROLES.includes(actor.role ?? "");
    if (!actor.isPlatformAdmin && !isManager && contract.owner_id !== actor.id) {
      return skipped("unauthorized");
    }
    const statusLabel =
      contract.completion_status === "approved"
        ? "completion approved"
        : contract.completion_status === "needs_revision"
          ? "needs revision"
          : null;
    if (!statusLabel) return skipped("status_not_notified");
    return await sendContractUpdate(
      svc, contract, statusLabel, actor,
      ["vendor_id", "client_id", "owner_id"], DEDUPE_MS
    );
  } catch (e) {
    captureError(e, { route: "lib/email/notify", kind: "contract_completion" });
    return { status: "failed", reason: "exception" };
  }
}

/**
 * Vendor payout marked paid -> vendor, as a contract update with NO
 * amount. Accepts either a contracts.id (payment-approval page sets
 * contracts.payment_status) or a contract_payments.id (payments page).
 * This is not paymentReceivedEmail: that template tells a payer we
 * received THEIR payment, which is the opposite direction.
 */
export async function notifyContractPaymentPaid(
  svc: any,
  id: string,
  actor: NotifyActor,
  idKind: "contract" | "contract_payment"
): Promise<NotifyResult> {
  try {
    let contract: any;
    let paidBy: string | null = null;
    if (idKind === "contract_payment") {
      const { data: payment } = await svc
        .from("contract_payments")
        .select("id,contract_id,vendor_id,payment_status,paid_by")
        .eq("id", id)
        .maybeSingle();
      if (!payment) return skipped("not_found");
      if (payment.payment_status !== "paid") return skipped("status_not_notified");
      paidBy = payment.paid_by ?? null;
      contract = await loadContract(svc, payment.contract_id);
      if (!contract) return skipped("not_found");
      if (!contract.vendor_id && payment.vendor_id) contract.vendor_id = payment.vendor_id;
    } else {
      contract = await loadContract(svc, id);
      if (!contract) return skipped("not_found");
      if (contract.payment_status !== "paid") return skipped("status_not_notified");
      paidBy = contract.paid_by ?? null;
    }
    if (!actorCanAccessOrg(actor, contract.org_id)) return skipped("unauthorized");
    const isManager = MANAGER_ROLES.includes(actor.role ?? "");
    if (!actor.isPlatformAdmin && !isManager && contract.owner_id !== actor.id) {
      return skipped("unauthorized");
    }
    // When the payer is recorded it must be the caller, so a third
    // party cannot re-trigger payout mail for someone else's action.
    if (paidBy && paidBy !== actor.id && !actor.isPlatformAdmin) {
      return skipped("unauthorized");
    }
    return await sendContractUpdate(
      svc, contract, "paid", actor, ["vendor_id"], PAYMENT_DEDUPE_MS
    );
  } catch (e) {
    captureError(e, { route: "lib/email/notify", kind: "contract_payment" });
    return { status: "failed", reason: "exception" };
  }
}

/* ---------------- Timesheet / expense decisions -> employee ---------------- */

async function decisionRecipient(
  svc: any,
  row: any,
  actor: NotifyActor
): Promise<{ email: string; name: string | null } | null> {
  // Own record only: profile_id (submitter login) first, then the
  // linked employee record. Never anyone else's address.
  if (row.profile_id && row.profile_id !== actor.id) {
    const contact = await profileContact(svc, row.profile_id);
    if (contact) return contact;
  }
  const employee = await employeeContact(svc, row.employee_id);
  if (employee && employee.id !== actor.id) return employee;
  return null;
}

function decisionActorAllowed(
  actor: NotifyActor,
  row: any,
  decidedBy: string | null | undefined
): boolean {
  if (!actorCanAccessOrg(actor, row.org_id)) return false;
  if (actor.isPlatformAdmin) return true;
  if (!MANAGER_ROLES.includes(actor.role ?? "")) return false;
  // The recorded decision maker must be the caller when one is stored
  // (the review UIs always store it); legacy rows without it fall back
  // to the manager + same-org check above.
  return !decidedBy || decidedBy === actor.id;
}

export async function notifyTimesheetDecision(
  svc: any,
  timesheetId: string,
  actor: NotifyActor
): Promise<NotifyResult> {
  try {
    const { data: t } = await svc.from("timesheets").select("*").eq("id", timesheetId).maybeSingle();
    if (!t) return skipped("not_found");
    if (t.status !== "approved" && t.status !== "rejected") return skipped("status_not_notified");
    if (!decisionActorAllowed(actor, t, t.approved_by)) return skipped("unauthorized");
    const recipient = await decisionRecipient(svc, t, actor);
    if (!recipient) return skipped("no_recipient");
    // Hours only — never pay rate or gross amount.
    return await sendDeduped(svc, {
      to: recipient.email,
      email: timesheetDecisionEmail({
        name: recipient.name,
        weekLabel: fmtDate(t.work_date) ?? "your submitted day",
        decision: t.status,
        hours: t.hours != null ? Number(t.hours) : null,
      }),
      template: "timesheet_decision",
      organizationId: t.org_id ?? null,
      actor,
      dedupeMs: DEDUPE_MS,
    });
  } catch (e) {
    captureError(e, { route: "lib/email/notify", kind: "timesheet" });
    return { status: "failed", reason: "exception" };
  }
}

export async function notifyExpenseDecision(
  svc: any,
  expenseId: string,
  actor: NotifyActor
): Promise<NotifyResult> {
  try {
    const { data: x } = await svc.from("expenses").select("*").eq("id", expenseId).maybeSingle();
    if (!x) return skipped("not_found");
    if (!["approved", "rejected", "reimbursed"].includes(x.status)) {
      return skipped("status_not_notified");
    }
    const decidedBy = x.status === "reimbursed" ? x.reimbursed_by : x.approved_by;
    if (!decisionActorAllowed(actor, x, decidedBy)) return skipped("unauthorized");
    const recipient = await decisionRecipient(svc, x, actor);
    if (!recipient) return skipped("no_recipient");
    // The amount is the submitter's own expense amount — safe for them,
    // and this email goes to nobody else.
    return await sendDeduped(svc, {
      to: recipient.email,
      email: expenseDecisionEmail({
        name: recipient.name,
        description: x.description || x.category || x.vendor || "Expense",
        decision: x.status,
        amount: x.amount != null ? Number(x.amount) : null,
        note: x.status === "rejected" ? x.rejection_reason ?? null : null,
      }),
      template: "expense_decision",
      organizationId: x.org_id ?? null,
      actor,
      dedupeMs: x.status === "reimbursed" ? PAYMENT_DEDUPE_MS : DEDUPE_MS,
    });
  } catch (e) {
    captureError(e, { route: "lib/email/notify", kind: "expense" });
    return { status: "failed", reason: "exception" };
  }
}
