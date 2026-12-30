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
// Signed-link parity (migration 0020): contract mail and the client
// copy of proposal mail carry an /access/<token> link (no login);
// the token is redacted from the Email Log copy, and dedupe is
// checked BEFORE issuing so a re-trigger cannot rotate/kill the
// previously emailed link without sending a new one.
//
// NOT wired here: invoiceSentEmail / invoiceReminderEmail /
// paymentReceivedEmail are wired in lib/invoices/email.ts (migration
// 0017, real invoicing + Stripe webhook), not from contract status
// changes — contract_payments is a payout TO the vendor, so a payment
// receipt must never fire from here. Vendor payout is covered as a
// contract update ("Contract paid") with no amount.

import {
  welcomeEmail,
  proposalUpdateEmail,
  contractUpdateEmail,
  timesheetDecisionEmail,
  expenseDecisionEmail,
  serviceRequestUpdateEmail,
  type RenderedEmail,
} from "./templates";
import { createNotifications } from "@/lib/notifications/create";
import { sendRenderedEmail, type EmailSendStatus } from "./send";
import { captureError } from "@/lib/monitoring";
import { createServiceClient } from "@/lib/supabase/service";
import { issueAccessLink, type AccessResourceType } from "@/lib/access-links/token";
import { isEmail } from "@/lib/security/validate";
import { emailIsContractor, profileIsContractor } from "@/lib/contractors/isolation";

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
  return { id: data.id, email: String(data.email).toLowerCase(), name: displayName(data), role: data.role ?? null };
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
    /** Bearer secrets (signed-link token/URL) scrubbed from the log copy. */
    redactValues?: string[];
    relatedType?: string | null;
    relatedId?: string | null;
    crmContactId?: string | null;
    /** Recipient login, when known: mirrors the email as an in-app
     *  notification so it shows on their Notifications page too. */
    recipientUserId?: string | null;
    notificationLink?: string | null;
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
    redactValues: params.redactValues ?? [],
    relatedType: params.relatedType ?? null,
    relatedId: params.relatedId ?? null,
    crmContactId: params.crmContactId ?? null,
    recipientProfileId: params.recipientUserId ?? null,
  });
  // In-app mirror (0029): created even when email is not_configured —
  // the Notifications page must not depend on Resend being set up.
  if (params.recipientUserId) {
    await createNotifications(svc, {
      orgId: params.organizationId ?? null,
      userIds: [params.recipientUserId],
      title: params.email.subject,
      link: params.notificationLink ?? "/notifications",
      type: params.template,
      relatedType: params.relatedType ?? null,
      relatedId: params.relatedId ?? null,
      actorId: params.actor?.id ?? null,
      excludeUserId: params.actor?.id ?? null,
    });
  }
  return { status };
}

/**
 * Issue a signed /access/<token> link (migration 0020) for one
 * recipient, best-effort: any failure (0020 not run yet, bad input)
 * returns null and the email falls back to its login CTA.
 */
async function accessLinkFor(
  svc: any,
  params: {
    orgId?: string | null;
    resourceType: AccessResourceType;
    resourceId: string;
    email: string;
    actor?: NotifyActor | null;
  }
): Promise<{ url: string; redactValues: string[] } | null> {
  try {
    const link = await issueAccessLink(svc, {
      orgId: params.orgId ?? null,
      resourceType: params.resourceType,
      resourceId: params.resourceId,
      email: params.email,
      createdBy: params.actor?.id ?? null,
    });
    return { url: link.url, redactValues: [link.rawToken, link.url] };
  } catch (e) {
    console.error(
      "[notify] access link issue failed:",
      e instanceof Error ? e.message : e
    );
    return null;
  }
}

/**
 * Best-effort stamp of <table>.client_email (migration 0020) so later
 * status mail and /api/access/claim can find the client by email.
 * Tolerates the column not existing yet; never throws.
 */
