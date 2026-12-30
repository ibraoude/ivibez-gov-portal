/* eslint-disable @typescript-eslint/no-explicit-any -- 0035 tables are not in generated Database types yet. */
// app/api/referrals/admin/route.ts — signed-in referral management (0035).
// One role-scoped API behind /referrals + /referrals/[id] so masking is
// enforced server-side, not just hidden in the UI:
//   owner/admin/platform : every referral in org; reward + assignment.
//   manager              : assigned only; pipeline/links, no reward edits.
//   member (employee)    : assigned only; NO dollar values anywhere in
//                          the response, no referee email/phone.
//   client/vendor        : only referrals they made (partner.profile_id
//                          = me); own reward visible, referee contact
//                          and admin notes masked; read-only.
// Actions: GET list/detail (+conversion candidates), POST create /
// register_partner / resend_status / sync_conversion, PATCH update.
import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { createClient } from "@/lib/supabase/server";
import { isEmail, isUuid, capString, escapeFilterValue } from "@/lib/security/validate";
import {
  isReferralStatus, isReferralType, isRewardStatus,
  REFERRAL_STATUSES, type ReferralStatus,
} from "@/lib/referrals/shared";
import {
  createReferral, emailPartnerLink, emailReferrerStatusUpdate,
  ensureReferralPartner, logReferralEvent, operatingOrgId,
  referralShareUrl,
} from "@/lib/referrals/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const err = (message: string, status = 400) =>
  NextResponse.json({ error: message }, { status });

interface Actor {
  id: string; email: string | null; role: string | null;
  orgId: string | null; isAdmin: boolean; isManager: boolean;
  isEmployee: boolean; isOwnOnly: boolean; // client/vendor
}

async function getActor(): Promise<Actor | null> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const svc = createServiceClient() as any;
  const [{ data: profile }, ...adminChecks] = await Promise.all([
    svc.from("profiles").select("id,email,role,org_id")
      .eq("id", user.id).maybeSingle(),
    svc.from("admin_users").select("user_id").eq("user_id", user.id).limit(1).maybeSingle(),
    svc.from("platform_admins").select("user_id").eq("user_id", user.id).maybeSingle(),
    svc.from("app_admins").select("user_id").eq("user_id", user.id).maybeSingle(),
  ]);
  const platformAdmin = adminChecks.some((r: any) => r.data);
  const role = platformAdmin ? "owner" : (profile?.role ?? null);
  return {
    id: user.id,
    email: profile?.email ?? user.email ?? null,
    role,
    orgId: profile?.org_id ?? null,
    isAdmin: role === "owner" || role === "admin",
    isManager: role === "manager",
    isEmployee: role === "member",
    isOwnOnly: role === "client" || role === "vendor" || role === "contractor",
  };
}

/** Partner ids this login referred through (client/contractor own scope). */
async function ownPartnerIds(svc: any, actor: Actor): Promise<string[]> {
  const { data } = await svc.from("referral_partners")
    .select("id").eq("profile_id", actor.id);
  return (data ?? []).map((p: any) => p.id);
}

function scopeQuery(q: any, actor: Actor, ownIds: string[]): any {
  if (actor.isAdmin) {
    return actor.orgId ? q.eq("org_id", actor.orgId) : q;
  }
  if (actor.isManager || actor.isEmployee) {
    return q.eq("assigned_to", actor.id);
  }
  // client/vendor (and any other role): own referrals only; none = empty.
  return ownIds.length ? q.in("partner_id", ownIds)
                       : q.eq("partner_id", "00000000-0000-0000-0000-000000000000");
}

function canAccess(actor: Actor, ownIds: string[], r: any): boolean {
  if (actor.isAdmin) return !actor.orgId || r.org_id === actor.orgId || !r.org_id;
  if (actor.isManager || actor.isEmployee) return r.assigned_to === actor.id;
  return ownIds.includes(r.partner_id);
}

