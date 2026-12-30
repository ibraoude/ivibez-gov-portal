/* eslint-disable @typescript-eslint/no-explicit-any -- client_review_*
   tables are not in the generated Database types yet. */
// lib/client-reviews/server.ts — server-only review-request creation.
// Asked of EVERY client after contract completion / invoice paid, same
// wording, no gating on expected rating. Idempotent: one live request
// per contract (or per invoice without a contract) — the manual staff
// action, the completion/payment hooks, and the cron scan can all fire
// safely; an existing request is returned, never duplicated or re-asked
// (reminders are an explicit staff action).
import {
  accessTokenTtlDays,
  generateAccessToken,
  hashAccessToken,
} from "@/lib/access-links/token";
import { siteBaseUrl } from "@/lib/email/templates";
import { sendRenderedEmail } from "@/lib/email/send";
import { emailIsContractor, profileIsContractor } from "@/lib/contractors/isolation";
import { createNotifications, profileIdForEmail } from "@/lib/notifications/create";
import { isEmail } from "@/lib/security/validate";
import { clientAgreementMigrationHint } from "@/lib/client-agreements/server";
import { CLIENT_REVIEW_REQUEST_COLUMNS } from "./content";
import { clientReviewRequestEmail } from "./email";

export type ReviewTrigger =
  | "contract_completed"
  | "invoice_paid"
  | "manual";

export interface ReviewRequestResult {
  request: any;
  created: boolean;
  emailStatus: string | null;
  /** Why no request was created (no email, contractor, not eligible…). */
  skipped?: string;
}

interface Target {
  orgId: string | null;
  contractId: string | null;
  invoiceId: string | null;
  crmContactId: string | null;
  clientProfileId: string | null;
  company: string | null;
  contact: string | null;
  email: string | null;
  contractTitle: string | null;
  assignedTo: string | null;
}

async function enrichFromCrm(svc: any, t: Target): Promise<void> {
  if (!t.crmContactId) return;
  const { data: crm } = await svc
    .from("crm_contacts")
    .select("id,org_id,name,company,email,owner_id")
    .eq("id", t.crmContactId)
    .maybeSingle();
  if (!crm) return;
  t.company = t.company ?? crm.company ?? null;
  t.contact = t.contact ?? crm.name ?? null;
  t.email = t.email ?? crm.email ?? null;
  t.assignedTo = t.assignedTo ?? crm.owner_id ?? null;
  t.orgId = t.orgId ?? crm.org_id ?? null;
}

async function targetFromContract(
  svc: any,
  contractId: string
): Promise<Target | null> {
  let { data: c, error } = await svc
    .from("contracts")
    .select(
      "id,org_id,title,client_id,client_email,crm_contact_id," +
        "source_crm_contact_id,owner_id,entity_name,status"
    )
    .eq("id", contractId)
    .maybeSingle();
  if (error) {
    ({ data: c, error } = await svc
      .from("contracts")
      .select("id,org_id,title,client_id,owner_id,status")
      .eq("id", contractId)
      .maybeSingle());
  }
  if (error || !c) return null;
  const t: Target = {
    orgId: c.org_id ?? null,
    contractId: c.id,
    invoiceId: null,
    crmContactId: c.crm_contact_id ?? c.source_crm_contact_id ?? null,
    clientProfileId: c.client_id ?? null,
    company: c.entity_name ?? null,
    contact: null,
    email: c.client_email ?? null,
    contractTitle: c.title ?? null,
    assignedTo: c.owner_id ?? null,
  };
  await enrichFromCrm(svc, t);
  return t;
}

