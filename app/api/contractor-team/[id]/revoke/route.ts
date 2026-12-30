// POST /api/contractor-team/[id]/revoke — soft-revoke a pending team
// invite (link dies, audit trail kept). Principal of the invite's own
// contractor company only; another company's invite is a 404.
import { NextRequest } from "next/server";
import { secureRoute, RouteError } from "@/lib/security/secure-route";
import { isUuid } from "@/lib/security/validate";
import type { IdRouteContext } from "@/lib/types/route-context";
import {
  resolveTeamContext,
  revokeTeamInvite,
  service,
} from "@/lib/contractor-team/team";

export const runtime = "nodejs";

export async function POST(req: NextRequest, context: IdRouteContext) {
  return secureRoute(
    req,
    { requireCaptcha: false, requireOrg: true, requiredRoles: ["vendor"] },
    async ({ user, profile }) => {
      const { id } = await context.params;
      if (!id || !isUuid(id)) throw new RouteError("Missing or invalid id", 400);
      const svc = service();
      const ctx = await resolveTeamContext(svc, user, profile);
      await revokeTeamInvite(svc, ctx, user, id);
      return { success: true };
    }
  );
}
