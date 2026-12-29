// lib/invoices/invoice.ts — invoicing UI shared types/helpers.
//
// Assumed `invoices` table (standard fields; migration/API owned elsewhere):
//   id, org_id, invoice_number, status ('draft'|'sent'|'paid'|'overdue'|
//   'void'|'cancelled'), client_id, client_name, client_email, contract_id,
//   service_request_id, assigned_to, owner_id, created_by, issue_date,
//   due_date, line_items (jsonb [{description, quantity, unit_price, amount}]),
//   subtotal, tax_rate (percent), tax_amount, discount_amount, total,
//   amount_paid, balance_due, currency, notes, public_token, sent_at,
//   paid_at, created_at, updated_at.
// Reads tolerate common aliases (token/signed_token, request_id,
// discount_percent, total_amount, amount_due, …) so the UI survives small
// naming differences; writes use the canonical names above.

export type InvoiceLineItem = {
  description: string;
  quantity: number;
  unit_price: number;
  amount: number;
};

export type Invoice = {
  id: string;
  org_id: string | null;
  invoice_number: string | null;
  status: string;
  client_id: string | null;
  client_name: string | null;
  client_email: string | null;
  billing_address: string | null;
  contract_id: string | null;
  service_request_id: string | null;
  assigned_to: string | null;
  owner_id: string | null;
  created_by: string | null;
  issue_date: string | null;
  due_date: string | null;
  line_items: InvoiceLineItem[];
  subtotal: number;
  tax_rate: number;
  tax_amount: number;
  discount_amount: number;
  total: number;
  amount_paid: number;
  balance_due: number;
  currency: string;
  notes: string | null;
  public_token: string | null;
  sent_at: string | null;
  paid_at: string | null;
  created_at: string | null;
  updated_at: string | null;
};

export const INVOICE_STATUSES = ["draft", "sent", "viewed", "partially_paid", "paid", "overdue", "void"] as const;

