"use client";

// Client portal dashboard (2026-12-30 rebuild, contractor-system
// quality): own/company contracts, requests, quotes, invoices,
// documents, agreements, reviews, referrals, company + team — each
// with its own full-width page under /client/*. No organization is
// required; an optional company only widens the scope to the team.
// Never shown here: inbox, proposals, internal contract amounts /
// contractor cost / budget / profit, other clients or contractors.
// Contractor logins never use this page (ClientShell allowlist +
// useClientPortal redirect; RLS is the real gate).

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Badge, Empty, fmtDate, money } from "@/app/components/backoffice/shared";
import {
  Hero, Kpi, Notice, ProgressBar, ClientSectionNav, ClientPageShell,
  RequestTracker, requestStep, isActiveContract, teamRoleLabel,
  useClientPortal, loadClientContracts, loadClientRequests,
  loadClientQuotes, loadClientInvoiceSummaries, loadClientDocuments,
  outstandingBalance, pageWrap, panel, panelTitle, btnGreenLg, btnOutline,
  type ClientContract, type ClientRequest, type ClientQuote,
  type ClientInvoiceSummary, type ClientDoc,
} from "@/app/components/backoffice/client-system";
import { ClientPortalAgreementsReviews } from "@/app/components/backoffice/client-portal-agreements-reviews";

