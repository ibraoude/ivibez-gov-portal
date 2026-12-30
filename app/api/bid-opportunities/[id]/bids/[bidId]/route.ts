// PATCH /api/bid-opportunities/[id]/bids/[bidId]
// Body: { action: "shortlist" | "reject" | "restore", decision_note?: string }
// 0037 transitions: submitted -> shortlisted/rejected;
// shortlisted -> submitted (restore) / rejected. Rejected is final
// (contractor may submit a fresh bid while bidding is open).
// In-app decision notification is trigger-written; no email here.
// Award is separate (../award) because it runs the award RPC.
import { NextRequest, NextResponse } from "next/server";
import { isUuid } from "@/lib/security/validate";
import {
  auditBid, authorizeBidStaff, cleanText, jsonError, loadOpportunity,
  normalizeBid, updateRow,
} from "../../../_lib";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string; bidId: string }> };

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const auth = await authorizeBidStaff(req);
  if ("error" in auth) return auth.error;
  const access = auth.access;
  const { id, bidId } = await params;
  const { opp, error } = await loadOpportunity(access, id);
  if (error || !opp) return error ?? jsonError("Bid opportunity not found", 404);
  if (!isUuid(bidId)) return jsonError("Invalid bid id", 400);
  if (opp.status === "awarded" || opp.status === "cancelled") {
    return jsonError(`Bids on a ${opp.status} opportunity can no longer change`, 409);
  }
  const body = await req.json().catch(() => ({}));
  const nextStatus =
    body.action === "shortlist" ? "shortlisted"
    : body.action === "reject" ? "rejected"
    : body.action === "restore" ? "submitted"
    : null;
  if (!nextStatus) return jsonError("action must be shortlist, reject or restore");

  const { data: bid, error: bidErr } = await access.svc
    .from("contractor_bids").select("*")
    .eq("id", bidId).eq("opportunity_id", id).maybeSingle();
  if (bidErr) return jsonError(bidErr.message, 500);
  if (!bid) return jsonError("Bid not found on this opportunity", 404);
  if (bid.status === "withdrawn") return jsonError("This bid was withdrawn by the contractor", 409);
  if (bid.status === "awarded") return jsonError("This bid is already awarded", 409);
  const allowed: Record<string, string[]> = {
    submitted: ["shortlisted", "rejected"],
    shortlisted: ["submitted", "rejected"],
  };
  if (!allowed[bid.status]?.includes(nextStatus)) {
    return jsonError(
      bid.status === "rejected"
        ? "A rejected bid is final — the contractor may submit a fresh bid while bidding is open"
        : `Cannot move a ${bid.status} bid to ${nextStatus}`,
      409
    );
  }

  const { data: updated, error: updErr } = await updateRow(
    access.svc, "contractor_bids", bidId, {
      status: nextStatus,
      decided_by: nextStatus === "rejected" ? access.user.id : null,
      decided_at: nextStatus === "rejected" ? new Date().toISOString() : null,
      decision_note: cleanText(body.decision_note, 2000),
      updated_at: new Date().toISOString(),
    }
  );
  if (updErr || !updated) return jsonError(updErr?.message ?? "Update failed", 500);
  await auditBid(access, `contractor_bid_${nextStatus}`, id, {
    bid_id: bidId, contractor_id: bid.contractor_id,
  });
  // No email for shortlist/reject/restore (trigger sends the in-app
  // notice); award/close emails are the emailed decision.
  return NextResponse.json({ bid: normalizeBid(updated) });
}
