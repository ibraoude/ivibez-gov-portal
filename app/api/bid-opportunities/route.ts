/* eslint-disable @typescript-eslint/no-explicit-any -- see _lib.ts header. */
// GET  /api/bid-opportunities  — list (admin all in org; manager assigned)
// POST /api/bid-opportunities  — create draft, or publish open + invite
// Employees/members: 403 (authorizeBidStaff) — no dollars ever leave here.
import { NextRequest, NextResponse } from "next/server";
import { isUuid } from "@/lib/security/validate";
import {
  auditBid, authorizeBidStaff, cleanDate, cleanDateTime, cleanMoney,
  cleanText, insertRow, jsonError, loadSourcePrefill, normalizeOpportunity,
} from "./_lib";
import { inviteContractors } from "./_invite";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authorizeBidStaff(req);
  if ("error" in auth) return auth.error;
  const access = auth.access;

  let query = access.svc
    .from("bid_opportunities").select("*")
    .order("created_at", { ascending: false }).limit(300);
  if (!access.isPlatformAdmin) query = query.eq("org_id", access.organizationId);
  if (access.isManagerOnly) {
    // 0037 manager rule: assigned_manager_id = me OR linked contract
    // owner_id = me.
    const { data: myContracts } = await access.svc
      .from("contracts").select("id").eq("owner_id", access.user.id).limit(500);
    const contractIds = (myContracts ?? []).map((c: any) => c.id);
    query = contractIds.length
      ? query.or(
          `assigned_manager_id.eq.${access.user.id},contract_id.in.(${contractIds.join(",")})`
        )
      : query.eq("assigned_manager_id", access.user.id);
  }
  const { data, error } = await query;
  if (error) return jsonError(error.message, 500);
  const opps = data ?? [];
  const ids = opps.map((o: any) => o.id);

  // Bid/invitation counts + lowest bid for the list (admin/manager only).
  const stats = new Map<string, { bids: number; invited: number; lowest: number | null }>();
  if (ids.length) {
    const [{ data: bids }, { data: invites }] = await Promise.all([
      access.svc.from("contractor_bids")
        .select("*")
        .in("opportunity_id", ids).limit(2000),
      access.svc.from("bid_invitations")
        .select("opportunity_id").in("opportunity_id", ids),
    ]);
    for (const id of ids) stats.set(id, { bids: 0, invited: 0, lowest: null });
    for (const b of bids ?? []) {
      const s = stats.get(b.opportunity_id);
      if (!s || !["submitted","shortlisted","awarded"].includes(b.status)) continue;
      s.bids++;
      const price = Number(b.price_amount);
      if (Number.isFinite(price) && (s.lowest === null || price < s.lowest)) s.lowest = price;
    }
    for (const i of invites ?? []) {
      const s = stats.get(i.opportunity_id);
      if (s) s.invited++;
    }
  }

  return NextResponse.json({
    opportunities: opps.map((o: any) => ({
      ...normalizeOpportunity(o),
      bid_count: stats.get(o.id)?.bids ?? 0,
      invitation_count: stats.get(o.id)?.invited ?? 0,
      lowest_bid_amount: stats.get(o.id)?.lowest ?? null,
    })),
    viewer: {
      is_admin: access.isAdmin,
      is_manager_only: access.isManagerOnly,
      user_id: access.user.id,
    },
  });
}

