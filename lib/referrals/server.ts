/* eslint-disable @typescript-eslint/no-explicit-any -- 0035 tables are not in generated Database types yet. */
// lib/referrals/server.ts — server-only referral core (migration 0035).
// Public routes and the admin API share this so partner/code/token,
// CRM/Inbox/request linking, duplicate handling and emails behave the
// same however a referral arrives. All writes go through the
// service-role client AFTER the calling route has done its own
// captcha/auth/role checks; anon has no direct table access.
import crypto from "node:crypto";
import { siteBaseUrl } from "@/lib/email/templates";
import { sendRenderedEmail, ADMIN_EMAIL } from "@/lib/email/send";
import { notifyOrgAdmins } from "@/lib/notifications/create";
import { escapeFilterValue } from "@/lib/security/validate";
import {
  REFERRAL_TYPE_LABELS, SELLER_REFERRAL_REWARD, referralSharePath,
  type ReferralType,
} from "./shared";
import {
  referralAdminAlertEmail, referralPartnerLinkEmail,
  referralReceivedRefereeEmail, referralReceivedReferrerEmail,
  referralStatusUpdateEmail,
} from "./emails";
import type { ReferralStatus, RewardStatus } from "./shared";

export const REFERRAL_STATUS_TOKEN_TTL_DAYS = 180;

export function hashReferralToken(token: string): string {
  return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O/1/I/L
export function generateReferralCode(): string {
  const bytes = crypto.randomBytes(6);
  let tail = "";
  for (const b of bytes) tail += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return `IVB-${tail}`;
}

export function normalizeReferralCode(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const code = v.trim().toUpperCase().replace(/\s+/g, "");
  return /^[A-Z0-9-]{4,32}$/.test(code) ? code : null;
}

export function referralShareUrl(code: string): string {
  return `${siteBaseUrl()}${referralSharePath(code)}`;
}
export function referralStatusUrl(rawToken: string): string {
  return `${siteBaseUrl()}/referral-status/${rawToken}`;
}

/** The single operating org public forms file under (contact pattern). */
export async function operatingOrgId(svc: any): Promise<string | null> {
  const { data } = await svc
    .from("organizations").select("id")
    .order("created_at", { ascending: true }).limit(1).maybeSingle();
  return data?.id ?? null;
}

/**
 * Issue (rotate) the partner's signed status link. Returns the raw
 * token for the email/URL only — the DB keeps its SHA-256 hash.
 */
export async function issueReferralStatusToken(
  svc: any, partnerId: string
): Promise<{ rawToken: string; url: string; expiresAt: string }> {
  const rawToken = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(
    Date.now() + REFERRAL_STATUS_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000
  ).toISOString();
  const { error } = await svc.from("referral_partners").update({
    status_token_hash: hashReferralToken(rawToken),
    status_token_expires_at: expiresAt,
    status_token_last_used_at: null,
  }).eq("id", partnerId);
  if (error) throw new Error(`referral status link issue failed: ${error.message}`);
  return { rawToken, url: referralStatusUrl(rawToken), expiresAt };
}

/** Resolve a raw status token to its partner. Fails closed. */
export async function resolveReferralStatusToken(
  svc: any, rawToken: string | null | undefined
): Promise<{ ok: true; partner: any } | { ok: false }> {
  if (!rawToken || !/^[a-f0-9]{64}$/i.test(rawToken)) return { ok: false };
  const { data: partner, error } = await svc
    .from("referral_partners")
    .select("id,org_id,code,name,email,phone,company,status," +
      "status_token_hash,status_token_expires_at,created_at")
    .eq("status_token_hash", hashReferralToken(rawToken))
    .maybeSingle();
  if (error || !partner) return { ok: false };
  const expected = Buffer.from(String(partner.status_token_hash ?? ""), "hex");
  const actual = Buffer.from(hashReferralToken(rawToken), "hex");
  if (expected.length !== actual.length ||
      !crypto.timingSafeEqual(expected, actual)) return { ok: false };
  const expiresMs = new Date(partner.status_token_expires_at).getTime();
  if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
    return { ok: false };
  }
  await svc.from("referral_partners")
    .update({ status_token_last_used_at: new Date().toISOString() })
    .eq("id", partner.id)
    .then(() => undefined, () => undefined);
  return { ok: true, partner };
}

