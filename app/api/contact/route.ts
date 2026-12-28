import { NextResponse } from "next/server";
import { Resend } from "resend";
import { createServiceClient } from "@/lib/supabase/service";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { isEmail, capString, escapeHtml, escapeFilterValue } from "@/lib/security/validate";

// Public contact form -> dashboard inbox (inbox_messages) + CRM lead +
// email notification to admin (Contact@ivibezsolutions.com) + confirmation
// to the sender. NO mailto. If Resend is not configured the message is
// still saved and flagged queued/not_configured — never lost.

const ADMIN_EMAIL = process.env.CONTACT_NOTIFY_EMAIL || "Contact@ivibezsolutions.com";
const EMAIL_FROM =
  process.env.EMAIL_FROM || "iVIbeZ Solutions <Contact@ivibezsolutions.com>";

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
    if (orgId) {
      const { data: existing } = await supabase
        .from("crm_contacts")
        .select("id")
        .eq("org_id", orgId)
        .ilike("email", escapeFilterValue(email))
        .limit(1)
        .maybeSingle();
      if (existing) {
        crmContactId = existing.id;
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

    const { data: saved, error: insertError } = await supabase
      .from("inbox_messages")
      .insert({
        org_id: orgId, name, company, email, phone, service, subject, message,
        source_page: sourcePage, status: "unread",
        email_notification_status: "queued",
        client_confirmation_status: "queued",
        crm_contact_id: crmContactId,
      })
      .select("id")
      .single();
    if (insertError || !saved) {
      console.error("[contact] inbox insert failed", insertError?.message);
      return NextResponse.json(
        { error: "Could not save your message. Please call 302-468-7119." },
        { status: 500 },
      );
    }

    // Email notification (admin) + confirmation (sender). Graceful when
    // RESEND_API_KEY is unset: message stays saved, flagged not_configured.
    let adminStatus: EmailStatus = "not_configured";
    let clientStatus: EmailStatus = "not_configured";
    if (process.env.RESEND_API_KEY) {
      const resend = new Resend(process.env.RESEND_API_KEY);
      try {
        const { error } = await resend.emails.send({
          from: EMAIL_FROM,
          to: ADMIN_EMAIL,
          replyTo: email,
          subject: `New website inquiry: ${service || subject || "General"} — ${name}`,
          html:
            `<h2>New iVIbeZ website inquiry</h2>` +
            `<p><strong>Name:</strong> ${escapeHtml(name)}<br>` +
            (company ? `<strong>Organization:</strong> ${escapeHtml(company)}<br>` : "") +
            `<strong>Email:</strong> ${escapeHtml(email)}<br>` +
            (phone ? `<strong>Phone:</strong> ${escapeHtml(phone)}<br>` : "") +
            (service ? `<strong>Service:</strong> ${escapeHtml(service)}<br>` : "") +
            `</p><p>${escapeHtml(message).replaceAll("\n", "<br>")}</p>` +
            `<p>Saved in the dashboard Inbox${crmContactId ? " and CRM as a lead" : ""}.</p>`,
        });
        adminStatus = error ? "failed" : "sent";
      } catch {
        adminStatus = "failed";
      }
      try {
        const { error } = await resend.emails.send({
          from: EMAIL_FROM,
          to: email,
          subject: "We received your message — iVIbeZ Solutions LLC",
          html:
            `<p>Hi ${escapeHtml(name)},</p>` +
            `<p>Thank you for contacting iVIbeZ Solutions LLC. We received your message` +
            `${service ? ` about <strong>${escapeHtml(service)}</strong>` : ""} and will reply shortly.</p>` +
            `<p>For anything urgent, call 302-468-7119.</p>` +
            `<p>— iVIbeZ Solutions LLC, Maryland</p>`,
        });
        clientStatus = error ? "failed" : "sent";
      } catch {
        clientStatus = "failed";
      }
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
