/* eslint-disable @typescript-eslint/no-explicit-any -- see ../../_lib.ts. */
// POST /api/bid-opportunities/[id]/award  Body: { bid_id: uuid }
// Runs award_contractor_bid(p_bid_id) (migration 0037) on the
// user-context client so auth.uid() is the awarder and the RPC's own
// admin/assigned-manager check applies. The RPC atomically awards the
// opportunity+bid, rejects other live bids, creates the
// contractor_assignments row at amount = payout_amount = bid price
// (the agreed payout), and links the contract. Idempotent per bid.
// In-app notifications are trigger-written; this route emails the
// winner (own payout) and other bidders (no prices, no winner named).
import { NextRequest, NextResponse } from "next/server";
import { isUuid } from "@/lib/security/validate";
import {
  auditBid, authorizeBidStaff, emailContractors, jsonError,
  loadOpportunity, normalizeOpportunity,
} from "../../_lib";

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
  const body = await req.json().catch(() => ({}));
  const bidId = body.bid_id;
  if (!isUuid(bidId)) return jsonError("bid_id is required", 400);

  const { data: bid, error: bidErr } = await access.svc
    .from("contractor_bids").select("*")
    .eq("id", bidId).eq("opportunity_id", id).maybeSingle();
  if (bidErr) return jsonError(bidErr.message, 500);
  if (!bid) return jsonError("Bid not found on this opportunity", 404);
  const alreadyAwarded = opp.status === "awarded" && opp.awarded_bid_id === bidId;
  if (opp.status === "awarded" && !alreadyAwarded) {
    return jsonError("This opportunity was already awarded to another bid", 409);
  }
  if (!alreadyAwarded) {
    if (opp.status !== "open" && opp.status !== "closed") {
      return jsonError(`A ${opp.status} opportunity cannot be awarded`, 409);
    }
    if (!["submitted", "shortlisted"].includes(bid.status)) {
      return jsonError(`A ${bid.status} bid cannot be awarded`, 409);
    }
  }

  // Bids live at award time — only they get the not-selected email
  // (bids rejected earlier were already decided).
  const { data: liveBefore } = alreadyAwarded
    ? { data: [] }
    : await access.svc.from("contractor_bids").select("id,contractor_id,status")
        .eq("opportunity_id", id).in("status", ["submitted", "shortlisted"]);
  const liveOtherIds = [...new Set(
    (liveBefore ?? [])
      .filter((b: any) => b.id !== bidId)
      .map((b: any) => b.contractor_id).filter(Boolean)
  )];

  const { data: rpcData, error: rpcError } = await access.userClient.rpc(
    "award_contractor_bid",
    { p_bid_id: bidId }
  );
  if (rpcError) {
    const msg = String(rpcError.message ?? "Award failed");
    if (/could not find the function|function .* does not exist|schema cache/i.test(msg)) {
      return NextResponse.json(
        {
          error:
            "The award function is not installed yet — run migration " +
            "0037_contractor_bidding.sql in this Supabase project " +
            "(ivibez-test first, then production), then award again. " +
            "Nothing was awarded.",
        },
        { status: 501 }
      );
    }
    return jsonError(msg, 409);
  }

  const assignmentId = rpcData?.assignment_id ?? null;
  const agreedPayout = Number(rpcData?.price_amount ?? bid.price_amount);
  const { data: updatedOpp } = await access.svc
    .from("bid_opportunities").select("*").eq("id", id).maybeSingle();
  const finalOpp = updatedOpp ?? { ...opp, status: "awarded" };

  // Email once: an idempotent re-award of the same bid sends nothing.
  let email: any = null;
  if (!alreadyAwarded && !rpcData?.already_awarded) {
    try {
      const ids = [bid.contractor_id, ...liveOtherIds].filter(Boolean);
      const { data: contractors } = ids.length
        ? await access.svc.from("contractors").select("*").in("id", ids)
        : { data: [] };
      const winner = (contractors ?? []).filter((c: any) => c.id === bid.contractor_id);
      const others = (contractors ?? []).filter((c: any) => c.id !== bid.contractor_id);
      email = {
        winner: winner.length
          ? await emailContractors(access, finalOpp, winner, "awarded", { agreedPayout })
          : null,
        not_selected: others.length
          ? await emailContractors(access, finalOpp, others, "not_selected")
          : null,
      };
    } catch (e: any) {
      console.error("[bid-opportunities] award email failed:", e?.message ?? e);
    }
    await auditBid(access, "bid_opportunity_awarded", id, {
      bid_id: bidId, contractor_id: bid.contractor_id,
      agreed_payout_amount: agreedPayout, assignment_id: assignmentId,
    });
  }

  return NextResponse.json({
    opportunity: normalizeOpportunity(finalOpp),
    assignment_id: assignmentId,
    agreed_payout_amount: agreedPayout,
    already_awarded: Boolean(alreadyAwarded || rpcData?.already_awarded),
    email,
  });
}
