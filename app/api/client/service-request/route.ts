/* eslint-disable @typescript-eslint/no-explicit-any -- service-role writes of untyped tables, same pattern as app/api/access/claim. */
// app/api/client/service-request/route.ts — client-portal "Request
// service" form. Previously the portal inserted service_requests
// directly from the browser: no inbox message, no CRM lead/contact,
// no admin notification/email — staff only found it by browsing
// requests. Now the same tail as the public /api/service-request:
// request row (owned by the signed-in client) + dashboard Inbox
// message linked to it + CRM lead/contact linked both ways + admin
// alert/notification + client confirmation with signed access link,
// via lib/inbox/record-website-lead.
//
// POST (Bearer token or cookie session, same auth pattern as
// /api/access/claim): { title, service, gov_type, location,
// preferred_start, description } -> { ok, id, tracking_id }
import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { createClient } from "@/lib/supabase/server";
import { createUserClient } from "@/lib/supabase/user";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { capString, isEmail } from "@/lib/security/validate";
import { recordWebsiteLead } from "@/lib/inbox/record-website-lead";
import { isContractorLogin } from "@/lib/contractors/isolation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const GOV_TYPES = ["commercial", "federal", "state", "local", "government", "individual"];

export async function POST(req: NextRequest) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/client/service-request", 10))) {
      return NextResponse.json(
        { error: "Too many requests. Please try again later." },
        { status: 429 }
      );
    }
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid request." }, { status: 400 });
    }

    // Authenticate: Bearer token (client portal) or cookie session.
    // Identity/org/email come from auth + profile, never the body.
    const authHeader = req.headers.get("authorization") || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
    const authClient: any = token ? createUserClient(token) : await createClient();
    const { data: userData, error: userErr } = await authClient.auth.getUser();
    const user = userData?.user;
    if (userErr || !user?.id || !user?.email || !isEmail(user.email)) {
      return NextResponse.json({ error: "Sign in required" }, { status: 401 });
    }
    const email = String(user.email).trim().toLowerCase();

    const title = capString(body.title, 300);
    const description = capString(body.description, 10000);
    if (!title || !description) {
      return NextResponse.json(
        { error: "Title and details are required." },
        { status: 400 }
      );
    }
    const service = capString(body.service, 200) || "General services";
    const govType = GOV_TYPES.includes(body.gov_type) ? body.gov_type : "commercial";
    const location = capString(body.location, 200);
    const preferredStart = capString(body.preferred_start, 40);

    let svc: any;
    try {
      svc = createServiceClient();
    } catch {
      return NextResponse.json({ error: "Server configuration missing" }, { status: 500 });
    }

    const { data: profile } = await svc
      .from("profiles")
      .select("org_id, role, full_name, first_name, last_name")
      .eq("id", user.id)
      .maybeSingle();
    // Contractor isolation (0037): a contractor login cannot create
    // client service requests (which would mint inbox/CRM/client
    // records in their name and a signed client link).
    if (await isContractorLogin(svc, { userId: user.id, email, role: profile?.role ?? null })) {
      return NextResponse.json(
        { error: "Contractor accounts cannot submit client service requests. Please use your contractor portal, or contact us at Contact@ivibezsolutions.com." },
        { status: 403 }
      );
    }
    // Client-company viewer role (0039) is read-only: it cannot
    // submit requests for the company. Degrades pre-0039.
    try {
      const { data: team } = await svc.from("client_company_members")
        .select("team_role,role,status").eq("profile_id", user.id)
        .eq("status", "active").limit(5);
      const viewerOnly = (team ?? []).length > 0 && (team ?? []).every(
        (m: any) => (m.team_role ?? m.role) === "viewer");
      if (viewerOnly) {
        return NextResponse.json(
          { error: "Your client-company role is view-only. Ask your company admin to submit this request." },
          { status: 403 }
        );
      }
    } catch { /* pre-0039 */ }
    // Client's org when set; otherwise the operating org (the helper
    // resolves it) so inbox/CRM still file somewhere staff triage.
    let orgId: string | null = profile?.org_id ?? null;
    if (!orgId) {
      const { data: org } = await svc
        .from("organizations").select("id")
        .order("created_at", { ascending: true }).limit(1).maybeSingle();
      orgId = org?.id ?? null;
    }
    const name =
      profile?.full_name ||
      [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") ||
      email;

    const trackingId = `REQ-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const { data: inserted, error } = await svc
      .from("service_requests")
      .insert({
        org_id: orgId, gov_type: govType,
        submitted_by: user.id, user_id: user.id, client_id: user.id,
        requester_email: email, title, description,
        status: "pending", admin_status: "submitted", awarded: false,
        tracking_id: trackingId,
        form_data: {
          source: "client_portal", service,
          location: location || null,
          preferred_start: preferredStart || null,
        },
      })
      .select("id")
      .single();
    if (error || !inserted) {
      console.error("[client/service-request] insert failed:", error?.message);
      return NextResponse.json(
        { error: "Could not save your request. Please call 302-468-7119." },
        { status: 500 }
      );
    }

    // Inbox + CRM lead/contact (deduped by email in org, linked to the
    // request and to this login) + admin alert + confirmation with a
    // signed access link. Never throws; the request row is saved.
    const lead = await recordWebsiteLead(svc, {
      name,
      email,
      service,
      subject: `Service request ${trackingId} (client portal)`,
      message: [
        service,
        location ? `Location: ${location}` : null,
        preferredStart ? `Preferred start: ${preferredStart}` : null,
        "",
        description,
        "",
        `Tracking: ${trackingId}. Submitted from the client portal by ${name} (${email}).`,
      ].filter((l) => l !== null).join("\n"),
      sourcePage: "/client",
      crmSource: "service-request",
      serviceInterest: service,
      serviceRequestId: inserted.id,
      tracking: trackingId,
      profileId: user.id,
      orgId,
    });
    if (lead.skipped) {
      // Request exists but staff were not notified — surface it in
      // logs; the client still gets their tracking id.
      console.error("[client/service-request] inbox/CRM tail skipped:", lead.skipped);
    }

    return NextResponse.json({ ok: true, id: inserted.id, tracking_id: trackingId });
  } catch (e) {
    console.error("[client/service-request] error:", (e as Error).message);
    return NextResponse.json({ error: "Could not save your request." }, { status: 500 });
  }
}
