// app/api/invoices/[id]/route.ts — invoice detail (migration 0017).
// GET: admin all org / manager assigned / client own / platform all.
// Employee (member) and everyone else: 403. Returns invoice + line
// items + payments. The signed-link token hash is never exposed (it
// lives in invoice_public_links, service-role only).
import { NextRequest, NextResponse } from "next/server";
import {
  authenticateInvoiceCaller,
  canViewInvoiceRow,
  loadInvoice,
  UUID_RE,
} from "@/lib/invoices/access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    if (!UUID_RE.test(id)) {
      return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    }
    const auth = await authenticateInvoiceCaller(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;

    const { invoice, error } = await loadInvoice(a.svc, id);
    if (error) return error;
    if (!canViewInvoiceRow(a, invoice)) {
      return NextResponse.json({ error: "You cannot view this invoice" }, { status: 403 });
    }

    const [{ data: lineItems }, { data: payments }] = await Promise.all([
      a.svc.from("invoice_line_items")
        .select("id,description,quantity,unit_amount_cents,amount_cents,sort_order")
        .eq("invoice_id", id).order("sort_order", { ascending: true }),
      a.svc.from("invoice_payments")
        .select("id,amount_cents,currency,status,method,receipt_url,paid_at,created_at")
        .eq("invoice_id", id).order("created_at", { ascending: false }),
    ]);
    return NextResponse.json({ invoice, lineItems: lineItems ?? [], payments: payments ?? [] });
  } catch (e) {
    console.error("[invoices] detail error:", (e as Error).message);
    return NextResponse.json({ error: "Failed to load invoice" }, { status: 500 });
  }
}