export interface PartnerInput {
  orgId: string | null;
  name: string;
  email: string; // already lowercased + validated
  phone?: string | null;
  company?: string | null;
  /** Proven login id only (auth session / verified claim). */
  profileId?: string | null;
}

/**
 * Find-or-create the referrer record (one per org+email). A paused
 * partner stays paused — public re-registration does not un-pause.
 * profile_id is only ever filled from proven auth, never overwritten.
 */
export async function ensureReferralPartner(
  svc: any, input: PartnerInput
): Promise<{ partner: any; created: boolean }> {
  let query = svc.from("referral_partners").select("*")
    .ilike("email", escapeFilterValue(input.email)).limit(1);
  query = input.orgId ? query.eq("org_id", input.orgId)
                      : query.is("org_id", null);
  const { data: existing } = await query.maybeSingle();
  if (existing) {
    const patch: Record<string, unknown> = {};
    if (input.phone && !existing.phone) patch.phone = input.phone;
    if (input.company && !existing.company) patch.company = input.company;
    if (input.profileId && !existing.profile_id) {
      patch.profile_id = input.profileId;
    }
    if (Object.keys(patch).length) {
      const { data } = await svc.from("referral_partners")
        .update(patch).eq("id", existing.id).select("*").single();
      if (data) return { partner: data, created: false };
    }
    return { partner: existing, created: false };
  }
  // Create with a fresh code; retry on the (rare) code collision.
  for (let attempt = 0; attempt < 5; attempt++) {
    const { data, error } = await svc.from("referral_partners").insert({
      org_id: input.orgId,
      code: generateReferralCode(),
      name: input.name,
      email: input.email,
      phone: input.phone ?? null,
      company: input.company ?? null,
      profile_id: input.profileId ?? null,
      status: "active",
      default_reward_amount: SELLER_REFERRAL_REWARD,
    }).select("*").single();
    if (!error && data) return { partner: data, created: true };
    if (error && !/duplicate|unique/i.test(error.message)) {
      throw new Error(`referral partner create failed: ${error.message}`);
    }
    // Unique email raced us: re-read and return that row.
    let again = svc.from("referral_partners").select("*")
      .ilike("email", escapeFilterValue(input.email)).limit(1);
    again = input.orgId ? again.eq("org_id", input.orgId)
                        : again.is("org_id", null);
    const { data: raced } = await again.maybeSingle();
    if (raced) return { partner: raced, created: false };
  }
  throw new Error("referral partner create failed: code collision");
}

export async function partnerByCode(
  svc: any, orgId: string | null, code: string
): Promise<any | null> {
  let query = svc.from("referral_partners").select("*")
    .eq("code", code).limit(1);
  if (orgId) query = query.eq("org_id", orgId);
  const { data } = await query.maybeSingle();
  return data ?? null;
}

/** CRM contact dedupe by org+email (contact/record-website-lead pattern). */
export async function ensureCrmContact(
  svc: any,
  input: {
    orgId: string | null; name: string; email: string | null;
    phone?: string | null; company?: string | null;
    kind: "lead" | "contact"; serviceInterest?: string | null;
    profileId?: string | null;
  }
): Promise<string | null> {
  if (!input.orgId || !input.email) return null;
  const { data: existing } = await svc.from("crm_contacts")
    .select("id,profile_id").eq("org_id", input.orgId)
    .ilike("email", escapeFilterValue(input.email))
    .limit(1).maybeSingle();
  if (existing) {
    if (input.profileId && !existing.profile_id) {
      await svc.from("crm_contacts")
        .update({ profile_id: input.profileId })
        .eq("id", existing.id).is("profile_id", null)
        .then(() => undefined, () => undefined);
    }
    return existing.id;
  }
  const row: Record<string, unknown> = {
    org_id: input.orgId, kind: input.kind, name: input.name,
    company: input.company ?? null, email: input.email,
    phone: input.phone ?? null, source: "referral",
    service_interest: input.serviceInterest ?? null, status: "new",
    ...(input.profileId ? { profile_id: input.profileId } : {}),
  };
  let { data, error } = await svc.from("crm_contacts")
    .insert(row).select("id").single();
  if (error && input.profileId) {
    delete row.profile_id; // pre-0029
    ({ data, error } = await svc.from("crm_contacts")
      .insert(row).select("id").single());
  }
  if (error) {
    console.error("[referrals] CRM insert failed:", error.message);
    return null;
  }
  return data?.id ?? null;
}

