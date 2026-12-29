// app/api/invoices/[id]/checkout/route.ts — Stripe Checkout for an
// invoice balance (migration 0017). POST, two ways in:
//   * signed link: body { token } (no account — the emailed pay link)
//   * signed in: client who owns the invoice, or admin/manager-assigned
// Creates a Stripe Checkout Session via fetch (lib/invoices/stripe.ts,
// no SDK) for the CURRENT balance_due_cents and returns { url } to
// redirect to. Payment itself is recorded by /api/stripe/webhook —
// never trust the success redirect as proof of payment.
// 503 with a clear message when STRIPE_SECRET_KEY is not set yet.
import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import { createServiceClient } from "@/lib/supabase/service";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { siteBaseUrl } from "@/lib/email/templates";
import {
  authenticateInvoiceCaller,
  canViewInvoiceRow,
  loadInvoice,
  UUID_RE,
} from "@/lib/invoices/access";
import { verifyInvoiceLink } from "@/lib/invoices/token";
import { resolveAccessLink } from "@/lib/access-links/token";
import { createCheckoutSession, isStripeConfigured } from "@/lib/invoices/stripe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PAYABLE = ["sent", "viewed", "partially_paid", "overdue"];

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    if (!UUID_RE.test(id)) return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    if (!(await checkRateLimit(req, "invoice-checkout", 20))) {
      return NextResponse.json({ error: "Too many requests — try again in a minute" }, { status: 429 });
    }
    if (!isStripeConfigured()) {
      return NextResponse.json(
        { error: "Online payment is not configured yet (STRIPE_SECRET_KEY missing in this environment). Please contact us to pay." },
        { status: 503 }
      );
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const body: any = await req.json().catch(() => ({}));
    const rawToken = typeof body?.token === "string" ? body.token : null;
    const accessToken = typeof body?.accessToken === "string" ? body.accessToken : null;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let svc: any;
    try {
      svc = createServiceClient();
    } catch {
      return NextResponse.json({ error: "Server configuration missing" }, { status: 500 });
    }

    const { invoice, error } = await loadInvoice(svc, id);
    if (error) return error;

    // Authorize: invoice signed token, a client access link for a
    // record this invoice is linked to (contract/request/proposal/
    // document — signed-link parity, no rotation of the invoice link),
    // else signed-in viewer of this invoice.
    let authorized = false;
    if (accessToken) {
      const check = await resolveAccessLink(svc, accessToken);
      if (check.ok) {
        const link = check.link;
        const linked =
          (link.resource_type === "contract" && invoice.contract_id === link.resource_id) ||
          (link.resource_type === "service_request" && invoice.service_request_id === link.resource_id) ||
          (link.resource_type === "proposal" && invoice.proposal_id === link.resource_id);
        let documentLinked = false;
        if (link.resource_type === "client_document") {
          const { data: doc } = await svc.from("client_documents")
            .select("contract_id").eq("id", link.resource_id).maybeSingle()
            .then((r: any) => r, () => ({ data: null }));
          documentLinked = Boolean(doc?.contract_id && invoice.contract_id === doc.contract_id);
          if (!documentLinked) {
            try {
              const { data: doc2 } = await svc.from("client_documents")
                .select("invoice_id").eq("id", link.resource_id).maybeSingle();
              documentLinked = doc2?.invoice_id === invoice.id;
            } catch { /* pre-0029 */ }
          }
        }
        authorized = Boolean(
          (linked || documentLinked) &&
          (!link.org_id || !invoice.org_id || link.org_id === invoice.org_id)
        );
      }
      if (!authorized) {
        return NextResponse.json(
          { error: "This link cannot pay this invoice. Please use the most recent email from us." },
          { status: 410 }
        );
      }
    } else if (rawToken) {
      authorized = (await verifyInvoiceLink(svc, id, rawToken)).ok;
      if (!authorized) {
        return NextResponse.json(
          { error: "This invoice link is invalid or has expired. Please use the most recent email from us." },
          { status: 410 }
        );
      }
    } else {
      const auth = await authenticateInvoiceCaller(req);
      if ("error" in auth) return auth.error;
      authorized = canViewInvoiceRow(auth.access, invoice);
      if (!authorized) {
        return NextResponse.json({ error: "You cannot pay this invoice" }, { status: 403 });
      }
    }

    if (!PAYABLE.includes(invoice.status) || invoice.balance_due_cents <= 0) {
      return NextResponse.json(
        { error: invoice.status === "paid" ? "This invoice is already paid — thank you." : `This invoice cannot be paid online (status: ${invoice.status})` },
        { status: 409 }
      );
    }

    // One Checkout line for the balance due (correct for partial
    // payments too; item detail lives on the invoice itself).
    const base = siteBaseUrl();
    const returnPath = rawToken
      ? `/invoices/pay/${id}?token=${rawToken}`
      : `/client`;
    const session = await createCheckoutSession({
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoice_number,
      orgId: invoice.org_id,
      currency: invoice.currency,
      customerEmail: invoice.billing_email,
      lineItems: [{
        name: `Invoice ${invoice.invoice_number} — iVIbeZ Solutions LLC`,
        quantity: 1,
        unitAmountCents: invoice.balance_due_cents,
      }],
      successUrl: `${base}${returnPath}${returnPath.includes("?") ? "&" : "?"}paid=1`,
      cancelUrl: `${base}${returnPath}${returnPath.includes("?") ? "&" : "?"}cancelled=1`,
      // New key per attempt: a fresh session each click is fine, the
      // webhook reconciles by invoice id + session id.
      idempotencyKey: `invoice-${invoice.id}-${crypto.randomUUID()}`,
    });

    await svc.from("invoices")
      .update({ stripe_checkout_session_id: session.id })
      .eq("id", id);

    return NextResponse.json({ url: session.url, sessionId: session.id });
  } catch (e) {
    console.error("[invoices] checkout error:", (e as Error).message);
    return NextResponse.json({ error: "Could not start checkout. Please try again or contact us." }, { status: 502 });
  }
}
