"use client";

// Contractor portal — Bid Opportunities. Shows only opportunities
// this company was invited to or that are open to the contractor
// network for its trade/area, plus the company's own bid/status.
// Other contractors, their bids and iVIbeZ/client pricing are never
// sent to this page (see /api/contractor-bids whitelist DTOs).
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import ProtectedPage from "@/components/auth/ProtectedPage";
import { Empty, input, money } from "@/app/components/backoffice/shared";
import {
  Hero, Kpi, Notice, btnOutline, chip, pageWrap, panel,
} from "@/app/components/backoffice/contractor-system";
import {
  BidStatusPill, apiJson, deadlineHint, fmtDeadline,
  type Opportunity,
} from "./_shared";

const FILTERS = [
  { key: "all", label: "All" },
  { key: "open", label: "Open to bid" },
  { key: "invited", label: "Invited" },
  { key: "mine", label: "My bids" },
  { key: "decided", label: "Awarded / decided" },
] as const;
type Filter = (typeof FILTERS)[number]["key"];

function matches(o: Opportunity, f: Filter) {
  switch (f) {
    case "open": return o.canBid && (!o.myBid || o.myBid.status === "withdrawn");
    case "invited": return o.invited;
    case "mine": return !!o.myBid && o.myBid.status !== "withdrawn";
    case "decided": return !!o.myBid && (o.myBid.awarded || o.myBid.notSelected);
    default: return true;
  }
}

export default function Page() {
  return (
    <ProtectedPage permission="viewContracts">
      <BidOpportunitiesPage />
    </ProtectedPage>
  );
}

