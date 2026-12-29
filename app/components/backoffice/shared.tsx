"use client";

// Shared back-office helpers for CRM / Employees / Contractors / Inbox.
// iVIbeZ navy #0a1f44 + green accent. RLS enforces access server-side;
// role flags here only control what controls are shown.

import { cloneElement, isValidElement, useEffect, useId, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import { createClient } from "@/lib/supabase/client";
import { displayName } from "@/lib/display-name";

export const supabase = createClient();

export type Profile = {
  id: string;
  email: string | null;
  role: string | null;
  org_id: string | null;
  first_name: string | null;
  last_name: string | null;
  full_name: string | null;
  /** Actual full name; full email only when no name is on file. */
  displayName: string;
  isAdmin: boolean; // owner/admin (or platform admin) — pay rates, deletes
  isManager: boolean; // owner/admin/manager (unchanged semantics: includes admin)
  isEmployee: boolean; // role === "member"
  isManagerOnly: boolean; // role === "manager" (not owner/admin/platform)
  isPlatformAdmin: boolean;
  /** Admin-also-employee wearing the employee hat (ClientShell toggle). */
  employeeView: boolean;
  /** May see dollar values. Owner/admin/manager (manager: assigned rows
   *  only, scoped by RLS/views) — but never in employee view. */
  canSeeValues: boolean;
  /** May see org-wide dollar values (owner/admin/platform, not employee view). */
  canSeeAllValues: boolean;
  /** May see headcounts (employees/contractors). Owner/admin/platform only,
   *  not manager, and not in employee view. */
  canSeeCounts: boolean;
};

function readEmployeeView(): boolean {
  try { return window.localStorage.getItem("ivibez-view") === "employee"; }
  catch { return false; }
}

export function useProfile() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [employeeView, setEmployeeView] = useState(false);
  // ClientShell's Admin/Employee toggle writes localStorage and fires this
  // event (same-tab storage events don't fire), so value/count visibility
  // flips immediately without a reload.
  useEffect(() => {
    const sync = () => setEmployeeView(readEmployeeView());
    sync();
    window.addEventListener("ivibez-view-change", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("ivibez-view-change", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { data } = await supabase.auth.getUser();
        if (!data.user) return;
        // Platform admin may be registered in any of the three admin tables
        // (matches DB is_platform_admin()); checking only admin_users hid
        // admin-only controls (e.g. proposal Files upload) from platform
        // admins registered in platform_admins/app_admins.
        const [{ data: p }, ...adminChecks] = await Promise.all([
          supabase.from("profiles").select("id,email,role,org_id,first_name,last_name,full_name").eq("id", data.user.id).maybeSingle(),
          supabase.from("admin_users").select("user_id").eq("user_id", data.user.id).limit(1).maybeSingle(),
          supabase.from("platform_admins").select("user_id").eq("user_id", data.user.id).maybeSingle(),
          supabase.from("app_admins").select("user_id").eq("user_id", data.user.id).maybeSingle(),
        ]);
        const platformAdmin = adminChecks.some((r) => r.data);
        if (cancelled) return;
        const role = platformAdmin ? "owner" : (p?.role ?? null);
        setProfile({
          id: data.user.id,
          email: p?.email ?? data.user.email ?? null,
          role,
          org_id: p?.org_id ?? null,
          first_name: p?.first_name ?? null,
          last_name: p?.last_name ?? null,
          full_name: p?.full_name ?? null,
          displayName: displayName({
            first_name: p?.first_name,
            last_name: p?.last_name,
            full_name: p?.full_name,
            email: p?.email ?? data.user.email,
          }),
          isAdmin: role === "owner" || role === "admin",
          isManager: role === "owner" || role === "admin" || role === "manager",
          isEmployee: role === "member",
          isManagerOnly: role === "manager",
          isPlatformAdmin: platformAdmin,
          employeeView: readEmployeeView(),
          canSeeValues: false, // recomputed by the employeeView effect below
          canSeeAllValues: false,
          canSeeCounts: false,
        });
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);
  // Derive visibility flags from role + current view. Employee view masks
  // values/counts even for an admin; a plain member never sees them.
  // MUST be memoized: a fresh object every render made every page with
  // useEffect(..., [profile]) refetch in an infinite loop (Employees
  // flicker + hammered Supabase -> "TypeError: Failed to fetch").
  const effective: Profile | null = useMemo(
    () =>
      profile
        ? {
            ...profile,
            // Employee view is a staff hat-switch only; a stale
            // localStorage flag must not mask a client/vendor/member.
            employeeView:
              employeeView &&
              (profile.role === "owner" || profile.role === "admin" || profile.role === "manager"),
            // 0034: employee hat masks admin/manager controls too —
            // payment approval, expense queue, roster/pay rates and
            // payout exports must not show dollars in employee view.
            isAdmin: profile.isAdmin && !employeeView,
            isManager: profile.isManager && !employeeView,
            isManagerOnly: profile.isManagerOnly && !employeeView,
            canSeeValues:
              !(employeeView && (profile.role === "owner" || profile.role === "admin" || profile.role === "manager")) &&
              (profile.role === "owner" || profile.role === "admin" || profile.role === "manager"),
            canSeeAllValues:
              !(employeeView && (profile.role === "owner" || profile.role === "admin" || profile.role === "manager")) && (profile.role === "owner" || profile.role === "admin"),
            canSeeCounts:
              !(employeeView && (profile.role === "owner" || profile.role === "admin" || profile.role === "manager")) && (profile.role === "owner" || profile.role === "admin"),
          }
        : null,
    [profile, employeeView]
  );
  return { profile: effective, loading };
}

export const input =
  "w-full rounded border border-slate-500 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/40";
export const label = "mb-1 mt-3 block text-xs font-semibold uppercase tracking-wide text-slate-500";
export const btnPrimary =
  "rounded bg-[#0a1f44] px-4 py-2 text-sm font-semibold text-white hover:bg-[#12306b] disabled:opacity-50";
export const btnGreen =
  "rounded bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50";
export const btnGhost =
  "rounded border border-slate-500 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50";
export const card = "rounded-lg border border-slate-200 bg-white p-5 shadow-sm";

export function PageHeader({ title, sub }: { title: string; sub?: string }) {
  return (
    <div className="mb-6 border-b-2 border-[#0a1f44] pb-4">
      <h1 className="text-2xl font-bold tracking-tight text-[#0a1f44]">{title}</h1>
      {sub && <p className="mt-1 text-sm text-slate-500">{sub}</p>}
    </div>
  );
}

export function Stat({ label: l, value, accent }: { label: string; value: number | string; accent?: boolean }) {
  return (
    <div className={card}>
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{l}</p>
      <p className={`mt-1 text-3xl font-bold ${accent ? "text-emerald-700" : "text-[#0a1f44]"}`}>{value}</p>
    </div>
  );
}

export function Badge({ text }: { text: string }) {
  const t = text.toLowerCase();
  const color =
    ["won", "active", "approved", "paid", "sent", "received", "completed"].includes(t)
      ? "bg-emerald-100 text-emerald-800"
      : ["lost", "rejected", "expired", "failed", "suspended", "unpaid"].includes(t)
        ? "bg-red-100 text-red-800"
        : ["unread", "new", "pending", "queued", "onboarding", "submitted"].includes(t)
          ? "bg-amber-100 text-amber-800"
          : "bg-slate-100 text-slate-700";
  return (
    <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-semibold capitalize ${color}`}>
      {text.replaceAll("_", " ")}
    </span>
  );
}

export function Empty({ text }: { text: string }) {
  return <p className="py-8 text-center text-sm text-slate-500">{text}</p>;
}

export function ErrorNote({ error }: { error: string }) {
  if (!error) return null;
  return (
    <p role="alert" className="mb-4 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
      {error}
      {error.toLowerCase().includes("does not exist") || error.toLowerCase().includes("schema cache")
        ? " — run supabase/migrations/0004_crm_employees_contractors.sql in this Supabase project first."
        : ""}
    </p>
  );
}

export const money = (v: number | null | undefined) =>
  v == null ? "—" : `$${Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const fmtDate = (v: string | null | undefined) =>
  v ? new Date(v.length <= 10 ? `${v}T12:00:00` : v).toLocaleDateString() : "—";

/**
 * IV-07: shared labelled field. Generates the id/htmlFor pair and wires
 * hint + error text via aria-describedby / aria-invalid, so back-office
 * forms stop shipping visually-labelled but programmatically orphaned
 * controls. Wrap a single input/select/textarea.
 */
export function Field({
  label: labelText,
  error,
  hint,
  required,
  children,
}: {
  label: string;
  error?: string;
  hint?: string;
  required?: boolean;
  children: ReactNode;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const child = isValidElement(children) ? (children as ReactElement<any>) : null;
  const id = child?.props?.id ?? `field-${uid}`;
  const describedBy = [hint ? `${id}-hint` : null, error ? `${id}-error` : null]
    .filter(Boolean)
    .join(" ") || undefined;
  return (
    <div>
      <label htmlFor={id} className={label}>
        {labelText} {required && <><span aria-hidden="true">*</span><span className="sr-only">(required)</span></>}
      </label>
      {child
        ? cloneElement(child, {
            id,
            required: required ?? child.props.required,
            "aria-invalid": error ? true : child.props["aria-invalid"],
            "aria-describedby": describedBy ?? child.props["aria-describedby"],
          })
        : children}
      {hint && <p id={`${id}-hint`} className="mt-1 text-xs text-slate-500">{hint}</p>}
      {error && <p id={`${id}-error`} role="alert" className="mt-1 text-sm text-red-700">{error}</p>}
    </div>
  );
}

/**
 * IV-09: dialog focus management for drawer/modal overlays.
 * On open: remembers the trigger, moves focus inside. Escape closes,
 * Tab is trapped inside, focus returns to the trigger on close.
 * Attach the returned ref to the dialog container (tabIndex={-1},
 * role="dialog", aria-modal="true", aria-labelledby=...).
 */
export function useDialog(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const node = ref.current;
    const focusables = () =>
      Array.from(
        node?.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        ) ?? []
      ).filter((el) => el.offsetParent !== null || el === document.activeElement);
    const first = focusables()[0];
    (first ?? node)?.focus();
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        closeRef.current();
      } else if (e.key === "Tab") {
        const items = focusables();
        if (!items.length) return;
        const firstEl = items[0];
        const lastEl = items[items.length - 1];
        if (e.shiftKey && document.activeElement === firstEl) {
          e.preventDefault();
          lastEl.focus();
        } else if (!e.shiftKey && document.activeElement === lastEl) {
          e.preventDefault();
          firstEl.focus();
        }
      }
    }
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      previouslyFocused?.focus?.();
    };
  }, [open ]);
  return ref;
}
