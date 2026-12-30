"use client";

// My Contracts (contractor/vendor): contracts_visible scoped to
// vendor_id = me OR contractor_id = my contractor record. Full-width
// cards in the contractor-system design; detail + completion flow live
// under /vendor/contracts/[id].
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import ProtectedPage from "@/components/auth/ProtectedPage";
import { Badge, Empty, input } from "@/app/components/backoffice/shared";
import {
  Hero, Kpi, Notice, ProgressBar, btnGreenLg, btnOutline, chip,
  money, fmtDate, pageWrap, panel,
} from "@/app/components/backoffice/contractor-system";

type VendorContract = {
  id: string; contract_number: string | null; title: string | null;
  contract_description: string | null; agreed_payout_amount: number | null;
  status: string | null; completion_status: string | null;
  payment_status: string | null; created_at: string | null;
  vendor_id: string | null; contractor_id?: string | null;
  progress_percentage?: number | null;
  period_start?: string | null; period_end?: string | null;
  location?: string | null; entity_name?: string | null;
};

const FILTERS = [
  { key: "all", label: "All" },
  { key: "active", label: "Active" },
  { key: "needs_action", label: "Needs completion" },
  { key: "submitted", label: "Submitted" },
  { key: "completed", label: "Completed" },
  { key: "unpaid", label: "Unpaid" },
] as const;
type Filter = (typeof FILTERS)[number]["key"];

function matches(c: VendorContract, f: Filter) {
  const completion = c.completion_status ?? "not_submitted";
  switch (f) {
    case "active": return ["active", "in_progress", "awarded"].includes((c.status ?? "").toLowerCase());
    case "needs_action": return ["not_submitted", "needs_revision"].includes(completion);
    case "submitted": return completion === "submitted";
    case "completed": return completion === "approved" || (c.status ?? "").toLowerCase() === "completed";
    case "unpaid": return (c.payment_status ?? "unpaid") !== "paid";
    default: return true;
  }
}

export default function Page() {
  return (
    <ProtectedPage permission="viewContracts">
      <VendorContractsPage />
    </ProtectedPage>
  );
}

