// lib/email/templates.ts — server-only transactional email templates.
// Adapted from SONED GROUP lib/email/templates.ts layout, rebranded
// iVIbeZ Solutions LLC (navy #0A1F44 / green #15803d, AA contrast with
// white CTA text). Every template returns subject + HTML + plain text.
// All interpolated values are escaped in HTML. No internal costs, pay
// rates, margins, or another customer's data ever goes in these emails.
// No invented certifications, ratings, or past-performance claims.

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export const EMAIL_BRAND = {
  name: "iVIbeZ Solutions LLC",
  tagline: "Property. Projects. Professional Services.",
  phone: "302-468-7119",
  email: "Contact@ivibezsolutions.com",
  area: "Maryland · Delaware · Virginia · Washington, D.C. · Pennsylvania · New Jersey",
} as const;

const NAVY = "#0a1f44";
const GREEN = "#15803d"; // white text on this = 4.6:1 (WCAG AA)
const INK = "#1a1a1a";
const MUTED = "#4b5563"; // on white = 7.5:1

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function siteBaseUrl(): string {
  const raw =
    process.env.NEXT_PUBLIC_SITE_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    "https://www.ivibezsolutions.com";
  return raw.replace(/\/+$/, "");
}

function url(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  return `${siteBaseUrl()}${path.startsWith("/") ? path : `/${path}`}`;
}

interface LayoutOptions {
  heading: string;
  preheader?: string;
  paragraphs: string[];
  details?: [string, string][];
  cta?: { label: string; path: string };
  secondaryCta?: { label: string; path: string };
}

export function renderEmailLayout(options: LayoutOptions): { html: string; text: string } {
  const { heading, preheader, paragraphs, details = [], cta, secondaryCta } = options;

  const detailRowsHtml = details
    .map(
      ([label, value]) =>
        `<tr><td style="padding:4px 16px 4px 0;color:${MUTED};font-size:14px;vertical-align:top;">${escapeHtml(label)}</td>` +
        `<td style="padding:4px 0;font-size:14px;font-weight:600;color:${INK};">${escapeHtml(value).replaceAll("\n", "<br>")}</td></tr>`,
    )
    .join("");

  const paragraphsHtml = paragraphs
    .map(
      (p) =>
        `<p style="margin:0 0 14px;font-size:15px;line-height:1.55;color:${INK};">${escapeHtml(p).replaceAll("\n", "<br>")}</p>`,
    )
    .join("");

  const ctaHtml = cta
    ? `<p style="margin:22px 0 6px;"><a href="${escapeHtml(url(cta.path))}" ` +
      `style="display:inline-block;background:${GREEN};color:#ffffff;text-decoration:none;` +
      `font-size:15px;font-weight:600;padding:13px 26px;border-radius:6px;">${escapeHtml(cta.label)}</a></p>` +
      `<p style="margin:6px 0 0;font-size:13px;color:${MUTED};">Button not working? Copy this link: ` +
      `<a href="${escapeHtml(url(cta.path))}" style="color:${NAVY};word-break:break-all;">${escapeHtml(url(cta.path))}</a></p>`
    : "";
  const secondaryCtaHtml = secondaryCta
    ? `<p style="margin:12px 0 6px;"><a href="${escapeHtml(url(secondaryCta.path))}" ` +
      `style="display:inline-block;background:#ffffff;color:${GREEN};border:1.5px solid ${GREEN};text-decoration:none;` +
      `font-size:15px;font-weight:600;padding:12px 24px;border-radius:6px;">${escapeHtml(secondaryCta.label)}</a></p>`
    : "";

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(heading)} — ${EMAIL_BRAND.name}</title></head>
<body style="margin:0;padding:0;background:#f2f4f7;font-family:Arial,Helvetica,sans-serif;">
${preheader ? `<div style="display:none;max-height:0;overflow:hidden;">${escapeHtml(preheader)}</div>` : ""}
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f2f4f7;padding:24px 12px;">
    <tr><td align="center">
      <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:8px;overflow:hidden;">
        <tr><td style="background:#ffffff;padding:20px 28px 8px;">
          <img src="${escapeHtml(url("/logo.png"))}" alt="iVIbeZ Solutions LLC" width="220" style="max-width:220px;width:100%;height:auto;display:block;" />
        </td></tr>
        <tr><td style="background:${NAVY};padding:14px 28px;">
          <div style="color:#ffffff;font-size:14px;font-weight:700;letter-spacing:0.4px;">${escapeHtml(EMAIL_BRAND.tagline)}</div>
        </td></tr>
        <tr><td style="padding:28px;">
          <h1 style="margin:0 0 16px;font-size:20px;line-height:1.3;color:${NAVY};">${escapeHtml(heading)}</h1>
          ${paragraphsHtml}
          ${details.length > 0 ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:6px 0 10px;">${detailRowsHtml}</table>` : ""}
          ${ctaHtml}
          ${secondaryCtaHtml}
        </td></tr>
        <tr><td style="padding:18px 28px;border-top:1px solid #e3e8ef;color:${MUTED};font-size:13px;line-height:1.6;">
          ${EMAIL_BRAND.name} &middot; ${escapeHtml(EMAIL_BRAND.area)}<br>
          <a href="tel:+13024687119" style="color:${NAVY};">${EMAIL_BRAND.phone}</a> &middot;
          <a href="mailto:${EMAIL_BRAND.email}" style="color:${NAVY};">${EMAIL_BRAND.email}</a>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

  const textLines = [
    EMAIL_BRAND.name,
    EMAIL_BRAND.tagline,
    "",
    heading,
    "",
    ...paragraphs.flatMap((p) => [p, ""]),
    ...details.map(([label, value]) => `${label}: ${value}`),
    ...(details.length > 0 ? [""] : []),
    ...(cta ? [`${cta.label}: ${url(cta.path)}`, ""] : []),
    ...(secondaryCta ? [`${secondaryCta.label}: ${url(secondaryCta.path)}`, ""] : []),
    "—",
    `${EMAIL_BRAND.name} · ${EMAIL_BRAND.area}`,
    `${EMAIL_BRAND.phone} · ${EMAIL_BRAND.email}`,
  ];

  return { html, text: textLines.join("\n") };
}

