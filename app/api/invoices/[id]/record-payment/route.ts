// POST /api/invoices/[id]/record-payment — record a manual client
// payment received outside Stripe (cash / check / ACH / wire / other).
// Inserts an invoice_payments row (status 'succeeded'); the 0017
// reconcile trigger recomputes amount_paid / balance / paid or
// partially_paid status, exactly like a Stripe webhook payment.
// Optionally emails the client a receipt + alerts owner/admins and the
// assigned manager; every email lands in the Email Log.
// Body: { amountCents | amount, method, paidAt?, reference?, note?,
//         sendReceipt? (default true) }
import { NextRequest, NextResponse } from "next/server";
import {
  authenticateInvoiceCaller,
  canManageInvoiceRow,
  invoiceTableError,
  loadInvoice,
  UUID_RE,
} from "@/lib/invoices/access";
import { emailPaymentReceived, emailPaymentReceivedAdmin } from "@/lib/invoices/email";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const METHODS = ["cash", "check", "ach", "wire", "other"] as const;

function bad(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    if (!UUID_RE.test(id)) return bad("Invoice not found", 404);
    const auth = await authenticateInvoiceCaller(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;

    const { invoice, error } = await loadInvoice(a.svc, id);
    if (error) return error;
    if (!canManageInvoiceRow(a, invoice)) {
      return bad("You cannot record payments on this invoice", 403);
    }
    if (["void", "uncollectible", "paid"].includes(invoice.status)) {
      return bad(`A ${invoice.status} invoice cannot take a payment.`, 409);
    }

    const body = await req.json().catch(() => ({}));
    const amountCents = Number.isFinite(Number(body.amountCents))
      ? Math.round(Number(body.amountCents))
      : Math.round(Number(body.amount) * 100);
    const method = String(body.method ?? "").toLowerCase();
    if (!METHODS.includes(method as (typeof METHODS)[number])) {
      return bad("Choose how the client paid: cash, check, ACH, wire, or other.");
    }
    const balance = Number(invoice.balance_due_cents ?? 0);
    if (!(amountCents > 0)) return bad("Enter an amount greater than $0.");
    if (amountCents > balance) {
      return bad(
        `Amount is more than the balance due ($${(balance / 100).toFixed(2)}). ` +
          "Record the balance amount; handle any overpayment separately."
      );
    }
    let paidAt = new Date();
    if (body.paidAt) {
      paidAt = new Date(String(body.paidAt));
      if (Number.isNaN(paidAt.getTime())) return bad("Enter a valid payment date.");
      if (paidAt.getTime() > Date.now() + 864e5) return bad("Payment date cannot be in the future.");
    }
    const reference = String(body.reference ?? "").trim().slice(0, 120) || null;
    const note = String(body.note ?? "").trim().slice(0, 500) || null;

    // A draft paid in person: mark it sent (no email) first, otherwise
    // the reconcile trigger leaves status 'draft' despite full payment.
    if (invoice.status === "draft") {
      const { error: sentErr } = await a.svc
        .from("invoices")
        .update({ status: "sent", sent_at: paidAt.toISOString() })
        .eq("id", id);
      if (sentErr) return bad(invoiceTableError(sentErr.message), 500);
    }

    const { data: payment, error: payErr } = await a.svc
      .from("invoice_payments")
      .insert({
        invoice_id: id,
        org_id: invoice.org_id,
        amount_cents: amountCents,
        currency: invoice.currency ?? "usd",
        status: "succeeded",
        method,
        paid_at: paidAt.toISOString(),
        recorded_by: a.user.id,
        metadata: { manual: true, reference, note },
      })
      .select("id,amount_cents,method,status,paid_at,created_at")
      .single();
    if (payErr) return bad(invoiceTableError(payErr.message), 500);

    const { invoice: updated } = await loadInvoice(a.svc, id);

    let receiptEmail: string | null = null;
    let adminEmail: string[] = [];
    if (body.sendReceipt !== false && updated) {
      receiptEmail = await emailPaymentReceived({
        invoice: updated,
        amountPaidCents: amountCents,
      });
      const admin = await emailPaymentReceivedAdmin({
        svc: a.svc,
        invoice: updated,
        amountPaidCents: amountCents,
        method,
      });
      adminEmail = admin.statuses;
    }

    return NextResponse.json({
      ok: true,
      payment,
      invoice: updated,
      receiptEmail,
      adminEmail,
    });
  } catch (e) {
    console.error("[invoices] record-payment error:", (e as Error).message);
    return bad("Failed to record payment", 500);
  }
}