export async function POST(req: NextRequest) {
  const auth = await authorizeBidStaff(req);
  if ("error" in auth) return auth.error;
  const access = auth.access;
  const body = await req.json().catch(() => ({}));

  const title = cleanText(body.title, 300);
  const scope = cleanText(body.scope, 20000);
  if (!title) return jsonError("Title is required");
  if (!scope) return jsonError("Scope is required — contractors bid on what you write here");
  const publish = body.publish === true;
  const visibility = body.visibility === "open_network" ? "open_network" : "invite_only";
  const deadline = cleanDateTime(body.bid_deadline_at);
  const workStart = cleanDate(body.work_start_date);
  const workEnd = cleanDate(body.work_end_date);
  const target = cleanMoney(body.target_payout_amount);
  if (deadline === undefined) return jsonError("Invalid bid deadline");
  if (workStart === undefined || workEnd === undefined) return jsonError("Invalid work dates");
  if (target === undefined) return jsonError("Invalid target payout");
  if (publish && !deadline) return jsonError("Set a bid deadline before publishing");
  if (publish && deadline && new Date(deadline).getTime() <= Date.now()) {
    return jsonError("Bid deadline must be in the future to publish");
  }
  if (workStart && workEnd && workEnd < workStart) {
    return jsonError("Work end date is before the start date");
  }

  // Source linkage is re-verified server-side; org/assignment derive
  // from the source, never from client-sent ids alone.
  let orgId = access.organizationId;
  let assignedTo: string | null = access.isManagerOnly ? access.user.id : null;
  let contractId: string | null = null;
  let requestId: string | null = null;
  let proposalId: string | null = null;
  let sourceType = "manual";
  if (body.source_type && body.source_id) {
    const { prefill, error } = await loadSourcePrefill(
      access, String(body.source_type), String(body.source_id)
    );
    if (error || !prefill) return error ?? jsonError("Source not found", 404);
    orgId = prefill.org_id ?? orgId;
    contractId = prefill.contract_id;
    requestId = prefill.service_request_id;
    proposalId = prefill.proposal_id;
    sourceType = prefill.source_type;
    if (!access.isManagerOnly) assignedTo = prefill.assigned_to;
  }
  if (access.isAdmin && isUuid(body.assigned_to)) assignedTo = body.assigned_to;
  if (access.isPlatformAdmin && !orgId && isUuid(body.org_id)) orgId = body.org_id;
  if (!orgId) {
    return jsonError(
      "No organization for this opportunity — publish from a contract/request/proposal, or attach your account to an organization."
    );
  }
  if (assignedTo) {
    // Assignee must be staff in the org (admin/manager), not arbitrary.
    const { data: assignee } = await access.svc
      .from("profiles").select("id,org_id,role").eq("id", assignedTo).maybeSingle();
    if (
      !assignee ||
      !["owner", "admin", "manager"].includes(assignee.role ?? "") ||
      (!access.isPlatformAdmin && assignee.org_id !== orgId)
    ) {
      if (access.isManagerOnly) assignedTo = access.user.id;
      else return jsonError("Assigned manager must be an admin/manager in this organization");
    }
  }

  const { data: opp, error } = await insertRow(access.svc, "bid_opportunities", {
    org_id: orgId,
    title,
    scope,
    trade: cleanText(body.trade, 200),
    location: cleanText(body.location, 500),
    status: publish ? "open" : "draft",
    visibility,
    contract_id: contractId,
    service_request_id: requestId,
    proposal_id: proposalId,
    assigned_manager_id: assignedTo,
    created_by: access.user.id,
    bid_deadline: deadline,
    start_date: workStart,
    end_date: workEnd,
    target_cost_amount: target,
    internal_notes: cleanText(body.internal_notes, 10000),
  });
  if (error || !opp) return jsonError(error?.message ?? "Could not create opportunity", 500);

  let inviteResult: any = null;
  if (publish) {
    const contractorIds = Array.isArray(body.contractor_ids)
      ? body.contractor_ids.filter((x: any) => isUuid(x))
      : [];
    if (visibility === "open_network" || contractorIds.length) {
      inviteResult = await inviteContractors(access, opp, {
        contractorIds,
        openNetwork: visibility === "open_network",
        message: cleanText(body.invite_message, 2000),
      });
    }
  }
  await auditBid(access, publish ? "bid_opportunity_published" : "bid_opportunity_created", opp.id, {
    source_type: sourceType, visibility, invited: inviteResult?.invited ?? 0,
  });

  return NextResponse.json(
    { opportunity: normalizeOpportunity(opp), invite: inviteResult },
    { status: 201 }
  );
}
