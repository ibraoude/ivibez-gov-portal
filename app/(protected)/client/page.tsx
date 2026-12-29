"use client";

// Client portal: own contracts, service requests, billing/payment status,
// messages and documents, plus a request-service form.
// Scoping: contracts by client_id = user OR org_id = profile org;
// service_requests by submitted_by / user_id / client_id / requester_email.
// RLS is the real gate. NOTE (schema as of 0005): there is no invoices
// table — billing below is contracts.final_amount/payment_status plus
// contract_payments rows when RLS returns them (currently vendor/manager
// only), and inbox_messages is manager-only, so a client-role user may
// see those two sections empty until migration 0006 widens those policies.

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  supabase, useProfile, input, btnGreen, card, Field,
  PageHeader, Stat, Badge, Empty, ErrorNote, money, fmtDate,
} from "@/app/components/backoffice/shared";
import ContractProgress from "@/app/components/contracts/ContractProgress";

type Contract = {
  id: string; contract_number: string | null; tracking_id: string | null;
  title: string | null; description: string | null; status: string | null;
  payment_status: string | null; final_amount: number | null;
  progress_percentage: number | null; period_start: string | null;
  period_end: string | null; created_at: string | null;
};
type ServiceRequest = {
  id: string; tracking_id: string | null; title: string | null;
  description: string | null; gov_type: string | null; status: string | null;
  admin_status: string | null; created_at: string | null;
  form_data: Record<string, unknown> | null;
};
type Payment = {
  id: string; contract_id: string | null; amount: number | null;
  payment_status: string | null; payment_method: string | null;
  paid_at: string | null; created_at: string | null;
};
type Message = {
  id: string; subject: string | null; service: string | null;
  message: string; status: string; created_at: string | null;
};
type Doc = { id: string; title: string; kind: string; url: string | null; created_at: string | null };