export default function ClientPortalPage() {
  const { profile, scope, loading, isContractor } = useClientPortal();
  const [contracts, setContracts] = useState<ClientContract[]>([]);
  const [requests, setRequests] = useState<ClientRequest[]>([]);
  const [quotes, setQuotes] = useState<ClientQuote[]>([]);
  const [invoices, setInvoices] = useState<ClientInvoiceSummary[]>([]);
  const [docs, setDocs] = useState<ClientDoc[]>([]);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!scope) return;
    try {
      const [c, r, q, inv] = await Promise.all([
        loadClientContracts(scope),
        loadClientRequests(scope),
        loadClientQuotes(scope),
        loadClientInvoiceSummaries(scope),
      ]);
      setContracts(c); setRequests(r); setQuotes(q); setInvoices(inv);
      setDocs(await loadClientDocuments(scope, c));
      setError("");
    } catch {
      setError("Your records could not load. Refresh the page, or contact iVIbeZ if it keeps happening.");
    }
  }, [scope]);

  // Initial fetch from Supabase (external system).
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load(); }, [load]);

  const openRequests = requests.filter((r) => requestStep(r) < 4);
  const awaitingQuotes = quotes.filter((q) => q.status === "sent");
  const outstanding = outstandingBalance(invoices);
  const company = scope?.company ?? null;

  return (
    <ClientPageShell loading={loading} isContractor={isContractor} profile={profile}>
      <div className={pageWrap}>
        <Hero
          eyebrow="Client portal"
          title={company?.name ?? profile?.displayName ?? "Welcome"}
          sub={[
            company
              ? `Your company workspace · ${teamRoleLabel(scope?.myTeamRole)}`
              : "Your contracts, requests, quotes, invoices and documents — no organization required.",
            profile?.email,
          ].filter(Boolean).join(" · ")}
          actions={<>
            {scope?.canSubmitRequests !== false && (
              <Link href="/client/requests#new-request" className={btnGreenLg}>
                Request service
              </Link>
            )}
            <Link href="/client/invoices" className={btnOutline}>Pay an invoice</Link>
          </>}
        >
          <div className="flex flex-wrap items-center gap-1.5" aria-label="Account summary">
            <span className="inline-flex items-center rounded-full bg-white/15 px-2.5 py-1 text-xs font-semibold text-white">
              {company ? `${scope?.members.length ?? 1} team member(s)` : "Solo account"}
            </span>
            <span className="inline-flex items-center rounded-full bg-white/15 px-2.5 py-1 text-xs font-semibold text-white">
              {contracts.filter(isActiveContract).length} active contract(s)
            </span>
            {awaitingQuotes.length > 0 && (
              <span className="inline-flex items-center rounded-full bg-amber-400 px-2.5 py-1 text-xs font-bold text-[#0a1f44]">
                {awaitingQuotes.length} quote(s) awaiting your decision
              </span>
            )}
          </div>
        </Hero>

        <ClientSectionNav />
        {error && <Notice kind="error">{error}</Notice>}
        {(scope?.pendingInvites.length ?? 0) > 0 && (
          <Notice kind="info">
            You have a company team invitation waiting.{" "}
            <Link href="/client/team" className="font-semibold underline">
              Review and accept it
            </Link>{" "}
            to share that company&apos;s requests, contracts and billing.
          </Notice>
        )}

        <div className="grid grid-cols-2 gap-4 xl:grid-cols-4" aria-label="Portal summary">
          <Kpi label="Active contracts" value={contracts.filter(isActiveContract).length}
            hint={`${contracts.length} total`} href="/client/contracts" />
          <Kpi label="Open requests" value={openRequests.length}
            hint={`${requests.length} total`} href="/client/requests" />
          <Kpi label="Quotes awaiting decision" value={awaitingQuotes.length}
            tone={awaitingQuotes.length ? "amber" : "green"} href="/client/quotes" />
          <Kpi label="Outstanding balance" value={money(outstanding)}
            tone={outstanding > 0 ? "amber" : "green"} href="/client/invoices" />
        </div>

        {/* Agreements to countersign + review requests, in-portal
            (signed-link parity). Renders nothing when none are open. */}
        <ClientPortalAgreementsReviews />

        <div className="grid items-start gap-6 xl:grid-cols-2">
          <section className={panel} aria-labelledby="dash-contracts">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="dash-contracts" className={panelTitle}>My contracts</h2>
              <Link href="/client/contracts" className={btnOutline}>All contracts</Link>
            </div>
            {contracts.length === 0
              ? <Empty text="No contracts yet. When iVIbeZ awards work for you, it will appear here with progress reports." />
              : <ul className="mt-3 divide-y divide-slate-100">
                  {contracts.slice(0, 5).map((c) => (
                    <li key={c.id} className="py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link href={`/client/contracts/${c.id}`}
                          className="min-w-0 flex-1 break-words text-sm font-semibold text-[#0a1f44] hover:underline focus-visible:outline-2 focus-visible:outline-emerald-700">
                          {c.title || c.contract_number || "Contract"}
                        </Link>
                        {c.status && <Badge text={c.status} />}
                      </div>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {[c.contract_number, c.tracking_id,
                          c.period_start ? `${fmtDate(c.period_start)} – ${fmtDate(c.period_end)}` : null]
                          .filter(Boolean).join(" · ")}
                      </p>
                      {c.progress_percentage != null && (
                        <div className="mt-2">
                          <ProgressBar value={Number(c.progress_percentage)} label="Progress" />
                        </div>
                      )}
                    </li>
                  ))}
                </ul>}
          </section>

          <div className="min-w-0 space-y-6">
            <section className={panel} aria-labelledby="dash-requests">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="dash-requests" className={panelTitle}>Service requests</h2>
                <Link href="/client/requests" className={btnOutline}>All requests</Link>
              </div>
              {requests.length === 0
                ? <Empty text="No service requests yet. Request service and track it here." />
                : <ul className="mt-3 divide-y divide-slate-100">
                    {requests.slice(0, 4).map((r) => (
                      <li key={r.id} className="py-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="min-w-0 flex-1 break-words text-sm font-semibold text-[#0a1f44]">
                            {r.title || "Service request"}
                          </span>
                          {r.status && <Badge text={r.status} />}
                          <span className="text-xs text-slate-500">
                            {[r.tracking_id, fmtDate(r.created_at)].filter(Boolean).join(" · ")}
                          </span>
                        </div>
                        <RequestTracker request={r} />
                      </li>
                    ))}
                  </ul>}
            </section>

            <section className={panel} aria-labelledby="dash-billing">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="dash-billing" className={panelTitle}>Quotes &amp; invoices</h2>
                <span className="flex flex-wrap gap-2">
                  <Link href="/client/quotes" className={btnOutline}>Quotes</Link>
                  <Link href="/client/invoices" className={btnOutline}>Invoices</Link>
                </span>
              </div>
              {awaitingQuotes.length === 0 && invoices.length === 0
                ? <Empty text="No quotes or invoices yet. They will appear here and by email." />
                : <ul className="mt-3 divide-y divide-slate-100 text-sm">
                    {awaitingQuotes.slice(0, 3).map((q) => (
                      <li key={q.id} className="flex flex-wrap items-center gap-2 py-3">
                        <span className="min-w-0 flex-1 break-words font-semibold text-[#0a1f44]">
                          {q.quote_number || "Quote"} · {q.title || "Service quote"}
                        </span>
                        <Badge text="sent" />
                        <span className="font-bold text-[#0a1f44]">{money(q.amount)}</span>
                      </li>
                    ))}
                    {invoices.slice(0, 3).map((i) => (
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
        </div>

        <div className="grid items-start gap-6 md:grid-cols-2 xl:grid-cols-3">
          <section className={panel} aria-labelledby="dash-company">
            <h2 id="dash-company" className={panelTitle}>
              {company ? "My company & team" : "Add your company (optional)"}
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              {company
                ? `${company.name} · ${scope?.members.length ?? 1} team member(s). Invite teammates with scoped roles so they can follow requests, contracts and billing with you.`
                : "You do not need a company to use this portal. Add one when you want teammates to share your requests, contracts, quotes and invoices."}
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Link href="/client/company" className={company ? btnOutline : btnGreenLg}>
                {company ? "Company profile" : "Create company"}
              </Link>
              {company && <Link href="/client/team" className={btnOutline}>Manage team</Link>}
            </div>
          </section>

          <section className={panel} aria-labelledby="dash-docs">
            <h2 id="dash-docs" className={panelTitle}>Documents</h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              {docs.length
                ? `${docs.length} document(s) shared with you — agreements, completion documents and deliverables.`
                : "Documents iVIbeZ shares with you will appear here."}
            </p>
            <Link href="/client/documents" className={`${btnOutline} mt-4`}>View documents</Link>
          </section>

          <section className={panel} aria-labelledby="dash-referrals">
            <h2 id="dash-referrals" className={panelTitle}>Referrals &amp; reviews</h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              Refer a business that needs facility, janitorial or secure
              destruction services, track your referrals, and leave a
              review after completed work.
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Link href="/client/referrals" className={btnOutline}>My referrals</Link>
              <Link href="/client/reviews" className={btnOutline}>Reviews</Link>
            </div>
          </section>
        </div>
      </div>
    </ClientPageShell>
  );
}
