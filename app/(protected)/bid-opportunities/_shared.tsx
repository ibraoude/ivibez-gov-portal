/* eslint-disable @typescript-eslint/no-explicit-any -- bid API JSON shapes; see _shared types. */
"use client";

// Shared types/helpers for admin/manager contractor bidding pages.
// Data comes only from /api/bid-opportunities (server-enforced:
// admin all, manager assigned only, employee no access/no dollars).
import Link from "next/link";
import { useProfile } from "@/app/components/backoffice/shared";

export type Opportunity = {
  id: string;
  org_id: string | null;
  title: string;
  scope: string;
  trade: string | null;
  location: string | null;
  status: string;
  visibility: string;
  source_type: string;
  contract_id: string | null;
  service_request_id: string | null;
  proposal_id: string | null;
  assigned_to: string | null;
  created_by: string | null;
  bid_deadline_at: string | null;
  work_start_date: string | null;
  work_end_date: string | null;
  target_payout_amount: number | null;
  internal_notes: string | null;
  published_at: string | null;
  awarded_bid_id: string | null;
  awarded_contractor_id: string | null;
  awarded_at: string | null;
  created_at: string | null;
  bid_count?: number;
  invitation_count?: number;
  lowest_bid_amount?: number | null;
};

export type EligibleContractor = {
  id: string;
  company_name: string | null;
  contact_name: string | null;
  email: string | null;
  phone: string | null;
  trade: string | null;
  service_area: string | null;
  status: string | null;
  w9_on_file: boolean;
  agreement_signed: boolean;
  insurance_expiry: string | null;
  license_expiry: string | null;
  has_login: boolean;
  warnings: string[];
};

export type BidAttachment = {
  id: string;
  file_name: string;
  mime_type: string | null;
  size_bytes: number | null;
  created_at: string | null;
};

export type ContractorBid = {
  id: string;
  contractor_id: string | null;
  status: string;
  price_amount: number | null;
  currency: string;
  timeline_text: string | null;
  estimated_duration_days: number | null;
  available_start_date: string | null;
  proposal_text: string | null;
  inclusions: string | null;
  exclusions: string | null;
  estimated_completion_date: string | null;
  submitted_at: string | null;
  decision_note: string | null;
  contractor: {
    id: string;
    company_name: string | null;
    contact_name: string | null;
    email: string | null;
    phone: string | null;
    trade: string | null;
    service_area: string | null;
    status: string | null;
    w9_on_file: boolean;
    agreement_signed: boolean;
    insurance_expiry: string | null;
    license_expiry: string | null;
  } | null;
  attachments: BidAttachment[];
};

export type Invitation = {
  id: string;
  contractor_id: string | null;
  status: string;
  invited_at: string | null;
  responded_at: string | null;
  contractor: {
    id: string;
    company_name: string | null;
    contact_name: string | null;
    email: string | null;
    status: string | null;
  } | null;
};

