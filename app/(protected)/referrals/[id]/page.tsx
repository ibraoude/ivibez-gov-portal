"use client";
// app/(protected)/referrals/[id]/page.tsx — one referral, all actions
// inside (0035): pipeline, assignment, reward (admin), conversion
// links + sync, internal notes, history, re-send referrer link.
// Role masking is enforced by /api/referrals/admin; controls shown
// here follow the actor flags it returns.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  REFERRAL_STATUSES, REFERRAL_STATUS_LABELS, REFERRAL_TYPE_LABELS,
  REWARD_STATUSES, REWARD_STATUS_LABELS, referralMoney,
  type ReferralStatus, type ReferralType, type RewardStatus,
} from "@/lib/referrals/shared";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const input =
  "min-h-11 w-full rounded-lg border border-slate-300 px-3 py-2 text-base sm:text-sm " +
  "focus:border-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-500";
const labelCls = "mb-1 mt-3 block text-xs font-semibold uppercase tracking-wide text-slate-500";
const card = "rounded-2xl border border-slate-200 bg-white p-5";
const btnGreen =
  "min-h-11 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white " +
  "hover:bg-emerald-800 focus:outline-none focus:ring-2 focus:ring-emerald-500 disabled:opacity-50";
const btnGhost =
  "min-h-11 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold " +
  "text-slate-700 hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-emerald-500 disabled:opacity-50";

