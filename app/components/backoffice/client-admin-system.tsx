"use client";

/* eslint-disable @typescript-eslint/no-explicit-any -- CRM/client rows
   span migrations (0029 links, 0032 quotes, 0035 referrals, 0038
   agreements/reviews, 0039 client companies) and are not all in the
   generated Database types; rows are treated as plain records and
   every optional source degrades to [] before its migration runs. */

// Admin Clients command center data + UI layer (mirror of the
// contractor system). A "client" here is the CRM contact
// (crm_contacts_visible: admin all, manager/member assigned only,
// estimated_value masked for members) merged — admin only — with
// unlinked client portal profiles, pending client invitations and
// client companies (0039). Manager/member never merge profile/
// invitation/company rows they cannot scope to an assigned CRM
// contact, so assigned-only holds even if a table's RLS is wider.
// Employee (member) dollar rule: callers must not query invoices/
// quotes/agreements for members and must hide every amount; the
// helpers below take canSeeValues and skip dollar sources.

import type { ReactNode } from "react";
import Link from "next/link";
import {
  supabase, input, Field, Empty, money, fmtDate, useDialog, type Profile,
} from "@/app/components/backoffice/shared";
import {
  Hero, Kpi, Tabs, Notice, ProgressBar, downloadCsv,
  pageWrap, panel, panelTitle, btnNavy, btnGreenLg, btnOutline, chip,
} from "@/app/components/backoffice/contractor-system";
import { getRecaptchaToken } from "@/lib/security/recaptcha-client";

export {
  Hero, Kpi, Tabs, Notice, ProgressBar, downloadCsv,
  pageWrap, panel, panelTitle, btnNavy, btnGreenLg, btnOutline, chip,
  input, Field, Empty, money, fmtDate, useDialog, supabase,
};
export type { Profile };

export type Row = Record<string, any>;

export const escLike = (v: string) =>
  v.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
export const normEmail = (v: unknown) =>
  typeof v === "string" && v.trim() ? v.trim().toLowerCase() : null;
export const httpUrl = (v: unknown) =>
  typeof v === "string" && /^https?:\/\//i.test(v) ? v : null;

/**
 * Effective staff hat: owner/admin/manager in admin view, plus a
 * plain member (employee). An admin/manager wearing the employee
 * hat (ClientShell toggle) is treated as an employee here: assigned
 * rows only in the UI and no dollar values — useProfile already
 * masks isAdmin/isManager/canSeeValues in that view, and the CRM
 * view still returns their assigned rows.
 */
export function clientStaffHat(p: Profile | null): {
  allowed: boolean; isAdmin: boolean; isManagerOnly: boolean;
  isEmployee: boolean; canSeeValues: boolean;
} {
  if (!p) return { allowed: false, isAdmin: false, isManagerOnly: false, isEmployee: false, canSeeValues: false };
  const staffRole = ["owner", "admin", "manager", "member"].includes(p.role ?? "");
  return {
    allowed: staffRole,
    isAdmin: Boolean(p.isAdmin),
    isManagerOnly: Boolean(p.isManagerOnly),
    isEmployee: p.role === "member" || Boolean(p.employeeView),
    canSeeValues: Boolean(p.canSeeValues),
  };
}

export type ClientRecord = {
  /** Route id: CRM contact id, else profile/invitation/company id. */
  id: string;
  source: "crm" | "profile" | "invitation" | "company";
  crm: Row | null;
  profileId: string | null;
  profileName: string | null;
  profileRole: string | null;
  companyId: string | null;
  companyName: string | null;
  name: string;
  company: string | null;
  email: string | null;
  phone: string | null;
  kind: string;
  status: string;
  ownerId: string | null;
  orgId: string | null;
  createdAt: string | null;
  lastContactAt: string | null;
  nextFollowUp: string | null;
  serviceInterest: string | null;
  estimatedValue: number | null;
  portalLinked: boolean;
  invited: boolean;
};

export function crmToClient(c: Row): ClientRecord {
  return {
    id: c.id, source: "crm", crm: c,
    profileId: c.profile_id ?? null, profileName: null, profileRole: null,
    companyId: null, companyName: null,
    name: c.name || c.company || c.email || "Client",
    company: c.company ?? null,
    email: normEmail(c.email), phone: c.phone ?? null,
    kind: c.kind ?? "client", status: c.status ?? "active",
    ownerId: c.owner_id ?? null, orgId: c.org_id ?? null,
    createdAt: c.created_at ?? null,
    lastContactAt: c.last_contact_at ?? null,
    nextFollowUp: c.next_follow_up ?? null,
    serviceInterest: c.service_interest ?? null,
    estimatedValue: c.estimated_value != null ? Number(c.estimated_value) : null,
    portalLinked: Boolean(c.profile_id), invited: false,
  };
}

