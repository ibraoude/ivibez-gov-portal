import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { verifyPublicCaptcha } from "@/lib/security/recaptcha";
import { isEmail, capString, escapeFilterValue } from "@/lib/security/validate";
import { adminLeadAlertEmail, contactConfirmationEmail } from "@/lib/email/templates";
import { sendRenderedEmail, ADMIN_EMAIL } from "@/lib/email/send";
import { notifyOrgAdmins } from "@/lib/notifications/create";

// Public contact form -> dashboard inbox (inbox_messages) + CRM lead +
// email notification to admin (Contact@ivibezsolutions.com) + confirmation
// to the sender. NO mailto. If Resend is not configured the message is
// still saved and flagged queued/not_configured — never lost.


type EmailStatus = "queued" | "sent" | "failed" | "not_configured";

export async function POST(req: Request) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/contact", 10))) {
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
    if (typeof body.website === "string" && body.website.trim()) {
      return NextResponse.json({ ok: true });
    }

    // reCAPTCHA v3 (action "contact"), same pattern as seller-lead/signup:
    // skipped only when keys are unset outside production; fail closed
    // in production. Rate limit + honeypot above still apply.
    const captcha = await verifyPublicCaptcha({
      token: body.recaptchaToken ?? body.captchaToken,
      expectedAction: "contact",
      remoteip: getClientIp(req),
    });
    if (!captcha.ok) {
      return NextResponse.json({ error: captcha.error }, { status: captcha.status });
    }

    const name = capString(body.name, 200);
    const email = capString(body.email, 254);
    const message = capString(body.message, 5000);
    if (!name || !email || !isEmail(email) || !message) {
      return NextResponse.json(
        { error: "Name, a valid email, and a message are required." },
        { status: 400 },
      );
    }
    const company = capString(body.company ?? body.organization, 200);
    const phone = capString(body.phone, 50);
    const service = capString(body.service, 200);
    const subject = capString(body.subject, 200);
    const sourcePage = capString(body.source_page, 300);

    // New tables are not in types/database.ts yet; regenerate types after 0004.
    const supabase = createServiceClient() as any;

    // Attach to the (single) operating org when one exists so CRM/inbox
    // rows are org-scoped like everything else.
    const { data: org } = await supabase
      .from("organizations")
      .select("id")
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    const orgId = org?.id ?? null;

    // CRM lead (dedupe by email within org: reuse existing lead/client).
    let crmContactId: string | null = null;
    // Login that previously claimed this email's CRM contact (verified
    // claim), so the message lands in their portal immediately.
    let profileId: string | null = null;
    if (orgId) {
      let { data: existing } = await supabase
        .from("crm_contacts")
        .select("id, profile_id")
        .eq("org_id", orgId)
        .ilike("email", escapeFilterValue(email))
        .limit(1)
        .maybeSingle();
      if (!existing) {
        ({ data: existing } = await supabase
          .from("crm_contacts")
          .select("id")
          .eq("org_id", orgId)
          .ilike("email", escapeFilterValue(email))
          .limit(1)
          .maybeSingle());
      }
      if (existing) {
        crmContactId = existing.id;
        profileId = existing.profile_id ?? null;
      } else {
        const { data: lead } = await supabase
          .from("crm_contacts")
          .insert({
            org_id: orgId, kind: "lead", name, company, email, phone,
            source: "website", service_interest: service, status: "new",
          })
          .select("id")
          .single();
        crmContactId = lead?.id ?? null;
      }
      if (crmContactId) {
        await supabase.from("crm_notes").insert({
          org_id: orgId, contact_id: crmContactId,
          body: `Website inquiry${service ? ` (${service})` : ""}: ${message}`,
        });
      }
    }

    const inboxRow: Record<string, unknown> = {
      org_id: orgId, name, company, email, phone, service, subject, message,
      source_page: sourcePage, status: "unread",
      email_notification_status: "queued",
      client_confirmation_status: "queued",
      crm_contact_id: crmContactId,
      ...(profileId ? { profile_id: profileId } : {}),
    };
    let { data: saved, error: insertError } = await supabase
      .from("inbox_messages").insert(inboxRow).select("id").single();
    if (insertError && profileId) {
      delete inboxRow.profile_id; // pre-0029
      ({ data: saved, error: insertError } = await supabase
        .from("inbox_messages").insert(inboxRow).select("id").single());
    }
    if (insertError || !saved) {
      console.error("[contact] inbox insert failed", insertError?.message);
      return NextResponse.json(
        { error: "Could not save your message. Please call 302-468-7119." },
        { status: 500 },
      );
    }

    // Email notification (admin) + confirmation (sender), branded
    // templates with plain-text fallback. Graceful when RESEND_API_KEY
    // is unset: message stays saved, flagged not_configured.
    const adminStatus: EmailStatus = await sendRenderedEmail({
      to: ADMIN_EMAIL,
      replyTo: email,
      template: "admin_lead_alert",
      organizationId: orgId,
      relatedType: "inbox_message", relatedId: saved.id, crmContactId,
      email: adminLeadAlertEmail({
        name, email, phone, company, service: service || null,
        subject: `New website inquiry: ${service || subject || "General"}`,
        message, sourcePage: "/contact",
        savedNote: `Saved in the dashboard Inbox${crmContactId ? " and CRM as a lead" : ""}. Reply to this email to reach the sender.`,
      }),
    });
    const clientStatus: EmailStatus = await sendRenderedEmail({
      to: email,
      email: contactConfirmationEmail({ name, service: service || null }),
      template: "contact_confirmation",
      organizationId: orgId,
      relatedType: "inbox_message", relatedId: saved.id, crmContactId,
    });

    await notifyOrgAdmins(supabase, {
      orgId, title: `New website inquiry — ${name}`,
      body: message.slice(0, 500), link: "/inbox", type: "website_lead",
      relatedType: "inbox_message", relatedId: saved.id,
    });
    if (crmContactId) {
      try {
        await supabase.from("crm_contacts")
          .update({ last_contact_at: new Date().toISOString() }).eq("id", crmContactId);
      } catch { /* best-effort */ }
    }
    await supabase
      .from("inbox_messages")
      .update({
        email_notification_status: adminStatus,
        client_confirmation_status: clientStatus,
      })
      .eq("id", saved.id);

    return NextResponse.json({ ok: true, id: saved.id });
  } catch (err) {
    console.error("[contact] unexpected error", err instanceof Error ? err.message : err);
    return NextResponse.json(
      { error: "Could not save your message. Please call 302-468-7119." },
      { status: 500 },
    );
  }
}
