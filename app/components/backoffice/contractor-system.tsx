"use client";

// Contractor system design + logic layer (2026-12-29 rebuild).
// One visual language for every contractor surface — admin list/detail,
// contractor portal, vendor contracts/payouts, applications — in the
// website brand: navy #0a1f44, green #15803d, full-width layouts.
// Data/RLS are untouched: pages still read the same tables/views and
// role visibility (admin all, manager assigned, employee no dollars,
// contractor own record only) is enforced server-side as before.

import type { ReactNode } from "react";
import Link from "next/link";
import { Badge, money, fmtDate } from "@/app/components/backoffice/shared";

export type ContractorRow = {
  id: string; org_id: string | null; profile_id: string | null;
  company_name: string; contact_name: string | null; email: string | null;
  phone: string | null; trade: string | null; status: string;
  w9_on_file: boolean; agreement_signed: boolean;
  insurance_expiry: string | null; license_expiry: string | null;
  payout_method: string | null;
  // Legacy row notes: contractor-readable, migrated to contractor_notes
  // (unshared) and nulled by 0031. Never render or write these.
  notes?: string | null;
  logo_url?: string | null; created_at?: string | null;
  // 0028 (optional — pages degrade gracefully before it runs)
  service_area?: string | null; website?: string | null;
  crew_size?: number | null; years_experience?: number | null;
  specialties?: string | null;
  // See notes above: always null after 0031, never render/write.
  internal_notes?: string | null;
  last_activity_at?: string | null;
};

export type DocRow = {
  id: string; contractor_id?: string; doc_type: string; title: string;
  expiry_date: string | null; file_url: string | null; status: string;
  review_status?: string | null; created_at?: string | null;
};

export type AssignmentRow = {
  id: string; contractor_id?: string; title: string;
  client_name: string | null; location: string | null;
  start_date: string | null; end_date: string | null;
  amount: number | null; status: string; payout_status: string;
  payout_amount: number | null; paid_at?: string | null;
  contract_id?: string | null; notes?: string | null;
  created_at?: string | null;
};

export const DAY = 864e5;

export type ExpiryState = "expired" | "soon" | "ok" | "none";
export function expiryState(d: string | null | undefined): ExpiryState {
  if (!d) return "none";
  const t = new Date(`${String(d).slice(0, 10)}T12:00:00`).getTime();
  if (Number.isNaN(t)) return "none";
  if (t < Date.now()) return "expired";
  if (t < Date.now() + 30 * DAY) return "soon";
  return "ok";
}
export function daysUntil(d: string | null | undefined): number | null {
  if (!d) return null;
  const t = new Date(`${String(d).slice(0, 10)}T12:00:00`).getTime();
  if (Number.isNaN(t)) return null;
  return Math.ceil((t - Date.now()) / DAY);
}

export type ReadinessItem = {
  key: string; label: string; done: boolean; detail: string; critical: boolean;
};

/** Onboarding/compliance readiness — the single source of truth used by
 *  admin cards, detail checklist, portal checklist and status guards. */
