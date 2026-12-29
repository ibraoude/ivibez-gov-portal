// lib/email/send.ts — server-only Resend sender for lib/email/templates.
// Graceful when RESEND_API_KEY is unset: returns "not_configured" so
// callers can flag the saved record instead of failing the request.
//
// Email Log (migration 0011, like SONED): EVERY attempt — sent,
// failed, and not_configured — is recorded in public.email_logs via
// the service-role client, with the rendered HTML/text bodies, the
// Resend message id, and the error. Secrets are scrubbed from the
// STORED copy only (invite tokens, passwords, API keys, JWTs — see
// scrubSecrets + the redactValues param); the email actually sent is
// untouched. A logging failure NEVER breaks the send or the caller
// (e.g. 0011 not run yet, service key unset in this environment).
//
// Signup confirmation (M3) is sent through here: the signup route
// generates the Supabase action_link and mails it via Resend with the
// link in redactValues, so it is logged scrubbed like invite mail.
// Password-reset and resend-verification mail still go directly
// through Supabase Auth and cannot be logged here.
import { Resend } from "resend";
import type { RenderedEmail } from "./templates";
import { escapeHtml } from "./templates";
import { createServiceClient } from "@/lib/supabase/service";
import { captureError } from "@/lib/monitoring";

export type EmailSendStatus = "sent" | "failed" | "not_configured";

export const EMAIL_FROM =
  process.env.EMAIL_FROM || "iVIbeZ Solutions <Contact@ivibezsolutions.com>";
export const ADMIN_EMAIL =
  process.env.CONTACT_NOTIFY_EMAIL || "Contact@ivibezsolutions.com";

export function isEmailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY);
}

/** Marker left where a secret was scrubbed from the stored copy. */
export const REDACTED_MARKER = "••••••••";

/**
 * Scrub secrets from a string before it is stored in email_logs.
 * Covers values the caller names (redactValues, e.g. an invite
 * token) plus generic shapes: token/code/key query params (invite
 * and auth links), Bearer tokens, Resend/Supabase-style API keys,
 * JWTs, and "password: …" lines. Applied to the log copy only.
 */
export function scrubSecrets(
  value: string,
  redactValues: string[] = []
): string {
  let out = value;
  for (const secret of redactValues) {
    if (!secret) continue;
    out = out.split(secret).join(REDACTED_MARKER);
    out = out.split(escapeHtml(secret)).join(REDACTED_MARKER);
    // URL-encoded form, as it appears inside hrefs.
    try {
      out = out.split(encodeURIComponent(secret)).join(REDACTED_MARKER);
    } catch {}
  }
  return out
    .replace(
      /([?&](?:token|access_token|refresh_token|code|key|secret|password|otp|api_key)=)[^&\s"'<>]+/gi,
      `$1${REDACTED_MARKER}`
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, `Bearer ${REDACTED_MARKER}`)
    .replace(/\bre_[A-Za-z0-9_-]{8,}\b/g, REDACTED_MARKER)
    .replace(/\bsbp_[A-Za-z0-9_-]{8,}\b/g, REDACTED_MARKER)
    .replace(/\beyJ[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]+){1,2}\b/g, REDACTED_MARKER)
    .replace(
      /\b(password|temporary password|temp password)(\s*(?:is|:|=)\s*)\S+/gi,
      `$1$2${REDACTED_MARKER}`
    );
}

function scrubEmail(email: RenderedEmail, redactValues: string[]): RenderedEmail {
  return {
    subject: scrubSecrets(email.subject, redactValues),
    html: scrubSecrets(email.html, redactValues),
    text: scrubSecrets(email.text, redactValues),
  };
}

/** Best-effort insert into email_logs; never throws. */
async function logEmailAttempt(row: {
  recipient: string;
  subject: string;
  template: string;
  status: EmailSendStatus;
  providerMessageId: string | null;
  error: string | null;
  bodyHtml: string | null;
  bodyText: string | null;
  replyTo: string | null;
  sentBy: string | null;
  sentByEmail: string | null;
  organizationId: string | null;
  relatedType: string | null;
  relatedId: string | null;
  crmContactId: string | null;
  recipientProfileId: string | null;
}): Promise<void> {
  try {
    // email_logs is not in the generated Database types yet (0011).
    const svc: any = createServiceClient();
    const baseRow = {
      recipient: row.recipient,
      subject: row.subject,
      template: row.template,
      status: row.status,
      provider_message_id: row.providerMessageId,
      error: row.error,
      body_html: row.bodyHtml,
      body_text: row.bodyText,
      reply_to: row.replyTo,
      sent_by: row.sentBy,
      sent_by_email: row.sentByEmail,
      organization_id: row.organizationId,
    };
    // 0029 record links; retry without them pre-migration so the log
    // row itself is never lost because the link columns are absent.
    let { error } = await svc.from("email_logs").insert({
      ...baseRow,
      related_type: row.relatedType,
      related_id: row.relatedId,
      crm_contact_id: row.crmContactId,
      recipient_profile_id: row.recipientProfileId,
    });
    if (error) {
      ({ error } = await svc.from("email_logs").insert(baseRow));
    }
    if (error) {
      // Name only — never log bodies, recipients' content, or keys.
      console.error("[email-log] insert failed:", error.message);
    }
  } catch (e: any) {
    console.error("[email-log] logging unavailable:", e?.message ?? e);
  }
}