async function targetFromInvoice(
  svc: any,
  invoiceId: string
): Promise<Target | null> {
  const { data: inv, error } = await svc
    .from("invoices")
    .select(
      "id,org_id,invoice_number,status,client_profile_id,crm_contact_id," +
        "contract_id,billing_name,billing_email,assigned_to"
    )
    .eq("id", invoiceId)
    .maybeSingle();
  if (error || !inv) return null;
  // Prefer the contract as the review subject when there is one, so a
  // completed contract + its paid invoice produce ONE ask, not two.
  if (inv.contract_id) {
    const fromContract = await targetFromContract(svc, inv.contract_id);
    if (fromContract) {
      fromContract.invoiceId = inv.id;
      fromContract.email = fromContract.email ?? inv.billing_email ?? null;
      fromContract.contact =
        fromContract.contact ?? inv.billing_name ?? null;
      fromContract.clientProfileId =
        fromContract.clientProfileId ?? inv.client_profile_id ?? null;
      fromContract.crmContactId =
        fromContract.crmContactId ?? inv.crm_contact_id ?? null;
      fromContract.assignedTo =
        fromContract.assignedTo ?? inv.assigned_to ?? null;
      return fromContract;
    }
  }
  const t: Target = {
    orgId: inv.org_id ?? null,
    contractId: null,
    invoiceId: inv.id,
    crmContactId: inv.crm_contact_id ?? null,
    clientProfileId: inv.client_profile_id ?? null,
    company: null,
    contact: inv.billing_name ?? null,
    email: inv.billing_email ?? null,
    contractTitle: inv.invoice_number
      ? `Invoice ${inv.invoice_number}`
      : null,
    assignedTo: inv.assigned_to ?? null,
  };
  await enrichFromCrm(svc, t);
  return t;
}

async function findExisting(svc: any, t: Target): Promise<any | null> {
  let q = svc
    .from("client_review_requests")
    .select(CLIENT_REVIEW_REQUEST_COLUMNS)
    .neq("status", "revoked")
    .order("created_at", { ascending: false })
    .limit(1);
  if (t.contractId) q = q.eq("contract_id", t.contractId);
  else if (t.invoiceId) q = q.eq("invoice_id", t.invoiceId).is("contract_id", null);
  else return null;
  const { data, error } = await q.maybeSingle();
  if (error) throw new Error(clientAgreementMigrationHint(error.message));
  return data ?? null;
}

/**
 * Create + email a review request for a contract or invoice. Safe to
 * call from completion/payment hooks and the cron scan: returns the
 * existing request (created=false, no email) when one already exists.
 * Never sends to a contractor email/login (0037 isolation).
 */
export async function requestClientReview(
  svc: any,
  input: {
    contractId?: string | null;
    invoiceId?: string | null;
    trigger: ReviewTrigger;
    requestedBy?: string | null;
    requestedByEmail?: string | null;
    /** Manual staff ask may name the recipient explicitly. */
    emailOverride?: string | null;
    contactOverride?: string | null;
    companyOverride?: string | null;
  }
): Promise<ReviewRequestResult> {
  const target = input.contractId
    ? await targetFromContract(svc, input.contractId)
    : input.invoiceId
      ? await targetFromInvoice(svc, input.invoiceId)
      : null;
  if (!target) {
    return {
      request: null,
      created: false,
      emailStatus: null,
      skipped: "contract/invoice not found",
    };
  }
  if (input.emailOverride) target.email = input.emailOverride;
  if (input.contactOverride) target.contact = input.contactOverride;
  if (input.companyOverride) target.company = input.companyOverride;

  const existing = await findExisting(svc, target);
  if (existing) {
    return { request: existing, created: false, emailStatus: null };
  }

  const email = (target.email ?? "").trim().toLowerCase();
  if (!isEmail(email)) {
    return {
      request: null,
      created: false,
      emailStatus: null,
      skipped: "no client email on the record",
    };
  }
  if (await emailIsContractor(svc, email)) {
    return {
      request: null,
      created: false,
      emailStatus: null,
      skipped: "recipient is a contractor (isolation)",
    };
  }
  if (!target.clientProfileId) {
    target.clientProfileId = await profileIdForEmail(svc, email);
  }
  if (
    target.clientProfileId &&
    (await profileIsContractor(svc, target.clientProfileId))
  ) {
    return {
      request: null,
      created: false,
      emailStatus: null,
      skipped: "client profile is a contractor login (isolation)",
    };
  }

  const rawToken = generateAccessToken();
  const expiresAt = new Date(
    Date.now() + accessTokenTtlDays(60) * 24 * 60 * 60 * 1000
  ).toISOString();
  const { data: request, error } = await svc
    .from("client_review_requests")
    .insert({
      org_id: target.orgId,
      contract_id: target.contractId,
      invoice_id: target.invoiceId,
      crm_contact_id: target.crmContactId,
      client_profile_id: target.clientProfileId,
      client_company: target.company,
      client_contact: target.contact,
      client_email: email,
      contract_title: target.contractTitle,
      trigger_source: input.trigger,
      status: "sent",
      assigned_to: target.assignedTo,
      recipient_email: email,
      requested_by: input.requestedBy ?? null,
      token_hash: hashAccessToken(rawToken),
      token_expires_at: expiresAt,
    })
    .select(CLIENT_REVIEW_REQUEST_COLUMNS)
    .single();
  if (error) {
    // Unique-index race: a parallel trigger created it first.
    const raced = await findExisting(svc, target).catch(() => null);
    if (raced) return { request: raced, created: false, emailStatus: null };
    throw new Error(clientAgreementMigrationHint(error.message));
  }

  const emailStatus = await emailReviewRequest(svc, request, rawToken, {
    sentBy: input.requestedBy ?? null,
    sentByEmail: input.requestedByEmail ?? null,
  });
  return { request, created: true, emailStatus };
}