const escLike = (v: string) => v.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
const httpUrl = (v: string | null | undefined) => (v && /^https?:\/\//i.test(v) ? v : null);

// Request lifecycle shown as a simple tracker.
const STEPS = ["submitted", "in review", "approved", "in progress", "completed"];
function stepIndex(r: ServiceRequest): number {
  const s = `${r.admin_status ?? ""} ${r.status ?? ""}`.toLowerCase();
  if (/complet|closed|done/.test(s)) return 4;
  if (/progress|active|awarded/.test(s)) return 3;
  if (/approv/.test(s)) return 2;
  if (/review|pending/.test(s)) return 1;
  return 0;
}

export default function ClientPortalPage() {
  const { profile, loading } = useProfile();
  const [contracts, setContracts] = useState<Contract[]>([]);
  const [requests, setRequests] = useState<ServiceRequest[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [openProgress, setOpenProgress] = useState<string[]>([]);
  const [form, setForm] = useState({
    title: "", service: "Janitorial / facility services", gov_type: "commercial",
    location: "", preferred_start: "", description: "",
  });

  const load = useCallback(async () => {
    if (!profile) return;
    const contractQuery = profile.org_id
      ? supabase.from("contracts").select("*")
          .or(`client_id.eq.${profile.id},org_id.eq.${profile.org_id}`)
      : supabase.from("contracts").select("*").eq("client_id", profile.id);
    const reqBase = () => supabase.from("service_requests").select("*");
    const [c, r1, r2, r3, r4, m] = await Promise.all([
      contractQuery.order("created_at", { ascending: false }),
      reqBase().eq("submitted_by", profile.id),
      reqBase().eq("user_id", profile.id),
      reqBase().eq("client_id", profile.id),
      profile.email
        ? reqBase().ilike("requester_email", escLike(profile.email))
        : Promise.resolve({ data: [], error: null }),
      profile.email
        ? supabase.from("inbox_messages").select("*")
            .ilike("email", escLike(profile.email))
            .order("created_at", { ascending: false }).limit(50)
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (c.error) setError(c.error.message); else setError("");
    const ownContracts: Contract[] = c.data ?? [];
    setContracts(ownContracts);
    const byId = new Map<string, ServiceRequest>();
    for (const r of [r1, r2, r3, r4]) for (const row of r.data ?? []) byId.set(row.id, row);
    setRequests([...byId.values()].sort((a, b) =>
      String(b.created_at ?? "").localeCompare(String(a.created_at ?? ""))));
    // Messages: RLS may return none for client role today — empty state, no error banner.
    setMessages(m.error ? [] : (m.data ?? []));

    const ids = ownContracts.map((x) => x.id);
    if (ids.length) {
      const [p, d1, d2] = await Promise.all([
        supabase.from("contract_payments").select("*").in("contract_id", ids)
          .order("created_at", { ascending: false }),
        supabase.from("contract_completion_documents").select("*").in("contract_id", ids)
          .order("created_at", { ascending: false }),
        supabase.from("contract_deliverables").select("*").in("contract_id", ids)
          .order("created_at", { ascending: false }),
      ]);
      setPayments(p.error ? [] : (p.data ?? []));
      const merged: Doc[] = [
        ...(d1.error ? [] : (d1.data ?? []).map((d: { id: string; file_name: string | null; document_type: string | null; file_url: string | null; file_path: string | null; created_at: string | null }): Doc => ({
          id: `c-${d.id}`, title: d.file_name || "Document",
          kind: d.document_type || "completion document",
          url: httpUrl(d.file_url) ?? httpUrl(d.file_path), created_at: d.created_at,
        }))),
        ...(d2.error ? [] : (d2.data ?? []).map((d: { id: string; description: string | null; file_path: string | null; created_at: string | null }): Doc => ({
          id: `d-${d.id}`, title: d.description || "Deliverable",
          kind: "deliverable", url: httpUrl(d.file_path), created_at: d.created_at,
        }))),
      ];
      setDocs(merged);
    } else { setPayments([]); setDocs([]); }
  }, [profile]);

  useEffect(() => { if (profile) load(); }, [profile, load]);

  const q = search.trim().toLowerCase();
  const match = (...vals: (string | null | undefined)[]) =>
    !q || vals.some((v) => v?.toLowerCase().includes(q));
  const shownContracts = useMemo(() => contracts.filter((c) =>
    (statusFilter === "all" || (c.status ?? "") === statusFilter) &&
    match(c.title, c.contract_number, c.tracking_id, c.description, c.status)),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [contracts, q, statusFilter]);
  const shownRequests = useMemo(() => requests.filter((r) =>
    (statusFilter === "all" || (r.status ?? "") === statusFilter) &&
    match(r.title, r.tracking_id, r.description, r.status, r.admin_status)),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [requests, q, statusFilter]);
  const shownMessages = messages.filter((m) => match(m.subject, m.service, m.message));
  const shownDocs = docs.filter((d) => match(d.title, d.kind));
  const statuses = [...new Set([...contracts, ...requests].map((x) => x.status).filter(Boolean))] as string[];
  const outstanding = contracts
    .filter((c) => (c.payment_status ?? "").toLowerCase() !== "paid")
    .reduce((s, c) => s + Number(c.final_amount ?? 0), 0);

  async function submitRequest(e: React.FormEvent) {
    e.preventDefault();
    if (!profile || busy) return;
    setBusy(true); setError(""); setNotice("");
    const trackingId = `REQ-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const { error: err } = await supabase.from("service_requests").insert({
      org_id: profile.org_id, gov_type: form.gov_type,
      submitted_by: profile.id, user_id: profile.id, client_id: profile.id,
      requester_email: profile.email, title: form.title.trim(),
      description: form.description.trim(), status: "pending",
      admin_status: "submitted", awarded: false, tracking_id: trackingId,
      form_data: {
        source: "client_portal", service: form.service,
        location: form.location || null, preferred_start: form.preferred_start || null,
      },
    });
    setBusy(false);
    if (err) { setError(err.message); return; }
    setNotice(`Request received. Your tracking ID is ${trackingId}.`);
    setForm({ ...form, title: "", location: "", preferred_start: "", description: "" });
    load();
  }

  if (loading) return <p className="p-8 text-slate-500">Loading…</p>;
  if (!profile) return <div className="mx-auto max-w-3xl p-6"><Empty text="Sign in to see your client portal." /></div>;

  return (
    <div className="mx-auto max-w-7xl p-4 sm:p-6">
      <PageHeader title="Client portal"
        sub="Your contracts, service requests, billing, messages and documents." />
      <ErrorNote error={error} />
      {notice && <p role="status" className="mb-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</p>}

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Contracts" value={contracts.length} accent />
        <Stat label="Open requests" value={requests.filter((r) => stepIndex(r) < 4).length} />
        <Stat label="Outstanding balance" value={money(outstanding)} />
        <Stat label="Documents" value={docs.length} />
      </div>

      <div className="mb-6 flex flex-wrap gap-2">
        <label htmlFor="client-search" className="sr-only">Search your records</label>
        <input id="client-search" type="search" className={`${input} min-w-0 flex-1 sm:max-w-xs`}
          placeholder="Search contracts, requests, messages…"
          value={search} onChange={(e) => setSearch(e.target.value)} />
        <label htmlFor="client-status" className="sr-only">Filter by status</label>
        <select id="client-status" className={`${input} w-auto`} value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="all">All statuses</option>
          {statuses.map((s) => <option key={s} value={s}>{s.replaceAll("_", " ")}</option>)}
        </select>
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[1fr_380px]">
        <div className="min-w-0 space-y-6">
          <section className={card} aria-labelledby="client-contracts">
            <h2 id="client-contracts" className="font-bold text-[#0a1f44]">My contracts</h2>
            {shownContracts.length === 0
              ? <Empty text={contracts.length ? "No contracts match your search." : "No contracts yet. When iVIbeZ awards work for you, it will appear here."} />
              : <ul className="mt-4 space-y-4">
                  {shownContracts.map((c) => (
                    <li key={c.id} className="rounded border border-slate-200 p-4">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-[#0a1f44]">{c.title || c.contract_number || "Contract"}</span>
                        {c.status && <Badge text={c.status} />}
                        {c.payment_status && <Badge text={c.payment_status} />}
                        <span className="ml-auto font-semibold">{money(c.final_amount)}</span>
                      </div>
                      <p className="mt-1 text-xs text-slate-500">
                        {[c.contract_number, c.tracking_id,
                          c.period_start ? `${fmtDate(c.period_start)} – ${fmtDate(c.period_end)}` : null]
                          .filter(Boolean).join(" · ")}
                      </p>
                      {c.description && <p className="mt-2 text-sm text-slate-600">{c.description}</p>}
                      {c.progress_percentage != null && (
                        <div className="mt-3">
                          <div className="flex justify-between text-xs text-slate-500">
                            <span>Progress</span><span>{Math.round(Number(c.progress_percentage))}%</span>
                          </div>
                          <div className="mt-1 h-2 rounded bg-slate-100" role="progressbar"
                            aria-valuenow={Math.round(Number(c.progress_percentage))}
                            aria-valuemin={0} aria-valuemax={100}
                            aria-label={`Progress for ${c.title || c.contract_number || "contract"}`}>
                            <div className="h-2 rounded bg-emerald-600"
                              style={{ width: `${Math.min(100, Math.max(0, Number(c.progress_percentage)))}%` }} />
                          </div>
                        </div>
                      )}
                      <button
                        type="button"
                        className="mt-3 inline-flex min-h-[44px] items-center rounded border border-slate-500 bg-white px-4 py-2 text-sm font-semibold text-[#0a1f44] hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-green-700 focus:ring-offset-2"
                        aria-expanded={openProgress.includes(c.id)}
                        aria-label={`${openProgress.includes(c.id) ? "Hide" : "View"} progress for ${c.title || c.contract_number || "contract"}`}
                        onClick={() => setOpenProgress((open) =>
                          open.includes(c.id) ? open.filter((x) => x !== c.id) : [...open, c.id])}
                      >
                        {openProgress.includes(c.id) ? "Hide progress" : "View progress"}
                      </button>
                      {openProgress.includes(c.id) && (
                        <div className="mt-3">
                          <ContractProgress contractId={c.id} mode="client" />
                        </div>
                      )}
                    </li>
                  ))}
                </ul>}
          </section>

          <section className={card} aria-labelledby="client-requests">
            <h2 id="client-requests" className="font-bold text-[#0a1f44]">Service requests &amp; status</h2>
            {shownRequests.length === 0
              ? <Empty text={requests.length ? "No requests match your search." : "No service requests yet. Use the form to request service."} />
              : <ul className="mt-4 space-y-4">
                  {shownRequests.map((r) => {
                    const step = stepIndex(r);
                    return (
                      <li key={r.id} className="rounded border border-slate-200 p-4">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-[#0a1f44]">{r.title || "Service request"}</span>
                          {r.status && <Badge text={r.status} />}
                          <span className="ml-auto text-xs text-slate-500">
                            {[r.tracking_id, fmtDate(r.created_at)].filter(Boolean).join(" · ")}
                          </span>
                        </div>
                        {r.description && <p className="mt-2 text-sm text-slate-600">{r.description}</p>}
                        <ol className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-xs" aria-label="Request progress">
                          {STEPS.map((s, i) => (
                            <li key={s} aria-current={i === step ? "step" : undefined}
                              className={i <= step ? "font-semibold text-emerald-700" : "text-slate-500"}>
                              {i < step ? "✓ " : ""}{s}
                            </li>
                          ))}
                        </ol>
                      </li>
                    );
                  })}
                </ul>}
          </section>

          <section className={card} aria-labelledby="client-billing">
            <div className="flex flex-wrap items-center gap-2"><h2 id="client-billing" className="font-bold text-[#0a1f44]">Invoices &amp; payments</h2><Link href="/client/invoices" className="ml-auto text-sm text-emerald-700 underline">View &amp; pay invoices</Link></div>
            {contracts.length === 0 && payments.length === 0
              ? <Empty text="No billing yet. Contract amounts and payment status will appear here." />
              : <>
                  <div tabIndex={0} role="region" aria-label="Scrollable billing table" className="mt-3 overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <caption className="sr-only">Contract billing and payment status</caption>
                      <thead><tr className="border-b bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                        <th scope="col" className="px-3 py-2">Contract</th>
                        <th scope="col" className="px-3 py-2">Amount</th>
                        <th scope="col" className="px-3 py-2">Payment status</th>
                      </tr></thead>
                      <tbody>
                        {shownContracts.map((c) => (
                          <tr key={c.id} className="border-b">
                            <td className="px-3 py-2">{c.contract_number || c.title || c.tracking_id || "—"}</td>
                            <td className="px-3 py-2">{money(c.final_amount)}</td>
                            <td className="px-3 py-2">{c.payment_status ? <Badge text={c.payment_status} /> : "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {payments.length > 0 && (
                    <ul className="mt-4 space-y-2 text-sm">
                      {payments.map((p) => (
                        <li key={p.id} className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold">{money(p.amount)}</span>
                          {p.payment_status && <Badge text={p.payment_status} />}
                          <span className="text-xs text-slate-500">
                            {[p.payment_method, p.paid_at ? `paid ${fmtDate(p.paid_at)}` : fmtDate(p.created_at)]
                              .filter(Boolean).join(" · ")}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </>}
          </section>

          <div className="grid gap-6 md:grid-cols-2">
            <section className={card} aria-labelledby="client-messages">
              <h2 id="client-messages" className="font-bold text-[#0a1f44]">Messages</h2>
              {shownMessages.length === 0
                ? <Empty text="No messages on file for your email yet." />
                : <ul className="mt-3 space-y-3 text-sm">
                    {shownMessages.map((m) => (
                      <li key={m.id} className="border-l-2 border-emerald-600 pl-3">
                        <span className="font-semibold text-[#0a1f44]">{m.subject || m.service || "Message"}</span>
                        <span className="block text-slate-600">{m.message}</span>
                        <span className="block text-xs text-slate-500">{fmtDate(m.created_at)} · {m.status}</span>
                      </li>
                    ))}
                  </ul>}
            </section>
            <section className={card} aria-labelledby="client-docs">
              <h2 id="client-docs" className="font-bold text-[#0a1f44]">Documents</h2>
              {shownDocs.length === 0
                ? <Empty text="No documents shared with you yet." />
                : <ul className="mt-3 space-y-2 text-sm">
                    {shownDocs.map((d) => (
                      <li key={d.id} className="flex flex-wrap items-center gap-2">
                        <span className="min-w-0 break-words">{d.title}</span>
                        <span className="text-xs capitalize text-slate-500">{d.kind} · {fmtDate(d.created_at)}</span>
                        {d.url && <a className="ml-auto inline-flex min-h-6 items-center text-emerald-700 underline"
                          href={d.url} target="_blank" rel="noopener noreferrer"
                          aria-label={`Open document ${d.title} (opens in new tab)`}>Open</a>}
                      </li>
                    ))}
                  </ul>}
            </section>
          </div>
        </div>

        <form className={card} onSubmit={submitRequest} aria-labelledby="client-request-form">
          <h2 id="client-request-form" className="font-bold text-[#0a1f44]">Request service</h2>
          <p className="mt-1 text-sm text-slate-500">Tell us what you need; we will track it here.</p>
          <Field label="Title" required>
            <input className={input} value={form.title} maxLength={300}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              placeholder="e.g. Weekly janitorial — Glen Burnie office" />
          </Field>
          <Field label="Service">
            <select className={input} value={form.service}
              onChange={(e) => setForm({ ...form, service: e.target.value })}>
              <option>Janitorial / facility services</option>
              <option>Waste &amp; recycling</option>
              <option>Paper &amp; consumables</option>
              <option>Secure data destruction</option>
              <option>Professional services</option>
              <option>Other</option>
            </select>
          </Field>
          <Field label="Sector">
            <select className={input} value={form.gov_type}
              onChange={(e) => setForm({ ...form, gov_type: e.target.value })}>
              <option value="commercial">Commercial</option>
              <option value="federal">Federal</option>
              <option value="state">State</option>
              <option value="local">Local government</option>
            </select>
          </Field>
          <Field label="Location">
            <input className={input} value={form.location} autoComplete="street-address"
              onChange={(e) => setForm({ ...form, location: e.target.value })} />
          </Field>
          <Field label="Preferred start">
            <input type="date" className={input} value={form.preferred_start}
              onChange={(e) => setForm({ ...form, preferred_start: e.target.value })} />
          </Field>
          <Field label="Details" required>
            <textarea className={input} rows={5} value={form.description} maxLength={10000}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="Scope, frequency, square footage, access notes…" />
          </Field>
          <button className={`${btnGreen} mt-5 w-full`} type="submit" disabled={busy}>
            {busy ? "Sending…" : "Submit request"}
          </button>
        </form>
      </div>
    </div>
  );
}
