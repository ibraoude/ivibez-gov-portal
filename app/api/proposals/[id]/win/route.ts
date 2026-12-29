// POST /api/proposals/[id]/win — convert a won proposal into a
// contract (migration 0033). Authenticated owner/admin/super_admin
// or manager; the convert_proposal_win RPC re-checks that a manager
// owns/created the proposal, then does the whole conversion in ONE
// transaction: CRM contact create/link, client profile link only for
// an existing confirmed account (never creates one), approved quote
// link or approved quote created from the award amount, contract
// created once, milestones + kickoff checklist (seeds differ by
// delivery_model) + invoice-schedule drafts + compliance
// obligations + employee crew assignments seeded retry-safely.
//
// Idempotent: retrying (even with an empty body) returns the same
// contract/quote/CRM ids with already_converted=true and seeds
// nothing twice. 201 when a contract was created, 200 on retry.
import { NextRequest, NextResponse } from "next/server";
import { secureRoute } from "@/lib/security/secure-route";
import { isUuid } from "@/lib/security/validate";
import { buildAwardPayload, rpcError } from "@/lib/proposals/win-lose-input";
import {
  notifyBestEffort, notifyContractStatus, notifyProposalStatus,
} from "@/lib/email/notify";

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
    async ({ supabase, user, profile, body, isPlatformAdmin }) => {
      if (!isUuid(id)) {
        return NextResponse.json(
          { error: "Invalid proposal id" }, { status: 400 });
      }
      const award = buildAwardPayload(body ?? {});

      // RPCs are not in generated types yet (0033).
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (supabase as any).rpc(
        "convert_proposal_win",
        { p_proposal_id: id, p_award: award }
      );
      if (error) rpcError(error);
      const result = (data ?? {}) as Record<string, unknown>;

      // Email hooks (existing utilities; email_logs + in-app
      // notification mirror inside sendDeduped). First conversion
      // only, best-effort: email must never fail a saved conversion.
      // Contract email goes to client/vendor/owner with no amount;
      // proposal email goes to the proposal owner (won is an
      // internal outcome, never emailed to the client as an
      // approve request — see notifyProposalStatus).
      if (!result.already_converted) {
        const actor = {
          id: user.id,
          email: user.email ?? null,
          orgId: profile.org_id ?? null,
          role: profile.role ?? null,
          isPlatformAdmin,
        };
        if (result.contract_id) {
          await notifyBestEffort("contract", (svc) =>
            notifyContractStatus(svc, String(result.contract_id), actor,
              { trusted: true })
          );
        }
        await notifyBestEffort("proposal", (svc) =>
          notifyProposalStatus(svc, id, actor)
        );
      }

      return NextResponse.json(
        { success: true, ...result },
        { status: result.created_contract ? 201 : 200 }
      );
    }
  );
}