export function readiness(c: ContractorRow, docs: DocRow[] = []): {
  items: ReadinessItem[]; score: number; ready: boolean; nextAction: string;
} {
  const ins = expiryState(c.insurance_expiry);
  const lic = expiryState(c.license_expiry);
  const pendingDocs = docs.filter((d) => (d.review_status ?? "pending") === "pending" && d.status !== "rejected").length;
  const rejectedDocs = docs.filter((d) => d.review_status === "rejected" || d.status === "rejected").length;
  const items: ReadinessItem[] = [
    { key: "contact", label: "Contact details", critical: false,
      done: Boolean(c.email && c.phone),
      detail: c.email && c.phone ? `${c.email} · ${c.phone}` : "Add email and phone" },
    { key: "portal", label: "Portal login linked", critical: false,
      done: Boolean(c.profile_id),
      detail: c.profile_id ? "Contractor can sign in" : "Invite or link their login" },
    { key: "w9", label: "W-9 on file", critical: true,
      done: Boolean(c.w9_on_file),
      detail: c.w9_on_file ? "Approved and on file" : "Upload the signed IRS W-9" },
    { key: "agreement", label: "Subcontractor agreement signed", critical: true,
      done: Boolean(c.agreement_signed),
      detail: c.agreement_signed ? "Countersigned copy filed" : "Admin signs first, then send" },
    { key: "insurance", label: "Insurance current", critical: true,
      done: ins === "ok" || ins === "soon",
      detail: ins === "none" ? "No insurance expiry recorded"
        : ins === "expired" ? `Expired ${fmtDate(c.insurance_expiry)} — renew before assigning work`
        : ins === "soon" ? `Expires ${fmtDate(c.insurance_expiry)} (within 30 days)`
        : `Current through ${fmtDate(c.insurance_expiry)}` },
    { key: "license", label: "License current", critical: false,
      done: lic === "ok" || lic === "soon" || lic === "none",
      detail: lic === "none" ? "No license expiry recorded"
        : lic === "expired" ? `Expired ${fmtDate(c.license_expiry)}`
        : lic === "soon" ? `Expires ${fmtDate(c.license_expiry)} (within 30 days)`
        : `Current through ${fmtDate(c.license_expiry)}` },
    { key: "payout", label: "Payout method set", critical: false,
      done: Boolean(c.payout_method),
      detail: c.payout_method ?? "ACH, check or other — set before first payout" },
    { key: "docs", label: "Documents reviewed", critical: false,
      done: pendingDocs === 0 && rejectedDocs === 0,
      detail: rejectedDocs ? `${rejectedDocs} document(s) rejected — re-upload needed`
        : pendingDocs ? `${pendingDocs} document(s) waiting for review`
        : "Nothing waiting for review" },
  ];
  const score = Math.round((items.filter((i) => i.done).length / items.length) * 100);
  const ready = items.filter((i) => i.critical).every((i) => i.done);
  const next = items.find((i) => i.critical && !i.done) ?? items.find((i) => !i.done);
  return { items, score, ready, nextAction: next ? next.label : "Ready for work" };
}

export function complianceAlerts(c: ContractorRow, docs: DocRow[] = []): string[] {
  const out: string[] = [];
  if (!c.w9_on_file) out.push("W-9 missing");
  if (!c.agreement_signed) out.push("Agreement not signed");
  const ins = expiryState(c.insurance_expiry);
  if (ins === "expired") out.push("Insurance expired");
  else if (ins === "soon") out.push("Insurance expiring ≤30d");
  else if (ins === "none") out.push("No insurance on file");
  const lic = expiryState(c.license_expiry);
  if (lic === "expired") out.push("License expired");
  else if (lic === "soon") out.push("License expiring ≤30d");
  const pending = docs.filter((d) => (d.review_status ?? "pending") === "pending" && d.status !== "rejected").length;
  if (pending) out.push(`${pending} doc(s) to review`);
  return out;
}

/* ------------------------------- UI ---------------------------------- */

export const pageWrap = "w-full min-w-0 space-y-6";
export const panel =
  "min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6";