/** Role masking — the employee-no-dollars rule lives here + RLS/view. */
function mask(actor: Actor, r: any, partner?: any): any {
  const out = { ...r };
  delete out.status_token_hash;
  if (partner) {
    out.partner = {
      id: partner.id, code: partner.code, name: partner.name,
      email: actor.isEmployee ? null : partner.email,
      phone: actor.isEmployee ? null : partner.phone,
      company: partner.company, status: partner.status,
      profile_id: partner.profile_id,
    };
  }
  if (actor.isEmployee) {
    out.reward_amount = null;
    out.reward_method = null;
    out.reward_note = null;
    out.referee_email = null;
    out.referee_phone = null;
    out.referrer_email = null;
    out.referrer_phone = null;
    out.admin_notes = null;
  }
  if (actor.isOwnOnly) {
    // Own reward stays visible; referee contact + internal notes do not.
    out.referee_email = null;
    out.referee_phone = null;
    out.admin_notes = null;
    out.reward_note = null;
    out.reward_method = null;
    out.assigned_to = null;
  }
  return out;
}

async function loadReferral(svc: any, id: string): Promise<any | null> {
  const { data } = await svc.from("referrals").select("*")
    .eq("id", id).maybeSingle();
  return data ?? null;
}
async function loadPartner(svc: any, id: string | null): Promise<any | null> {
  if (!id) return null;
  const { data } = await svc.from("referral_partners").select("*")
    .eq("id", id).maybeSingle();
  return data ?? null;
}

/**
 * Conversion candidates: unlinked records that match the referee by
 * CRM contact or exact email, so admin can link request -> quote ->
 * contract without hunting. Best-effort per table.
 */
async function conversionCandidates(svc: any, r: any): Promise<any> {
  const out: any = { service_requests: [], quotes: [], proposals: [], contracts: [] };
  const email = r.referee_email ? String(r.referee_email).toLowerCase() : null;
  try {
    let q = svc.from("service_requests")
      .select("id,title,status,tracking_id,requester_email,crm_contact_id,referral_id,created_at")
      .order("created_at", { ascending: false }).limit(10);
    if (r.org_id) q = q.eq("org_id", r.org_id);
    if (email) q = q.ilike("requester_email", escapeFilterValue(email));
    else if (r.crm_contact_id) q = q.eq("crm_contact_id", r.crm_contact_id);
    else q = null;
    if (q) out.service_requests = (await q).data ?? [];
  } catch { /* table shape differs pre-migration */ }
  try {
    let q = svc.from("client_quotes")
      .select("id,quote_number,title,status,amount,client_email,crm_contact_id,service_request_id,contract_id,referral_id,created_at")
      .order("created_at", { ascending: false }).limit(10);
    if (r.org_id) q = q.eq("org_id", r.org_id);
    if (email) q = q.ilike("client_email", escapeFilterValue(email));
    else if (r.crm_contact_id) q = q.eq("crm_contact_id", r.crm_contact_id);
    else q = null;
    if (q) out.quotes = (await q).data ?? [];
  } catch { /* 0032 not run */ }
  try {
    let q = svc.from("proposals")
      .select("id,title,status,crm_contact_id,service_request_id,referral_id,created_at")
      .order("created_at", { ascending: false }).limit(10);
    if (r.org_id) q = q.eq("org_id", r.org_id);
    if (r.crm_contact_id) q = q.eq("crm_contact_id", r.crm_contact_id);
    else if (r.service_request_id) q = q.eq("service_request_id", r.service_request_id);
    else q = null;
    if (q) out.proposals = (await q).data ?? [];
  } catch { /* best effort */ }
  try {
    let q = svc.from("contracts")
      .select("id,title,status,completion_status,contract_number,crm_contact_id,service_request_id,referral_id,created_at")
      .order("created_at", { ascending: false }).limit(10);
    if (r.org_id) q = q.eq("org_id", r.org_id);
    if (r.crm_contact_id) q = q.eq("crm_contact_id", r.crm_contact_id);
    else if (r.service_request_id) q = q.eq("service_request_id", r.service_request_id);
    else q = null;
    if (q) out.contracts = (await q).data ?? [];
  } catch { /* best effort */ }
  if (r.service_request_id) {
    // Quotes/contracts hanging off the linked request are candidates too.
    try {
      const { data } = await svc.from("client_quotes")
        .select("id,quote_number,title,status,amount,client_email,crm_contact_id,service_request_id,contract_id,referral_id,created_at")
        .eq("service_request_id", r.service_request_id).limit(10);
      const seen = new Set(out.quotes.map((x: any) => x.id));
      for (const row of data ?? []) if (!seen.has(row.id)) out.quotes.push(row);
    } catch { /* best effort */ }
  }
  return out;
}

