"use client";

// Client requests: own/company service requests with a status tracker,
// plus the request-service form (via /api/client/service-request, which
// also files the staff inbox message + CRM lead — the client never
// sees that inbox). Viewer team role is read-only.

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  input, Badge, Empty, Field, fmtDate,
} from "@/app/components/backoffice/shared";
import {
  Hero, Kpi, Notice, ClientSectionNav, ClientPageShell, RequestTracker,
  requestStep, useClientPortal, loadClientRequests, loadClientQuotes,
  authHeaders, pageWrap, panel, panelTitle, btnGreenLg, btnOutline,
  type ClientRequest, type ClientQuote,
} from "@/app/components/backoffice/client-system";

const SERVICES = [
  "Janitorial / facility services",
  "Waste & recycling",
  "Paper & consumables",
  "Secure data destruction",
  "Professional services",
  "Other",
];

export default function ClientRequestsPage() {
  const { profile, scope, loading, isContractor } = useClientPortal();
  const [requests, setRequests] = useState<ClientRequest[]>([]);
  const [quotes, setQuotes] = useState<ClientQuote[]>([]);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    title: "", service: SERVICES[0], gov_type: "commercial",
    location: "", preferred_start: "", description: "",
  });

  const load = useCallback(async () => {
    if (!scope) return;
    const [r, q] = await Promise.all([
      loadClientRequests(scope), loadClientQuotes(scope),
    ]);
    setRequests(r); setQuotes(q);
  }, [scope]);

  useEffect(() => { void load(); }, [load]);

  const quoteByRequest = useMemo(() => {
    const map = new Map<string, ClientQuote>();
    for (const q of quotes) {
      if (q.service_request_id && !map.has(q.service_request_id)) {
        map.set(q.service_request_id, q);
      }
    }
    return map;
  }, [quotes]);

  const statuses = [...new Set(requests.map((r) => r.status).filter(Boolean))] as string[];
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return requests.filter((r) =>
      (statusFilter === "all" || (r.status ?? "") === statusFilter) &&
      (!q || [r.title, r.tracking_id, r.description, r.status, r.admin_status]
        .some((v) => v?.toLowerCase().includes(q))));
  }, [requests, search, statusFilter]);

  async function submitRequest(e: React.FormEvent) {
    e.preventDefault();
    if (!profile || busy) return;
    if (!form.title.trim() || !form.description.trim()) {
      setError("A title and details are required so we can scope your request.");
      return;
    }
    setBusy(true); setError(""); setNotice("");
    try {
      const res = await fetch("/api/client/service-request", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify({
          title: form.title.trim(), service: form.service,
          gov_type: form.gov_type, location: form.location || null,
          preferred_start: form.preferred_start || null,
          description: form.description.trim(),
        }),
      });
      const result = await res.json().catch(() => null);
      if (!res.ok || !result?.ok) {
        setError(result?.error || "Could not save your request. Please try again.");
        return;
      }
      setNotice(`Request received. Your tracking ID is ${result.tracking_id}.`);
      setForm({ ...form, title: "", location: "", preferred_start: "", description: "" });
      await load();
    } catch {
      setError("Could not save your request. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const canSubmit = scope?.canSubmitRequests !== false;

  return (
    <ClientPageShell loading={loading} isContractor={isContractor} profile={profile}>
      <div className={pageWrap}>
        <Hero eyebrow="Client portal" title="Service requests"
          sub={scope?.company
            ? `Requests from you and your ${scope.company.name} team, with live status.`
            : "Your service requests and their status, from submission to completion."}
          actions={canSubmit
            ? <a href="#new-request" className={btnGreenLg}>New request</a>
            : undefined} />
        <ClientSectionNav />
        {error && <Notice kind="error">{error}</Notice>}
        {notice && <Notice kind="success">{notice}</Notice>}
        {!canSubmit && (
          <Notice kind="info">
            Your team role can follow requests but not submit new ones.
            Ask your company principal or a team lead to change your role.
          </Notice>
        )}

        <div className="grid grid-cols-2 gap-4 xl:grid-cols-4" aria-label="Request summary">
          <Kpi label="Total requests" value={requests.length} />
          <Kpi label="Open" value={requests.filter((r) => requestStep(r) < 4).length} tone="amber" />
          <Kpi label="In progress" value={requests.filter((r) => requestStep(r) === 3).length} />
          <Kpi label="Completed" value={requests.filter((r) => requestStep(r) === 4).length} tone="green" />
        </div>

        <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_400px]">
          <section className={panel} aria-labelledby="my-requests">
            <h2 id="my-requests" className={panelTitle}>My requests</h2>
            <div className="mt-4 flex flex-wrap gap-2">
              <label htmlFor="request-search" className="sr-only">Search requests</label>
              <input id="request-search" type="search"
                className={`${input} min-h-11 min-w-0 flex-1 sm:max-w-xs`}
                placeholder="Search title, tracking ID…"
                value={search} onChange={(e) => setSearch(e.target.value)} />
              <label htmlFor="request-status" className="sr-only">Filter by status</label>
              <select id="request-status" className={`${input} min-h-11 w-auto`}
                value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                <option value="all">All statuses</option>
                {statuses.map((s) => (
                  <option key={s} value={s}>{s.replaceAll("_", " ")}</option>
                ))}
              </select>
            </div>
            {shown.length === 0
              ? <Empty text={requests.length
                  ? "No requests match your search."
                  : "No service requests yet. Use the form to request service."} />
              : <ul className="mt-4 grid gap-4 2xl:grid-cols-2">
                  {shown.map((r) => {
                    const quote = quoteByRequest.get(r.id);
                    return (
                      <li key={r.id} className="min-w-0 rounded-2xl border border-slate-200 p-4">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="min-w-0 flex-1 break-words font-semibold text-[#0a1f44]">
                            {r.title || "Service request"}
                          </span>
                          {r.status && <Badge text={r.status} />}
                        </div>
                        <p className="mt-1 text-xs text-slate-500">
                          {[r.tracking_id, r.gov_type, r.gov_entity_name,
                            fmtDate(r.created_at)].filter(Boolean).join(" · ")}
                        </p>
                        {r.description && (
                          <p className="mt-2 whitespace-pre-wrap break-words text-sm text-slate-600">
                            {r.description}
                          </p>
                        )}
                        <RequestTracker request={r} />
                        {quote && (
                          <p className="mt-3 text-sm">
                            <Link href="/client/quotes"
                              className="font-semibold text-[#15803d] underline focus-visible:outline-2 focus-visible:outline-emerald-700">
                              Quote {quote.quote_number ?? ""} — {quote.status.replaceAll("_", " ")}
                            </Link>
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>}
          </section>

          {canSubmit ? (
            <form id="new-request" className={panel} onSubmit={submitRequest}
              aria-labelledby="new-request-heading">
              <h2 id="new-request-heading" className={panelTitle}>Request service</h2>
              <p className="mt-1 text-sm text-slate-500">
                Tell us what you need; we will track it here and reply by email.
              </p>
              <Field label="Title" required>
                <input className={`${input} min-h-11`} value={form.title} maxLength={300}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  placeholder="e.g. Weekly janitorial — main office" />
              </Field>
              <Field label="Service">
                <select className={`${input} min-h-11`} value={form.service}
                  onChange={(e) => setForm({ ...form, service: e.target.value })}>
                  {SERVICES.map((s) => <option key={s}>{s}</option>)}
                </select>
              </Field>
              <Field label="Sector">
                <select className={`${input} min-h-11`} value={form.gov_type}
                  onChange={(e) => setForm({ ...form, gov_type: e.target.value })}>
                  <option value="commercial">Commercial</option>
                  <option value="federal">Federal</option>
                  <option value="state">State</option>
                  <option value="local">Local government</option>
                </select>
              </Field>
              <Field label="Location">
                <input className={`${input} min-h-11`} value={form.location}
                  autoComplete="street-address"
                  onChange={(e) => setForm({ ...form, location: e.target.value })} />
              </Field>
              <Field label="Preferred start">
                <input type="date" className={`${input} min-h-11`}
                  value={form.preferred_start}
                  onChange={(e) => setForm({ ...form, preferred_start: e.target.value })} />
              </Field>
              <Field label="Details" required>
                <textarea className={input} rows={5} value={form.description}
                  maxLength={10000}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  placeholder="Scope, frequency, square footage, access notes…" />
              </Field>
              <button className={`${btnGreenLg} mt-5 w-full`} type="submit" disabled={busy}>
                {busy ? "Sending…" : "Submit request"}
              </button>
            </form>
          ) : (
            <section className={panel} aria-labelledby="request-help">
              <h2 id="request-help" className={panelTitle}>Need service?</h2>
              <p className="mt-2 text-sm text-slate-600">
                A team lead or team member can submit the request, or
                contact iVIbeZ directly.
              </p>
              <Link href="/client/company" className={`${btnOutline} mt-4`}>My company</Link>
            </section>
          )}
        </div>
      </div>
    </ClientPageShell>
  );
}
