/* eslint-disable @typescript-eslint/no-explicit-any -- bid tables (migration
   0037) are not in the generated Database types yet; rows are `any` and
   normalized below so the UI/API contract is stable either way. */
// app/api/bid-opportunities/_lib.ts — server-only helpers for the
// admin/manager contractor-bidding API.
//
// MIGRATION 0037 SCHEMA (supabase/migrations/0037_contractor_bidding.sql):
//   bid_opportunities: id, org_id, contract_id, service_request_id,
//     proposal_id, title, scope, location, trade,
//     visibility (invite_only|open_network),
//     status (draft|open|closed|awarded|cancelled), bid_deadline,
//     start_date, end_date, assigned_manager_id, created_by,
//     target_cost_amount + internal_notes (internal only),
//     awarded_bid_id, awarded_at, awarded_by, created_at, updated_at
//   bid_invitations: id, org_id, opportunity_id, contractor_id,
//     status (invited|viewed|declined|revoked), message, invited_by,
//     invited_at, responded_at, decline_reason, created_at, updated_at
//   contractor_bids: id, org_id, opportunity_id, contractor_id,
//     price_amount, timeline_text, estimated_start_date,
//     estimated_duration_days, estimated_completion_date, proposal_text,
//     inclusions, exclusions,
//     status (submitted|shortlisted|awarded|rejected|withdrawn),
//     submitted_by/at, last_revised_at, withdrawn_at, decided_at/by,
//     decision_note (internal), created_at, updated_at
//   bid_attachments: id, org_id, opportunity_id, bid_id, contractor_id,
//     file_name, storage_bucket ('bid-attachments'), storage_path,
//     mime_type, size_bytes, contractor_visible, uploaded_by, timestamps
//   RPC award_contractor_bid(p_bid_id uuid) -> jsonb: opportunity+bid
//     awarded, other live bids rejected, contractor_assignments row
//     amount = payout_amount = bid price, contracts.contractor_id /
//     contractor_cost_amount linked. Idempotent per bid.
//   In-app notifications: 0037 triggers (staff /bidding/{id},
//     contractor /vendor/bids/{id}); this API sends email only.
// VISIBILITY (enforced here on every route, RLS is the second wall):
//   platform admin / owner / admin : all opportunities in scope
//     (org admins: own org only; platform: any org)
//   manager                        : assigned only
//     (assigned_manager_id = me, or linked contract owner_id = me)
//   member (employee) and everyone else: no access, no dollar values.
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createUserClient } from "@/lib/supabase/user";
import { createServiceClient } from "@/lib/supabase/service";
import { renderEmailLayout } from "@/lib/email/templates";
import { sendRenderedEmail } from "@/lib/email/send";
import { logAudit } from "@/lib/audit/log-audit";
import { isUuid } from "@/lib/security/validate";

export const BID_TABLES_HINT =
  "Contractor bidding tables are not installed yet — run migration 0037 " +
  "(bid_opportunities / bid_invitations / contractor_bids / bid_attachments " +
  "+ award RPC) in this Supabase project (ivibez-test first, then production), then reload.";

export type BidAccess = {
  svc: any;
  /** User-context client (RLS + auth.uid()) — used for the award RPC. */
  userClient: any;
  user: { id: string; email?: string | null };
  profile: any;
  isPlatformAdmin: boolean;
  /** owner/admin/super_admin or platform admin. */
  isAdmin: boolean;
  isManagerOnly: boolean;
  organizationId: string | null;
};