const PIPELINE_ORDER: ReferralStatus[] = [
  "new", "contacted", "qualified", "quoted", "converted", "closed_won",
];
function advanceOnly(current: string, target: ReferralStatus): ReferralStatus | null {
  if (["closed_lost", "rejected", "duplicate", "closed_won"].includes(current)) {
    return null;
  }
  const from = PIPELINE_ORDER.indexOf(current as ReferralStatus);
  const to = PIPELINE_ORDER.indexOf(target);
  return to > from ? target : null;
}

/**
 * Sync conversion from linked (or exact-match) records: auto-link an
 * unlinked request/quote/contract that matches the referee, then
 * advance the pipeline from their statuses. Never regresses, never
 * overrides a closed/rejected/duplicate referral, never touches reward.
 */
async function syncConversion(
  svc: any, actor: Actor, referral: any
): Promise<{ referral: any; changes: string[] }> {
  const changes: string[] = [];
  const patch: Record<string, unknown> = {};
  const candidates = await conversionCandidates(svc, referral);

  const pick = (rows: any[], linkedId: string | null) =>
    rows.find((x) => x.id === linkedId) ??
    rows.find((x) => !x.referral_id || x.referral_id === referral.id) ??
    null;

  const sr = pick(candidates.service_requests, referral.service_request_id);
  if (sr && !referral.service_request_id) {
    patch.service_request_id = sr.id;
    changes.push(`Linked service request ${sr.tracking_id ?? sr.id}`);
  }
  const quote = pick(candidates.quotes, referral.quote_id);
  if (quote && !referral.quote_id) {
    patch.quote_id = quote.id;
    changes.push(`Linked quote ${quote.quote_number ?? quote.id}`);
  }
  const proposal = pick(candidates.proposals, referral.proposal_id);
  if (proposal && !referral.proposal_id) {
    patch.proposal_id = proposal.id;
    changes.push("Linked proposal");
  }
  const contract = pick(candidates.contracts, referral.contract_id) ??
    (quote?.contract_id
      ? candidates.contracts.find((c: any) => c.id === quote.contract_id)
      : null);
  if (contract && !referral.contract_id) {
    patch.contract_id = contract.id;
    changes.push(`Linked contract ${contract.contract_number ?? contract.id}`);
  }

  let target: ReferralStatus | null = null;
  const consider = (t: ReferralStatus) => {
    const next = advanceOnly(referral.status, t);
    if (next && (!target ||
        PIPELINE_ORDER.indexOf(next) > PIPELINE_ORDER.indexOf(target))) {
      target = next;
    }
  };
  if (sr && ["in_progress", "assigned", "contacted"].includes(String(sr.status))) {
    consider("contacted");
  }
  if (quote) {
    if (quote.status === "sent") consider("quoted");
    if (["approved", "converted"].includes(String(quote.status))) consider("converted");
  }
  if (proposal && ["submitted", "won"].includes(String(proposal.status))) {
    consider(proposal.status === "won" ? "converted" : "quoted");
  }
  if (contract) {
    consider("converted");
    if (["completed", "complete", "closed"].includes(
        String(contract.completion_status ?? contract.status ?? "").toLowerCase())) {
      consider("closed_won");
    }
  }
  if (target && target !== referral.status) {
    patch.status = target;
    changes.push(`Status ${referral.status} → ${target} (conversion sync)`);
  }

  if (!Object.keys(patch).length) return { referral, changes };
  const { data: updated, error } = await svc.from("referrals")
    .update(patch).eq("id", referral.id).select("*").single();
  if (error) throw new Error(error.message);
  // Reverse links on the worked records.
  for (const [table, id] of [
    ["service_requests", patch.service_request_id],
    ["client_quotes", patch.quote_id],
    ["proposals", patch.proposal_id],
    ["contracts", patch.contract_id],
  ] as [string, unknown][]) {
    if (id) {
      await svc.from(table).update({ referral_id: referral.id })
        .eq("id", id).is("referral_id", null)
        .then(() => undefined, () => undefined);
    }
  }
  await logReferralEvent(svc, {
    orgId: referral.org_id, referralId: referral.id, eventType: "link",
    fromStatus: referral.status,
    toStatus: (patch.status as string) ?? referral.status,
    note: changes.join("; "),
    actorId: actor.id, actorEmail: actor.email,
  });
  return { referral: updated, changes };
}

