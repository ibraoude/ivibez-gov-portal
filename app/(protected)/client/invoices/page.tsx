"use client";

// Client portal invoices: own invoices only (client_id = user, org, or
// client_email match — RLS is the real gate), view / pay online / PDF.
// Pay uses the invoice's signed token via POST /api/invoices/checkout,
// same as the public /invoice/[token] link, so login and link behave alike.

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  supabase, useProfile, input, card,
  PageHeader, Stat, Badge, Empty, money, fmtDate,
} from "@/app/components/backoffice/shared";
import { InvoiceView } from "@/app/components/invoices/InvoiceView";
import {
  type Invoice, displayStatus, invoiceApi, invoiceLabel,
  isMissingInvoicesTable, normalizeInvoice,
} from "@/lib/invoices/invoice";

const escLike = (v: string) =>
  v.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");

export default function ClientInvoicesPage() {
  const { profile, loading } = useProfile();
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [notSetUp, setNotSetUp] = useState(false);

  const load = useCallback(async () => {
    if (!profile) return;
    // Primary: invoices API (client = own invoices only, server-scoped).
    const api = await invoiceApi("/api/invoices?pageSize=100").catch(() => null);
    if (api?.ok && Array.isArray(api.data.rows)) {
      setNotSetUp(false);
      setInvoices(
        (api.data.rows as Record<string, unknown>[])
          .map((r) => normalizeInvoice(r))
          .filter((inv) => inv.status !== "draft" && inv.status !== "void"),
      );
      return;
    }
    if (api && api.status !== 404 && api.status !== 405) {
      if (isMissingInvoicesTable(String(api.data.error ?? ""))) setNotSetUp(true);
      setInvoices([]);
      return;
    }
    // Fallback: direct reads (RLS-scoped).
    const base = () => supabase.from("invoices").select("*");
    const queries = [
      base().eq("client_profile_id", profile.id),
      ...(profile.email ? [base().ilike("billing_email", escLike(profile.email))] : []),
    ];
    const results = await Promise.all(queries);
    if (results.every((r) => r.error)) {
      if (results.some((r) => r.error && isMissingInvoicesTable(r.error.message))) {
        setNotSetUp(true);
      }
      setInvoices([]);
      return;
    }
    setNotSetUp(false);
    const byId = new Map<string, Invoice>();
    for (const r of results) {
      for (const row of r.data ?? []) {
        const inv = normalizeInvoice(row as Record<string, unknown>);
        if (inv.status !== "draft" && inv.status !== "void") byId.set(inv.id, inv);
      }
    }
    setInvoices(
      [...byId.values()].sort((a, b) =>
        String(b.created_at ?? "").localeCompare(String(a.created_at ?? ""))),
    );
  }, [profile]);

  // Also covers returning from checkout (?paid=1): load re-reads status.
  useEffect(() => {
    if (!profile) return;
    let cancelled = false;
    void (async () => { if (!cancelled) await load(); })();
    return () => { cancelled = true; };
  }, [profile, load]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return invoices.filter((inv) =>
      (statusFilter === "all" || displayStatus(inv) === statusFilter) &&
      (!q || [invoiceLabel(inv), displayStatus(inv),
        ...inv.line_items.map((i) => i.description)]
        .some((v) => v.toLowerCase().includes(q))));
  }, [invoices, search, statusFilter]);

  const selected = invoices.find((i) => i.id === selectedId) ?? shown[0] ?? null;

  // Line items live in a separate table — fetch detail for the open invoice.
  const selectedKey = selected && selected.line_items.length === 0 ? selected.id : null;
  useEffect(() => {
    if (!selectedKey) return;
    let cancelled = false;
    void (async () => {
      const api = await invoiceApi(`/api/invoices/${selectedKey}`).catch(() => null);
      if (cancelled || !api?.ok) return;
      const detail = normalizeInvoice({
        ...((api.data.invoice ?? {}) as Record<string, unknown>),
        lineItems: api.data.lineItems,
      });
      setInvoices((prev) => prev.map((i) => (i.id === detail.id ? detail : i)));
    })();
    return () => { cancelled = true; };
  }, [selectedKey]);
  const outstanding = invoices
    .filter((i) => ["sent", "viewed", "partially_paid", "overdue"].includes(displayStatus(i)))
    .reduce((s, i) => s + i.balance_due, 0);

  if (loading) return <p className="p-8 text-slate-500">Loading…</p>;
  if (!profile) return <div className="mx-auto max-w-3xl p-6"><Empty text="Sign in to see your invoices." /></div>;

  return (
    <div className="mx-auto max-w-7xl p-4 sm:p-6">
      <PageHeader title="My invoices"
        sub="View, download, and pay your iVIbeZ invoices online." />
      <p className="mb-4 text-sm">
        <Link href="/client" className="text-emerald-700 underline">← Back to client portal</Link>
      </p>
      {notSetUp && (
        <p role="status" className="mb-4 rounded border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Invoicing is not set up yet. Your contract billing still shows in the client portal.
        </p>
      )}

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-3">
        <Stat label="Invoices" value={invoices.length} accent />
        <Stat label="Outstanding balance" value={money(outstanding)} />
        <Stat label="Paid" value={invoices.filter((i) => displayStatus(i) === "paid").length} />
      </div>

      <div className="mb-6 flex flex-wrap gap-2">
        <label htmlFor="my-invoice-search" className="sr-only">Search my invoices</label>
        <input id="my-invoice-search" type="search" className={`${input} min-w-0 flex-1 sm:max-w-xs`}
          placeholder="Search invoice number or service…"
          value={search} onChange={(e) => setSearch(e.target.value)} />
        <label htmlFor="my-invoice-status" className="sr-only">Filter by status</label>
        <select id="my-invoice-status" className={`${input} w-auto`} value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="all">All statuses</option>
          <option value="sent">Sent</option>
          <option value="viewed">Viewed</option>
          <option value="partially_paid">Partially paid</option>
          <option value="overdue">Overdue</option>
          <option value="paid">Paid</option>
        </select>
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[1fr_460px]">
        <section className={card} aria-labelledby="my-invoice-list">
          <h2 id="my-invoice-list" className="font-bold text-[#0a1f44]">Invoices</h2>
          {shown.length === 0 ? (
            <Empty text={invoices.length
              ? "No invoices match your search or filter."
              : "No invoices yet. When iVIbeZ sends you an invoice, it will appear here and by email."} />
          ) : (
            <ul className="mt-4 space-y-3">
              {shown.map((inv) => (
                <li key={inv.id}>
                  <button type="button" onClick={() => setSelectedId(inv.id)}
                    aria-current={selected?.id === inv.id || undefined}
                    className={`w-full rounded border p-4 text-left hover:bg-slate-50 ${
                      selected?.id === inv.id ? "border-emerald-600 bg-emerald-50" : "border-slate-200"}`}>
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-[#0a1f44]">{invoiceLabel(inv)}</span>
                      <Badge text={displayStatus(inv)} />
                      <span className="ml-auto font-semibold">{money(inv.balance_due)}</span>
                    </span>
                    <span className="mt-1 block text-xs text-slate-500">
                      Issued {fmtDate(inv.issue_date)} · Due {fmtDate(inv.due_date)}
                      {inv.line_items[0] ? ` · ${inv.line_items[0].description}` : ""}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="min-w-0">
          {selected
            ? <InvoiceView invoice={selected} />
            : <section className={card}><Empty text="Select an invoice to view, pay, or download it." /></section>}
        </div>
      </div>
    </div>
  );
}
