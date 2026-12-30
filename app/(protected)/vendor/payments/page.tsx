"use client";

// My Payouts (contractor/vendor): contract_payments where vendor_id =
// me, plus contractor_assignments payouts when a contractor record is
// linked to this login. Full-width, search/filter, CSV export.
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import ProtectedPage from "@/components/auth/ProtectedPage";
import { Badge, Empty, input } from "@/app/components/backoffice/shared";
import {
  Hero, Kpi, Notice, btnOutline, chip, downloadCsv,
  money, fmtDate, pageWrap, panel,
} from "@/app/components/backoffice/contractor-system";

type Payout = {
  key: string; source: "Contract" | "Assignment"; label: string;
  detail: string; amount: number | null; status: string;
  method: string | null; date: string | null; href?: string;
  contractId?: string | null;
};

const FILTERS = [
  { key: "all", label: "All" },
  { key: "paid", label: "Paid" },
  { key: "pending", label: "Pending / owed" },
  { key: "contract", label: "Contracts" },
  { key: "assignment", label: "Assignments" },
] as const;
type Filter = (typeof FILTERS)[number]["key"];

export default function Page() {
  return (
    <ProtectedPage permission="viewPayments">
      <PaymentsPage />
    </ProtectedPage>
  );
}

function PaymentsPage() {
  const [payouts, setPayouts] = useState<Payout[]>([]);
  const [loading, setLoading] = useState(true);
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

    const [cp, asg] = await Promise.all([
      supabase.from("contract_payments")
        .select("id,amount,payment_status,payment_method,paid_at,created_at,contract_id,contracts(contract_number,title)")
        .eq("vendor_id", user.id)
        .order("created_at", { ascending: false }),
      own
        ? supabase.from("contractor_assignments").select("id,title,client_name,location,status,payout_status,payout_amount,amount,paid_at,end_date,start_date,contract_id")
            .eq("contractor_id", own.id)
            .order("start_date", { ascending: false, nullsFirst: false })
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (cp.error && asg.error) setError(cp.error.message);
    else if (cp.error) setError(`Contract payments could not load: ${cp.error.message}`);

    const rows: Payout[] = [];
    for (const p of (cp.data ?? []) as Record<string, any>[]) {
      rows.push({
        key: `cp-${p.id}`, source: "Contract",
        label: p.contracts?.title || p.contracts?.contract_number || "Contract payment",
        detail: p.contracts?.contract_number ?? "",
        amount: p.amount, status: p.payment_status ?? "pending",
        method: p.payment_method ?? null,
        date: p.paid_at ?? p.created_at ?? null,
        href: p.contract_id ? `/vendor/contracts/${p.contract_id}` : undefined,
        contractId: p.contract_id ?? null,
      });
    }
    for (const a of (asg.data ?? []) as Record<string, any>[]) {
      if (a.status === "cancelled") continue;
      rows.push({
        key: `as-${a.id}`, source: "Assignment",
        label: a.title || "Assignment",
        detail: [a.client_name, a.location].filter(Boolean).join(" · "),
        amount: a.payout_amount ?? a.amount,
        status: a.payout_status ?? "pending",
        method: null,
        date: a.paid_at ?? a.end_date ?? a.start_date ?? null,
        href: a.contract_id ? `/vendor/contracts/${a.contract_id}` : "/contractor",
        contractId: a.contract_id ?? null,
      });
    }
    rows.sort((x, y) => String(y.date ?? "").localeCompare(String(x.date ?? "")));
    setPayouts(rows);
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return payouts.filter((p) => {
      if (filter === "paid" && p.status !== "paid") return false;
      if (filter === "pending" && p.status === "paid") return false;
      if (filter === "contract" && p.source !== "Contract") return false;
      if (filter === "assignment" && p.source !== "Assignment") return false;
      return !q || [p.label, p.detail, p.status, p.method, p.source]
        .some((v) => v?.toLowerCase().includes(q));
    });
  }, [payouts, search, filter]);

  // Totals never double-count: an assignment linked to a contract that
  // already has a contract_payment is listed but excluded from totals.
  const paymentContractIds = new Set(
    payouts.filter((p) => p.source === "Contract").map((p) => p.contractId).filter(Boolean));
  const countable = payouts.filter(
    (p) => !(p.source === "Assignment" && p.contractId && paymentContractIds.has(p.contractId)));
  const paid = countable.filter((p) => p.status === "paid")
    .reduce((s, p) => s + Number(p.amount ?? 0), 0);
  const owedRows = countable.filter((p) => p.status !== "paid");
  const owed = owedRows.reduce((s, p) => s + Number(p.amount ?? 0), 0);

  function exportCsv() {
    downloadCsv("my-payouts.csv", [
      ["Source", "For", "Detail", "Amount", "Status", "Method", "Date"],
      ...shown.map((p) => [p.source, p.label, p.detail, p.amount ?? "", p.status, p.method ?? "", p.date ? fmtDate(p.date) : ""]),
    ]);
  }

  return (
    <div className={pageWrap}>
      <Hero eyebrow="Contractor portal" title="My Payouts"
        sub="Payments iVIbeZ has made — or owes — to you for your contracts and assignments."
        actions={<>
          <Link href="/contractor" className={btnOutline}>Contractor portal</Link>
          <button type="button" onClick={exportCsv} disabled={!shown.length} className={btnOutline}>
            Export CSV
          </button>
          <button type="button" onClick={load} className={btnOutline}>Refresh</button>
        </>} />

      {error && <Notice kind="error">{error}</Notice>}

      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4" aria-label="Payout summary">
        <Kpi label="Owed to you" value={money(owed)} tone={owed ? "amber" : "green"}
          hint="Unpaid contract + assignment payouts" />
        <Kpi label="Paid out" value={money(paid)} tone="green" />
        <Kpi label="Pending payouts" value={owedRows.length}
          tone={owedRows.length ? "amber" : "navy"} />
        <Kpi label="Total records" value={payouts.length} />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="payouts-search" className="sr-only">Search payouts</label>
        <input id="payouts-search" type="search" className={`${input} min-h-11 min-w-0 flex-1 sm:max-w-sm`}
          placeholder="Search contract, assignment, status…" value={search}
          onChange={(e) => setSearch(e.target.value)} />
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter payouts">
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

      <section className={panel} aria-labelledby="payouts-heading">
        <h2 id="payouts-heading" className="sr-only">Payout records</h2>
        {loading ? (
          <p className="text-sm text-slate-500" role="status">Loading payouts…</p>
        ) : shown.length === 0 ? (
          <Empty text={payouts.length
            ? "No payouts match this search/filter."
            : "No payouts yet. Contract and assignment payouts owed to you will appear here."} />
        ) : (
          <>
            {/* Mobile cards */}
            <ul className="space-y-3 md:hidden" aria-label="Payouts">
              {shown.map((p) => (
                <li key={p.key} className="rounded-2xl border border-slate-200 p-4">
                  <div className="flex flex-wrap items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="break-words font-semibold text-[#0a1f44]">
                        {p.href
                          ? <Link href={p.href} className="rounded hover:underline focus-visible:outline-2 focus-visible:outline-emerald-700">{p.label}</Link>
                          : p.label}
                      </p>
                      <p className="mt-0.5 break-words text-xs text-slate-500">
                        {[p.source, p.detail, p.method].filter(Boolean).join(" · ")}
                      </p>
                    </div>
                    <p className="font-bold text-[#0a1f44]">{money(p.amount)}</p>
                  </div>
                  <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <Badge text={p.status} /> <span>{fmtDate(p.date)}</span>
                  </p>
                </li>
              ))}
            </ul>
            {/* Desktop table */}
            <div tabIndex={0} role="region" aria-label="Scrollable payouts table" className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-[720px] text-left text-sm">
                <caption className="sr-only">Contract and assignment payouts</caption>
                <thead>
                  <tr className="border-b bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                    <th scope="col" className="px-3 py-2.5">For</th>
                    <th scope="col" className="px-3 py-2.5">Source</th>
                    <th scope="col" className="px-3 py-2.5">Amount</th>
                    <th scope="col" className="px-3 py-2.5">Status</th>
                    <th scope="col" className="px-3 py-2.5">Method</th>
                    <th scope="col" className="px-3 py-2.5">Date</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((p) => (
                    <tr key={p.key} className="border-b border-slate-100 hover:bg-slate-50">
                      <td className="px-3 py-3">
                        <span className="font-medium text-[#0a1f44]">
                          {p.href
                            ? <Link href={p.href} className="rounded hover:underline focus-visible:outline-2 focus-visible:outline-emerald-700">{p.label}</Link>
                            : p.label}
                        </span>
                        {p.detail && <span className="block break-words text-xs text-slate-500">{p.detail}</span>}
                      </td>
                      <td className="px-3 py-3">{p.source}</td>
                      <td className="px-3 py-3 font-semibold">{money(p.amount)}</td>
                      <td className="px-3 py-3"><Badge text={p.status} /></td>
                      <td className="px-3 py-3 capitalize">{p.method ?? "—"}</td>
                      <td className="px-3 py-3">{fmtDate(p.date)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
