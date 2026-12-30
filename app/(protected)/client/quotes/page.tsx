"use client";

// Client quotes: own/company quotes that have been sent (drafts are
// never client-visible). The amount shown is the client price only —
// contractor cost, budget and profit are never selected. Decisions
// happen here in-portal (POST /api/client/quotes/[id]/decision) or on
// the emailed secure link — same record, signed-link parity. Company
// quotes can only be decided by principal/team_lead (decide_quotes);
// personal quotes by their owner. The API re-checks all of it.

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { input, Badge, Empty, fmtDate, money } from "@/app/components/backoffice/shared";
import {
  Hero, Kpi, Notice, ClientSectionNav, ClientPageShell,
  useClientPortal, loadClientQuotes, clientCan, authHeaders, pageWrap, panel,
  panelTitle, btnOutline, btnGreenLg, type ClientQuote,
} from "@/app/components/backoffice/client-system";
import { getRecaptchaToken } from "@/lib/security/recaptcha-client";
import { QuotePreviewModal } from "@/app/components/quotes/QuotePreviewModal";

const FILTERS = ["all", "sent", "approved", "converted", "declined", "expired"] as const;

export default function ClientQuotesPage() {
  const { profile, scope, loading, isContractor } = useClientPortal();
  const [quotes, setQuotes] = useState<ClientQuote[]>([]);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("all");
  const [search, setSearch] = useState("");
  const [preview, setPreview] = useState<ClientQuote | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [deciding, setDeciding] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    if (!scope) return;
    try {
      setQuotes(await loadClientQuotes(scope));
    } catch {
      setError("Your quotes could not load. Refresh the page to try again.");
    }
  }, [scope]);

  // Initial fetch from Supabase (external system).
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load(); }, [load]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return quotes.filter((row) =>
      (filter === "all" || row.status === filter) &&
      (!q || [row.quote_number, row.title, row.scope, row.status]
        .some((v) => v?.toLowerCase().includes(q))));
  }, [quotes, filter, search]);

  const awaiting = quotes.filter((q) => q.status === "sent");

  // Mirror of the API gate (server re-checks): a company quote needs
  // decide_quotes (principal/team_lead); a personal quote is the
  // owner's to decide. Solo clients (no company) decide their own.
  const canDecide = (q: ClientQuote) => {
    if (q.status !== "sent") return false;
    if (q.client_company_id) {
      return !!scope?.company &&
        q.client_company_id === scope.company.id &&
        clientCan(scope.myTeamRole, "decide_quotes");
    }
    // Personal quote: only its owner decides (even a principal cannot
    // decide a teammate's personal quote — company quotes above are
    // the shared ones).
    return q.client_id === profile?.id ||
      (!q.client_id && !!profile?.email &&
        q.client_email?.toLowerCase() === profile.email.toLowerCase());
  };

  async function decide(q: ClientQuote, action: "approve" | "decline") {
    if (deciding) return;
    setDeciding(q.id); setError(""); setNotice("");
    try {
      let captchaToken: string;
      try {
        captchaToken = await getRecaptchaToken("client_quote_decision");
      } catch {
        setError("Security verification could not load on this site. Refresh and try again; if it keeps happening, the reCAPTCHA key/domain needs fixing.");
        return;
      }
      const res = await fetch(`/api/client/quotes/${q.id}/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify({
          action, note: notes[q.id]?.trim() || undefined, captchaToken,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setError(json?.error ?? "Could not save your decision. Please try again.");
        await load();
        return;
      }
      setNotice(json?.alreadyDecided
        ? `Quote ${q.quote_number ?? ""} was already decided — showing its current status.`
        : `Quote ${q.quote_number ?? ""} ${action === "approve" ? "approved" : "declined"}. iVIbeZ has been notified.`);
      await load();
    } catch {
      setError("Network error saving your decision. Try again.");
    } finally {
      setDeciding(null);
    }
  }

  return (
    <ClientPageShell loading={loading} isContractor={isContractor} profile={profile}>
      <div className={pageWrap}>
        <Hero eyebrow="Client portal" title="My quotes"
          sub="Quotes iVIbeZ has sent you. Preview the full quote, then approve or decline right here — or from the secure link in your email." />
        <ClientSectionNav />
        {error && <Notice kind="error">{error}</Notice>}
        {notice && <Notice kind="success">{notice}</Notice>}
        {scope?.company && !clientCan(scope.myTeamRole, "view_quotes") && (
          <Notice kind="info">
            Your team role does not include company quotes, so only quotes
            sent to you personally appear here.
          </Notice>
        )}
        {awaiting.length > 0 && (
          <Notice kind="info">
            {awaiting.length} quote(s) awaiting your decision — approve or
            decline below, or use the secure link in the quote email.
          </Notice>
        )}

        <div className="grid grid-cols-2 gap-4 xl:grid-cols-4" aria-label="Quote summary">
          <Kpi label="Quotes" value={quotes.length} />
          <Kpi label="Awaiting decision" value={awaiting.length}
            tone={awaiting.length ? "amber" : "green"}
            hint={awaiting.length
              ? `${money(awaiting.reduce((s, q) => s + Number(q.amount ?? 0), 0))} total`
              : "Nothing waiting on you"} />
          <Kpi label="Approved" tone="green"
            value={quotes.filter((q) => ["approved", "converted"].includes(q.status)).length} />
          <Kpi label="Declined / expired"
            value={quotes.filter((q) => ["declined", "expired"].includes(q.status)).length} />
        </div>

        <section className={panel} aria-labelledby="my-quotes">
          <h2 id="my-quotes" className={panelTitle}>Quotes sent to you</h2>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {FILTERS.map((f) => (
              <button key={f} type="button" onClick={() => setFilter(f)}
                aria-pressed={filter === f}
                className={`min-h-11 rounded-xl px-3.5 py-2 text-sm font-semibold capitalize transition focus-visible:outline-2 focus-visible:outline-emerald-700 ${
                  filter === f
                    ? "bg-[#0a1f44] text-white"
                    : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"}`}>
                {f === "sent" ? "Awaiting decision" : f}
              </button>
            ))}
            <label htmlFor="client-quote-search" className="sr-only">Search quotes</label>
            <input id="client-quote-search" type="search"
              className={`${input} min-h-11 min-w-0 flex-1 sm:max-w-xs`}
              placeholder="Search number or title…"
              value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>

          {shown.length === 0
            ? <Empty text={quotes.length
                ? "No quotes match your filter."
                : "No quotes yet. When iVIbeZ sends you a quote, it will appear here and by email."} />
            : <ul className="mt-4 grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
                {shown.map((q) => (
                  <li key={q.id} className="flex min-w-0 flex-col rounded-2xl border border-slate-200 p-4">
                    <div className="flex flex-wrap items-start gap-2">
                      <span className="min-w-0 flex-1">
                        <span className="block break-words font-semibold text-[#0a1f44]">
                          {q.title || "Service quote"}
                        </span>
                        <span className="block text-xs text-slate-500">
                          {[q.quote_number,
                            q.sent_at ? `sent ${fmtDate(q.sent_at)}` : null,
                            q.valid_until ? `valid to ${fmtDate(q.valid_until)}` : null]
                            .filter(Boolean).join(" · ")}
                        </span>
                      </span>
                      <span className="text-lg font-bold text-[#0a1f44]">{money(q.amount)}</span>
                    </div>
                    {q.scope && (
                      <p className="mt-2 line-clamp-3 whitespace-pre-wrap break-words text-sm text-slate-600">
                        {q.scope}
                      </p>
                    )}
                    <p className="mt-3 flex flex-wrap gap-1.5">
                      <Badge text={q.status === "sent" ? "awaiting decision" : q.status} />
                    </p>
                    {canDecide(q) && (
                      <div className="mt-4 space-y-2">
                        <label htmlFor={`quote-note-${q.id}`}
                          className="block text-xs font-semibold text-slate-600">
                          Note for iVIbeZ (optional)
                        </label>
                        <textarea id={`quote-note-${q.id}`} rows={2}
                          className={`${input} min-h-11 w-full`}
                          maxLength={1000}
                          value={notes[q.id] ?? ""}
                          onChange={(e) =>
                            setNotes((prev) => ({ ...prev, [q.id]: e.target.value }))}
                          placeholder="Anything we should know about your decision?" />
                        <div className="flex flex-wrap gap-2">
                          <button type="button" disabled={deciding !== null}
                            onClick={() => void decide(q, "approve")}
                            className={btnGreenLg}
                            aria-label={`Approve quote ${q.quote_number ?? q.title ?? ""}`}>
                            {deciding === q.id ? "Saving…" : "Approve quote"}
                          </button>
                          <button type="button" disabled={deciding !== null}
                            onClick={() => void decide(q, "decline")}
                            className="inline-flex min-h-11 items-center rounded-xl border border-red-300 bg-white px-4 py-2 text-sm font-semibold text-red-700 transition hover:bg-red-50 focus-visible:outline-2 focus-visible:outline-red-600 disabled:opacity-60"
                            aria-label={`Decline quote ${q.quote_number ?? q.title ?? ""}`}>
                            Decline
                          </button>
                        </div>
                      </div>
                    )}
                    {q.status === "sent" && !canDecide(q) && (
                      <p className="mt-3 text-xs text-slate-500">
                        Your team role can view this quote; the company
                        principal or a team lead decides it.
                      </p>
                    )}
                    <div className="mt-auto flex flex-wrap gap-2 pt-4">
                      <button type="button" onClick={() => setPreview(q)}
                        className={btnOutline}
                        aria-label={`Preview quote ${q.quote_number ?? q.title ?? ""}`}>
                        Preview quote
                      </button>
                      {q.contract_id && (
                        <Link href={`/client/contracts/${q.contract_id}`} className={btnOutline}>
                          View contract
                        </Link>
                      )}
                      {!q.contract_id && q.service_request_id && (
                        <Link href="/client/requests" className={btnOutline}>
                          View request
                        </Link>
                      )}
                    </div>
                  </li>
                ))}
              </ul>}
        </section>

        {preview && (
          <QuotePreviewModal
            quote={{
              quoteNumber: preview.quote_number,
              clientName: preview.client_name,
              title: preview.title,
              scope: preview.scope,
              amount: preview.amount,
              status: preview.status,
              validUntil: preview.valid_until,
              sentAt: preview.sent_at,
              createdAt: preview.created_at,
            }}
            onClose={() => setPreview(null)}
          />
        )}
      </div>
    </ClientPageShell>
  );
}