function greeting(name: string | null | undefined): string {
  const first = name?.trim().split(/\s+/)[0];
  return first ? `Hello ${first},` : "Hello,";
}

function money(value: number | null | undefined): string | null {
  if (value == null || Number.isNaN(value)) return null;
  return value.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

function detailRows(pairs: [string, string | null | undefined][]): [string, string][] {
  return pairs.filter((p): p is [string, string] => Boolean(p[1]?.trim()));
}

/* ---------------- Contact / website leads ---------------- */

export interface LeadParams {
  name: string;
  email: string;
  phone?: string | null;
  company?: string | null;
  service?: string | null;
  subject: string;
  message: string;
  sourcePage: string;
  savedNote?: string;
}

export function adminLeadAlertEmail(p: LeadParams): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: p.subject,
    preheader: `New website submission from ${p.name}`,
    paragraphs: [p.message, p.savedNote ?? "Saved in the dashboard Inbox and CRM. Reply to this email to reach the sender."],
    details: detailRows([
      ["Name", p.name], ["Organization", p.company], ["Email", p.email],
      ["Phone", p.phone], ["Service", p.service], ["Source page", p.sourcePage],
    ]),
    cta: { label: "Open dashboard Inbox", path: "/inbox" },
  });
  return { subject: `${p.subject} — ${p.name}`, html, text };
}

export function contactConfirmationEmail(p: { name: string; service?: string | null }): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: "We received your message",
    paragraphs: [
      greeting(p.name),
      `Thank you for contacting ${EMAIL_BRAND.name}. We received your message${p.service ? ` about ${p.service}` : ""} and will reply shortly.`,
      `For anything urgent, call ${EMAIL_BRAND.phone} or email ${EMAIL_BRAND.email}.`,
    ],
    cta: { label: "Request a service", path: "/request-service" },
  });
  return { subject: `We received your message — ${EMAIL_BRAND.name}`, html, text };
}

export function serviceRequestConfirmationEmail(p: {
  name: string; service?: string | null; tracking?: string | null;
  /** Signed access link (/access/<token>, migration 0020). Bearer
   *  secret: callers must pass the raw token in redactValues so the
   *  Email Log copy is scrubbed. Without it the CTAs fall back to
   *  create-account / portal login. */
  accessUrl?: string | null;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: "Service request received",
    paragraphs: [
      greeting(p.name),
      `Thank you — your service request${p.service ? ` for ${p.service}` : ""} has been received. Our team will review it and follow up with next steps.`,
      p.accessUrl
        ? "Use the secure link below to track or update your request — no account needed. The link expires, so please use the most recent email from us. If you create an account with this email address, this request will also appear in your client portal."
        : "You do not need an account for this request. If you create one with this email address, you can track your requests in the client portal.",
      `Questions in the meantime? Call ${EMAIL_BRAND.phone}.`,
    ],
    details: detailRows([["Tracking reference", p.tracking], ["Service", p.service]]),
    cta: p.accessUrl
      ? { label: "Track or update your request", path: p.accessUrl }
      : { label: "Create an account to track", path: "/signup" },
    secondaryCta: p.accessUrl
      ? { label: "Create an account", path: "/signup" }
      : { label: "Client portal login", path: "/login?returnTo=/client" },
  });
  return { subject: `Service request received${p.tracking ? ` (${p.tracking})` : ""} — ${EMAIL_BRAND.name}`, html, text };
}

export function sellerLeadConfirmationEmail(p: { name: string; property?: string | null }): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: "We received your property information",
    paragraphs: [
      greeting(p.name),
      "Thank you for telling us about your property. We will review the details and follow up about a fair, no-obligation cash offer. There is no cost and no obligation to accept.",
      `Prefer to talk now? Call ${EMAIL_BRAND.phone}.`,
    ],
    details: detailRows([["Property", p.property]]),
  });
  return { subject: `We received your property information — ${EMAIL_BRAND.name}`, html, text };
}

export function contractorApplicationConfirmationEmail(p: { name: string; trade?: string | null }): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: "Contractor application received",
    paragraphs: [
      greeting(p.name),
      `Thank you for applying to work with ${EMAIL_BRAND.name}${p.trade ? ` (${p.trade})` : ""}. We will review your application and contact you about next steps, which may include documents such as a W-9, insurance, and licenses where required.`,
      `Questions? Email ${EMAIL_BRAND.email} or call ${EMAIL_BRAND.phone}.`,
    ],
    details: detailRows([["Trade / service", p.trade]]),
  });
  return { subject: `Contractor application received — ${EMAIL_BRAND.name}`, html, text };
}

/* ---------------- Invites / membership ---------------- */

