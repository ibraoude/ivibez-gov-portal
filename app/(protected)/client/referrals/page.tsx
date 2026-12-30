"use client";

// Client referrals: only referrals this client made (the API scopes
// and masks server-side — referee contact details and internal notes
// never return), their status and rewards, plus the client's own
// share link. Submitting a referral uses the public referral form,
// which credits the signed-in referrer automatically.

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { input, Badge, Empty, fmtDate } from "@/app/components/backoffice/shared";
import {
  Hero, Kpi, Notice, ClientSectionNav, ClientPageShell, useClientPortal, clientCan,
  pageWrap, panel, panelTitle, btnGreenLg, btnOutline,
} from "@/app/components/backoffice/client-system";
import {
  REFERRAL_STATUS_LABELS, REFERRAL_TYPE_LABELS, REWARD_STATUS_LABELS,
  referralMoney, type ReferralStatus, type ReferralType, type RewardStatus,
} from "@/lib/referrals/shared";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

export default function ClientReferralsPage() {
  const { profile, scope, loading, isContractor } = useClientPortal();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [stats, setStats] = useState<Row | null>(null);
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [shareUrl, setShareUrl] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/referrals/admin");
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Referrals could not load.");
      setRows(json.referrals ?? []);
      setStats(json.stats ?? null);
      const code = (json.referrals ?? []).find((r: Row) => r.partner?.code)?.partner?.code;
      if (code) {
        setShareUrl(`${window.location.origin}/referral-form?ref=${encodeURIComponent(code)}`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Referrals could not load.");
      setRows([]);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (rows ?? []).filter((r) =>
      !q || [r.referee_name, r.referee_company, r.service_interest, r.status]
        .some((v) => String(v ?? "").toLowerCase().includes(q)));
  }, [rows, search]);

  async function getMyLink() {
    if (!profile?.email || busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const res = await fetch("/api/referrals/admin", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "register_partner",
          name: profile.displayName || profile.email,
          email: profile.email,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Could not get your link.");
      if (json.share_url) setShareUrl(json.share_url);
      setNotice(
        `Your referral code is ${json.partner.code}. Share your link and ` +
        "new referrals are credited to you automatically. Your private " +
        "status link was emailed to you.");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not get your link.");
    } finally {
      setBusy(false);
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setNotice("Referral link copied.");
    } catch {
      setError("Copy failed — select the link and copy it manually.");
    }
  }

  const converted = (rows ?? []).filter((r) =>
    ["converted", "closed_won"].includes(r.status)).length;

  return (
    <ClientPageShell loading={loading} isContractor={isContractor} profile={profile}>
      <div className={pageWrap}>
        <Hero eyebrow="Client portal" title="My referrals"
          sub="Referrals you made, their status and your rewards. Share your link and new referrals are credited to you automatically."
          actions={<>
            <button type="button" onClick={getMyLink} disabled={busy} className={btnGreenLg}>
              {busy ? "Working…" : shareUrl ? "Refresh my link" : "Get my referral link"}
            </button>
            <Link href="/referral-form" className={btnOutline}>Refer someone</Link>
          </>} />
        <ClientSectionNav />
        {scope?.company && !clientCan(scope.myTeamRole, "view_referrals") && (
          <Notice kind="info">
            Your team role does not include company referrals, so only your own
            records appear here.
          </Notice>
        )}
        {error && <Notice kind="error">{error}</Notice>}
        {notice && <Notice kind="success">{notice}</Notice>}

        {shareUrl && (
          <section className={panel} aria-labelledby="share-link">
            <h2 id="share-link" className={panelTitle}>Your share link</h2>
            <div className="mt-3 flex flex-wrap gap-2">
              <label htmlFor="referral-share-url" className="sr-only">Your referral share link</label>
              <input id="referral-share-url" readOnly value={shareUrl}
                className={`${input} min-h-11 min-w-0 flex-1`}
                onFocus={(e) => e.target.select()} />
              <button type="button" onClick={copyLink} className={btnOutline}>
                Copy link
              </button>
            </div>
            <p className="mt-2 text-xs text-slate-500">
              Anyone who requests service through this link is credited to
              you. Reward terms are on the{" "}
              <Link href="/referral-terms" className="font-semibold text-[#15803d] underline">
                referral terms
              </Link>{" "}
              page.
            </p>
          </section>
        )}

        <div className="grid grid-cols-2 gap-4 xl:grid-cols-4" aria-label="Referral summary">
          <Kpi label="Referrals made" value={rows?.length ?? 0} />
          <Kpi label="Converted" value={converted} tone="green" />
          <Kpi label="Reward pending / approved"
            value={stats?.rewardPendingTotal != null
              ? referralMoney(stats.rewardPendingTotal) : "—"} tone="amber" />
          <Kpi label="Reward paid" tone="green"
            value={stats?.rewardPaidTotal != null
              ? referralMoney(stats.rewardPaidTotal) : "—"} />
        </div>

        <section className={panel} aria-labelledby="my-referrals">
          <h2 id="my-referrals" className={panelTitle}>Referrals you made</h2>
          <div className="mt-4">
            <label htmlFor="referral-search" className="sr-only">Search referrals</label>
            <input id="referral-search" type="search"
              className={`${input} min-h-11 sm:max-w-sm`}
              placeholder="Search name, company, service…"
              value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          {rows === null
            ? <p className="py-8 text-center text-sm text-slate-500" role="status">
                Loading your referrals…
              </p>
            : shown.length === 0
              ? <Empty text={rows.length
                  ? "No referrals match your search."
                  : "No referrals yet. Get your share link above, or refer someone directly."} />
              : <ul className="mt-4 grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
                  {shown.map((r) => (
                    <li key={r.id} className="min-w-0 rounded-2xl border border-slate-200 p-4">
                      <div className="flex flex-wrap items-start gap-2">
                        <span className="min-w-0 flex-1">
                          <span className="block break-words font-semibold text-[#0a1f44]">
                            {r.referee_name || "Referral"}
                          </span>
                          <span className="block break-words text-xs text-slate-500">
                            {[
                              REFERRAL_TYPE_LABELS[r.referral_type as ReferralType] ??
                                r.referral_type,
                              r.referee_company, r.service_interest,
                              fmtDate(r.created_at),
                            ].filter(Boolean).join(" · ")}
                          </span>
                        </span>
                        <Badge text={
                          REFERRAL_STATUS_LABELS[r.status as ReferralStatus] ??
                          String(r.status ?? "").replaceAll("_", " ")} />
                      </div>
                      <p className="mt-3 text-sm text-slate-600">
                        Reward:{" "}
                        <strong className="text-[#0a1f44]">
                          {r.reward_amount != null
                            ? referralMoney(r.reward_amount) : "—"}
                        </strong>{" "}
                        · {REWARD_STATUS_LABELS[r.reward_status as RewardStatus] ??
                          String(r.reward_status ?? "").replaceAll("_", " ")}
                      </p>
                    </li>
                  ))}
                </ul>}
        </section>
      </div>
    </ClientPageShell>
  );
}
