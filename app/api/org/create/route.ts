import { secureRoute, RouteError } from "@/lib/security/secure-route";
import { logAudit } from "@/lib/audit/log-audit";
import { NextRequest } from "next/server";
import { Database } from "@/types/database";

type OrgInsert = Database["public"]["Tables"]["organizations"]["Insert"];

export async function POST(req: NextRequest) {
  return secureRoute(
    req,
    {
      expectedAction: "org_create",
      minScore: 0.7,
      requireOrg: false,
      requiredRoles: [],
      logCaptcha: true,
    },
    async ({ user, supabase, body, captcha, isPlatformAdmin }) => {
      // Org creation is platform-admin only (also enforced by RLS +
      // trigger in 0006_portals_mobile.sql). Everyone else joins by
      // invitation / membership request, or applies as a contractor.
      if (!isPlatformAdmin) {
        throw new RouteError(
          "Only platform admin can create organizations",
          403
        );
      }

      const orgName = String(body?.orgName || "").trim();

      if (!orgName || orgName.length > 200) {
        throw new RouteError("orgName required (max 200 chars)", 400);
      }

      const { data: existing } = await supabase
        .from("organizations")
        .select("id")
        .eq("name", orgName)
        .eq("created_by", user.id)
        .maybeSingle();

      if (existing) {
        throw new RouteError("You already created an organization with this name", 409);
      }

      const orgPayload: OrgInsert = {
        name: orgName,
        created_by: user.id,
        email: String(body?.email || user.email || ""),
        city: String(body?.city || "Glen Burnie"),
        state: String(body?.state || "MD"),
        country: String(body?.country || "US"),
      };

      const { data: org, error: orgError } = await supabase
        .from("organizations")
        .insert(orgPayload)
        .select()
        .single();

      if (orgError || !org) {
        console.error("[org/create]", orgError); throw new RouteError("Failed to create organization", 400);
      }

      // Do NOT move the platform admin's own profile into the new org
      // (that silently made them owner and pulled them out of their
      // current org). Only attach when explicitly requested.
      const attach = body?.attach === true;
      if (attach) {
        const { data: attached, error: profileError } = await supabase
          .from("profiles")
          .upsert(
            {
              id: user.id,
              email: user.email ?? null,
              org_id: org.id,
              company: org.name,
              role: "owner",
              updated_at: new Date().toISOString(),
            },
            { onConflict: "id" }
          )
          .select("id, org_id")
          .single();

        if (profileError || !attached?.org_id) {
          console.error("[org/create] profile", profileError); throw new RouteError("Failed to attach profile to organization", 400);
        }
      }

      await logAudit({
        supabase,
        org_id: org.id,
        user_id: user.id,
        action: "org_created",
        entity_type: "organization",
        entity_id: org.id,
        metadata: {
          captcha_score: captcha?.score ?? null,
          attach,
        },
      });

      return {
        success: true,
        org_id: org.id,
        attached: attach,
      };
    }
  );
}