// app/api/contractor-team/route.ts — contractor team invites.
//
// GET  list own company's roster (+ pending invites, principal only)
// POST invite a team member into the caller's OWN contractor company
//
// The caller must be a vendor login linked as the principal of a
// contractor record (contractors.profile_id). org/contractor/role are
// derived server-side in lib/contractor-team/team.ts — the client can
// only choose email, name, and team_role (team_member | team_lead,
// both profile role "vendor"). See that file for the org model.
import { NextRequest } from "next/server";
import { secureRoute } from "@/lib/security/secure-route";
import {
  createTeamInvite,
  listTeam,
  resolveTeamContext,
  service,
} from "@/lib/contractor-team/team";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  return secureRoute(
    req,
    { requireCaptcha: false, requireOrg: true, requiredRoles: ["vendor"] },
    async ({ user, profile }) => {
      const svc = service();
      const ctx = await resolveTeamContext(svc, user, profile);
      const { members, invites } = await listTeam(svc, ctx, user);
      return {
        company: {
          id: ctx.contractor.contractorId,
          name: ctx.contractor.companyName,
        },
        isPrincipal: ctx.isPrincipal,
        myTeamRole: ctx.myTeamRole,
        members,
        invites,
      };
    }
  );
}

export async function POST(req: NextRequest) {
  return secureRoute(
    req,
    {
      expectedAction: "contractor_team_invite",
      requiredRoles: ["vendor"],
      requireOrg: true,
      logCaptcha: true,
    },
    async ({ user, profile, body }) => {
      const svc = service();
      const ctx = await resolveTeamContext(svc, user, profile);
      const result = await createTeamInvite(
        svc,
        ctx,
        { id: user.id, email: user.email ?? null },
        body ?? {}
      );
      return {
        success: true,
        invitation_id: result.invitationId,
        email_status: result.emailStatus,
        team_role: result.teamRole,
        status: "pending",
      };
    }
  );
}