export const panelTitle = "text-base font-bold tracking-tight text-[#0a1f44] sm:text-lg";
export const btnNavy =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#0a1f44] px-4 py-2 text-sm font-semibold text-white transition hover:bg-[#12306b] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 disabled:opacity-50";
export const btnGreenLg =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#15803d] px-4 py-2 text-sm font-semibold text-white transition hover:bg-[#166534] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0a1f44] disabled:opacity-50";
export const btnOutline =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-slate-400 bg-white px-4 py-2 text-sm font-semibold text-[#0a1f44] transition hover:border-[#0a1f44] hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 disabled:opacity-50";
export const chip =
  "inline-flex min-h-11 items-center rounded-full border px-3.5 py-1.5 text-sm font-medium transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700";

export function Hero({
  eyebrow, title, sub, actions, children,
}: {
  eyebrow: string; title: string; sub?: string;
  actions?: ReactNode; children?: ReactNode;
}) {
  return (
    <header className="overflow-hidden rounded-3xl bg-gradient-to-br from-[#0a1f44] via-[#10295c] to-[#0d3b2e] text-white shadow-md">
      <div className="h-1.5 bg-[#15803d]" aria-hidden="true" />
      <div className="flex flex-wrap items-end justify-between gap-4 p-5 sm:p-7">
        <div className="min-w-0 max-w-3xl">
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-emerald-300">{eyebrow}</p>
          <h1 className="mt-1.5 break-words text-2xl font-bold tracking-tight sm:text-3xl">{title}</h1>
          {sub && <p className="mt-1.5 text-sm leading-relaxed text-slate-200">{sub}</p>}
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
      {children && <div className="border-t border-white/15 px-5 py-4 sm:px-7">{children}</div>}
    </header>
  );
}

export function Kpi({
  label, value, hint, tone = "navy", href,
}: {
  label: string; value: ReactNode; hint?: string;
  tone?: "navy" | "green" | "amber" | "red"; href?: string;
}) {
  const bar = { navy: "bg-[#0a1f44]", green: "bg-[#15803d]", amber: "bg-amber-500", red: "bg-red-600" }[tone];
  const inner = (
    <>
      <span className={`absolute inset-x-0 top-0 h-1 ${bar}`} aria-hidden="true" />
      <p className="text-xs font-bold uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-1 break-words text-2xl font-bold tracking-tight text-[#0a1f44] sm:text-3xl">{value}</p>
      {hint && <p className="mt-1 text-xs leading-relaxed text-slate-500">{hint}</p>}
    </>
  );
  const cls = "relative block min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white p-4 pt-5 shadow-sm sm:p-5 sm:pt-6";
  return href
    ? <Link href={href} className={`${cls} transition hover:-translate-y-0.5 hover:shadow-md focus-visible:outline-2 focus-visible:outline-emerald-700`}>{inner}</Link>
    : <div className={cls}>{inner}</div>;
}

export function ProgressBar({ value, label }: { value: number; label: string }) {
  const v = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div>
      <div className="flex items-center justify-between text-xs font-semibold">
        <span className="text-slate-500">{label}</span>
        <span className={v >= 100 ? "text-[#15803d]" : "text-[#0a1f44]"}>{v}%</span>
      </div>
      <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-slate-200"
        role="progressbar" aria-valuenow={v} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
        <div className={`h-full rounded-full transition-all ${v >= 100 ? "bg-[#15803d]" : v >= 60 ? "bg-emerald-500" : "bg-amber-500"}`}
          style={{ width: `${v}%` }} />
      </div>
    </div>
  );
}

export function ReadinessRing({ score, size = 72 }: { score: number; size?: number }) {
  const r = 30, circ = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(100, score));
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}
      role="img" aria-label={`Onboarding readiness ${v} percent`}>
      <svg viewBox="0 0 72 72" className="h-full w-full -rotate-90" aria-hidden="true">
        <circle cx="36" cy="36" r={r} fill="none" stroke="#e2e8f0" strokeWidth="7" />
        <circle cx="36" cy="36" r={r} fill="none"
          stroke={v >= 100 ? "#15803d" : v >= 60 ? "#10b981" : "#f59e0b"}
          strokeWidth="7" strokeLinecap="round"
          strokeDasharray={circ} strokeDashoffset={circ - (v / 100) * circ} />
      </svg>
      <span className="absolute inset-0 flex items-center justify-center text-sm font-bold text-[#0a1f44]">
        {v}%
      </span>
    </div>
  );
}

