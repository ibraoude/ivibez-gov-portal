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
// payment the client gets a receipt (payment_received) and org
// owner/admins + the assigned manager get payment_received_admin,
// both tracked in the Email Log. Every signature-valid event is
// recorded in stripe_webhook_events with livemode/status/error
// (migration 0019; pre-0019 the 0017 columns are used and status
// tracking is skipped). A failed event stays recorded as 'failed'
// and Stripe's retry re-claims it; processed/skipped duplicates ack
// 200 without re-processing. Events whose signature does not verify
// are never recorded (their ids are untrusted).
import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { loadInvoice, UUID_RE } from "@/lib/invoices/access";
import {
  emailPaymentReceived,
  emailPaymentReceivedAdmin,
} from "@/lib/invoices/email";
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

  const livemode = typeof event?.livemode === "boolean" ? event.livemode : null;

  // Claim the event first; a duplicate delivery conflicts and stops
  // here — unless the earlier attempt FAILED, in which case Stripe's
  // retry re-claims the row (conditional update, so two concurrent
  // retries cannot both win) and processing runs again. The unique
  // indexes on invoice_payments keep the money idempotent either way.
  const claim = await claimEvent(svc, { eventId, type, invoiceId, livemode });
  if (claim === "duplicate") {
    return NextResponse.json({ received: true, duplicate: true });
  }
  if (claim === "error") {
    return NextResponse.json({ error: "Failed to record event" }, { status: 500 });
  }

  const finish = async (
    status: "processed" | "skipped",
    body: Record<string, unknown>
  ) => {
    await setEventStatus(svc, eventId, status);
    return NextResponse.json(body);
  };

  try {
    if (!invoiceId) return finish("skipped", { received: true, skipped: "no invoice metadata" });
    const { invoice, error } = await loadInvoice(svc, invoiceId);
    if (error || !invoice) return finish("skipped", { received: true, skipped: "invoice not found" });

    if (
      type === "checkout.session.completed" ||
      type === "checkout.session.async_payment_succeeded"
    ) {
      // completed can still be unpaid for async methods; only record
      // when Stripe says the money is in.
      if (obj.payment_status !== "paid") {
        return finish("skipped", { received: true, skipped: `payment_status=${obj.payment_status}` });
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
          receiptUrl: typeof obj.receipt_url === "string" ? obj.receipt_url : null,
          skipReceiptEmail: true,
        });
      }
    }
    else {
      // Other types (expired/failed/etc.): recorded above, nothing to do.
      return finish("skipped", { received: true, skipped: `unhandled type ${type}` });
    }
    return finish("processed", { received: true });
  } catch (e) {
    const message = (e as Error).message;
    console.error("[stripe-webhook] handle:", message);
    // Keep the row as 'failed' (visible in the Stripe status panel);
    // Stripe's retry re-claims it. Pre-0019 there is no status column,
    // so fall back to the old behaviour: delete the claim to retry.
    const marked = await setEventStatus(svc, eventId, "failed", message);
    if (!marked) await svc.from("stripe_webhook_events").delete().eq("id", eventId);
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
    receiptUrl?: string | null;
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
    receipt_url: p.receiptUrl ?? null,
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
    // Internal copy: org owner/admins + assigned manager (fallback
    // CONTACT_NOTIFY_EMAIL). Best-effort — never fails the webhook.
    const admin = await emailPaymentReceivedAdmin({
      svc,
      invoice: fresh ?? invoice,
      amountPaidCents: p.amountCents,
      method: "stripe",
    });
    if (admin.statuses.some((st) => st !== "sent")) {
      console.error(
        "[stripe-webhook] admin payment email:",
        admin.recipients.join(",") || "(none)",
        admin.statuses.join(",")
      );
    }
  }
}

/**
 * Insert-first claim on the event id. Returns "claimed" for a fresh
 * event or a re-claimed previously-failed one, "duplicate" for an
 * already handled delivery, "error" when the row could not be written
 * (caller 500s so Stripe retries). Tolerates migration 0019 not
 * having run: if the livemode/status/received_at columns are missing
 * it retries with the 0017 shape.
 */
async function claimEvent(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  svc: any,
  e: { eventId: string; type: string; invoiceId: string | null; livemode: boolean | null }
): Promise<"claimed" | "duplicate" | "error"> {
  const full = {
    id: e.eventId,
    type: e.type,
    invoice_id: e.invoiceId,
    livemode: e.livemode,
    status: "received",
    received_at: new Date().toISOString(),
    error: null,
  };
  let { error } = await svc.from("stripe_webhook_events").insert(full);
  if (error && isMissingColumn(error.message)) {
    ({ error } = await svc.from("stripe_webhook_events").insert({
      id: e.eventId, type: e.type, invoice_id: e.invoiceId,
    }));
  }
  if (!error) return "claimed";
  if (error.code !== "23505") {
    console.error("[stripe-webhook] claim:", error.message);
    return "error";
  }
  // Duplicate delivery. Re-claim only a failed attempt, atomically:
  // the status='failed' filter means exactly one retry wins.
  const { data: reclaimed, error: reclaimErr } = await svc
    .from("stripe_webhook_events")
    .update({
      status: "received",
      received_at: new Date().toISOString(),
      error: null,
      livemode: e.livemode,
      invoice_id: e.invoiceId,
    })
    .eq("id", e.eventId)
    .eq("status", "failed")
    .select("id");
  if (reclaimErr) {
    // Pre-0019 (no status column): the old code deleted failed claims,
    // so an existing row means handled. Ack as duplicate.
    if (isMissingColumn(reclaimErr.message)) return "duplicate";
    console.error("[stripe-webhook] reclaim:", reclaimErr.message);
    return "error";
  }
  return reclaimed && reclaimed.length > 0 ? "claimed" : "duplicate";
}

/** Best-effort status stamp; false when 0019 has not run yet. */
async function setEventStatus(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  svc: any,
  eventId: string,
  status: "processed" | "skipped" | "failed",
  errorMessage?: string
): Promise<boolean> {
  const { error } = await svc
    .from("stripe_webhook_events")
    .update({
      status,
      processed_at: new Date().toISOString(),
      error: errorMessage ? errorMessage.slice(0, 1000) : null,
    })
    .eq("id", eventId);
  if (error) {
    if (!isMissingColumn(error.message)) {
      console.error("[stripe-webhook] status update:", error.message);
    }
    return false;
  }
  return true;
}

function isMissingColumn(message: string): boolean {
  return /column|schema cache|could not find/i.test(message);
}
