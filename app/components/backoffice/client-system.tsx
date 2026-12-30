"use client";

// Client portal design + data layer (2026-12-30 rebuild, same quality
// bar as the contractor system): one visual language for every client
// surface — navy #0a1f44, green #15803d, full-width layouts — reusing
// the contractor-system primitives so the two portals match.
//
// Scope rules enforced here (RLS/views are the real gate server-side):
//   * A client needs NO organization. An optional company
//     (client_companies + client_company_members, migration 0039;
//     client_team_members is probed too for schema tolerance) only
//     widens "my records" to "my company's records"; before 0039 runs
//     every loader degrades to own-records-only and company/team pages
//     explain the pending update instead of erroring.
//   * Only own/company records are ever queried: contracts via
//     contracts_visible (explicit client-safe columns — never
//     final_amount / contractor cost / budget / profit / payout),
//     requests via service_requests_visible (never budget/form dollars),
//     quotes non-draft only (client price only), invoices own/company,
//     documents client_visible only. No inbox, no proposals, no other
//     clients, no contractor roster data is loaded anywhere here.
//   * Company-member ids/emails are added to the filters so records
//     shared with the company appear once 0039 RLS allows them; until
//     then RLS simply returns the caller's own rows.

import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  supabase, useProfile, Badge, Empty, type Profile,
} from "@/app/components/backoffice/shared";
import {
  Hero, Kpi, Notice, ProgressBar, pageWrap, panel, panelTitle,
  btnGreenLg, btnOutline, btnNavy,
} from "@/app/components/backoffice/contractor-system";
import { getRecaptchaToken } from "@/lib/security/recaptcha-client";

export {
  Hero, Kpi, Notice, ProgressBar, pageWrap, panel, panelTitle,
  btnGreenLg, btnOutline, btnNavy, Badge, Empty,
};
export { money, fmtDate } from "@/app/components/backoffice/shared";
export { supabase };

/* ------------------------------ types ------------------------------- */

export type ClientTeamRole = "team_lead" | "team_member" | "billing" | "viewer";

/** Scoped company roles (0039 client_can matrix). The principal is
 *  the company creator and is never an invitable role; every member's
 *  profiles.role stays "client", so no team role can reach staff areas. */
export const CLIENT_TEAM_ROLES: {
  value: ClientTeamRole; label: string; detail: string;
}[] = [
  { value: "team_lead", label: "Team lead",
    detail: "Manage the company and team (except the principal), decide quotes, and see all company records." },
  { value: "team_member", label: "Team member",
    detail: "Request service and follow company requests, quotes, contracts, progress, documents and reviews." },
  { value: "billing", label: "Billing",
    detail: "Company quotes, agreements, invoices and referrals, plus contracts, progress and documents." },
  { value: "viewer", label: "Viewer (read-only)",
    detail: "See company contracts, progress reports and documents. Cannot submit or change anything." },
];

export const teamRoleLabel = (r: string | null | undefined) =>
  r === "principal" || r === "owner" ? "Company principal"
  : CLIENT_TEAM_ROLES.find((x) => x.value === r)?.label ??
    (r === "company_admin" ? "Team lead"
     : r === "member" ? "Team member"
     : r ? r.replaceAll("_", " ") : "Team member");

/** 0039 capability matrix, mirrored for UI gating (RLS enforces). */
export function clientCan(
  myTeamRole: string | null,
  capability: "create_request" | "view_quotes" | "decide_quotes" |
    "view_agreements" | "sign_agreements" | "view_billing" |
    "view_reviews" | "view_referrals" | "manage_company" | "manage_team",
): boolean {
  if (!myTeamRole) return true; // solo client: own records, full access
  const matrix: Record<string, string[]> = {
    principal: ["create_request", "view_quotes", "decide_quotes",
      "view_agreements", "sign_agreements", "view_billing", "view_reviews",
      "view_referrals", "manage_company", "manage_team"],
    owner: ["create_request", "view_quotes", "decide_quotes",
      "view_agreements", "sign_agreements", "view_billing", "view_reviews",
      "view_referrals", "manage_company", "manage_team"],
    team_lead: ["create_request", "view_quotes", "decide_quotes",
      "view_agreements", "view_billing", "view_reviews", "view_referrals",
      "manage_company", "manage_team"],
    company_admin: ["create_request", "view_quotes", "decide_quotes",
      "view_agreements", "view_billing", "view_reviews", "view_referrals",
      "manage_company", "manage_team"],
    team_member: ["create_request", "view_quotes", "view_reviews"],
    member: ["create_request", "view_quotes", "view_reviews"],
    billing: ["view_quotes", "view_agreements", "view_billing", "view_referrals"],
    viewer: [],
  };
  return (matrix[myTeamRole] ?? []).includes(capability);
}

