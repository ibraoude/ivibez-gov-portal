// lib/quotes/email.ts — server-only client quote email (migration
// 0032). The quote amount is the CLIENT price only: contractor cost,
// contract amount/budget and profit/margin never appear here (or on
// the /quote/<token> page the button opens).
import {
  EMAIL_BRAND,
  renderEmailLayout,
  type RenderedEmail,
} from "@/lib/email/templates";

function greeting(name: string | null | undefined): string {
  const first = name?.trim().split(/\s+/)[0];
  return first ? `Hello ${first},` : "Hello,";
}

function money(value: number | string | null | undefined): string | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

function dateLabel(value: string | null | undefined): string | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-US", {
    year: "numeric", month: "long", day: "numeric", timeZone: "UTC",
  });
}

export interface QuoteEmailParams {
  name?: string | null;
  quoteNumber?: string | null;
  title?: string | null;
  scope?: string | null;
  /** Client price (client_quotes.amount) — never contractor cost. */
  amount?: number | string | null;
  validUntil?: string | null;
  /** Signed link (/quote/<token>). Bearer secret: callers must pass
   *  the raw token in redactValues so the Email Log copy is scrubbed. */
  quoteUrl: string;
}

/** Quote ready for client review: approve/decline with no account. */
export function clientQuoteEmail(p: QuoteEmailParams): RenderedEmail {
  const amount = money(p.amount);
  const validUntil = dateLabel(p.validUntil);
  const details: [string, string][] = [];
  if (p.quoteNumber) details.push(["Quote", p.quoteNumber]);
  if (p.title) details.push(["Service", p.title]);
  if (amount) details.push(["Quote amount", amount]);
  if (validUntil) details.push(["Valid until", validUntil]);
  const { html, text } = renderEmailLayout({
    heading: "Your quote is ready",
    preheader: amount
      ? `Quote${p.quoteNumber ? ` ${p.quoteNumber}` : ""} — ${amount}. Review, approve or decline online.`
      : "Review, approve or decline your quote online.",
    paragraphs: [
      greeting(p.name),
      `Thank you for considering ${EMAIL_BRAND.name}. Your quote${p.title ? ` for ${p.title}` : ""} is ready to review.`,
      ...(p.scope?.trim() ? [`Scope: ${p.scope.trim()}`] : []),
      "A branded PDF copy of this quote is attached for your records. Use the secure link below to preview it and approve or decline it — no account needed. Please use the most recent email from us, as the link expires and a newer quote email replaces the previous link.",
      "If you create an account with this email address, this quote will also appear in your client portal.",
      `Questions before you decide? Reply to this email, call ${EMAIL_BRAND.phone}, or email ${EMAIL_BRAND.email}.`,
    ],
    details,
    cta: { label: "Review and respond to your quote", path: p.quoteUrl },
    secondaryCta: { label: "Create an account", path: "/signup" },
  });
  return {
    subject: `Your quote${p.quoteNumber ? ` ${p.quoteNumber}` : ""}${amount ? ` — ${amount}` : ""} — ${EMAIL_BRAND.name}`,
    html,
    text,
  };
}
