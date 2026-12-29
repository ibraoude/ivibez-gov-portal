// lib/invoices/email.ts — server-only invoice email dispatch (migration
// 0017). Wires the existing templates (invoiceSentEmail /
// invoiceReminderEmail / paymentReceivedEmail in lib/email/templates.ts)
// through sendRenderedEmail, so every attempt lands in the Email Log
// (migration 0011). The raw signed-link token is passed in redactValues:
// the emailed link works, the stored log copy is scrubbed.
import {
  invoiceReminderEmail,
  invoiceSentEmail,
  paymentReceivedEmail,
} from "@/lib/email/templates";
import { sendRenderedEmail, type EmailSendStatus } from "@/lib/email/send";
import { issueInvoiceLink } from "./token";

function dollars(cents: number): number {
  return Math.round(cents) / 100;
}

function dueLabel(dueDate: string | null): string | null {
  if (!dueDate) return null;
  const d = new Date(`${dueDate}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return dueDate;
  return d.toLocaleDateString("en-US", {
    month: "long", day: "numeric", year: "numeric", timeZone: "UTC",
  });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type InvoiceRow = any;

/**
 * Rotate the signed link and email it (send or reminder). Caller has
 * already authorized and validated status/billing_email. Returns the
 * email status so the route can report not_configured honestly instead
 * of claiming the invoice was delivered.
 */
export async function emailInvoiceLink(params: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  svc: any;
  invoice: InvoiceRow;
  kind: "sent" | "reminder";
  sentBy?: string | null;
  sentByEmail?: string | null;
}): Promise<{ emailStatus: EmailSendStatus; payUrl: string; expiresAt: string }> {
  const { invoice } = params;
  const link = await issueInvoiceLink(params.svc, invoice);
  const balance = invoice.balance_due_cents ?? invoice.total_cents;
  const templateParams = {
    name: invoice.billing_name,
    invoiceNumber: invoice.invoice_number,
    amount: dollars(balance),
    dueDate: dueLabel(invoice.due_date),
    payUrl: link.payUrl,
  };
  const email =
    params.kind === "sent"
      ? invoiceSentEmail(templateParams)
      : invoiceReminderEmail(templateParams);
  const emailStatus = await sendRenderedEmail({
    to: invoice.billing_email,
    email,
    template: params.kind === "sent" ? "invoice_sent" : "invoice_reminder",
    organizationId: invoice.org_id,
    sentBy: params.sentBy ?? null,
    sentByEmail: params.sentByEmail ?? null,
    redactValues: [link.rawToken, link.payUrl],
  });
  return { emailStatus, payUrl: link.payUrl, expiresAt: link.expiresAt };
}

/** Payment-received receipt email + Email Log entry (webhook path). */
export async function emailPaymentReceived(params: {
  invoice: InvoiceRow;
  amountPaidCents: number;
}): Promise<EmailSendStatus> {
  const { invoice } = params;
  if (!invoice.billing_email) return "failed";
  return sendRenderedEmail({
    to: invoice.billing_email,
    email: paymentReceivedEmail({
      name: invoice.billing_name,
      invoiceNumber: invoice.invoice_number,
      amount: dollars(params.amountPaidCents),
      balanceDue:
        invoice.balance_due_cents != null
          ? dollars(Math.max(0, invoice.balance_due_cents))
          : null,
    }),
    template: "payment_received",
    organizationId: invoice.org_id,
  });
}