export type ClientCompany = {
  id: string;
  name: string;
  legal_name: string | null;
  website: string | null;
  phone: string | null;
  email: string | null;
  address_line1: string | null;
  address_line2: string | null;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  industry: string | null;
  owner_id: string | null;
  created_at: string | null;
  /** Raw row, for columns this UI does not model yet. */
  raw: Record<string, unknown>;
};

export type ClientTeamMember = {
  id: string;
  company_id: string | null;
  profile_id: string | null;
  name: string | null;
  email: string | null;
  team_role: string;
  status: string;
  invited_by: string | null;
  created_at: string | null;
  raw: Record<string, unknown>;
};

export type ClientScope = {
  /** False before migration 0039 (tables missing) — own records only. */
  companyAvailable: boolean;
  company: ClientCompany | null;
  members: ClientTeamMember[];
  /** Caller's role in the company; null = no company (solo client). */
  myTeamRole: string | null;
  isCompanyOwner: boolean;
  canManageCompany: boolean;
  canSubmitRequests: boolean;
  /** Profile ids whose records count as mine (me + active company team). */
  profileIds: string[];
  /** Emails whose records count as mine (me + active company team). */
  emails: string[];
  /** Members table that exists in this database (0039 naming). */
  membersTable: "client_company_members" | "client_team_members";
  /** Invitations addressed to my email that I have not accepted yet. */
  pendingInvites: ClientTeamMember[];
};

export type ClientContract = {
  id: string; contract_number: string | null; tracking_id: string | null;
  title: string | null; description: string | null; status: string | null;
  completion_status: string | null; payment_status: string | null;
  client_approval_status: string | null;
  progress_percentage: number | null; location: string | null;
  period_start: string | null; period_end: string | null;
  created_at: string | null;
};

export type ClientRequest = {
  id: string; tracking_id: string | null; title: string | null;
  description: string | null; gov_type: string | null;
  gov_entity_name: string | null; status: string | null;
  admin_status: string | null; created_at: string | null;
  updated_at: string | null;
};

export type ClientQuote = {
  id: string; quote_number: string | null; title: string | null;
  scope: string | null; amount: number | null; status: string;
  valid_until: string | null; sent_at: string | null;
  service_request_id: string | null; contract_id: string | null;
  client_name: string | null; created_at: string | null;
  client_id?: string | null; client_email?: string | null;
  /** 0039 company link; null/absent = personal quote (pre-0039 too). */
  client_company_id?: string | null;
};

export type ClientDoc = {
  id: string; title: string; kind: string; url: string | null;
  contractId: string | null; contractTitle: string | null;
  created_at: string | null;
};

/* ---------------------------- helpers ------------------------------- */

export const escLike = (v: string) =>
  v.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");

export const httpUrl = (v: unknown) =>
  typeof v === "string" && /^https?:\/\//i.test(v) ? v : null;

export async function authHeaders(): Promise<Record<string, string>> {
  const { data: { session } } = await supabase.auth.getSession();
  return session?.access_token
    ? { Authorization: `Bearer ${session.access_token}` }
    : {};
}

type PgError = { code?: string; message?: string } | null | undefined;

export const isMissingTable = (e: PgError) =>
  !!e &&
  (e.code === "42P01" || e.code === "PGRST205" ||
    /does not exist|schema cache|could not find the table|relation .* not found/i
      .test(e.message ?? ""));

const isMissingColumn = (e: PgError) =>
  !!e &&
  (e.code === "42703" || e.code === "PGRST204" ||
    /column .* does not exist|could not find the .* column/i.test(e.message ?? ""));

/** Column named by a PostgREST/Postgres missing-column error, if any. */
function missingColumnName(e: PgError): string | null {
  const m = /'([a-z0-9_]+)' column|column (?:[a-z0-9_]+\.)?"?([a-z0-9_]+)"? does not exist/i
    .exec(e?.message ?? "");
  return m?.[1] ?? m?.[2] ?? null;
}

/**
 * Insert/update with a tolerant payload: 0039's exact column set is not
 * known to this UI yet, so unknown columns are stripped one by one and
 * the write retried. Real errors (RLS, constraints) surface unchanged.
 */
async function tolerantWrite(
  run: (payload: Record<string, unknown>) => PromiseLike<{
    data: Record<string, unknown>[] | null; error: PgError;
  }>,
  payload: Record<string, unknown>,
): Promise<{ data: Record<string, unknown>[] | null; error: PgError }> {
  let current = { ...payload };
  for (let attempt = 0; attempt < 12; attempt++) {
    const result = await run(current);
    if (!result.error) return result;
    if (!isMissingColumn(result.error)) return result;
    const col = missingColumnName(result.error);
    if (!col || !(col in current)) return result;
    const next = { ...current };
    delete next[col];
    current = next;
  }
  return run(current);
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);