export function Checklist({ items }: { items: ReadinessItem[] }) {
  return (
    <ul className="divide-y divide-slate-100">
      {items.map((i) => (
        <li key={i.key} className="flex items-start gap-3 py-2.5">
          <span aria-hidden="true"
            className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white ${i.done ? "bg-[#15803d]" : i.critical ? "bg-red-600" : "bg-amber-500"}`}>
            {i.done ? "✓" : "!"}
          </span>
          <span className="min-w-0">
            <span className="block text-sm font-semibold text-[#0a1f44]">
              {i.label}
              <span className="sr-only">{i.done ? " — complete" : " — incomplete"}</span>
              {i.critical && !i.done && (
                <span className="ml-2 rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-red-800">
                  Required
                </span>
              )}
            </span>
            <span className="block break-words text-xs text-slate-500">{i.detail}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

export function Tabs({
  tabs, active, onChange, label,
}: {
  tabs: { key: string; label: string; badge?: number }[];
  active: string; onChange: (k: string) => void; label: string;
}) {
  return (
    <div className="flex gap-1 overflow-x-auto rounded-2xl border border-slate-200 bg-white p-1.5 shadow-sm"
      role="tablist" aria-label={label}>
      {tabs.map((t) => (
        <button key={t.key} type="button" role="tab" aria-selected={active === t.key}
          onClick={() => onChange(t.key)}
          className={`inline-flex min-h-11 shrink-0 items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition focus-visible:outline-2 focus-visible:outline-emerald-700 ${
            active === t.key ? "bg-[#0a1f44] text-white shadow-sm" : "text-slate-600 hover:bg-slate-100 hover:text-[#0a1f44]"}`}>
          {t.label}
          {typeof t.badge === "number" && t.badge > 0 && (
            <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${active === t.key ? "bg-[#15803d] text-white" : "bg-amber-100 text-amber-900"}`}>
              {t.badge}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

export function Notice({ kind, children }: { kind: "error" | "success" | "info"; children: ReactNode }) {
  const cls = {
    error: "border-red-200 bg-red-50 text-red-800",
    success: "border-emerald-200 bg-emerald-50 text-emerald-900",
    info: "border-emerald-200 bg-emerald-50 text-emerald-900",
  }[kind];
  return (
    <p role={kind === "error" ? "alert" : "status"}
      className={`rounded-2xl border px-4 py-3 text-sm ${cls}`}>{children}</p>
  );
}

export function ExpiryPill({ label, date }: { label: string; date: string | null | undefined }) {
  const s = expiryState(date);
  const days = daysUntil(date);
  const cls = s === "ok" ? "bg-emerald-100 text-emerald-900"
    : s === "soon" ? "bg-amber-100 text-amber-900"
    : s === "expired" ? "bg-red-100 text-red-800"
    : "bg-slate-100 text-slate-600";
  const text = s === "none" ? `${label}: not on file`
    : s === "expired" ? `${label} expired ${fmtDate(date)}`
    : s === "soon" ? `${label} expires in ${days}d`
    : `${label} to ${fmtDate(date)}`;
  return <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold ${cls}`}>{text}</span>;
}

export function StatusBadge({ text }: { text: string }) {
  return <Badge text={text} />;
}

export const assignmentValue = (a: AssignmentRow) => Number(a.payout_amount ?? a.amount ?? 0);
export const payoutTotals = (rows: AssignmentRow[]) => ({
  paid: rows.filter((a) => a.payout_status === "paid").reduce((s, a) => s + assignmentValue(a), 0),
  owed: rows.filter((a) => a.payout_status !== "paid" && a.status !== "cancelled")
    .reduce((s, a) => s + assignmentValue(a), 0),
  active: rows.filter((a) => ["assigned", "in_progress"].includes(a.status)).length,
  completed: rows.filter((a) => a.status === "completed").length,
});

export function downloadCsv(filename: string, rows: (string | number | null | undefined)[][]) {
  const esc = (v: string | number | null | undefined) =>
    `"${String(v ?? "").replaceAll('"', '""')}"`;
  const blob = new Blob([rows.map((r) => r.map(esc).join(",")).join("\n")],
    { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

export { money, fmtDate };
