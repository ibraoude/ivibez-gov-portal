import { secureRoute, RouteError } from "@/lib/security/secure-route";
import { isEmail, isUuid } from "@/lib/security/validate";
import { NextRequest } from "next/server";
import { logAudit } from "@/lib/audit/log-audit";
import { Resend } from "resend";
import crypto from "crypto";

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

      const role = String(body?.role || "viewer");

      const requestedOrgId = body?.org_id || null;

      if (!email) {
        throw new RouteError("Email required", 400);
      }

      if (!isEmail(email)) {
        throw new RouteError("Invalid email address", 400);
      }
      // Role was previously taken verbatim: a manager could invite an "owner".
      const INVITABLE_ROLES = ["manager", "member", "client", "vendor"]; // org invites; admin/auditor/viewer = platform admin only (DB 0006)
      if (!INVITABLE_ROLES.includes(role)) {
        throw new RouteError("Invalid role", 400);
      }

      /* ===============================
         🔐 CHECK IF PLATFORM ADMIN
      =============================== */

      const { data: platformAdmin } = await supabase
        .from("platform_admins")
        .select("id")
        .eq("user_id", user.id)
        .maybeSingle();

      const isSuperAdmin = !!platformAdmin;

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

        if (!["owner", "admin", "manager"].includes(String(userRole))) {
          throw new RouteError("Insufficient role privileges", 403);
        }

        // Only owner (or platform admin) may grant admin.
        if (role === "admin" && userRole !== "owner") {
          throw new RouteError("Only an owner can invite an admin", 403);
        }
        orgId = orgIdFromProfile;
      }
      if (!orgId || !isUuid(String(orgId))) {
        throw new RouteError("Invalid org_id", 400);
      }

      /* ===============================
         1️⃣ CREATE INVITATION
      =============================== */

      const token = crypto.randomBytes(32).toString("hex");

      const { data: invite, error } = await supabase
        .from("invitations")
        .insert({
          org_id: orgId,
          email,
          role,
          token,
          invited_by: user.id,
          // Email copy promised 7 days but expires_at was never set.
          expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        })
        .select()
        .single();

      if (error) {
        throw error;
      }

      /* ===============================
         2️⃣ SEND EMAIL
      =============================== */

      const resend = new Resend(process.env.RESEND_API_KEY!);

      const inviteUrl = `${process.env.NEXT_PUBLIC_APP_URL}/invite/accept?token=${token}`;

      try {
        await resend.emails.send({
          from: "Compliance Portal <no-reply@ivibezsolutions.com>",
          to: email,
          subject: "You’ve been invited to join the Compliance Platform",
          html: `
            <div style="font-family: Arial; padding: 30px;">
              <h2>You’ve been invited</h2>
              <p>You have been invited to join your organization.</p>

              <a href="${inviteUrl}"
                 style="display:inline-block;padding:12px 24px;background:#1e40af;color:white;text-decoration:none;border-radius:6px;">
                 Accept Invitation
              </a>

              <p style="margin-top:20px;font-size:12px;color:#666;">
                This link expires in 7 days.
              </p>
            </div>
          `,
        });
      } catch (emailError) {
        console.error("Invite email failed:", emailError);
      }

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
          role,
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
      };
    }
  );
}