/* eslint-disable @typescript-eslint/no-explicit-any -- service-role reads + 0039 RPC, untyped tables (same pattern as app/api/contractor-team). */
// app/api/client-team/route.ts — client company team invites (0039).
//
// POST { company_id, email, name?, team_role } invite a teammate into
// the caller's OWN client company with a scoped role
// (team_lead | team_member | billing | viewer — never principal,
// never a staff/platform role; profiles.role stays "client").
//
// Authorization is the 0039 RPC, not this route's say-so: the RPC runs
// as the signed-in caller (secureRoute's user client), so
// invite_client_team_member() itself enforces client_can(company,
// 'manage_team') — principal/team_lead only, team_lead cannot invite
// another team_lead, staff/contractor emails refused. This route adds
// the contractor-team pattern around it: rate limit + reCAPTCHA
// (secureRoute), branded invite email with the accept link, Email Log
// row related to the invitation (token scrubbed from the stored copy;
// the DB stores only its hash — 0039 guard trigger), audit log.
//
// The raw token returned by the RPC is used once, in the email link,
// and is never returned to the caller or logged.
import { NextRequest } from "next/server";
import { secureRoute, RouteError } from "@/lib/security/secure-route";
import { createServiceClient } from "@/lib/supabase/service";
import { isEmail, capString } from "@/lib/security/validate";
import { logAudit } from "@/lib/audit/log-audit";
import { teamInviteEmail } from "@/lib/email/templates";
import { sendRenderedEmail } from "@/lib/email/send";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TEAM_ROLES = ["team_lead", "team_member", "billing", "viewer"] as const;
type TeamRole = (typeof TEAM_ROLES)[number];