function VendorContractsPage() {
  const [loading, setLoading] = useState(true);
  const [contracts, setContracts] = useState<VendorContract[]>([]);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<Filter>("all");

  const load = useCallback(async () => {
    setLoading(true); setError("");
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { setError("You must be signed in."); setLoading(false); return; }
    const { data: own } = await supabase
      .from("contractors").select("id").eq("profile_id", user.id).maybeSingle();
    const { data, error: err } = await supabase
      .from("contracts_visible")
      // Explicit safe columns only (0037): own agreed payout, never
      // client/proposal/request/CRM links or internal amounts.
      .select("id,contract_number,title,contract_description,agreed_payout_amount,status,completion_status,payment_status,created_at,vendor_id,contractor_id,progress_percentage,period_start,period_end,location,entity_name")
      .or(own ? `vendor_id.eq.${user.id},contractor_id.eq.${own.id}` : `vendor_id.eq.${user.id}`)
      .order("created_at", { ascending: false });
    if (err) { setError(err.message); setContracts([]); }
    else setContracts((data ?? []) as VendorContract[]);
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return contracts.filter((c) => matches(c, filter) &&
      (!q || [c.contract_number, c.title, c.status, c.completion_status, c.payment_status, c.location, c.entity_name]
        .some((v) => v?.toLowerCase().includes(q))));
  }, [contracts, search, filter]);

  const totalValue = contracts.reduce((s, c) => s + Number(c.agreed_payout_amount ?? 0), 0);
  const needsAction = contracts.filter((c) => matches(c, "needs_action")).length;
  const unpaid = contracts.filter((c) => matches(c, "unpaid"))
    .reduce((s, c) => s + Number(c.agreed_payout_amount ?? 0), 0);

  return (
    <div className={pageWrap}>
      <Hero eyebrow="Contractor portal" title="My Contracts"
        sub="Contracts assigned to you — open one for scope, progress and payment, or submit completion when the work is done."
        actions={<>
          <Link href="/contractor" className={btnOutline}>Contractor portal</Link>
          <button type="button" onClick={load} className={btnOutline}>Refresh</button>
        </>} />

      {error && <Notice kind="error">{error}</Notice>}

      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4" aria-label="Contract summary">
        <Kpi label="Assigned contracts" value={contracts.length} hint="Scoped to your login / contractor record" />
        <Kpi label="Your agreed payout" value={money(totalValue)} tone="green" hint="Only the amount agreed for your part" />
        <Kpi label="Needs completion" value={needsAction}
          tone={needsAction ? "amber" : "green"}
          hint={needsAction ? "Submit completion to start payment" : "Nothing waiting on you"} />
        <Kpi label="Unpaid agreed payout" value={money(unpaid)} tone={unpaid ? "amber" : "navy"} />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="contracts-search" className="sr-only">Search my contracts</label>
        <input id="contracts-search" type="search" className={`${input} min-h-11 min-w-0 flex-1 sm:max-w-sm`}
          placeholder="Search number, title, location…" value={search}
          onChange={(e) => setSearch(e.target.value)} />
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter contracts">
          {FILTERS.map((f) => (
            <button key={f.key} type="button" aria-pressed={filter === f.key}
              onClick={() => setFilter(f.key)}
              className={`${chip} ${filter === f.key
                ? "border-[#0a1f44] bg-[#0a1f44] text-white"
                : "border-slate-400 bg-white text-slate-700 hover:border-[#0a1f44]"}`}>
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <section className={panel}><p className="text-sm text-slate-500" role="status">Loading contracts…</p></section>
      ) : shown.length === 0 ? (
        <section className={panel}>
          <Empty text={contracts.length
            ? "No contracts match this search/filter."
            : "No assigned contracts found. When iVIbeZ assigns you a contract it will appear here."} />
        </section>
      ) : (
        <ul className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3" aria-label="My contracts">
          {shown.map((c) => {
            const completion = c.completion_status ?? "not_submitted";
            const canComplete = ["not_submitted", "needs_revision"].includes(completion);
            return (
              <li key={c.id} className="min-w-0">
                <article className={`${panel} flex h-full flex-col gap-3 transition hover:shadow-md`}>
                  <div className="flex flex-wrap items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <h2 className="break-words text-base font-bold text-[#0a1f44]">
                        <Link href={`/vendor/contracts/${c.id}`}
                          className="rounded hover:underline focus-visible:outline-2 focus-visible:outline-emerald-700">
                          {c.title || "Untitled contract"}
                        </Link>
                      </h2>
                      <p className="mt-0.5 break-words text-xs text-slate-500">
                        {[c.contract_number, c.entity_name, c.location].filter(Boolean).join(" · ") || "—"}
                      </p>
                    </div>
                    <p className="text-lg font-bold text-[#0a1f44]">{money(c.agreed_payout_amount)}</p>
                  </div>

                  <div className="flex flex-wrap gap-1.5" aria-label="Contract statuses">
                    {c.status && <Badge text={c.status} />}
                    <Badge text={completion} />
                    <Badge text={c.payment_status ?? "unpaid"} />
                  </div>

                  <ProgressBar value={Number(c.progress_percentage ?? 0)} label="Progress" />

                  <p className="text-xs text-slate-500">
                    {c.period_start || c.period_end
                      ? `${fmtDate(c.period_start)} – ${fmtDate(c.period_end)}`
                      : `Created ${fmtDate(c.created_at)}`}
                  </p>

                  <div className="mt-auto flex flex-wrap gap-2 pt-1">
                    <Link href={`/vendor/contracts/${c.id}`} className={btnOutline}>Open contract</Link>
                    {canComplete && (
                      <Link href={`/vendor/contracts/${c.id}/complete`} className={btnGreenLg}>
                        {completion === "needs_revision" ? "Edit & resubmit" : "Submit completion"}
                      </Link>
                    )}
                    {completion === "submitted" && (
                      <span className="inline-flex min-h-11 items-center text-sm font-medium text-slate-500">
                        Completion submitted — under review
                      </span>
                    )}
                    {completion === "approved" && (
                      <span className="inline-flex min-h-11 items-center text-sm font-semibold text-[#15803d]">
                        Completion approved
                      </span>
                    )}
                  </div>
                </article>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