export function teamInviteEmail(p: {
  inviteUrl: string;
  orgName?: string | null;
  role?: string | null;
  inviterName?: string | null;
  inviteeName?: string | null;
  kind?: "team" | "contractor" | "client";
  expiresDays?: number;
}): RenderedEmail {
  const what =
    p.kind === "contractor" ? "contractor portal" :
    p.kind === "client" ? "client portal" : "team workspace";
  const { html, text } = renderEmailLayout({
    heading: "You're invited to iVIbeZ Solutions",
    paragraphs: [
      greeting(p.inviteeName),
      `${p.inviterName ? `${p.inviterName} has` : "You have been"} invited you to join ${p.orgName ?? EMAIL_BRAND.name} on the iVIbeZ ${what}${p.role ? ` as ${p.role}` : ""}.`,
      `This invitation link expires in ${p.expiresDays ?? 7} days. If you were not expecting this invitation, you can ignore this email.`,
    ],
    details: detailRows([["Organization", p.orgName], ["Role", p.role]]),
    cta: { label: "Accept invitation", path: p.inviteUrl },
  });
  return { subject: `You're invited to join ${p.orgName ?? EMAIL_BRAND.name}`, html, text };
}

/**
 * Signup email-verification message (M3). The link is the Supabase
 * action_link from auth.admin.generateLink({ type: "signup" }); it is
 * a bearer secret — callers must pass it in redactValues so the stored
 * Email Log copy is scrubbed (lib/email/send.ts).
 */
export function verifyEmailEmail(p: {
  verifyUrl: string;
  name?: string | null;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: "Confirm your iVIbeZ Solutions account",
    paragraphs: [
      greeting(p.name),
      `Thank you for creating an account with ${EMAIL_BRAND.name}. Confirm this email address to activate your account — you will not be able to sign in until you do.`,
      "If you did not create this account, you can ignore this email.",
    ],
    cta: { label: "Confirm my email", path: p.verifyUrl },
  });
  return { subject: `Confirm your ${EMAIL_BRAND.name} account`, html, text };
}

export function membershipRequestAdminEmail(p: {
  requesterName: string; requesterEmail?: string | null; orgName?: string | null;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: "New membership request",
    paragraphs: [
      `${p.requesterName} requested to join ${p.orgName ?? "your organization"}.`,
      "Review and approve or decline the request in your dashboard. Only organization owners and admins can approve members.",
    ],
    details: detailRows([["Requester", p.requesterName], ["Email", p.requesterEmail], ["Organization", p.orgName]]),
    cta: { label: "Review membership requests", path: "/dashboard/membership-requests" },
  });
  return { subject: `New membership request — ${p.requesterName}`, html, text };
}

export function membershipApprovedEmail(p: { name?: string | null; orgName?: string | null }): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: "Your membership was approved",
    paragraphs: [
      greeting(p.name),
      `Welcome — your request to join ${p.orgName ?? EMAIL_BRAND.name} was approved. Sign in to access your workspace.`,
    ],
    cta: { label: "Sign in", path: "/login" },
  });
  return { subject: `Welcome to ${p.orgName ?? EMAIL_BRAND.name} — membership approved`, html, text };
}

export function welcomeEmail(p: { name?: string | null }): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: "Welcome to iVIbeZ Solutions",
    paragraphs: [
      greeting(p.name),
      "Your account is ready. From your portal you can request services, track requests, and message our team.",
      `Need help? Call ${EMAIL_BRAND.phone} or email ${EMAIL_BRAND.email}.`,
    ],
    cta: { label: "Go to your portal", path: "/login" },
    secondaryCta: { label: "Request a service", path: "/request-service" },
  });
  return { subject: `Welcome to ${EMAIL_BRAND.name}`, html, text };
}

/* ---------------- Proposals / contracts ---------------- */

export function proposalUpdateEmail(p: {
  name?: string | null; title: string; status: string;
  agency?: string | null; solicitation?: string | null; dueDate?: string | null;
  /** Signed access link (/access/<token>, migration 0020). Bearer
   *  secret: callers must pass the raw token in redactValues. */
  accessUrl?: string | null;
  /** True when the recipient is the client (not internal staff):
   *  client-facing copy + approve CTA, and internal-only details
   *  (pipeline status, submission due date) are left out. */
  clientFacing?: boolean;
}): RenderedEmail {
  if (p.clientFacing) {
    const { html, text } = renderEmailLayout({
      heading: "Proposal ready for your review",
      paragraphs: [
        greeting(p.name),
        `We have shared the proposal "${p.title}" with you. ${p.accessUrl ? "Use the secure link below to view it and approve it or respond — no account needed. The link expires, so please use the most recent email from us." : "Sign in to view it and approve it or respond."}`,
        `Questions? Contact ${EMAIL_BRAND.email} or ${EMAIL_BRAND.phone}.`,
      ],
      details: detailRows([
        ["Proposal", p.title], ["Solicitation", p.solicitation],
      ]),
      cta: { label: "View and approve proposal", path: p.accessUrl ?? "/login?returnTo=/client" },
      ...(p.accessUrl
        ? { secondaryCta: { label: "Create an account", path: "/signup" } }
        : {}),
    });
    return { subject: `Proposal ready for your review: ${p.title}`, html, text };
  }
  const { html, text } = renderEmailLayout({
    heading: `Proposal update: ${p.status}`,
    paragraphs: [
      greeting(p.name),
      `The proposal "${p.title}" is now marked ${p.status}. Open the proposal tracker for details and next steps.`,
    ],
    details: detailRows([
      ["Proposal", p.title], ["Status", p.status], ["Agency / client", p.agency],
      ["Solicitation", p.solicitation], ["Due date", p.dueDate],
    ]),
    cta: p.accessUrl
      ? { label: "View and approve proposal", path: p.accessUrl }
      : { label: "Open proposal tracker", path: "/proposals" },
  });
  return { subject: `Proposal ${p.status}: ${p.title}`, html, text };
}