export type ClientHealth = {
  score: number; alerts: string[]; nextAction: string;
  items: { label: string; done: boolean; detail: string }[];
};

/** Onboarding/relationship health, same spirit as contractor readiness. */
export function clientHealth(
  c: ClientRecord,
  extra: { overdueInvoices?: number; unsignedAgreements?: number; openRequests?: number } = {}
): ClientHealth {
  const items = [
    { label: "Contact email", done: Boolean(c.email),
      detail: c.email ?? "Add an email so quotes/invoices/links can reach them" },
    { label: "Phone", done: Boolean(c.phone),
      detail: c.phone ?? "No phone on file" },
    { label: "Company", done: Boolean(c.company || c.companyName),
      detail: c.company || c.companyName || "No company recorded (solo client is fine)" },
    { label: "Portal login linked", done: c.portalLinked,
      detail: c.portalLinked ? "Client can sign in and see their records"
        : c.invited ? "Invitation pending — they claim records on signup"
        : "Invite the client or link their login" },
    { label: "Assigned owner", done: Boolean(c.ownerId),
      detail: c.ownerId ? "A team member owns this relationship" : "Unassigned — admin should assign an owner" },
    { label: "Follow-up scheduled", done: Boolean(c.nextFollowUp),
      detail: c.nextFollowUp ? `Next follow-up ${fmtDate(c.nextFollowUp)}` : "No follow-up date set" },
  ];
  const alerts: string[] = [];
  if (!c.email) alerts.push("No email");
  if (!c.portalLinked && !c.invited) alerts.push("No portal login");
  if (c.invited && !c.portalLinked) alerts.push("Invite pending");
  if (!c.ownerId && c.source === "crm") alerts.push("Unassigned");
  if (extra.overdueInvoices) alerts.push(`${extra.overdueInvoices} overdue invoice(s)`);
  if (extra.unsignedAgreements) alerts.push(`${extra.unsignedAgreements} agreement(s) unsigned`);
  if (c.nextFollowUp && new Date(`${c.nextFollowUp}T12:00:00`).getTime() < Date.now()
      && !["inactive", "lost"].includes(c.status)) alerts.push("Follow-up overdue");
  const score = Math.round((items.filter((i) => i.done).length / items.length) * 100);
  const next = items.find((i) => !i.done);
  return { score, alerts, items, nextAction: next ? next.label : "Relationship complete" };
}

/**
 * Run several scoped queries for one client (by CRM id, profile id
 * and email) and dedupe by row id. Each source is best-effort: a
 * missing table/column (pre-0032/0035/0038/0039) or an RLS denial
 * simply contributes no rows instead of erroring the page.
 */
