import { NextRequest, NextResponse } from "next/server";
import { membershipRequestAdminEmail } from "@/lib/email/templates";
import { sendRenderedEmail, ADMIN_EMAIL } from "@/lib/email/send";
import { createClient } from "@/lib/supabase/server";
import { createUserClient } from "@/lib/supabase/user";
import { createServiceClient } from "@/lib/supabase/service";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { isUuid } from "@/lib/security/validate";
import { createNotifications } from "@/lib/notifications/create";

// Root cause of "no email, no Resend log": owner lookup ran as the
// requester. RLS hides other orgs' profiles from a non-member, so owner
// came back null and route silently returned ok without calling Resend.
// Fix: authenticate caller, then service-role scoped lookups, recipients =
// org owner/admins + platform admins, fallback ADMIN_EMAIL
// (Contact@ivibezsolutions.com). Status recorded on request (0009) and
// returned to client; in-app notifications inserted for owner/admins.
export async function POST(req: NextRequest) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/membership-request/notify", 10))) {
      return NextResponse.json({ error: "Too many requests. Please try again later.", emailStatus: "rate_limited" }, { status: 429 });
    }
    const body = await req.json().catch(() => ({}));
    const { org_id, user_id } = body ?? {};
    if (!isUuid(org_id) || !isUuid(user_id)) {
      return NextResponse.json({ error: "Missing or invalid org_id or user_id", emailStatus: "invalid" }, { status: 400 });
    }
    const authHeader = req.headers.get("authorization") || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
    const authClient: any = token ? createUserClient(token) : await createClient();
    const { data: userData, error: userErr } = await authClient.auth.getUser();
    if (userErr || !userData?.user) {
      console.error("[membership-request/notify] unauthenticated", userErr?.message);
      return NextResponse.json({ error: "Sign in required", emailStatus: "unauthenticated" }, { status: 401 });
    }
    if (userData.user.id !== user_id) {
      return NextResponse.json({ error: "user_id must match the signed-in user", emailStatus: "forbidden" }, { status: 403 });
    }

    let svc: any;
    try { svc = createServiceClient(); } catch (e:any) {
      console.error("[membership-request/notify] service client:", e.message);
      return NextResponse.json({ error: "Server email configuration missing (SUPABASE_SERVICE_ROLE_KEY)", emailStatus: "not_configured" }, { status: 500 });
    }

    const { data: pending, error: pendingErr } = await svc
      .from("membership_requests").select("id,notify_status,notified_at")
      .eq("org_id", org_id).eq("user_id", user_id).eq("status", "pending")
      .order("requested_at", { ascending: false }).limit(1).maybeSingle();
    if (pendingErr) console.error("[membership-request/notify] pending lookup:", pendingErr.message);
    if (!pending) {
      return NextResponse.json({ error: "No pending membership request found", emailStatus: "no_pending_request" }, { status: 404 });
    }
    // Idempotent: already emailed within last hour -> don't spam on retry/double-click
    if (pending.notify_status === "sent" && pending.notified_at &&
        Date.now() - new Date(pending.notified_at).getTime() < 3600_000) {
      return NextResponse.json({ ok: true, emailStatus: "sent", duplicate: true });
    }

    const [{ data: org }, { data: leaders }, { data: platformAdmins }, { data: appAdmins }, { data: adminUsers }, { data: requester }] = await Promise.all([
      svc.from("organizations").select("id,name").eq("id", org_id).maybeSingle(),
      svc.from("profiles").select("id,email,first_name,last_name,role").eq("org_id", org_id).in("role", ["owner","admin"]),
      svc.from("platform_admins").select("user_id"),
      svc.from("app_admins").select("user_id"),
      svc.from("admin_users").select("user_id"),
      svc.from("profiles").select("email,first_name,last_name,full_name").eq("id", user_id).maybeSingle(),
    ]);

    const recipientIds = new Set<string>((leaders ?? []).map((p:any)=>p.id));
    for (const a of [...(platformAdmins ?? []), ...(appAdmins ?? []), ...(adminUsers ?? [])]) recipientIds.add(a.user_id);
    let adminProfiles: any[] = [];
    const extraIds = [...recipientIds].filter(id => !(leaders ?? []).some((p:any)=>p.id===id));
    if (extraIds.length) {
      const { data } = await svc.from("profiles").select("id,email,first_name,last_name,role").in("id", extraIds);
      adminProfiles = data ?? [];
    }
    const people = [...(leaders ?? []), ...adminProfiles];
    const emails = [...new Set(people.map((p:any)=>p.email).filter(Boolean).map((e:string)=>e.toLowerCase()))];
    if (!emails.length) emails.push(ADMIN_EMAIL.toLowerCase());
    else if (!emails.includes(ADMIN_EMAIL.toLowerCase())) emails.push(ADMIN_EMAIL.toLowerCase());

    const requesterName = requester?.full_name ||
      `${requester?.first_name ?? ""} ${requester?.last_name ?? ""}`.trim() ||
      requester?.email || userData.user.email || "A user";
    const requesterEmail = requester?.email || userData.user.email || null;

    // In-app notifications (best effort, logged)
    if (recipientIds.size) {
      await createNotifications(svc, {
        orgId: org_id,
        userIds: [...recipientIds],
        excludeUserId: user_id,
        title: "New membership request",
        body: `${requesterName} requested to join ${org?.name ?? "your organization"}.`,
        link: "/dashboard/membership-requests",
        type: "membership_request",
        relatedType: "membership_request",
        relatedId: pending.id,
        actorId: user_id,
      });
    }

    const email = membershipRequestAdminEmail({ requesterName, requesterEmail, orgName: org?.name ?? null });
    const results = await Promise.all(emails.map(to => sendRenderedEmail({
      to, email, replyTo: requesterEmail ?? undefined,
      template: "membership_request_admin", organizationId: org_id,
      sentBy: user_id, sentByEmail: requesterEmail,
      relatedType: "membership_request", relatedId: pending.id,
    })));
    const sent = results.filter(r=>r==="sent").length;
    const status = sent ? "sent" : (results.includes("not_configured") ? "not_configured" : "failed");
    console.log(`[membership-request/notify] request=${pending.id} recipients=${emails.join(",")} status=${status}`);

    const { error: updErr } = await svc.from("membership_requests")
      .update({ notify_status: status, notified_at: new Date().toISOString(), notify_recipients: emails.join(", ") })
      .eq("id", pending.id);
    if (updErr) console.error("[membership-request/notify] status update (run 0009?):", updErr.message);

    if (!sent) {
      return NextResponse.json({ ok: false, emailStatus: status, recipients: emails,
        error: status==="not_configured" ? "Email not configured on server (RESEND_API_KEY)" : "Email failed to send — see Resend logs" }, { status: 502 });
    }
    return NextResponse.json({ ok: true, emailStatus: "sent", recipients: emails });
  } catch (error:any) {
    console.error("[membership-request/notify] error:", error?.message ?? error);
    return NextResponse.json({ error: "Failed to send email", emailStatus: "failed" }, { status: 500 });
  }
}
