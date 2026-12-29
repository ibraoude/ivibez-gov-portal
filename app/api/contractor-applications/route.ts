import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { verifyPublicCaptcha } from "@/lib/security/recaptcha";
import { isEmail, capString, escapeFilterValue } from "@/lib/security/validate";
import { recordWebsiteLead } from "@/lib/inbox/record-website-lead";

// Public contractor application -> contractor_applications (migration 0006)
// + dashboard Inbox/CRM + email to Contact@ivibezsolutions.com and a
// confirmation to the applicant, via lib/inbox/record-website-lead (same
// pattern as /api/contact). Service-role insert after rate-limit +
// honeypot + reCAPTCHA + validation; the table itself should have no anon insert
// policy in 0006. Admin review lives at /(protected)/contractor-applications.

export const runtime = "nodejs";

export async function POST(req: Request) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/contractor-applications", 5))) {
      return NextResponse.json(
        { error: "Too many requests. Please try again later." },
        { status: 429 },
      );
    }
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid request." }, { status: 400 });
    }

    // Honeypot: bots fill the hidden field; pretend success, store nothing.
    // (Named "hp" because "website" is a real field on this form.)
    if (typeof body.hp === "string" && body.hp.trim()) {
      return NextResponse.json({ ok: true });
    }

    // reCAPTCHA v3 (action "contractor_apply"); see /api/contact.
    const captcha = await verifyPublicCaptcha({
      token: body.recaptchaToken ?? body.captchaToken,
      expectedAction: "contractor_apply",
      remoteip: getClientIp(req),
    });
    if (!captcha.ok) {
      return NextResponse.json({ error: captcha.error }, { status: captcha.status });
    }

    const companyName = capString(body.company_name, 200);
    const contactName = capString(body.contact_name, 200);
    const emailRaw = capString(body.email, 254);
    const email = emailRaw?.toLowerCase() ?? null;
    const trade = capString(body.trade, 200);
    if (!companyName || !contactName || !email || !isEmail(email) || !trade) {
      return NextResponse.json(
        { error: "Company name, contact name, a valid email, and trade/services are required." },
        { status: 400 },
      );
    }
    const phone = capString(body.phone, 50);
    const serviceArea = capString(body.service_area, 500);
    const licenseInfo = capString(body.license_info, 2000);
    const insuranceInfo = capString(body.insurance_info, 2000);
    const experience = capString(body.experience, 5000);
    let website = capString(body.website, 500);
    if (website && !/^https?:\/\//i.test(website)) {
      // Accept bare domains, store a usable URL; reject anything with spaces.
      if (/\s/.test(website)) {
        return NextResponse.json({ error: "Website must be a valid URL." }, { status: 400 });
      }
      website = `https://${website}`;
    }

    // contractor_applications is not in types/database.ts until 0006 lands.
    const supabase = createServiceClient() as any;

    // Attach to the (single) operating org, like /api/contact.
    const { data: org } = await supabase
      .from("organizations")
      .select("id")
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    const orgId = org?.id ?? null;

    // If the applicant happens to be signed in, link their profile.
    let profileId: string | null = null;
    const auth = req.headers.get("authorization") || "";
    if (auth.toLowerCase().startsWith("bearer ")) {
      const { data } = await supabase.auth.getUser(auth.slice(7).trim());
      profileId = data?.user?.id ?? null;
    }

    // One open application per email: a second submit while pending is
    // almost always a double-click or a bot, not new information.
    const { data: pending } = await supabase
      .from("contractor_applications")
      .select("id")
      .ilike("email", escapeFilterValue(email))
      .eq("status", "pending")
      .limit(1)
      .maybeSingle();
    if (pending) {
      return NextResponse.json(
        { error: "We already have a pending application for this email. We will be in touch after review." },
        { status: 409 },
      );
    }

    const { data: saved, error: insertError } = await supabase
      .from("contractor_applications")
      .insert({
        org_id: orgId, profile_id: profileId,
        company_name: companyName, contact_name: contactName, email, phone,
        trade, service_area: serviceArea, license_info: licenseInfo,
        insurance_info: insuranceInfo, experience, website,
        status: "pending",
      })
      .select("id")
      .single();
    if (insertError || !saved) {
      console.error("[contractor-applications] insert failed", insertError?.message);
      const missingTable = /does not exist|schema cache/i.test(insertError?.message ?? "");
      return NextResponse.json(
        {
          error: missingTable
            ? "Contractor applications are not open yet. Please call 302-468-7119."
            : "Could not save your application. Please call 302-468-7119.",
        },
        { status: missingTable ? 503 : 500 },
      );
    }

    // Audit (best effort; record_id/table_name are NOT NULL in audit_logs,
    // which lib/audit/log-audit does not set, so insert directly here).
    const { error: auditError } = await supabase.from("audit_logs").insert({
      record_id: saved.id,
      table_name: "contractor_applications",
      org_id: orgId,
      user_id: profileId,
      action: "contractor_application_submitted",
      entity_type: "contractor_application",
      entity_id: saved.id,
      metadata: { company_name: companyName, trade, service_area: serviceArea },
    });
    if (auditError) console.error("[contractor-applications] audit failed", auditError.message);

    // Inbox + CRM + admin notification (Contact@ivibezsolutions.com) +
    // applicant confirmation. Never throws; application is already saved.
    const summary = [
      `Contractor application from ${companyName} (${contactName}).`,
      `Trade/services: ${trade}`,
      serviceArea ? `Service area: ${serviceArea}` : null,
      licenseInfo ? `License: ${licenseInfo}` : null,
      insuranceInfo ? `Insurance: ${insuranceInfo}` : null,
      experience ? `Experience: ${experience}` : null,
      website ? `Website: ${website}` : null,
      "Review it in the dashboard under Contractor Applications.",
    ].filter(Boolean).join("\n");
    await recordWebsiteLead(supabase, {
      name: contactName,
      email,
      phone,
      company: companyName,
      service: trade,
      subject: "New contractor application",
      message: summary,
      sourcePage: "/contractor-apply",
      crmSource: "contractor-application",
      serviceInterest: trade,
      relatedType: "contractor_application", relatedId: saved.id,
    });

    return NextResponse.json({ ok: true, id: saved.id });
  } catch (err) {
    console.error("[contractor-applications] unexpected error", err instanceof Error ? err.message : err);
    return NextResponse.json(
      { error: "Could not save your application. Please call 302-468-7119." },
      { status: 500 },
    );
  }
}
