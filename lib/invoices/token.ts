// lib/invoices/token.ts — server-only signed-link tokens for invoices
// (migration 0017). Same pattern as lib/invitations/token.ts: the raw
// token (32 random bytes, hex) exists only in the emailed URL; the
// database stores only its SHA-256 hex digest in invoice_public_links
// (service-role only, no RLS policies), plus expiry/revocation. One live
// link per invoice — issuing a new token rotates the row and kills the
// previous link.
//
// CONTRACTOR ISOLATION (0037): an invoice pay link is a client
// capability (billing totals/line items). It is never issued for,
// and never verifies for, an invoice whose billing email / client
// profile belongs to a contractor.
import crypto from "node:crypto";
import { siteBaseUrl } from "@/lib/email/templates";
import { emailIsContractor, profileIsContractor } from "@/lib/contractors/isolation";

export function hashInvoiceToken(token: string): string {
  return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

export function generateInvoiceToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

/** Link lifetime in days (INVOICE_TOKEN_TTL_DAYS, default 30, 1–180). */
export function invoiceTokenTtlDays(): number {
  const n = Number(process.env.INVOICE_TOKEN_TTL_DAYS);
  if (!Number.isFinite(n) || n <= 0) return 30;
  return Math.min(180, Math.max(1, Math.floor(n)));
}

/**
 * Public pay-page URL carrying the raw token. The page itself
 * (/invoices/pay/[id]) is UI work; it reads the invoice via
 * GET /api/invoices/public/[id]?token=… and pays via
 * POST /api/invoices/[id]/checkout { token }.
 */
export function invoicePayUrl(invoiceId: string, rawToken: string): string {
  return `${siteBaseUrl()}/invoices/pay/${invoiceId}?token=${rawToken}`;
}

/**
 * Issue (rotate) the signed link for an invoice. Returns the raw token —
 * hand it to the email/URL and never store or log it. `svc` must be the
 * service-role client (invoice_public_links has no authenticated access).
 */
export async function issueInvoiceLink(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  svc: any,
  invoice: {
    id: string; org_id: string;
    billing_email?: string | null; client_profile_id?: string | null;
  }
): Promise<{ rawToken: string; expiresAt: string; payUrl: string }> {
  if (
    (invoice.billing_email && (await emailIsContractor(svc, invoice.billing_email))) ||
    (invoice.client_profile_id && (await profileIsContractor(svc, invoice.client_profile_id)))
  ) {
    throw new Error(
      "invoice link issue failed: billing recipient is a contractor — client invoices are never sent to contractor logins (contractor isolation)"
    );
  }
  const rawToken = generateInvoiceToken();
  const expiresAt = new Date(
    Date.now() + invoiceTokenTtlDays() * 24 * 60 * 60 * 1000
  ).toISOString();
  const { error } = await svc.from("invoice_public_links").upsert(
    {
      invoice_id: invoice.id,
      org_id: invoice.org_id,
      token_hash: hashInvoiceToken(rawToken),
      expires_at: expiresAt,
      revoked_at: null,
      last_used_at: null,
    },
    { onConflict: "invoice_id" }
  );
  if (error) throw new Error(`invoice link issue failed: ${error.message}`);
  return { rawToken, expiresAt, payUrl: invoicePayUrl(invoice.id, rawToken) };
}

export type InvoiceLinkCheck =
  | { ok: true }
  | { ok: false; reason: "missing" | "invalid" | "expired" | "revoked" };

/**
 * Verify a raw token against the stored hash + expiry for one invoice.
 * Constant-shape: every failure is the same 404/410 at the route, the
 * reason is only for server logs/metrics. Touches last_used_at on success.
 */
export async function verifyInvoiceLink(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  svc: any,
  invoiceId: string,
  rawToken: string | null | undefined
): Promise<InvoiceLinkCheck> {
  if (!rawToken || !/^[a-f0-9]{64}$/i.test(rawToken)) {
    return { ok: false, reason: "missing" };
  }
  const { data: link, error } = await svc
    .from("invoice_public_links")
    .select("invoice_id,token_hash,expires_at,revoked_at")
    .eq("invoice_id", invoiceId)
    .maybeSingle();
  if (error || !link) return { ok: false, reason: "invalid" };

  const expected = Buffer.from(link.token_hash, "hex");
  const actual = Buffer.from(hashInvoiceToken(rawToken), "hex");
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    return { ok: false, reason: "invalid" };
  }
  if (link.revoked_at) return { ok: false, reason: "revoked" };
  // Contractor isolation: a link issued before the billing identity
  // was recognised as a contractor stops verifying.
  try {
    const { data: inv } = await svc.from("invoices")
      .select("billing_email,client_profile_id").eq("id", invoiceId).maybeSingle();
    if (inv && (
      (inv.billing_email && (await emailIsContractor(svc, inv.billing_email))) ||
      (inv.client_profile_id && (await profileIsContractor(svc, inv.client_profile_id)))
    )) {
      return { ok: false, reason: "revoked" };
    }
  } catch { /* invoice read failure: hash/expiry checks already passed */ }
  if (new Date(link.expires_at).getTime() <= Date.now()) {
    return { ok: false, reason: "expired" };
  }
  // Best-effort usage stamp; never fail the request over it.
  await svc
    .from("invoice_public_links")
    .update({ last_used_at: new Date().toISOString() })
    .eq("invoice_id", invoiceId)
    .then(() => undefined, () => undefined);
  return { ok: true };
}
