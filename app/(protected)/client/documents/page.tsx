"use client";

// Client documents: documents iVIbeZ has shared with the client or
// their company (client_visible only), plus completion documents and
// deliverables on their contracts. Hidden/internal documents never
// load here.

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { input, Empty, fmtDate } from "@/app/components/backoffice/shared";
import {
  Hero, Kpi, Notice, ClientSectionNav, ClientPageShell,
  useClientPortal, loadClientContracts, loadClientDocuments,
  pageWrap, panel, panelTitle, type ClientDoc,
} from "@/app/components/backoffice/client-system";

export default function ClientDocumentsPage() {
  const { profile, scope, loading, isContractor } = useClientPortal();
  const [docs, setDocs] = useState<ClientDoc[]>([]);
  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState("all");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!scope) return;
    try {
      const contracts = await loadClientContracts(scope);
      setDocs(await loadClientDocuments(scope, contracts));
    } catch {
      setError("Your documents could not load. Refresh the page to try again.");
    }
  }, [scope]);

  // Initial fetch from Supabase (external system).
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load(); }, [load]);

  const kinds = [...new Set(docs.map((d) => d.kind))];
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return docs.filter((d) =>
      (kindFilter === "all" || d.kind === kindFilter) &&
      (!q || [d.title, d.kind, d.contractTitle]
        .some((v) => v?.toLowerCase().includes(q))));
  }, [docs, search, kindFilter]);

  return (
    <ClientPageShell loading={loading} isContractor={isContractor} profile={profile}>
      <div className={pageWrap}>
        <Hero eyebrow="Client portal" title="My documents"
          sub="Agreements, completion documents and deliverables iVIbeZ has shared with you." />
        <ClientSectionNav />
        {error && <Notice kind="error">{error}</Notice>}

        <div className="grid grid-cols-2 gap-4 xl:grid-cols-4" aria-label="Document summary">
          <Kpi label="Documents" value={docs.length} />
          <Kpi label="Shared with you"
            value={docs.filter((d) => d.id.startsWith("s-")).length} tone="green" />
          <Kpi label="Completion documents"
            value={docs.filter((d) => d.id.startsWith("c-")).length} />
          <Kpi label="Deliverables"
            value={docs.filter((d) => d.id.startsWith("d-")).length} />
        </div>

        <section className={panel} aria-labelledby="my-documents">
          <h2 id="my-documents" className={panelTitle}>Documents</h2>
          <div className="mt-4 flex flex-wrap gap-2">
            <label htmlFor="doc-search" className="sr-only">Search documents</label>
            <input id="doc-search" type="search"
              className={`${input} min-h-11 min-w-0 flex-1 sm:max-w-xs`}
              placeholder="Search title or contract…"
              value={search} onChange={(e) => setSearch(e.target.value)} />
            <label htmlFor="doc-kind" className="sr-only">Filter by type</label>
            <select id="doc-kind" className={`${input} min-h-11 w-auto capitalize`}
              value={kindFilter} onChange={(e) => setKindFilter(e.target.value)}>
              <option value="all">All types</option>
              {kinds.map((k) => <option key={k} value={k}>{k}</option>)}
            </select>
          </div>

          {shown.length === 0
            ? <Empty text={docs.length
                ? "No documents match your search."
                : "No documents shared with you yet. Signed agreements and completion documents will appear here."} />
            : <ul className="mt-4 grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
                {shown.map((d) => (
                  <li key={d.id} className="flex min-w-0 flex-col rounded-2xl border border-slate-200 p-4">
                    <span className="break-words font-semibold text-[#0a1f44]">{d.title}</span>
                    <span className="mt-1 text-xs capitalize text-slate-500">
                      {d.kind} · {fmtDate(d.created_at)}
                    </span>
                    {d.contractId && (
                      <Link href={`/client/contracts/${d.contractId}`}
                        className="mt-2 inline-flex min-h-11 items-center break-words text-sm font-semibold text-[#15803d] underline focus-visible:outline-2 focus-visible:outline-emerald-700">
                        {d.contractTitle || "View contract"}
                      </Link>
                    )}
                    <span className="mt-auto pt-3">
                      {d.url
                        ? <a href={d.url} target="_blank" rel="noopener noreferrer"
                            className="inline-flex min-h-11 items-center rounded-xl bg-[#15803d] px-4 py-2 text-sm font-semibold text-white transition hover:bg-[#166534] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0a1f44]"
                            aria-label={`Open document ${d.title} (opens in new tab)`}>
                            Open document
                          </a>
                        : <span className="text-sm text-slate-500">
                            Ask iVIbeZ for a copy of this document.
                          </span>}
                    </span>
                  </li>
                ))}
              </ul>}
        </section>
      </div>
    </ClientPageShell>
  );
}