export async function GET(req: Request) {
  const actor = await getActor();
  if (!actor) return err("Sign in required.", 401);
  const svc = createServiceClient() as any;
  const ownIds = actor.isOwnOnly ? await ownPartnerIds(svc, actor) : [];
  const url = new URL(req.url);
  const id = url.searchParams.get("id");

  if (id) {
    if (!isUuid(id)) return err("Invalid referral id.");
    const referral = await loadReferral(svc, id);
    if (!referral || !canAccess(actor, ownIds, referral)) {
      return err("Referral not found.", 404);
    }
    const partner = await loadPartner(svc, referral.partner_id);
    const { data: events } = await svc.from("referral_events")
      .select("id,event_type,from_status,to_status,note,actor_email,created_at")
      .eq("referral_id", id).order("created_at", { ascending: false })
      .limit(100);
    const candidates = (actor.isAdmin || actor.isManager)
      ? await conversionCandidates(svc, referral) : null;
    // Assignee picker (admin only): staff profiles in org.
    let staff: any[] = [];
    if (actor.isAdmin) {
      let q = svc.from("profiles")
        .select("id,email,role,full_name,first_name,last_name")
        .in("role", ["owner", "admin", "manager", "member"]).limit(200);
      if (actor.orgId) q = q.eq("org_id", actor.orgId);
      staff = (await q).data ?? [];
    }
    return NextResponse.json({
      referral: mask(actor, referral, partner),
      events: actor.isOwnOnly
        ? (events ?? []).filter((e: any) =>
            ["created", "status", "reward"].includes(e.event_type))
            .map((e: any) => ({ ...e, actor_email: null, note: null }))
        : (events ?? []),
      candidates,
      staff,
      actor: { role: actor.role, isAdmin: actor.isAdmin,
               isManager: actor.isManager, isEmployee: actor.isEmployee,
               isOwnOnly: actor.isOwnOnly },
    });
  }

  let q = svc.from("referrals").select("*")
    .order("created_at", { ascending: false }).limit(500);
  q = scopeQuery(q, actor, ownIds);
  const { data, error } = await q;
  if (error) {
    return err("Referrals could not load. Run migration 0035 in this " +
      "database, then refresh.", 500);
  }
  const rows = data ?? [];
  const partnerIds = [...new Set(rows.map((r: any) => r.partner_id).filter(Boolean))];
  const partners = partnerIds.length
    ? (await svc.from("referral_partners")
        .select("id,code,name,email,phone,company,status,profile_id")
        .in("id", partnerIds)).data ?? []
    : [];
  const byId = new Map(partners.map((p: any) => [p.id, p]));

  const stats: any = { total: rows.length, byStatus: {}, byReward: {} };
  for (const s of REFERRAL_STATUSES) stats.byStatus[s] = 0;
  for (const r of rows) {
    if (r.status in stats.byStatus) stats.byStatus[r.status]++;
    stats.byReward[r.reward_status] = (stats.byReward[r.reward_status] ?? 0) + 1;
  }
  if (!actor.isEmployee) {
    const sum = (statuses: string[]) => rows
      .filter((r: any) => statuses.includes(r.reward_status))
      .reduce((s: number, r: any) => s + Number(r.reward_amount ?? 0), 0);
    stats.rewardPendingTotal = sum(["pending", "approved"]);
    stats.rewardPaidTotal = sum(["paid"]);
  }
  return NextResponse.json({
    referrals: rows.map((r: any) => mask(actor, r, byId.get(r.partner_id))),
    stats,
    actor: { role: actor.role, isAdmin: actor.isAdmin,
             isManager: actor.isManager, isEmployee: actor.isEmployee,
             isOwnOnly: actor.isOwnOnly },
  });
}