function normalizeCompany(row: Record<string, unknown>): ClientCompany {
  return {
    id: String(row.id),
    name: str(row.name) ?? str(row.company_name) ?? "My company",
    legal_name: str(row.legal_name),
    website: str(row.website),
    phone: str(row.phone),
    email: str(row.email) ?? str(row.billing_email) ?? str(row.contact_email),
    address_line1: str(row.address_line1) ?? str(row.address1) ?? str(row.address),
    address_line2: str(row.address_line2) ?? str(row.address2),
    city: str(row.city),
    state: str(row.state),
    postal_code: str(row.postal_code) ?? str(row.zip) ?? str(row.zip_code),
    industry: str(row.industry),
    owner_id: str(row.principal_profile_id) ?? str(row.owner_id) ?? str(row.created_by) ?? str(row.profile_id),
    created_at: str(row.created_at),
    raw: row,
  };
}

function normalizeMember(row: Record<string, unknown>): ClientTeamMember {
  return {
    id: String(row.id),
    company_id: str(row.company_id) ?? str(row.client_company_id),
    profile_id: str(row.profile_id) ?? str(row.user_id),
    name: str(row.display_name) ?? str(row.name) ?? str(row.full_name) ?? str(row.invitee_name),
    email: str(row.email)?.toLowerCase() ?? null,
    team_role: str(row.team_role) ?? str(row.role) ?? "member",
    status: str(row.status) ?? "active",
    invited_by: str(row.invited_by),
    created_at: str(row.created_at),
    raw: row,
  };
}

const ACTIVE_MEMBER = (m: ClientTeamMember) =>
  ["active", "accepted", "joined"].includes(m.status.toLowerCase());

/* ------------------------- company scope ---------------------------- */

const soloScope = (profile: Profile, available: boolean): ClientScope => ({
  companyAvailable: available,
  company: null,
  members: [],
  myTeamRole: null,
  isCompanyOwner: false,
  canManageCompany: true, // a solo client may create their company
  canSubmitRequests: true,
  profileIds: [profile.id],
  emails: profile.email ? [profile.email.toLowerCase()] : [],
  membersTable: "client_company_members",
  pendingInvites: [],
});

/**
 * Resolve the caller's optional company + team. Never throws: before
 * 0039 (or on any read failure) the client is simply a solo client
 * with their own records — no organization is ever required.
 */
export async function loadClientScope(profile: Profile): Promise<ClientScope> {
  try {
    // Members table: 0039 names it client_company_members; probe the
    // client_team_members alias too so either schema works.
    let membersTable: ClientScope["membersTable"] = "client_company_members";
    let membership: ClientTeamMember | null = null;
    let pendingInvites: ClientTeamMember[] = [];
    let membersAvailable = false;
    for (const table of ["client_company_members", "client_team_members"] as const) {
      const byProfile = await supabase.from(table)
        .select("*").eq("profile_id", profile.id).limit(5);
      if (isMissingTable(byProfile.error)) continue;
      membersTable = table;
      membersAvailable = true;
      if (!byProfile.error && byProfile.data?.length) {
        const rows = (byProfile.data as Record<string, unknown>[]).map(normalizeMember);
        membership = rows.find(ACTIVE_MEMBER) ?? null;
      }
      if (!membership && profile.email) {
        const byEmail = await supabase.from(table)
          .select("*").ilike("email", escLike(profile.email)).limit(5);
        if (!byEmail.error && byEmail.data?.length) {
          const rows = (byEmail.data as Record<string, unknown>[]).map(normalizeMember);
          membership = rows.find(ACTIVE_MEMBER) ?? null;
          pendingInvites = rows.filter((m) =>
            ["invited", "pending"].includes(m.status.toLowerCase()));
        }
      }
      break;
    }

    // Company: via membership, else one I am principal of / created.
    let company: ClientCompany | null = null;
    if (membership?.company_id) {
      const { data, error } = await supabase.from("client_companies")
        .select("*").eq("id", membership.company_id).maybeSingle();
      if (isMissingTable(error)) return soloScope(profile, false);
      if (data) company = normalizeCompany(data as Record<string, unknown>);
    }
    if (!company) {
      for (const col of ["principal_profile_id", "owner_id", "created_by", "profile_id"]) {
        const { data, error } = await supabase.from("client_companies")
          .select("*").eq(col, profile.id)
          .order("created_at", { ascending: true }).limit(1).maybeSingle();
        if (isMissingTable(error)) return soloScope(profile, false);
        if (!error && data) {
          company = normalizeCompany(data as Record<string, unknown>);
          break;
        }
        if (error && !isMissingColumn(error)) break;
      }
    }
    if (!company) {
      return { ...soloScope(profile, membersAvailable), membersTable, pendingInvites };
    }

    // Roster: company link column is client_company_id (0039) or
    // company_id (alias schema) — try both, RLS scopes the rows.
    let members: ClientTeamMember[] = [];
    for (const col of ["client_company_id", "company_id"]) {
      const { data, error } = await supabase.from(membersTable)
        .select("*").eq(col, company.id)
        .order("created_at", { ascending: true }).limit(200);
      if (!error && data?.length) {
        members = (data as Record<string, unknown>[]).map(normalizeMember)
          .filter((m) => m.status.toLowerCase() !== "removed");
        break;
      }
      if (error && !isMissingColumn(error)) break;
    }
    if (!members.length && membership) members = [membership];

    const isOwner = company.owner_id === profile.id;
    const mine = members.find(
      (m) => m.profile_id === profile.id ||
        (profile.email && m.email === profile.email.toLowerCase()));
    const myTeamRole = isOwner
      ? "principal"
      : (mine?.team_role ?? membership?.team_role ?? null);
    const active = members.filter(ACTIVE_MEMBER);
    const profileIds = [...new Set([
      profile.id,
      ...(company.owner_id ? [company.owner_id] : []),
      ...active.map((m) => m.profile_id).filter(Boolean) as string[],
    ])];
    const emails = [...new Set([
      ...(profile.email ? [profile.email.toLowerCase()] : []),
      ...active.map((m) => m.email).filter(Boolean) as string[],
    ])];
    return {
      companyAvailable: true,
      company,
      members,
      myTeamRole,
      isCompanyOwner: isOwner,
      canManageCompany: clientCan(myTeamRole, "manage_company"),
      canSubmitRequests: clientCan(myTeamRole, "create_request"),
      profileIds,
      emails,
      membersTable,
      pendingInvites: pendingInvites.filter(
        (m) => m.company_id !== company.id),
    };
  } catch {
    return soloScope(profile, false);
  }
}

