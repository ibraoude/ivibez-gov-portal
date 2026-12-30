"use client";

// Dashboard strip: upcoming post-win work counts (kickoff tasks,
// compliance obligations, planned invoices) from the 0033 tables.
// Self-contained and silent: before migration 0033 (or on any query
// error) the affected card simply does not render, and if none load
// the strip renders nothing — the dashboard never gains a migration
// banner from this. RLS scopes rows (admin all, manager assigned);
// invoice-schedule counts are staff-only (canSeeValues) so employees
// never fetch dollar-bearing rows. Counts only, no amounts.

import { useEffect, useState } from "react";
import Link from "next/link";
import { CalendarClock, ClipboardCheck, Receipt, ShieldCheck } from "lucide-react";
import { supabase } from "@/app/components/backoffice/shared";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

const DONE = ["done", "completed", "complete", "submitted", "filed", "paid", "invoiced", "waived", "cancelled", "canceled", "skipped", "removed"];
const isDone = (r: Row) => {
  const s = String(r.status ?? r.state ?? "").toLowerCase();
  if (s) return DONE.includes(s);
  return r.is_done === true || r.done === true || r.completed === true || !!r.completed_at;
};
const dueOf = (r: Row) => {
  const v = r.due_date ?? r.planned_date ?? r.scheduled_date ?? r.date ?? r.deadline ?? r.due_at;
  return v ? String(v).slice(0, 10) : null;
};
const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function summarize(rows: Row[], withinDays: number) {
  const today = iso(new Date());
  const limit = iso(new Date(Date.now() + withinDays * 864e5));
  const open = rows.filter((r) => !isDone(r));
  const upcoming = open.filter((r) => {
    const d = dueOf(r);
    return d != null && d <= limit; // includes overdue
  });
  const overdue = open.filter((r) => {
    const d = dueOf(r);
    return d != null && d < today;
  });
  const undated = open.filter((r) => dueOf(r) == null).length;
  return { upcoming: upcoming.length, overdue: overdue.length, undated, open: open.length };
}

type Card = {
  key: string; label: string; icon: React.ReactNode;
  upcoming: number; overdue: number; undated: number; open: number; window: string;
};

export default function PostWinCounts({ canSeeValues }: { canSeeValues: boolean }) {
  const [cards, setCards] = useState<Card[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const specs: { key: string; label: string; icon: React.ReactNode; table: string; days: number }[] = [
        { key: "kickoff", label: "Kickoff tasks due", icon: <ClipboardCheck />, table: "contract_kickoff_checklist", days: 14 },
        { key: "compliance", label: "Compliance due", icon: <ShieldCheck />, table: "contract_compliance_obligations", days: 30 },
        ...(canSeeValues
          ? [{ key: "schedule", label: "Planned invoices", icon: <Receipt />, table: "contract_invoice_schedule", days: 30 }]
          : []),
      ];
      const results = await Promise.all(
        specs.map(async (s) => {
          const { data, error } = await supabase.from(s.table).select("*").limit(500);
          if (error) return null; // pre-0033 / no access: card omitted silently
          // Unified schedule table: count award-planned rows only
          // (recurring-billing rows have recurring_id set; pre-0038
          // rows have no such column and count as award rows).
          const rows = s.key === "schedule"
            ? ((data ?? []) as Row[]).filter((r) => r.recurring_id == null)
            : (data ?? []);
          return {
            key: s.key, label: s.label, icon: s.icon, window: `next ${s.days} days`,
            ...summarize(rows as Row[], s.days),
          } satisfies Card;
        }),
      );
      if (!cancelled) setCards(results.filter(Boolean) as Card[]);
    })();
    return () => { cancelled = true; };
  }, [canSeeValues]);

  if (!cards || cards.length === 0) return null;

  return (
    <section aria-label="Post-win work coming up" className="rounded-2xl border border-slate-200 bg-white p-5">
      <h2 className="flex items-center gap-2 font-semibold text-[#0a1f44]">
        <CalendarClock className="h-5 w-5 text-emerald-700" aria-hidden />
        Post-win work coming up
      </h2>
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
        {cards.map((c) => (
          <Link key={c.key} href="/contracts"
            className={`rounded-xl border p-4 hover:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500 ${c.overdue > 0 ? "border-amber-300" : "border-slate-200"}`}>
            <span className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
              <span className="text-emerald-700 [&>svg]:h-4 [&>svg]:w-4" aria-hidden>{c.icon}</span>
              {c.label}
            </span>
            <span className="mt-2 block text-2xl font-bold text-[#0a1f44]">{c.upcoming}</span>
            <span className="mt-1 block text-xs text-slate-500">
              {c.window}
              {c.overdue > 0 && <span className="font-bold text-red-700"> · {c.overdue} overdue</span>}
              {c.undated > 0 && <> · {c.undated} open with no date</>}
              {c.upcoming === 0 && c.undated === 0 && <> · {c.open} open total</>}
            </span>
          </Link>
        ))}
      </div>
      <p className="mt-2 text-xs text-slate-500">
        Open a contract to work its kickoff checklist, compliance obligations
        {canSeeValues ? " and invoice schedule" : ""}.
      </p>
    </section>
  );
}
