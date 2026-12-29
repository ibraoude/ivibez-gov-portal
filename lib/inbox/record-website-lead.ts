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

import { isEmail, escapeFilterValue } from "@/lib/security/validate";
import { adminLeadAlertEmail, contactConfirmationEmail, serviceRequestConfirmationEmail, sellerLeadConfirmationEmail, contractorApplicationConfirmationEmail } from "@/lib/email/templates";
import { sendRenderedEmail, ADMIN_EMAIL } from "@/lib/email/send";
import { issueAccessLink } from "@/lib/access-links/token";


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
  /** service_requests.id when crmSource is "service-request": the
   *  confirmation email then carries a signed /access/<token> link
   *  (migration 0020) so the sender can track/update with no account. */
  serviceRequestId?: string | null;
  /** Human tracking reference (REQ-…) shown in the confirmation. */
  tracking?: string | null;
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

    const lead = {
      name, email, phone: input.phone ?? null, company: input.company ?? null,
      service: input.service ?? null, subject: input.subject,
      message: input.message, sourcePage: input.sourcePage,
      savedNote: `Saved in the dashboard Inbox${result.crmContactId ? " and CRM as a lead" : ""}. Reply to this email to reach the sender.`,
    };
    result.adminEmailStatus = await sendRenderedEmail({
      to: ADMIN_EMAIL, replyTo: email, email: adminLeadAlertEmail(lead),
      template: "admin_lead_alert", organizationId: orgId,
    });
    const confirmationTemplate =
      input.crmSource === "seller-lead-sheet"
        ? "seller_lead_confirmation"
        : input.crmSource === "service-request"
          ? "service_request_confirmation"
          : input.crmSource === "contractor-application"
            ? "contractor_application_confirmation"
            : "contact_confirmation";
    // Signed-link parity: a service-request confirmation carries an
    // /access/<token> link for that request (no account needed). Best
    // effort — if 0020 is not run yet or issuing fails, the email
    // still goes out with the create-account fallback CTA. The raw
    // token is redacted from the stored Email Log copy.
    let accessUrl: string | null = null;
    let redactValues: string[] = [];
    if (input.crmSource === "service-request" && input.serviceRequestId) {
      try {
        const link = await issueAccessLink(supabase, {
          orgId,
          resourceType: "service_request",
          resourceId: input.serviceRequestId,
          email,
        });
        accessUrl = link.url;
        redactValues = [link.rawToken, link.url];
      } catch (err) {
        console.error("[website-lead] access link issue failed:", err instanceof Error ? err.message : err);
      }
    }
    const confirmation =
      input.crmSource === "seller-lead-sheet"
        ? sellerLeadConfirmationEmail({ name, property: input.serviceInterest ?? null })
        : input.crmSource === "service-request"
          ? serviceRequestConfirmationEmail({
              name, service: input.service ?? null,
              tracking: input.tracking ?? null, accessUrl,
            })
          : input.crmSource === "contractor-application"
            ? contractorApplicationConfirmationEmail({ name, trade: input.serviceInterest ?? null })
            : contactConfirmationEmail({ name, service: input.service ?? null });
    result.clientEmailStatus = await sendRenderedEmail({
      to: email, email: confirmation,
      template: confirmationTemplate, organizationId: orgId,
      redactValues,
    });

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
