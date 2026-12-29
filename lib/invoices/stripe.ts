// lib/invoices/stripe.ts — server-only Stripe via fetch, NO SDK dependency
// (same no-SDK approach as lib/monitoring.ts; keeps package.json/lockfile
// untouched). Only what invoicing needs: create a Checkout Session and
// verify webhook signatures. STRIPE_SECRET_KEY / STRIPE_WEBHOOK_SECRET are
// server-only env vars — never NEXT_PUBLIC_, never logged.
import crypto from "node:crypto";

export function isStripeConfigured(): boolean {
  return Boolean(process.env.STRIPE_SECRET_KEY);
}

export function isStripeWebhookConfigured(): boolean {
  return Boolean(process.env.STRIPE_WEBHOOK_SECRET);
}

/**
 * Which Stripe mode the configured secret key belongs to, from its
 * PREFIX ONLY (sk_test_/rk_test_ vs sk_live_/rk_live_). The key itself
 * is never returned, logged, or sent to the browser — the admin status
 * panel shows "Test mode" / "Live mode" and nothing more.
 */
export function stripeKeyMode(): "test" | "live" | "unknown" | null {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return null;
  if (/^(sk|rk)_test_/.test(key)) return "test";
  if (/^(sk|rk)_live_/.test(key)) return "live";
  return "unknown";
}

/** Public URL Stripe should POST webhooks to (paste into Stripe). */
export function stripeWebhookUrl(requestOrigin?: string | null): string {
  const base = (
    process.env.NEXT_PUBLIC_APP_URL ||
    process.env.NEXT_PUBLIC_SITE_URL ||
    requestOrigin ||
    "https://www.ivibezsolutions.com"
  ).replace(/\/+$/, "");
  return `${base}/api/stripe/webhook`;
}

export interface CheckoutLineItem {
  name: string;
  quantity: number;
  unitAmountCents: number;
}

/**
 * Create a Stripe Checkout Session (mode=payment) for an invoice balance.
 * Amounts are integer cents. The invoice id rides in metadata AND
 * client_reference_id so the webhook can reconcile even if metadata is
 * stripped. Throws with a scrubbed message on Stripe errors.
 */
export async function createCheckoutSession(params: {
  invoiceId: string;
  invoiceNumber: string;
  orgId: string;
  currency: string;
  customerEmail?: string | null;
  lineItems: CheckoutLineItem[];
  successUrl: string;
  cancelUrl: string;
  idempotencyKey: string;
}): Promise<{ id: string; url: string }> {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("STRIPE_SECRET_KEY is not set in this environment");

  const form = new URLSearchParams();
  form.set("mode", "payment");
  form.set("client_reference_id", params.invoiceId);
  form.set("success_url", params.successUrl);
  form.set("cancel_url", params.cancelUrl);
  form.set("metadata[invoice_id]", params.invoiceId);
  form.set("metadata[org_id]", params.orgId);
  form.set("metadata[invoice_number]", params.invoiceNumber);
  form.set("payment_intent_data[metadata][invoice_id]", params.invoiceId);
  form.set("payment_intent_data[metadata][org_id]", params.orgId);
  if (params.customerEmail) form.set("customer_email", params.customerEmail);
  params.lineItems.forEach((item, i) => {
    form.set(`line_items[${i}][quantity]`, String(item.quantity));
    form.set(`line_items[${i}][price_data][currency]`, params.currency);
    form.set(`line_items[${i}][price_data][unit_amount]`, String(item.unitAmountCents));
    form.set(
      `line_items[${i}][price_data][product_data][name]`,
      item.name.slice(0, 250)
    );
  });

  const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "Idempotency-Key": params.idempotencyKey,
    },
    body: form.toString(),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data: any = await res.json().catch(() => null);
  if (!res.ok || !data?.id || !data?.url) {
    const msg = data?.error?.message ?? `Stripe checkout failed (HTTP ${res.status})`;
    throw new Error(String(msg).slice(0, 300));
  }
  return { id: data.id, url: data.url };
}

/**
 * Verify a Stripe webhook signature (Stripe-Signature: t=…,v1=…) against
 * the RAW request body. HMAC-SHA256 over `${t}.${body}`, timing-safe
 * compare, 5-minute timestamp tolerance (replay window). Returns false on
 * any malformed input — never throws.
 */
export function verifyStripeWebhookSignature(
  rawBody: string,
  signatureHeader: string | null,
  secret: string | undefined = process.env.STRIPE_WEBHOOK_SECRET,
  toleranceSeconds = 300
): boolean {
  if (!secret || !signatureHeader) return false;
  let timestamp: string | null = null;
  const signatures: string[] = [];
  for (const part of signatureHeader.split(",")) {
    const [k, v] = part.split("=", 2);
    if (k?.trim() === "t") timestamp = v?.trim() ?? null;
    if (k?.trim() === "v1" && v) signatures.push(v.trim());
  }
  if (!timestamp || signatures.length === 0) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return false;
  if (Math.abs(Date.now() / 1000 - ts) > toleranceSeconds) return false;

  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`, "utf8")
    .digest("hex");
  const expectedBuf = Buffer.from(expected, "utf8");
  return signatures.some((sig) => {
    const sigBuf = Buffer.from(sig, "utf8");
    return sigBuf.length === expectedBuf.length && crypto.timingSafeEqual(sigBuf, expectedBuf);
  });
}
