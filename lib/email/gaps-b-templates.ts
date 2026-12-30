// lib/email/gaps-b-templates.ts — Part B email templates: escalating
// payment reminders, contractor compliance expiry, company insurance
// expiry, recurring-invoice admin alerts. Built on renderEmailLayout
// (lib/email/templates.ts) so branding/escaping stay identical; kept in
// a new file so templates.ts needs no edit. Callers send through
// sendRenderedEmail (Email Log + related links) — never directly.
//
// Visibility: compliance emails carry NO amounts and NO client data;
// insurance emails go to admins only; payment reminders go to the
// invoice's own billing contact with its signed pay link.
import {
  EMAIL_BRAND,
  renderEmailLayout,
  type RenderedEmail,
} from "./templates";

function greeting(name: string | null | undefined): string {
  const first = name?.trim().split(/\s+/)[0];
  return first ? `Hello ${first},` : "Hello,";
}

function money(cents: number | null | undefined): string | null {
  if (cents == null) return null;
  return (cents / 100).toLocaleString("en-US", {
    style: "currency", currency: "USD",
  });
}

function detailRows(
  pairs: [string, string | null | undefined][]
): [string, string][] {
  return pairs.filter((p): p is [string, string] => Boolean(p[1]?.trim()));
}

export function fmtDateLong(date: string | null | undefined): string | null {
  if (!date) return null;
  const d = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return date;
  return d.toLocaleDateString("en-US", {
    month: "long", day: "numeric", year: "numeric", timeZone: "UTC",
  });
}

/* ---------------- escalating payment reminders ---------------- */

export type ReminderTone = "upcoming" | "due_today" | "overdue" | "final";

export function paymentReminderStageEmail(p: {
  name?: string | null;
  invoiceNumber: string;
  balanceDueCents: number;
  dueDate: string | null;
  /** Signed pay link; caller passes the raw token in redactValues. */
  payUrl: string;
  tone: ReminderTone;
  daysPastDue: number; // negative = days until due
}): RenderedEmail {
  const due = fmtDateLong(p.dueDate);
  const amount = money(p.balanceDueCents);
  const copy: Record<ReminderTone, { heading: string; subject: string; body: string }> = {
    upcoming: {
      heading: `Invoice ${p.invoiceNumber} is due soon`,
      subject: `Invoice ${p.invoiceNumber} due ${due ?? "soon"} — ${EMAIL_BRAND.name}`,
      body: `A friendly heads-up that invoice ${p.invoiceNumber}${amount ? ` for ${amount}` : ""} is due ${due ?? "soon"}. You can view and pay it with the secure link below — no account needed.`,
    },
    due_today: {
      heading: `Invoice ${p.invoiceNumber} is due today`,
      subject: `Invoice ${p.invoiceNumber} due today — ${EMAIL_BRAND.name}`,
      body: `Invoice ${p.invoiceNumber}${amount ? ` for ${amount}` : ""} is due today${due ? ` (${due})` : ""}. You can view and pay it with the secure link below — no account needed. If you have already paid, thank you — please disregard this note.`,
    },
    overdue: {
      heading: `Invoice ${p.invoiceNumber} is past due`,
      subject: `Past due: invoice ${p.invoiceNumber} — ${EMAIL_BRAND.name}`,
      body: `Invoice ${p.invoiceNumber}${amount ? ` for ${amount}` : ""} was due ${due ?? "recently"} and is now ${p.daysPastDue} day${p.daysPastDue === 1 ? "" : "s"} past due. Please arrange payment using the secure link below — no account needed. If you have already paid, thank you — please disregard this note.`,
    },
    final: {
      heading: `Invoice ${p.invoiceNumber} needs attention`,
      subject: `Action needed: invoice ${p.invoiceNumber} is ${p.daysPastDue} days past due — ${EMAIL_BRAND.name}`,
      body: `Invoice ${p.invoiceNumber}${amount ? ` for ${amount}` : ""} was due ${due ?? "recently"} and remains unpaid (${p.daysPastDue} days past due). Please pay using the secure link below, or contact us right away if there is a problem with this invoice so we can resolve it together.`,
    },
  };
  const c = copy[p.tone];
  const { html, text } = renderEmailLayout({
    heading: c.heading,
    paragraphs: [
      greeting(p.name),
      c.body,
      `Questions about this invoice? Email ${EMAIL_BRAND.email} or call ${EMAIL_BRAND.phone}.`,
    ],
    details: detailRows([
      ["Invoice", p.invoiceNumber],
      ["Balance due", amount],
      ["Due date", due],
    ]),
    cta: { label: "View and pay invoice", path: p.payUrl },
  });
  return { subject: c.subject, html, text };
}

/* ---------------- contractor compliance expiry ---------------- */

export function complianceExpiryContractorEmail(p: {
  name?: string | null;
  companyName?: string | null;
  documentLabel: string; // e.g. "Insurance certificate"
  expiryDate: string;
  daysLeft: number; // 30 | 14 | 7 | 0
}): RenderedEmail {
  const expiry = fmtDateLong(p.expiryDate);
  const when =
    p.daysLeft <= 0
      ? `expires today (${expiry})`
      : `expires in ${p.daysLeft} day${p.daysLeft === 1 ? "" : "s"} (${expiry})`;
  const { html, text } = renderEmailLayout({
    heading: `${p.documentLabel} ${p.daysLeft <= 0 ? "expires today" : "expiring soon"}`,
    paragraphs: [
      greeting(p.name ?? p.companyName),
      `Your ${p.documentLabel.toLowerCase()} on file with ${EMAIL_BRAND.name} ${when}. Please upload the renewed document in your contractor portal so your compliance stays current and work can continue without interruption.`,
      `If you have already renewed it, upload the new copy and we will update our records. Questions? Email ${EMAIL_BRAND.email} or call ${EMAIL_BRAND.phone}.`,
    ],
    details: detailRows([
      ["Document", p.documentLabel],
      ["Expiry date", expiry],
    ]),
    cta: { label: "Open contractor portal", path: "/login?returnTo=/contractor/compliance" },
  });
  return {
    subject: `${p.documentLabel} ${p.daysLeft <= 0 ? "expires today" : `expires in ${p.daysLeft} days`} — ${EMAIL_BRAND.name}`,
    html,
    text,
  };
}

