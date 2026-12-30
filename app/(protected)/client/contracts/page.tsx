"use client";

// Client contracts: own/company contracts from contracts_visible with
// client-safe columns only (never contract total / contractor cost /
// budget / profit / payout). Each contract opens its progress report
// page; contractor progress there is client-visible rows only.

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { input, Badge, Empty, fmtDate } from "@/app/components/backoffice/shared";
import {
  Hero, Kpi, Notice, ProgressBar, ClientSectionNav, ClientPageShell,
  isActiveContract, useClientPortal, loadClientContracts,
  pageWrap, panel, panelTitle, type ClientContract,
} from "@/app/components/backoffice/client-system";

export default function ClientContractsPage() {
  const { profile, scope, loading, isContractor } = useClientPortal();
  const [contracts, setContracts] = useState<ClientContract[]>([]);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!scope) return;
    try {
      setContracts(await loadClientContracts(scope));
    } catch {
      setError("Your contracts could not load. Refresh the page to try again.");
    }
  }, [scope]);

  // Initial fetch from Supabase (external system).
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load(); }, [load]);

  const statuses = [...new Set(contracts.map((c) => c.status).filter(Boolean))] as string[];
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return contracts.filter((c) =>
      (statusFilter === "all" || (c.status ?? "") === statusFilter) &&
      (!q || [c.title, c.contract_number, c.tracking_id, c.description, c.location, c.status]
        .some((v) => v?.toLowerCase().includes(q))));
  }, [contracts, search, statusFilter]);

  const avgProgress = contracts.length
    ? Math.round(contracts.reduce(
        (s, c) => s + Number(c.progress_percentage ?? 0), 0) / contracts.length)
    : 0;

  return (
    <ClientPageShell loading={loading} isContractor={isContractor} profile={profile}>
      <div className={pageWrap}>
        <Hero eyebrow="Client portal" title="My contracts"
          sub="Your contracts with iVIbeZ and their progress. Open a contract for its progress reports, milestones and documents." />
        <ClientSectionNav />
        {error && <Notice kind="error">{error}</Notice>}

        <div className="grid grid-cols-2 gap-4 xl:grid-cols-4" aria-label="Contract summary">
          <Kpi label="Contracts" value={contracts.length} />
          <Kpi label="Active" value={contracts.filter(isActiveContract).length} tone="green" />
          <Kpi label="Completed"
            value={contracts.filter((c) =>
              /complet|closed/.test(`${c.status ?? ""} ${c.completion_status ?? ""}`.toLowerCase())).length} />
          <Kpi label="Average progress" value={`${avgProgress}%`} />
        </div>

        <section className={panel} aria-labelledby="my-contracts">
          <h2 id="my-contracts" className={panelTitle}>Contracts</h2>
          <div className="mt-4 flex flex-wrap gap-2">
            <label htmlFor="contract-search" className="sr-only">Search contracts</label>
            <input id="contract-search" type="search"
              className={`${input} min-h-11 min-w-0 flex-1 sm:max-w-xs`}
              placeholder="Search title, number, location…"
              value={search} onChange={(e) => setSearch(e.target.value)} />
            <label htmlFor="contract-status" className="sr-only">Filter by status</label>
            <select id="contract-status" className={`${input} min-h-11 w-auto`}
              value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="all">All statuses</option>
              {statuses.map((s) => (
                <option key={s} value={s}>{s.replaceAll("_", " ")}</option>
              ))}
            </select>
          </div>

          {shown.length === 0
            ? <Empty text={contracts.length
                ? "No contracts match your search."
                : "No contracts yet. When iVIbeZ awards work for you, it will appear here."} />
            : <ul className="mt-4 grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
                {shown.map((c) => (
                  <li key={c.id} className="min-w-0 rounded-2xl border border-slate-200 p-4 transition hover:border-[#15803d] hover:shadow-sm">
                    <Link href={`/client/contracts/${c.id}`}
                      className="block rounded focus-visible:outline-2 focus-visible:outline-emerald-700"
                      aria-label={`Open contract ${c.title || c.contract_number || ""} progress reports`}>
                      <span className="flex flex-wrap items-start gap-2">
                        <span className="min-w-0 flex-1 break-words font-semibold text-[#0a1f44]">
                          {c.title || c.contract_number || "Contract"}
                        </span>
                        {c.status && <Badge text={c.status} />}
                      </span>
                      <span className="mt-1 block text-xs text-slate-500">
                        {[c.contract_number, c.tracking_id, c.location,
                          c.period_start
                            ? `${fmtDate(c.period_start)} – ${fmtDate(c.period_end)}` : null]
                          .filter(Boolean).join(" · ")}
                      </span>
                      {c.description && (
                        <span className="mt-2 line-clamp-2 block whitespace-pre-wrap break-words text-sm text-slate-600">
                          {c.description}
                        </span>
                      )}
                      <span className="mt-3 flex flex-wrap gap-1.5">
                        {c.completion_status && <Badge text={c.completion_status} />}
                        {c.payment_status && <Badge text={c.payment_status} />}
                      </span>
                      {c.progress_percentage != null && (
                        <span className="mt-3 block">
                          <ProgressBar value={Number(c.progress_percentage)} label="Progress" />
                        </span>
                      )}
                      <span className="mt-3 block text-sm font-semibold text-[#15803d]">
                        View progress reports →
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>}
        </section>
      </div>
    </ClientPageShell>
  );
}
