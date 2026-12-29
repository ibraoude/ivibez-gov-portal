import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { isEmail, capString } from "@/lib/security/validate";
import { recordWebsiteLead } from "@/lib/inbox/record-website-lead";
import { verifyRecaptchaV3 } from "@/lib/security/recaptcha";

/* ===============================
   CORS CONFIGURATION
================================= */

const allowedOrigins = [
  "https://www.ivibezsolutions.com",
  "https://ivibezsolutions.com",
  "http://localhost:3000",
];

function getCorsHeaders(origin: string | null): Record<string, string> {
  if (!origin || !allowedOrigins.includes(origin)) {
    return {
      "Access-Control-Allow-Origin": "",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    };
  }

  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
}

/* ===============================
   PREFLIGHT
================================= */

export async function OPTIONS(req: Request) {
  const origin = req.headers.get("origin");
  return new NextResponse(null, {
    status: 200,
    headers: getCorsHeaders(origin),
  });
}

/* ===============================
   POST
================================= */

export async function POST(req: Request) {
  const origin = req.headers.get("origin");

  try {
    if (!(await checkRateLimit(req, "POST:/api/forms/submit", 10))) {
      return NextResponse.json({ error: "Too many requests. Please try again later." }, { status: 429, headers: getCorsHeaders(origin) });
    }
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid request." }, { status: 400, headers: getCorsHeaders(origin) });
    }

    const {
      captchaToken,
      formType,
      submissionId,
      page_url,
      referrer,
      user_agent,
      first_name,
      last_name,
      email,
      phone,
      message,
      service_interest,
      organization_name,
      role_type,
      role_other,
      request_type,
      naics_code,
      preferred_contact_time,
      project_scope,
      company, // honeypot
    } = body;

    /* ===============================
       HONEYPOT
    ================================= */

    if (company) {
      return NextResponse.json(
        { error: "Bot detected." },
        { status: 400, headers: getCorsHeaders(origin) }
      );
    }

    /* ===============================
       CAPTCHA (v3)
    ================================= */

    if (!captchaToken) {
      return NextResponse.json(
        { error: "Missing captcha token." },
        { status: 400, headers: getCorsHeaders(origin) }
      );
    }

    const captcha = await verifyRecaptchaV3({
      token: captchaToken,
      expectedAction: "public_form_submit",
    });

    if (!captcha.ok || (captcha.score ?? 0) < 0.7) {
      return NextResponse.json(
        { error: "Security verification failed." },
        { status: 400, headers: getCorsHeaders(origin) }
      );
    }

    /* ===============================
       SUPABASE SERVER CLIENT
    ================================= */

    if (email && !isEmail(email)) {
      return NextResponse.json({ error: "Invalid email address." }, { status: 400, headers: getCorsHeaders(origin) });
    }
    // Cap every free-text field before it reaches the DB / outbound email.
    const capped = (v: unknown, max = 500) => capString(v, max);
    const safe = {
      submissionId: capped(submissionId, 100), page_url: capped(page_url, 500),
      referrer: capped(referrer, 500), user_agent: capped(user_agent, 500),
      first_name: capped(first_name, 100), last_name: capped(last_name, 100),
      email: capped(email, 254), phone: capped(phone, 40),
      message: capped(message, 5000), service_interest: capped(service_interest, 200),
      organization_name: capped(organization_name, 200), role_type: capped(role_type, 100),
      role_other: capped(role_other, 200), request_type: capped(request_type, 100),
      naics_code: capped(naics_code, 20), preferred_contact_time: capped(preferred_contact_time, 100),
      project_scope: capped(project_scope, 5000),
    };

    const supabase = createServiceClient();

    let insertData: Record<string, any> = {};
    let table: string | undefined;

    const baseFields = {
      submission_id: safe.submissionId,
      page_url: safe.page_url,
      referrer: safe.referrer,
      user_agent: safe.user_agent,
      created_at: new Date().toISOString(),
    };

    if (formType === "contact") {
      table = "contact_submissions";
      insertData = {
        ...baseFields,
        first_name: safe.first_name,
        last_name: safe.last_name,
        email: safe.email,
        phone: safe.phone,
        message: safe.message,
        service_interest: safe.service_interest,
      };
    }

    if (formType === "government") {
      table = "gov_submissions";
      insertData = {
        ...baseFields,
        first_name: safe.first_name,
        last_name: safe.last_name,
        organization_name: safe.organization_name,
        email: safe.email,
        phone: safe.phone,
        role_type: safe.role_type,
        role_other: safe.role_other,
        request_type: safe.request_type,
        naics_code: safe.naics_code,
        preferred_contact_time: safe.preferred_contact_time,
        project_scope: safe.project_scope,
      };
    }

    if (formType === "realestate") {
      table = "realestate_submissions";
      insertData = {
        ...baseFields,
        first_name: safe.first_name,
        last_name: safe.last_name,
        email: safe.email,
        phone: safe.phone,
        role_type: safe.role_type,
        role_other: safe.role_other,
        preferred_contact_time: safe.preferred_contact_time,
        project_scope: safe.project_scope,
      };
    }

    if (!table) {
      return NextResponse.json(
        { error: "Invalid form type." },
        { status: 400, headers: getCorsHeaders(origin) }
      );
    }

    const { data: savedRow, error } = await supabase
      .from(table as any).insert(insertData as any).select("id").single();

    if (error) {
      return NextResponse.json(
        { error: "Submission failed." },
        { status: 400, headers: getCorsHeaders(origin) }
      );
    }

    /* ===============================
       INBOX + CRM + EMAIL
       Same tail as /api/contact and /api/seller-lead: dashboard Inbox,
       CRM lead deduped by email, notification to
       Contact@ivibezsolutions.com, confirmation to the sender.
       Never fails the submission -- the row above is already saved.
    ================================= */

    const subjectByForm: Record<string, string> = {
      contact: "Contact form submission",
      government: "Government inquiry",
      realestate: "Real estate inquiry",
    };
    const messageLines = [
      safe.message,
      safe.service_interest ? `Service interest: ${safe.service_interest}` : null,
      safe.organization_name ? `Organization: ${safe.organization_name}` : null,
      safe.request_type ? `Request type: ${safe.request_type}` : null,
      safe.naics_code ? `NAICS: ${safe.naics_code}` : null,
      safe.role_type ? `Role: ${safe.role_type}${safe.role_other ? ` (${safe.role_other})` : ""}` : null,
      safe.preferred_contact_time ? `Preferred contact time: ${safe.preferred_contact_time}` : null,
      safe.project_scope ? `Project scope: ${safe.project_scope}` : null,
      safe.submissionId ? `Reference ID: ${safe.submissionId}` : null,
    ].filter(Boolean);
    await recordWebsiteLead(supabase as any, {
      name: [safe.first_name, safe.last_name].filter(Boolean).join(" ") || "Website visitor",
      email: safe.email,
      phone: safe.phone,
      company: safe.organization_name,
      service: safe.service_interest,
      subject: subjectByForm[formType as string] ?? "Website form submission",
      message: messageLines.join("\n") || "Website form submission (no message provided).",
      sourcePage: safe.page_url || "/api/forms/submit",
      crmSource: `forms-${formType}`,
      serviceInterest: safe.service_interest || safe.request_type,
      // Link inbox/CRM back onto the submission row itself (0031).
      relatedType: {
        contact_submissions: "contact_submission",
        gov_submissions: "gov_submission",
        realestate_submissions: "realestate_submission",
      }[table as string] ?? null,
      relatedId: (savedRow as { id?: string } | null)?.id ?? null,
    });

    return NextResponse.json(
      { success: true },
      { headers: getCorsHeaders(origin) }
    );

  } catch (err: any) {
    return NextResponse.json(
      { error: "Request failed" },
      { status: 500, headers: getCorsHeaders(origin) }
    );
  }
}