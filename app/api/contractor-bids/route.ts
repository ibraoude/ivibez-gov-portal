// app/api/contractor-bids — contractor portal bidding (0037).
//
// GET  opportunities this contractor company may see (invited, or
//      open-network eligible) + its OWN bid/status on each. Whitelist
//      DTOs only: never other bids/contractors, client amount,
//      target price or profit (see _shared.ts).
// POST submit the company's bid { opportunityId, price, timeline,
//      proposal, inclusions, exclusions } before the deadline.
//      One active bid per company per opportunity — edit instead.
import { NextRequest } from "next/server";
import { secureRoute, RouteError } from "@/lib/security/secure-route";
import { isUuid } from "@/lib/security/validate";
import {
  findVisibleOpportunity,
  getBidContext,
  isVisible,
  loadBoard,
  notifyBidEvent,
  opportunityDto,
  parseBidInput,
  submitBid,
} from "./_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return secureRoute(
    req,
    { requireCaptcha: false, requireOrg: true, requiredRoles: ["vendor"] },
    async ({ user, profile }) => {
      const bc = await getBidContext(user, profile);
      const board = await loadBoard(bc);
      const opportunities = board.opportunities
        .filter((o) => isVisible(bc, board, o))
        .map((o) => opportunityDto(bc, board, o))
        .sort((a, b) => {
          // Open first, soonest deadline first; decided/closed last.
          const rank = (x: typeof a) =>
            x.myBid?.awarded ? 0 : opportunityOpenSort(x) ? 1 : 2;
          if (rank(a) !== rank(b)) return rank(a) - rank(b);
          const da = a.deadline ? new Date(a.deadline).getTime() : Infinity;
          const db = b.deadline ? new Date(b.deadline).getTime() : Infinity;
          return da - db;
        });
      return {
        company: { id: bc.contractorId, name: bc.companyName },
        isPrincipal: bc.team.isPrincipal,
        myTeamRole: bc.team.myTeamRole,
        opportunities,
      };
    }
  );
}

function opportunityOpenSort(o: { deadlinePassed: boolean; status: string }) {
  return !o.deadlinePassed && o.status === "open";
}

export async function POST(req: NextRequest) {
  return secureRoute(
    req,
    {
      expectedAction: "contractor_bid_submit",
      requiredRoles: ["vendor"],
      requireOrg: true,
      logCaptcha: true,
    },
    async ({ user, profile, body }) => {
      const opportunityId = String(
        body?.opportunityId ?? body?.opportunity_id ?? ""
      );
      if (!isUuid(opportunityId)) {
        throw new RouteError("opportunityId is required.", 400);
      }
      const input = parseBidInput(body ?? {});
      const bc = await getBidContext(user, profile);
      const { board, opp, ownBid } = await findVisibleOpportunity(
        bc,
        opportunityId
      );
      const { bid, action } = await submitBid(bc, opp, ownBid, input, board);
      const notify = await notifyBidEvent(bc, opp, bid, action);
      board.ownBidByOpp.set(opp.id, bid);
      return {
        ok: true,
        action,
        opportunity: opportunityDto(bc, board, opp),
        emailStatuses: notify.emailStatuses,
      };
    }
  );
}
