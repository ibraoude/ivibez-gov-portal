// POST /api/proposals/[id]/lose — record a lost proposal debrief
// (migration 0033). Authenticated owner/admin/super_admin or
// manager; the record_proposal_loss RPC re-checks that a manager
// owns/created the proposal, then persists reason category/detail,
// competitor/winner, winning price, our price (price gap is a
// generated column), debrief requested/received dates + notes,
// lessons learned, follow-up date/owner and recompete date, and
// creates/links the CRM contact with ONE follow-up task + ONE
// activity note.
//
// Idempotent: retrying updates the same debrief/task and returns
// already_recorded=true. A converted proposal cannot be marked
// lost (400). No email is sent for a loss (internal outcome); the
// RPC writes in-app notifications + an audit row first time only.
import { NextRequest, NextResponse } from "next/server";
import { secureRoute } from "@/lib/security/secure-route";
import { isUuid } from "@/lib/security/validate";
import { buildLossPayload, rpcError } from "@/lib/proposals/win-lose-input";

export const runtime = "nodejs";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return secureRoute(
    req,
    {
      requireCaptcha: false,
      requireOrg: true,
      requiredRoles: ["admin", "owner", "super_admin", "manager"],
      logCaptcha: false,
    },
    async ({ supabase, body }) => {
      if (!isUuid(id)) {
        return NextResponse.json(
          { error: "Invalid proposal id" }, { status: 400 });
      }
      const loss = buildLossPayload(body ?? {});

      // RPCs are not in generated types yet (0033).
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (supabase as any).rpc(
        "record_proposal_loss",
        { p_proposal_id: id, p_loss: loss }
      );
      if (error) rpcError(error);

      return NextResponse.json({
        success: true,
        ...((data ?? {}) as Record<string, unknown>),
      });
    }
  );
}
