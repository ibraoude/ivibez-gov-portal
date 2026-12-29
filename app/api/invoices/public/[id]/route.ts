// app/api/invoices/public/[id]/route.ts — signed-link invoice read
// (migration 0017). GET ?token=<raw token>: no account needed, the
// hashed-token + expiry check in lib/invoices/token.ts is the auth.
// Rate-limited per IP. Returns only client-facing fields (no assigned
// manager, no Stripe ids, never the token hash) and stamps viewed_at /
// status viewed on first open of a sent invoice. This is the read path
// for the future /invoices/pay/[id] page; paying is
// POST /api/invoices/[id]/checkout { token }.
import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { loadInvoice, UUID_RE } from "@/lib/invoices/access";
import { verifyInvoiceLink } from "@/lib/invoices/token";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    if (!UUID_RE.test(id)) return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    if (!(await checkRateLimit(req, "invoice-public", 30))) {
      return NextResponse.json({ error: "Too many requests — try again in a minute" }, { status: 429 });
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let svc: any;
    try {
      svc = createServiceClient();
    } catch {
      return NextResponse.json({ error: "Server configuration missing" }, { status: 500 });
    }

    const check = await verifyInvoiceLink(svc, id, req.nextUrl.searchParams.get("token"));
    if (!check.ok) {
      // Same response for invalid/expired/revoked: do not oracle the token.
      return NextResponse.json(
        { error: "This invoice link is invalid or has expired. Please use the most recent email from us, or contact us for a new link." },
        { status: 410 }
      );
    }

    const { invoice, error } = await loadInvoice(svc, id);
    if (error) return error;
    if (invoice.status === "draft" || invoice.status === "void") {
      return NextResponse.json({ error: "This invoice is not available" }, { status: 410 });
    }

    if (!invoice.viewed_at) {
      await svc.from("invoices").update({
        viewed_at: new Date().toISOString(),
        ...(invoice.status === "sent" ? { status: "viewed" } : {}),
      }).eq("id", id);
    }

    const [{ data: lineItems }, { data: payments }] = await Promise.all([
      svc.from("invoice_line_items")
        .select("id,description,quantity,unit_amount_cents,amount_cents,sort_order")
        .eq("invoice_id", id).order("sort_order", { ascending: true }),
      svc.from("invoice_payments")
        .select("id,amount_cents,currency,status,method,paid_at,created_at")
        .eq("invoice_id", id).eq("status", "succeeded")
        .order("created_at", { ascending: false }),
    ]);

    return NextResponse.json({
      invoice: {
        id: invoice.id,
        invoice_number: invoice.invoice_number,
        status: invoice.status === "sent" ? "viewed" : invoice.status,
        currency: invoice.currency,
        billing_name: invoice.billing_name,
        billing_email: invoice.billing_email,
        billing_address: invoice.billing_address,
        issue_date: invoice.issue_date,
        due_date: invoice.due_date,
        subtotal_cents: invoice.subtotal_cents,
        tax_cents: invoice.tax_cents,
        discount_cents: invoice.discount_cents,
        total_cents: invoice.total_cents,
        amount_paid_cents: invoice.amount_paid_cents,
        balance_due_cents: invoice.balance_due_cents,
        notes: invoice.notes,
        paid_at: invoice.paid_at,
      },
      lineItems: lineItems ?? [],
      payments: payments ?? [],
    });
  } catch (e) {
    console.error("[invoices] public read error:", (e as Error).message);
    return NextResponse.json({ error: "Failed to load invoice" }, { status: 500 });
  }
}