export async function POST(req: Request) {
  const actor = await getActor();
  if (!actor) return err("Sign in required.", 401);
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid request.");
  const svc = createServiceClient() as any;
  const ownIds = actor.isOwnOnly ? await ownPartnerIds(svc, actor) : [];

  try {
    if (body.action === "register_partner") {
      // Admin creates/gets a partner and sees the code/link to share;
      // client/contractor/staff can register themselves (proven email).
      const name = capString(body.name, 200);
      const email = (capString(body.email, 254) || "").trim().toLowerCase();
      if (!name || !email || !isEmail(email)) {
        return err("Referrer name and a valid email are required.");
      }
      const self = actor.email && actor.email.toLowerCase() === email;
      if (!actor.isAdmin && !self) {
        return err("Only admin can create a referral partner for someone else.", 403);
      }
      const orgId = actor.orgId ?? await operatingOrgId(svc);
      const { partner, created } = await ensureReferralPartner(svc, {
        orgId, name, email,
        phone: capString(body.phone, 50),
        company: capString(body.company, 200),
        profileId: self ? actor.id : null,
      });
      const sent = await emailPartnerLink(svc, partner);
      return NextResponse.json({
        ok: true, created,
        partner: { id: partner.id, code: partner.code, name: partner.name,
                   email: partner.email, status: partner.status },
        share_url: referralShareUrl(partner.code),
        status_url: sent.statusUrl,
        emailed: sent.status === "sent",
      });
    }

    if (body.action === "create") {
      if (!actor.isAdmin && !actor.isManager) {
        return err("Only admin or an assigned manager can add a referral.", 403);
      }
      const referrerName = capString(body.referrer_name, 200);
      const referrerEmail = (capString(body.referrer_email, 254) || "")
        .trim().toLowerCase();
      const refereeName = capString(body.referee_name, 200);
      const refereeEmailRaw = (capString(body.referee_email, 254) || "")
        .trim().toLowerCase();
      if (!referrerName || !isEmail(referrerEmail) || !refereeName) {
        return err("Referrer name/email and referred name are required.");
      }
      if (refereeEmailRaw && !isEmail(refereeEmailRaw)) {
        return err("The referred person's email does not look valid.");
      }
      if (refereeEmailRaw && refereeEmailRaw === referrerEmail) {
        return err("A referrer cannot refer themselves.");
      }
      const orgId = actor.orgId ?? await operatingOrgId(svc);
      const { partner } = await ensureReferralPartner(svc, {
        orgId, name: referrerName, email: referrerEmail,
        phone: capString(body.referrer_phone, 50),
      });
      const rewardRaw = body.reward_amount;
      const rewardAmount = rewardRaw === "" || rewardRaw == null
        ? undefined
        : Number(rewardRaw);
      if (rewardAmount !== undefined &&
          (!Number.isFinite(rewardAmount) || rewardAmount < 0)) {
        return err("Reward amount must be a number of 0 or more.");
      }
      if (!actor.isAdmin && rewardAmount !== undefined) {
        return err("Only admin can set a reward amount.", 403);
      }
      const result = await createReferral(svc, {
        orgId, partner,
        referralType: isReferralType(body.referral_type)
          ? body.referral_type : "seller",
        source: "admin",
        refereeName,
        refereeEmail: refereeEmailRaw || null,
        refereePhone: capString(body.referee_phone, 50),
        refereeCompany: capString(body.referee_company, 200),
        serviceInterest: capString(body.service_interest, 200),
        propertyAddress: capString(body.property_address, 300),
        message: capString(body.message, 5000),
        consentConfirmed: body.consent === true,
        actorId: actor.id, actorEmail: actor.email,
        assignedTo: actor.isManager ? actor.id
          : (isUuid(body.assigned_to) ? body.assigned_to : null),
        rewardAmount,
      });
      return NextResponse.json({
        ok: true, referral_id: result.referral.id,
        duplicate: result.duplicate, already_on_file: result.alreadyOnFile,
      });
    }

    if (body.action === "resend_status" || body.action === "sync_conversion") {
      const referral = isUuid(body.id) ? await loadReferral(svc, body.id) : null;
      if (!referral || !canAccess(actor, ownIds, referral)) {
        return err("Referral not found.", 404);
      }
      if (body.action === "sync_conversion") {
        if (!actor.isAdmin && !actor.isManager) {
          return err("Only admin or the assigned manager can sync conversion.", 403);
        }
        const { referral: updated, changes } =
          await syncConversion(svc, actor, referral);
        return NextResponse.json({
          ok: true, changes,
          referral: mask(actor, updated,
            await loadPartner(svc, updated.partner_id)),
        });
      }
      // resend_status: admin, assigned manager, or the referrer themselves.
      const partner = await loadPartner(svc, referral.partner_id);
      if (!partner) return err("Referrer record not found.", 404);
      const sent = await emailPartnerLink(svc, partner, referral.id);
      await logReferralEvent(svc, {
        orgId: referral.org_id, referralId: referral.id, eventType: "email",
        note: `Referral link/status email re-sent to referrer (${sent.status}).`,
        actorId: actor.id, actorEmail: actor.email,
      });
      return NextResponse.json({ ok: true, emailed: sent.status === "sent" });
    }

    return err("Unknown action.");
  } catch (e) {
    console.error("[referrals/admin] POST failed",
      e instanceof Error ? e.message : e);
    return err("Could not complete that. Run migration 0035 in this " +
      "database if referrals are new here, then try again.", 500);
  }
}

