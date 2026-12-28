// lib/email/log-access.ts — server-only authorization for the Email
// Log API routes (app/api/email-log/*). Same pattern as
// app/api/membership-requests: authenticate the caller (Bearer token
// or cookie session), verify authorization server-side, then read
// with the service role, explicitly scoped:
//   - platform admin (platform_admins / app_admins / admin_users)
//       -> all email_logs rows
//   - org owner/admin -> only rows with organization_id = their org
//   - anyone else -> 403 with a clear message
// RLS on email_logs (migration 0011) enforces the same rule for
// direct browser queries; this route check is what the UI relies on.
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createUserClient } from "@/lib/supabase/user";
import { createServiceClient } from "@/lib/supabase/service";

export type EmailLogAccess = {
  svc: any;
  user: { id: string; email?: string | null };
  profile: any;
  isPlatformAdmin: boolean;
  isOrgAdmin: boolean;
  organizationId: string | null;
};

export async function authorizeEmailLog(
  req: NextRequest
): Promise<{ access: EmailLogAccess } | { error: NextResponse }> {
  const authHeader = req.headers.get("authorization") || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
  const authClient: any = token ? createUserClient(token) : await createClient();
  const { data: userData, error: userErr } = await authClient.auth.getUser();
  if (userErr || !userData?.user) {
    return {
      error: NextResponse.json({ error: "Sign in required" }, { status: 401 }),
    };
  }
  const user = userData.user;

  let svc: any;
  try {
    svc = createServiceClient();
  } catch (e: any) {
    console.error("[email-log] service client:", e.message);
    return {
      error: NextResponse.json(
        {
          error:
            "Server configuration missing (SUPABASE_SERVICE_ROLE_KEY in Vercel for this environment)",
        },
        { status: 500 }
      ),
    };
  }

  const [{ data: profile }, { data: pa }, { data: aa }, { data: au }] =
    await Promise.all([
      svc
        .from("profiles")
        .select("id,email,org_id,role")
        .eq("id", user.id)
        .maybeSingle(),
      svc.from("platform_admins").select("user_id").eq("user_id", user.id).maybeSingle(),
      svc.from("app_admins").select("user_id").eq("user_id", user.id).maybeSingle(),
      svc.from("admin_users").select("user_id").eq("user_id", user.id).limit(1).maybeSingle(),
    ]);

  const isPlatformAdmin = Boolean(pa || aa || au);
  const isOrgAdmin = Boolean(
    profile?.org_id && ["owner", "admin"].includes(profile?.role ?? "")
  );

  if (!isPlatformAdmin && !isOrgAdmin) {
    return {
      error: NextResponse.json(
        {
          error:
            `Your account (role: ${profile?.role ?? "none"}, organization: ` +
            `${profile?.org_id ? "attached" : "not attached"}) cannot view the Email Log. ` +
            "You must be a platform admin, or an owner/admin of the organization.",
        },
        { status: 403 }
      ),
    };
  }

  return {
    access: {
      svc,
      user,
      profile,
      isPlatformAdmin,
      isOrgAdmin,
      organizationId: profile?.org_id ?? null,
    },
  };
}

/** True when this viewer may see/act on a row with this organization. */
export function canAccessEmailLogRow(
  access: EmailLogAccess,
  rowOrganizationId: string | null | undefined
): boolean {
  if (access.isPlatformAdmin) return true;
  return Boolean(
    rowOrganizationId && rowOrganizationId === access.organizationId
  );
}

/** Friendly hint when migration 0011 has not been run in this project. */
export function emailLogTableError(message: string): string {
  const m = message.toLowerCase();
  if (
    m.includes("email_logs") &&
    (m.includes("does not exist") ||
      m.includes("schema cache") ||
      m.includes("could not find"))
  ) {
    return "The email_logs table does not exist yet — run supabase/migrations/0011_email_logs.sql in this Supabase project (ivibez-test first, then production), then reload.";
  }
  return message;
}
