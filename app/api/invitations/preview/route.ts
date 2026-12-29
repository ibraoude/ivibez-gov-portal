import { NextResponse } from "next/server";
import { NextRequest } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { verifyRecaptchaV3 } from "@/lib/security/recaptcha";
import { lookupInvitationByToken } from "@/lib/invitations/token";
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/invitations/preview", 10))) {
      return NextResponse.json({ error: "Too many requests. Please try again later." }, { status: 429 });
    }
    const body = await req.json().catch(() => ({}));

    const inviteToken = String(body?.inviteToken || "").trim();
    const recaptchaToken = String(body?.recaptchaToken || "").trim();

    if (!inviteToken) {
      return NextResponse.json(
        { error: "Invitation token required" },
        { status: 400 }
      );
    }

    if (!recaptchaToken) {
      return NextResponse.json(
        { error: "Missing reCAPTCHA token" },
        { status: 400 }
      );
    }

    /* =====================================
       🔐 CAPTCHA VALIDATION
    ====================================== */

    const captcha = await verifyRecaptchaV3({
      token: recaptchaToken,
      expectedAction: "invite_preview",
    });

    if (!captcha.ok || (captcha.score ?? 0) < 0.5) {
      return NextResponse.json(
        { error: "Security verification failed" },
        { status: 403 }
      );
    }

    /* =====================================
       🔐 SERVICE ROLE CLIENT (BYPASS RLS)
    ====================================== */

    const supabaseAdmin = createServiceClient();

    /* =====================================
       🔍 FETCH INVITATION
    ====================================== */

    // M7: match sha256(token) against token_hash, then legacy
    // plaintext token rows (see lib/invitations/token.ts).
    const { data: invite, error } = await lookupInvitationByToken(
      supabaseAdmin,
      inviteToken,
      "id, email, role, org_id, expires_at, accepted_at, revoked_at"
    );

    
if (error) {
  console.error("Supabase error fetching invitation:", {
    code: (error as any)?.code,
    message: error.message,
    details: (error as any)?.details,
    hint: (error as any)?.hint,
  });
  return NextResponse.json({ error: "Server error" }, { status: 500 });
}

if (!invite) {
  // Never log invitation tokens.
  console.warn("No invitation found for supplied token");
  return NextResponse.json({ error: "Invalid invitation" }, { status: 404 });
}


    /* =====================================
       🔐 VALIDATIONS
    ====================================== */

    if (invite.revoked_at) {
      return NextResponse.json(
        { error: "Invitation was revoked" },
        { status: 400 }
      );
    }

    if (invite.accepted_at) {
      return NextResponse.json(
        { error: "Invitation already accepted" },
        { status: 400 }
      );
    }

    // Expiry is required: a null expires_at is treated as expired,
    // never as a never-expiring invitation.
    if (
      !invite.expires_at ||
      new Date(invite.expires_at) <= new Date()
    ) {
      return NextResponse.json(
        { error: "Invitation expired" },
        { status: 400 }
      );
    }

    /* =====================================
       🔍 FETCH ORGANIZATION NAME
    ====================================== */

    let organizationName: string | null = null;

    if (invite.org_id) {
      const { data: org } = await supabaseAdmin
        .from("organizations")
        .select("name")
        .eq("id", invite.org_id)
        .single();

      organizationName = org?.name ?? null;
    }

    /* =====================================
       ✅ RETURN SAFE PREVIEW DATA
    ====================================== */

    return NextResponse.json({
      success: true,
      email: invite.email,
      role: invite.role,
      organization: organizationName,
      expires_at: invite.expires_at,
    });

  } catch (err: any) {
    console.error("Invite preview error:", err);

    return NextResponse.json(
      { error: "Server error" },
      { status: 500 }
    );
  }
}