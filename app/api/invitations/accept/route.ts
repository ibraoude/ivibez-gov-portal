import { NextResponse } from "next/server";
import { NextRequest } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { verifyRecaptchaV3 } from "@/lib/security/recaptcha";
import { checkRateLimit } from "@/lib/security/rate-limit";
import {
  applyInvitation,
  authenticateBearerUser,
  lookupInvitationForAccept,
} from "@/lib/invitations/apply";
import { notifyBestEffort, notifyWelcomeOnce } from "@/lib/email/notify";
import { captureError } from "@/lib/monitoring";
import { claimRecordsForUser } from "@/lib/access-links/claim";

export const runtime = "nodejs";

// Accepting an invitation requires: rate limit, an authenticated session
// (callers already send a Bearer token — it was previously ignored, so
// anyone holding the invite link could burn it), captcha when the caller
// sends one, and the signed-in email must match the invited email.
//
// The apply itself (claim-first atomic claim, M7 token-hash/expiry/email
// checks, no-downgrade/no-move guard, rollback on failure, profile
// org/role attach, and vendor contractor-record create/link) lives in
// lib/invitations/apply.ts, shared with /api/invitations/repair-pending.
// On success returns { success, role, landing } so the client can send
// vendors to /contractor, clients to /client, everyone else /dashboard.
export async function POST(req: NextRequest) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/invitations/accept", 10))) {
      return NextResponse.json({ error: "Too many requests. Please try again later." }, { status: 429 });
    }

    const { user, missingToken } = await authenticateBearerUser(req);
    if (!user) {
      return NextResponse.json(
        { error: missingToken ? "Sign in to accept this invitation" : "Invalid session" },
        { status: 401 }
      );
    }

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
    const { data: inv, error } = await lookupInvitationForAccept(supabase, token);

    if (error) {
      console.error("[invitations/accept] lookup failed:", error.message);
      return NextResponse.json({ error: "Server error" }, { status: 500 });
    }
    if (!inv) return NextResponse.json({ error: "Invalid invitation token" }, { status: 404 });

    const result = await applyInvitation({
      supabase,
      invitation: inv,
      user,
      source: "token",
    });
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }

    // Claim pre-account records for this email (signed-link parity):
    // an invited client/contractor must not wait for a second login.
    if (user.email && ((user as any).email_confirmed_at || (user as any).confirmed_at)) {
      try { await claimRecordsForUser(supabase, user.id, user.email); }
      catch { /* best-effort */ }
    }

    // One-time welcome (deduped per address; users who already got it
    // at email verification are skipped). Non-blocking.
    if (user.email) {
      await notifyBestEffort("welcome", async (svc) => {
        const { data: profile } = await svc
          .from("profiles")
          .select("first_name,full_name,org_id")
          .eq("id", user.id)
          .maybeSingle();
        return notifyWelcomeOnce(svc, {
          userId: user.id,
          email: user.email,
          name: profile?.first_name ?? profile?.full_name ?? null,
          orgId: profile?.org_id ?? null,
        });
      });
    }

    return NextResponse.json({
      success: true,
      role: result.role,
      landing: result.landing,
    });
  } catch (e) {
    captureError(e, { route: "api/invitations/accept" });
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
