// POST /api/auth/email { kind: "reset" | "resend_verification", email }
// Password-reset and verification-resend mail used to go directly
// through Supabase Auth, so they never appeared in the Email Log.
// Here the Supabase action link is generated server-side and sent via
// Resend (logged, link scrubbed), same as signup verification.
// Generic response either way (no account enumeration). When the
// service role / Resend is not configured, returns { fallback: true }
// so the browser can use the Supabase-direct path instead of failing.
import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { sendRenderedEmail, isEmailConfigured } from "@/lib/email/send";
import { passwordResetEmail, verifyEmailEmail } from "@/lib/email/templates";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { isEmail } from "@/lib/security/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/auth/email", 5))) {
      return NextResponse.json({ error: "Too many requests. Please try again later." }, { status: 429 });
    }
    const body = await req.json().catch(() => null);
    const kind = body?.kind === "reset" ? "reset"
      : body?.kind === "resend_verification" ? "resend_verification" : null;
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!kind || !isEmail(email)) {
      return NextResponse.json({ error: "kind and a valid email are required" }, { status: 400 });
    }
    if (!isEmailConfigured()) {
      return NextResponse.json({ ok: true, fallback: true });
    }
    let svc: ReturnType<typeof createServiceClient>;
    try {
      svc = createServiceClient();
    } catch {
      return NextResponse.json({ ok: true, fallback: true });
    }
    const appUrl = (
      process.env.NEXT_PUBLIC_APP_URL ||
      process.env.NEXT_PUBLIC_SITE_URL ||
      "https://www.ivibezsolutions.com"
    ).replace(/\/+$/, "");
    const redirectTo = kind === "reset" ? `${appUrl}/auth/reset` : `${appUrl}/auth/verified`;
    // generateLink fails for unknown/unconfirmed-mismatch addresses;
    // answer generically regardless, and only log a real attempt.
    const link = kind === "reset"
      ? await svc.auth.admin.generateLink({ type: "recovery", email, options: { redirectTo } })
      : await svc.auth.admin.generateLink({ type: "magiclink", email, options: { redirectTo } });
    const actionLink = link.data?.properties?.action_link ?? null;
    if (!actionLink) {
      return NextResponse.json({ ok: true, fallback: false });
    }
    const emailStatus = await sendRenderedEmail({
      to: email,
      email: kind === "reset"
        ? passwordResetEmail({ resetUrl: actionLink })
        : verifyEmailEmail({ verifyUrl: actionLink }),
      template: kind === "reset" ? "password_reset" : "verify_email_resend",
      redactValues: [actionLink],
      relatedType: "auth",
    });
    // If Resend failed, let the browser fall back to Supabase-direct.
    return NextResponse.json({
      ok: true,
      fallback: emailStatus !== "sent",
      emailStatus,
    });
  } catch (e) {
    console.error("[auth/email] error:", e instanceof Error ? e.message : e);
    return NextResponse.json({ ok: true, fallback: true });
  }
}
