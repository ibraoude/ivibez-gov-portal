/* eslint-disable @typescript-eslint/no-explicit-any -- bid API JSON shapes; see _shared types. */
// POST /api/bid-opportunities/[id]/invite
// Body: { contractor_ids?: uuid[], open_network?: boolean, resend?: boolean,
//         message?: string }
// Open opportunities only. open_network also flips visibility so the
// contractor portal shows it to every eligible active contractor.
import { NextRequest, NextResponse } from "next/server";
import { isUuid } from "@/lib/security/validate";
import {
  auditBid, authorizeBidStaff, cleanText, jsonError, loadOpportunity,
  normalizeOpportunity, updateRow,
} from "../../_lib";
import { inviteContractors } from "../../_invite";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Ctx) {
  const auth = await authorizeBidStaff(req);
  if ("error" in auth) return auth.error;
  const access = auth.access;
  const { id } = await params;
  const { opp, error } = await loadOpportunity(access, id);
  if (error || !opp) return error ?? jsonError("Bid opportunity not found", 404);
  if (opp.status !== "open") {
    return jsonError("Publish the opportunity (status: open) before inviting contractors", 409);
  }
  const body = await req.json().catch(() => ({}));
  const contractorIds = Array.isArray(body.contractor_ids)
    ? body.contractor_ids.filter((x: any) => isUuid(x))
    : [];
  const openNetwork = body.open_network === true;
  if (!openNetwork && !contractorIds.length) {
    return jsonError("Select at least one contractor, or open it to the whole network");
  }

  let current = opp;
  if (openNetwork && opp.visibility !== "open_network") {
    const { data, error: updErr } = await updateRow(access.svc, "bid_opportunities", id, {
      visibility: "open_network",
      updated_at: new Date().toISOString(),
    });
    if (updErr) return jsonError(updErr.message, 500);
    current = data ?? opp;
  }

  const result = await inviteContractors(access, current, {
    contractorIds,
    openNetwork,
    resend: body.resend === true,
    message: cleanText(body.message, 2000),
  });
  await auditBid(access, "bid_contractors_invited", id, {
    open_network: openNetwork, invited: result.invited,
    already_invited: result.alreadyInvited,
  });
  return NextResponse.json({
    opportunity: normalizeOpportunity(current),
    invite: result,
  });
}