function BidOpportunitiesPage() {
  const [loading, setLoading] = useState(true);
  const [opportunities, setOpportunities] = useState<Opportunity[]>([]);
  const [companyName, setCompanyName] = useState("");
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<Filter>("all");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await apiJson<{
        company: { name: string };
        opportunities: Opportunity[];
      }>("/api/contractor-bids");
      setCompanyName(data.company?.name ?? "");
      setOpportunities(data.opportunities ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load bid opportunities.");
      setOpportunities([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return opportunities.filter(
      (o) =>
        matches(o, filter) &&
        (!q ||
          [o.title, o.reference, o.location, o.category, o.scope]
            .some((v) => v?.toLowerCase().includes(q)))
    );
  }, [opportunities, search, filter]);

  const openCount = opportunities.filter((o) => matches(o, "open")).length;
  const invitedCount = opportunities.filter((o) => o.invited && o.canBid).length;
  const myBidCount = opportunities.filter((o) => matches(o, "mine")).length;
  const awarded = opportunities.filter((o) => o.myBid?.awarded);

  return (
    <div className={pageWrap}>
      <Hero
        eyebrow="Contractor portal"
        title="Bid Opportunities"
        sub={
          `Work iVIbeZ is inviting ${companyName || "your company"} to price — ` +
          "invited opportunities and open-network work for your trade and area. " +
          "Your bid is private: only iVIbeZ sees it."
        }
        actions={
          <>
            <Link href="/contractor" className={btnOutline}>Contractor portal</Link>
            <button type="button" onClick={() => void load()} className={btnOutline}>
              Refresh
            </button>
          </>
        }
      />

      {error && <Notice kind="error">{error}</Notice>}

      {awarded.length > 0 && (
        <div
          role="status"
          className="rounded-2xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
        >
          <strong>Congratulations — awarded to your company:</strong>{" "}
          {awarded.map((o, i) => (
            <span key={o.id}>
              {i > 0 && ", "}
              <Link
                href={`/vendor/bids/${o.id}`}
                className="font-semibold underline focus-visible:outline-2 focus-visible:outline-emerald-700"
              >
                {o.title}
              </Link>
            </span>
          ))}
          . iVIbeZ will set up your contract — it will appear under{" "}
          <Link href="/vendor/contracts" className="font-semibold underline">
            My Contracts
          </Link>
          .
        </div>
      )}

      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4" aria-label="Bid summary">
        <Kpi label="Open to bid" value={openCount} tone={openCount ? "green" : "navy"}
          hint="Submit before the deadline on each card" />
        <Kpi label="Invited & open" value={invitedCount}
          hint="iVIbeZ specifically invited your company" />
        <Kpi label="Your bids in" value={myBidCount} tone="green"
          hint="Only your company sees your price" />
        <Kpi label="Awarded to you" value={awarded.length}
          tone={awarded.length ? "green" : "navy"} />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="bids-search" className="sr-only">Search bid opportunities</label>
        <input
          id="bids-search"
          type="search"
          className={`${input} min-h-11 min-w-0 flex-1 sm:max-w-sm`}
          placeholder="Search title, location, trade…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter opportunities">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              aria-pressed={filter === f.key}
              onClick={() => setFilter(f.key)}
              className={`${chip} ${filter === f.key
                ? "border-[#0a1f44] bg-[#0a1f44] text-white"
                : "border-slate-400 bg-white text-slate-700 hover:border-[#0a1f44]"}`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <section className={panel}>
          <p className="text-sm text-slate-500" role="status">Loading bid opportunities…</p>
        </section>
      ) : shown.length === 0 ? (
        <section className={panel}>
          <Empty
            text={
              opportunities.length
                ? "No opportunities match this search/filter."
                : "No bid opportunities right now. When iVIbeZ invites your company to bid — or opens work to the contractor network — it will appear here."
            }
          />
        </section>
      ) : (
        <ul className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3" aria-label="Bid opportunities">
          {shown.map((o) => (
            <li key={o.id} className="min-w-0">
              <article
                className={`${panel} relative flex h-full flex-col gap-3 transition hover:shadow-md focus-within:shadow-md`}
              >
                <div className="flex flex-wrap items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <h2 className="break-words text-base font-bold text-[#0a1f44]">
                      <Link
                        href={`/vendor/bids/${o.id}`}
                        className="rounded after:absolute after:inset-0 hover:underline focus-visible:outline-2 focus-visible:outline-emerald-700"
                        aria-label={`${o.title} — ${o.myBid && o.myBid.status !== "withdrawn" ? "view your bid" : "view scope and bid"}`}
                      >
                        {o.title}
                      </Link>
                    </h2>
                    <p className="mt-0.5 break-words text-xs text-slate-500">
                      {[o.reference, o.category, o.location].filter(Boolean).join(" · ") || "—"}
                    </p>
                  </div>
                  <BidStatusPill o={o} />
                </div>

                {o.scope && (
                  <p className="line-clamp-3 break-words text-sm leading-relaxed text-slate-600">
                    {o.scope}
                  </p>
                )}

                <dl className="grid grid-cols-2 gap-3 text-sm">
                  <div>
                    <dt className="text-xs font-bold uppercase tracking-wide text-slate-500">
                      Bid deadline
                    </dt>
                    <dd className={`mt-0.5 font-semibold ${o.deadlinePassed ? "text-slate-500" : "text-[#0a1f44]"}`}>
                      {fmtDeadline(o.deadline)}
                    </dd>
                    {deadlineHint(o) && (
                      <dd className={`text-xs font-medium ${o.deadlinePassed ? "text-slate-500" : "text-[#15803d]"}`}>
                        {deadlineHint(o)}
                      </dd>
                    )}
                  </div>
                  <div>
                    <dt className="text-xs font-bold uppercase tracking-wide text-slate-500">
                      {o.myBid && o.myBid.status !== "withdrawn" ? "Your bid" : "Access"}
                    </dt>
                    <dd className="mt-0.5 font-semibold text-[#0a1f44]">
                      {o.myBid && o.myBid.status !== "withdrawn"
                        ? money(o.myBid.price)
                        : o.invited
                          ? "Invited"
                          : "Open network"}
                    </dd>
                    {o.startDate && (
                      <dd className="text-xs text-slate-500">
                        Starts {new Date(`${o.startDate.slice(0, 10)}T12:00:00`).toLocaleDateString()}
                      </dd>
                    )}
                  </div>
                </dl>

                <p className="mt-auto pt-1 text-sm font-semibold text-[#15803d]" aria-hidden="true">
                  {o.myBid?.awarded
                    ? "View award →"
                    : o.myBid && o.myBid.status !== "withdrawn"
                      ? o.canBid ? "View / edit your bid →" : "View your bid →"
                      : o.canBid
                        ? "View scope & submit bid →"
                        : "View opportunity →"}
                </p>
              </article>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