export function contractUpdateEmail(p: {
  name?: string | null; title: string; status: string; reference?: string | null;
  /** Signed access link (/access/<token>, migration 0020). Bearer
   *  secret: callers must pass the raw token in redactValues. Without
   *  it the CTA falls back to the client-portal login. */
  accessUrl?: string | null;
  /** Approval is being asked of the recipient on the access page. */
  actionNeeded?: boolean;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: `Contract update: ${p.status}`,
    paragraphs: [
      greeting(p.name),
      p.accessUrl
        ? `Contract "${p.title}" is now ${p.status}. Use the secure link below to view the contract and its documents — no login needed. The link expires, so please use the most recent email from us.${p.actionNeeded ? " Your approval is requested: you can approve or respond from that page." : " If approval is requested there, you can approve or respond from that page."}`
        : `Contract "${p.title}" is now ${p.status}. Sign in to view the contract, documents, and any actions needed from you.`,
      `Questions? Contact ${EMAIL_BRAND.email} or ${EMAIL_BRAND.phone}.`,
    ],
    details: detailRows([["Contract", p.title], ["Status", p.status], ["Reference", p.reference]]),
    cta: { label: "View contract", path: p.accessUrl ?? "/login?returnTo=/client" },
    ...(p.accessUrl
      ? { secondaryCta: { label: "Create an account", path: "/signup" } }
      : {}),
  });
  return { subject: `Contract ${p.status}: ${p.title}`, html, text };
}

/**
 * A document shared with a client (client_documents, migration 0020
 * client_email). accessUrl is the signed /access/<token> link — a
 * bearer secret, so callers must pass the raw token in redactValues.
 */
export function documentSharedEmail(p: {
  name?: string | null; title: string; accessUrl: string;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: "A document was shared with you",
    paragraphs: [
      greeting(p.name),
      `${EMAIL_BRAND.name} shared the document "${p.title}" with you. Use the secure link below to view it — no account needed. The link expires, so please use the most recent email from us.`,
      "If you were not expecting this document, you can ignore this email.",
      `Questions? Contact ${EMAIL_BRAND.email} or ${EMAIL_BRAND.phone}.`,
    ],
    details: detailRows([["Document", p.title]]),
    cta: { label: "View document", path: p.accessUrl },
    secondaryCta: { label: "Create an account", path: "/signup" },
  });
  return { subject: `Document shared with you: ${p.title} — ${EMAIL_BRAND.name}`, html, text };
}

/* ---------------- Invoices / payments ---------------- */

export function invoiceSentEmail(p: {
  name?: string | null; invoiceNumber: string; amount?: number | null; dueDate?: string | null;
  /** Signed pay link (migration 0017). Bearer secret: callers must pass
   *  the raw token in redactValues so the Email Log copy is scrubbed.
   *  Without it the CTA falls back to the client-portal login. */
  payUrl?: string | null;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: `Invoice ${p.invoiceNumber}`,
    paragraphs: [
      greeting(p.name),
      `Your invoice ${p.invoiceNumber} from ${EMAIL_BRAND.name} is ready${p.dueDate ? ` and due ${p.dueDate}` : ""}. ${p.payUrl ? "Use the secure link below to view and pay it — no account needed. The link expires, so please use the most recent email from us." : "Sign in to view and pay it in your portal."}`,
      `Questions about this invoice? Email ${EMAIL_BRAND.email} or call ${EMAIL_BRAND.phone}.`,
    ],
    details: detailRows([
      ["Invoice", p.invoiceNumber], ["Amount due", money(p.amount)], ["Due date", p.dueDate],
    ]),
    cta: { label: "View and pay invoice", path: p.payUrl ?? "/login?returnTo=/client" },
  });
  return { subject: `Invoice ${p.invoiceNumber} from ${EMAIL_BRAND.name}`, html, text };
}

export function invoiceReminderEmail(p: {
  name?: string | null; invoiceNumber: string; amount?: number | null; dueDate?: string | null;
  /** Signed pay link; see invoiceSentEmail. Rotated on every reminder. */
  payUrl?: string | null;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: `Reminder: invoice ${p.invoiceNumber}`,
    paragraphs: [
      greeting(p.name),
      `A friendly reminder that invoice ${p.invoiceNumber}${p.dueDate ? ` was due ${p.dueDate}` : " is outstanding"}. If you have already paid, thank you — please disregard this note.`,
      ...(p.payUrl ? ["Use the secure link below to view and pay it — no account needed. This link replaces any earlier one."] : []),
      `Need help or a copy? Email ${EMAIL_BRAND.email} or call ${EMAIL_BRAND.phone}.`,
    ],
    details: detailRows([
      ["Invoice", p.invoiceNumber], ["Amount due", money(p.amount)], ["Due date", p.dueDate],
    ]),
    cta: { label: "View and pay invoice", path: p.payUrl ?? "/login?returnTo=/client" },
  });
  return { subject: `Reminder: invoice ${p.invoiceNumber} — ${EMAIL_BRAND.name}`, html, text };
}