export async function logReferralEvent(
  svc: any,
  input: {
    orgId: string | null; referralId: string; eventType: string;
    fromStatus?: string | null; toStatus?: string | null;
    note?: string | null; actorId?: string | null;
    actorEmail?: string | null; metadata?: Record<string, unknown>;
  }
): Promise<void> {
  try {
    const { error } = await svc.from("referral_events").insert({
      org_id: input.orgId, referral_id: input.referralId,
      event_type: input.eventType,
      from_status: input.fromStatus ?? null,
      to_status: input.toStatus ?? null,
      note: input.note ?? null,
      actor_id: input.actorId ?? null,
      actor_email: input.actorEmail ?? null,
      metadata: input.metadata ?? {},
    });
    if (error) console.error("[referrals] event insert failed:", error.message);
  } catch (e) {
    console.error("[referrals] event insert failed:", (e as Error).message);
  }
}

export interface ReferralSubmitInput {
  orgId: string | null;
  partner: any;
  referralType: ReferralType;
  source: "public_form" | "share_link" | "admin" | "signed_link";
  refereeName: string;
  refereeEmail: string | null;
  refereePhone: string | null;
  refereeCompany: string | null;
  serviceInterest: string | null;
  propertyAddress: string | null;
  message: string | null;
  consentConfirmed: boolean;
  /** Staff actor for admin-created referrals. */
  actorId?: string | null;
  actorEmail?: string | null;
  assignedTo?: string | null;
  rewardAmount?: number | null;
  /** Email the referee a confirmation (share-link self-submit). */
  confirmReferee?: boolean;
}

export interface ReferralSubmitResult {
  referral: any;
  duplicate: boolean;
  /** Same partner already has this referee open — no new row created. */
  alreadyOnFile: boolean;
}

/**
 * Create the referral + everything it links to: CRM contacts (referee
 * lead + referrer), a service request (service/general) or seller lead
 * (seller), dashboard Inbox row, reverse referral_id links, history
 * event, admin alert + referrer confirmation (fresh signed status
 * link) + optional referee confirmation, in-app admin notification.
 * Link/email failures are logged, never lose the referral row.
 */
