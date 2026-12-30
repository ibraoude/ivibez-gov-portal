// lib/invoices/email.ts — server-only invoice email dispatch (migration
// 0017). Wires the existing templates (invoiceSentEmail /
// invoiceReminderEmail / paymentReceivedEmail in lib/email/templates.ts)
// through sendRenderedEmail, so every attempt lands in the Email Log
// (migration 0011). The raw signed-link token is passed in redactValues:
// the emailed link works, the stored log copy is scrubbed.
import {
  invoiceReminderEmail,
  invoiceSentEmail,
  paymentReceivedAdminEmail,
  paymentReceivedEmail,
} from "@/lib/email/templates";
import {
  ADMIN_EMAIL,
  sendRenderedEmail,
  type EmailSendStatus,
} from "@/lib/email/send";
import { issueInvoiceLink } from "./token";
import { createServiceClient } from "@/lib/supabase/service";
import { createNotifications, notifyOrgAdmins } from "@/lib/notifications/create";
import { emailIsContractor, profileIsContractor } from "@/lib/contractors/isolation";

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
  // Contractor isolation (0037): never email a client invoice/pay
  // link to a contractor billing identity.
  if (
    (invoice.billing_email && (await emailIsContractor(params.svc, invoice.billing_email))) ||
    (invoice.client_profile_id && (await profileIsContractor(params.svc, invoice.client_profile_id)))
  ) {
    throw new Error(
      "Invoice recipient is a contractor — client invoices are not sent to contractor logins (contractor isolation)."
    );
  }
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
    relatedType: "invoice", relatedId: invoice.id,
    crmContactId: invoice.crm_contact_id ?? null,
    recipientProfileId: invoice.client_profile_id ?? null,
  });
  if (invoice.client_profile_id) {
    await createNotifications(params.svc, {
      orgId: invoice.org_id, userIds: [invoice.client_profile_id],
      title: email.subject, link: "/client/invoices",
      type: params.kind === "sent" ? "invoice_sent" : "invoice_reminder",
      relatedType: "invoice", relatedId: invoice.id,
      actorId: params.sentBy ?? null, excludeUserId: params.sentBy ?? null,
    });
  }
  return { emailStatus, payUrl: link.payUrl, expiresAt: link.expiresAt };
}

/**
 * Payment-received receipt email + Email Log entry (webhook path).
 *
 * Signed-link parity: the receipt carries a fresh signed invoice link
 * ("View invoice / receipt", no login; a remaining balance can still
 * be paid from that page). Issuing ROTATES the link, so any earlier
 * pay link stops working — this receipt link replaces it. Callers
 * (Stripe webhook, record-payment) do not pass a service client, so
 * one is created here; `svc` may be passed to reuse the caller's.
 * Link failure never blocks the receipt: it falls back to the
 * portal-login CTA. The raw token is redacted from the log copy.
 */
export async function emailPaymentReceived(params: {
  invoice: InvoiceRow;
  amountPaidCents: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  svc?: any;
}): Promise<EmailSendStatus> {
  const { invoice } = params;
  if (!invoice.billing_email) return "failed";
  // Contractor isolation (0037): no client receipt to a contractor
  // billing identity (admin alert still fires separately).
  try {
    const svc0 = params.svc ?? createServiceClient();
    if (
      (await emailIsContractor(svc0, invoice.billing_email)) ||
      (invoice.client_profile_id && (await profileIsContractor(svc0, invoice.client_profile_id)))
    ) {
      console.error("[invoices] receipt skipped: billing recipient is a contractor");
      return "failed";
    }
  } catch { /* fall through to normal receipt */ }
  let receiptUrl: string | null = null;
  let redactValues: string[] = [];
  try {
    const svc = params.svc ?? createServiceClient();
    const link = await issueInvoiceLink(svc, invoice);
    receiptUrl = link.payUrl;
    redactValues = [link.rawToken, link.payUrl];
  } catch (e) {
    console.error(
      "[invoices] receipt link issue failed:",
      e instanceof Error ? e.message : e
    );
  }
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
      receiptUrl,
    }),
    template: "payment_received",
    organizationId: invoice.org_id,
    redactValues,
    relatedType: "invoice", relatedId: invoice.id,
    crmContactId: invoice.crm_contact_id ?? null,
    recipientProfileId: invoice.client_profile_id ?? null,
  });
}

