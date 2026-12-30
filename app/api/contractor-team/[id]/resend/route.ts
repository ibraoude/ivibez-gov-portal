// POST /api/contractor-team/[id]/resend — resend (rotate token +
// renew expiry + email, logged) a pending team invite. Principal of
// the invite's own contractor company only; another company's invite
// is a 404. Mirrors the admin resend route's no-captcha stance for an
// already-authenticated, rate-limited action.
import { NextRequest, NextResponse } from "next/server";
import { secureRoute, RouteError } from "@/lib/security/secure-route";
import { isUuid } from "@/lib/security/validate";
import type { IdRouteContext } from "@/lib/types/route-context";
import {
  resendTeamInvite,
  resolveTeamContext,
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
      const result = await resendTeamInvite(svc, ctx, user, id);
      return NextResponse.json({
        ok: true,
        email_status: result.emailStatus,
        resend_count: result.resendCount,
        status: "pending",
      });
    }
  );
}