export async function sendRenderedEmail(params: {
  to: string;
  email: RenderedEmail;
  replyTo?: string;
  /** Template name for the Email Log, e.g. "team_invite". Callers
   *  should pass it; falls back to "unknown" (never guessed from the
   *  subject, which can contain personal data). */
  template?: string;
  /** Organization this email belongs to, when known. Null/omitted =
   *  platform-level (public leads); visible to platform admins only. */
  organizationId?: string | null;
  /** Who triggered the send, when a signed-in user did. */
  sentBy?: string | null;
  sentByEmail?: string | null;
  /** Secret values (invite token, temp password) to mask in the
   *  stored log copy. The sent email is not altered. */
  redactValues?: string[];
  /** File attachments (e.g. signed agreement PDF). Not stored in Email Log. */
  attachments?: { filename: string; content: Buffer }[];
  /** Record this email is about (0029): contract | proposal | invoice |
   *  service_request | client_document | crm_contact | inbox_message |
   *  contractor | timesheet | expense. Lets the Email Log / CRM link
   *  back to the record instead of matching on subject text. */
  relatedType?: string | null;
  relatedId?: string | null;
  crmContactId?: string | null;
  recipientProfileId?: string | null;
}): Promise<EmailSendStatus> {
  const to = (params.to ?? "").trim();
  const template = (params.template ?? "unknown").slice(0, 120) || "unknown";
  const logCopy = scrubEmail(params.email, params.redactValues ?? []);
  const base = {
    recipient: to,
    subject: logCopy.subject,
    template,
    bodyHtml: logCopy.html || null,
    bodyText: logCopy.text || null,
    replyTo: params.replyTo ?? null,
    sentBy: params.sentBy ?? null,
    sentByEmail: params.sentByEmail ?? null,
    organizationId: params.organizationId ?? null,
    relatedType: params.relatedType ?? null,
    relatedId: params.relatedId ?? null,
    crmContactId: params.crmContactId ?? null,
    recipientProfileId: params.recipientProfileId ?? null,
  };

  if (!to) {
    await logEmailAttempt({
      ...base,
      status: "failed",
      providerMessageId: null,
      error: "No recipient address",
    });
    return "failed";
  }

  if (!process.env.RESEND_API_KEY) {
    await logEmailAttempt({
      ...base,
      status: "not_configured",
      providerMessageId: null,
      error:
        "RESEND_API_KEY not set in this environment (Vercel: tick Preview and/or Production for the variable, then redeploy)",
    });
    return "not_configured";
  }

  try {
    const resend = new Resend(process.env.RESEND_API_KEY);
    const { data, error } = await resend.emails.send({
      from: EMAIL_FROM,
      to,
      replyTo: params.replyTo,
      subject: params.email.subject,
      ...(params.email.html ? { html: params.email.html } : {}),
      ...(params.email.text ? { text: params.email.text } : {}),
      ...(params.attachments?.length ? { attachments: params.attachments } : {}),
    } as any);
    if (error) {
      const message = scrubSecrets(
        `${error.name ? `${error.name}: ` : ""}${error.message ?? "Resend error"}`,
        params.redactValues ?? []
      ).slice(0, 1000);
      captureError(new Error(message), { route: "lib/email/send", template });
      await logEmailAttempt({
        ...base,
        status: "failed",
        providerMessageId: null,
        error: message,
      });
      return "failed";
    }
    await logEmailAttempt({
      ...base,
      status: "sent",
      providerMessageId: data?.id ?? null,
      error: null,
    });
    return "sent";
  } catch (e: any) {
    const message = scrubSecrets(
      e instanceof Error ? e.message : String(e),
      params.redactValues ?? []
    ).slice(0, 1000);
    captureError(new Error(message), { route: "lib/email/send", template });
    await logEmailAttempt({
      ...base,
      status: "failed",
      providerMessageId: null,
      error: message,
    });
    return "failed";
  }
}