export async function createReferral(
  svc: any, input: ReferralSubmitInput
): Promise<ReferralSubmitResult> {
  const { orgId, partner } = input;

  // Duplicate rules (referral terms): earlier referral takes priority.
  let duplicateOf: any = null;
  let alreadyOnFile: any = null;
  const openStatuses = ["new", "contacted", "qualified", "quoted", "converted"];
  if (input.refereeEmail || input.propertyAddress) {
    let q = svc.from("referrals")
      .select("id,partner_id,status,referee_email,property_address,created_at")
      .in("status", openStatuses)
      .order("created_at", { ascending: true }).limit(20);
    q = orgId ? q.eq("org_id", orgId) : q.is("org_id", null);
    if (input.refereeEmail) {
      q = q.ilike("referee_email", escapeFilterValue(input.refereeEmail));
    } else {
      q = q.ilike("property_address",
        escapeFilterValue(input.propertyAddress as string));
    }
    const { data: prior } = await q;
    const rows = (prior ?? []).filter((r: any) =>
      input.refereeEmail
        ? String(r.referee_email ?? "").toLowerCase() === input.refereeEmail
        : String(r.property_address ?? "").trim().toLowerCase() ===
          String(input.propertyAddress).trim().toLowerCase());
    if (rows.length) {
      if (rows[0].partner_id === partner.id) alreadyOnFile = rows[0];
      else duplicateOf = rows[0];
    }
  }
  if (alreadyOnFile) {
    const { data } = await svc.from("referrals")
      .select("*").eq("id", alreadyOnFile.id).single();
    return { referral: data ?? alreadyOnFile, duplicate: false, alreadyOnFile: true };
  }

  const rewardAmount = input.rewardAmount !== undefined
    ? input.rewardAmount
    : input.referralType === "seller"
      ? Number(partner.default_reward_amount ?? SELLER_REFERRAL_REWARD)
      // Service/general rewards are confirmed by admin in writing —
      // never auto-promised from the partner default.
      : null;

  const { data: referral, error } = await svc.from("referrals").insert({
    org_id: orgId,
    partner_id: partner.id,
    code_used: partner.code,
    referral_type: input.referralType,
    source: input.source,
    referrer_name: partner.name,
    referrer_email: partner.email,
    referrer_phone: partner.phone ?? null,
    referee_name: input.refereeName,
    referee_email: input.refereeEmail,
    referee_phone: input.refereePhone,
    referee_company: input.refereeCompany,
    service_interest: input.serviceInterest,
    property_address: input.propertyAddress,
    message: input.message,
    consent_confirmed: input.consentConfirmed,
    status: duplicateOf ? "duplicate" : "new",
    assigned_to: input.assignedTo ?? null,
    duplicate_of_id: duplicateOf?.id ?? null,
    reward_amount: duplicateOf ? null : rewardAmount,
    reward_status: duplicateOf ? "not_eligible" : "pending",
    created_by: input.actorId ?? null,
  }).select("*").single();
  if (error || !referral) {
    throw new Error(`referral create failed: ${error?.message ?? "no row"}`);
  }

  // CRM: referee as lead, referrer as contact; both point at referral.
  const refereeCrmId = await ensureCrmContact(svc, {
    orgId, name: input.refereeName, email: input.refereeEmail,
    phone: input.refereePhone, company: input.refereeCompany,
    kind: "lead", serviceInterest: input.serviceInterest,
  });
  const referrerCrmId = await ensureCrmContact(svc, {
    orgId, name: partner.name, email: partner.email,
    phone: partner.phone, company: partner.company, kind: "contact",
    profileId: partner.profile_id ?? null,
  });
  if (referrerCrmId && !partner.crm_contact_id) {
    await svc.from("referral_partners")
      .update({ crm_contact_id: referrerCrmId }).eq("id", partner.id)
      .then(() => undefined, () => undefined);
  }
  for (const crmId of [refereeCrmId, referrerCrmId]) {
    if (!crmId) continue;
    await svc.from("crm_contacts")
      .update({ referral_id: referral.id, last_contact_at: new Date().toISOString() })
      .eq("id", crmId)
      .then(() => undefined, () => undefined);
  }
  if (refereeCrmId) {
    await svc.from("crm_notes").insert({
      org_id: orgId, contact_id: refereeCrmId,
      body: `Referred by ${partner.name} (${partner.email}, code ${partner.code})` +
        ` — ${REFERRAL_TYPE_LABELS[input.referralType]}` +
        `${input.propertyAddress ? ` · ${input.propertyAddress}` : ""}` +
        `${input.serviceInterest ? ` · ${input.serviceInterest}` : ""}` +
        `${input.message ? `\n${input.message}` : ""}`,
    }).then(() => undefined, () => undefined);
  }

  // Worked record: service request (service/general) or seller lead.
  let serviceRequestId: string | null = null;
  let sellerLeadId: string | null = null;
  if (!duplicateOf && input.referralType !== "seller" && input.refereeEmail) {
    const tracking = `REQ-${new Date().getFullYear()}-` +
      crypto.randomBytes(3).toString("hex").toUpperCase();
    const { data: sr, error: srError } = await svc
      .from("service_requests").insert({
        org_id: orgId, submitted_by: null, client_id: null,
        requester_email: input.refereeEmail,
        title: `${input.serviceInterest || "Service"} request — ` +
          `${input.refereeCompany || input.refereeName} (referral)`,
        description: input.message ||
          `Referred by ${partner.name} (${partner.code}).`,
        status: "pending", tracking_id: tracking,
        gov_type: "commercial",
        crm_contact_id: refereeCrmId,
        referral_id: referral.id,
        form_data: {
          source: "referral", referral_id: referral.id,
          referral_code: partner.code, referrer_name: partner.name,
          name: input.refereeName, company: input.refereeCompany,
          phone: input.refereePhone, service: input.serviceInterest,
          account_offered: true,
        },
      }).select("id").single();
    if (srError) {
      console.error("[referrals] service request insert failed:", srError.message);
    } else serviceRequestId = sr?.id ?? null;
  }
  if (!duplicateOf && input.referralType === "seller") {
    const [first, ...rest] = input.refereeName.trim().split(/\s+/);
    const { data: lead, error: leadError } = await svc
      .from("seller_leads").insert({
        first_name: first || input.refereeName,
        last_name: rest.join(" ") || null,
        email: input.refereeEmail,
        cell_phone: input.refereePhone,
        property_address: input.propertyAddress,
        lead_source: `referral:${partner.code}`,
        deal_notes: `Referred by ${partner.name} (${partner.email}).` +
          `${input.message ? `\n${input.message}` : ""}`,
        referral_id: referral.id,
      }).select("id").single();
    if (leadError) {
      console.error("[referrals] seller lead insert failed:", leadError.message);
    } else {
      sellerLeadId = lead?.id ?? null;
      // 0031 back-links (best effort; columns may predate a database).
      await svc.from("seller_leads").update({
        org_id: orgId, crm_contact_id: refereeCrmId,
      }).eq("id", sellerLeadId)
        .then(() => undefined, () => undefined);
    }
  }

  // Dashboard Inbox row (referee is the lead; referrer in the body).
  const detail = input.referralType === "seller"
    ? input.propertyAddress : input.serviceInterest;
  const inboxEmail = input.refereeEmail || partner.email;
  const { data: inbox, error: inboxError } = await svc
    .from("inbox_messages").insert({
      org_id: orgId,
      name: input.refereeName,
      company: input.refereeCompany,
      email: inboxEmail,
      phone: input.refereePhone,
      service: REFERRAL_TYPE_LABELS[input.referralType],
      subject: `${duplicateOf ? "Duplicate referral" : "New referral"}: ` +
        `${input.refereeName} via ${partner.name} (${partner.code})`,
      message:
        `Referrer: ${partner.name} <${partner.email}> (code ${partner.code})\n` +
        `Referred: ${input.refereeName}` +
        `${input.refereeEmail ? ` <${input.refereeEmail}>` : ""}` +
        `${input.refereePhone ? ` · ${input.refereePhone}` : ""}\n` +
        `Type: ${REFERRAL_TYPE_LABELS[input.referralType]}` +
        `${detail ? `\nDetail: ${detail}` : ""}` +
        `${input.message ? `\n\n${input.message}` : ""}` +
        `\n\nOpen the referral: /referrals/${referral.id}`,
      source_page: "/referral-form",
      status: "unread",
      email_notification_status: "queued",
      client_confirmation_status: "queued",
      crm_contact_id: refereeCrmId,
      referral_id: referral.id,
      service_request_id: serviceRequestId,
      seller_lead_id: sellerLeadId,
    }).select("id").single();
  if (inboxError) {
    console.error("[referrals] inbox insert failed:", inboxError.message);
  }
  const inboxId = inbox?.id ?? null;
  if (sellerLeadId && inboxId) {
    await svc.from("seller_leads")
      .update({ inbox_message_id: inboxId }).eq("id", sellerLeadId)
      .then(() => undefined, () => undefined);
  }

  const linkPatch = {
    crm_contact_id: refereeCrmId,
    referrer_crm_contact_id: referrerCrmId,
    inbox_message_id: inboxId,
    service_request_id: serviceRequestId,
    seller_lead_id: sellerLeadId,
  };
  const { data: linked } = await svc.from("referrals")
    .update(linkPatch).eq("id", referral.id).select("*").single();
  const finalReferral = linked ?? { ...referral, ...linkPatch };

  await logReferralEvent(svc, {
    orgId, referralId: referral.id, eventType: "created",
    toStatus: finalReferral.status,
    note: duplicateOf
      ? `Filed as duplicate of earlier referral ${duplicateOf.id}.`
      : `Referral received via ${input.source} (code ${partner.code}).`,
    actorId: input.actorId ?? null, actorEmail: input.actorEmail ?? null,
    metadata: {
      source: input.source, code: partner.code,
      service_request_id: serviceRequestId, seller_lead_id: sellerLeadId,
      inbox_message_id: inboxId, crm_contact_id: refereeCrmId,
    },
  });

  // Emails (logged in Email Log, related to the referral record).
  const adminStatus = await sendRenderedEmail({
    to: ADMIN_EMAIL,
    replyTo: input.refereeEmail || partner.email,
    template: "referral_admin_alert",
    organizationId: orgId,
    relatedType: "referral", relatedId: referral.id,
    crmContactId: refereeCrmId,
    email: referralAdminAlertEmail({
      referralId: referral.id,
      referrerName: partner.name, referrerEmail: partner.email,
      refereeName: input.refereeName,
      refereeEmail: input.refereeEmail, refereePhone: input.refereePhone,
      referralTypeLabel: REFERRAL_TYPE_LABELS[input.referralType],
      detail, message: input.message, duplicate: Boolean(duplicateOf),
    }),
  });

  let referrerStatus = "not_configured";
  try {
    const link = await issueReferralStatusToken(svc, partner.id);
    referrerStatus = await sendRenderedEmail({
      to: partner.email,
      template: "referral_received_referrer",
      organizationId: orgId,
      relatedType: "referral", relatedId: referral.id,
      crmContactId: referrerCrmId,
      recipientProfileId: partner.profile_id ?? null,
      redactValues: [link.rawToken, link.url],
      email: referralReceivedReferrerEmail({
        referrerName: partner.name,
        refereeName: input.refereeName,
        referralTypeLabel: REFERRAL_TYPE_LABELS[input.referralType],
        code: partner.code,
        shareUrl: referralShareUrl(partner.code),
        statusUrl: link.url,
        rewardAmount: duplicateOf ? null : rewardAmount,
      }),
    });
  } catch (e) {
    console.error("[referrals] referrer email failed:", (e as Error).message);
  }

  let refereeStatus = "not_configured";
  if (input.confirmReferee && input.refereeEmail) {
    refereeStatus = await sendRenderedEmail({
      to: input.refereeEmail,
      template: "referral_received_referee",
      organizationId: orgId,
      relatedType: "referral", relatedId: referral.id,
      crmContactId: refereeCrmId,
      email: referralReceivedRefereeEmail({
        refereeName: input.refereeName,
        referrerName: partner.name,
        serviceInterest: input.serviceInterest,
      }),
    });
  }

  if (inboxId) {
    await svc.from("inbox_messages").update({
      email_notification_status: adminStatus,
      client_confirmation_status:
        input.confirmReferee ? refereeStatus : referrerStatus,
    }).eq("id", inboxId).then(() => undefined, () => undefined);
  }
  await notifyOrgAdmins(svc, {
    orgId,
    title: `${duplicateOf ? "Duplicate referral" : "New referral"} — ${input.refereeName}`,
    body: `${partner.name} referred ${input.refereeName} ` +
      `(${REFERRAL_TYPE_LABELS[input.referralType]}).`,
    link: `/referrals/${referral.id}`,
    type: "referral",
    relatedType: "referral", relatedId: referral.id,
    extraUserIds: input.assignedTo ? [input.assignedTo] : [],
  });

  return {
    referral: finalReferral,
    duplicate: Boolean(duplicateOf),
    alreadyOnFile: false,
  };
}

