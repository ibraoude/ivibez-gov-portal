/* eslint-disable @typescript-eslint/no-explicit-any -- bid API JSON shapes; see _shared types. */
"use client";

export const dynamic = "force-dynamic";

// /bid-opportunities — admin (all) / manager (assigned only) list.
// Rows are clickable; every action lives inside the opened opportunity.
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useProfile } from "@/app/components/backoffice/shared";
import {
  BidStaffGate, ErrorNote, Opportunity, PageTitle, StatusBadge,
  bidApi, btnGreen, cardCls, fmtDateTime, inputCls, labelCls, money,
} from "./_shared";

const FILTERS = ["all", "draft", "open", "closed", "awarded", "cancelled"] as const;

function ListContent() {
  const { profile } = useProfile();
  const [rows, setRows] = useState<Opportunity[]>([]);
  const [viewer, setViewer] = useState<{ is_admin: boolean; is_manager_only: boolean } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("all");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await bidApi("/api/bid-opportunities");
        if (cancelled) return;
        setRows(data.opportunities ?? []);
        setViewer(data.viewer ?? null);
      } catch (e: any) {
        if (!cancelled) setError(e.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const visible = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return rows.filter((r) => {
      if (filter !== "all" && r.status !== filter) return false;
      if (!needle) return true;
      return [r.title, r.scope, r.location, r.trade]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(needle));
    });
  }, [rows, q, filter]);

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const r of rows) c[r.status] = (c[r.status] ?? 0) + 1;
    return c;
  }, [rows]);

  return (
    <div className="w-full min-w-0">
      <PageTitle
        title="Contractor Bidding"
        sub={
          viewer?.is_manager_only
            ? "Bid opportunities assigned to you. Publish work, invite active contractors, compare bids and award."
            : "Publish work to active contractors, compare bids and award. Managers see only opportunities assigned to them."
        }
      />
      <ErrorNote error={error} />

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          ["Open", counts.open ?? 0],
          ["Draft", counts.draft ?? 0],
          ["Closed — awaiting award", counts.closed ?? 0],
          ["Awarded", counts.awarded ?? 0],
        ].map(([label, value]) => (
          <div key={label} className={cardCls}>
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p>
            <p className="mt-1 text-3xl font-bold text-[#0a1f44]">{value}</p>
          </div>
        ))}
      </div>

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="min-w-56 flex-1">
          <label htmlFor="bid-search" className={labelCls}>Search opportunities</label>
          <input
            id="bid-search"
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Title, location, trade…"
            className={inputCls}
          />
        </div>
        <div>
          <label htmlFor="bid-filter" className={labelCls}>Status</label>
          <select
            id="bid-filter"
            value={filter}
            onChange={(e) => setFilter(e.target.value as (typeof FILTERS)[number])}
            className={inputCls}
          >
            {FILTERS.map((f) => (
              <option key={f} value={f}>
                {f === "all" ? "All statuses" : f[0].toUpperCase() + f.slice(1)}
              </option>
            ))}
          </select>
        </div>
        <Link href="/bid-opportunities/new" className={btnGreen}>
          + New bid opportunity
        </Link>
      </div>

      <section className="rounded-xl border border-slate-200 bg-white shadow-sm" aria-label="Bid opportunities">
        {loading ? (
          <p className="p-6 text-sm text-slate-600">Loading opportunities…</p>
        ) : visible.length === 0 ? (
          <div className="p-6">
            <p className="text-sm text-slate-700">
              {rows.length === 0
                ? "No bid opportunities yet. Create one here, or publish from a contract, service request or proposal."
                : "No opportunities match this search/filter."}
            </p>
            <Link href="/bid-opportunities/new" className={`${btnGreen} mt-4`}>
              + New bid opportunity
            </Link>
          </div>
        ) : (
          <ul className="divide-y divide-slate-200">
            {visible.map((r) => (
              <li key={r.id}>
                <Link
                  href={`/bid-opportunities/${r.id}`}
                  aria-label={`Open bid opportunity ${r.title}, status ${r.status}`}
                  className="block px-5 py-4 hover:bg-emerald-50/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-700 sm:px-6"
                >
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 break-words text-base font-semibold text-[#0a1f44]">
                      {r.title}
                    </span>
                    <StatusBadge status={r.status} />
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                      {r.visibility === "open_network" ? "Open network" : "Invite only"}
                    </span>
                  </span>
                  <span className="mt-1 block break-words text-sm text-slate-600">
                    {[r.location, r.trade, r.source_type !== "manual" ? `From ${r.source_type.replaceAll("_", " ")}` : null]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  <span className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm text-slate-700">
                    <span>Bids due: <strong>{fmtDateTime(r.bid_deadline_at)}</strong></span>
                    <span>Invited: <strong>{r.invitation_count ?? 0}</strong></span>
                    <span>Bids: <strong>{r.bid_count ?? 0}</strong></span>
                    {profile?.canSeeValues && (
                      <span>Lowest bid: <strong>{money(r.lowest_bid_amount)}</strong></span>
                    )}
                    {profile?.canSeeValues && r.target_payout_amount != null && (
                      <span>Target payout (internal): <strong>{money(r.target_payout_amount)}</strong></span>
                    )}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export default function BidOpportunitiesPage() {
  return (
    <BidStaffGate>
      <ListContent />
    </BidStaffGate>
  );
}
