/* eslint-disable @typescript-eslint/no-explicit-any -- see ../_lib.ts header. */
// GET   /api/bid-opportunities/[id] — detail: opportunity, bids (compare),
//       invitations, attachments, eligible contractors, related email log
// PATCH /api/bid-opportunities/[id] — edit fields, or action:
//       publish | close | cancel | reopen
import { NextRequest, NextResponse } from "next/server";
import { isUuid } from "@/lib/security/validate";
import {
  auditBid, authorizeBidStaff, cleanDate, cleanDateTime, cleanMoney,
  cleanText, contractorSummary, eligibleContractors, jsonError,
  emailContractors, loadOpportunity, normalizeAttachment, normalizeBid,
  normalizeInvitation, normalizeOpportunity, updateRow,
} from "../_lib";
import { inviteContractors } from "../_invite";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Ctx) {
  const auth = await authorizeBidStaff(req);
  if ("error" in auth) return auth.error;
  const access = auth.access;
  const { id } = await params;
  const { opp, error } = await loadOpportunity(access, id);
  if (error || !opp) return error ?? jsonError("Bid opportunity not found", 404);

  const svc = access.svc;
  const [{ data: bids }, { data: invites }, { data: attachments }, eligible, { data: emailLog }] =
    await Promise.all([
      svc.from("contractor_bids").select("*")
        .eq("opportunity_id", id).order("created_at", { ascending: true }),
      svc.from("bid_invitations").select("*")
        .eq("opportunity_id", id).order("created_at", { ascending: true }),
      svc.from("bid_attachments").select("*")
        .eq("opportunity_id", id).order("created_at", { ascending: true }),
      eligibleContractors(svc, opp.org_id),
      // Email Log related rows (subject/status only, no bodies).
      svc.from("email_logs")
        .select("id,recipient,subject,template,status,created_at,related_type,related_id")
        .eq("related_type", "bid_opportunity").eq("related_id", id)
        .order("created_at", { ascending: false }).limit(50),
    ]);

  const contractorIds = [
    ...new Set([
      ...(bids ?? []).map((b: any) => b.contractor_id),
      ...(invites ?? []).map((i: any) => i.contractor_id),
    ].filter(Boolean)),
  ];
  const contractorById = new Map<string, any>();
  if (contractorIds.length) {
    const { data: rows } = await svc.from("contractors").select("*").in("id", contractorIds);
    for (const c of rows ?? []) contractorById.set(c.id, c);
  }
  const attachmentsByBid = new Map<string, any[]>();
  const opportunityAttachments: any[] = [];
  for (const a of attachments ?? []) {
    const n = normalizeAttachment(a);
    if (n.contractor_bid_id) {
      const list = attachmentsByBid.get(n.contractor_bid_id) ?? [];
      list.push(n);
      attachmentsByBid.set(n.contractor_bid_id, list);
    } else {
      opportunityAttachments.push(n);
    }
  }

  // Managers an admin can assign to (admin only; manager sees self).
  let managers: any[] = [];
  if (access.isAdmin && opp.org_id) {
    const { data } = await svc.from("profiles")
      .select("id,email,role,full_name,first_name,last_name")
      .eq("org_id", opp.org_id)
      .in("role", ["owner", "admin", "manager"])
      .order("full_name", { ascending: true });
    managers = (data ?? []).map((p: any) => ({
      id: p.id,
      name: p.full_name || [p.first_name, p.last_name].filter(Boolean).join(" ") || p.email,
      role: p.role,
    }));
  }

  const normalizedBids = (bids ?? []).map((b: any) =>
    normalizeBid(b, contractorById.get(b.contractor_id), attachmentsByBid.get(b.id) ?? [])
  );
  // Compare order: live bids by price, then decided/withdrawn.
  const rank = (s: string) =>
    s === "shortlisted" ? 0 : s === "submitted" ? 1 : s === "awarded" ? 2 : 3;
  normalizedBids.sort((a: any, b: any) =>
    rank(a.status) - rank(b.status) ||
    (Number(a.price_amount ?? Infinity) - Number(b.price_amount ?? Infinity))
  );

  return NextResponse.json({
    opportunity: normalizeOpportunity(opp),
    bids: normalizedBids,
    invitations: (invites ?? []).map((i: any) =>
      normalizeInvitation(i, contractorById.get(i.contractor_id))
    ),
    opportunity_attachments: opportunityAttachments,
    eligible_contractors: eligible.map(contractorSummary),
    managers,
    email_log: emailLog ?? [],
    viewer: {
      is_admin: access.isAdmin,
      is_manager_only: access.isManagerOnly,
      user_id: access.user.id,
    },
  });
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const auth = await authorizeBidStaff(req);
  if ("error" in auth) return auth.error;
  const access = auth.access;
  const { id } = await params;
  const { opp, error } = await loadOpportunity(access, id);
  if (error || !opp) return error ?? jsonError("Bid opportunity not found", 404);
  const body = await req.json().catch(() => ({}));
  const action = typeof body.action === "string" ? body.action : null;
  const now = new Date().toISOString();
  const status = opp.status ?? "draft";

  if (action) {
    if (status === "awarded") return jsonError("This opportunity is already awarded", 409);
    if (status === "cancelled") {
      return jsonError("A cancelled opportunity cannot change status (0037) — create a new one", 409);
    }
    let patch: Record<string, any> | null = null;
    if (action === "publish") {
      if (status !== "draft" && status !== "closed") {
        return jsonError(`Cannot publish from status "${status}"`, 409);
      }
      const deadline = opp.bid_deadline;
      if (!deadline) return jsonError("Set a bid deadline before publishing");
      if (new Date(deadline).getTime() <= Date.now()) {
        return jsonError("Bid deadline is in the past — move it forward, then publish");
      }
      patch = { status: "open" };
    } else if (action === "close") {
      if (status !== "open") return jsonError("Only an open opportunity can be closed", 409);
      patch = { status: "closed" };
    } else if (action === "cancel") {
      patch = { status: "cancelled" };
    } else if (action === "reopen") {
      if (status !== "closed") {
        return jsonError("Only a closed opportunity can be reopened", 409);
      }
      const deadline = opp.bid_deadline;
      if (!deadline || new Date(deadline).getTime() <= Date.now()) {
        return jsonError("Bid deadline is in the past — move it forward before reopening");
      }
      patch = { status: "open" };
    } else {
      return jsonError("Unknown action");
    }
    const { data: updated, error: updErr } = await updateRow(
      access.svc, "bid_opportunities", id, { ...patch, updated_at: now }
    );
    if (updErr || !updated) return jsonError(updErr?.message ?? "Update failed", 500);

    let inviteResult: any = null;
    if (action === "publish") {
      const contractorIds = Array.isArray(body.contractor_ids)
        ? body.contractor_ids.filter((x: any) => isUuid(x))
        : [];
      const visibility = updated.visibility ?? opp.visibility ?? "invite_only";
      // Email new invitees AND anyone invited while it was a draft
      // (draft invitations were never emailed; trigger notifies in-app).
      const { data: priorInvites } = await access.svc
        .from("bid_invitations").select("contractor_id")
        .eq("opportunity_id", id).neq("status", "revoked");
      const allIds = [...new Set([
        ...contractorIds,
        ...(priorInvites ?? []).map((r: any) => r.contractor_id),
      ])];
      if (visibility === "open_network" || allIds.length) {
        inviteResult = await inviteContractors(access, updated, {
          contractorIds: allIds,
          openNetwork: visibility === "open_network",
          emailAlreadyInvited: true,
          message: cleanText(body.invite_message, 2000),
        });
      }
    }
    // Drafts were never announced: cancelling one emails nobody.
    if (action === "close" || (action === "cancel" && status !== "draft")) {
      // Tell invited contractors + bidders; no prices, no winner named.
      const [{ data: invites }, { data: bids }] = await Promise.all([
        access.svc.from("bid_invitations").select("contractor_id").eq("opportunity_id", id),
        access.svc.from("contractor_bids").select("contractor_id").eq("opportunity_id", id),
      ]);
      const ids = [...new Set([
        ...(invites ?? []).map((r: any) => r.contractor_id),
        ...(bids ?? []).map((r: any) => r.contractor_id),
      ].filter(Boolean))];
      if (ids.length) {
        const { data: contractors } = await access.svc
          .from("contractors").select("*").in("id", ids);
        await emailContractors(
          access, updated, contractors ?? [],
          action === "close" ? "closed" : "cancelled"
        );
      }
    }
    await auditBid(access, `bid_opportunity_${action}`, id, {
      from_status: status, invited: inviteResult?.invited ?? undefined,
    });
    return NextResponse.json({
      opportunity: normalizeOpportunity(updated),
      invite: inviteResult,
    });
  }

  // Plain edit: draft/open only (closed/awarded/cancelled are frozen).
  if (status !== "draft" && status !== "open") {
    return jsonError(`A ${status} opportunity can no longer be edited`, 409);
  }
  const patch: Record<string, any> = { updated_at: now };
  if ("title" in body) {
    const v = cleanText(body.title, 300);
    if (!v) return jsonError("Title is required");
    patch.title = v;
  }
  if ("scope" in body) {
    const v = cleanText(body.scope, 20000);
    if (!v) return jsonError("Scope is required");
    patch.scope = v;
  }
  if ("trade" in body) patch.trade = cleanText(body.trade, 200);
  if ("location" in body) patch.location = cleanText(body.location, 500);
  if ("internal_notes" in body) patch.internal_notes = cleanText(body.internal_notes, 10000);
  if ("visibility" in body) {
    patch.visibility = body.visibility === "open_network" ? "open_network" : "invite_only";
  }
  if ("bid_deadline_at" in body) {
    const v = cleanDateTime(body.bid_deadline_at);
    if (v === undefined) return jsonError("Invalid bid deadline");
    if (status === "open" && v && new Date(v).getTime() <= Date.now()) {
      return jsonError("Bid deadline for an open opportunity must be in the future (or close it)");
    }
    patch.bid_deadline = v;
  }
  if ("work_start_date" in body) {
    const v = cleanDate(body.work_start_date);
    if (v === undefined) return jsonError("Invalid work start date");
    patch.start_date = v;
  }
  if ("work_end_date" in body) {
    const v = cleanDate(body.work_end_date);
    if (v === undefined) return jsonError("Invalid work end date");
    patch.end_date = v;
  }
  if ("target_payout_amount" in body) {
    const v = cleanMoney(body.target_payout_amount);
    if (v === undefined) return jsonError("Invalid target payout");
    patch.target_cost_amount = v;
  }
  if ("assigned_to" in body && access.isAdmin) {
    if (body.assigned_to === null || body.assigned_to === "") {
      patch.assigned_manager_id = null;
    } else if (isUuid(body.assigned_to)) {
      const { data: assignee } = await access.svc
        .from("profiles").select("id,org_id,role").eq("id", body.assigned_to).maybeSingle();
      if (
        !assignee ||
        !["owner", "admin", "manager"].includes(assignee.role ?? "") ||
        (!access.isPlatformAdmin && assignee.org_id !== opp.org_id)
      ) return jsonError("Assigned manager must be an admin/manager in this organization");
      patch.assigned_manager_id = body.assigned_to;
    } else return jsonError("Invalid assigned manager");
  }

  const { data: updated, error: updErr } = await updateRow(
    access.svc, "bid_opportunities", id, patch
  );
  if (updErr || !updated) return jsonError(updErr?.message ?? "Update failed", 500);
  await auditBid(access, "bid_opportunity_updated", id, { fields: Object.keys(patch) });
  return NextResponse.json({ opportunity: normalizeOpportunity(updated) });
}
