import { secureRoute, RouteError } from "@/lib/security/secure-route";
import { isEmail, isUuid } from "@/lib/security/validate";
import { NextRequest } from "next/server";
import { logAudit } from "@/lib/audit/log-audit";
import { teamInviteEmail } from "@/lib/email/templates";
import { sendRenderedEmail } from "@/lib/email/send";
import { generateInvitationToken, insertInvitationWithHashedToken } from "@/lib/invitations/token";
import { emailIsContractor } from "@/lib/contractors/isolation";
import { emailIsClient } from "@/lib/clients/isolation";

type SecureContext = {
  supabase: any;
  user: {
    id: string;
  };
  profile: {
    role: string | null;
    org_id: string | null;
  };
  body?: any;
  captcha?: {
    score?: number;
  };
};

export async function POST(req: NextRequest) {
  return secureRoute(
    req,
    {
      expectedAction: "invite_create",
      requiredRoles: [], // handled manually below
      requireOrg: false,
      logCaptcha: true,
    },
    async ({ supabase, user, profile, body, captcha }: SecureContext) => {

      /* ===============================
         0️⃣ PARSE BODY
      =============================== */

      const email = String(body?.email || "")
        .trim()
        .toLowerCase();

      const role = String(body?.role || "member");
      const inviteeName = String(body?.name || "").trim().slice(0, 120) || null;

      const requestedOrgId = body?.org_id || null;

      if (!email) {
        throw new RouteError("Email required", 400);
      }

      if (!isEmail(email)) {
        throw new RouteError("Invalid email address", 400);
      }
      // Owner/admin invites only (checked below); "owner" is never
      // invitable. Admin role: owner or platform admin only.
      const INVITABLE_ROLES = ["admin", "manager", "member", "client", "vendor"];
      if (!INVITABLE_ROLES.includes(role)) {
        throw new RouteError("Invalid role", 400);
      }

      /* ===============================
         🔐 CHECK IF PLATFORM ADMIN
      =============================== */

      const adminChecks = await Promise.all([
        supabase.from("platform_admins").select("user_id").eq("user_id", user.id).maybeSingle(),
        supabase.from("app_admins").select("user_id").eq("user_id", user.id).maybeSingle(),
        supabase.from("admin_users").select("user_id").eq("user_id", user.id).limit(1).maybeSingle(),
      ]);
      const isSuperAdmin = adminChecks.some((r) => r.data);

      /* ===============================
         🔐 ORG RESOLUTION LOGIC
      =============================== */

      let orgId: string | null = null;

      if (isSuperAdmin) {
        // Super admin can invite to any org
        if (!requestedOrgId) {
          throw new RouteError("org_id required for super_admin", 400);
        }

        orgId = requestedOrgId;
      } else {
        const userRole = profile?.role;
        const orgIdFromProfile = profile?.org_id;

        if (!orgIdFromProfile) {
          throw new RouteError("User not attached to organization", 403);
        }

        if (!["owner", "admin"].includes(String(userRole))) {
          throw new RouteError("Only the organization owner or an admin can invite people", 403);
        }

        // Only owner (or platform admin) may grant admin.
        if (role === "admin" && userRole !== "owner") {
          throw new RouteError("Only an owner can invite an admin", 403);
        }
        if (requestedOrgId && requestedOrgId !== orgIdFromProfile) {
          throw new RouteError("You can only invite people to your own organization", 403);
        }
        orgId = orgIdFromProfile;
      }
      if (!orgId || !isUuid(String(orgId))) {
        throw new RouteError("Invalid org_id", 400);
      }

      /* ===============================
         1️⃣ DUPLICATE / MEMBER CHECKS
      =============================== */

      const { data: existing } = await supabase
        .from("invitations")
        .select("id, expires_at")
        .eq("org_id", orgId)
        .ilike("email", email)
        .is("accepted_at", null)
        .is("revoked_at", null)
        .limit(1)
        .maybeSingle();
      if (existing) {
        throw new RouteError(
          "A pending invitation already exists for this email. Use Resend on the organization page instead.",
          409
        );
      }

      const { data: member } = await supabase
        .from("profiles")
        .select("id")
        .eq("org_id", orgId)
        .ilike("email", email)
        .limit(1)
        .maybeSingle();
      if (member) {
        throw new RouteError("This person is already a member of the organization.", 409);
      }

      // Client/contractor isolation: one login, one hat. A client
      // invitation never goes to a contractor address, and a
      // contractor (vendor) invitation never goes to a client
      // address — accepting would dual-hat the account. Staff
      // invitations are an admin promotion and stay allowed.
      if (role === "client" && await emailIsContractor(supabase, email)) {
        throw new RouteError(
          "That email belongs to a contractor login. A contractor cannot also be invited as a client — use a different email for the client account.",
          409
        );
      }
      if (role === "vendor" && await emailIsClient(supabase, email)) {
        throw new RouteError(
          "That email belongs to a client login. A client cannot also be invited as a contractor — use a different email for the contractor account.",
          409
        );
      }

      const [{ data: org }, { data: inviter }] = await Promise.all([
        supabase.from("organizations").select("name").eq("id", orgId).maybeSingle(),
        supabase
          .from("profiles")
          .select("full_name, first_name, last_name, email")
          .eq("id", user.id)
          .maybeSingle(),
      ]);
      const inviterName =
        inviter?.full_name ||
        [inviter?.first_name, inviter?.last_name].filter(Boolean).join(" ") ||
        null;

      /* ===============================
         2️⃣ CREATE INVITATION
      =============================== */

      // M7: only sha256(token) is stored (token_hash, token = null);
      // the raw token exists solely in the emailed link. Pre-0015
      // projects fall back to the plaintext column inside the helper.
      const token = generateInvitationToken();

      const { data: invite, error } = await insertInvitationWithHashedToken(
        supabase,
        {
          org_id: orgId,
          email,
          invitee_name: inviteeName,
          role,
          invited_by: user.id,
          // Email copy promised 7 days but expires_at was never set.
          expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        },
        token
      );

      if (error) {
        throw error;
      }

      /* ===============================
         2️⃣ SEND EMAIL
      =============================== */

      const appUrl = (process.env.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_SITE_URL || "https://www.ivibezsolutions.com").replace(/\/+$/, "");
      const inviteUrl = `${appUrl}/invite/accept?token=${token}`;

      const kind = role === "vendor" ? "contractor" : role === "client" ? "client" : "team";
      // Recorded in Email Log (email_logs, 0011) by sendRenderedEmail.
      const emailStatus = await sendRenderedEmail({
        to: email,
        email: teamInviteEmail({
          inviteUrl,
          role,
          kind,
          expiresDays: 7,
          orgName: org?.name ?? null,
          inviterName,
          inviteeName,
        }),
        template: "team_invite",
        organizationId: orgId,
        sentBy: user.id,
        // Email Log record link (0029 related_*): open the invitation
        // from the log row instead of matching on recipient/subject.
        relatedType: "invitation",
        relatedId: invite.id,
        // Invite token must never land in email_logs (0011).
        redactValues: [token, inviteUrl],
      });
      if (emailStatus !== "sent") console.error("Invite email not sent:", emailStatus);
      // Track delivery result on the invitation (0012; harmless pre-migration).
      await supabase
        .from("invitations")
        .update({ last_email_status: emailStatus })
        .eq("id", invite.id);

      /* ===============================
         3️⃣ AUDIT LOG
      =============================== */

      await logAudit({
        supabase,
        org_id: orgId,
        user_id: user.id,
        action: "invite_created",
        entity_type: "invitation",
        entity_id: invite.id,
        metadata: {
          email,
          invitee_name: inviteeName,
          role,
          email_status: emailStatus,
          created_by_super_admin: isSuperAdmin,
          captcha_score: captcha?.score ?? null,
        },
      });

      /* ===============================
         4️⃣ RESPONSE
      =============================== */

      return {
        success: true,
        invitation_id: invite.id,
        email_status: emailStatus,
        status: "pending",
      };
    }
  );
}