export function complianceExpiryAdminEmail(p: {
  companyName: string;
  contactName?: string | null;
  documentLabel: string;
  expiryDate: string;
  daysLeft: number;
  contractorId: string;
}): RenderedEmail {
  const expiry = fmtDateLong(p.expiryDate);
  const { html, text } = renderEmailLayout({
    heading: `Contractor compliance expiring: ${p.companyName}`,
    paragraphs: [
      `${p.companyName}'s ${p.documentLabel.toLowerCase()} ${p.daysLeft <= 0 ? `expires today (${expiry})` : `expires in ${p.daysLeft} day${p.daysLeft === 1 ? "" : "s"} (${expiry})`}. The contractor has been emailed the same reminder.`,
      "Review the contractor record and confirm the renewed document is uploaded and approved before assigning new work.",
    ],
    details: detailRows([
      ["Contractor", p.companyName],
      ["Contact", p.contactName],
      ["Document", p.documentLabel],
      ["Expiry date", expiry],
    ]),
    cta: { label: "Open contractor record", path: `/contractors/${p.contractorId}` },
    secondaryCta: { label: "Compliance list", path: "/contractors/compliance" },
  });
  return {
    subject: `Compliance ${p.daysLeft <= 0 ? "expiring today" : `expiring in ${p.daysLeft} days`}: ${p.companyName} — ${p.documentLabel}`,
    html,
    text,
  };
}

/* ---------------- company insurance expiry (admin only) ---------------- */

export function insuranceExpiryAdminEmail(p: {
  policyTypeLabel: string;
  carrier: string;
  expiryDate: string;
  daysLeft: number; // 60 | 30 | 14 | 7 | 0
}): RenderedEmail {
  const expiry = fmtDateLong(p.expiryDate);
  const { html, text } = renderEmailLayout({
    heading: `${p.policyTypeLabel} ${p.daysLeft <= 0 ? "expires today" : "expiring soon"}`,
    paragraphs: [
      `The company ${p.policyTypeLabel.toLowerCase()} policy with ${p.carrier} ${p.daysLeft <= 0 ? `expires today (${expiry})` : `expires in ${p.daysLeft} day${p.daysLeft === 1 ? "" : "s"} (${expiry})`}.`,
      "Renew or replace the policy, then update the tracker with the new dates and certificate so capability statements never quote expired coverage.",
    ],
    details: detailRows([
      ["Policy", p.policyTypeLabel],
      ["Carrier", p.carrier],
      ["Expiry date", expiry],
    ]),
    cta: { label: "Open insurance tracker", path: "/insurance" },
  });
  return {
    subject: `Insurance ${p.daysLeft <= 0 ? "expiring today" : `expiring in ${p.daysLeft} days`}: ${p.policyTypeLabel} (${p.carrier})`,
    html,
    text,
  };
}

/* ---------------- recurring invoice admin alert ---------------- */

export function recurringInvoiceAdminEmail(p: {
  contractTitle: string;
  contractId: string;
  invoiceNumber: string | null;
  amountCents: number;
  kind: "deposit" | "recurring";
  outcome: "draft" | "auto_sent" | "failed";
  periodLabel?: string | null;
  dueDate?: string | null;
  error?: string | null;
}): RenderedEmail {
  const amount = money(p.amountCents);
  const what = p.kind === "deposit" ? "Deposit invoice" : "Recurring invoice";
  const copy = {
    draft: {
      heading: `${what} draft ready`,
      body: `A draft ${p.kind} invoice${p.invoiceNumber ? ` (${p.invoiceNumber})` : ""} for ${p.contractTitle}${amount ? ` — ${amount}` : ""} was generated from the contract's billing schedule and is waiting for review. It has NOT been sent to the client.`,
    },
    auto_sent: {
      heading: `${what} sent automatically`,
      body: `Invoice ${p.invoiceNumber ?? ""} for ${p.contractTitle}${amount ? ` — ${amount}` : ""} was generated and auto-sent to the client with a signed pay link, per the contract's auto-send setting.`,
    },
    failed: {
      heading: `${what} could not be generated`,
      body: `The scheduled ${p.kind} invoice for ${p.contractTitle} could not be generated${p.error ? `: ${p.error}` : ""}. Fix the billing schedule or contract billing details, then use "Generate now" on the contract billing page.`,
    },
  }[p.outcome];
  const { html, text } = renderEmailLayout({
    heading: copy.heading,
    paragraphs: [copy.body],
    details: detailRows([
      ["Contract", p.contractTitle],
      ["Invoice", p.invoiceNumber],
      ["Amount", amount],
      ["Period", p.periodLabel],
      ["Due date", fmtDateLong(p.dueDate)],
    ]),
    cta: { label: "Open contract billing", path: `/contracts/${p.contractId}/billing` },
    secondaryCta: { label: "Open invoices", path: "/invoices" },
  });
  return {
    subject: `${copy.heading}: ${p.contractTitle}${p.invoiceNumber ? ` (${p.invoiceNumber})` : ""}`,
    html,
    text,
  };
}
