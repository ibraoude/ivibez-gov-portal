// app/(protected)/quotes/page.tsx — all client quotes in one list.
// Quote detail/actions live on the linked service request / contract
// (Quote & profit panel); rows here are clickable to that record.
"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { useProfile } from "@/app/components/backoffice/shared";
import { QuotePreviewModal } from "@/app/components/quotes/QuotePreviewModal";

const supabase = createClient();
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const money = (v: number) => new Intl.NumberFormat(undefined, {
  style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(v);
const FILTERS = ["all", "draft", "sent", "approved", "converted", "declined", "expired"] as const;

export default function QuotesPage() {
  const { profile, loading } = useProfile();
  const [quotes, setQuotes] = useState<Row[] | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("all");
  const [search, setSearch] = useState("");
  const [preview, setPreview] = useState<Row | null>(null);
  const canSee = Boolean(profile?.canSeeValues);

  useEffect(() => {
    if (loading || !canSee) return;
    let q: any = supabase.from("client_quotes") // eslint-disable-line @typescript-eslint/no-explicit-any
      .select("id,quote_number,client_name,client_email,title,scope,amount,status,valid_until,sent_at,service_request_id,contract_id,created_at")
      .order("created_at", { ascending: false }).limit(500);
    if (profile?.org_id) q = q.eq("org_id", profile.org_id);
    q.then(({ data, error: e }: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      if (e) { setError("Quotes could not load. Run migration 0032 in this database, then refresh."); setQuotes([]); }
      else setQuotes(data ?? []);
    });
  }, [loading, canSee, profile?.org_id]);

  const shown = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (quotes ?? []).filter((q) => {
      const derivedExpired = q.status === "sent" && q.valid_until &&
        new Date(q.valid_until).getTime() < Date.now();
      if (filter === "expired" ? !derivedExpired && q.status !== "expired"
          : filter !== "all" && q.status !== filter) return false;
      if (!term) return true;
      return [q.quote_number, q.client_name, q.client_email, q.title]
        .some((v) => String(v ?? "").toLowerCase().includes(term));
    });
  }, [quotes, filter, search]);

  if (loading) return <main className="p-6 text-sm text-slate-500">Loading quotes…</main>;
  if (!canSee) return (
    <main className="p-6">
      <h1 className="text-2xl font-bold text-[#0a1f44]">Quotes</h1>
      <p className="mt-2 text-sm text-slate-600">Quotes are visible to admin and assigned managers only.</p>
    </main>
  );

  const sentTotal = (quotes ?? []).filter((q) => q.status === "sent")
    .reduce((s, q) => s + Number(q.amount ?? 0), 0);
  const approvedTotal = (quotes ?? []).filter((q) => ["approved", "converted"].includes(q.status))
    .reduce((s, q) => s + Number(q.amount ?? 0), 0);

  return (
    <main className="w-full min-w-0 space-y-5 p-4 sm:p-6">
      <header className="rounded-2xl bg-[#0a1f44] px-6 py-6 text-white">
        <h1 className="text-2xl font-bold sm:text-3xl">Quotes</h1>
        <p className="mt-1 text-sm text-slate-300">
          Every client quote in one place. Open one to see it on its service
          request or contract, where you can edit, send and convert it.
          Create a quote from a service request.
        </p>
        <p className="mt-3 text-sm">
          <span className="font-semibold text-emerald-300">{money(sentTotal)}</span> sent awaiting decision
          {" · "}<span className="font-semibold text-emerald-300">{money(approvedTotal)}</span> approved
        </p>
      </header>

      <div className="flex flex-wrap items-center gap-2">
        {FILTERS.map((f) => (
          <button key={f} type="button" onClick={() => setFilter(f)} aria-pressed={filter === f}
            className={`min-h-11 rounded-lg px-3 py-2 text-sm font-medium capitalize focus:outline-none focus:ring-2 focus:ring-emerald-500 ${filter === f ? "bg-emerald-700 text-white" : "border border-slate-300 bg-white text-slate-700"}`}>
            {f}
          </button>
        ))}
        <label className="sr-only" htmlFor="quote-search">Search quotes</label>
        <input id="quote-search" value={search} onChange={(e) => setSearch(e.target.value)}
          placeholder="Search number, client, title…"
          className="min-h-11 min-w-56 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-base sm:text-sm" />
      </div>

      {error && <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">{error}</p>}
      {quotes === null ? <p className="text-sm text-slate-500" aria-busy="true">Loading quotes…</p>
        : shown.length === 0 ? <p className="text-sm text-slate-500">No quotes match. Create one from a service request (Requests → open request → Quote &amp; profit).</p>
        : (
          <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-white">
            {shown.map((q) => {
              const href = q.contract_id ? `/contracts/${q.contract_id}`
                : q.service_request_id ? `/requests/${q.service_request_id}` : "/requests";
              const expired = q.status === "sent" && q.valid_until &&
                new Date(q.valid_until).getTime() < Date.now();
              return (
                <li key={q.id} className="flex flex-wrap items-center gap-2 px-2 hover:bg-slate-50">
                  <Link href={href}
                    className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-3 px-3 py-4 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-emerald-500">
                    <span className="min-w-0">
                      <span className="block truncate font-semibold text-[#0a1f44]">
                        {q.quote_number ?? "Quote"} · {q.client_name ?? q.title ?? "Client"}
                      </span>
                      <span className="block text-sm text-slate-500">
                        {q.title ?? ""}{q.client_email ? ` · ${q.client_email}` : ""}
                        {q.valid_until ? ` · valid to ${new Date(`${q.valid_until}T12:00:00`).toLocaleDateString()}` : ""}
                      </span>
                    </span>
                    <span className="flex items-center gap-3">
                      <span className={`rounded-full px-2.5 py-1 text-xs font-semibold capitalize ${expired ? "bg-red-100 text-red-800" : q.status === "approved" || q.status === "converted" ? "bg-emerald-100 text-emerald-800" : q.status === "sent" ? "bg-blue-100 text-blue-800" : "bg-slate-100 text-slate-700"}`}>
                        {expired ? "expired" : q.status}
                      </span>
                      <span className="text-lg font-bold text-[#0a1f44]">{money(Number(q.amount ?? 0))}</span>
                    </span>
                  </Link>
                  <button type="button" onClick={() => setPreview(q)}
                    className="min-h-11 shrink-0 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 focus:outline-none focus:ring-2 focus:ring-emerald-500">
                    Preview quote
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      {preview && (
        <QuotePreviewModal
          quote={{
            quoteNumber: preview.quote_number, clientName: preview.client_name,
            clientEmail: preview.client_email, title: preview.title, scope: preview.scope,
            amount: preview.amount, status: preview.status, validUntil: preview.valid_until,
            sentAt: preview.sent_at, createdAt: preview.created_at,
          }}
          onClose={() => setPreview(null)}
        />
      )}
    </main>
  );
}
