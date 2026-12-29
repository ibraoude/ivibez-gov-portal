import { NextResponse } from "next/server";
import { NextRequest } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { createUserClient } from "@/lib/supabase/user";
import { verifyRecaptchaV3 } from "@/lib/security/recaptcha";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { logAudit } from "@/lib/audit/log-audit";
import {
  isMissingTokenHashColumn,
  lookupInvitationByToken,
} from "@/lib/invitations/token";

export const runtime = "nodejs";

// Accepting an invitation requires: rate limit, an authenticated session
// (callers already send a Bearer token — it was previously ignored, so anyone
// holding the invite link could burn it), captcha when the caller sends one,
// and the signed-in email must match the invited email. On success the
// profile is attached to the org with the invited role (previously the invite
// was merely marked accepted and the user gained nothing).
//
// M7: the raw token is matched by SHA-256 against invitations.token_hash
// (legacy plaintext rows still match on token). Expiry is required — a null
// expires_at is expired, not eternal. The invitation is CLAIMED first with
// an atomic conditional update (accepted_at set, both token columns
// cleared, only while unaccepted/unrevoked/unexpired) so two concurrent
// accepts cannot both apply; if the profile update then fails, the claim
// is rolled back restoring the exact stored token values. Accepting never
// downgrades or moves an existing member: a profile already attached to
// an org is rejected (409) unless it is the same org and the invited role
// outranks the current one — an owner is therefore never downgraded or
// moved by an invitation.
const ACCEPTABLE_ROLES = ["admin", "manager", "member", "client", "auditor", "viewer", "vendor"];

const ROLE_RANK: Record<string, number> = {
  owner: 100,
  admin: 80,
  manager: 60,
  member: 40,
  auditor: 30,
  viewer: 20,
  client: 10,
  vendor: 10,
};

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
    const { data: inv, error } = await lookupInvitationByToken(
      supabase,
      token,
      "id, email, role, org_id, expires_at, accepted_at, revoked_at"
    );

    if (error) {
      console.error("[invitations/accept] lookup failed:", error.message);
      return NextResponse.json({ error: "Server error" }, { status: 500 });
    }
    if (!inv) return NextResponse.json({ error: "Invalid invitation token" }, { status: 404 });
    if (inv.revoked_at) return NextResponse.json({ error: "Invitation was revoked" }, { status: 410 });
    if (inv.accepted_at) return NextResponse.json({ error: "Invitation already accepted" }, { status: 409 });
    if (!inv.expires_at || new Date(inv.expires_at) <= new Date()) {
      return NextResponse.json({ error: "Invitation expired" }, { status: 410 });
    }
    if (inv.email.toLowerCase() !== user.email!.toLowerCase()) {
      return NextResponse.json(
        { error: "This invitation was sent to a different email address" },
        { status: 403 }
      );
    }

    const role = ACCEPTABLE_ROLES.includes(inv.role ?? "") ? inv.role! : "viewer";

    // No-downgrade / no-move guard, checked BEFORE claiming so a
    // rejected accept does not burn the invitation.
    const { data: profile, error: profileFetchErr } = await supabase
      .from("profiles")
      .select("id, org_id, role")
      .eq("id", user.id)
      .maybeSingle();
    if (profileFetchErr) {
      console.error("[invitations/accept] profile lookup failed:", profileFetchErr.message);
      return NextResponse.json({ error: "Server error" }, { status: 500 });
    }
    if (!profile) {
      return NextResponse.json(
        { error: "Your account profile is not set up yet. Contact support before accepting this invitation." },
        { status: 409 }
      );
    }
    if (profile.org_id) {
      const existingRank = ROLE_RANK[String(profile.role ?? "")] ?? 0;
      const invitedRank = ROLE_RANK[role] ?? 0;
      const sameOrgUpgrade =
        profile.org_id === inv.org_id && invitedRank > existingRank;
      if (!sameOrgUpgrade) {
        return NextResponse.json(
          {
            error:
              profile.org_id === inv.org_id
                ? "You are already a member of this organization with an equal or higher role."
                : "You already belong to another organization. An invitation cannot move or downgrade your account.",
          },
          { status: 409 }
        );
      }
    }

    // Claim-first: atomically mark accepted and clear both token
    // columns, only while still unaccepted, unrevoked and unexpired.
    // A concurrent accept/revoke/expiry makes this match 0 rows.
    const claimedAt = new Date().toISOString();
    const claim = async (fields: Record<string, unknown>) =>
      supabase
        .from("invitations")
        .update(fields as never)
        .eq("id", inv.id)
        .is("accepted_at", null)
        .is("revoked_at", null)
        .gt("expires_at", new Date().toISOString())
        .select("id")
        .maybeSingle();

    let { data: claimed, error: claimErr } = await claim({
      accepted_at: claimedAt,
      token: null,
      token_hash: null,
    });
    if (claimErr && isMissingTokenHashColumn(claimErr)) {
      // Pre-0015: no token_hash column to clear.
      ({ data: claimed, error: claimErr } = await claim({
        accepted_at: claimedAt,
        token: null,
      }));
    }
    if (claimErr) {
      console.error("[invitations/accept] claim failed:", claimErr.message);
      return NextResponse.json({ error: "Server error" }, { status: 500 });
    }
    if (!claimed) {
      return NextResponse.json({ error: "Invitation already accepted" }, { status: 409 });
    }

    const { data: updatedProfile, error: profileErr } = await supabase
      .from("profiles")
      .update({ org_id: inv.org_id, role, updated_at: new Date().toISOString() })
      .eq("id", user.id)
      .select("id")
      .maybeSingle();

    if (profileErr || !updatedProfile) {
      console.error(
        "[invitations/accept] profile update failed:",
        profileErr?.message ?? "profile row not found"
      );
      // Roll the claim back: restore the exact stored token values and
      // expiry so the same link can be retried. Guarded on our claim
      // timestamp so a later state change is never clobbered.
      const rollback = async (fields: Record<string, unknown>) =>
        supabase
          .from("invitations")
          .update(fields as never)
          .eq("id", inv.id)
          .eq("accepted_at", claimedAt);
      let { error: rollbackErr } = await rollback({
        accepted_at: null,
        token: inv.token ?? null,
        token_hash: inv.token_hash ?? null,
        expires_at: inv.expires_at,
      });
      if (rollbackErr && isMissingTokenHashColumn(rollbackErr)) {
        ({ error: rollbackErr } = await rollback({
          accepted_at: null,
          token: inv.token ?? null,
          expires_at: inv.expires_at,
        }));
      }
      if (rollbackErr) {
        console.error("[invitations/accept] claim rollback failed:", rollbackErr.message);
      }
      return NextResponse.json({ error: "Server error" }, { status: 500 });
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