async function stampClientEmail(
  svc: any,
  table: "contracts" | "proposals" | "client_documents",
  id: string,
  email: string
): Promise<void> {
  try {
    const { error } = await svc
      .from(table)
      .update({ client_email: email.trim().toLowerCase() })
      .eq("id", id);
    if (error) {
      console.error(`[notify] ${table}.client_email stamp failed:`, error.message);
    }
  } catch {
    /* 0020 not run yet — the email itself still goes out */
  }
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
      recipientUserId: params.userId,
      notificationLink: "/notifications",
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

    // Internal copy: proposal owner, login CTA is fine for staff.
    // No estimated/awarded values: a member owner must not see them.
    let ownerResult: NotifyResult | null = null;
    let ownerEmail: string | null = null;
    if (!p.owner_id || p.owner_id === actor.id) {
      ownerResult = skipped("self_or_unassigned");
    } else {
      const owner = await profileContact(svc, p.owner_id);
      if (!owner) {
        ownerResult = skipped("no_recipient");
      } else {
        ownerEmail = owner.email;
        ownerResult = await sendDeduped(svc, {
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
          relatedType: "proposal", relatedId: p.id,
          crmContactId: p.crm_contact_id ?? null,
          recipientUserId: owner.id, notificationLink: "/proposals",
          organizationId: p.org_id ?? null,
          actor,
          dedupeMs: DEDUPE_MS,
        });
      }
    }

    // Client copy (signed-link parity): when proposals.client_email is
    // set (migration 0020; select * above tolerates it missing), the
    // client also gets a client-facing signed approve link — no
    // account needed. Only for in_review/submitted: won/lost/no_bid/
    // withdrawn are internal pipeline outcomes and must not go to the
    // client as an approve request. Skipped when it would duplicate
    // the owner copy or mail the actor themselves.
    const clientEmail =
      typeof p.client_email === "string" && isEmail(p.client_email.trim())
        ? p.client_email.trim().toLowerCase()
        : null;
    let clientResult: NotifyResult | null = null;
    // Contractor isolation (0037): proposal client copy/link never
    // goes to a contractor email or contractor client profile.
    const clientIsContractor = clientEmail
      ? (await emailIsContractor(svc, clientEmail)) ||
        (p.client_profile_id ? await profileIsContractor(svc, p.client_profile_id) : false)
      : false;
    if (
      clientEmail && !clientIsContractor &&
      ["in_review", "submitted"].includes(p.status) &&
      clientEmail !== ownerEmail &&
      clientEmail !== (actor.email ?? "").trim().toLowerCase()
    ) {
      // Dedupe BEFORE issuing: issuing rotates (kills) the previous
      // emailed link, so a deduped re-trigger must not rotate it.
      if (
        await alreadySent(
          svc, "proposal_client_update", clientEmail,
          `Proposal ready for your review: ${p.title || "Proposal"}`, DEDUPE_MS
        )
      ) {
        clientResult = skipped("duplicate");
      } else {
      const link = await accessLinkFor(svc, {
        orgId: p.org_id ?? null,
        resourceType: "proposal",
        resourceId: p.id,
        email: clientEmail,
        actor,
      });
      clientResult = await sendDeduped(svc, {
        to: clientEmail,
        email: proposalUpdateEmail({
          name: p.client_name ?? null,
          title: p.title || "Proposal",
          status: label(p.status),
          solicitation: p.solicitation_number ?? null,
          accessUrl: link?.url ?? null,
          clientFacing: true,
        }),
        template: "proposal_client_update",
        relatedType: "proposal", relatedId: p.id,
        crmContactId: p.crm_contact_id ?? null,
        recipientUserId: p.client_profile_id ?? null,
        notificationLink: "/client",
        organizationId: p.org_id ?? null,
        actor,
        dedupeMs: DEDUPE_MS,
        redactValues: link?.redactValues ?? [],
      });
      }
    }

    if (clientResult?.status === "sent") return clientResult;
    if (ownerResult && ownerResult.status !== "skipped") return ownerResult;
    return clientResult ?? ownerResult ?? skipped("no_recipient");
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
        "client_id,vendor_id,owner_id,paid_by,source_crm_contact_id"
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
    if (!contact) continue;
    // Contractor isolation (0037): a contractor recorded as the
    // contract client never receives the client copy/link. If they
    // are also this contract's vendor, they get the vendor copy;
    // otherwise skip to the next recipient.
    if (field === "client_id" && (await profileIsContractor(svc, id))) {
      if (contract.vendor_id === id) return { ...contact, via: "vendor_id" as const };
      continue;
    }
    return { ...contact, via: field };
  }
  return null;
}

/**
 * contracts.client_email / client_approval_status (migration 0020),
 * read separately from loadContract so a pre-0020 database (columns
 * missing) degrades to nulls instead of breaking contract mail.
 */