export async function collectRows(
  queries: PromiseLike<{ data: any[] | null; error: unknown }>[]
): Promise<Row[]> {
  const seen = new Set<string>();
  const rows: Row[] = [];
  for (const q of queries) {
    try {
      const { data, error } = await q;
      if (error) continue;
      for (const r of data ?? []) {
        if (!r?.id || seen.has(r.id)) continue;
        seen.add(r.id);
        rows.push(r);
      }
    } catch { /* omitted source */ }
  }
  return rows.sort((a, b) =>
    String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
}

export type ClientKeys = {
  crmId: string | null; profileId: string | null; email: string | null;
  companyId?: string | null; teamProfileIds?: string[]; teamEmails?: string[];
};

/** All profile ids / emails that count as this client (incl. team). */
export function keyProfileIds(k: ClientKeys): string[] {
  return [...new Set([k.profileId, ...(k.teamProfileIds ?? [])].filter(Boolean) as string[])];
}
export function keyEmails(k: ClientKeys): string[] {
  return [...new Set([k.email, ...(k.teamEmails ?? [])]
    .map((e) => normEmail(e)).filter(Boolean) as string[])];
}

const sb: any = supabase;

/** Optional 0039 tables. Returns [] before 0039 / on RLS denial. */
export async function loadClientCompanies(): Promise<Row[]> {
  try {
    const { data, error } = await sb.from("client_companies")
      .select("*").order("created_at", { ascending: false }).limit(500);
    return error ? [] : (data ?? []);
  } catch { return []; }
}
export async function loadClientTeamMembers(companyId?: string | null): Promise<Row[]> {
  // 0039 table is client_company_members (client_company_id);
  // client_team_members probed as a schema-tolerant fallback.
  for (const [table, col] of [
    ["client_company_members", "client_company_id"],
    ["client_team_members", "company_id"],
  ] as const) {
    try {
      let q = sb.from(table).select("*")
        .order("created_at", { ascending: true }).limit(500);
      if (companyId) q = q.eq(col, companyId);
      const { data, error } = await q;
      if (!error) return data ?? [];
    } catch { /* try next */ }
  }
  return [];
}
export const memberCompanyId = (row: Row) =>
  row.client_company_id ?? row.company_id ?? null;

export const companyDisplayName = (row: Row | null | undefined) =>
  row ? (row.name || row.company_name || row.legal_name || null) : null;
export const memberEmail = (row: Row) => normEmail(row.email);
export const memberProfileId = (row: Row) => row.profile_id ?? row.user_id ?? null;
export const memberName = (row: Row) =>
  row.display_name || row.name || row.full_name || row.invitee_name || null;
export const memberRole = (row: Row) => row.team_role || row.role || "member";

/**
 * Invite a client login (role 'client') through the existing
 * invitation API — owner/admin only server-side, reCAPTCHA action
 * invite_create, same as OrgInvitePeople. Throws with the API's
 * message (incl. the client/contractor isolation refusal).
 */
export async function inviteClientLogin(params: {
  email: string; name?: string | null; orgId?: string | null;
}): Promise<{ emailStatus: string | null }> {
  const email = params.email.trim().toLowerCase();
  let captchaToken: string;
  try {
    captchaToken = await getRecaptchaToken("invite_create");
  } catch {
    throw new Error("Security verification could not load on this site. Refresh and try again; if it keeps happening, the reCAPTCHA key/domain needs fixing.");
  }
  const { data: session } = await supabase.auth.getSession();
  const res = await fetch("/api/invitations/create", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(session.session?.access_token
        ? { Authorization: `Bearer ${session.session.access_token}` } : {}),
    },
    body: JSON.stringify({
      email, name: params.name?.trim() || undefined,
      role: "client", org_id: params.orgId || undefined, captchaToken,
    }),
  });
  const payload: any = await res.json().catch(() => null);
  if (!res.ok) throw new Error(payload?.error || `Invite failed (${res.status}).`);
  return { emailStatus: payload?.email_status ?? null };
}

/* ------------------------------- UI ---------------------------------- */

export function StatusPill({ text }: { text: string }) {
  const t = text.toLowerCase();
  const cls = ["active", "won", "paid", "approved", "signed", "completed", "converted"].includes(t)
    ? "bg-emerald-100 text-emerald-900"
    : ["inactive", "lost", "overdue", "declined", "expired", "revoked"].includes(t)
      ? "bg-red-100 text-red-800"
      : ["new", "pending", "sent", "invited", "onboarding", "draft"].includes(t)
        ? "bg-amber-100 text-amber-900"
        : "bg-slate-100 text-slate-700";
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-bold capitalize ${cls}`}>
      {text.replaceAll("_", " ")}
    </span>
  );
}

export type RecordItem = {
  id: string; title: string; detail?: string | null;
  status?: string | null; href?: string | null; amount?: string | null;
  action?: ReactNode;
};

/** Clickable record rows — actions live inside the opened record. */
export function RecordList({ items, empty }: { items: RecordItem[]; empty: string }) {
  if (!items.length) return <Empty text={empty} />;
  return (
    <ul className="divide-y divide-slate-100">
      {items.map((r) => {
        const inner = (
          <>
            <span className="min-w-0 flex-1">
              <span className="block break-words font-semibold text-[#0a1f44]">{r.title}</span>
              {r.detail && <span className="block break-words text-xs text-slate-500">{r.detail}</span>}
            </span>
            {r.amount && <span className="shrink-0 font-bold text-[#0a1f44]">{r.amount}</span>}
            {r.status && <StatusPill text={r.status} />}
          </>
        );
        return (
          <li key={r.id} className="flex flex-wrap items-center gap-2 py-1">
            {r.href ? (
              <Link href={r.href}
                className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-xl px-2 py-1.5 transition hover:bg-emerald-50/70 focus-visible:outline-2 focus-visible:outline-emerald-700">
                {inner}
              </Link>
            ) : (
              <span className="flex min-h-11 min-w-0 flex-1 items-center gap-3 px-2 py-1.5">{inner}</span>
            )}
            {r.action}
          </li>
        );
      })}
    </ul>
  );
}

export function DetailGrid({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
      {rows.map(([k, v]) => (
        <div key={k} className="min-w-0">
          <dt className="text-xs font-bold uppercase tracking-wide text-slate-500">{k}</dt>
          <dd className="mt-0.5 break-words text-sm font-medium text-[#0a1f44]">{v ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

export function DollarGate({ children }: { children?: ReactNode }) {
  return (
    <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      {children ?? "Dollar values are visible to admin and the assigned manager only."}
    </div>
  );
}