/** Email the partner their code/share link + a fresh status link. */
export async function emailPartnerLink(
  svc: any, partner: any, relatedReferralId?: string | null
): Promise<{ status: string; rawToken: string; statusUrl: string }> {
  const link = await issueReferralStatusToken(svc, partner.id);
  const status = await sendRenderedEmail({
    to: partner.email,
    template: "referral_partner_link",
    organizationId: partner.org_id ?? null,
    relatedType: "referral",
    relatedId: relatedReferralId ?? null,
    crmContactId: partner.crm_contact_id ?? null,
    recipientProfileId: partner.profile_id ?? null,
    redactValues: [link.rawToken, link.url],
    email: referralPartnerLinkEmail({
      name: partner.name, code: partner.code,
      shareUrl: referralShareUrl(partner.code), statusUrl: link.url,
    }),
  });
  return { status, rawToken: link.rawToken, statusUrl: link.url };
}

/** Email the referrer a pipeline/reward update + fresh status link. */
export async function emailReferrerStatusUpdate(
  svc: any,
  referral: any,
  partner: any
): Promise<string> {
  const link = await issueReferralStatusToken(svc, partner.id);
  return sendRenderedEmail({
    to: partner.email,
    template: "referral_status_update",
    organizationId: referral.org_id ?? partner.org_id ?? null,
    relatedType: "referral", relatedId: referral.id,
    crmContactId: referral.referrer_crm_contact_id ?? partner.crm_contact_id ?? null,
    recipientProfileId: partner.profile_id ?? null,
    redactValues: [link.rawToken, link.url],
    email: referralStatusUpdateEmail({
      referrerName: partner.name,
      refereeName: referral.referee_name,
      status: referral.status as ReferralStatus,
      rewardStatus: referral.reward_status as RewardStatus,
      rewardAmount: referral.reward_amount != null
        ? Number(referral.reward_amount) : null,
      statusUrl: link.url,
    }),
  });
}