export async function authorizeBidStaff(
  req: NextRequest
): Promise<{ access: BidAccess } | { error: NextResponse }> {
  const authHeader = req.headers.get("authorization") || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
  const authClient: any = token ? createUserClient(token) : await createClient();
  const { data: userData, error: userErr } = await authClient.auth.getUser();
  if (userErr || !userData?.user) {
    return { error: NextResponse.json({ error: "Sign in required" }, { status: 401 }) };
  }
  const user = userData.user;

  let svc: any;
  try {
    svc = createServiceClient();
  } catch (e: any) {
    console.error("[bid-opportunities] service client:", e.message);
    return {
      error: NextResponse.json(
        { error: "Server configuration missing (SUPABASE_SERVICE_ROLE_KEY in Vercel for this environment)" },
        { status: 500 }
      ),
    };
  }

  const [{ data: profile }, { data: pa }, { data: aa }, { data: au }] =
    await Promise.all([
      svc.from("profiles").select("id,email,org_id,role").eq("id", user.id).maybeSingle(),
      svc.from("platform_admins").select("user_id").eq("user_id", user.id).maybeSingle(),
      svc.from("app_admins").select("user_id").eq("user_id", user.id).maybeSingle(),
      svc.from("admin_users").select("user_id").eq("user_id", user.id).limit(1).maybeSingle(),
    ]);

  const isPlatformAdmin = Boolean(pa || aa || au);
  const role = profile?.role ?? null;
  const isAdmin = isPlatformAdmin || ["owner", "admin", "super_admin"].includes(role ?? "");
  const isManagerOnly = !isAdmin && role === "manager";
  if (!isAdmin && !isManagerOnly) {
    // Employees (member) included: no bidding access, no dollars.
    return {
      error: NextResponse.json(
        { error: "Contractor bidding is available to admins and assigned managers only." },
        { status: 403 }
      ),
    };
  }
  if (!isPlatformAdmin && !profile?.org_id) {
    return {
      error: NextResponse.json(
        { error: "Your account is not attached to an organization." },
        { status: 403 }
      ),
    };
  }
  return {
    access: {
      svc,
      userClient: authClient,
      user,
      profile,
      isPlatformAdmin,
      isAdmin,
      isManagerOnly,
      organizationId: profile?.org_id ?? null,
    },
  };
}

/** True when this staff viewer may see/act on this opportunity row. */
export function canAccessOpportunity(access: BidAccess, opp: any): boolean {
  if (!opp) return false;
  if (access.isPlatformAdmin) return true;
  if (!opp.org_id || opp.org_id !== access.organizationId) return false;
  if (access.isAdmin) return true;
  // Manager: assigned only (0037 bid_can_manage_opportunity_values:
  // assigned_manager_id = me, or linked contract owner_id = me — the
  // contract-owner half is checked async in loadOpportunity).
  return opp.assigned_manager_id === access.user.id;
}

export function bidTableError(message: string): string {
  const m = (message || "").toLowerCase();
  if (
    (m.includes("bid_opportunit") || m.includes("contractor_bids") ||
      m.includes("bid_invitations") || m.includes("bid_attachments")) &&
    (m.includes("does not exist") || m.includes("schema cache") || m.includes("could not find"))
  ) return BID_TABLES_HINT;
  return message;
}

export function jsonError(message: string, status = 400) {
  return NextResponse.json({ error: bidTableError(message) }, { status });
}

/* ---------------- row normalization (alias-tolerant reads) ---------------- */

const pick = (row: any, ...keys: string[]) => {
  for (const k of keys) if (row?.[k] !== undefined && row?.[k] !== null) return row[k];
  return null;
};

export function normalizeOpportunity(r: any) {
  return {
    id: r.id,
    org_id: r.org_id ?? null,
    title: r.title ?? "",
    scope: r.scope ?? "",
    trade: r.trade ?? null,
    location: r.location ?? null,
    status: r.status ?? "draft",
    visibility: r.visibility ?? "invite_only",
    source_type: r.contract_id ? "contract"
      : r.service_request_id ? "service_request"
      : r.proposal_id ? "proposal" : "manual",
    contract_id: r.contract_id ?? null,
    service_request_id: r.service_request_id ?? null,
    proposal_id: r.proposal_id ?? null,
    assigned_to: r.assigned_manager_id ?? null,
    created_by: r.created_by ?? null,
    bid_deadline_at: r.bid_deadline ?? null,
    work_start_date: r.start_date ?? null,
    work_end_date: r.end_date ?? null,
    // Internal only — this API is admin/assigned-manager only.
    target_payout_amount: r.target_cost_amount ?? null,
    internal_notes: r.internal_notes ?? null,
    awarded_bid_id: r.awarded_bid_id ?? null,
    awarded_contractor_id: null,
    awarded_at: r.awarded_at ?? null,
    created_at: r.created_at ?? null,
    updated_at: r.updated_at ?? null,
  };
}