export function paymentReceivedEmail(p: {
  name?: string | null; invoiceNumber?: string | null; amount?: number | null;
  /** Remaining balance after this payment (0 = paid in full). */
  balanceDue?: number | null;
  /** Signed invoice link (migration 0017 pay page, rotated for this
   *  receipt). Bearer secret: callers must pass the raw token in
   *  redactValues. Without it the CTA falls back to portal login. */
  receiptUrl?: string | null;
}): RenderedEmail {
  const hasBalance = p.balanceDue != null && p.balanceDue > 0;
  const { html, text } = renderEmailLayout({
    heading: "Payment received — thank you",
    paragraphs: [
      greeting(p.name),
      `We received your payment${p.invoiceNumber ? ` for invoice ${p.invoiceNumber}` : ""}. Thank you for your business.`,
      hasBalance
        ? `A balance of ${money(p.balanceDue)} remains on this invoice.${p.receiptUrl ? " Use the secure link below to view the invoice and pay the remaining balance — no account needed." : ""}`
        : `This invoice is now paid in full. Keep this email for your records.${p.receiptUrl ? " Use the secure link below to view the invoice / receipt — no account needed." : ""}`,
    ],
    details: detailRows([
      ["Invoice", p.invoiceNumber], ["Amount paid", money(p.amount)],
      ["Balance remaining", p.balanceDue != null ? money(p.balanceDue) : null],
    ]),
    cta: p.receiptUrl
      ? { label: "View invoice / receipt", path: p.receiptUrl }
      : { label: "View billing", path: "/login?returnTo=/client" },
    ...(p.receiptUrl
      ? { secondaryCta: { label: "Create an account", path: "/signup" } }
      : {}),
  });
  return { subject: `Payment received${p.invoiceNumber ? ` — invoice ${p.invoiceNumber}` : ""} — ${EMAIL_BRAND.name}`, html, text };
}

/**
 * Internal alert: an invoice payment landed. Goes to org owner/admins +
 * the assigned manager (lib/invoices/email.ts resolves recipients);
 * never to the client — the client gets paymentReceivedEmail instead.
 */
export function paymentReceivedAdminEmail(p: {
  invoiceNumber?: string | null;
  clientName?: string | null;
  clientEmail?: string | null;
  amount?: number | null;
  /** Remaining balance after this payment (0 = paid in full). */
  balanceDue?: number | null;
  method?: string | null;
}): RenderedEmail {
  const paidInFull = p.balanceDue != null && p.balanceDue <= 0;
  const { html, text } = renderEmailLayout({
    heading: `Payment received${p.invoiceNumber ? ` — invoice ${p.invoiceNumber}` : ""}`,
    paragraphs: [
      `A payment of ${money(p.amount) ?? "an amount"} was received${p.invoiceNumber ? ` for invoice ${p.invoiceNumber}` : ""}${p.clientName ? ` from ${p.clientName}` : ""}.`,
      paidInFull
        ? "The invoice is now paid in full."
        : p.balanceDue != null
          ? `A balance of ${money(p.balanceDue)} remains on this invoice.`
          : "Open Invoices in the portal to see the updated balance.",
      "The client has been emailed a receipt. This is the internal copy.",
    ],
    details: detailRows([
      ["Invoice", p.invoiceNumber],
      ["Client", p.clientName],
      ["Client email", p.clientEmail],
      ["Amount paid", money(p.amount)],
      ["Balance remaining", p.balanceDue != null ? money(p.balanceDue) : null],
      ["Method", p.method],
    ]),
    cta: { label: "Open invoices", path: "/login?returnTo=/invoices" },
  });
  return {
    subject: `Payment received: ${money(p.amount) ?? ""}${p.invoiceNumber ? ` — invoice ${p.invoiceNumber}` : ""}`.trim(),
    html,
    text,
  };
}

/* ---------------- Timesheet / expenses ---------------- */

export function timesheetDecisionEmail(p: {
  name?: string | null; weekLabel: string; decision: "approved" | "rejected";
  hours?: number | null; note?: string | null;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: `Timesheet ${p.decision}`,
    paragraphs: [
      greeting(p.name),
      `Your timesheet for ${p.weekLabel} was ${p.decision}.${p.note ? ` Note: ${p.note}` : ""}`,
      p.decision === "rejected"
        ? "Please review, correct if needed, and resubmit in your portal."
        : "No action is needed. Pay details are in your portal.",
    ],
    details: detailRows([
      ["Week", p.weekLabel], ["Decision", p.decision],
      ["Hours", p.hours != null ? String(p.hours) : null],
    ]),
    cta: { label: "Open my work", path: "/login?returnTo=/my-work" },
  });
  return { subject: `Timesheet ${p.decision} — ${p.weekLabel}`, html, text };
}

export function expenseDecisionEmail(p: {
  name?: string | null; description: string; decision: "approved" | "rejected" | "reimbursed";
  amount?: number | null; note?: string | null;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: `Expense ${p.decision}`,
    paragraphs: [
      greeting(p.name),
      `Your expense "${p.description}" was ${p.decision}.${p.note ? ` Note: ${p.note}` : ""}`,
    ],
    details: detailRows([
      ["Expense", p.description], ["Decision", p.decision], ["Amount", money(p.amount)],
    ]),
    cta: { label: "Open my work", path: "/login?returnTo=/my-work" },
  });
  return { subject: `Expense ${p.decision}: ${p.description}`, html, text };
}

/* ---------------- Contractor documents + agreement (0021) ----------------
   Document contents (W-9 TIN, insurance details) NEVER go in email —
   only the type, title, expiry and review outcome, with a portal link. */

