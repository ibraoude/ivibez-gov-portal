"use client";

// Client contract detail + progress reports. The contract is loaded
// through the same own/company scope as the list — a contract that is
// not the client's (or their company's) simply does not exist here.
// Progress is ContractProgress in client mode: client-visible updates,
// photos and milestones only, approved scope changes only, and no
// internal amounts, contractor identity, hours or crew data.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Badge, Empty, fmtDate, money } from "@/app/components/backoffice/shared";
import {
  Hero, Kpi, Notice, ProgressBar, ClientSectionNav, ClientPageShell,
  useClientPortal, loadClientContracts, loadClientQuotes,
  loadClientInvoiceSummaries, loadClientDocuments,
  pageWrap, panel, panelTitle, btnOutline,
  type ClientContract, type ClientQuote, type ClientInvoiceSummary,
  type ClientDoc,
} from "@/app/components/backoffice/client-system";
import ContractProgress from "@/app/components/contracts/ContractProgress";

export default function ClientContractDetailPage() {
  const params = useParams<{ id: string }>();
  const contractId = params?.id ?? "";
  const { profile, scope, loading, isContractor } = useClientPortal();
  const [contract, setContract] = useState<ClientContract | null>(null);
  const [quotes, setQuotes] = useState<ClientQuote[]>([]);
  const [invoices, setInvoices] = useState<ClientInvoiceSummary[]>([]);
  const [docs, setDocs] = useState<ClientDoc[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!scope || !contractId) return;
    try {
      const contracts = await loadClientContracts(scope);
      const mine = contracts.find((c) => c.id === contractId) ?? null;
      setContract(mine);
      if (mine) {
        const [q, inv, d] = await Promise.all([
          loadClientQuotes(scope),
          loadClientInvoiceSummaries(scope),
          loadClientDocuments(scope, contracts),
        ]);
        setQuotes(q.filter((row) => row.contract_id === contractId));
        setInvoices(inv);
        setDocs(d.filter((row) => row.contractId === contractId));
      }
    } catch {
      setError("This contract could not load. Refresh the page to try again.");
    } finally {
      setLoaded(true);
    }
  }, [scope, contractId]);

  useEffect(() => { void load(); }, [load]);

  const outstanding = invoices
    .filter((i) => ["sent", "viewed", "partially_paid", "overdue"].includes(i.status ?? ""))
    .reduce((s, i) => s + Number(i.balance_due_cents ?? 0) / 100, 0);

  return (
    <ClientPageShell loading={loading || !loaded} isContractor={isContractor} profile={profile}>
      <div className={pageWrap}>
        <p className="text-sm">
          <Link href="/client/contracts"
            className="font-semibold text-[#15803d] underline focus-visible:outline-2 focus-visible:outline-emerald-700">
            ← All contracts
          </Link>
        </p>
        {error && <Notice kind="error">{error}</Notice>}

        {!contract ? (
          <section className={panel}>
            <Empty text="This contract is not on your account. If iVIbeZ shared it with a teammate, ask your company admin to check the team, or contact iVIbeZ." />
            <div className="flex justify-center pb-4">
              <Link href="/client/contracts" className={btnOutline}>Back to my contracts</Link>
            </div>
          </section>
        ) : (
          <>
            <Hero eyebrow="Contract" title={contract.title || contract.contract_number || "Contract"}
              sub={[
                contract.contract_number, contract.tracking_id, contract.location,
                contract.period_start
                  ? `${fmtDate(contract.period_start)} – ${fmtDate(contract.period_end)}` : null,
              ].filter(Boolean).join(" · ")}
              actions={<Link href="/client/invoices" className={btnOutline}>Invoices</Link>}>
              <div className="flex flex-wrap items-center gap-1.5" aria-label="Contract status">
                {contract.status && <Badge text={contract.status} />}
                {contract.completion_status && <Badge text={contract.completion_status} />}
                {contract.payment_status && <Badge text={contract.payment_status} />}
                {contract.client_approval_status && (
                  <Badge text={`client ${contract.client_approval_status}`} />
                )}
              </div>
            </Hero>
            <ClientSectionNav />

            <div className="grid grid-cols-2 gap-4 xl:grid-cols-4" aria-label="Contract summary">
              <Kpi label="Progress"
                value={`${Math.round(Number(contract.progress_percentage ?? 0))}%`} tone="green" />
              <Kpi label="Quote" href="/client/quotes"
                value={quotes.length ? money(quotes[0].amount) : "—"}
                hint={quotes.length
                  ? `${quotes[0].quote_number ?? "Quote"} · ${quotes[0].status.replaceAll("_", " ")}`
                  : "No quote linked"} />
              <Kpi label="Outstanding balance" value={money(outstanding)}
                tone={outstanding > 0 ? "amber" : "green"} href="/client/invoices"
                hint="Across your invoices" />
              <Kpi label="Documents" value={docs.length} href="/client/documents" />
            </div>

            {contract.description && (
              <section className={panel} aria-labelledby="contract-scope">
                <h2 id="contract-scope" className={panelTitle}>Scope</h2>
                <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-600">
                  {contract.description}
                </p>
                {contract.progress_percentage != null && (
                  <div className="mt-4">
                    <ProgressBar value={Number(contract.progress_percentage)}
                      label="Overall progress" />
                  </div>
                )}
              </section>
            )}

            <section className={panel} aria-labelledby="contract-progress">
              <h2 id="contract-progress" className={panelTitle}>Progress reports</h2>
              <p className="mt-1 text-sm text-slate-500">
                Updates, photos and milestones iVIbeZ has shared with you
                for this contract.
              </p>
              <ContractProgress contractId={contract.id} mode="client" />
            </section>

            <div className="grid items-start gap-6 xl:grid-cols-2">
              <section className={panel} aria-labelledby="contract-docs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 id="contract-docs" className={panelTitle}>Documents</h2>
                  <Link href="/client/documents" className={btnOutline}>All documents</Link>
                </div>
                {docs.length === 0
                  ? <Empty text="No documents shared for this contract yet." />
                  : <ul className="mt-3 divide-y divide-slate-100">
                      {docs.map((d) => (
                        <li key={d.id} className="flex flex-wrap items-center gap-2 py-3 text-sm">
                          <span className="min-w-0 flex-1">
                            <span className="block break-words font-semibold text-[#0a1f44]">{d.title}</span>
                            <span className="block text-xs capitalize text-slate-500">
                              {d.kind} · {fmtDate(d.created_at)}
                            </span>
                          </span>
                          {d.url && (
                            <a href={d.url} target="_blank" rel="noopener noreferrer"
                              className="inline-flex min-h-11 items-center font-semibold text-[#15803d] underline focus-visible:outline-2 focus-visible:outline-emerald-700"
                              aria-label={`Open document ${d.title} (opens in new tab)`}>
                              Open
                            </a>
                          )}
                        </li>
                      ))}
                    </ul>}
              </section>

              <section className={panel} aria-labelledby="contract-billing">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 id="contract-billing" className={panelTitle}>Quotes &amp; invoices</h2>
                  <span className="flex flex-wrap gap-2">
                    <Link href="/client/quotes" className={btnOutline}>Quotes</Link>
                    <Link href="/client/invoices" className={btnOutline}>Invoices</Link>
                  </span>
                </div>
                {quotes.length === 0 && invoices.length === 0
                  ? <Empty text="No quote or invoices on file yet." />
                  : <ul className="mt-3 divide-y divide-slate-100 text-sm">
                      {quotes.map((q) => (
                        <li key={q.id} className="flex flex-wrap items-center gap-2 py-3">
                          <span className="min-w-0 flex-1 break-words font-semibold text-[#0a1f44]">
                            {q.quote_number || "Quote"} · {q.title || "Service quote"}
                          </span>
                          <Badge text={q.status} />
                          <span className="font-bold text-[#0a1f44]">{money(q.amount)}</span>
                        </li>
                      ))}
                      {invoices.slice(0, 5).map((i) => (
                        <li key={i.id} className="flex flex-wrap items-center gap-2 py-3">
                          <span className="min-w-0 flex-1 break-words font-semibold text-[#0a1f44]">
                            {i.invoice_number || "Invoice"}
                            <span className="block text-xs font-normal text-slate-500">
                              Due {fmtDate(i.due_date)}
                            </span>
                          </span>
                          {i.status && <Badge text={i.status} />}
                          <span className="font-bold text-[#0a1f44]">
                            {money(Number(i.balance_due_cents ?? 0) / 100)}
                          </span>
                        </li>
                      ))}
                    </ul>}
              </section>
            </div>
          </>
        )}
      </div>
    </ClientPageShell>
  );
}