export function normalizeBid(r: any, contractor?: any, attachments: any[] = []) {
  return {
    id: r.id,
    bid_opportunity_id: r.opportunity_id ?? null,
    contractor_id: r.contractor_id ?? null,
    status: r.status ?? "submitted",
    price_amount: r.price_amount ?? null,
    currency: "USD",
    timeline_text: r.timeline_text ?? null,
    estimated_duration_days: r.estimated_duration_days ?? null,
    available_start_date: r.estimated_start_date ?? null,
    estimated_completion_date: r.estimated_completion_date ?? null,
    proposal_text: r.proposal_text ?? null,
    inclusions: r.inclusions ?? null,
    exclusions: r.exclusions ?? null,
    submitted_at: r.submitted_at ?? r.created_at ?? null,
    reviewed_at: r.decided_at ?? null,
    decision_note: r.decision_note ?? null,
    created_at: r.created_at ?? null,
    updated_at: r.updated_at ?? null,
    contractor: contractor
      ? {
          id: contractor.id,
          company_name: contractor.company_name ?? null,
          contact_name: contractor.contact_name ?? null,
          email: contractor.email ?? null,
          phone: contractor.phone ?? null,
          trade: contractor.trade ?? contractor.specialties ?? null,
          service_area: contractor.service_area ?? null,
          status: contractor.status ?? null,
          w9_on_file: Boolean(contractor.w9_on_file),
          agreement_signed: Boolean(contractor.agreement_signed),
          insurance_expiry: contractor.insurance_expiry ?? null,
          license_expiry: contractor.license_expiry ?? null,
          profile_id: contractor.profile_id ?? null,
        }
      : null,
    attachments,
  };
}

export function normalizeInvitation(r: any, contractor?: any) {
  return {
    id: r.id,
    bid_opportunity_id: r.opportunity_id ?? null,
    contractor_id: r.contractor_id ?? null,
    status: r.status ?? "invited",
    invited_at: pick(r, "invited_at", "created_at"),
    responded_at: r.responded_at ?? null,
    contractor: contractor
      ? {
          id: contractor.id,
          company_name: contractor.company_name ?? null,
          contact_name: contractor.contact_name ?? null,
          email: contractor.email ?? null,
          status: contractor.status ?? null,
          profile_id: contractor.profile_id ?? null,
        }
      : null,
  };
}

export function normalizeAttachment(r: any) {
  return {
    id: r.id,
    bid_opportunity_id: r.opportunity_id ?? null,
    contractor_bid_id: r.bid_id ?? null,
    contractor_id: r.contractor_id ?? null,
    file_name: r.file_name ?? "Attachment",
    storage_path: r.storage_path ?? null,
    file_url: null,
    bucket_id: r.storage_bucket ?? "bid-attachments",
    mime_type: r.mime_type ?? null,
    size_bytes: r.size_bytes ?? null,
    created_at: r.created_at ?? null,
  };
}

/* ---------------- write helpers ---------------- */

/**
 * Insert/update that strips a column the installed migration does not
 * have (PGRST204 / 42703 naming the column) and retries, so an optional
 * column naming difference never blocks the whole write. Core columns
 * (title/org/status…) failing still surface as errors.
 */