export function contractorDocumentUploadedAdminEmail(p: {
  contractorName: string; docTypeLabel: string; title: string;
  expiryDate?: string | null; contractorId: string;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: "Contractor document awaiting review",
    paragraphs: [
      `${p.contractorName} uploaded a document for review. Open the contractor record to preview the file and approve or reject it.`,
    ],
    details: detailRows([
      ["Contractor", p.contractorName],
      ["Document", `${p.docTypeLabel}: ${p.title}`],
      ["Expiry", p.expiryDate ?? null],
    ]),
    cta: { label: "Review document", path: `/login?returnTo=/contractors/${p.contractorId}` },
  });
  return { subject: `Document to review: ${p.docTypeLabel} — ${p.contractorName}`, html, text };
}

export function contractorDocumentReceivedEmail(p: {
  name?: string | null; docTypeLabel: string; title: string;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: "Document received",
    paragraphs: [
      greeting(p.name),
      `We received your ${p.docTypeLabel.toLowerCase()} ("${p.title}"). It is now pending review — we will email you when it is approved or if anything else is needed. You can see its status any time in your contractor portal.`,
    ],
    details: detailRows([["Document", `${p.docTypeLabel}: ${p.title}`], ["Status", "Pending review"]]),
    cta: { label: "Open contractor portal", path: "/login?returnTo=/contractor" },
  });
  return { subject: `Received: ${p.docTypeLabel} pending review`, html, text };
}

export function contractorDocumentDecisionEmail(p: {
  name?: string | null; docTypeLabel: string; title: string;
  decision: "approved" | "rejected"; note?: string | null;
  expiryDate?: string | null;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: `Document ${p.decision}`,
    paragraphs: [
      greeting(p.name),
      p.decision === "approved"
        ? `Your ${p.docTypeLabel.toLowerCase()} ("${p.title}") was approved and is now on file.`
        : `Your ${p.docTypeLabel.toLowerCase()} ("${p.title}") could not be approved.${p.note ? ` Reason: ${p.note}` : ""} Please upload a corrected copy in your contractor portal.`,
    ],
    details: detailRows([
      ["Document", `${p.docTypeLabel}: ${p.title}`],
      ["Decision", p.decision],
      ["Expiry", p.expiryDate ?? null],
      ["Note", p.note ?? null],
    ]),
    cta: { label: "Open contractor portal", path: "/login?returnTo=/contractor" },
  });
  return { subject: `Document ${p.decision}: ${p.docTypeLabel}`, html, text };
}

export function contractorAgreementSentEmail(p: {
  name?: string | null; title: string; signUrl: string; expiresAt?: string | null;
  primeSignerName?: string | null; primeSignedAt?: string | null;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: "Please countersign your subcontractor agreement",
    paragraphs: [
      greeting(p.name),
      p.primeSignerName
        ? `${p.primeSignerName} has already signed the ${p.title} for iVIbeZ Solutions LLC${p.primeSignedAt ? ` on ${new Date(p.primeSignedAt).toLocaleDateString("en-US")}` : ""}. Please review it and countersign electronically — the secure link below opens the full agreement with our signature on it. Type your full legal name to countersign. A PDF copy is attached.`
        : `iVIbeZ Solutions has sent you the ${p.title} to review and sign electronically. The secure link below opens the full agreement. Type your full legal name to sign.`,
      p.expiresAt
        ? `This link expires on ${new Date(p.expiresAt).toLocaleDateString("en-US")}. If it expires, contact us and we will send a new one.`
        : "If the link stops working, contact us and we will send a new one.",
    ],
    details: detailRows([["Agreement", p.title], ["Signed by iVIbeZ", p.primeSignerName ?? null]]),
    cta: { label: "Review and countersign agreement", path: p.signUrl },
  });
  return { subject: `Action needed: countersign your ${p.title}`, html, text };
}

export function contractorAgreementSignedAdminEmail(p: {
  contractorName: string; title: string; signerName: string;
  signedAt: string; contractorId: string;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: "Subcontractor agreement signed",
    paragraphs: [
      `${p.signerName} signed the ${p.title} for ${p.contractorName}. Both signatures are recorded and the final fully-signed PDF is filed in the contractor portal Documents and tracked on the contractor profile.`,
    ],
    details: detailRows([
      ["Contractor", p.contractorName],
      ["Agreement", p.title],
      ["Signed by", p.signerName],
      ["Signed at", new Date(p.signedAt).toLocaleString("en-US")],
    ]),
    cta: { label: "Open contractor record", path: `/login?returnTo=/contractors/${p.contractorId}` },
  });
  return { subject: `Agreement signed: ${p.contractorName}`, html, text };
}

export function contractorAgreementSignedEmail(p: {
  name?: string | null; title: string; signerName: string; signedAt: string;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: "Agreement signed — thank you",
    paragraphs: [
      greeting(p.name),
      `Your fully signed ${p.title} is on file with iVIbeZ Solutions. The final copy is attached and also saved in your contractor portal under Documents, where you can preview or download it any time. Next, make sure your W-9, insurance certificate and any required license are uploaded there so we can mark your onboarding complete.`,
    ],
    details: detailRows([
      ["Agreement", p.title],
      ["Signed by", p.signerName],
      ["Signed at", new Date(p.signedAt).toLocaleString("en-US")],
    ]),
    cta: { label: "Open contractor portal", path: "/login?returnTo=/contractor" },
  });
  return { subject: `Signed: ${p.title}`, html, text };
}

