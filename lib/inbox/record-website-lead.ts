// lib/inbox/record-website-lead.ts — server-only.
// Shared tail for public website submissions: dashboard Inbox row
// (inbox_messages) + CRM lead (crm_contacts, deduped by email within the
// operating org) + Resend notification to Contact@ivibezsolutions.com and
// confirmation to the sender. Same pattern as app/api/contact/route.ts
// (which predates this helper and still carries its own copy).
//
// Never throws: callers save their primary record first, then call this;
// a failure here is logged and reported in the result, not turned into a
// failed submission (the lead itself is already stored). When
// RESEND_API_KEY is unset the inbox row is flagged not_configured.

import { Resend } from "resend";
import { isEmail, escapeHtml, escapeFilterValue } from "@/lib/security/validate";

const ADMIN_EMAIL = process.env.CONTACT_NOTIFY_EMAIL || "Contact@ivibezsolutions.com";
const EMAIL_FROM =
  process.env.EMAIL_FROM || "iVIbeZ Solutions <Contact@ivibezsolutions.com>";

type EmailStatus = "queued" | "sent" | "failed" | "not_configured";

export type WebsiteLeadInput = {
  name: string;
  email: string | null;
  phone?: string | null;
  company?: string | null;
  service?: string | null;
  subject: string;
  message: string;
  sourcePage: string;
  /** crm_contacts.source for a newly created lead, e.g. "seller-lead-sheet". */
  crmSource: string;
  serviceInterest?: string | null;
};

export type WebsiteLeadResult = {
  inboxId: string | null;
  crmContactId: string | null;
  adminEmailStatus: EmailStatus;
  clientEmailStatus: EmailStatus;
  skipped: string | null;
};

export async function recordWebsiteLead(
  supabase: any,
  input: WebsiteLeadInput,
): Promise<WebsiteLeadResult> {
  const result: WebsiteLeadResult = {
    inboxId: null,
    crmContactId: null,
    adminEmailStatus: "not_configured",
    clientEmailStatus: "not_configured",
    skipped: null,
  };
  const email = input.email?.trim().toLowerCase() || null;
  if (!email || !isEmail(email)) {
    // inbox_messages.email is NOT NULL; without a usable address there is
    // nothing to file or confirm to. Primary record is already saved.
    result.skipped = "no_valid_email";
    return result;
  }
  const name = input.name.trim() || "Website visitor";

  try {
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
    if (orgId) {
      const { data: existing } = await supabase
        .from("crm_contacts")
        .select("id")
        .eq("org_id", orgId)
        .ilike("email", escapeFilterValue(email))
        .limit(1)
        .maybeSingle();
      if (existing) {
        result.crmContactId = existing.id;
      } else {
        const { data: lead, error: leadError } = await supabase
          .from("crm_contacts")
          .insert({
            org_id: orgId, kind: "lead", name,
            company: input.company ?? null, email,
            phone: input.phone ?? null, source: input.crmSource,
            service_interest: input.serviceInterest ?? input.service ?? null,
            status: "new",
          })
          .select("id")
          .single();
        if (leadError) console.error("[website-lead] CRM insert failed:", leadError.message);
        result.crmContactId = lead?.id ?? null;
      }
      if (result.crmContactId) {
        const { error: noteError } = await supabase.from("crm_notes").insert({
          org_id: orgId, contact_id: result.crmContactId,
          body: `${input.subject} (${input.sourcePage}): ${input.message}`,
        });
        if (noteError) console.error("[website-lead] CRM note failed:", noteError.message);
      }
    }

    const { data: saved, error: insertError } = await supabase
      .from("inbox_messages")
      .insert({
        org_id: orgId, name, company: input.company ?? null, email,
        phone: input.phone ?? null, service: input.service ?? null,
        subject: input.subject, message: input.message,
        source_page: input.sourcePage, status: "unread",
        email_notification_status: "queued",
        client_confirmation_status: "queued",
        crm_contact_id: result.crmContactId,
      })
      .select("id")
      .single();
    if (insertError || !saved) {
      console.error("[website-lead] inbox insert failed:", insertError?.message);
      result.skipped = "inbox_insert_failed";
      return result;
    }
    result.inboxId = saved.id;

    if (process.env.RESEND_API_KEY) {
      const resend = new Resend(process.env.RESEND_API_KEY);
      try {
        const { error } = await resend.emails.send({
          from: EMAIL_FROM,
          to: ADMIN_EMAIL,
          replyTo: email,
          subject: `${input.subject} — ${name}`,
          html:
            `<h2>${escapeHtml(input.subject)}</h2>` +
            `<p><strong>Name:</strong> ${escapeHtml(name)}<br>` +
            (input.company ? `<strong>Organization:</strong> ${escapeHtml(input.company)}<br>` : "") +
            `<strong>Email:</strong> ${escapeHtml(email)}<br>` +
            (input.phone ? `<strong>Phone:</strong> ${escapeHtml(input.phone)}<br>` : "") +
            `<strong>Source page:</strong> ${escapeHtml(input.sourcePage)}</p>` +
            `<p>${escapeHtml(input.message).replaceAll("\n", "<br>")}</p>` +
            `<p>Saved in the dashboard Inbox${result.crmContactId ? " and CRM as a lead" : ""}.</p>`,
        });
        result.adminEmailStatus = error ? "failed" : "sent";
      } catch {
        result.adminEmailStatus = "failed";
      }
      try {
        const { error } = await resend.emails.send({
          from: EMAIL_FROM,
          to: email,
          subject: "We received your message — iVIbeZ Solutions LLC",
          html:
            `<p>Hi ${escapeHtml(name)},</p>` +
            `<p>Thank you for contacting iVIbeZ Solutions LLC. We received your ` +
            `${escapeHtml(input.subject.toLowerCase())} and will reply shortly.</p>` +
            `<p>For anything urgent, call 302-468-7119.</p>` +
            `<p>— iVIbeZ Solutions LLC, Maryland</p>`,
        });
        result.clientEmailStatus = error ? "failed" : "sent";
      } catch {
        result.clientEmailStatus = "failed";
      }
    }

    await supabase
      .from("inbox_messages")
      .update({
        email_notification_status: result.adminEmailStatus,
        client_confirmation_status: result.clientEmailStatus,
      })
      .eq("id", saved.id);
  } catch (err) {
    console.error("[website-lead] unexpected error:", err instanceof Error ? err.message : err);
    result.skipped = result.skipped ?? "unexpected_error";
  }
  return result;
}
