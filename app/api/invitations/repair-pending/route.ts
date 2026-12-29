import { NextResponse } from "next/server";
import { NextRequest } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { checkRateLimit } from "@/lib/security/rate-limit";
import {
  applyInvitation,
  authenticateBearerUser,
  findPendingInvitationByEmail,
} from "@/lib/invitations/apply";
import { claimRecordsForUser } from "@/lib/access-links/claim";

export const runtime = "nodejs";

// Repair a stuck invitation without the invite link's token.
//
// Background: an invitee who created their account through signup could
// lose the inviteToken on the way (it was dropped between signup and
// accept), landing in e.g. the contractor portal with the invitation
// still pending in admin and no contractor record linked. The client
// calls this after sign-in; an authenticated session whose email matches
// a still-pending invitation (unaccepted, unrevoked, unexpired) is the
// proof, so no token is needed.
//
// Applies the most recent matching invitation through the same shared
// logic as token accept (lib/invitations/apply.ts): claim-first atomic
// claim clearing both token columns, expiry required, email match,
// no-downgrade/no-move guard, rollback on failure, profile org/role
// attach, and vendor contractor-record create/link. That includes the
// case where the profile is already attached to the same org with the
// same role (e.g. vendor) but the contractor record is missing and the
// invitation is still pending — the record is created/linked and the
// invitation marked accepted.
//
// Idempotent and quiet: no pending invitation (the normal case on every
// sign-in after the first) or an invitation the guard rejects (already
// a member elsewhere / equal-or-higher role) returns
// { repaired: false } with 200, never an error the client has to
// surface. Only auth, rate-limit and genuine server failures error.
export async function POST(req: NextRequest) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/invitations/repair-pending", 10))) {
      return NextResponse.json({ error: "Too many requests. Please try again later." }, { status: 429 });
    }

    const { user, missingToken } = await authenticateBearerUser(req);
    if (!user) {
      return NextResponse.json(
        { error: missingToken ? "Sign in required" : "Invalid session" },
        { status: 401 }
      );
    }

    const supabase = createServiceClient();
    const { data: inv, error } = await findPendingInvitationByEmail(
      supabase,
      user.email
    );
    if (error) {
      console.error("[invitations/repair-pending] lookup failed:", error.message);
      return NextResponse.json({ repaired: false, error: "Server error" }, { status: 500 });
    }
    if (!inv) {
      return NextResponse.json({ repaired: false });
    }

    const result = await applyInvitation({
      supabase,
      invitation: inv,
      user,
      source: "repair",
    });
    if (!result.ok) {
      if (result.code === "server") {
        return NextResponse.json({ repaired: false, error: "Server error" }, { status: 500 });
      }
      // Guard/race rejections (already a member, invitation claimed or
      // revoked concurrently, profile not set up yet): nothing to
      // repair right now — stay quiet and idempotent.
      console.warn(
        "[invitations/repair-pending] not applied:",
        result.code,
        result.error
      );
      return NextResponse.json({ repaired: false });
    }

    if (user.email && ((user as any).email_confirmed_at || (user as any).confirmed_at)) {
      try { await claimRecordsForUser(supabase, user.id, user.email); } catch { /* best-effort */ }
    }
    return NextResponse.json({
      repaired: true,
      role: result.role,
      landing: result.landing,
    });
  } catch (e) {
    console.error("[invitations/repair-pending] error:", e);
    return NextResponse.json({ repaired: false, error: "Server error" }, { status: 500 });
  }
}
