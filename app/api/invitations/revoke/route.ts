//app/api/invitations/revoke/route.ts
import { secureRoute, RouteError } from "@/lib/security/secure-route";
import { isUuid } from "@/lib/security/validate";
import { logAudit } from "@/lib/audit/log-audit";
import { NextRequest } from "next/server";
import { updateInvitationToken } from "@/lib/invitations/token";
import type { SupabaseClient } from "@supabase/supabase-js";

type SecureContext = {
  supabase: SupabaseClient;
  user: {
    id: string;
  };
  profile: {
    role: string | null;
    org_id: string | null;
  };
  body: any;
  captcha?: {
    score?: number;
  };
};

export async function POST(req: NextRequest) {
  return secureRoute(
    req,
    {
      expectedAction: "invite_revoke",
      minScore: 0.7,
      requiredRoles: [],   // handled manually
      requireOrg: false,
      logCaptcha: true,
    },
    async (ctx: SecureContext) => {

      const { supabase, user, profile, body, captcha } = ctx;

      const inviteId = String(body?.inviteId || "").trim();
      if (inviteId && !isUuid(inviteId)) throw new RouteError("Invalid invite ID", 400);

      if (!inviteId) {
        throw new RouteError("Invite ID required", 400);
      }

      /* ===============================
         🔐 CHECK PLATFORM ADMIN
      =============================== */

      const adminChecks = await Promise.all([
        supabase.from("platform_admins").select("user_id").eq("user_id", user.id).maybeSingle(),
        supabase.from("app_admins").select("user_id").eq("user_id", user.id).maybeSingle(),
        supabase.from("admin_users").select("user_id").eq("user_id", user.id).limit(1).maybeSingle(),
      ]);
      const isSuperAdmin = adminChecks.some((r) => r.data);

      /* ===============================
         🔍 FETCH INVITE
      =============================== */

      const { data: invite, error: fetchErr } = await supabase
        .from("invitations")
        .select("*")
        .eq("id", inviteId)
        .single();

      if (fetchErr || !invite) {
        throw new RouteError("Invitation not found", 404);
      }

      /* ===============================
         🔐 AUTHORIZATION LOGIC
      =============================== */

      if (!isSuperAdmin) {

        if (!profile.org_id) {
          throw new RouteError("User not attached to organization", 403);
        }

        const userRole = profile.role ?? "";

        // Owner/admin only: invitations UPDATE RLS is org-admin only,
        // so a manager passing here only failed later at the write.
        if (!["owner", "admin"].includes(userRole)) {
          throw new RouteError("Insufficient role privileges", 403);
        }

        if (invite.org_id !== profile.org_id) {
          throw new RouteError("Unauthorized organization access", 403);
        }
      }

      /* ===============================
         🔐 Cannot revoke accepted invite
      =============================== */

      if (invite.accepted_at) {
        throw new RouteError("Cannot revoke accepted invitation", 409);
      }

      /* ===============================
         🗑 DELETE INVITE
      =============================== */

      // Soft-revoke (was hard DELETE, destroying the audit trail) + org
      // scope. M7: clear BOTH token columns (token_hash + legacy
      // plaintext token; helper falls back pre-0015).
      const { error: deleteErr } = await updateInvitationToken(
        supabase,
        inviteId,
        { revoked_at: new Date().toISOString() },
        null,
        { orgId: isSuperAdmin ? null : profile.org_id }
      );

      if (deleteErr) {
        throw deleteErr;
      }

      /* ===============================
         🧾 AUDIT LOG
      =============================== */

      await logAudit({
        supabase,
        org_id: invite.org_id,
        user_id: user.id,
        action: "invite_revoked",
        entity_type: "invitation",
        entity_id: inviteId,
        metadata: {
          email: invite.email,
          role: invite.role,
          revoked_by_super_admin: isSuperAdmin,
          captcha_score: captcha?.score ?? null,
        },
      });

      return { success: true };
    }
  );
}