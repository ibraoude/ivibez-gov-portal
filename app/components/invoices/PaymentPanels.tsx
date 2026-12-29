"use client";

// Invoice payments visibility (Task B): per-invoice payments list,
// recent-payments panel for the invoices page, and the dashboard
// collected-this-month KPI. All data comes from
// GET /api/invoices/payments, which scopes server-side (admin all,
// manager assigned only, employee none) — these components only
// render what the API returns and hide on 403.

import { useEffect, useState } from "react";
import Link from "next/link";
import { Badge, Empty, Stat, btnGhost, card, money } from "@/app/components/backoffice/shared";
import { invoiceApi } from "@/lib/invoices/invoice";

export type InvoicePayment = {
  id: string;
  invoiceId: string;
  invoiceNumber: string | null;
  billingName: string | null;
  amountCents: number;
  currency: string;
  status: string;
  method: string;
  receiptUrl: string | null;
  failureReason: string | null;
  paidAt: string | null;
  createdAt: string;
};

type PaymentsSummary = {
  collectedCents: number;
  paymentCount: number;
  monthStart: string;
  truncated: boolean;
} | null;

function usePayments(query: string) {
  const [rows, setRows] = useState<InvoicePayment[] | null>(null);
  const [summary, setSummary] = useState<PaymentsSummary>(null);
  const [error, setError] = useState("");
  const [forbidden, setForbidden] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const api = await invoiceApi(`/api/invoices/payments${query}`).catch(() => null);
      if (cancelled) return;
      if (!api) {
        setError("Payments could not be loaded.");
        setRows([]);
        return;
      }
      if (api.status === 403) {
        setForbidden(true);
        setRows([]);
        return;
      }
      if (!api.ok) {
        setError(String(api.data.error ?? "Payments could not be loaded."));
        setRows([]);
        return;
      }
      setRows(Array.isArray(api.data.rows) ? (api.data.rows as InvoicePayment[]) : []);
      setSummary((api.data.summary as PaymentsSummary) ?? null);
    })();
    return () => {
      cancelled = true;
    };
  }, [query]);

  return { rows, summary, error, forbidden };
}

const fmtDateTime = (v: string | null | undefined) =>
  v
    ? new Date(v).toLocaleString(undefined, {
        month: "short", day: "numeric", year: "numeric",
        hour: "numeric", minute: "2-digit",
      })
    : "—";

const signedAmount = (p: InvoicePayment) =>
  `${p.status === "refunded" ? "−" : ""}${money(p.amountCents / 100)}`;

