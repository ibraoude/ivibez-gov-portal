"use client";

// Client invoices: own/company invoices only, view / pay online / PDF.
// Primary read is the invoices API (server-scoped to the caller);
// the direct-read fallback adds company team ids/emails so company
// invoices appear once 0039 RLS allows them. Pay uses the invoice's
// signed token via InvoiceView, same as the public /invoice/[token]
// link, so login and link behave alike. Draft/void never show.

import { useCallback, useEffect, useMemo, useState } from "react";
import { input, Badge, Empty, fmtDate, money } from "@/app/components/backoffice/shared";
import {
  Hero, Kpi, Notice, ClientSectionNav, ClientPageShell, useClientPortal, clientCan,
  escLike, supabase, pageWrap, panel, panelTitle,
} from "@/app/components/backoffice/client-system";
import { InvoiceView } from "@/app/components/invoices/InvoiceView";
import {
  type Invoice, displayStatus, invoiceApi, invoiceLabel,
  isMissingInvoicesTable, normalizeInvoice,
} from "@/lib/invoices/invoice";

export default function ClientInvoicesPage() {
  const { profile, scope, loading, isContractor } = useClientPortal();
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [notSetUp, setNotSetUp] = useState(false);

  const load = useCallback(async () => {
    if (!profile || !scope) return;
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
    // Fallback: direct reads (RLS-scoped), own + company team.
    const base = () => supabase.from("invoices").select("*");
    const queries = [
      base().in("client_profile_id", scope.profileIds),
      ...scope.emails.map((email) => base().ilike("billing_email", escLike(email))),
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
  }, [profile, scope]);

  // Also covers returning from checkout (?paid=1): load re-reads status.
  // Initial fetch from Supabase (external system).
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load(); }, [load]);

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

  return (
    <ClientPageShell loading={loading} isContractor={isContractor} profile={profile}>
      <div className={pageWrap}>
        <Hero eyebrow="Client portal" title="My invoices"
          sub="View, download, and pay your iVIbeZ invoices online. The same invoice is in your email if you prefer the secure link." />
        <ClientSectionNav />
        {scope?.company && !clientCan(scope.myTeamRole, "view_billing") && (
          <Notice kind="info">
            Your team role does not include company billing, so only
            invoices sent to you personally appear here.
          </Notice>
        )}
        {notSetUp && (
          <Notice kind="info">
            Invoicing is not set up yet. Your contract billing status still
            shows on your contracts.
          </Notice>
        )}

        <div className="grid grid-cols-2 gap-4 xl:grid-cols-4" aria-label="Invoice summary">
          <Kpi label="Invoices" value={invoices.length} />
          <Kpi label="Outstanding balance" value={money(outstanding)}
            tone={outstanding > 0 ? "amber" : "green"} />
          <Kpi label="Overdue" tone={invoices.some((i) => displayStatus(i) === "overdue") ? "red" : "green"}
            value={invoices.filter((i) => displayStatus(i) === "overdue").length} />
          <Kpi label="Paid" tone="green"
            value={invoices.filter((i) => displayStatus(i) === "paid").length} />
        </div>

        <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_520px]">
          <section className={panel} aria-labelledby="my-invoice-list">
            <h2 id="my-invoice-list" className={panelTitle}>Invoices</h2>
            <div className="mt-4 flex flex-wrap gap-2">
              <label htmlFor="my-invoice-search" className="sr-only">Search my invoices</label>
              <input id="my-invoice-search" type="search"
                className={`${input} min-h-11 min-w-0 flex-1 sm:max-w-xs`}
                placeholder="Search invoice number or service…"
                value={search} onChange={(e) => setSearch(e.target.value)} />
              <label htmlFor="my-invoice-status" className="sr-only">Filter by status</label>
              <select id="my-invoice-status" className={`${input} min-h-11 w-auto`}
                value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                <option value="all">All statuses</option>
                <option value="sent">Sent</option>
                <option value="viewed">Viewed</option>
                <option value="partially_paid">Partially paid</option>
                <option value="overdue">Overdue</option>
                <option value="paid">Paid</option>
              </select>
            </div>
            {shown.length === 0 ? (
              <Empty text={invoices.length
                ? "No invoices match your search or filter."
                : "No invoices yet. When iVIbeZ sends you an invoice, it will appear here and by email."} />
            ) : (
              <ul className="mt-4 grid gap-3 2xl:grid-cols-2">
                {shown.map((inv) => (
                  <li key={inv.id}>
                    <button type="button" onClick={() => setSelectedId(inv.id)}
                      aria-current={selected?.id === inv.id || undefined}
                      className={`min-h-11 w-full rounded-2xl border p-4 text-left transition hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-emerald-700 ${
                        selected?.id === inv.id
                          ? "border-[#15803d] bg-emerald-50" : "border-slate-200"}`}>
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-[#0a1f44]">{invoiceLabel(inv)}</span>
                        <Badge text={displayStatus(inv)} />
                        <span className="ml-auto font-bold text-[#0a1f44]">
                          {money(inv.balance_due)}
                        </span>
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
              : <section className={panel}>
                  <Empty text="Select an invoice to view, pay, or download it." />
                </section>}
          </div>
        </div>
      </div>
    </ClientPageShell>
  );
}