export function contractorAgreementDeclinedAdminEmail(p: {
  contractorName: string; title: string; note?: string | null; contractorId: string;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: "Subcontractor agreement declined",
    paragraphs: [
      `${p.contractorName} declined the ${p.title}.${p.note ? ` Their note: ${p.note}` : ""} Follow up before assigning work.`,
    ],
    details: detailRows([["Contractor", p.contractorName], ["Agreement", p.title], ["Note", p.note ?? null]]),
    cta: { label: "Open contractor record", path: `/login?returnTo=/contractors/${p.contractorId}` },
  });
  return { subject: `Agreement declined: ${p.contractorName}`, html, text };
}

/* ---------------- Contract progress + scope changes (0025) ----------------
   Progress mail never carries the contract amount: an update carries
   its summary / percent complete, and a scope change carries only its
   own price/time impact (the change being decided, not the contract
   total). Internal labor detail (hours, crew count) stays out of the
   client copy. */

function signedMoney(value: number | null | undefined): string | null {
  const formatted = money(value);
  if (!formatted) return null;
  return value != null && value > 0 ? `+${formatted}` : formatted;
}

function signedDays(value: number | null | undefined): string | null {
  if (value == null || Number.isNaN(value)) return null;
  if (value === 0) return "No schedule change";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value} day${Math.abs(value) === 1 ? "" : "s"}`;
}

function percentLabel(value: number | null | undefined): string | null {
  if (value == null || Number.isNaN(value)) return null;
  return `${Math.min(100, Math.max(0, Math.round(value)))}% complete`;
}

/** Internal alert: a progress update was posted on a contract. */
export function contractProgressAdminEmail(p: {
  name?: string | null;
  contractTitle: string;
  contractId?: string | null;
  reference?: string | null;
  summary?: string | null;
  percentComplete?: number | null;
  authorName?: string | null;
  updateDate?: string | null;
  issues?: string | null;
  nextSteps?: string | null;
  clientVisible?: boolean | null;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: "Contract progress update",
    paragraphs: [
      greeting(p.name),
      `${p.authorName ? `${p.authorName} posted` : "A new"} progress update on contract "${p.contractTitle}".`,
      ...(p.summary ? [p.summary] : []),
      p.clientVisible
        ? "This update is marked client-visible, so the client copy has been sent with a secure link to view it."
        : "This update is internal only and was not sent to the client.",
    ],
    details: detailRows([
      ["Contract", p.contractTitle],
      ["Reference", p.reference],
      ["Progress", percentLabel(p.percentComplete)],
      ["Update date", p.updateDate],
      ["Posted by", p.authorName],
      ["Issues", p.issues],
      ["Next steps", p.nextSteps],
      ["Client-visible", p.clientVisible ? "Yes" : "No"],
    ]),
    cta: {
      label: "Open contract",
      path: p.contractId
        ? `/login?returnTo=/contracts/${p.contractId}`
        : "/login?returnTo=/contracts",
    },
  });
  return { subject: `Progress update: ${p.contractTitle}`, html, text };
}

/**
 * Client copy of a client-visible progress update, or of an approved
 * scope change (kind: "scope_approved"). accessUrl is the signed
 * /access/<token> link — a bearer secret, so callers must pass the raw
 * token in redactValues. Without it the CTA falls back to portal login.
 */
export function contractProgressClientEmail(p: {
  name?: string | null;
  contractTitle: string;
  reference?: string | null;
  summary?: string | null;
  percentComplete?: number | null;
  updateDate?: string | null;
  nextSteps?: string | null;
  accessUrl?: string | null;
  kind?: "update" | "scope_approved";
  scopeChangeTitle?: string | null;
  priceImpact?: number | null;
  timeImpactDays?: number | null;
}): RenderedEmail {
  const scopeApproved = p.kind === "scope_approved";
  const { html, text } = renderEmailLayout({
    heading: scopeApproved
      ? "Approved change to your contract"
      : "Progress update on your contract",
    paragraphs: [
      greeting(p.name),
      scopeApproved
        ? `A change to contract "${p.contractTitle}" has been approved${p.scopeChangeTitle ? `: ${p.scopeChangeTitle}` : ""}. The price and schedule impact of this change is below.`
        : `Here is the latest progress update on contract "${p.contractTitle}".`,
      ...(!scopeApproved && p.summary ? [p.summary] : []),
      p.accessUrl
        ? "Use the secure link below to see the full progress, photos, and milestones — no account needed. The link expires, so please use the most recent email from us."
        : "Sign in to your client portal to see the full progress, photos, and milestones.",
      `Questions? Contact ${EMAIL_BRAND.email} or ${EMAIL_BRAND.phone}.`,
    ],
    details: detailRows([
      ["Contract", p.contractTitle],
      ["Reference", p.reference],
      ...(scopeApproved
        ? ([
            ["Approved change", p.scopeChangeTitle],
            ["Price impact of this change", signedMoney(p.priceImpact)],
            ["Schedule impact", signedDays(p.timeImpactDays)],
          ] as [string, string | null][])
        : ([
            ["Progress", percentLabel(p.percentComplete)],
            ["Update date", p.updateDate],
            ["Next steps", p.nextSteps],
          ] as [string, string | null][])),
    ]),
    cta: { label: "View contract progress", path: p.accessUrl ?? "/login?returnTo=/client" },
    ...(p.accessUrl
      ? { secondaryCta: { label: "Create an account", path: "/signup" } }
      : {}),
  });
  return {
    subject: scopeApproved
      ? `Approved contract change: ${p.contractTitle}`
      : `Progress update: ${p.contractTitle}`,
    html,
    text,
  };
}

/** Internal alert: a scope change was requested and needs a decision. */
export function scopeChangeAdminEmail(p: {
  name?: string | null;
  contractTitle: string;
  contractId?: string | null;
  reference?: string | null;
  title: string;
  description?: string | null;
  reason?: string | null;
  priceImpact?: number | null;
  timeImpactDays?: number | null;
  requestedByName?: string | null;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: "Scope change requested",
    paragraphs: [
      greeting(p.name),
      `${p.requestedByName ? `${p.requestedByName} requested` : "A scope change was requested for"} contract "${p.contractTitle}": ${p.title}. It needs an approve / reject decision in the portal.`,
      ...(p.description ? [p.description] : []),
    ],
    details: detailRows([
      ["Contract", p.contractTitle],
      ["Reference", p.reference],
      ["Requested change", p.title],
      ["Reason", p.reason],
      ["Price impact", signedMoney(p.priceImpact)],
      ["Schedule impact", signedDays(p.timeImpactDays)],
      ["Requested by", p.requestedByName],
    ]),
    cta: {
      label: "Review scope change",
      path: p.contractId
        ? `/login?returnTo=/contracts/${p.contractId}`
        : "/login?returnTo=/contracts",
    },
  });
  return { subject: `Scope change requested: ${p.title} — ${p.contractTitle}`, html, text };
}

/** Contractor copy: their scope-change request was decided. */
export function scopeChangeDecisionEmail(p: {
  name?: string | null;
  contractTitle: string;
  reference?: string | null;
  title: string;
  decision: "approved" | "rejected";
  description?: string | null;
  priceImpact?: number | null;
  timeImpactDays?: number | null;
  decisionNote?: string | null;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: `Scope change ${p.decision}`,
    paragraphs: [
      greeting(p.name),
      `Your scope-change request "${p.title}" on contract "${p.contractTitle}" was ${p.decision}.${p.decisionNote ? ` Note: ${p.decisionNote}` : ""}`,
      p.decision === "approved"
        ? "Please proceed on the approved basis and keep posting progress updates in your contractor portal."
        : "Please continue on the current contract scope. Contact us if you need to discuss a revised request.",
    ],
    details: detailRows([
      ["Contract", p.contractTitle],
      ["Reference", p.reference],
      ["Requested change", p.title],
      ["Decision", p.decision],
      ["Price impact", signedMoney(p.priceImpact)],
      ["Schedule impact", signedDays(p.timeImpactDays)],
      ["Decision note", p.decisionNote],
    ]),
    cta: { label: "Open contractor portal", path: "/login?returnTo=/contractor" },
  });
  return {
    subject: `Scope change ${p.decision}: ${p.title} — ${p.contractTitle}`,
    html,
    text,
  };
}

/* ---------------- Auth / record updates (0029 links audit) ---------------- */

/** Password reset via Resend (logged, scrubbed) instead of Supabase Auth mail. */
export function passwordResetEmail(p: { resetUrl: string; name?: string | null }): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: "Reset your password",
    paragraphs: [
      greeting(p.name),
      `We received a request to reset the password for your ${EMAIL_BRAND.name} account. Use the secure link below to choose a new password.`,
      "If you did not request this, you can ignore this email — your password will not change.",
    ],
    cta: { label: "Reset my password", path: p.resetUrl },
  });
  return { subject: `Reset your ${EMAIL_BRAND.name} password`, html, text };
}

/** Service-request status change -> requester, with signed tracking link. */
export function serviceRequestUpdateEmail(p: {
  name?: string | null; title: string; status: string;
  tracking?: string | null; accessUrl?: string | null;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: `Service request ${p.status}`,
    paragraphs: [
      greeting(p.name),
      `Your service request "${p.title}" is now: ${p.status}.`,
      p.accessUrl
        ? "Use the secure link below to view or update your request — no account needed. If you sign in with this email address, it is also in your client portal."
        : "Sign in with this email address to view it in your client portal.",
    ],
    details: detailRows([["Request", p.title], ["Tracking reference", p.tracking], ["Status", p.status]]),
    cta: p.accessUrl
      ? { label: "View your request", path: p.accessUrl }
      : { label: "Client portal login", path: "/login?returnTo=/client" },
  });
  return { subject: `Service request ${p.status}: ${p.title}`, html, text };
}

/** Client acted via signed link (message/approve/decline/cancel) -> staff. */
export function clientActionAdminEmail(p: {
  actionLabel: string; recordLabel: string; clientEmail: string;
  message?: string | null; dashboardPath: string;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: p.actionLabel,
    paragraphs: [
      `${p.clientEmail} ${p.actionLabel.toLowerCase()} for "${p.recordLabel}" via their secure client link.`,
      ...(p.message ? [`Their message: ${p.message}`] : []),
      "It is saved on the record and in the dashboard Inbox.",
    ],
    details: detailRows([["Record", p.recordLabel], ["Client", p.clientEmail]]),
    cta: { label: "Open in dashboard", path: p.dashboardPath },
  });
  return { subject: `${p.actionLabel}: ${p.recordLabel}`, html, text };
}

/** Staff reply to an inbox message, sent + logged from the dashboard. */
export function inboxReplyEmail(p: {
  name?: string | null; subject?: string | null; body: string;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: p.subject ? `Re: ${p.subject}` : "Reply from iVIbeZ Solutions",
    paragraphs: [greeting(p.name), p.body, `Questions? Reply to this email or call ${EMAIL_BRAND.phone}.`],
  });
  return {
    subject: p.subject ? `Re: ${p.subject} — ${EMAIL_BRAND.name}` : `Reply from ${EMAIL_BRAND.name}`,
    html, text,
  };
}