function PaymentsTable({
  rows,
  showInvoice,
  onSelectInvoice,
}: {
  rows: InvoicePayment[];
  showInvoice?: boolean;
  onSelectInvoice?: (invoiceId: string) => void;
}) {
  return (
    <div tabIndex={0} role="region" aria-label="Scrollable payments list" className="mt-3 overflow-x-auto">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">Invoice payments</caption>
        <thead>
          <tr className="border-b bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
            <th scope="col" className="px-3 py-2">Date</th>
            {showInvoice && <th scope="col" className="px-3 py-2">Invoice</th>}
            <th scope="col" className="px-3 py-2 text-right">Amount</th>
            <th scope="col" className="px-3 py-2">Method</th>
            <th scope="col" className="px-3 py-2">Status</th>
            <th scope="col" className="px-3 py-2">Receipt</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.id} className="border-b">
              <td className="whitespace-nowrap px-3 py-2">{fmtDateTime(p.paidAt)}</td>
              {showInvoice && (
                <td className="px-3 py-2">
                  {onSelectInvoice ? (
                    <button
                      type="button"
                      className="font-semibold text-[#0a1f44] underline-offset-2 hover:underline"
                      aria-label={`View invoice ${p.invoiceNumber ?? p.invoiceId}`}
                      onClick={() => onSelectInvoice(p.invoiceId)}
                    >
                      {p.invoiceNumber ?? "Invoice"}
                    </button>
                  ) : (
                    <span className="font-semibold text-[#0a1f44]">{p.invoiceNumber ?? "—"}</span>
                  )}
                  {p.billingName && (
                    <span className="block max-w-[180px] truncate text-xs text-slate-500">{p.billingName}</span>
                  )}
                </td>
              )}
              <td className="px-3 py-2 text-right font-semibold">{signedAmount(p)}</td>
              <td className="px-3 py-2 capitalize">{p.method}</td>
              <td className="px-3 py-2">
                <Badge text={p.status} />
                {p.status === "failed" && p.failureReason && (
                  <span className="block max-w-[200px] text-xs text-red-700">{p.failureReason}</span>
                )}
              </td>
              <td className="px-3 py-2">
                {p.receiptUrl ? (
                  <a
                    href={p.receiptUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-medium text-emerald-700 underline-offset-2 hover:underline"
                  >
                    Receipt
                  </a>
                ) : (
                  <span className="text-slate-400">—</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Payments recorded against one invoice (invoice detail column). */
export function InvoicePaymentsList({ invoiceId }: { invoiceId: string }) {
  const { rows, error, forbidden } = usePayments(
    `?invoiceId=${encodeURIComponent(invoiceId)}`
  );
  if (forbidden) return null;
  return (
    <section className={card} aria-labelledby="invoice-payments">
      <h2 id="invoice-payments" className="font-bold text-[#0a1f44]">Payments</h2>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>
      ) : rows === null ? (
        <p className="mt-2 text-sm text-slate-500">Loading payments…</p>
      ) : rows.length === 0 ? (
        <Empty text="No payments recorded for this invoice yet. Stripe payments appear here automatically when the client pays." />
      ) : (
        <PaymentsTable rows={rows} />
      )}
    </section>
  );
}

/** Recent payments across invoices (invoices page panel). */
export function RecentInvoicePayments({
  managerOnly,
  onSelectInvoice,
}: {
  managerOnly?: boolean;
  onSelectInvoice?: (invoiceId: string) => void;
}) {
  const { rows, error, forbidden } = usePayments("?limit=10");
  if (forbidden) return null;
  return (
    <section className={`${card} mt-6`} aria-labelledby="recent-payments">
      <h2 id="recent-payments" className="font-bold text-[#0a1f44]">
        Recent payments{managerOnly ? " (assigned invoices)" : ""}
      </h2>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>
      ) : rows === null ? (
        <p className="mt-2 text-sm text-slate-500">Loading payments…</p>
      ) : rows.length === 0 ? (
        <Empty text="No invoice payments yet. When a client pays by card, the payment shows up here." />
      ) : (
        <PaymentsTable rows={rows} showInvoice onSelectInvoice={onSelectInvoice} />
      )}
    </section>
  );
}

/**
 * Dashboard KPI: collected this month + latest payments. Render only
 * when the caller may see values (admin/manager, not employee view);
 * the API enforces the same scope and this hides on 403 regardless.
 */
export function DashboardInvoicePayments({ managerOnly }: { managerOnly?: boolean }) {
  const { rows, summary, error, forbidden } = usePayments("?limit=5&summary=1");
  if (forbidden) return null;
  const monthLabel = new Date().toLocaleDateString(undefined, {
    month: "long", year: "numeric",
  });
  return (
    <section aria-labelledby="dashboard-invoice-payments" className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <h2 id="dashboard-invoice-payments" className="text-xl font-semibold text-[#0a1f44]">
          Invoice payments{managerOnly ? " (assigned)" : ""}
        </h2>
        <Link href="/invoices" prefetch={false} className={btnGhost}>
          Open invoices
        </Link>
      </div>
      {error ? (
        <p role="alert" className="rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Stat
              label={`Collected in ${monthLabel}`}
              value={summary ? money(summary.collectedCents / 100) : "—"}
              accent
            />
            <Stat
              label="Payments this month"
              value={summary ? summary.paymentCount : "—"}
            />
          </div>
          <div className={card}>
            <h3 className="font-bold text-[#0a1f44]">Recent invoice payments</h3>
            {rows === null ? (
              <p className="mt-2 text-sm text-slate-500">Loading payments…</p>
            ) : rows.length === 0 ? (
              <Empty text="No invoice payments yet." />
            ) : (
              <PaymentsTable rows={rows} showInvoice />
            )}
          </div>
        </>
      )}
    </section>
  );
}
