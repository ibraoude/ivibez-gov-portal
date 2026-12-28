// lib/email/send.ts — server-only Resend sender for lib/email/templates.
// Graceful when RESEND_API_KEY is unset: returns "not_configured" so
// callers can flag the saved record instead of failing the request.
import { Resend } from "resend";
import type { RenderedEmail } from "./templates";

export type EmailSendStatus = "sent" | "failed" | "not_configured";

export const EMAIL_FROM =
  process.env.EMAIL_FROM || "iVIbeZ Solutions <Contact@ivibezsolutions.com>";
export const ADMIN_EMAIL =
  process.env.CONTACT_NOTIFY_EMAIL || "Contact@ivibezsolutions.com";

export async function sendRenderedEmail(params: {
  to: string;
  email: RenderedEmail;
  replyTo?: string;
}): Promise<EmailSendStatus> {
  if (!process.env.RESEND_API_KEY) return "not_configured";
  try {
    const resend = new Resend(process.env.RESEND_API_KEY);
    const { error } = await resend.emails.send({
      from: EMAIL_FROM,
      to: params.to,
      replyTo: params.replyTo,
      subject: params.email.subject,
      html: params.email.html,
      text: params.email.text,
    });
    return error ? "failed" : "sent";
  } catch {
    return "failed";
  }
}
