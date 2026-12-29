import { NextResponse } from "next/server";
import { createUserClient } from "@/lib/supabase/user";
import { checkRateLimit } from "@/lib/security/rate-limit";

export async function GET(req: Request) {
  try {
    // Auth required below; bucket name was copy-pasted from
    // /api/me/permissions, so the two endpoints shared one limit.
    if (!(await checkRateLimit(req, "GET:/api/providers", 30))) {
      return NextResponse.json({ error: "Too many requests. Please try again later." }, { status: 429 });
    }
    const authHeader = req.headers.get("authorization") || "";
    const token = authHeader.startsWith("Bearer ")
      ? authHeader.slice(7)
      : null;

    if (!token) {
      return NextResponse.json({ error: "Missing token" }, { status: 401 });
    }

    // User-scoped client so profile/admin queries run under the caller's
    // JWT + RLS (previously a cookie/anon client: getUser(token) validated
    // the token but later queries did not carry it).
    const supabase = createUserClient(token);
    const { data: userData, error: userErr } =
      await supabase.auth.getUser();

    if (userErr || !userData?.user) {
      return NextResponse.json({ error: "Invalid session" }, { status: 401 });
    }

    const user = userData.user;

    /* ===============================
       PLATFORM ADMIN CHECK
    =============================== */

    const { data: platformAdmin } = await supabase
      .from("platform_admins")
      .select("id")
      .eq("user_id", user.id)
      .maybeSingle();

    const isSuperAdmin = !!platformAdmin;

    /* ===============================
       PROFILE CHECK
    =============================== */

    const { data: profile } = await supabase
      .from("profiles")
      .select("org_id, role")
      .eq("id", user.id)
      .maybeSingle();

    const orgRole = profile?.role || null;
    const orgId = profile?.org_id || null;

    /* ===============================
       PERMISSION RESOLUTION
    =============================== */

    const canManageMembers =
      isSuperAdmin ||
      ["owner", "admin", "manager"].includes(orgRole || "");

    const canInvite =
      isSuperAdmin ||
      ["owner", "admin", "manager"].includes(orgRole || "");

    const canRemoveMembers =
      isSuperAdmin ||
      ["owner", "admin"].includes(orgRole || "");

    return NextResponse.json({
      isSuperAdmin,
      orgRole,
      orgId,
      canManageMembers,
      canInvite,
      canRemoveMembers,
    });

  } catch (err: any) {
    return NextResponse.json(
      { error: "Request failed" },
      { status: 500 }
    );
  }
}