/* --------------------------- record loaders -------------------------- */

// Explicit client-safe columns only. Amounts that belong to the client
// (quote price, invoice balance) live on quotes/invoices; the contract
// total, contractor cost, budget and profit are never selected here.
const CONTRACT_COLS = "id,contract_number,tracking_id,title,description,status,completion_status,payment_status,client_approval_status,progress_percentage,location,period_start,period_end,created_at,client_id,client_email";

export async function loadClientContracts(scope: ClientScope): Promise<ClientContract[]> {
  const queries = [
    supabase.from("contracts_visible").select(CONTRACT_COLS)
      .in("client_id", scope.profileIds),
    ...(scope.company
      ? [supabase.from("contracts_visible").select(CONTRACT_COLS)
          .eq("client_company_id", scope.company.id)]
      : []),
    ...scope.emails.map((email) =>
      supabase.from("contracts_visible").select(CONTRACT_COLS)
        .ilike("client_email", escLike(email))),
  ];
  const results = await Promise.all(queries);
  const byId = new Map<string, ClientContract>();
  for (const r of results) {
    if (r.error) continue;
    for (const row of (r.data ?? []) as Record<string, unknown>[]) {
      byId.set(String(row.id), row as unknown as ClientContract);
    }
  }
  return [...byId.values()].sort((a, b) =>
    String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
}

const REQUEST_COLS = "id,tracking_id,title,description,gov_type,gov_entity_name,status,admin_status,created_at,updated_at";

export async function loadClientRequests(scope: ClientScope): Promise<ClientRequest[]> {
  const base = () => supabase.from("service_requests_visible").select(REQUEST_COLS);
  const queries = [
    ...(scope.company
      ? [base().eq("client_company_id", scope.company.id)] : []),
    base().in("submitted_by", scope.profileIds),
    base().in("user_id", scope.profileIds),
    base().in("client_id", scope.profileIds),
    ...scope.emails.map((email) =>
      base().ilike("requester_email", escLike(email))),
  ];
  const results = await Promise.all(queries);
  const byId = new Map<string, ClientRequest>();
  for (const r of results) {
    if (r.error) continue;
    for (const row of (r.data ?? []) as Record<string, unknown>[]) {
      byId.set(String(row.id), row as unknown as ClientRequest);
    }
  }
  return [...byId.values()].sort((a, b) =>
    String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
}

const QUOTE_COLS = "id,quote_number,title,scope,amount,status,valid_until,sent_at,service_request_id,contract_id,client_name,client_id,client_email,created_at";
const CLIENT_QUOTE_STATUSES = ["sent", "approved", "declined", "expired", "converted"];

export async function loadClientQuotes(scope: ClientScope): Promise<ClientQuote[]> {
  // client_company_id (0039) is selected when it exists so the quotes
  // page can gate company-quote decisions on decide_quotes; pre-0039
  // the column errors and the same queries retry without it.
  const run = (cols: string) => {
    const base = () => supabase.from("client_quotes").select(cols)
      .in("status", CLIENT_QUOTE_STATUSES); // drafts are never client-visible
    return Promise.all([
      ...(scope.company
        ? [base().eq("client_company_id", scope.company.id)] : []),
      base().in("client_id", scope.profileIds),
      ...scope.emails.map((email) => base().ilike("client_email", escLike(email))),
    ]);
  };
  let results = await run(`${QUOTE_COLS},client_company_id`);
  if (results.some((r) => isMissingColumn(r.error))) {
    results = await run(QUOTE_COLS);
  }
  const byId = new Map<string, ClientQuote>();
  for (const r of results) {
    if (r.error) continue;
    for (const row of (r.data ?? []) as unknown as Record<string, unknown>[]) {
      const q = row as unknown as ClientQuote;
      // A sent quote past its valid-until date reads as expired.
      if (q.status === "sent" && q.valid_until &&
          new Date(`${q.valid_until}T23:59:59`).getTime() < Date.now()) {
        q.status = "expired";
      }
      byId.set(q.id, q);
    }
  }
  return [...byId.values()].sort((a, b) =>
    String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
}

export type ClientInvoiceSummary = {
  id: string; invoice_number: string | null; status: string | null;
  total_cents: number | null; balance_due_cents: number | null;
  due_date: string | null; created_at: string | null;
};

export async function loadClientInvoiceSummaries(
  scope: ClientScope,
): Promise<ClientInvoiceSummary[]> {
  const cols = "id,invoice_number,status,total_cents,balance_due_cents,due_date,created_at";
  const queries = [
    ...(scope.company
      ? [supabase.from("invoices").select(cols)
          .eq("client_company_id", scope.company.id)]
      : []),
    supabase.from("invoices").select(cols).in("client_profile_id", scope.profileIds),
    ...scope.emails.map((email) =>
      supabase.from("invoices").select(cols).ilike("billing_email", escLike(email))),
  ];
  const results = await Promise.all(queries);
  const byId = new Map<string, ClientInvoiceSummary>();
  for (const r of results) {
    if (r.error) continue;
    for (const row of (r.data ?? []) as ClientInvoiceSummary[]) {
      if (row.status !== "draft" && row.status !== "void") byId.set(row.id, row);
    }
  }
  return [...byId.values()].sort((a, b) =>
    String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
}

export const outstandingBalance = (invoices: ClientInvoiceSummary[]) =>
  invoices
    .filter((i) => ["sent", "viewed", "partially_paid", "overdue"].includes(i.status ?? ""))
    .reduce((sum, i) => sum + Number(i.balance_due_cents ?? 0) / 100, 0);

/**
 * Shared documents (client_visible only) + completion documents and
 * deliverables on my/company contracts. Hidden documents never return
 * (RLS), and the flag is rechecked here as defense in depth.
 */
export async function loadClientDocuments(
  scope: ClientScope,
  contracts: ClientContract[],
): Promise<ClientDoc[]> {
  const contractTitle = new Map(contracts.map((c) => [c.id, c.title]));
  const docs: ClientDoc[] = [];
  const seen = new Set<string>();

  const docCols = "id,title,doc_type,file_url,contract_id,created_at,client_visible,storage_path";
  const docColsLegacy = "id,title,doc_type,file_url,contract_id,created_at";
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const docsQuery = async (apply: (q: any) => any) => {
    let r = await apply(supabase.from("client_documents").select(docCols));
    if (r.error && isMissingColumn(r.error)) {
      r = await apply(supabase.from("client_documents").select(docColsLegacy));
    }
    return r;
  };
  const shared = await Promise.all([
    ...(scope.company
      ? [docsQuery((q) => q.eq("client_company_id", scope.company!.id))]
      : []),
    docsQuery((q) => q.in("client_id", scope.profileIds)),
    ...scope.emails.map((email) =>
      docsQuery((q) => q.ilike("client_email", escLike(email)))),
  ]);
  for (const r of shared) {
    if (r.error) continue;
    for (const d of (r.data ?? []) as Record<string, unknown>[]) {
      const id = String(d.id);
      if (seen.has(id) || d.client_visible === false) continue;
      seen.add(id);
      docs.push({
        id: `s-${id}`,
        title: str(d.title) ?? "Document",
        kind: str(d.doc_type) ?? "shared document",
        url: httpUrl(d.file_url) ??
          (d.storage_path ? `/api/client-documents/${id}/download` : null),
        contractId: str(d.contract_id),
        contractTitle: str(d.contract_id)
          ? contractTitle.get(String(d.contract_id)) ?? null : null,
        created_at: str(d.created_at),
      });
    }
  }

  const ids = contracts.map((c) => c.id);
  if (ids.length) {
    const [completion, deliverables] = await Promise.all([
      supabase.from("contract_completion_documents")
        .select("id,contract_id,file_name,document_type,file_url,file_path,created_at")
        .in("contract_id", ids).order("created_at", { ascending: false }),
      supabase.from("contract_deliverables")
        .select("id,contract_id,description,file_path,created_at")
        .in("contract_id", ids).order("created_at", { ascending: false }),
    ]);
    if (!completion.error) {
      for (const d of (completion.data ?? []) as Record<string, unknown>[]) {
        docs.push({
          id: `c-${String(d.id)}`,
          title: str(d.file_name) ?? "Document",
          kind: str(d.document_type) ?? "completion document",
          url: httpUrl(d.file_url) ?? httpUrl(d.file_path),
          contractId: str(d.contract_id),
          contractTitle: contractTitle.get(String(d.contract_id)) ?? null,
          created_at: str(d.created_at),
        });
      }
    }
    if (!deliverables.error) {
      for (const d of (deliverables.data ?? []) as Record<string, unknown>[]) {
        docs.push({
          id: `d-${String(d.id)}`,
          title: str(d.description) ?? "Deliverable",
          kind: "deliverable",
          url: httpUrl(d.file_path),
          contractId: str(d.contract_id),
          contractTitle: contractTitle.get(String(d.contract_id)) ?? null,
          created_at: str(d.created_at),
        });
      }
    }
  }
  return docs.sort((a, b) =>
    String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
}

/* ------------------------ company / team writes ---------------------- */

export type CompanyForm = {
  name: string; legal_name: string; website: string; phone: string;
  email: string; address_line1: string; address_line2: string;
  city: string; state: string; postal_code: string; industry: string;
};

export async function saveClientCompany(
  profile: Profile,
  existing: ClientCompany | null,
  form: CompanyForm,
): Promise<{ company: ClientCompany | null; error: string }> {
  const fields: Record<string, unknown> = {
    name: form.name.trim(),
    company_name: form.name.trim(),
    legal_name: form.legal_name.trim() || null,
    website: form.website.trim() || null,
    phone: form.phone.trim() || null,
    email: form.email.trim().toLowerCase() || null,
    address_line1: form.address_line1.trim() || null,
    address_line2: form.address_line2.trim() || null,
    city: form.city.trim() || null,
    state: form.state.trim() || null,
    postal_code: form.postal_code.trim() || null,
    industry: form.industry.trim() || null,
  };
  if (existing) {
    const { data, error } = await tolerantWrite(
      (payload) => supabase.from("client_companies").update(payload)
        .eq("id", existing.id).select("*"),
      fields,
    );
    if (error) return { company: null, error: error.message ?? "Could not save your company." };
    if (!data?.length) {
      return { company: null, error: "Your company could not be updated — only the company principal or a team lead can edit it." };
    }
    return { company: normalizeCompany(data[0]), error: "" };
  }
  // Preferred path (0039): atomic company + principal membership +
  // record linking. Falls back to a direct insert pre-RPC.
  const rpc = await supabase.rpc("create_client_company", {
    p_name: form.name.trim(),
    p_legal_name: form.legal_name.trim() || null,
    p_email: form.email.trim().toLowerCase() || null,
    p_phone: form.phone.trim() || null,
    p_website: form.website.trim() || null,
    p_address_line1: form.address_line1.trim() || null,
    p_city: form.city.trim() || null,
    p_state: form.state.trim() || null,
    p_postal_code: form.postal_code.trim() || null,
    p_billing_email: form.email.trim().toLowerCase() || null,
  });
  if (!rpc.error && rpc.data) {
    const created = normalizeCompany(rpc.data as Record<string, unknown>);
    // Fields the RPC does not take (address line 2, industry).
    if (form.address_line2.trim() || form.industry.trim()) {
      await tolerantWrite(
        (payload) => supabase.from("client_companies").update(payload)
          .eq("id", created.id).select("id"),
        {
          address_line2: form.address_line2.trim() || null,
          industry: form.industry.trim() || null,
        },
      );
    }
    return { company: created, error: "" };
  }
  if (rpc.error && !/could not find the function|does not exist|schema cache/i
        .test(rpc.error.message ?? "")) {
    return { company: null, error: rpc.error.message ?? "Could not create your company." };
  }
  const { data, error } = await tolerantWrite(
    (payload) => supabase.from("client_companies").insert(payload).select("*"),
    {
      ...fields,
      // 0039: principal pointer + creator are the caller; org_id is
      // the iVIbeZ org (staff scoping) and is never claimed here.
      principal_profile_id: profile.id,
      owner_id: profile.id,
      created_by: profile.id,
      profile_id: profile.id,
    },
  );
  if (error || !data?.length) {
    return { company: null, error: error?.message ?? "Could not create your company." };
  }
  return { company: normalizeCompany(data[0]), error: "" };
}

/**
 * Invite a teammate with a scoped company role. Prefers a server API
 * (which can email the invite) when one exists; otherwise writes the
 * client_team_members row directly under RLS. Either way the role is
 * one of CLIENT_TEAM_ROLES — never a staff/platform role.
 */
export async function inviteClientTeamMember(
  profile: Profile,
  company: ClientCompany,
  input: { name: string; email: string; teamRole: ClientTeamRole },
  membersTable: ClientScope["membersTable"] = "client_company_members",
): Promise<{ error: string; emailed: boolean }> {
  const email = input.email.trim().toLowerCase();
  try {
    // Same captcha gate as contractor-team invites; the API verifies
    // action "client_team_invite" and emails the accept link.
    let captchaToken: string;
    try {
      captchaToken = await getRecaptchaToken("client_team_invite");
    } catch {
      return {
        error: "Security verification could not load on this site. Refresh and try again; if it keeps happening, the reCAPTCHA key/domain needs fixing.",
        emailed: false,
      };
    }
    const res = await fetch("/api/client-team", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(await authHeaders()) },
      body: JSON.stringify({
        company_id: company.id, name: input.name.trim() || null,
        email, team_role: input.teamRole, captchaToken,
      }),
    });
    if (res.ok) {
      const json = await res.json().catch(() => null);
      return { error: "", emailed: json?.email_status === "sent" };
    }
    if (res.status !== 404 && res.status !== 405) {
      const json = await res.json().catch(() => null);
      return { error: json?.error ?? "Could not send the invitation.", emailed: false };
    }
  } catch { /* no API yet — RPC/direct row below */ }

  // 0039 RPC: creates the invitation + pending member row. The raw
  // token it returns is for the email API only — never shown or
  // stored here; the invitee accepts in-portal by invitation id.
  const rpc = await supabase.rpc("invite_client_team_member", {
    p_company_id: company.id,
    p_email: email,
    p_team_role: input.teamRole,
    p_display_name: input.name.trim() || null,
  });
  if (!rpc.error) return { error: "", emailed: false };
  if (!/could not find the function|does not exist|schema cache/i
        .test(rpc.error.message ?? "")) {
    return {
      error: /duplicate|unique|already/i.test(rpc.error.message ?? "")
        ? "That email is already on your company team."
        : rpc.error.message ?? "Could not send the invitation.",
      emailed: false,
    };
  }

  const base: Record<string, unknown> = {
    client_company_id: company.id,
    company_id: company.id,
    profile_id: null,
    display_name: input.name.trim() || null,
    name: input.name.trim() || null,
    full_name: input.name.trim() || null,
    invitee_name: input.name.trim() || null,
    email,
    team_role: input.teamRole,
    role: input.teamRole,
    invited_by: profile.id,
  };
  // Status vocabulary is 0039's choice: invited → pending → active
  // (email-claim row) until the check constraint accepts one.
  for (const status of ["invited", "pending", "active"]) {
    const { error } = await tolerantWrite(
      (payload) => supabase.from(membersTable).insert(payload).select("id"),
      { ...base, status },
    );
    if (!error) return { error: "", emailed: false };
    if (error.code !== "23514") {
      return {
        error: /duplicate|unique/i.test(error.message ?? "")
          ? "That email is already on your company team."
          : error.message ?? "Could not add that team member.",
        emailed: false,
      };
    }
  }
  return { error: "Could not add that team member.", emailed: false };
}

export async function updateClientTeamMember(
  member: ClientTeamMember,
  patch: { teamRole?: ClientTeamRole; remove?: boolean },
  membersTable: ClientScope["membersTable"] = "client_company_members",
): Promise<{ error: string }> {
  // Preferred path (0039 RPCs enforce principal/team-lead rules).
  const rpc = patch.remove
    ? await supabase.rpc("remove_client_team_member", { p_member_id: member.id })
    : await supabase.rpc("set_client_team_member_role", {
        p_member_id: member.id, p_team_role: patch.teamRole,
      });
  if (!rpc.error) return { error: "" };
  if (!/could not find the function|does not exist|schema cache/i
        .test(rpc.error.message ?? "")) {
    return { error: rpc.error.message ?? "That change could not be saved." };
  }
  const payload: Record<string, unknown> = patch.remove
    ? { status: "removed" }
    : { team_role: patch.teamRole, role: patch.teamRole };
  const { data, error } = await tolerantWrite(
    (p) => supabase.from(membersTable).update(p)
      .eq("id", member.id).select("id"),
    payload,
  );
  if (!error && data?.length) return { error: "" };
  if (patch.remove && error?.code === "23514") {
    // No 'removed' status in this schema — delete the row instead.
    const del = await supabase.from(membersTable)
      .delete().eq("id", member.id).select("id");
    if (!del.error && del.data?.length) return { error: "" };
    return { error: del.error?.message ?? "Could not remove that team member." };
  }
  return {
    error: error?.message ??
      "That change could not be saved — only the company principal or a team lead can manage the team.",
  };
}

/**
 * Accept a company invitation addressed to my email (0039 RPC; the
 * signed-in email must match the invitation). Token links from email
 * land on the same RPC via the invite accept flow.
 */
export async function acceptClientTeamInvite(
  invite: ClientTeamMember,
): Promise<{ error: string }> {
  const invitationId = str(invite.raw.invitation_id);
  const { error } = await supabase.rpc("accept_client_company_invitation", {
    p_token: null,
    p_invitation_id: invitationId,
  });
  if (!error) return { error: "" };
  if (/could not find the function|does not exist/i.test(error.message ?? "")) {
    return { error: "Team invitations unlock after the next database update (0039)." };
  }
  return { error: error.message ?? "Could not accept that invitation." };
}

/* ------------------------------ hook -------------------------------- */

/**
 * Every client page starts here: profile + company scope, contractor
 * logins bounced to their own portal (ClientShell does this too —
 * defense in depth), staff roles may preview.
 */
export function useClientPortal() {
  const { profile, loading } = useProfile();
  const router = useRouter();
  const [scope, setScope] = useState<ClientScope | null>(null);
  const isContractor = profile?.role === "vendor" || profile?.role === "contractor";

  useEffect(() => {
    if (isContractor) router.replace("/contractor");
  }, [isContractor, router]);

  const reloadScope = useCallback(async () => {
    if (!profile || isContractor) return;
    setScope(await loadClientScope(profile));
  }, [profile, isContractor]);

  // Initial fetch from Supabase (external system).
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void reloadScope(); }, [reloadScope]);

  return {
    profile,
    scope,
    loading: loading || (!!profile && !isContractor && !scope),
    isContractor,
    reloadScope,
  };
}

export function ClientPageShell({
  loading, isContractor, profile, children,
}: {
  loading: boolean; isContractor: boolean; profile: Profile | null;
  children: ReactNode;
}) {
  if (loading) {
    return (
      <div className={pageWrap}><section className={panel}>
        <p className="text-sm text-slate-500" role="status">Loading your client portal…</p>
      </section></div>
    );
  }
  if (isContractor) {
    return (
      <div className={pageWrap}><section className={panel}>
        <p className="text-sm text-slate-500" role="status">
          Redirecting to your contractor portal…
        </p>
      </section></div>
    );
  }
  if (!profile) {
    return (
      <div className={pageWrap}><section className={panel}>
        <Empty text="Sign in to see your client portal." />
      </section></div>
    );
  }
  return <>{children}</>;
}

/* --------------------------- section nav ----------------------------- */

export const CLIENT_SECTIONS = [
  { label: "Dashboard", href: "/client" },
  { label: "Requests", href: "/client/requests" },
  { label: "Quotes", href: "/client/quotes" },
  { label: "Contracts", href: "/client/contracts" },
  { label: "Invoices", href: "/client/invoices" },
  { label: "Documents", href: "/client/documents" },
  { label: "Agreements", href: "/client/agreements" },
  { label: "Reviews", href: "/client/reviews" },
  { label: "Referrals", href: "/client/referrals" },
  { label: "Company", href: "/client/company" },
  { label: "Team", href: "/client/team" },
  { label: "Profile", href: "/client/profile" },
] as const;

export function ClientSectionNav() {
  const pathname = usePathname();
  const isActive = (href: string) =>
    href === "/client" ? pathname === "/client"
      : pathname === href || pathname.startsWith(`${href}/`);
  return (
    <nav aria-label="Client portal sections"
      className="flex gap-1 overflow-x-auto rounded-2xl border border-slate-200 bg-white p-1.5 shadow-sm">
      {CLIENT_SECTIONS.map((s) => (
        <Link key={s.href} href={s.href} prefetch={false}
          aria-current={isActive(s.href) ? "page" : undefined}
          className={`inline-flex min-h-11 shrink-0 items-center rounded-xl px-3.5 py-2 text-sm font-semibold transition focus-visible:outline-2 focus-visible:outline-emerald-700 ${
            isActive(s.href)
              ? "bg-[#0a1f44] text-white shadow-sm"
              : "text-slate-600 hover:bg-slate-100 hover:text-[#0a1f44]"}`}>
          {s.label}
        </Link>
      ))}
    </nav>
  );
}

/* ------------------------- request tracker --------------------------- */

export const REQUEST_STEPS = [
  "submitted", "in review", "approved", "in progress", "completed",
] as const;

export function requestStep(r: ClientRequest): number {
  const s = `${r.admin_status ?? ""} ${r.status ?? ""}`.toLowerCase();
  if (/complet|closed|done/.test(s)) return 4;
  if (/progress|active|awarded/.test(s)) return 3;
  if (/approv/.test(s)) return 2;
  if (/review|pending/.test(s)) return 1;
  return 0;
}

export function RequestTracker({ request }: { request: ClientRequest }) {
  const step = requestStep(request);
  return (
    <ol className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-xs" aria-label="Request progress">
      {REQUEST_STEPS.map((s, i) => (
        <li key={s} aria-current={i === step ? "step" : undefined}
          className={i <= step ? "font-semibold text-[#15803d]" : "text-slate-500"}>
          {i < step ? "✓ " : ""}{s}
        </li>
      ))}
    </ol>
  );
}

export const isActiveContract = (c: ClientContract) =>
  ["active", "in_progress", "awarded", "in progress"].includes(
    (c.status ?? "").toLowerCase());
