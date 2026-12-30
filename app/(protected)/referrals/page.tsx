"use client";
// app/(protected)/referrals/page.tsx — Referrals (0035). Role scope is
// enforced by /api/referrals/admin: admin all, manager/employee
// assigned only (employee sees no dollars), client/contractor only
// referrals they made. Rows are clickable; every action lives inside
// the opened referral (no side buttons on list rows).
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import {
  REFERRAL_STATUSES, REFERRAL_STATUS_LABELS, REFERRAL_TYPE_LABELS,
  REWARD_STATUS_LABELS, referralMoney,
  type ReferralStatus, type ReferralType, type RewardStatus,
} from "@/lib/referrals/shared";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const input =
  "min-h-11 w-full rounded-lg border border-slate-300 px-3 py-2 text-base sm:text-sm " +
  "focus:border-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-500";
const labelCls = "mb-1 mt-3 block text-xs font-semibold uppercase tracking-wide text-slate-500";

function statusBadge(status: string) {
  if (["closed_won", "converted"].includes(status)) return "bg-emerald-100 text-emerald-800";
  if (["closed_lost", "rejected", "duplicate"].includes(status)) return "bg-slate-100 text-slate-700";
  if (status === "new") return "bg-amber-100 text-amber-800";
  return "bg-blue-100 text-blue-800";
}

