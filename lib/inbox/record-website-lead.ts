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
import { notifyOrgAdmins } from "@/lib/notifications/create";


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
  /** Primary record this lead belongs to, for inbox/email links.
   *  Known types (seller_lead, contact_submission, gov_submission,
   *  realestate_submission, contractor_application, service_request)
   *  are also back-linked on the primary row itself: crm_contact_id +
   *  inbox_message_id (+ org_id / profile_id) — migration 0031. */
  relatedType?: string | null;
  relatedId?: string | null;
  /** Authenticated submitter (client portal): links inbox/CRM/primary
   *  to this login immediately instead of waiting for claim-on-login.
   *  Only pass an id proven by auth, never one from the request body. */
  profileId?: string | null;
  /** Org to file under (client portal: the client's org). Defaults to
   *  the single operating org, as public forms have no org context. */
  orgId?: string | null;
};

export type WebsiteLeadResult = {
  inboxId: string | null;
  crmContactId: string | null;
  orgId: string | null;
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
    orgId: input.orgId ?? null,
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
    // Attach to the caller's org, else the (single) operating org when
    // one exists so CRM/inbox rows are org-scoped like everything else.
    let orgId = input.orgId ?? null;
    if (!orgId) {
      const { data: org } = await supabase
        .from("organizations")
        .select("id")
        .order("created_at", { ascending: true })
        .limit(1)
        .maybeSingle();
      orgId = org?.id ?? null;
    }
    result.orgId = orgId;

    // Login this submission belongs to: the authenticated submitter, or
    // the login that previously claimed the CRM contact for this email
    // (claim requires a verified email, so that link is already proven;
    // a bare profiles.email match is NOT — unverified signups exist).
    let profileId: string | null = input.profileId ?? null;

    // CRM lead (dedupe by email within org: reuse existing lead/client).
    if (orgId) {
      let { data: existing } = await supabase
        .from("crm_contacts")
        .select("id, profile_id")
        .eq("org_id", orgId)
        .ilike("email", escapeFilterValue(email))
        .limit(1)
        .maybeSingle();
      if (!existing) {
        // Pre-0029 (no profile_id column): retry without it.
        ({ data: existing } = await supabase
          .from("crm_contacts")
          .select("id")
          .eq("org_id", orgId)
          .ilike("email", escapeFilterValue(email))
          .limit(1)
          .maybeSingle());
      }
      if (existing) {
        result.crmContactId = existing.id;
        profileId = profileId ?? existing.profile_id ?? null;
        if (profileId && !existing.profile_id) {
          try {
            await supabase.from("crm_contacts")
              .update({ profile_id: profileId })
              .eq("id", existing.id).is("profile_id", null);
          } catch { /* pre-0029 */ }
        }
      } else {
        const leadRow: Record<string, unknown> = {
          org_id: orgId, kind: "lead", name,
          company: input.company ?? null, email,
          phone: input.phone ?? null, source: input.crmSource,
          service_interest: input.serviceInterest ?? input.service ?? null,
          status: "new",
          ...(profileId ? { profile_id: profileId } : {}),
        };
        let { data: lead, error: leadError } = await supabase
          .from("crm_contacts").insert(leadRow).select("id").single();
        if (leadError && profileId) {
          delete leadRow.profile_id; // pre-0029
          ({ data: lead, error: leadError } = await supabase
            .from("crm_contacts").insert(leadRow).select("id").single());
        }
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

    const relatedType = input.relatedType ??
      (input.serviceRequestId ? "service_request" : null);
    const relatedId = input.relatedId ?? input.serviceRequestId ?? null;
    const inboxRow: Record<string, unknown> = {
      org_id: orgId, name, company: input.company ?? null, email,
      phone: input.phone ?? null, service: input.service ?? null,
      subject: input.subject, message: input.message,
      source_page: input.sourcePage, status: "unread",
      email_notification_status: "queued",
      client_confirmation_status: "queued",
      crm_contact_id: result.crmContactId,
      ...(profileId ? { profile_id: profileId } : {}),
    };
    // 0029/0031 record links on the message itself.
    const fkByType: Record<string, string> = {
      service_request: "service_request_id", contract: "contract_id",
      proposal: "proposal_id", invoice: "invoice_id",
      client_document: "client_document_id",
      seller_lead: "seller_lead_id",
      contact_submission: "contact_submission_id",
      gov_submission: "gov_submission_id",
      realestate_submission: "realestate_submission_id",
      contractor_application: "contractor_application_id",
    };
    if (relatedType && relatedId && fkByType[relatedType]) {
      inboxRow[fkByType[relatedType]] = relatedId;
    }
    let { data: saved, error: insertError } = await supabase
      .from("inbox_messages").insert(inboxRow).select("id").single();
    if (insertError && (relatedId || profileId)) {
      // Pre-0029/0031: retry without the link columns.
      for (const k of [...Object.values(fkByType), "profile_id"]) delete inboxRow[k];
      ({ data: saved, error: insertError } = await supabase
        .from("inbox_messages").insert(inboxRow).select("id").single());
    }
    // Back-link the primary record to CRM + inbox (+ org/login) so the
    // seller-lead/form row itself points at where the team works it,
    // instead of only the inbox/CRM rows existing alongside it (0031).
    // First link wins: only rows not yet linked to an inbox message.
    const primaryTableByType: Record<string, string> = {
      seller_lead: "seller_leads",
      contact_submission: "contact_submissions",
      gov_submission: "gov_submissions",
      realestate_submission: "realestate_submissions",
      contractor_application: "contractor_applications",
    };
    const primaryTable = relatedType ? primaryTableByType[relatedType] : undefined;
    if (primaryTable && relatedId && (result.crmContactId || saved?.id)) {
      const patch: Record<string, unknown> = {
        ...(result.crmContactId ? { crm_contact_id: result.crmContactId } : {}),
        ...(saved?.id ? { inbox_message_id: saved.id } : {}),
        ...(orgId ? { org_id: orgId } : {}),
        ...(profileId ? { profile_id: profileId } : {}),
      };
      const linkPrimary = async (p: Record<string, unknown>) => {
        let q = supabase.from(primaryTable).update(p)
          .eq("id", relatedId).is("inbox_message_id", null);
        if (profileId) {
          // Never move a row already claimed by another login.
          q = q.or(`profile_id.is.null,profile_id.eq.${profileId}`);
        }
        const { error } = await q;
        return error;
      };
      let linkError = await linkPrimary(patch).catch((e: Error) => e);
      if (linkError) {
        // Pre-0031 columns: retry with CRM link only, then give up
        // quietly — the inbox/CRM rows above are already saved.
        const { crm_contact_id } = patch;
        if (crm_contact_id) {
          linkError = await supabase.from(primaryTable)
            .update({ crm_contact_id }).eq("id", relatedId)
            .then((r: { error: unknown }) => r.error, (e: Error) => e);
        }
        if (linkError) {
          console.warn("[website-lead] primary back-link skipped:",
            (linkError as Error).message ?? linkError);
        }
      }
    }
    if (result.crmContactId) {
      try {
        await supabase.from("crm_contacts")
          .update({ last_contact_at: new Date().toISOString() })
          .eq("id", result.crmContactId);
      } catch { /* best-effort */ }
    }
    if (input.serviceRequestId && (result.crmContactId || profileId)) {
      try {
        const patch: Record<string, unknown> = {
          ...(result.crmContactId ? { crm_contact_id: result.crmContactId } : {}),
          // Known login (authenticated submitter or prior verified
          // claim): the request is theirs now, not at next login.
          ...(profileId ? { client_id: profileId, user_id: profileId } : {}),
        };
        let q = supabase.from("service_requests").update(patch)
          .eq("id", input.serviceRequestId);
        if (profileId) {
          q = q.is("client_id", null)
            .or(`user_id.is.null,user_id.eq.${profileId}`);
        } else {
          q = q.is("crm_contact_id", null);
        }
        const { error } = await q;
        if (error && result.crmContactId) {
          // Pre-0029 crm column / partial patch: CRM link only.
          await supabase.from("service_requests")
            .update({ crm_contact_id: result.crmContactId })
            .eq("id", input.serviceRequestId).is("crm_contact_id", null);
        }
      } catch { /* pre-0029 */ }
    }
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
      relatedType: relatedType ?? "inbox_message",
      relatedId: relatedId ?? saved.id,
      crmContactId: result.crmContactId,
    });
    await notifyOrgAdmins(supabase, {
      orgId,
      title: `${input.subject} — ${name}`,
      body: input.message.slice(0, 500),
      link: "/inbox",
      type: "website_lead",
      relatedType: relatedType ?? "inbox_message",
      relatedId: relatedId ?? saved.id,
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
      relatedType: relatedType ?? "inbox_message",
      relatedId: relatedId ?? saved.id,
      crmContactId: result.crmContactId,
      recipientProfileId: profileId,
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