const TEAM_ROLE_LABELS: Record<TeamRole, string> = {
  team_lead: "Team lead",
  team_member: "Team member",
  billing: "Billing",
  viewer: "Viewer (read-only)",
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Map a 0039 RPC failure to a safe, user-facing RouteError. */
function rpcError(error: any): RouteError {
  const message = String(error?.message ?? "");
  if (/could not find the function|does not exist|schema cache/i.test(message)) {
    return new RouteError(
      "Client team invites are not enabled yet (database update 0039 pending). Ask iVIbeZ admin.",
      503
    );
  }
  if (/not permitted|only the principal/i.test(message)) {
    return new RouteError(
      /only the principal/i.test(message)
        ? "Only the company principal can invite a team lead."
        : "Only the company principal or a team lead can invite teammates.",
      403
    );
  }
  if (/already an active team member/i.test(message)) {
    return new RouteError("That email is already on your company team.", 409);
  }
  if (/staff or contractor account/i.test(message)) {
    return new RouteError(
      "That email belongs to a staff or contractor account and cannot join a client team.",
      409
    );
  }
  if (/company not found/i.test(message)) {
    return new RouteError("Client company not found.", 404);
  }
  if (/invalid client team role|valid email/i.test(message)) {
    return new RouteError("Enter a valid email and team role.", 400);
  }
  console.error("[client-team] invite RPC failed:", message);
  return new RouteError("Could not send the invitation. Please try again.", 500);
}

export async function POST(req: NextRequest) {
  return secureRoute(
    req,
    {
      expectedAction: "client_team_invite",
      // Client logins need no organization (0039); viewer covers a
      // legacy org-less principal not yet claimed to role "client".
      // Staff/contractor roles never reach the handler, and the RPC
      // still requires manage_team on the named company.
      requireOrg: false,
      requiredRoles: ["client", "viewer"],
      logCaptcha: true,
    },
    async ({ user, supabase, body }) => {
      const companyId = String(body?.company_id ?? body?.companyId ?? "").trim();
      const email = String(body?.email ?? "").trim().toLowerCase();
      const inviteeName = capString(body?.name, 120) || null;
      const teamRoleRaw = String(body?.team_role ?? body?.teamRole ?? "team_member")
        .trim().toLowerCase();

      if (!UUID_RE.test(companyId)) {
        throw new RouteError("Client company not found.", 404);
      }
      if (!isEmail(email)) {
        throw new RouteError("Enter a valid email address for your teammate.", 400);
      }
      if (user.email && email === String(user.email).trim().toLowerCase()) {
        throw new RouteError("That is your own email — you are already on the team.", 409);
      }
      if (!(TEAM_ROLES as readonly string[]).includes(teamRoleRaw)) {
        throw new RouteError(
          "Invalid team role. Client team invites can only grant Team lead, Team member, Billing or Viewer.",
          400
        );
      }
      const teamRole = teamRoleRaw as TeamRole;

      // Runs as the caller: client_can(manage_team) is enforced in DB.
      const { data, error } = await (supabase as any).rpc(
        "invite_client_team_member",
        {
          p_company_id: companyId,
          p_email: email,
          p_team_role: teamRole,
          p_display_name: inviteeName,
        }
      );
      if (error) throw rpcError(error);
      const invite = Array.isArray(data) ? data[0] : data;
      const invitationId = invite?.invitation_id ?? null;
      const memberId = invite?.member_id ?? null;
      const token = typeof invite?.token === "string" ? invite.token : "";
      if (!invitationId || !token) {
        console.error("[client-team] invite RPC returned no invitation/token");
        throw new RouteError("Could not send the invitation. Please try again.", 500);
      }

      // Company + inviter display details for the email (service role,
      // after the RPC proved the caller manages this company).
      const svc: any = createServiceClient();
      const [{ data: company }, { data: inviter }] = await Promise.all([
        svc.from("client_companies").select("id,name,org_id")
          .eq("id", companyId).maybeSingle(),
        svc.from("profiles")
          .select("full_name,first_name,last_name,email")
          .eq("id", user.id).maybeSingle(),
      ]);
      const companyName =
        typeof company?.name === "string" && company.name.trim()
          ? company.name.trim()
          : "your company";
      const orgId = company?.org_id ?? null;
      const inviterName =
        inviter?.full_name?.trim() ||
        [inviter?.first_name, inviter?.last_name].filter(Boolean).join(" ").trim() ||
        null;

      const appUrl = (
        process.env.NEXT_PUBLIC_APP_URL ||
        process.env.NEXT_PUBLIC_SITE_URL ||
        "https://www.ivibezsolutions.com"
      ).replace(/\/+$/, "");
      const inviteUrl = `${appUrl}/invite/accept?token=${encodeURIComponent(token)}`;

      // Branded email + Email Log (related to the invitation). The raw
      // token/link are scrubbed from the stored log copy.
      const emailStatus = await sendRenderedEmail({
        to: email,
        email: teamInviteEmail({
          inviteUrl,
          role: TEAM_ROLE_LABELS[teamRole].toLowerCase(),
          kind: "client",
          expiresDays: 7,
          orgName: companyName,
          inviterName,
          inviteeName,
        }),
        template: "client_team_invite",
        organizationId: orgId,
        sentBy: user.id,
        sentByEmail: user.email ?? null,
        relatedType: "invitation",
        relatedId: invitationId,
        redactValues: [token, inviteUrl],
      });

      try {
        await svc.from("invitations")
          .update({ last_email_status: emailStatus })
          .eq("id", invitationId);
      } catch { /* invite tracking column is best-effort */ }

      await logAudit({
        supabase: svc,
        org_id: orgId,
        user_id: user.id,
        action: "client_team_invite_created",
        entity_type: "invitation",
        entity_id: invitationId,
        metadata: {
          email,
          invitee_name: inviteeName,
          client_company_id: companyId,
          team_role: teamRole,
          email_status: emailStatus,
        },
      });

      return {
        success: true,
        invitation_id: invitationId,
        member_id: memberId,
        email_status: emailStatus,
        team_role: teamRole,
        status: "pending",
        expires_at: invite?.expires_at ?? null,
      };
    }
  );
}
