// app/api/invoices/payments/route.ts — invoice payments visibility.
// GET ?invoiceId=<uuid>  payments for one invoice (detail list)
// GET ?limit=10          recent payments (invoices page panel)
// GET ?summary=1         + collected-this-month KPI (dashboard)
// Scope mirrors invoice RLS (lib/invoices/access.ts): platform admin
// all, org owner/admin their org, manager ONLY invoices assigned to
// them, employee/client none (403). Reads run with the service role
// after the caller check, explicitly scoped — same pattern as the
// other invoice routes. Collected = succeeded − refunded, month
// boundary in America/New_York (the business timezone).
import { NextRequest, NextResponse } from "next/server";
import {
  authenticateInvoiceCaller,
  canManageInvoiceRow,
  invoiceTableError,
  loadInvoice,
  UUID_RE,
  type InvoiceAccess,
} from "@/lib/invoices/access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = any;

const PAYMENT_COLUMNS =
  "id,invoice_id,org_id,amount_cents,currency,status,method,receipt_url," +
  "failure_reason,paid_at,created_at," +
  "invoices!inner(invoice_number,billing_name,assigned_to)";

export async function GET(req: NextRequest) {
  const auth = await authenticateInvoiceCaller(req);
  if ("error" in auth) return auth.error;
  const a = auth.access;
  if (!a.isPlatformAdmin && !a.isOrgAdmin && !a.isManager) {
    return NextResponse.json(
      { error: "Invoice payments are available to owners, admins, and managers (assigned invoices) only" },
      { status: 403 }
    );
  }

  const params = req.nextUrl.searchParams;
  const invoiceId = params.get("invoiceId");
  const limit = Math.min(50, Math.max(1, Number(params.get("limit")) || 10));
  const wantSummary = params.get("summary") === "1";

  if (invoiceId) {
    if (!UUID_RE.test(invoiceId)) {
      return NextResponse.json({ error: "Invalid invoice id" }, { status: 400 });
    }
    const { invoice, error } = await loadInvoice(a.svc, invoiceId);
    if (error || !invoice) return error!;
    if (!canManageInvoiceRow(a, invoice)) {
      return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    }
  }

  const scoped = (q: AnyObj): AnyObj => {
    if (invoiceId) q = q.eq("invoice_id", invoiceId);
    if (!a.isPlatformAdmin) {
      q = q.eq("org_id", a.organizationId);
      if (a.isManager) q = q.eq("invoices.assigned_to", a.user.id);
    }
    return q;
  };

  const { data, error } = await scoped(
    a.svc.from("invoice_payments").select(PAYMENT_COLUMNS)
  )
    .order("created_at", { ascending: false })
    .limit(invoiceId ? 100 : limit);
  if (error) {
    console.error("[invoice-payments] list:", error.message);
    return NextResponse.json(
      { error: invoiceTableError(error.message) },
      { status: 500 }
    );
  }

  const rows = (data ?? []).map(mapPayment);
  if (!wantSummary) return NextResponse.json({ rows });

  const summary = await collectedThisMonth(a, scoped);
  return NextResponse.json({ rows, summary });
}

function mapPayment(r: AnyObj) {
  return {
    id: r.id,
    invoiceId: r.invoice_id,
    invoiceNumber: r.invoices?.invoice_number ?? null,
    billingName: r.invoices?.billing_name ?? null,
    amountCents: Number(r.amount_cents),
    currency: r.currency,
    status: r.status,
    method: r.method,
    receiptUrl: r.receipt_url ?? null,
    failureReason: r.failure_reason ?? null,
    paidAt: r.paid_at ?? r.created_at,
    createdAt: r.created_at,
  };
}

async function collectedThisMonth(
  a: InvoiceAccess,
  scoped: (q: AnyObj) => AnyObj
): Promise<{
  collectedCents: number;
  paymentCount: number;
  monthStart: string;
  truncated: boolean;
} | null> {
  const monthStart = easternMonthStart(new Date());
  const CAP = 5000;
  const { data, error } = await scoped(
    a.svc
      .from("invoice_payments")
      .select("amount_cents,status,invoices!inner(assigned_to)")
  )
    .in("status", ["succeeded", "refunded"])
    .gte("created_at", monthStart.toISOString())
    .limit(CAP);
  if (error) {
    console.error("[invoice-payments] summary:", error.message);
    return null;
  }
  let collectedCents = 0;
  let paymentCount = 0;
  for (const r of data ?? []) {
    if (r.status === "succeeded") {
      collectedCents += Number(r.amount_cents);
      paymentCount += 1;
    } else {
      collectedCents -= Number(r.amount_cents);
    }
  }
  return {
    collectedCents,
    paymentCount,
    monthStart: monthStart.toISOString(),
    truncated: (data ?? []).length >= CAP,
  };
}

/**
 * UTC instant of midnight on the 1st of the current month in
 * America/New_York. Finds the ET wall-clock date, then solves for the
 * UTC instant whose ET reading is that midnight (two passes settle
 * the EST/EDT offset).
 */
function easternMonthStart(now: Date): Date {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "numeric",
  }).formatToParts(now);
  const year = Number(parts.find((p) => p.type === "year")?.value);
  const month = Number(parts.find((p) => p.type === "month")?.value);
  let guess = Date.UTC(year, month - 1, 1, 5); // EST midnight ≈ 05:00Z
  for (let i = 0; i < 2; i++) {
    const et = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      hourCycle: "h23",
      year: "numeric", month: "numeric", day: "numeric",
      hour: "numeric", minute: "numeric", second: "numeric",
    }).formatToParts(new Date(guess));
    const get = (t: string) => Number(et.find((p) => p.type === t)?.value);
    const etAsUtc = Date.UTC(
      get("year"), get("month") - 1, get("day"),
      get("hour") % 24, get("minute"), get("second")
    );
    guess += Date.UTC(year, month - 1, 1) - etAsUtc;
  }
  return new Date(guess);
}
