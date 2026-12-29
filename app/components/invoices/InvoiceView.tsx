"use client";

// Shared invoice detail: line items, totals, PDF download, and — when a
// signed-link token is available and a balance is owed — a Pay button that
// starts checkout via POST /api/invoices/checkout { token }.
// Used by the admin list, the client portal, and the public /invoice/[token].

import { useState } from "react";
import {
  type Invoice, displayStatus, downloadInvoicePdf, invoiceLabel,
  isPayable, startInvoiceCheckout,
} from "@/lib/invoices/invoice";
import { Badge, btnGhost, btnGreen, card, fmtDate, money } from "@/app/components/backoffice/shared";
import { InvoicePreviewModal } from "./InvoicePreviewModal";

export function InvoiceView({
  invoice,
  payToken,
  showPay = true,
}: {
  invoice: Invoice;
  /** Signed-link token for checkout; defaults to invoice.public_token. */
  payToken?: string | null;
  showPay?: boolean;
}) {
  const [busy, setBusy] = useState<"" | "pay" | "pdf">("");
  const [error, setError] = useState("");
  const [preview, setPreview] = useState(false);
  const token = payToken ?? invoice.public_token;
  const status = displayStatus(invoice);

  async function pay() {
    if ((!token && !invoice.id) || busy) return;
    setBusy("pay");
    setError("");
    try {
      window.location.href = await startInvoiceCheckout(token, invoice.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Online payment could not be started.");
      setBusy("");
    }
  }

  async function pdf() {
    if (busy) return;
    setBusy("pdf");
    setError("");
    try {
      await downloadInvoicePdf(invoice);
    } catch {
      setError("The PDF could not be generated. Please try again.");
    } finally {
      setBusy("");
    }
  }

  return (
    <article className={card} aria-label={`Invoice ${invoiceLabel(invoice)}`}>
      <div className="flex flex-wrap items-start gap-2 border-b-2 border-[#0a1f44] pb-4">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            iVIbeZ Solutions LLC
          </p>
          <h2 className="text-xl font-bold text-[#0a1f44]">Invoice {invoiceLabel(invoice)}</h2>
          {(invoice.client_name || invoice.client_email) && (
            <p className="mt-1 break-words text-sm text-slate-600">
              Billed to {[invoice.client_name, invoice.client_email].filter(Boolean).join(" · ")}
            </p>
          )}
          {invoice.billing_address && (
            <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-600">
              {invoice.billing_address}
            </p>
          )}
        </div>
        <div className="ml-auto text-right">
          <Badge text={status} />
          <p className="mt-2 text-xs text-slate-500">
            Issued {fmtDate(invoice.issue_date)}
            <br />
            Due {fmtDate(invoice.due_date)}
          </p>
        </div>
      </div>

      <div tabIndex={0} role="region" aria-label="Scrollable invoice line items" className="mt-4 overflow-x-auto">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Invoice line items</caption>
          <thead>
            <tr className="border-b bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <th scope="col" className="px-3 py-2">Description</th>
              <th scope="col" className="px-3 py-2 text-right">Qty</th>
              <th scope="col" className="px-3 py-2 text-right">Unit price</th>
              <th scope="col" className="px-3 py-2 text-right">Amount</th>
            </tr>
          </thead>
          <tbody>
            {invoice.line_items.length === 0 ? (
              <tr><td colSpan={4} className="px-3 py-4 text-center text-slate-500">No line items.</td></tr>
            ) : invoice.line_items.map((item, i) => (
              <tr key={i} className="border-b">
                <td className="px-3 py-2">{item.description}</td>
                <td className="px-3 py-2 text-right">{item.quantity}</td>
                <td className="px-3 py-2 text-right">{money(item.unit_price)}</td>
                <td className="px-3 py-2 text-right">{money(item.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <dl className="ml-auto mt-4 w-full max-w-xs space-y-1 text-sm">
        <div className="flex justify-between"><dt className="text-slate-500">Subtotal</dt><dd>{money(invoice.subtotal)}</dd></div>
        {invoice.discount_amount > 0 && (
          <div className="flex justify-between"><dt className="text-slate-500">Discount</dt><dd>-{money(invoice.discount_amount)}</dd></div>
        )}
        {(invoice.tax_amount > 0 || invoice.tax_rate > 0) && (
          <div className="flex justify-between">
            <dt className="text-slate-500">Tax ({invoice.tax_rate}%)</dt><dd>{money(invoice.tax_amount)}</dd>
          </div>
        )}
        <div className="flex justify-between border-t pt-1 font-semibold text-[#0a1f44]">
          <dt>Total</dt><dd>{money(invoice.total)}</dd>
        </div>
        {invoice.amount_paid > 0 && (
          <div className="flex justify-between"><dt className="text-slate-500">Amount paid</dt><dd>-{money(invoice.amount_paid)}</dd></div>
        )}
        <div className="flex justify-between text-base font-bold text-[#0a1f44]">
          <dt>Balance due</dt><dd>{money(invoice.balance_due)}</dd>
        </div>
      </dl>

      {invoice.notes && (
        <p className="mt-4 whitespace-pre-wrap rounded bg-slate-50 px-4 py-3 text-sm text-slate-600">
          {invoice.notes}
        </p>
      )}
      {status === "paid" && (
        <p role="status" className="mt-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          Paid{invoice.paid_at ? ` on ${fmtDate(invoice.paid_at)}` : ""}. Thank you.
        </p>
      )}
      {error && (
        <p role="alert" className="mt-4 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </p>
      )}

      <div className="mt-5 flex flex-wrap gap-2">
        {showPay && isPayable(invoice) && (token || invoice.id) && (
          <button type="button" className={btnGreen} onClick={pay} disabled={busy !== ""}>
            {busy === "pay" ? "Opening secure checkout…" : `Pay ${money(invoice.balance_due)} online`}
          </button>
        )}
        <button type="button" className={btnGreen} onClick={() => setPreview(true)}>
          Preview invoice
        </button>
        <button type="button" className={btnGhost} onClick={pdf} disabled={busy !== ""}>
          {busy === "pdf" ? "Preparing PDF…" : "Download PDF"}
        </button>
      </div>
      {preview && (
        <InvoicePreviewModal invoice={invoice} onClose={() => setPreview(false)} />
      )}
    </article>
  );
}
