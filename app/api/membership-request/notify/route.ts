import { NextRequest, NextResponse } from "next/server";
import { Resend } from "resend";
import { createClient } from "@/lib/supabase/server";
import { createUserClient } from "@/lib/supabase/user";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { isUuid, escapeHtml } from "@/lib/security/validate";

// Previously unauthenticated: anyone could POST any org_id/user_id and make
// the portal email that org's owner, with the requester's (attacker-chosen)
// profile name interpolated unescaped into the HTML. Now: authenticated
// caller, user_id must be the caller, a pending membership request must
// actually exist, names are HTML-escaped, and the route is rate-limited.
// NOTE: existing callers send no Authorization header; the cookie session
// (set by @supabase/ssr browser client) is accepted as a fallback. Adding a
// Bearer header in the callers is still recommended — see SECURITY-AUDIT.md.
export async function POST(req: NextRequest) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/membership-request/notify", 10))) {
      return NextResponse.json({ error: "Too many requests. Please try again later." }, { status: 429 });
    }

    const body = await req.json().catch(() => ({}));
    const { org_id, user_id } = body ?? {};
    if (!isUuid(org_id) || !isUuid(user_id)) {
      return NextResponse.json({ error: "Missing or invalid org_id or user_id" }, { status: 400 });
    }

    // Authenticate: Bearer token preferred, cookie session fallback.
    const authHeader = req.headers.get("authorization") || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
    const supabase: any = token ? createUserClient(token) : await createClient();
    const { data: userData, error: userErr } = await supabase.auth.getUser();
    if (userErr || !userData?.user) {
      return NextResponse.json({ error: "Sign in required" }, { status: 401 });
    }
    if (userData.user.id !== user_id) {
      return NextResponse.json({ error: "user_id must match the signed-in user" }, { status: 403 });
    }

    // Only notify for a real pending request (prevents arbitrary owner spam).
    const { data: pending } = await supabase
      .from("membership_requests")
      .select("id")
      .eq("org_id", org_id)
      .eq("user_id", user_id)
      .eq("status", "pending")
      .maybeSingle();
    if (!pending) {
      return NextResponse.json({ error: "No pending membership request found" }, { status: 404 });
    }

    const { data: owner, error: ownerError } = await supabase
      .from("profiles")
      .select("id,email,first_name,last_name")
      .eq("org_id", org_id)
      .eq("role", "owner")
      .maybeSingle();
    if (ownerError) {
      console.error("[membership-request/notify] owner lookup failed:", ownerError.message);
      return NextResponse.json({ error: "Failed to find owner" }, { status: 500 });
    }
    if (!owner?.email) return NextResponse.json({ ok: true });

    const { data: requester } = await supabase
      .from("profiles")
      .select("email,first_name,last_name")
      .eq("id", user_id)
      .maybeSingle();

    const requesterName =
      `${requester?.first_name ?? ""} ${requester?.last_name ?? ""}`.trim() ||
      requester?.email ||
      "A user";

    const appUrl = (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/+$/, "");
    if (!process.env.RESEND_API_KEY) {
      console.error("[membership-request/notify] RESEND_API_KEY not set");
      return NextResponse.json({ error: "Email failed to send" }, { status: 500 });
    }
    const resend = new Resend(process.env.RESEND_API_KEY);
    const { error: emailError } = await resend.emails.send({
      from: "Portal <noreply@ivibezsolutions.com>",
      to: owner.email,
      subject: "New membership request",
      html: `
        <h2>New Organization Membership Request</h2>
        <p><strong>${escapeHtml(requesterName)}</strong> requested to join your organization.</p>
        <p>Please review the request in your dashboard.</p>
        <p><a href="${escapeHtml(appUrl)}/dashboard/membership-requests">Review Request</a></p>
      `,
    });
    if (emailError) {
      console.error("[membership-request/notify] email failed:", emailError);
      return NextResponse.json({ error: "Email failed to send" }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[membership-request/notify] error:", error);
    return NextResponse.json({ error: "Failed to send email" }, { status: 500 });
  }
}