export default function ReferralDetailPage() {
  const params = useParams();
  const id = String(params.id ?? "");
  const [referral, setReferral] = useState<Row | null>(null);
  const [events, setEvents] = useState<Row[]>([]);
  const [candidates, setCandidates] = useState<Row | null>(null);
  const [staff, setStaff] = useState<Row[]>([]);
  const [actor, setActor] = useState<Row | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [notify, setNotify] = useState(true);
  const [rewardAmount, setRewardAmount] = useState("");
  const [rewardStatus, setRewardStatus] = useState("");
  const [rewardMethod, setRewardMethod] = useState("");
  const [adminNotes, setAdminNotes] = useState("");

  const apply = useCallback((json: Row) => {
    const r = json.referral;
    setReferral(r);
    setStatus(r.status);
    setRewardAmount(r.reward_amount != null ? String(r.reward_amount) : "");
    setRewardStatus(r.reward_status);
    setRewardMethod(r.reward_method ?? "");
    setAdminNotes(r.admin_notes ?? "");
    if (json.events) setEvents(json.events);
    if (json.candidates !== undefined) setCandidates(json.candidates);
    if (json.staff) setStaff(json.staff);
    if (json.actor) setActor(json.actor);
  }, []);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/referrals/admin?id=${encodeURIComponent(id)}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Referral could not load.");
      apply(json);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Referral could not load.");
    }
  }, [id, apply]);
  useEffect(() => { load(); }, [load]);

  async function call(method: string, payload: Row, okMessage: string) {
    setBusy(true); setError(""); setNotice("");
    try {
      const res = await fetch("/api/referrals/admin", {
        method, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, ...payload }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Could not save.");
      setNotice(json.changes?.length
        ? `${okMessage} ${json.changes.join("; ")}`
        : okMessage + (json.emailed ? " Referrer emailed." : ""));
      await load();
      return json;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save.");
      return null;
    } finally { setBusy(false); }
  }

  if (!referral) {
    return (
      <main className="w-full min-w-0 space-y-5 p-4 sm:p-6">
        <Link href="/referrals" className="text-sm font-semibold text-emerald-700 underline">
          ← All referrals
        </Link>
        {error
          ? <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">{error}</p>
          : <p className="text-sm text-slate-500" aria-busy="true">Loading referral…</p>}
      </main>
    );
  }

  const r = referral;
  const canWork = actor?.isAdmin || actor?.isManager || actor?.isEmployee;
  const canLink = actor?.isAdmin || actor?.isManager;
  const employeeStatuses = ["new", "contacted", "qualified", "quoted", "closed_lost"];
  const linkRows: { label: string; href: string | null; value: string | null }[] = [
    { label: "CRM contact (referee)", href: r.crm_contact_id ? "/crm" : null, value: r.crm_contact_id },
    { label: "Inbox message", href: r.inbox_message_id ? "/inbox" : null, value: r.inbox_message_id },
    { label: "Service request", href: r.service_request_id ? `/requests/${r.service_request_id}` : null, value: r.service_request_id },
    { label: "Seller lead", href: r.seller_lead_id ? "/dashboard#seller-leads" : null, value: r.seller_lead_id },
    { label: "Quote", href: r.quote_id ? "/quotes" : null, value: r.quote_id },
    { label: "Proposal", href: r.proposal_id ? "/proposals" : null, value: r.proposal_id },
    { label: "Contract", href: r.contract_id ? `/contracts/${r.contract_id}` : null, value: r.contract_id },
  ];
  const candidateGroups: { key: string; field: string; label: string; name: (x: Row) => string }[] = [
    { key: "service_requests", field: "service_request_id", label: "Service requests",
      name: (x) => `${x.tracking_id ?? "Request"} · ${x.title ?? ""} (${x.status})` },
    { key: "quotes", field: "quote_id", label: "Quotes",
      name: (x) => `${x.quote_number ?? "Quote"} · ${x.title ?? ""} (${x.status}${x.amount != null && !actor?.isEmployee ? `, ${referralMoney(x.amount)}` : ""})` },
    { key: "proposals", field: "proposal_id", label: "Proposals",
      name: (x) => `${x.title ?? "Proposal"} (${x.status})` },
    { key: "contracts", field: "contract_id", label: "Contracts",
      name: (x) => `${x.contract_number ?? "Contract"} · ${x.title ?? ""} (${x.completion_status ?? x.status})` },
  ];

  return (
    <main className="w-full min-w-0 space-y-5 p-4 sm:p-6">
      <Link href="/referrals" className="text-sm font-semibold text-emerald-700 underline">
        ← All referrals
      </Link>
      <header className="rounded-2xl bg-[#0a1f44] px-6 py-6 text-white">
        <h1 className="text-2xl font-bold sm:text-3xl">{r.referee_name}</h1>
        <p className="mt-1 text-sm text-slate-300">
          {REFERRAL_TYPE_LABELS[r.referral_type as ReferralType] ?? r.referral_type}
          {" · referred by "}{r.referrer_name ?? r.partner?.name ?? "—"}
          {r.code_used ? ` (${r.code_used})` : ""}
          {" · "}{new Date(r.created_at).toLocaleDateString()}
          {" · via "}{String(r.source).replaceAll("_", " ")}
        </p>
        <p className="mt-3 flex flex-wrap gap-2 text-sm">
          <span className="rounded-full bg-white/15 px-3 py-1 font-semibold">
            {REFERRAL_STATUS_LABELS[r.status as ReferralStatus] ?? r.status}
          </span>
          {!actor?.isEmployee && (
            <span className="rounded-full bg-white/15 px-3 py-1 font-semibold">
              Reward {r.reward_amount != null ? referralMoney(r.reward_amount) : "TBC"}
              {" — "}{REWARD_STATUS_LABELS[r.reward_status as RewardStatus] ?? r.reward_status}
            </span>
          )}
        </p>
      </header>

      {notice && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">{notice}</p>}
      {error && <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">{error}</p>}

      <div className="grid items-start gap-5 lg:grid-cols-2">
        <section className={card} aria-labelledby="ref-details">
          <h2 id="ref-details" className="text-lg font-bold text-[#0a1f44]">Referral details</h2>
          <dl className="mt-3 space-y-2 text-sm">
            {[
              ["Referrer", `${r.referrer_name ?? "—"}${r.referrer_email ? ` · ${r.referrer_email}` : ""}${r.referrer_phone ? ` · ${r.referrer_phone}` : ""}`],
              ["Referred", `${r.referee_name}${r.referee_email ? ` · ${r.referee_email}` : ""}${r.referee_phone ? ` · ${r.referee_phone}` : ""}`],
              ["Company", r.referee_company],
              ["Property", r.property_address],
              ["Service interest", r.service_interest],
              ["Consent confirmed", r.consent_confirmed ? "Yes" : "Not recorded"],
              ["Converted", r.converted_at ? new Date(r.converted_at).toLocaleString() : null],
              ["Closed", r.closed_at ? new Date(r.closed_at).toLocaleString() : null],
            ].filter(([, v]) => v).map(([k, v]) => (
              <div key={k as string} className="flex flex-wrap gap-2">
                <dt className="w-36 shrink-0 font-semibold text-slate-500">{k}</dt>
                <dd className="min-w-0 break-words text-slate-800">{v}</dd>
              </div>
            ))}
          </dl>
          {r.message && (
            <p className="mt-4 whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
              {r.message}
            </p>
          )}
          <h3 className="mt-5 font-bold text-[#0a1f44]">Linked records</h3>
          <ul className="mt-2 space-y-1 text-sm">
            {linkRows.map((l) => (
              <li key={l.label} className="flex flex-wrap items-center gap-2">
                <span className="w-44 shrink-0 text-slate-500">{l.label}</span>
                {l.value && l.href
                  ? <Link href={l.href} className="font-semibold text-emerald-700 underline">Open</Link>
                  : <span className="text-slate-400">Not linked</span>}
              </li>
            ))}
            <li className="flex flex-wrap items-center gap-2">
              <span className="w-44 shrink-0 text-slate-500">Emails</span>
              <Link href="/email-log" className="font-semibold text-emerald-700 underline">
                Open Email Log
              </Link>
              <span className="text-slate-400">(related: referral)</span>
            </li>
          </ul>
          {canWork && (
            <div className="mt-5 flex flex-wrap gap-2">
              <button type="button" disabled={busy} className={btnGhost}
                onClick={() => call("POST", { action: "resend_status" },
                  "Referral link + status page re-emailed to the referrer.")}>
                Re-send referrer link
              </button>
              {canLink && (
                <button type="button" disabled={busy} className={btnGhost}
                  onClick={() => call("POST", { action: "sync_conversion" },
                    "Conversion sync done.")}>
                  Sync conversion from linked records
                </button>
              )}
            </div>
          )}
        </section>

        <div className="space-y-5">
          {canWork && (
            <section className={card} aria-labelledby="ref-pipeline">
              <h2 id="ref-pipeline" className="text-lg font-bold text-[#0a1f44]">Pipeline</h2>
              <label htmlFor="ref-status" className={labelCls}>Status</label>
              <select id="ref-status" value={status} className={input}
                onChange={(e) => setStatus(e.target.value)}>
                {REFERRAL_STATUSES
                  .filter((s) => !actor?.isEmployee || employeeStatuses.includes(s) || s === r.status)
                  .map((s) => (
                    <option key={s} value={s}>{REFERRAL_STATUS_LABELS[s]}</option>
                  ))}
              </select>
              {actor?.isAdmin && (
                <>
                  <label htmlFor="ref-assigned" className={labelCls}>Assigned to</label>
                  <select id="ref-assigned" className={input}
                    value={r.assigned_to ?? ""}
                    onChange={(e) => call("PATCH",
                      { assigned_to: e.target.value || null }, "Assignment saved.")}>
                    <option value="">Unassigned (admin only)</option>
                    {staff.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.full_name || [s.first_name, s.last_name].filter(Boolean).join(" ") || s.email}
                        {" "}({s.role})
                      </option>
                    ))}
                  </select>
                </>
              )}
              <label className="mt-3 flex items-start gap-2 text-sm text-slate-700">
                <input type="checkbox" checked={notify}
                  onChange={(e) => setNotify(e.target.checked)}
                  className="mt-1 h-4 w-4 accent-emerald-700" />
                Email the referrer this status update (with a fresh status link)
              </label>
              <button type="button" disabled={busy || status === r.status}
                className={`${btnGreen} mt-4`}
                onClick={() => call("PATCH",
                  { status, notify_referrer: notify }, "Status saved.")}>
                Save status
              </button>
            </section>
          )}

          {actor?.isAdmin && (
            <section className={card} aria-labelledby="ref-reward">
              <h2 id="ref-reward" className="text-lg font-bold text-[#0a1f44]">Reward</h2>
              <p className="mt-1 text-sm text-slate-500">
                Admin only. Seller reward is $500 after closing and funding;
                service rewards are whatever was confirmed in writing.
                {r.reward_paid_at
                  ? ` Paid ${new Date(r.reward_paid_at).toLocaleDateString()}.` : ""}
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="reward-amount" className={labelCls}>Amount ($)</label>
                  <input id="reward-amount" type="number" min="0" step="0.01"
                    value={rewardAmount} className={input}
                    onChange={(e) => setRewardAmount(e.target.value)} />
                </div>
                <div>
                  <label htmlFor="reward-status" className={labelCls}>Reward status</label>
                  <select id="reward-status" value={rewardStatus} className={input}
                    onChange={(e) => setRewardStatus(e.target.value)}>
                    {REWARD_STATUSES.map((s) => (
                      <option key={s} value={s}>{REWARD_STATUS_LABELS[s]}</option>
                    ))}
                  </select>
                </div>
              </div>
              <label htmlFor="reward-method" className={labelCls}>
                Payment method / reference
              </label>
              <input id="reward-method" value={rewardMethod} className={input}
                placeholder="e.g. Zelle, check #1234"
                onChange={(e) => setRewardMethod(e.target.value)} />
              <div className="mt-4 flex flex-wrap gap-2">
                <button type="button" disabled={busy} className={btnGreen}
                  onClick={() => call("PATCH", {
                    reward_amount: rewardAmount === "" ? null : Number(rewardAmount),
                    reward_status: rewardStatus,
                    reward_method: rewardMethod,
                    notify_referrer: notify,
                  }, "Reward saved.")}>
                  Save reward
                </button>
                {r.reward_status !== "paid" && (
                  <button type="button" disabled={busy} className={btnGhost}
                    onClick={() => call("PATCH", {
                      reward_amount: rewardAmount === "" ? null : Number(rewardAmount),
                      reward_status: "paid",
                      reward_method: rewardMethod,
                      notify_referrer: true,
                    }, "Reward marked paid.")}>
                    Mark paid + email referrer
                  </button>
                )}
              </div>
            </section>
          )}

          {canLink && candidates && (
            <section className={card} aria-labelledby="ref-convert">
              <h2 id="ref-convert" className="text-lg font-bold text-[#0a1f44]">
                Conversion tracking
              </h2>
              <p className="mt-1 text-sm text-slate-500">
                Records matching this referee. Link the request, quote,
                proposal or contract this referral turned into — or use
                “Sync conversion” to auto-link exact matches and advance
                the pipeline from their statuses.
              </p>
              {candidateGroups.map((g) => {
                const rows: Row[] = candidates[g.key] ?? [];
                if (!rows.length) return null;
                return (
                  <div key={g.key} className="mt-4">
                    <h3 className="text-sm font-bold text-slate-700">{g.label}</h3>
                    <ul className="mt-1 divide-y divide-slate-100">
                      {rows.map((x) => {
                        const linked = r[g.field] === x.id;
                        return (
                          <li key={x.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                            <span className="min-w-0 break-words">{g.name(x)}</span>
                            {linked
                              ? <span className="font-semibold text-emerald-700">Linked</span>
                              : (
                                <button type="button" disabled={busy} className={btnGhost}
                                  onClick={() => call("PATCH",
                                    { [g.field]: x.id }, "Record linked.")}>
                                  Link
                                </button>
                              )}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                );
              })}
              {candidateGroups.every((g) => !(candidates[g.key] ?? []).length) && (
                <p className="mt-3 text-sm text-slate-500">
                  No matching request/quote/proposal/contract found yet.
                  When the referee becomes a client, sync again.
                </p>
              )}
            </section>
          )}

          {canLink && (
            <section className={card} aria-labelledby="ref-notes">
              <h2 id="ref-notes" className="text-lg font-bold text-[#0a1f44]">
                Internal notes
              </h2>
              <p className="mt-1 text-sm text-slate-500">
                Admin/assigned manager only — never shown to the referrer,
                referee, employee or contractor.
              </p>
              <label htmlFor="admin-notes" className="sr-only">Internal notes</label>
              <textarea id="admin-notes" rows={4} value={adminNotes}
                className={`${input} mt-3`}
                onChange={(e) => setAdminNotes(e.target.value)} />
              <button type="button" disabled={busy} className={`${btnGreen} mt-3`}
                onClick={() => call("PATCH", { admin_notes: adminNotes }, "Notes saved.")}>
                Save notes
              </button>
            </section>
          )}
        </div>
      </div>

      <section className={card} aria-labelledby="ref-history">
        <h2 id="ref-history" className="text-lg font-bold text-[#0a1f44]">History</h2>
        {events.length === 0
          ? <p className="mt-2 text-sm text-slate-500">No history yet.</p>
          : (
            <ul className="mt-3 space-y-3">
              {events.map((e) => (
                <li key={e.id} className="border-l-2 border-emerald-600 pl-3 text-sm">
                  <p className="font-semibold text-slate-800">
                    {String(e.event_type).replaceAll("_", " ")}
                    {e.from_status && e.to_status && e.from_status !== e.to_status
                      ? `: ${e.from_status} → ${e.to_status}` : ""}
                    <span className="font-normal text-slate-500">
                      {" · "}{new Date(e.created_at).toLocaleString()}
                      {e.actor_email ? ` · ${e.actor_email}` : ""}
                    </span>
                  </p>
                  {e.note && <p className="text-slate-600">{e.note}</p>}
                </li>
              ))}
            </ul>
          )}
      </section>
    </main>
  );
}