async function writeWithColumnFallback(
  run: (row: Record<string, any>) => Promise<{ data: any; error: any }>,
  row: Record<string, any>
) {
  let current = { ...row };
  for (let attempt = 0; attempt < 12; attempt++) {
    const { data, error } = await run(current);
    if (!error) return { data, error: null, row: current };
    const msg = String(error.message ?? "");
    const col =
      msg.match(/column ["']?([a-z0-9_]+)["']? (?:of|does not exist)/i)?.[1] ??
      msg.match(/'([a-z0-9_]+)' column/i)?.[1] ??
      msg.match(/Could not find the '([a-z0-9_]+)'/i)?.[1];
    if (!col || !(col in current)) return { data: null, error, row: current };
    const rest = { ...current };
    delete rest[col];
    current = rest;
  }
  return { data: null, error: new Error("Too many unknown columns"), row: current };
}

export async function insertRow(svc: any, table: string, row: Record<string, any>) {
  return writeWithColumnFallback(
    (r) => svc.from(table).insert(r).select("*").single(),
    row
  );
}

export async function updateRow(
  svc: any, table: string, id: string, patch: Record<string, any>
) {
  return writeWithColumnFallback(
    (r) => svc.from(table).update(r).eq("id", id).select("*").single(),
    patch
  );
}

export async function loadOpportunity(access: BidAccess, id: string) {
  if (!isUuid(id)) return { opp: null, error: jsonError("Invalid opportunity id", 400) };
  const { data, error } = await access.svc
    .from("bid_opportunities").select("*").eq("id", id).maybeSingle();
  if (error) return { opp: null, error: jsonError(error.message, 500) };
  let allowed = Boolean(data) && canAccessOpportunity(access, data);
  if (data && !allowed && access.isManagerOnly && data.contract_id) {
    // 0037: manager who owns the linked contract may manage it.
    const { data: contract } = await access.svc
      .from("contracts").select("owner_id").eq("id", data.contract_id).maybeSingle();
    allowed = contract?.owner_id === access.user.id;
  }
  if (!data || !allowed) {
    // Same response for missing and not-assigned: no existence leak.
    return { opp: null, error: jsonError("Bid opportunity not found or not assigned to you.", 404) };
  }
  return { opp: data, error: null };
}

/** Eligible = active contractors in the opportunity's org. Minimal fields. */
export async function eligibleContractors(svc: any, orgId: string | null) {
  if (!orgId) return [];
  const { data, error } = await svc
    .from("contractors")
    .select("id,company_name,contact_name,email,phone,trade,specialties,service_area,status,w9_on_file,agreement_signed,insurance_expiry,license_expiry,profile_id,org_id")
    .eq("org_id", orgId)
    .eq("status", "active")
    .order("company_name", { ascending: true })
    .limit(500);
  if (error) {
    // Pre-0028 columns (specialties/service_area) may be absent.
    const retry = await svc
      .from("contractors")
      .select("id,company_name,contact_name,email,phone,trade,status,w9_on_file,agreement_signed,insurance_expiry,license_expiry,profile_id,org_id")
      .eq("org_id", orgId).eq("status", "active")
      .order("company_name", { ascending: true }).limit(500);
    return retry.data ?? [];
  }
  return data ?? [];
}

export function contractorSummary(c: any) {
  const today = new Date().toISOString().slice(0, 10);
  const warnings: string[] = [];
  if (!c.w9_on_file) warnings.push("W-9 not on file");
  if (!c.agreement_signed) warnings.push("Agreement not signed");
  if (c.insurance_expiry && c.insurance_expiry < today) warnings.push("Insurance expired");
  if (c.license_expiry && c.license_expiry < today) warnings.push("License expired");
  if (!c.email) warnings.push("No email on file");
  if (!c.profile_id) warnings.push("No portal login yet");
  return {
    id: c.id,
    company_name: c.company_name ?? null,
    contact_name: c.contact_name ?? null,
    email: c.email ?? null,
    phone: c.phone ?? null,
    trade: c.trade ?? c.specialties ?? null,
    service_area: c.service_area ?? null,
    status: c.status ?? null,
    w9_on_file: Boolean(c.w9_on_file),
    agreement_signed: Boolean(c.agreement_signed),
    insurance_expiry: c.insurance_expiry ?? null,
    license_expiry: c.license_expiry ?? null,
    has_login: Boolean(c.profile_id),
    warnings,
  };
}

/* ---------------- source prefill (contract / request / proposal) ---------------- */

export type SourcePrefill = {
  source_type: "contract" | "service_request" | "proposal";
  source_id: string;
  source_label: string;
  org_id: string | null;
  assigned_to: string | null;
  title: string;
  scope: string;
  location: string | null;
  trade: string | null;
  work_start_date: string | null;
  work_end_date: string | null;
  contract_id: string | null;
  service_request_id: string | null;
  proposal_id: string | null;
  note: string;
};

const dateOnly = (v: any) =>
  typeof v === "string" && v.length >= 10 ? v.slice(0, 10) : null;

/**
 * Load a publish-from source and derive contractor-safe prefill.
 * Never copies client identity, client price/budget, or internal notes
 * into the contractor-facing scope. Manager: only sources they own.
 */
export async function loadSourcePrefill(
  access: BidAccess, sourceType: string, sourceId: string
): Promise<{ prefill: SourcePrefill | null; error: NextResponse | null }> {
  if (!isUuid(sourceId)) return { prefill: null, error: jsonError("Invalid source id", 400) };
  const svc = access.svc;
  const deny = () => ({
    prefill: null,
    error: jsonError("Source record not found or not assigned to you.", 404),
  });
  const orgOk = (orgId: string | null) =>
    access.isPlatformAdmin || (orgId && orgId === access.organizationId);
  const managerOk = (ownerId: string | null | undefined) =>
    access.isAdmin || ownerId === access.user.id;

  if (sourceType === "contract") {
    const { data, error } = await svc.from("contracts").select("*").eq("id", sourceId).maybeSingle();
    if (error || !data || !orgOk(data.org_id) || !managerOk(data.owner_id)) return deny();
    return {
      error: null,
      prefill: {
        source_type: "contract", source_id: data.id,
        source_label: `Contract ${data.contract_number ?? data.id}`,
        org_id: data.org_id ?? null, assigned_to: data.owner_id ?? null,
        title: data.title ?? "",
        scope: data.contract_description ?? data.description ?? "",
        location: data.location ?? null, trade: null,
        work_start_date: dateOnly(data.period_start),
        work_end_date: dateOnly(data.period_end),
        contract_id: data.id,
        service_request_id: data.service_request_id ?? data.source_request_id ?? null,
        proposal_id: data.source_proposal_id ?? null,
        note: "Scope/location/dates copied from the contract. Client price was NOT copied — set the internal target payout yourself, and remove any client-identifying detail from the scope before publishing.",
      },
    };
  }
  if (sourceType === "service_request" || sourceType === "request") {
    const { data, error } = await svc.from("service_requests").select("*").eq("id", sourceId).maybeSingle();
    if (error || !data || !orgOk(data.org_id) || !managerOk(data.assigned_to)) return deny();
    const fd = (data.form_data ?? {}) as Record<string, any>;
    const location =
      [fd.location, fd.address, fd.city, fd.state].filter(Boolean).join(", ") || null;
    return {
      error: null,
      prefill: {
        source_type: "service_request", source_id: data.id,
        source_label: `Service request ${data.tracking_id ?? data.id}`,
        org_id: data.org_id ?? null, assigned_to: data.assigned_to ?? null,
        title: data.title ?? "", scope: data.description ?? "",
        location, trade: fd.service ?? fd.service_type ?? null,
        work_start_date: dateOnly(fd.preferred_date ?? fd.start_date),
        work_end_date: null,
        contract_id: null, service_request_id: data.id, proposal_id: null,
        note: "Scope/location copied from the service request. Client budget was NOT copied — set the internal target payout yourself, and remove any client-identifying detail from the scope before publishing.",
      },
    };
  }
  if (sourceType === "proposal") {
    const { data, error } = await svc.from("proposals").select("*").eq("id", sourceId).maybeSingle();
    if (error || !data || !orgOk(data.org_id) || !managerOk(data.owner_id)) return deny();
    return {
      error: null,
      prefill: {
        source_type: "proposal", source_id: data.id,
        source_label: "Proposal (internal record)",
        org_id: data.org_id ?? null, assigned_to: data.owner_id ?? null,
        title: data.title ?? "",
        // Proposal notes/agency/solicitation are internal/client material:
        // deliberately not copied into contractor-facing scope.
        scope: "",
        location: data.place_of_performance ?? null, trade: null,
        work_start_date: dateOnly(data.period_start),
        work_end_date: dateOnly(data.period_end),
        contract_id: data.contract_id ?? null,
        service_request_id: null, proposal_id: data.id,
        note: "Title/location/dates copied from the proposal. Internal notes, agency and pricing were NOT copied — write the contractor-facing scope yourself.",
      },
    };
  }
  return { prefill: null, error: jsonError("Unknown source_type", 400) };
}

/* ---------------- email (in-app = 0037 triggers) ---------------- */

const money = (v: any) => {
  const n = Number(v);
  return Number.isFinite(n)
    ? n.toLocaleString("en-US", { style: "currency", currency: "USD" })
    : null;
};

const deadlineText = (opp: any) => {
  const d = opp.bid_deadline;
  if (!d) return null;
  const dt = new Date(d);
  return Number.isNaN(dt.getTime())
    ? null
    : dt.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
};

/**
 * Email contractors about an opportunity event (in-app notifications
 * are written by the 0037 triggers, with /vendor/bids/{id} links).
 * Contractor-safe
 * content only: title/scope/location/deadline as published, own payout on
 * award; never client identity/price or another contractor's bid.
 * Email Log: related_type=bid_opportunity, related_id=opportunity id.
 */
export async function emailContractors(
  access: BidAccess,
  opp: any,
  contractors: any[],
  kind: "invitation" | "awarded" | "not_selected" | "closed" | "cancelled",
  extra: { agreedPayout?: number | null } = {}
): Promise<{ emailed: number; emailFailures: number }> {
  const title = opp.title ?? "Bid opportunity";
  const deadline = deadlineText(opp);
  const copy: Record<typeof kind, { subject: string; heading: string; body: string; notifTitle: string }> = {
    invitation: {
      subject: `You're invited to bid: ${title}`,
      heading: "New bid opportunity",
      body: "iVIbeZ Solutions invites you to submit a bid for the work below. Sign in to your contractor portal to review the full scope and submit your price and timeline.",
      notifTitle: `Invited to bid: ${title}`,
    },
    awarded: {
      subject: `Bid awarded to you: ${title}`,
      heading: "Your bid was awarded",
      body: "Congratulations — your bid was selected for the work below. Your assignment and agreed payout are now in your contractor portal.",
      notifTitle: `Bid awarded to you: ${title}`,
    },
    not_selected: {
      subject: `Bid update: ${title}`,
      heading: "Bid decision",
      body: "Thank you for bidding on the work below. Another contractor was selected this time. We will invite you to future opportunities that fit your trade.",
      notifTitle: `Bid not selected: ${title}`,
    },
    closed: {
      subject: `Bidding closed: ${title}`,
      heading: "Bidding closed",
      body: "Bidding for the work below is now closed. We will contact the selected contractor directly.",
      notifTitle: `Bidding closed: ${title}`,
    },
    cancelled: {
      subject: `Bid opportunity cancelled: ${title}`,
      heading: "Opportunity cancelled",
      body: "The bid opportunity below has been cancelled and no award will be made.",
      notifTitle: `Bid opportunity cancelled: ${title}`,
    },
  };
  const c = copy[kind];

  // In-app notifications are trigger-written (0037 §7) — email only
  // here, so contractors never get duplicates.
  let emailed = 0;
  let emailFailures = 0;
  const withEmail = contractors.filter((x) => x.email);
  // Small batches: open-network invites can be the whole active roster.
  for (let i = 0; i < withEmail.length; i += 10) {
    const batch = withEmail.slice(i, i + 10);
    const results = await Promise.all(
      batch.map(async (contractor) => {
        const details: [string, string][] = [["Opportunity", title]];
        if (opp.location) details.push(["Location", String(opp.location)]);
        if (deadline && kind === "invitation") details.push(["Bids due", deadline]);
        if (kind === "awarded" && extra.agreedPayout != null) {
          const m = money(extra.agreedPayout);
          if (m) details.push(["Agreed payout", m]);
        }
        const scope = opp.scope;
        const { html, text } = renderEmailLayout({
          heading: c.heading,
          preheader: c.subject,
          paragraphs: [
            contractor.contact_name || contractor.company_name
              ? `Hello ${contractor.contact_name || contractor.company_name},`
              : "Hello,",
            c.body,
            ...(kind === "invitation" && scope ? [`Scope: ${String(scope).slice(0, 2000)}`] : []),
          ],
          details,
          cta: { label: "View bid opportunity", path: `/vendor/bids/${opp.id}` },
        });
        return sendRenderedEmail({
          to: contractor.email,
          email: { subject: c.subject, html, text },
          template: `bid_${kind}`,
          organizationId: opp.org_id ?? access.organizationId,
          sentBy: access.user.id,
          sentByEmail: access.user.email ?? null,
          relatedType: "bid_opportunity",
          relatedId: opp.id,
          recipientProfileId: contractor.profile_id ?? null,
        });
      })
    );
    for (const r of results) {
      if (r === "sent") emailed++;
      else emailFailures++;
    }
  }
  return { emailed, emailFailures };
}

export async function auditBid(
  access: BidAccess, action: string, oppId: string, metadata: any = {}
) {
  await logAudit({
    supabase: access.svc,
    org_id: access.organizationId,
    user_id: access.user.id,
    action,
    entity_type: "bid_opportunity",
    entity_id: oppId,
    metadata,
  });
}

/* ---------------- input parsing ---------------- */

export const cleanText = (v: any, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim().slice(0, max);
  return t ? t : null;
};

export const cleanMoney = (v: any): number | null | undefined => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 100_000_000) return undefined;
  return Math.round(n * 100) / 100;
};

export const cleanDate = (v: any): string | null | undefined => {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return undefined;
  return v;
};

export const cleanDateTime = (v: any): string | null | undefined => {
  if (v === null || v === undefined || v === "") return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return undefined;
  return d.toISOString();
};