/**
 * Internal payment alert (template payment_received_admin): org
 * owner/admins + the invoice's assigned manager, resolved server-side
 * with the service role (RLS would hide other profiles from a webhook,
 * which has no signed-in user). Falls back to CONTACT_NOTIFY_EMAIL
 * (ADMIN_EMAIL, default Contact@ivibezsolutions.com) when no profile
 * email resolves, so a payment is never silently unannounced. Every
 * recipient is a separate sendRenderedEmail call = its own Email Log
 * row. Best-effort: never throws into the webhook (the payment is
 * already recorded; a mail failure must not make Stripe retry it).
 */
export async function emailPaymentReceivedAdmin(params: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  svc: any;
  invoice: InvoiceRow;
  amountPaidCents: number;
  method?: string | null;
}): Promise<{ recipients: string[]; statuses: EmailSendStatus[] }> {
  const { invoice } = params;
  try {
    const [{ data: leaders }, assigned] = await Promise.all([
      params.svc
        .from("profiles")
        .select("id,email")
        .eq("org_id", invoice.org_id)
        .in("role", ["owner", "admin"]),
      invoice.assigned_to
        ? params.svc
            .from("profiles")
            .select("id,email,org_id,role")
            .eq("id", invoice.assigned_to)
            .maybeSingle()
        : Promise.resolve({ data: null }),
    ]);
    // 0034: assigned recipient gets payment amounts only if they are
    // an owner/admin/manager of this org (legacy rows may not be).
    const assignedOk =
      assigned?.data &&
      assigned.data.org_id === invoice.org_id &&
      ["owner", "admin", "manager"].includes(assigned.data.role ?? "")
        ? assigned.data
        : null;
    const emails = [
      ...new Set(
        [...(leaders ?? []), assignedOk]
          .map((p: InvoiceRow) => String(p?.email ?? "").trim().toLowerCase())
          .filter((e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))
      ),
    ];
    if (emails.length === 0) emails.push(ADMIN_EMAIL.toLowerCase());

    const email = paymentReceivedAdminEmail({
      invoiceNumber: invoice.invoice_number,
      clientName: invoice.billing_name,
      clientEmail: invoice.billing_email,
      amount: dollars(params.amountPaidCents),
      balanceDue:
        invoice.balance_due_cents != null
          ? dollars(Math.max(0, invoice.balance_due_cents))
          : null,
      method: params.method ?? "stripe",
    });
    const statuses = await Promise.all(
      emails.map((to) =>
        sendRenderedEmail({
          to,
          email,
          template: "payment_received_admin",
          organizationId: invoice.org_id,
          relatedType: "invoice", relatedId: invoice.id,
          crmContactId: invoice.crm_contact_id ?? null,
        })
      )
    );
    await notifyOrgAdmins(params.svc, {
      orgId: invoice.org_id,
      extraUserIds: [assignedOk?.id ?? null],
      title: email.subject, link: "/invoices", type: "payment_received_admin",
      relatedType: "invoice", relatedId: invoice.id,
    });
    if (invoice.client_profile_id) {
      await createNotifications(params.svc, {
        orgId: invoice.org_id, userIds: [invoice.client_profile_id],
        title: `Payment received — invoice ${invoice.invoice_number ?? ""}`.trim(),
        link: "/client/invoices", type: "payment_received",
        relatedType: "invoice", relatedId: invoice.id,
      });
    }
    return { recipients: emails, statuses };
  } catch (e) {
    console.error("[invoices] admin payment email:", (e as Error).message);
    return { recipients: [], statuses: ["failed"] };
  }
}