export async function PATCH(req: Request) {
  const actor = await getActor();
  if (!actor) return err("Sign in required.", 401);
  if (actor.isOwnOnly) return err("Your referrals are read-only here.", 403);
  const body = await req.json().catch(() => null);
  if (!body || !isUuid(body.id)) return err("Invalid referral id.");
  const svc = createServiceClient() as any;
  const referral = await loadReferral(svc, body.id);
  if (!referral || !canAccess(actor, [], referral)) {
    return err("Referral not found.", 404);
  }

  const patch: Record<string, unknown> = {};
  const notes: string[] = [];

  if (body.status !== undefined) {
    if (!isReferralStatus(body.status)) return err("Invalid status.");
    if (actor.isEmployee &&
        !["new", "contacted", "qualified", "quoted", "closed_lost"]
          .includes(body.status)) {
      return err("Employees can move a referral to contacted, qualified, " +
        "quoted or closed-lost; conversion/closing is admin/manager.", 403);
    }
    if (body.status !== referral.status) {
      patch.status = body.status;
      notes.push(`Status ${referral.status} → ${body.status}`);
    }
  }
  if (body.assigned_to !== undefined) {
    if (!actor.isAdmin) return err("Only admin can assign referrals.", 403);
    const assigned = body.assigned_to === null || body.assigned_to === ""
      ? null : body.assigned_to;
    if (assigned !== null && !isUuid(assigned)) return err("Invalid assignee.");
    patch.assigned_to = assigned;
    notes.push(assigned ? "Assigned" : "Unassigned");
  }
  // Reward fields: admin only (guard trigger enforces at the DB too).
  const rewardFields = ["reward_amount", "reward_status", "reward_method",
                        "reward_note"] as const;
  for (const field of rewardFields) {
    if (body[field] === undefined) continue;
    if (!actor.isAdmin) {
      return err("Only admin can change reward amount/status.", 403);
    }
    if (field === "reward_amount") {
      const v = body[field] === null || body[field] === ""
        ? null : Number(body[field]);
      if (v !== null && (!Number.isFinite(v) || v < 0)) {
        return err("Reward amount must be a number of 0 or more.");
      }
      patch.reward_amount = v;
      notes.push(`Reward amount set to ${v == null ? "—" : `$${v}`}`);
    } else if (field === "reward_status") {
      if (!isRewardStatus(body[field])) return err("Invalid reward status.");
      patch.reward_status = body[field];
      if (body[field] === "paid") {
        patch.reward_paid_at = new Date().toISOString();
        patch.reward_paid_by = actor.id;
      }
      if (body[field] !== "paid" && referral.reward_status === "paid") {
        patch.reward_paid_at = null;
        patch.reward_paid_by = null;
      }
      notes.push(`Reward ${referral.reward_status} → ${body[field]}`);
    } else {
      patch[field] = capString(body[field], 500);
    }
  }
  if (body.admin_notes !== undefined) {
    if (actor.isEmployee) return err("Internal notes are admin/manager only.", 403);
    patch.admin_notes = capString(body.admin_notes, 5000);
    notes.push("Internal notes updated");
  }
  // Conversion links: admin/manager; target must exist in same org.
  const linkTables: Record<string, string> = {
    service_request_id: "service_requests",
    quote_id: "client_quotes",
    proposal_id: "proposals",
    contract_id: "contracts",
    crm_contact_id: "crm_contacts",
  };
  for (const [field, table] of Object.entries(linkTables)) {
    if (body[field] === undefined) continue;
    if (actor.isEmployee) {
      return err("Linking records is admin/manager only.", 403);
    }
    const v = body[field] === null || body[field] === "" ? null : body[field];
    if (v !== null) {
      if (!isUuid(v)) return err(`Invalid ${field}.`);
      const { data: target } = await svc.from(table)
        .select("id,org_id").eq("id", v).maybeSingle();
      if (!target) return err(`Linked ${table} record not found.`, 404);
      if (referral.org_id && target.org_id &&
          target.org_id !== referral.org_id) {
        return err("That record belongs to a different organization.", 403);
      }
    }
    patch[field] = v;
    notes.push(v ? `Linked ${field.replace("_id", "").replaceAll("_", " ")}`
                 : `Unlinked ${field.replace("_id", "").replaceAll("_", " ")}`);
  }
  for (const field of ["referral_type", "service_interest",
                       "property_address"] as const) {
    if (body[field] === undefined) continue;
    if (actor.isEmployee) return err("Only admin/manager can edit referral details.", 403);
    if (field === "referral_type" && !isReferralType(body[field])) {
      return err("Invalid referral type.");
    }
    patch[field] = field === "referral_type"
      ? body[field] : capString(body[field], 300);
  }

  if (!Object.keys(patch).length) {
    return NextResponse.json({
      ok: true, referral: mask(actor, referral,
        await loadPartner(svc, referral.partner_id)),
    });
  }
  const { data: updated, error } = await svc.from("referrals")
    .update(patch).eq("id", referral.id).select("*").single();
  if (error) return err(`Could not save: ${error.message}`, 500);

  for (const [field, table] of Object.entries(linkTables)) {
    if (patch[field]) {
      await svc.from(table).update({ referral_id: referral.id })
        .eq("id", patch[field]).is("referral_id", null)
        .then(() => undefined, () => undefined);
    }
  }
  await logReferralEvent(svc, {
    orgId: referral.org_id, referralId: referral.id,
    eventType: patch.reward_status || patch.reward_amount !== undefined
      ? "reward" : patch.status ? "status" : "note",
    fromStatus: referral.status, toStatus: updated.status,
    note: notes.join("; ") || "Referral updated",
    actorId: actor.id, actorEmail: actor.email,
  });

  // Keep CRM stage roughly in step with conversion (best effort).
  if (updated.crm_contact_id &&
      ["converted", "closed_won"].includes(updated.status)) {
    await svc.from("crm_contacts")
      .update({ status: "won", converted_at: new Date().toISOString() })
      .eq("id", updated.crm_contact_id)
      .then(() => undefined, () => undefined);
  }

  let emailed = false;
  if (body.notify_referrer === true &&
      (patch.status || patch.reward_status)) {
    const partner = await loadPartner(svc, updated.partner_id);
    if (partner) {
      const status = await emailReferrerStatusUpdate(svc, updated, partner);
      emailed = status === "sent";
      await logReferralEvent(svc, {
        orgId: referral.org_id, referralId: referral.id, eventType: "email",
        note: `Status update emailed to referrer (${status}).`,
        actorId: actor.id, actorEmail: actor.email,
      });
    }
  }
  return NextResponse.json({
    ok: true, emailed,
    referral: mask(actor, updated, await loadPartner(svc, updated.partner_id)),
  });
}