async function loadContractClientInfo(
  svc: any,
  contractId: string
): Promise<{ clientEmail: string | null; approvalPending: boolean }> {
  try {
    const { data, error } = await svc
      .from("contracts")
      .select("client_email,client_approval_status")
      .eq("id", contractId)
      .maybeSingle();
    if (error || !data) return { clientEmail: null, approvalPending: false };
    const email =
      typeof data.client_email === "string" && isEmail(data.client_email.trim())
        ? data.client_email.trim().toLowerCase()
        : null;
    return {
      clientEmail: email,
      approvalPending: data.client_approval_status === "pending",
    };
  } catch {
    return { clientEmail: null, approvalPending: false };
  }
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
  const { clientEmail, approvalPending } = await loadContractClientInfo(svc, contract.id);
  const title = contract.title || contract.contract_number || "Contract";

  let recipientResult: NotifyResult | null = null;
  if (recipient) {
    // Signed-link parity: the recipient views/approves via
    // /access/<token>, no login. When the recipient IS the client,
    // stamp contracts.client_email so claim + later mail find them.
    if (recipient.via === "client_id") {
      await stampClientEmail(svc, "contracts", contract.id, recipient.email);
    }
    // Dedupe before issuing — issuing rotates/kills the prior link.
    if (
      await alreadySent(
        svc, "contract_update", recipient.email,
        `Contract ${statusLabel}: ${title}`, dedupeMs
      )
    ) {
      recipientResult = skipped("duplicate");
    } else {
    // 0034 amount visibility: /access/<token> is a CLIENT view (own
    // invoices, balances, approved scope prices). Only the client may
    // receive it — a vendor/owner recipient gets the login CTA, never
    // a client link that would show client dollars.
    const link = recipient.via === "client_id"
      ? await accessLinkFor(svc, {
          orgId: contract.org_id ?? null,
          resourceType: "contract",
          resourceId: contract.id,
          email: recipient.email,
          actor,
        })
      : null;
    recipientResult = await sendDeduped(svc, {
      to: recipient.email,
      email: contractUpdateEmail({
        name: recipient.name,
        title,
        status: statusLabel,
        reference: contract.contract_number ?? null,
        accessUrl: link?.url ?? null,
        actionNeeded:
          approvalPending &&
          (recipient.via === "client_id" || recipient.email === clientEmail),
      }),
      template: "contract_update",
      relatedType: "contract", relatedId: contract.id,
      crmContactId: contract.crm_contact_id ?? contract.source_crm_contact_id ?? null,
      recipientUserId: recipient.id,
      notificationLink:
        recipient.via === "client_id" ? "/client"
        : recipient.via === "vendor_id" ? `/vendor/contracts/${contract.id}`
        : `/contracts/${contract.id}`,
      organizationId: contract.org_id ?? null,
      actor,
      dedupeMs,
      redactValues: link?.redactValues ?? [],
    });
    }
  }

  // A no-account client (contracts.client_email set, e.g. via
  // /api/access/send) who was not the resolved recipient above still
  // gets the update at their signed link.
  let clientResult: NotifyResult | null = null;
  const vendorContact = contract.vendor_id ? await profileContact(svc, contract.vendor_id) : null;
  const ownerContact = contract.owner_id ? await profileContact(svc, contract.owner_id) : null;
  if (
    clientEmail &&
    !(await emailIsContractor(svc, clientEmail)) &&
    clientEmail !== vendorContact?.email &&
    clientEmail !== ownerContact?.email &&
    clientEmail !== recipient?.email &&
    clientEmail !== (actor.email ?? "").trim().toLowerCase()
  ) {
    if (
      await alreadySent(
        svc, "contract_update", clientEmail,
        `Contract ${statusLabel}: ${title}`, dedupeMs
      )
    ) {
      clientResult = skipped("duplicate");
    } else {
    const link = await accessLinkFor(svc, {
      orgId: contract.org_id ?? null,
      resourceType: "contract",
      resourceId: contract.id,
      email: clientEmail,
      actor,
    });
    clientResult = await sendDeduped(svc, {
      to: clientEmail,
      email: contractUpdateEmail({
        name: null,
        title,
        status: statusLabel,
        reference: contract.contract_number ?? null,
        accessUrl: link?.url ?? null,
        actionNeeded: approvalPending,
      }),
      template: "contract_update",
      relatedType: "contract", relatedId: contract.id,
      crmContactId: contract.crm_contact_id ?? contract.source_crm_contact_id ?? null,
      recipientUserId: contract.client_id ?? null,
      notificationLink: "/client",
      organizationId: contract.org_id ?? null,
      actor,
      dedupeMs,
      redactValues: link?.redactValues ?? [],
    });
    }
  }

  if (clientResult?.status === "sent") return clientResult;
  if (recipientResult && recipientResult.status !== "skipped") return recipientResult;
  return clientResult ?? recipientResult ?? skipped("no_recipient");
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
      relatedType: "timesheet", relatedId: t.id,
      recipientUserId: (recipient as any).id ?? null, notificationLink: "/my-work",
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
      relatedType: "expense", relatedId: x.id,
      recipientUserId: (recipient as any).id ?? null, notificationLink: "/expenses",
      organizationId: x.org_id ?? null,
      actor,
      dedupeMs: x.status === "reimbursed" ? PAYMENT_DEDUPE_MS : DEDUPE_MS,
    });
  } catch (e) {
    captureError(e, { route: "lib/email/notify", kind: "expense" });
    return { status: "failed", reason: "exception" };
  }
}