/** Email (or re-email on reminder) the signed review link. */
export async function emailReviewRequest(
  svc: any,
  request: any,
  rawToken: string,
  opts: {
    sentBy?: string | null;
    sentByEmail?: string | null;
    reminder?: boolean;
  } = {}
): Promise<string> {
  const reviewUrl = `${siteBaseUrl()}/review/${rawToken}`;
  const emailStatus = await sendRenderedEmail({
    to: request.recipient_email,
    email: clientReviewRequestEmail({
      name: request.client_contact,
      contractTitle: request.contract_title,
      reviewUrl,
      expiresAt: request.token_expires_at,
      reminder: opts.reminder,
    }),
    template: opts.reminder
      ? "client_review_reminder"
      : "client_review_request",
    organizationId: request.org_id,
    sentBy: opts.sentBy ?? null,
    sentByEmail: opts.sentByEmail ?? null,
    redactValues: [rawToken, reviewUrl],
    relatedType: "client_review_request",
    relatedId: request.id,
    crmContactId: request.crm_contact_id ?? null,
    recipientProfileId: request.client_profile_id ?? null,
  });
  if (request.client_profile_id) {
    await createNotifications(svc, {
      orgId: request.org_id,
      userIds: [request.client_profile_id],
      title: "How did we do?",
      body: "Share a quick star rating and comment from your client portal.",
      link: "/client",
      type: "client_review_request",
      relatedType: "client_review_request",
      relatedId: request.id,
      actorId: opts.sentBy ?? null,
      excludeUserId: opts.sentBy ?? null,
    });
  }
  return emailStatus;
}

/** Rotate the token and re-email (staff reminder). */
export async function remindClientReview(
  svc: any,
  request: any,
  opts: { sentBy?: string | null; sentByEmail?: string | null } = {}
): Promise<{ emailStatus: string; expiresAt: string }> {
  const email = String(request.recipient_email ?? "")
    .trim()
    .toLowerCase();
  if (await emailIsContractor(svc, email)) {
    throw new Error(
      "That email belongs to a contractor. Review requests are never sent to contractor logins."
    );
  }
  const rawToken = generateAccessToken();
  const expiresAt = new Date(
    Date.now() + accessTokenTtlDays(60) * 24 * 60 * 60 * 1000
  ).toISOString();
  const now = new Date().toISOString();
  const { data: updated, error } = await svc
    .from("client_review_requests")
    .update({
      token_hash: hashAccessToken(rawToken),
      token_expires_at: expiresAt,
      reminder_count: (request.reminder_count ?? 0) + 1,
      last_reminder_at: now,
      updated_at: now,
    })
    .eq("id", request.id)
    .eq("status", "sent")
    .select(CLIENT_REVIEW_REQUEST_COLUMNS)
    .maybeSingle();
  if (error) throw new Error(clientAgreementMigrationHint(error.message));
  if (!updated) throw new Error("This review request is no longer open.");
  const emailStatus = await emailReviewRequest(svc, updated, rawToken, {
    ...opts,
    reminder: true,
  });
  return { emailStatus, expiresAt };
}