export async function bidApi<T = any>(
  path: string,
  init?: { method?: string; body?: unknown }
): Promise<T> {
  const res = await fetch(path, {
    method: init?.method ?? "GET",
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const money = (v: number | string | null | undefined) => {
  if (v === null || v === undefined || v === "") return "—";
  const n = Number(v);
  return Number.isFinite(n)
    ? n.toLocaleString("en-US", { style: "currency", currency: "USD" })
    : "—";
};

export const fmtDateTime = (v: string | null | undefined) => {
  if (!v) return "—";
  const d = new Date(v);
  return Number.isNaN(d.getTime())
    ? "—"
    : d.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
};

export const fmtDate = (v: string | null | undefined) => {
  if (!v) return "—";
  const d = new Date(`${v.slice(0, 10)}T00:00:00`);
  return Number.isNaN(d.getTime())
    ? "—"
    : d.toLocaleDateString("en-US", { dateStyle: "medium" });
};

/** datetime-local input value from an ISO string (local time). */
export const toLocalInput = (iso: string | null | undefined) => {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export const defaultDeadlineInput = () => {
  const d = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  d.setMinutes(0, 0, 0);
  return toLocalInput(d.toISOString());
};

const STATUS_CLASSES: Record<string, string> = {
  draft: "bg-slate-100 text-slate-800",
  open: "bg-emerald-100 text-emerald-900",
  closed: "bg-amber-100 text-amber-900",
  awarded: "bg-[#0a1f44] text-white",
  cancelled: "bg-rose-100 text-rose-800",
  submitted: "bg-sky-100 text-sky-900",
  shortlisted: "bg-emerald-100 text-emerald-900",
  rejected: "bg-rose-100 text-rose-800",
  withdrawn: "bg-slate-100 text-slate-700",
  not_selected: "bg-slate-100 text-slate-700",
  invited: "bg-sky-100 text-sky-900",
  viewed: "bg-indigo-100 text-indigo-900",
  declined: "bg-rose-100 text-rose-800",
  bid_submitted: "bg-emerald-100 text-emerald-900",
};

export function StatusBadge({ status }: { status: string }) {
  return (
    <span
      className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold capitalize ${
        STATUS_CLASSES[status] ?? "bg-slate-100 text-slate-800"
      }`}
    >
      {status.replaceAll("_", " ")}
    </span>
  );
}

export const inputCls =
  "mt-1 block min-h-11 w-full rounded-lg border border-slate-500 bg-white px-3 py-2 text-sm text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700";
export const labelCls = "block text-sm font-semibold text-slate-800";
export const btnPrimary =
  "inline-flex min-h-11 items-center justify-center rounded-lg bg-[#0a1f44] px-4 py-2 text-sm font-semibold text-white hover:bg-[#12306b] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 disabled:opacity-50";
export const btnGreen =
  "inline-flex min-h-11 items-center justify-center rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 disabled:opacity-50";
export const btnGhost =
  "inline-flex min-h-11 items-center justify-center rounded-lg border border-slate-500 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 disabled:opacity-50";
export const btnDanger =
  "inline-flex min-h-11 items-center justify-center rounded-lg border border-rose-300 bg-rose-50 px-4 py-2 text-sm font-semibold text-rose-800 hover:bg-rose-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-700 disabled:opacity-50";
export const cardCls = "rounded-xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6";

export function PageTitle({ title, sub }: { title: string; sub?: string }) {
  return (
    <div className="mb-6 border-b-4 border-emerald-700 pb-4">
      <h1 className="text-2xl font-bold tracking-tight text-[#0a1f44] sm:text-3xl">{title}</h1>
      {sub && <p className="mt-1 text-sm text-slate-600">{sub}</p>}
    </div>
  );
}

export function ErrorNote({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p role="alert" className="mb-4 rounded-lg border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-800">
      {error}
    </p>
  );
}

export function NoticeNote({ notice }: { notice: string | null }) {
  if (!notice) return null;
  return (
    <p role="status" className="mb-4 rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
      {notice}
    </p>
  );
}

/**
 * Gate: admins + managers in admin view only. Employees (and an admin
 * wearing the employee hat) get a plain no-access message and the page
 * never fetches bid/dollar data. The API enforces the same rule.
 */
export function BidStaffGate({ children }: { children: React.ReactNode }) {
  const { profile, loading } = useProfile();
  if (loading) return <p className="text-sm text-slate-600">Checking access…</p>;
  if (!profile?.isManager) {
    return (
      <div className="w-full min-w-0">
        <PageTitle title="Contractor Bidding" />
        <div className={cardCls}>
          <p className="text-sm text-slate-700">
            Contractor bidding is available to admins and assigned managers only.
            {profile?.employeeView
              ? " You are in employee view — switch to Admin view in the sidebar to manage bidding."
              : ""}
          </p>
          <Link href="/dashboard" className={`${btnGhost} mt-4`}>
            Back to dashboard
          </Link>
        </div>
      </div>
    );
  }
  return <>{children}</>;
}

export function ContractorPicker({
  contractors,
  selected,
  onToggle,
  disabledIds,
  legend,
}: {
  contractors: EligibleContractor[];
  selected: Set<string>;
  onToggle: (id: string, checked: boolean) => void;
  disabledIds?: Set<string>;
  legend: string;
}) {
  if (!contractors.length) {
    return (
      <p className="text-sm text-slate-600">
        No active contractors in this organization yet. Activate a contractor
        under Contractors first — only active contractors can be invited.
      </p>
    );
  }
  return (
    <fieldset>
      <legend className="text-sm font-semibold text-slate-800">{legend}</legend>
      <ul className="mt-2 max-h-80 divide-y divide-slate-200 overflow-y-auto rounded-lg border border-slate-300">
        {contractors.map((c) => {
          const disabled = disabledIds?.has(c.id);
          const inputId = `bid-contractor-${c.id}`;
          return (
            <li key={c.id} className="px-3 py-2">
              <div className="flex min-h-11 items-start gap-3">
                <input
                  id={inputId}
                  type="checkbox"
                  className="mt-1 h-5 w-5 shrink-0 accent-emerald-700"
                  checked={selected.has(c.id)}
                  disabled={disabled}
                  onChange={(e) => onToggle(c.id, e.target.checked)}
                />
                <label htmlFor={inputId} className="min-w-0 flex-1 cursor-pointer">
                  <span className="block break-words text-sm font-semibold text-[#0a1f44]">
                    {c.company_name || c.contact_name || c.email || "Contractor"}
                    {disabled && (
                      <span className="ml-2 text-xs font-medium text-slate-500">already invited</span>
                    )}
                  </span>
                  <span className="block break-words text-xs text-slate-600">
                    {[c.contact_name, c.trade, c.service_area, c.email]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  {c.warnings.length > 0 && (
                    <span className="mt-0.5 block text-xs font-medium text-amber-800">
                      ⚠ {c.warnings.join(" · ")}
                    </span>
                  )}
                </label>
              </div>
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}
