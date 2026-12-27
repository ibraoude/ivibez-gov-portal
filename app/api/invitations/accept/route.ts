import { NextResponse } from "next/server";
import { NextRequest } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { createUserClient } from "@/lib/supabase/user";
import { verifyRecaptchaV3 } from "@/lib/security/recaptcha";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { logAudit } from "@/lib/audit/log-audit";

export const runtime = "nodejs";

// Accepting an invitation requires: rate limit, an authenticated session
// (callers already send a Bearer token — it was previously ignored, so anyone
// holding the invite link could burn it), captcha when the caller sends one,
// and the signed-in email must match the invited email. On success the
// profile is attached to the org with the invited role (previously the invite
// was merely marked accepted and the user gained nothing).
const ACCEPTABLE_ROLES = ["admin", "manager", "member", "client", "auditor", "viewer", "vendor"];

export async function POST(req: NextRequest) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/invitations/accept", 10))) {
      return NextResponse.json({ error: "Too many requests. Please try again later." }, { status: 429 });
    }

    const authHeader = req.headers.get("authorization") || "";
    const accessToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
    if (!accessToken) {
      return NextResponse.json({ error: "Sign in to accept this invitation" }, { status: 401 });
    }
    const userClient = createUserClient(accessToken);
    const { data: userData, error: userErr } = await userClient.auth.getUser();
    if (userErr || !userData?.user?.email) {
      return NextResponse.json({ error: "Invalid session" }, { status: 401 });
    }
    const user = userData.user;

    const body = await req.json().catch(() => ({}));
    // Callers disagree on the field name ({token} vs {inviteToken}); accept both.
    const token = String(body.inviteToken ?? body.token ?? "").trim();
    if (!token || token.length > 256) {
      return NextResponse.json({ error: "Missing invitation token" }, { status: 400 });
    }

    const recaptchaToken = String(body.recaptchaToken ?? "").trim();
    if (recaptchaToken) {
      const captcha = await verifyRecaptchaV3({ token: recaptchaToken, expectedAction: "invite_accept" });
      if (!captcha.ok) {
        return NextResponse.json({ error: "Security verification failed" }, { status: 403 });
      }
    }

    const supabase = createServiceClient();
    const { data: inv, error } = await supabase
      .from("invitations")
      .select("id, email, role, org_id, expires_at, accepted_at, revoked_at")
      .eq("token", token)
      .maybeSingle();

    if (error) {
      console.error("[invitations/accept] lookup failed:", error.message);
      return NextResponse.json({ error: "Server error" }, { status: 500 });
    }
    if (!inv) return NextResponse.json({ error: "Invalid invitation token" }, { status: 404 });
    if (inv.revoked_at) return NextResponse.json({ error: "Invitation was revoked" }, { status: 410 });
    if (inv.accepted_at) return NextResponse.json({ error: "Invitation already accepted" }, { status: 409 });
    if (inv.expires_at && new Date(inv.expires_at) <= new Date()) {
      return NextResponse.json({ error: "Invitation expired" }, { status: 410 });
    }
    if (inv.email.toLowerCase() !== user.email!.toLowerCase()) {
      return NextResponse.json(
        { error: "This invitation was sent to a different email address" },
        { status: 403 }
      );
    }

    const role = ACCEPTABLE_ROLES.includes(inv.role ?? "") ? inv.role! : "viewer";

    const { error: profileErr } = await supabase
      .from("profiles")
      .update({ org_id: inv.org_id, role, updated_at: new Date().toISOString() })
      .eq("id", user.id);
    if (profileErr) {
      console.error("[invitations/accept] profile update failed:", profileErr.message);
      return NextResponse.json({ error: "Server error" }, { status: 500 });
    }

    // Single-use: clear the token. Guard on accepted_at still being null so a
    // concurrent accept cannot double-apply.
    const { data: updated, error: updErr } = await supabase
      .from("invitations")
      .update({ accepted_at: new Date().toISOString(), token: null })
      .eq("id", inv.id)
      .is("accepted_at", null)
      .select("id")
      .maybeSingle();
    if (updErr || !updated) {
      return NextResponse.json({ error: "Invitation already accepted" }, { status: 409 });
    }

    await logAudit({
      supabase,
      org_id: inv.org_id,
      user_id: user.id,
      action: "invite_accepted",
      entity_type: "invitation",
      entity_id: inv.id,
      metadata: { role },
    });

    return NextResponse.json({ success: true });
  } catch (e) {
    console.error("[invitations/accept] error:", e);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
