// app/api/contractor-bids/[id] — one opportunity, contractor view.
// [id] is the bid_opportunities id.
//
// GET    scope/location/deadline + own bid/status + attachments
//        (own bid files + opportunity documents). 404 when the
//        opportunity is not invited/open-network eligible for this
//        company — same answer as "does not exist".
// PATCH  edit the company's bid before the deadline, or
//        { action: "withdraw" } to withdraw it before the deadline.
// DELETE withdraw (same as PATCH action=withdraw).
// Award / not-selected status is read from the company's own bid and
// surfaced in the DTO (myBid.awarded) for the portal banner.
import { NextRequest } from "next/server";
import { secureRoute, RouteError } from "@/lib/security/secure-route";
import { isUuid } from "@/lib/security/validate";
import {
  editBid,
  findVisibleOpportunity,
  getBidContext,
  listAttachments,
  notifyBidEvent,
  opportunityDto,
  parseBidInput,
  withdrawBid,
} from "../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function detail(
  user: { id: string; email?: string | null },
  profile: { role: string | null; org_id: string | null },
  id: string
) {
  if (!isUuid(id)) throw new RouteError("Bid opportunity not found.", 404);
  const bc = await getBidContext(user, profile);
  const { board, opp, ownBid } = await findVisibleOpportunity(bc, id);
  const attachments = await listAttachments(bc, opp, ownBid);
  return {
    bc,
    board,
    opp,
    ownBid,
    payload: {
      company: { id: bc.contractorId, name: bc.companyName },
      isPrincipal: bc.team.isPrincipal,
      myTeamRole: bc.team.myTeamRole,
      opportunity: opportunityDto(bc, board, opp),
      attachments,
    },
  };
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return secureRoute(
    req,
    { requireCaptcha: false, requireOrg: true, requiredRoles: ["vendor"] },
    async ({ user, profile }) => (await detail(user, profile, id)).payload
  );
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return secureRoute(
    req,
    {
      expectedAction: "contractor_bid_update",
      requiredRoles: ["vendor"],
      requireOrg: true,
      logCaptcha: true,
    },
    async ({ user, profile, body }) => {
      if (!isUuid(id)) throw new RouteError("Bid opportunity not found.", 404);
      const bc = await getBidContext(user, profile);
      const { board, opp, ownBid } = await findVisibleOpportunity(bc, id);
      const action = String(body?.action ?? "edit").toLowerCase();
      let bid;
      let event: "edited" | "withdrawn";
      if (action === "withdraw") {
        bid = await withdrawBid(bc, opp, ownBid, board);
        event = "withdrawn";
      } else if (action === "edit" || action === "update") {
        bid = await editBid(bc, opp, ownBid, parseBidInput(body ?? {}), board);
        event = "edited";
      } else {
        throw new RouteError("Unknown action.", 400);
      }
      const notify = await notifyBidEvent(bc, opp, bid, event);
      board.ownBidByOpp.set(opp.id, bid);
      return {
        ok: true,
        action: event,
        opportunity: opportunityDto(bc, board, opp),
        attachments: await listAttachments(bc, opp, bid),
        emailStatuses: notify.emailStatuses,
      };
    }
  );
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return secureRoute(
    req,
    {
      expectedAction: "contractor_bid_withdraw",
      requiredRoles: ["vendor"],
      requireOrg: true,
      logCaptcha: true,
    },
    async ({ user, profile }) => {
      if (!isUuid(id)) throw new RouteError("Bid opportunity not found.", 404);
      const bc = await getBidContext(user, profile);
      const { board, opp, ownBid } = await findVisibleOpportunity(bc, id);
      const bid = await withdrawBid(bc, opp, ownBid, board);
      const notify = await notifyBidEvent(bc, opp, bid, "withdrawn");
      board.ownBidByOpp.set(opp.id, bid);
      return {
        ok: true,
        action: "withdrawn",
        opportunity: opportunityDto(bc, board, opp),
        emailStatuses: notify.emailStatuses,
      };
    }
  );
}
