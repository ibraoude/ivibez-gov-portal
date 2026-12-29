// app/api/stripe/status/route.ts — admin Stripe connection status.
// Platform admin / org owner-admin only (managers and employees get
// 403; the panel also hides itself for them). Reports ONLY whether
// the env vars exist and the key's mode from its prefix — the secret
// key and webhook secret themselves never leave the server.
// Last event/payment are scoped: platform admins see everything, org
// admins only their org's invoices. Tolerates migration 0019 not
// having run (falls back to the 0017 event columns).
import { NextRequest, NextResponse } from "next/server";
import { authenticateInvoiceCaller } from "@/lib/invoices/access";
import {
  isStripeConfigured,
  isStripeWebhookConfigured,
  stripeKeyMode,
  stripeWebhookUrl,
} from "@/lib/invoices/stripe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = any;

export async function GET(req: NextRequest) {
  const auth = await authenticateInvoiceCaller(req);
  if ("error" in auth) return auth.error;
  const a = auth.access;
  if (!a.isPlatformAdmin && !a.isOrgAdmin) {
    return NextResponse.json(
      { error: "Stripe status is available to owners and admins only" },
      { status: 403 }
    );
  }
  const svc = a.svc;
  const orgId = a.isPlatformAdmin ? null : a.organizationId;

  const [lastEvent, lastPayment] = await Promise.all([
    loadLastEvent(svc, orgId),
    loadLastPayment(svc, orgId),
  ]);

  return NextResponse.json({
    configured: isStripeConfigured(),
    mode: stripeKeyMode(), // "test" | "live" | "unknown" | null — prefix only
    webhookSecretSet: isStripeWebhookConfigured(),
    webhookUrl: stripeWebhookUrl(req.nextUrl.origin),
    lastEvent,
    lastPayment,
  });
}

async function loadLastEvent(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  svc: any,
  orgId: string | null
): Promise<AnyObj | null> {
  const scoped = (q: AnyObj) =>
    orgId
      ? q
          .select(
            "id,type,livemode,status,received_at,processed_at,error,invoice_id,invoices!inner(org_id,invoice_number)"
          )
          .eq("invoices.org_id", orgId)
      : q.select(
          "id,type,livemode,status,received_at,processed_at,error,invoice_id,invoices(invoice_number)"
        );
  let { data, error } = await scoped(svc.from("stripe_webhook_events"))
    .order("received_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    // Migration 0019 not run yet: 0017 columns only.
    const fallback = orgId
      ? svc
          .from("stripe_webhook_events")
          .select("id,type,processed_at,invoice_id,invoices!inner(org_id,invoice_number)")
          .eq("invoices.org_id", orgId)
      : svc
          .from("stripe_webhook_events")
          .select("id,type,processed_at,invoice_id,invoices(invoice_number)");
    ({ data, error } = await fallback
      .order("processed_at", { ascending: false })
      .limit(1)
      .maybeSingle());
    if (error) {
      console.error("[stripe-status] last event:", error.message);
      return null;
    }
  }
  if (!data) return null;
  return {
    id: data.id,
    type: data.type,
    livemode: data.livemode ?? null,
    status: data.status ?? null,
    receivedAt: data.received_at ?? data.processed_at ?? null,
    error: data.error ?? null,
    invoiceId: data.invoice_id ?? null,
    invoiceNumber: data.invoices?.invoice_number ?? null,
  };
}

async function loadLastPayment(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  svc: any,
  orgId: string | null
): Promise<AnyObj | null> {
  let q = svc
    .from("invoice_payments")
    .select(
      "id,invoice_id,amount_cents,currency,status,method,paid_at,created_at,invoices(invoice_number,billing_name)"
    )
    .eq("status", "succeeded")
    .order("created_at", { ascending: false })
    .limit(1);
  if (orgId) q = q.eq("org_id", orgId);
  const { data, error } = await q.maybeSingle();
  if (error) {
    console.error("[stripe-status] last payment:", error.message);
    return null;
  }
  if (!data) return null;
  return {
    id: data.id,
    invoiceId: data.invoice_id,
    invoiceNumber: data.invoices?.invoice_number ?? null,
    billingName: data.invoices?.billing_name ?? null,
    amountCents: Number(data.amount_cents),
    currency: data.currency,
    method: data.method,
    paidAt: data.paid_at ?? data.created_at,
  };
}
