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
    async ({ user, supabase, body, captcha, profile, isPlatformAdmin }) => {
      const orgName = String(body?.orgName || "").trim();

      if (!orgName || orgName.length > 200) {
        throw new RouteError("orgName required (max 200 chars)", 400);
      }
      // Creating an org silently moved the caller out of their current org.
      if (profile.org_id && !isPlatformAdmin) {
        throw new RouteError("You already belong to an organization", 409);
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
        email: "",
        city: "",
        country: "",
      };

      const { data: org, error: orgError } = await supabase
        .from("organizations")
        .insert(orgPayload)
        .select()
        .single();

      if (orgError || !org) {
        console.error("[org/create]", orgError); throw new RouteError("Failed to create organization", 400);
      }

      const { error: profileError } = await supabase
        .from("profiles")
        .update({
          org_id: org.id,
          company: org.name,
          role: "client",
          updated_at: new Date().toISOString(),
        })
        .eq("id", user.id);

      if (profileError) {
        console.error("[org/create] profile", profileError); throw new RouteError("Failed to attach profile to organization", 400);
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
        },
      });

      return {
        success: true,
        org_id: org.id,
      };
    }
  );
}