const num = (v: unknown, fallback = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const str = (v: unknown): string | null =>
  v == null || v === "" ? null : String(v);
export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function normalizeLineItems(raw: unknown): InvoiceLineItem[] {
  let items: unknown = raw;
  if (typeof raw === "string") {
    try { items = JSON.parse(raw); } catch { items = []; }
  }
  if (!Array.isArray(items)) return [];
  return items.map((it) => {
    const r = (it ?? {}) as Record<string, unknown>;
    const quantity = num(r.quantity ?? r.qty, 1) || 1;
    const unit = r.unit_amount_cents != null
      ? num(r.unit_amount_cents) / 100
      : num(r.unit_price ?? r.price ?? r.rate);
    return {
      description: String(r.description ?? r.name ?? r.title ?? "Service"),
      quantity,
      unit_price: unit,
      amount: round2(r.amount_cents != null ? num(r.amount_cents) / 100 : num(r.amount ?? r.total, quantity * unit)),
    };
  });
}

export function computeTotals(
  items: InvoiceLineItem[],
  taxRatePercent: number,
  discountAmount: number,
) {
  const subtotal = round2(items.reduce((s, i) => s + num(i.quantity, 1) * num(i.unit_price), 0));
  const discount = round2(Math.min(Math.max(discountAmount, 0), subtotal));
  const taxable = round2(subtotal - discount);
  const tax_amount = round2((taxable * Math.max(taxRatePercent, 0)) / 100);
  const total = round2(taxable + tax_amount);
  return { subtotal, discount_amount: discount, tax_amount, total };
}

/** Normalize any invoices row / API payload into the UI shape. */
export function normalizeInvoice(row: Record<string, unknown>): Invoice {
  const line_items = normalizeLineItems(row.line_items ?? row.lineItems ?? row.items);
  const tax_rate = row.tax_rate_bps != null ? num(row.tax_rate_bps) / 100 : num(row.tax_rate ?? row.tax_percent);
  let discount_amount = row.discount_cents != null ? num(row.discount_cents) / 100 : num(row.discount_amount ?? row.discount);
  const discountPercent = num(row.discount_percent ?? row.discount_rate);
  const itemsSubtotal = round2(line_items.reduce((s, i) => s + i.amount, 0));
  if (!discount_amount && discountPercent) {
    discount_amount = round2((itemsSubtotal * discountPercent) / 100);
  }
  const computed = computeTotals(line_items, tax_rate, discount_amount);
  const subtotal = row.subtotal_cents != null ? num(row.subtotal_cents) / 100
    : row.subtotal != null ? num(row.subtotal) : computed.subtotal;
  const tax_amount = row.tax_cents != null ? num(row.tax_cents) / 100
    : row.tax_amount != null ? num(row.tax_amount) : computed.tax_amount;
  const total = row.total_cents != null ? num(row.total_cents) / 100
    : num(row.total ?? row.total_amount ?? row.amount, computed.total);
  const amount_paid = row.amount_paid_cents != null ? num(row.amount_paid_cents) / 100
    : num(row.amount_paid ?? row.paid_amount);
  const balance_due =
    row.balance_due_cents != null
      ? num(row.balance_due_cents) / 100
      : row.balance_due != null || row.amount_due != null
        ? num(row.balance_due ?? row.amount_due)
      : round2(Math.max(total - amount_paid, 0));
  return {
    id: String(row.id ?? ""),
    org_id: str(row.org_id),
    invoice_number: str(row.invoice_number ?? row.number),
    status: String(row.status ?? "draft").toLowerCase(),
    client_id: str(row.client_id ?? row.client_profile_id),
    client_name: str(row.client_name ?? row.billing_name ?? row.bill_to_name ?? row.customer_name),
    client_email: str(row.client_email ?? row.billing_email ?? row.bill_to_email ?? row.customer_email),
    billing_address: str(row.billing_address ?? row.client_address),
    contract_id: str(row.contract_id),
    service_request_id: str(row.service_request_id ?? row.request_id),
    assigned_to: str(row.assigned_to),
    owner_id: str(row.owner_id),
    created_by: str(row.created_by),
    issue_date: str(row.issue_date ?? row.issued_at ?? row.created_at),
    due_date: str(row.due_date),
    line_items,
    subtotal,
    tax_rate,
    tax_amount,
    discount_amount,
    total,
    amount_paid,
    balance_due,
    currency: str(row.currency) ?? "USD",
    notes: str(row.notes ?? row.memo),
    public_token: str(row.public_token ?? row.signed_token ?? row.token),
    sent_at: str(row.sent_at),
    paid_at: str(row.paid_at),
    created_at: str(row.created_at),
    updated_at: str(row.updated_at),
  };
}

/** Sent + past due + still owing reads as overdue even if status lags. */
export function displayStatus(inv: Invoice): string {
  if (["sent", "viewed", "partially_paid"].includes(inv.status) && inv.balance_due > 0 && inv.due_date) {
    const due = new Date(inv.due_date.length <= 10 ? `${inv.due_date}T23:59:59` : inv.due_date);
    if (due.getTime() < Date.now()) return "overdue";
  }
  return inv.status;
}

export const isPayable = (inv: Invoice) =>
  ["sent", "viewed", "partially_paid", "overdue"].includes(displayStatus(inv)) && inv.balance_due > 0;

export const invoiceLabel = (inv: Invoice) =>
  inv.invoice_number || (inv.id ? `INV-${inv.id.slice(0, 8).toUpperCase()}` : "Invoice");

export const signedInvoicePath = (token: string) => `/invoice/${encodeURIComponent(token)}`;

export function newPublicToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export const isMissingInvoicesTable = (msg: string) =>
  /invoices|does not exist|schema cache|relation/i.test(msg);

/**
 * Start checkout for a signed-link invoice. Assumed API:
 * POST /api/invoices/checkout { token } → { url } (Stripe Checkout).
 * Also accepts { checkout_url } / { session_url } response shapes.
 */
export async function startInvoiceCheckout(
  token: string | null,
  invoiceId?: string | null,
): Promise<string> {
  const { createClient } = await import("@/lib/supabase/client");
  const { data: { session } } = await createClient().auth.getSession().catch(
    () => ({ data: { session: null } }),
  );
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (session?.access_token) headers.Authorization = `Bearer ${session.access_token}`;
  const attempts: { url: string; body: Record<string, unknown> }[] = [];
  if (token) attempts.push({ url: "/api/invoices/checkout", body: { token } });
  if (invoiceId) {
    attempts.push({
      url: `/api/invoices/${encodeURIComponent(invoiceId)}/checkout`,
      body: token ? { token } : {},
    });
  }
  let lastError = "Online payment could not be started. Please contact iVIbeZ Solutions to pay this invoice.";
  for (const attempt of attempts) {
    const res = await fetch(attempt.url, {
      method: "POST", headers, body: JSON.stringify(attempt.body),
    }).catch(() => null);
    if (!res) continue;
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const url = str(data.url ?? data.checkout_url ?? data.session_url);
    if (res.ok && url) return url;
    if (res.status !== 404 && res.status !== 405) {
      lastError = str(data.error ?? data.message) ?? lastError;
      break;
    }
  }
  throw new Error(lastError);
}

/** Authenticated JSON call to the invoices API (Bearer session token). */
export async function invoiceApi(
  path: string,
  init?: { method?: string; body?: unknown },
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const { createClient } = await import("@/lib/supabase/client");
  const { data: { session } } = await createClient().auth.getSession();
  const res = await fetch(path, {
    method: init?.method ?? "GET",
    headers: {
      "Content-Type": "application/json",
      ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
    },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, data };
}

/** Build branded invoice PDF blob for in-app preview (no download). */
export async function createInvoicePdfBlob(inv: Invoice): Promise<Blob> {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([
    import("jspdf"),
    import("jspdf-autotable"),
  ]);
  const fmt = (v: number) =>
    `$${v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const fmtD = (v: string | null) =>
    v ? new Date(v.length <= 10 ? `${v}T12:00:00` : v).toLocaleDateString() : "—";
  const doc = new jsPDF();
  const navy: [number, number, number] = [10, 31, 68];

  doc.setFillColor(...navy);
  doc.rect(0, 0, 210, 32, "F");
  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(18);
  doc.text("iVIbeZ Solutions LLC", 14, 15);
  doc.setFontSize(10);
  doc.setFont("helvetica", "normal");
  doc.text("Facility · Janitorial · Professional Services", 14, 22);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.text("INVOICE", 196, 15, { align: "right" });
  doc.setFontSize(10);
  doc.setFont("helvetica", "normal");
  doc.text(invoiceLabel(inv), 196, 22, { align: "right" });

  doc.setTextColor(30, 41, 59);
  doc.setFontSize(10);
  let y = 42;
  doc.setFont("helvetica", "bold");
  doc.text("Billed to", 14, y);
  doc.setFont("helvetica", "normal");
  if (inv.client_name) doc.text(inv.client_name, 14, (y += 6));
  if (inv.client_email) doc.text(inv.client_email, 14, (y += 6));
  if (inv.billing_address) {
    for (const line of doc.splitTextToSize(inv.billing_address, 110)) {
      doc.text(line, 14, (y += 6));
    }
  }
  const meta: [string, string][] = [
    ["Status", displayStatus(inv).replaceAll("_", " ")],
    ["Issue date", fmtD(inv.issue_date)],
    ["Due date", fmtD(inv.due_date)],
  ];
  let my = 42;
  for (const [k, v] of meta) {
    doc.setFont("helvetica", "bold");
    doc.text(k, 140, my);
    doc.setFont("helvetica", "normal");
    doc.text(v, 196, my, { align: "right" });
    my += 6;
  }

  autoTable(doc, {
    startY: Math.max(y, my) + 6,
    head: [["Description", "Qty", "Unit price", "Amount"]],
    body: inv.line_items.map((i) => [
      i.description,
      String(i.quantity),
      fmt(i.unit_price),
      fmt(i.amount),
    ]),
    styles: { fontSize: 10 },
    headStyles: { fillColor: navy },
    columnStyles: {
      1: { halign: "right" },
      2: { halign: "right" },
      3: { halign: "right" },
    },
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let ty = ((doc as any).lastAutoTable?.finalY ?? 120) + 10;
  const totals: [string, string, boolean][] = [
    ["Subtotal", fmt(inv.subtotal), false],
    ...(inv.discount_amount > 0
      ? [["Discount", `-${fmt(inv.discount_amount)}`, false] as [string, string, boolean]]
      : []),
    ...(inv.tax_amount > 0 || inv.tax_rate > 0
      ? [[`Tax (${inv.tax_rate}%)`, fmt(inv.tax_amount), false] as [string, string, boolean]]
      : []),
    ["Total", fmt(inv.total), true],
    ...(inv.amount_paid > 0
      ? [["Amount paid", `-${fmt(inv.amount_paid)}`, false] as [string, string, boolean]]
      : []),
    ["Balance due", fmt(inv.balance_due), true],
  ];
  doc.setFontSize(10);
  for (const [k, v, bold] of totals) {
    doc.setFont("helvetica", bold ? "bold" : "normal");
    doc.text(k, 140, ty);
    doc.text(v, 196, ty, { align: "right" });
    ty += 6;
  }
  if (inv.notes) {
    ty += 4;
    doc.setFont("helvetica", "bold");
    doc.text("Notes", 14, ty);
    doc.setFont("helvetica", "normal");
    doc.text(doc.splitTextToSize(inv.notes, 182), 14, ty + 6);
  }
  doc.setFontSize(9);
  doc.setTextColor(100, 116, 139);
  doc.text("Thank you for your business. Questions? Contact iVIbeZ Solutions LLC.", 14, 285);
  return doc.output("blob");
}

/** Download a branded invoice PDF (optional; preview needs no download). */
export async function downloadInvoicePdf(inv: Invoice): Promise<void> {
  const blob = await createInvoicePdfBlob(inv);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${invoiceLabel(inv)}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
