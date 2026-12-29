// app/api/stripe/webhook/route.ts — Stripe webhook (migration 0017).
// Verifies the Stripe-Signature HMAC over the RAW body (no SDK,
// lib/invoices/stripe.ts), then reconciles invoice_payments:
//   checkout.session.completed / checkout.session.async_payment_succeeded
//   payment_intent.succeeded (only when it carries invoice metadata and
//     no checkout session already recorded it)
//   charge.refunded (records a 'refunded' payment row for the delta)
//   checkout.session.expired / async_payment_failed (logged, no-op)
// Idempotency, three layers: stripe_webhook_events insert-first on the
// event id, unique stripe_event_id on invoice_payments, unique
// succeeded stripe_checkout_session_id. The DB trigger then updates
// amount_paid_cents / status (paid / partially_paid). On a recorded
// payment, paymentReceivedEmail goes to the billing email (Email Log).
// Always 200 once the signature is valid and the event is claimed, so
// Stripe does not retry events we have deliberately handled/skipped.
import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { loadInvoice, UUID_RE } from "@/lib/invoices/access";
import { emailPaymentReceived } from "@/lib/invoices/email";
import { verifyStripeWebhookSignature } from "@/lib/invoices/stripe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = any;

export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  if (!verifyStripeWebhookSignature(rawBody, req.headers.get("stripe-signature"))) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  let event: AnyObj;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const eventId = String(event?.id ?? "");
  const type = String(event?.type ?? "");
  const obj: AnyObj = event?.data?.object ?? {};
  if (!eventId || !type) return NextResponse.json({ received: true });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let svc: any;
  try {
    svc = createServiceClient();
  } catch {
    // 500 so Stripe retries once the env is fixed.
    return NextResponse.json({ error: "Server configuration missing" }, { status: 500 });
  }

  const invoiceIdRaw =
    obj?.metadata?.invoice_id ?? obj?.client_reference_id ?? null;
  const invoiceId =
    typeof invoiceIdRaw === "string" && UUID_RE.test(invoiceIdRaw) ? invoiceIdRaw : null;

  // Claim the event first; a duplicate delivery conflicts and stops here.
  const { error: claimErr } = await svc.from("stripe_webhook_events").insert({
    id: eventId, type, invoice_id: invoiceId,
  });
  if (claimErr) {
    if (claimErr.code === "23505") return NextResponse.json({ received: true, duplicate: true });
    console.error("[stripe-webhook] claim:", claimErr.message);
    return NextResponse.json({ error: "Failed to record event" }, { status: 500 });
  }

  try {
    if (!invoiceId) return NextResponse.json({ received: true, skipped: "no invoice metadata" });
    const { invoice, error } = await loadInvoice(svc, invoiceId);
    if (error || !invoice) return NextResponse.json({ received: true, skipped: "invoice not found" });

    if (
      type === "checkout.session.completed" ||
      type === "checkout.session.async_payment_succeeded"
    ) {
      // completed can still be unpaid for async methods; only record
      // when Stripe says the money is in.
      if (obj.payment_status !== "paid") {
        return NextResponse.json({ received: true, skipped: `payment_status=${obj.payment_status}` });
      }
      await recordPayment(svc, invoice, {
        amountCents: Number(obj.amount_total),
        currency: String(obj.currency ?? invoice.currency).toLowerCase(),
        sessionId: obj.id ?? null,
        paymentIntentId: typeof obj.payment_intent === "string" ? obj.payment_intent : null,
        chargeId: null,
        eventId,
        status: "succeeded",
      });
    } else if (type === "payment_intent.succeeded") {
      // Checkout also fires this; the unique session index only dedupes
      // session rows, so skip if a succeeded payment already exists for
      // this payment intent.
      const { data: existing } = await svc.from("invoice_payments")
        .select("id").eq("stripe_payment_intent_id", obj.id).eq("status", "succeeded")
        .limit(1).maybeSingle();
      if (!existing) {
        await recordPayment(svc, invoice, {
          amountCents: Number(obj.amount_received ?? obj.amount),
          currency: String(obj.currency ?? invoice.currency).toLowerCase(),
          sessionId: null,
          paymentIntentId: obj.id ?? null,
          chargeId: typeof obj.latest_charge === "string" ? obj.latest_charge : null,
          eventId,
          status: "succeeded",
        });
      }
    } else if (type === "charge.refunded") {
      // obj.amount_refunded is cumulative; record only the new delta.
      const { data: priorRefunds } = await svc.from("invoice_payments")
        .select("amount_cents").eq("invoice_id", invoice.id).eq("status", "refunded");
      const already = (priorRefunds ?? []).reduce(
        (sum: number, r: AnyObj) => sum + Number(r.amount_cents), 0);
      const delta = Number(obj.amount_refunded ?? 0) - already;
      if (delta > 0) {
        await recordPayment(svc, invoice, {
          amountCents: delta,
          currency: String(obj.currency ?? invoice.currency).toLowerCase(),
          sessionId: null,
          paymentIntentId: typeof obj.payment_intent === "string" ? obj.payment_intent : null,
          chargeId: obj.id ?? null,
          eventId,
          status: "refunded",
          skipReceiptEmail: true,
        });
      }
    }
    // Other types (expired/failed/etc.): claimed above, nothing to do.
    return NextResponse.json({ received: true });
  } catch (e) {
    console.error("[stripe-webhook] handle:", (e as Error).message);
    // Release the claim so Stripe's retry can reprocess.
    await svc.from("stripe_webhook_events").delete().eq("id", eventId);
    return NextResponse.json({ error: "Failed to process event" }, { status: 500 });
  }
}

async function recordPayment(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  svc: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  invoice: any,
  p: {
    amountCents: number;
    currency: string;
    sessionId: string | null;
    paymentIntentId: string | null;
    chargeId: string | null;
    eventId: string;
    status: "succeeded" | "refunded";
    skipReceiptEmail?: boolean;
  }
): Promise<void> {
  if (!Number.isInteger(p.amountCents) || p.amountCents <= 0) {
    throw new Error(`webhook amount invalid: ${p.amountCents}`);
  }
  if (p.currency !== invoice.currency) {
    // Money in the wrong currency must never silently reconcile.
    throw new Error(`webhook currency ${p.currency} != invoice currency ${invoice.currency}`);
  }
  const { error } = await svc.from("invoice_payments").insert({
    invoice_id: invoice.id,
    org_id: invoice.org_id,
    amount_cents: p.amountCents,
    currency: p.currency,
    status: p.status,
    method: "stripe",
    stripe_checkout_session_id: p.sessionId,
    stripe_payment_intent_id: p.paymentIntentId,
    stripe_charge_id: p.chargeId,
    stripe_event_id: p.eventId,
    paid_at: new Date().toISOString(),
    recorded_by: null,
  });
  if (error) {
    if (error.code === "23505") return; // already recorded — idempotent
    throw new Error(`payment insert failed: ${error.message}`);
  }

  if (p.paymentIntentId) {
    await svc.from("invoices")
      .update({ stripe_payment_intent_id: p.paymentIntentId })
      .eq("id", invoice.id);
  }

  if (p.status === "succeeded" && !p.skipReceiptEmail) {
    // Re-read: the trigger has updated amount_paid/balance/status.
    const { invoice: fresh } = await loadInvoice(svc, invoice.id);
    const emailStatus = await emailPaymentReceived({
      invoice: fresh ?? invoice,
      amountPaidCents: p.amountCents,
    });
    if (emailStatus !== "sent") {
      console.error("[stripe-webhook] receipt email:", emailStatus);
    }
  }
}