export default function ReferralsPage() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [stats, setStats] = useState<Row | null>(null);
  const [actor, setActor] = useState<Row | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/referrals/admin");
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Referrals could not load.");
      setRows(json.referrals ?? []);
      setStats(json.stats ?? null);
      setActor(json.actor ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Referrals could not load.");
      setRows([]);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const shown = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (rows ?? []).filter((r) => {
      if (filter === "reward_due") {
        if (!["pending", "approved"].includes(r.reward_status) ||
            !["converted", "closed_won"].includes(r.status)) return false;
      } else if (filter !== "all" && r.status !== filter) return false;
      if (!term) return true;
      return [r.referee_name, r.referee_email, r.referrer_name,
              r.referrer_email, r.code_used, r.property_address,
              r.service_interest]
        .some((v) => String(v ?? "").toLowerCase().includes(term));
    });
  }, [rows, filter, search]);

  async function createReferral(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const get = (n: string) => String(data.get(n) ?? "").trim();
    setBusy(true); setError(""); setNotice("");
    try {
      const res = await fetch("/api/referrals/admin", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create",
          referral_type: get("referral_type"),
          referrer_name: get("referrer_name"),
          referrer_email: get("referrer_email"),
          referrer_phone: get("referrer_phone"),
          referee_name: get("referee_name"),
          referee_email: get("referee_email"),
          referee_phone: get("referee_phone"),
          referee_company: get("referee_company"),
          service_interest: get("service_interest"),
          property_address: get("property_address"),
          message: get("message"),
          reward_amount: get("reward_amount"),
          consent: data.get("consent") === "on",
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Could not add referral.");
      setNotice(json.already_on_file
        ? "That referrer already has this person on file — original kept."
        : json.duplicate
          ? "Saved as a duplicate (earlier referral takes priority)."
          : "Referral added. The referrer was emailed their status link.");
      form.reset(); setShowCreate(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add referral.");
    } finally { setBusy(false); }
  }

  async function getMyLink() {
    setBusy(true); setError(""); setNotice("");
    try {
      const supabase = createClient();
      const { data: { user } } = await supabase.auth.getUser();
      const email = user?.email ?? "";
      let name = "";
      if (user) {
        const { data: profile } = await supabase.from("profiles")
          .select("full_name,first_name,last_name").eq("id", user.id).maybeSingle();
        name = profile?.full_name ||
          [profile?.first_name, profile?.last_name].filter(Boolean).join(" ");
      }
      if (!email) throw new Error("Could not read your account email. Use the public referral form instead.");
      const res = await fetch("/api/referrals/admin", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "register_partner", name: name || email, email }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Could not get your link.");
      setNotice(`Your referral code is ${json.partner.code}. Share: ${json.share_url} — your private status link was emailed to you.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not get your link.");
    } finally { setBusy(false); }
  }

  const title = actor?.isOwnOnly ? "My Referrals"
    : actor?.isManager || actor?.isEmployee ? "Assigned Referrals"
    : "Referrals";

  return (
    <main className="w-full min-w-0 space-y-5 p-4 sm:p-6">
      <header className="rounded-2xl bg-[#0a1f44] px-6 py-6 text-white">
        <h1 className="text-2xl font-bold sm:text-3xl">{title}</h1>
        <p className="mt-1 text-sm text-slate-300">
          {actor?.isOwnOnly
            ? "Referrals you made, their status and your rewards. Share your link and new referrals are credited to you automatically."
            : actor?.isEmployee
              ? "Referrals assigned to you. Open one to work the pipeline."
              : "Every referral in one pipeline — referrer, referee, CRM/Inbox/request/quote/contract conversion and reward. Open a referral to assign, link records, sync conversion or mark a reward paid."}
        </p>
        {stats && (
          <p className="mt-3 text-sm">
            <span className="font-semibold text-emerald-300">{stats.total}</span> total
            {" · "}{stats.byStatus?.new ?? 0} new
            {" · "}{(stats.byStatus?.converted ?? 0) + (stats.byStatus?.closed_won ?? 0)} converted/closed
            {stats.rewardPendingTotal != null && (
              <>{" · "}<span className="font-semibold text-emerald-300">
                {referralMoney(stats.rewardPendingTotal)}</span> reward pending/approved
              {" · "}{referralMoney(stats.rewardPaidTotal)} paid</>
            )}
          </p>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          {(actor?.isAdmin || actor?.isManager) && (
            <button type="button" onClick={() => setShowCreate((v) => !v)}
              aria-expanded={showCreate}
              className="min-h-11 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 focus:outline-none focus:ring-2 focus:ring-emerald-400">
              {showCreate ? "Close" : "Add a referral"}
            </button>
          )}
          <button type="button" onClick={getMyLink} disabled={busy}
            className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-[#0a1f44] hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-emerald-400 disabled:opacity-50">
            Get my referral link
          </button>
          <Link href="/referral-form"
            className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-white hover:bg-white/10 focus:outline-none focus:ring-2 focus:ring-emerald-400">
            Public referral page
          </Link>
        </div>
      </header>

      {notice && <p role="status" className="break-words rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">{notice}</p>}
      {error && <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">{error}</p>}

      {showCreate && (
        <form onSubmit={createReferral} className="rounded-2xl border border-slate-200 bg-white p-5">
          <h2 className="text-lg font-bold text-[#0a1f44]">Add a referral</h2>
          <p className="mt-1 text-sm text-slate-500">
            For a referral that came in by phone or email. The referrer gets
            their code, share link and private status link by email; the
            referee is filed in CRM + Inbox (plus a service request or
            seller lead).
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="cr-type" className={labelCls}>Type</label>
              <select id="cr-type" name="referral_type" className={input} defaultValue="seller">
                {(Object.keys(REFERRAL_TYPE_LABELS) as ReferralType[]).map((t) => (
                  <option key={t} value={t}>{REFERRAL_TYPE_LABELS[t]}</option>
                ))}
              </select>
              <label htmlFor="cr-referrer-name" className={labelCls}>Referrer name *</label>
              <input id="cr-referrer-name" name="referrer_name" required className={input} />
              <label htmlFor="cr-referrer-email" className={labelCls}>Referrer email *</label>
              <input id="cr-referrer-email" name="referrer_email" type="email" required className={input} />
              <label htmlFor="cr-referrer-phone" className={labelCls}>Referrer phone</label>
              <input id="cr-referrer-phone" name="referrer_phone" type="tel" className={input} />
              {actor?.isAdmin && (
                <>
                  <label htmlFor="cr-reward" className={labelCls}>
                    Reward amount (blank = $500 seller default / none for service)
                  </label>
                  <input id="cr-reward" name="reward_amount" type="number" min="0" step="0.01" className={input} />
                </>
              )}
            </div>
            <div>
              <label htmlFor="cr-referee-name" className={labelCls}>Referred name *</label>
              <input id="cr-referee-name" name="referee_name" required className={input} />
              <label htmlFor="cr-referee-email" className={labelCls}>Referred email</label>
              <input id="cr-referee-email" name="referee_email" type="email" className={input} />
              <label htmlFor="cr-referee-phone" className={labelCls}>Referred phone</label>
              <input id="cr-referee-phone" name="referee_phone" type="tel" className={input} />
              <label htmlFor="cr-referee-company" className={labelCls}>Company</label>
              <input id="cr-referee-company" name="referee_company" className={input} />
              <label htmlFor="cr-property" className={labelCls}>Property address (seller)</label>
              <input id="cr-property" name="property_address" className={input} />
              <label htmlFor="cr-service" className={labelCls}>Service interest</label>
              <input id="cr-service" name="service_interest" className={input} />
            </div>
          </div>
          <label htmlFor="cr-message" className={labelCls}>Notes</label>
          <textarea id="cr-message" name="message" rows={3} className={input} />
          <label className="mt-3 flex items-start gap-2 text-sm text-slate-700">
            <input name="consent" type="checkbox" className="mt-1 h-4 w-4 accent-emerald-700" />
            The referred person gave permission to share their details.
          </label>
          <button type="submit" disabled={busy}
            className="mt-4 min-h-11 rounded-lg bg-emerald-700 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-800 focus:outline-none focus:ring-2 focus:ring-emerald-500 disabled:opacity-50">
            {busy ? "Saving…" : "Save referral"}
          </button>
        </form>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {["all", ...REFERRAL_STATUSES, "reward_due"].map((f) => (
          <button key={f} type="button" onClick={() => setFilter(f)}
            aria-pressed={filter === f}
            className={`min-h-11 rounded-lg px-3 py-2 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500 ${
              filter === f ? "bg-emerald-700 text-white"
                : "border border-slate-300 bg-white text-slate-700"}`}>
            {f === "all" ? "All"
              : f === "reward_due" ? "Reward due"
              : REFERRAL_STATUS_LABELS[f as ReferralStatus]}
          </button>
        ))}
        <label className="sr-only" htmlFor="referral-search">Search referrals</label>
        <input id="referral-search" value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search referee, referrer, code, property…"
          className="min-h-11 min-w-56 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-base sm:text-sm" />
      </div>

      {rows === null ? (
        <p className="text-sm text-slate-500" aria-busy="true">Loading referrals…</p>
      ) : shown.length === 0 ? (
        <p className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
          No referrals match. Referrals arrive from the public{" "}
          <Link href="/referral-form" className="font-semibold text-emerald-700 underline">
            referral page
          </Link>{" "}
          and share links{actor?.isAdmin || actor?.isManager
            ? ", or add one above" : ""}.
        </p>
      ) : (
        <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-white">
          {shown.map((r) => (
            <li key={r.id}>
              <Link href={`/referrals/${r.id}`}
                className="flex min-w-0 flex-wrap items-center justify-between gap-3 px-4 py-4 hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-emerald-500">
                <span className="min-w-0">
                  <span className="block truncate font-semibold text-[#0a1f44]">
                    {r.referee_name}
                    <span className="font-normal text-slate-500">
                      {" "}· referred by {r.referrer_name ?? r.partner?.name ?? "—"}
                      {r.code_used ? ` (${r.code_used})` : ""}
                    </span>
                  </span>
                  <span className="block text-sm text-slate-500">
                    {REFERRAL_TYPE_LABELS[r.referral_type as ReferralType] ?? r.referral_type}
                    {r.property_address ? ` · ${r.property_address}` : ""}
                    {r.service_interest ? ` · ${r.service_interest}` : ""}
                    {" · "}{new Date(r.created_at).toLocaleDateString()}
                    {r.contract_id ? " · contract linked"
                      : r.quote_id ? " · quote linked"
                      : r.service_request_id ? " · request linked" : ""}
                  </span>
                </span>
                <span className="flex items-center gap-3">
                  <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${statusBadge(r.status)}`}>
                    {REFERRAL_STATUS_LABELS[r.status as ReferralStatus] ?? r.status}
                  </span>
                  {!actor?.isEmployee && (
                    <span className="text-right">
                      <span className="block font-bold text-[#0a1f44]">
                        {r.reward_amount != null ? referralMoney(r.reward_amount) : "—"}
                      </span>
                      <span className="block text-xs text-slate-500">
                        {REWARD_STATUS_LABELS[r.reward_status as RewardStatus] ?? r.reward_status}
                      </span>
                    </span>
                  )}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