/* ---------------- Service request status -> requester ---------------- */

const REQUEST_NOTIFY_STATUSES = [
  "in_review", "review", "approved", "in_progress", "completed",
  "closed", "cancelled", "declined",
];

/**
 * Admin changed a service request's status/stage: email + in-app
 * notify the requester with a signed tracking link (parity with the
 * confirmation email). Internal admin stages that are not client
 * meaningful (submitted/awarded) are skipped — award already emails
 * via the contract. Budget/form_data internals never leave here.
 */
export async function notifyServiceRequestStatus(
  svc: any,
  requestId: string,
  actor: NotifyActor
): Promise<NotifyResult> {
  try {
    const { data: r } = await svc
      .from("service_requests")
      .select("id,org_id,title,tracking_id,status,admin_status,requester_email,client_id,user_id,assigned_to,form_data")
      .eq("id", requestId)
      .maybeSingle();
    if (!r) return skipped("not_found");
    if (!actorCanAccessOrg(actor, r.org_id) && r.org_id) return skipped("unauthorized");
    const isManager = MANAGER_ROLES.includes(actor.role ?? "");
    if (!actor.isPlatformAdmin && !isManager && r.assigned_to !== actor.id) {
      return skipped("unauthorized");
    }
    const raw = String(r.status ?? "").toLowerCase();
    const adminRaw = String(r.admin_status ?? "").toLowerCase();
    const effective = REQUEST_NOTIFY_STATUSES.includes(raw)
      ? raw
      : REQUEST_NOTIFY_STATUSES.includes(adminRaw)
        ? adminRaw
        : null;
    if (!effective) return skipped("status_not_notified");
    const email =
      typeof r.requester_email === "string" && isEmail(r.requester_email.trim())
        ? r.requester_email.trim().toLowerCase()
        : null;
    const recipientId = r.client_id ?? r.user_id ?? null;
    const contact = recipientId ? await profileContact(svc, recipientId) : null;
    const to = email ?? contact?.email ?? null;
    // Contractor isolation (0037): request status mail + signed
    // tracking link never go to a contractor requester identity.
    if (to && ((await emailIsContractor(svc, to)) ||
        (recipientId ? await profileIsContractor(svc, recipientId) : false))) {
      return skipped("contractor_isolation");
    }
    if (!to || to === (actor.email ?? "").trim().toLowerCase()) {
      return skipped("no_recipient");
    }
    const title = r.title || "Service request";
    const statusLabel = label(effective);
    if (
      await alreadySent(
        svc, "service_request_update", to,
        `Service request ${statusLabel}: ${title}`, DEDUPE_MS
      )
    ) {
      return skipped("duplicate");
    }
    const link = await accessLinkFor(svc, {
      orgId: r.org_id ?? null,
      resourceType: "service_request",
      resourceId: r.id,
      email: to,
      actor,
    });
    let crmContactId: string | null = null;
    try {
      const { data } = await svc.from("service_requests")
        .select("crm_contact_id").eq("id", r.id).maybeSingle();
      crmContactId = data?.crm_contact_id ?? null;
    } catch { /* pre-0029 */ }
    return await sendDeduped(svc, {
      to,
      email: serviceRequestUpdateEmail({
        name: contact?.name ?? (typeof r.form_data?.name === "string" ? r.form_data.name : null),
        title, status: statusLabel, tracking: r.tracking_id ?? null,
        accessUrl: link?.url ?? null,
      }),
      template: "service_request_update",
      relatedType: "service_request", relatedId: r.id, crmContactId,
      recipientUserId: contact?.id ?? recipientId,
      notificationLink: "/client",
      organizationId: r.org_id ?? null,
      actor,
      dedupeMs: DEDUPE_MS,
      redactValues: link?.redactValues ?? [],
    });
  } catch (e) {
    captureError(e, { route: "lib/email/notify", kind: "service_request" });
    return { status: "failed", reason: "exception" };
  }
}
