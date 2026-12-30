"use client";

/* eslint-disable @typescript-eslint/no-explicit-any -- see client-admin-system header. */

// Client profile workspace (admin/manager/employee): full-width
// tabbed record like Contractors — Overview, Company, Team,
// Requests, Quotes, Contracts, Invoices, Documents, Agreements,
// Reviews, Referrals, Activity. Records are collected by CRM id,
// portal profile id and email (plus client-company team ids/emails
// after 0039), deduped, each source best-effort so pre-0032/0035/
// 0038/0039 databases degrade instead of erroring.
// Visibility: admin all; manager assigned only (CRM view + RLS/API
// scope on every linked table); employee assigned only, no dollars
// (invoices/quotes/agreements are not queried for employees);
// client/contractor/auditor/viewer no access (ClientShell allowlist
// + guard below). Invite/link actions are admin-only where the
// underlying API/RLS requires it; link/unlink is admin/manager.

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { displayName, hasRealName } from "@/lib/display-name";
import { useProfile, ErrorNote } from "@/app/components/backoffice/shared";
import { Avatar } from "@/app/components/backoffice/profile-photo";
import {
  Hero, Kpi, Tabs, Notice, ProgressBar, pageWrap, panel, panelTitle,
  btnNavy, btnGreenLg, btnOutline, input, Field, Empty, money, fmtDate,
  supabase, clientStaffHat, crmToClient, clientHealth, collectRows,
  inviteClientLogin, loadClientCompanies, loadClientTeamMembers,
  companyDisplayName, memberEmail, memberProfileId, memberName, memberRole,
  escLike, normEmail, httpUrl, RecordList, DetailGrid, DollarGate,
  type ClientRecord, type Row,
} from "@/app/components/backoffice/client-admin-system";

const sb: any = supabase;

const TABS = [
  { key: "overview", label: "Overview" },
  { key: "company", label: "Company" },
  { key: "team", label: "Team" },
  { key: "requests", label: "Requests" },
  { key: "quotes", label: "Quotes" },
  { key: "contracts", label: "Contracts" },
  { key: "invoices", label: "Invoices" },
  { key: "documents", label: "Documents" },
  { key: "agreements", label: "Agreements" },
  { key: "reviews", label: "Reviews" },
  { key: "referrals", label: "Referrals" },
  { key: "activity", label: "Activity" },
];

type LinkKind = "requests" | "contracts" | "quotes" | "invoices" | "documents" | "agreements" | "reviews";
const LINK_TABLE: Record<LinkKind, { table: string; profileCol: string | null; label: string }> = {
  requests: { table: "service_requests", profileCol: "client_id", label: "Service request" },
  contracts: { table: "contracts", profileCol: "client_id", label: "Contract" },
  quotes: { table: "client_quotes", profileCol: "client_id", label: "Quote" },
  invoices: { table: "invoices", profileCol: "client_profile_id", label: "Invoice" },
  documents: { table: "client_documents", profileCol: "client_id", label: "Document" },
  agreements: { table: "client_agreements", profileCol: "client_profile_id", label: "Agreement" },
  reviews: { table: "client_reviews", profileCol: "client_profile_id", label: "Review" },
};

export default function ClientProfilePage() {
  const params = useParams() as { id: string };
  const clientId = params.id;
  const router = useRouter();
  const { profile, loading } = useProfile();
  const hat = clientStaffHat(profile);
  const [client, setClient] = useState<ClientRecord | null>(null);
  const [company, setCompany] = useState<Row | null>(null);
  const [team, setTeam] = useState<Row[]>([]);
  const [profileRow, setProfileRow] = useState<Row | null>(null);
  const [orgRow, setOrgRow] = useState<Row | null>(null);
  const [sameCompany, setSameCompany] = useState<Row[]>([]);
  const [invitations, setInvitations] = useState<Row[]>([]);
  const [owners, setOwners] = useState<{ id: string; name: string }[]>([]);
  const [data, setData] = useState<Record<string, Row[]>>({});
  const [referrals, setReferrals] = useState<Row[]>([]);
  const [candidates, setCandidates] = useState<Record<string, Row[]>>({});
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState("overview");
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [companyEdit, setCompanyEdit] = useState<Record<string, string>>({});
  const [noteBody, setNoteBody] = useState("");
  const [taskForm, setTaskForm] = useState({ title: "", due_date: "", priority: "normal" });
  const [teamForm, setTeamForm] = useState({ name: "", email: "" });
  const [linkKind, setLinkKind] = useState<LinkKind>("requests");
  const [linkSearch, setLinkSearch] = useState("");

  const load = useCallback(async () => {
    if (!profile || !hat.allowed || !clientId) return;
    setLoaded(false);
    // 1) Resolve the client: CRM contact first (manager/member
    // scope), then — admin only — portal profile / invitation /
    // client company, so every roster row opens.
    let rec: ClientRecord | null = null;
    const { data: crmRow } = await sb.from("crm_contacts_visible")
      .select("*").eq("id", clientId).maybeSingle();
    if (crmRow && !(profile.employeeView && crmRow.owner_id !== profile.id)) {
      rec = crmToClient(crmRow);
    }
    const [companies, allTeam] = await Promise.all([
      loadClientCompanies(), loadClientTeamMembers(),
    ]);
    if (!rec && hat.isAdmin) {
      const { data: p } = await sb.from("profiles")
        .select("id,email,role,org_id,full_name,first_name,last_name,company,phone,created_at")
        .eq("id", clientId).maybeSingle();
      if (p && p.role === "client") {
        rec = {
          id: p.id, source: "profile", crm: null, profileId: p.id,
          profileName: hasRealName(p) ? displayName(p) : null, profileRole: "client",
          companyId: null, companyName: null,
          name: hasRealName(p) ? displayName(p) : (p.company || p.email || "Client"),
          company: p.company ?? null, email: normEmail(p.email), phone: p.phone ?? null,
          kind: "client", status: "active", ownerId: null, orgId: p.org_id ?? null,
          createdAt: p.created_at ?? null, lastContactAt: null, nextFollowUp: null,
          serviceInterest: null, estimatedValue: null, portalLinked: true, invited: false,
        };
      }
    }
    if (!rec && hat.isAdmin) {
      const { data: inv } = await sb.from("invitations")
        .select("id,email,invitee_name,role,org_id,created_at,expires_at,accepted_at,revoked_at")
        .eq("id", clientId).maybeSingle();
      if (inv && inv.role === "client") {
        rec = {
          id: inv.id, source: "invitation", crm: null, profileId: null,
          profileName: null, profileRole: "client", companyId: null, companyName: null,
          name: inv.invitee_name || inv.email || "Invited client", company: null,
          email: normEmail(inv.email), phone: null, kind: "client", status: "invited",
          ownerId: null, orgId: inv.org_id ?? null, createdAt: inv.created_at ?? null,
          lastContactAt: null, nextFollowUp: null, serviceInterest: null,
          estimatedValue: null, portalLinked: false, invited: true,
        };
      }
    }
    let companyRow: Row | null = companies.find((c) => c.id === clientId) ?? null;
    if (!rec && hat.isAdmin && companyRow) {
      const members = allTeam.filter((m) => (m.company_id ?? m.client_company_id) === companyRow!.id);
      rec = {
        id: companyRow.id, source: "company", crm: null,
        profileId: companyRow.principal_profile_id ?? companyRow.owner_id ?? companyRow.profile_id ?? null,
        profileName: null, profileRole: "client",
        companyId: companyRow.id, companyName: companyDisplayName(companyRow),
        name: companyDisplayName(companyRow) || "Client company",
        company: companyDisplayName(companyRow),
        email: normEmail(companyRow.email ?? companyRow.billing_email ?? companyRow.contact_email),
        phone: companyRow.phone ?? null, kind: "client",
        status: companyRow.status ?? "active", ownerId: null,
        orgId: companyRow.org_id ?? null, createdAt: companyRow.created_at ?? null,
        lastContactAt: null, nextFollowUp: null,
        serviceInterest: companyRow.industry ?? null, estimatedValue: null,
        portalLinked: Boolean(members.some((m) => memberProfileId(m))),
        invited: members.some((m) => !memberProfileId(m)),
      };
    }
    if (!rec) { setClient(null); setLoaded(true); return; }

    // 2) Company + team (0039). Manager/member: only a company that
    // matches their assigned CRM client; admin: any match.
    if (!companyRow) {
      companyRow = companies.find((co) => {
        const members = allTeam.filter((m) => (m.company_id ?? m.client_company_id) === co.id);
        const ownerId = co.principal_profile_id ?? co.owner_id ?? co.profile_id ?? null;
        return (co.crm_contact_id && co.crm_contact_id === rec!.id) ||
          (rec!.profileId && ownerId === rec!.profileId) ||
          members.some((m) =>
            (rec!.profileId && memberProfileId(m) === rec!.profileId) ||
            (rec!.email && memberEmail(m) === rec!.email)) ||
          (rec!.email && normEmail(co.email) === rec!.email);
      }) ?? null;
    }
    const teamRows = companyRow
      ? allTeam.filter((m) => (m.company_id ?? m.client_company_id) === companyRow!.id)
      : [];
    if (companyRow) {
      rec.companyId = companyRow.id;
      rec.companyName = companyDisplayName(companyRow);
      if (!rec.company) rec.company = rec.companyName;
      if (teamRows.some((m) => memberProfileId(m))) rec.portalLinked = true;
    }
    setCompany(companyRow);
    setTeam(teamRows);
    setCompanyEdit({
      name: companyDisplayName(companyRow) ?? "", website: companyRow?.website ?? "",
      phone: companyRow?.phone ?? "", email: companyRow?.email ?? "",
      city: companyRow?.city ?? "", state: companyRow?.state ?? "",
      industry: companyRow?.industry ?? "",
    });

    const teamProfileIds = teamRows.map(memberProfileId).filter(Boolean) as string[];
    const teamEmails = teamRows.map(memberEmail).filter(Boolean) as string[];
    const profileIds = [...new Set([rec.profileId, ...teamProfileIds].filter(Boolean) as string[])];
    const emails = [...new Set([rec.email, ...teamEmails].filter(Boolean) as string[])];
    const crmId = rec.source === "crm" ? rec.id : null;

    // 3) Portal profile + organization + owners + invitations.
    const [dirRes, profRes] = await Promise.all([
      sb.from("profiles_directory")
        .select("id,org_id,full_name,first_name,last_name,role,avatar_url").limit(500),
      hat.isAdmin && (rec.profileId || rec.email)
        ? (rec.profileId
            ? sb.from("profiles").select("*").eq("id", rec.profileId).maybeSingle()
            : sb.from("profiles").select("*").ilike("email", escLike(rec.email!)).maybeSingle())
        : Promise.resolve({ data: null, error: null }),
    ]);
    const directory: Row[] = dirRes.error ? [] : (dirRes.data ?? []);
    setOwners(directory
      .filter((d) => ["owner", "admin", "manager", "member"].includes(d.role ?? ""))
      .map((d) => ({ id: d.id, name: hasRealName(d) ? displayName(d) : "Team member" }))
      .sort((a, b) => a.name.localeCompare(b.name)));
    const linkedDir = rec.profileId ? directory.find((d) => d.id === rec.profileId) : null;
    if (linkedDir) {
      rec.profileName = hasRealName(linkedDir) ? displayName(linkedDir) : rec.profileName;
      rec.profileRole = linkedDir.role ?? rec.profileRole;
    }
    const pRow: Row | null = profRes.error ? null : (profRes.data ?? null);
    setProfileRow(pRow);
    if (pRow && pRow.role === "client") {
      rec.profileId = rec.profileId ?? pRow.id;
      rec.portalLinked = true;
      if (!rec.email) rec.email = normEmail(pRow.email);
    }
    const orgId = pRow?.org_id ?? rec.orgId;
    if (orgId) {
      const { data: org } = await sb.from("organizations").select("*").eq("id", orgId).maybeSingle();
      setOrgRow(org ?? null);
    } else setOrgRow(null);

    if (hat.isAdmin && rec.email) {
      const { data: invs } = await sb.from("invitations")
        .select("id,email,invitee_name,role,created_at,expires_at,accepted_at,revoked_at")
        .ilike("email", escLike(rec.email)).order("created_at", { ascending: false }).limit(20);
      setInvitations(invs ?? []);
      if ((invs ?? []).some((i: Row) => i.role === "client" && !i.accepted_at && !i.revoked_at &&
          (!i.expires_at || new Date(i.expires_at).getTime() > Date.now())) && !rec.portalLinked) {
        rec.invited = true;
      }
    } else setInvitations([]);

    if (rec.company) {
      const { data: same } = await sb.from("crm_contacts_visible").select("*")
        .ilike("company", escLike(rec.company)).limit(50);
      setSameCompany((same ?? []).filter((c: Row) => c.id !== rec!.id));
    } else setSameCompany([]);

    setClient(rec);
    setEdit({
      name: rec.crm?.name ?? rec.name, company: rec.company ?? "",
      email: rec.email ?? "", phone: rec.phone ?? "",
      status: rec.status, kind: rec.kind, source: rec.crm?.source ?? "manual",
      service_interest: rec.serviceInterest ?? "",
      next_follow_up: rec.nextFollowUp ?? "",
      owner_id: rec.ownerId ?? "",
      estimated_value: rec.estimatedValue != null ? String(rec.estimatedValue) : "",
    });

    // 4) Linked records per tab. Dollar sources are skipped entirely
    // for employees (no amounts fetched, let alone shown).
    const byCrm = (table: string, cols: string) =>
      crmId ? [sb.from(table).select(cols).eq("crm_contact_id", crmId)] : [];
    const byProfile = (table: string, cols: string, col: string) =>
      profileIds.length ? [sb.from(table).select(cols).in(col, profileIds)] : [];
    const byEmail = (table: string, cols: string, col: string) =>
      emails.map((e) => sb.from(table).select(cols).ilike(col, escLike(e)));
    // 0039 company link; errors pre-0039 degrade to no rows.
    const byCompany = (table: string, cols: string) =>
      rec.companyId
        ? [sb.from(table).select(cols).eq("client_company_id", rec.companyId)]
        : [];

    const docCols = "id,title,doc_type,file_url,created_at,client_visible,storage_path,crm_contact_id,client_id,client_email,contract_id";
    const docColsLegacy = "id,title,doc_type,file_url,created_at,crm_contact_id,client_id,client_email,contract_id";
    const [requests, contracts, quotes, invoices, documents, agreements,
      reviews, reviewRequests, notes, tasks, emailsLog, messages] = await Promise.all([
      collectRows([
        ...byCrm("service_requests_visible", "*"),
        ...byCompany("service_requests_visible", "*"),
        ...byProfile("service_requests_visible", "*", "client_id"),
        ...byEmail("service_requests_visible", "*", "requester_email"),
      ]),
      collectRows([
        ...byCrm("contracts_visible", "*"),
        ...byCompany("contracts_visible", "*"),
        ...(crmId ? [sb.from("contracts_visible").select("*").eq("source_crm_contact_id", crmId)] : []),
        ...byProfile("contracts_visible", "*", "client_id"),
        ...byEmail("contracts_visible", "*", "client_email"),
      ]),
      hat.canSeeValues ? collectRows([
        ...byCrm("client_quotes", "id,quote_number,title,status,amount,valid_until,sent_at,decided_at,created_at,crm_contact_id,client_id,client_email,service_request_id,contract_id,assigned_to"),
        ...byCompany("client_quotes", "id,quote_number,title,status,amount,valid_until,sent_at,decided_at,created_at,crm_contact_id,client_id,client_email,service_request_id,contract_id,assigned_to"),
        ...byProfile("client_quotes", "id,quote_number,title,status,amount,valid_until,sent_at,decided_at,created_at,crm_contact_id,client_id,client_email,service_request_id,contract_id,assigned_to", "client_id"),
        ...byEmail("client_quotes", "id,quote_number,title,status,amount,valid_until,sent_at,decided_at,created_at,crm_contact_id,client_id,client_email,service_request_id,contract_id,assigned_to", "client_email"),
      ]) : Promise.resolve([] as Row[]),
      hat.canSeeValues ? collectRows([
        ...byCrm("invoices", "id,invoice_number,status,total_cents,balance_due_cents,amount_paid_cents,due_date,issue_date,sent_at,paid_at,created_at,crm_contact_id,client_profile_id,billing_email,billing_name,contract_id,assigned_to"),
        ...byCompany("invoices", "id,invoice_number,status,total_cents,balance_due_cents,amount_paid_cents,due_date,issue_date,sent_at,paid_at,created_at,crm_contact_id,client_profile_id,billing_email,billing_name,contract_id,assigned_to"),
        ...byProfile("invoices", "id,invoice_number,status,total_cents,balance_due_cents,amount_paid_cents,due_date,issue_date,sent_at,paid_at,created_at,crm_contact_id,client_profile_id,billing_email,billing_name,contract_id,assigned_to", "client_profile_id"),
        ...byEmail("invoices", "id,invoice_number,status,total_cents,balance_due_cents,amount_paid_cents,due_date,issue_date,sent_at,paid_at,created_at,crm_contact_id,client_profile_id,billing_email,billing_name,contract_id,assigned_to", "billing_email"),
      ]) : Promise.resolve([] as Row[]),
      collectRows([
        ...byCrm("client_documents", docCols), ...byCrm("client_documents", docColsLegacy),
        ...byCompany("client_documents", docCols), ...byCrm("client_documents", docColsLegacy),
        ...byProfile("client_documents", docCols, "client_id"),
        ...byEmail("client_documents", docCols, "client_email"),
      ]),
      hat.canSeeValues ? collectRows([
        ...byCrm("client_agreements", "id,doc_kind,title,status,client_company,client_contact,recipient_email,sent_at,signed_at,created_at,contract_id,crm_contact_id,client_profile_id,assigned_to"),
        ...byCompany("client_agreements", "id,doc_kind,title,status,client_company,client_contact,recipient_email,sent_at,signed_at,created_at,contract_id,crm_contact_id,client_profile_id,assigned_to"),
        ...byProfile("client_agreements", "id,doc_kind,title,status,client_company,client_contact,recipient_email,sent_at,signed_at,created_at,contract_id,crm_contact_id,client_profile_id,assigned_to", "client_profile_id"),
        ...byEmail("client_agreements", "id,doc_kind,title,status,client_company,client_contact,recipient_email,sent_at,signed_at,created_at,contract_id,crm_contact_id,client_profile_id,assigned_to", "recipient_email"),
      ]) : Promise.resolve([] as Row[]),
      collectRows([
        ...byCrm("client_reviews", "id,rating,comment,public_consent,public_approved,display_name,client_company,created_at,contract_id,crm_contact_id,client_profile_id,assigned_to"),
        ...byCompany("client_reviews", "id,rating,comment,public_consent,public_approved,display_name,client_company,created_at,contract_id,crm_contact_id,client_profile_id,assigned_to"),
        ...byProfile("client_reviews", "id,rating,comment,public_consent,public_approved,display_name,client_company,created_at,contract_id,crm_contact_id,client_profile_id,assigned_to", "client_profile_id"),
      ]),
      collectRows([
        ...byCrm("client_review_requests", "id,status,recipient_email,requested_at,submitted_at,created_at,contract_id,invoice_id,crm_contact_id,client_profile_id,assigned_to"),
        ...byCompany("client_review_requests", "id,status,recipient_email,requested_at,submitted_at,created_at,contract_id,invoice_id,crm_contact_id,client_profile_id,assigned_to"),
        ...byProfile("client_review_requests", "id,status,recipient_email,requested_at,submitted_at,created_at,contract_id,invoice_id,crm_contact_id,client_profile_id,assigned_to", "client_profile_id"),
        ...byEmail("client_review_requests", "id,status,recipient_email,requested_at,submitted_at,created_at,contract_id,invoice_id,crm_contact_id,client_profile_id,assigned_to", "recipient_email"),
      ]),
      crmId ? collectRows([sb.from("crm_notes").select("*").eq("contact_id", crmId)]) : Promise.resolve([] as Row[]),
      crmId ? collectRows([sb.from("crm_tasks").select("*").eq("contact_id", crmId)]) : Promise.resolve([] as Row[]),
      hat.isAdmin ? collectRows([
        ...byCrm("email_logs", "id,recipient,subject,template,status,created_at,crm_contact_id"),
        ...byEmail("email_logs", "id,recipient,subject,template,status,created_at,crm_contact_id", "recipient"),
      ]) : Promise.resolve([] as Row[]),
      collectRows([
        ...byCrm("inbox_messages", "id,subject,service,status,created_at,email,crm_contact_id,profile_id"),
        ...byProfile("inbox_messages", "id,subject,service,status,created_at,email,crm_contact_id,profile_id", "profile_id"),
        ...byEmail("inbox_messages", "id,subject,service,status,created_at,email,crm_contact_id,profile_id", "email"),
      ]),
    ]);
    // Employee hat on an admin/manager login: linked work stays
    // scoped to records assigned to them.
    const scopeWork = (rows: Row[], col: string) =>
      profile.employeeView ? rows.filter((r) => r[col] === profile.id) : rows;
    setData({
      requests: scopeWork(requests, "assigned_to"),
      contracts: scopeWork(contracts, "owner_id"),
      quotes, invoices, documents, agreements, reviews, reviewRequests,
      notes, tasks, emailsLog, messages,
    });

    // Referrals through the scoped API (employee amounts masked there).
    try {
      const res = await fetch("/api/referrals/admin");
      const json = await res.json().catch(() => null);
      const rows: Row[] = res.ok ? (json?.referrals ?? []) : [];
      setReferrals(rows.filter((r) =>
        (crmId && (r.crm_contact_id === crmId || r.referrer_crm_contact_id === crmId)) ||
        (r.partner?.profile_id && profileIds.includes(r.partner.profile_id)) ||
        (normEmail(r.partner?.email) && emails.includes(normEmail(r.partner.email)!)) ||
        (normEmail(r.referrer_email) && emails.includes(normEmail(r.referrer_email)!)) ||
        (normEmail(r.referee_email) && emails.includes(normEmail(r.referee_email)!))));
    } catch { setReferrals([]); }

    // Link candidates: recent unlinked records (admin/manager;
    // employee only requests/contracts, no dollar tables).
    if (crmId && (hat.isAdmin || hat.isManagerOnly || hat.isEmployee)) {
      const cand = async (table: string, cols: string) => {
        try {
          const { data: rows, error: e } = await sb.from(table).select(cols)
            .is("crm_contact_id", null).order("created_at", { ascending: false }).limit(100);
          return e ? [] : (rows ?? []);
        } catch { return []; }
      };
      const [cReq, cCon, cQuote, cInv, cDoc, cAgr, cRev] = await Promise.all([
        cand("service_requests", "id,title,tracking_id,status,requester_email,created_at"),
        cand("contracts", "id,title,contract_number,status,client_email,created_at"),
        hat.canSeeValues ? cand("client_quotes", "id,title,quote_number,status,client_email,created_at") : Promise.resolve([]),
        hat.canSeeValues ? cand("invoices", "id,invoice_number,status,billing_email,created_at") : Promise.resolve([]),
        cand("client_documents", "id,title,doc_type,client_email,created_at"),
        hat.canSeeValues ? cand("client_agreements", "id,title,doc_kind,status,recipient_email,created_at") : Promise.resolve([]),
        cand("client_reviews", "id,rating,client_company,client_email,created_at"),
      ]);
      setCandidates({ requests: cReq, contracts: cCon, quotes: cQuote, invoices: cInv, documents: cDoc, agreements: cAgr, reviews: cRev });
    }
    setLoaded(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.id, profile?.role, profile?.employeeView, clientId, hat.isAdmin, hat.canSeeValues]);

  useEffect(() => { if (profile && hat.allowed) load(); }, [profile, hat.allowed, load]);

  const invoices = data.invoices ?? [];
  const outstanding = invoices
    .filter((i) => ["sent", "viewed", "partially_paid", "overdue"].includes(i.status))
    .reduce((s, i) => s + Number(i.balance_due_cents ?? 0) / 100, 0);
  const overdue = invoices.filter((i) => i.status === "overdue" ||
    (["sent", "viewed", "partially_paid"].includes(i.status) && i.due_date &&
     new Date(`${i.due_date}T12:00:00`).getTime() < Date.now())).length;
  const unsigned = (data.agreements ?? []).filter((a) => a.status === "sent").length;
  const health = useMemo(() => client
    ? clientHealth(client, { overdueInvoices: overdue, unsignedAgreements: unsigned })
    : null, [client, overdue, unsigned]);
  const ownerName = (id: string | null | undefined) =>
    !id ? "Unassigned" : id === profile?.id ? `${profile.displayName} (you)`
    : owners.find((o) => o.id === id)?.name ?? "Team member";
  const avgRating = (data.reviews ?? []).length
    ? (data.reviews ?? []).reduce((s, r) => s + Number(r.rating ?? 0), 0) / (data.reviews ?? []).length
    : null;

  async function run(fn: () => Promise<string>) {
    if (busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const msg = await fn();
      setNotice(msg);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
    } finally { setBusy(false); }
  }

  const saveCrm = (e: React.FormEvent) => {
    e.preventDefault();
    if (!client?.crm) return;
    void run(async () => {
      const patch: Row = {
        name: edit.name.trim(), company: edit.company.trim() || null,
        email: edit.email.trim().toLowerCase() || null,
        phone: edit.phone.trim() || null, status: edit.status, kind: edit.kind,
        source: edit.source, service_interest: edit.service_interest.trim() || null,
        next_follow_up: edit.next_follow_up || null,
      };
      if (hat.isAdmin) patch.owner_id = edit.owner_id || null;
      if (hat.canSeeValues) {
        patch.estimated_value = edit.estimated_value ? Number(edit.estimated_value) : null;
      }
      if (edit.kind === "client" && client.kind === "lead") {
        patch.converted_at = new Date().toISOString();
        if (patch.status === "new") patch.status = "active";
      }
      const { data: rows, error: err } = await sb.from("crm_contacts_visible")
        .update(patch).eq("id", client.id).select("id");
      if (err) throw new Error(err.message);
      if (!rows?.length) throw new Error("That client is not assigned to you, so it was not updated.");
      return "Client profile saved.";
    });
  };

  const createCrmRecord = () => {
    if (!client || !profile?.org_id) return;
    void run(async () => {
      const { data: row, error: err } = await sb.from("crm_contacts_visible").insert({
        org_id: profile.org_id, name: client.name, company: client.company,
        email: client.email, phone: client.phone, kind: "client",
        source: "manual", status: "active", owner_id: profile.id,
        created_by: profile.id,
        ...(client.profileId ? { profile_id: client.profileId } : {}),
      }).select("id").single();
      if (err) throw new Error(err.message);
      router.push(`/clients/${row.id}`);
      return "CRM client record created and linked.";
    });
  };

  const invite = () => {
    if (!client?.email) return;
    void run(async () => {
      const { emailStatus } = await inviteClientLogin({
        email: client.email!, name: client.name,
        orgId: profile?.org_id ?? client.orgId,
      });
      return emailStatus === "sent"
        ? `Portal invitation emailed to ${client.email}. They claim their records when they sign up with that email.`
        : "Invitation created but the email was not sent — check Email Log, then resend from Invitations.";
    });
  };

  const linkLogin = () => {
    if (!client?.crm || !client.email) return;
    void run(async () => {
      const { data: p, error: err } = await sb.from("profiles")
        .select("id,email,role").ilike("email", escLike(client.email!)).maybeSingle();
      if (err) throw new Error(err.message);
      if (!p) throw new Error(`No portal account found for ${client.email} yet. Invite the client first — records claim automatically on signup.`);
      if (!["client", "viewer", null].includes(p.role)) {
        throw new Error(`That email belongs to a ${p.role} account. A staff/contractor login cannot also be this client's portal login — use a different email for the client.`);
      }
      const { data: rows, error: upErr } = await sb.from("crm_contacts_visible")
        .update({ profile_id: p.id }).eq("id", client.id).select("id");
      if (upErr) throw new Error(upErr.message);
      if (!rows?.length) throw new Error("Could not link — that client is not assigned to you.");
      return `Portal login linked (${p.email}).`;
    });
  };

  const unlinkLogin = () => {
    if (!client?.crm) return;
    if (!window.confirm("Unlink the portal login from this CRM client? Their account and records stay; only the CRM link is removed.")) return;
    void run(async () => {
      const { error: err } = await sb.from("crm_contacts_visible")
        .update({ profile_id: null }).eq("id", client.id);
      if (err) throw new Error(err.message);
      return "Portal login unlinked from the CRM record.";
    });
  };

  const linkRecord = (kind: LinkKind, row: Row) => {
    if (!client?.crm) return;
    void run(async () => {
      const cfg = LINK_TABLE[kind];
      const patch: Row = { crm_contact_id: client.id };
      if (client.companyId) patch.client_company_id = client.companyId;
      if (cfg.profileCol && client.profileId && !row[cfg.profileCol]) {
        patch[cfg.profileCol] = client.profileId;
      }
      let res = await sb.from(cfg.table)
        .update(patch).eq("id", row.id).is("crm_contact_id", null).select("id");
      if (res.error && patch.client_company_id) {
        // Pre-0039: link by CRM only.
        delete patch.client_company_id;
        res = await sb.from(cfg.table)
          .update(patch).eq("id", row.id).is("crm_contact_id", null).select("id");
      }
      const { data: rows, error: err } = res;
      if (err) throw new Error(err.message);
      if (!rows?.length) throw new Error("That record was already linked or is not assigned to you.");
      return `${cfg.label} linked to ${client.company || client.name}.`;
    });
  };

  const unlinkRecord = (kind: LinkKind, row: Row) => {
    if (!client?.crm) return;
    void run(async () => {
      const cfg = LINK_TABLE[kind];
      const { data: rows, error: err } = await sb.from(cfg.table)
        .update({ crm_contact_id: null }).eq("id", row.id)
        .eq("crm_contact_id", client.id).select("id");
      if (err) throw new Error(err.message);
      if (!rows?.length) throw new Error("Could not unlink — record not assigned to you.");
      return `${cfg.label} unlinked from this client.`;
    });
  };

  const addNote = () => {
    if (!client?.crm || !noteBody.trim() || !profile) return;
    void run(async () => {
      const { error: err } = await sb.from("crm_notes").insert({
        org_id: client.orgId ?? profile.org_id, contact_id: client.id,
        author_id: profile.id, body: noteBody.trim(),
      });
      if (err) throw new Error(err.message);
      setNoteBody("");
      return "Note added.";
    });
  };

  const addTask = () => {
    if (!client?.crm || !taskForm.title.trim() || !profile) return;
    void run(async () => {
      const { error: err } = await sb.from("crm_tasks").insert({
        org_id: client.orgId ?? profile.org_id, contact_id: client.id,
        title: taskForm.title.trim(), due_date: taskForm.due_date || null,
        priority: taskForm.priority, assigned_to: profile.id, created_by: profile.id,
      });
      if (err) throw new Error(err.message);
      setTaskForm({ title: "", due_date: "", priority: "normal" });
      return "Task added.";
    });
  };

  const inviteTeammate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!teamForm.email.trim()) return;
    void run(async () => {
      const email = teamForm.email.trim().toLowerCase();
      const { emailStatus } = await inviteClientLogin({
        email, name: teamForm.name.trim() || null,
        orgId: profile?.org_id ?? client?.orgId,
      });
      // Record the pending company membership when 0039 is present
      // (tolerant: unknown columns stripped, missing table ignored).
      if (company?.id) {
        let payload: Row = {
          client_company_id: company.id, org_id: company.org_id ?? null,
          email, display_name: teamForm.name.trim() || null,
          team_role: "team_member", status: "invited",
          invited_by: profile?.id ?? null,
        };
        for (let i = 0; i < 8; i++) {
          const { error: err } = await sb.from("client_company_members").insert(payload);
          if (!err) break;
          const col = /'([a-z0-9_]+)' column|column (?:[a-z0-9_]+\.)?"?([a-z0-9_]+)"? does not exist/i
            .exec(err.message ?? "");
          const name = col?.[1] ?? col?.[2];
          if (!name || !(name in payload)) break;
          payload = { ...payload };
          delete payload[name];
        }
      }
      setTeamForm({ name: "", email: "" });
      return emailStatus === "sent"
        ? `Teammate invitation emailed to ${email} (client portal login).`
        : "Teammate invitation created but the email was not sent — check Email Log.";
    });
  };

  const saveCompany = (e: React.FormEvent) => {
    e.preventDefault();
    if (!company?.id) return;
    void run(async () => {
      let payload: Row = {
        name: companyEdit.name.trim(), website: companyEdit.website.trim() || null,
        phone: companyEdit.phone.trim() || null,
        email: companyEdit.email.trim().toLowerCase() || null,
        city: companyEdit.city.trim() || null, state: companyEdit.state.trim() || null,
        industry: companyEdit.industry.trim() || null,
      };
      for (let i = 0; i < 8; i++) {
        const { data: rows, error: err } = await sb.from("client_companies")
          .update(payload).eq("id", company.id).select("id");
        if (!err) {
          if (!rows?.length) throw new Error("Company update was not allowed for your role.");
          return "Company profile saved.";
        }
        const col = /'([a-z0-9_]+)' column|column (?:[a-z0-9_]+\.)?"?([a-z0-9_]+)"? does not exist/i
          .exec(err.message ?? "");
        const name = col?.[1] ?? col?.[2];
        if (!name || !(name in payload)) throw new Error(err.message);
        payload = { ...payload };
        delete payload[name];
      }
      throw new Error("Company could not be saved.");
    });
  };

  if (loading || (profile && hat.allowed && !loaded)) {
    return <p className="p-8 text-slate-500" role="status">Loading client…</p>;
  }
  if (!hat.allowed) {
    return (
      <div className={pageWrap}>
        <Hero eyebrow="Client profile" title="Staff only"
          sub="Only owners, admins, managers and employees can open client profiles. Clients: see your Client Portal. Contractors: see your Contractor Portal." />
      </div>
    );
  }
  if (!client || !health) {
    return (
      <div className={pageWrap}>
        <Hero eyebrow="Client profile" title="Not found"
          sub="This client was not found, or is not assigned to you." />
        <ErrorNote error={error} />
        <div><Link href="/clients" className={btnOutline}>← Back to Clients</Link></div>
      </div>
    );
  }

  const canLink = Boolean(client.crm) && (hat.isAdmin || hat.isManagerOnly || hat.isEmployee);
  const unlinkBtn = (kind: LinkKind, row: Row) =>
    canLink && row.crm_contact_id === client.id ? (
      <button type="button" disabled={busy} onClick={() => unlinkRecord(kind, row)}
        className="min-h-11 shrink-0 rounded-xl border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:border-red-400 hover:text-red-700">
        Unlink
      </button>
    ) : undefined;

  const tabs = TABS.map((t) => ({
    ...t,
    badge: t.key === "requests" ? (data.requests ?? []).filter((r) => !/complet|closed|cancel|done/.test(`${r.status ?? ""}`.toLowerCase())).length
      : t.key === "invoices" ? overdue
      : t.key === "agreements" ? unsigned
      : t.key === "team" ? team.length
      : undefined,
  }));

  const linkCandidates = (candidates[linkKind] ?? []).filter((r) => {
    const q = linkSearch.trim().toLowerCase();
    const email = normEmail(r.requester_email ?? r.client_email ?? r.billing_email ?? r.recipient_email);
    if (!q) return Boolean(client.email && email === client.email);
    return [r.title, r.tracking_id, r.contract_number, r.quote_number, r.invoice_number, email, r.status]
      .some((v) => String(v ?? "").toLowerCase().includes(q));
  }).slice(0, 20);

  const activity: { id: string; when: string | null; title: string; detail: string; href?: string | null }[] = [
    ...(data.notes ?? []).map((n) => ({ id: `note-${n.id}`, when: n.created_at, title: "Note", detail: n.body })),
    ...(data.tasks ?? []).map((t) => ({ id: `task-${t.id}`, when: t.created_at, title: `Task: ${t.title}`, detail: [t.status, t.due_date ? `due ${fmtDate(t.due_date)}` : null].filter(Boolean).join(" · ") })),
    ...(data.emailsLog ?? []).map((m) => ({ id: `email-${m.id}`, when: m.created_at, title: `Email: ${m.subject || m.template || "sent"}`, detail: [m.template, m.status, m.recipient].filter(Boolean).join(" · "), href: `/email-log/${m.id}` })),
    ...(data.messages ?? []).map((m) => ({ id: `msg-${m.id}`, when: m.created_at, title: `Message: ${m.subject || m.service || "inquiry"}`, detail: [m.status, m.email].filter(Boolean).join(" · "), href: "/inbox" })),
    ...(data.requests ?? []).map((r) => ({ id: `req-${r.id}`, when: r.created_at, title: `Request: ${r.title || r.tracking_id || "service request"}`, detail: [r.tracking_id, r.status].filter(Boolean).join(" · "), href: `/requests/${r.id}` })),
    ...(data.contracts ?? []).map((c) => ({ id: `con-${c.id}`, when: c.created_at, title: `Contract: ${c.title || c.contract_number || "contract"}`, detail: [c.contract_number, c.status].filter(Boolean).join(" · "), href: `/contracts/${c.id}` })),
  ].sort((a, b) => String(b.when ?? "").localeCompare(String(a.when ?? "")));

  return (
    <div className={pageWrap}>
      <p>
        <Link href="/clients" className="inline-flex min-h-11 items-center font-semibold text-[#15803d] underline">
          ← Back to Client Command Center
        </Link>
      </p>

      <Hero
        eyebrow={`Client · ${client.kind} · ${client.status}`}
        title={client.company || client.name}
        sub={[client.company ? client.name : null, client.email, client.phone, client.serviceInterest]
          .filter(Boolean).join(" · ") || undefined}
        actions={<>
          {client.email && <a className={btnOutline} href={`mailto:${client.email}`}>Email</a>}
          {client.phone && <a className={btnOutline} href={`tel:${client.phone}`}>Call</a>}
          {hat.isAdmin && client.email && !client.portalLinked && (
            <button type="button" className={btnGreenLg} disabled={busy} onClick={invite}>
              Invite to portal
            </button>
          )}
        </>}
      >
        <div className="flex flex-wrap items-center gap-5">
          <Avatar name={client.company || client.name} photo={profileRow?.avatar_url ?? null} sizeClass="h-16 w-16 text-xl" />
          <div className="min-w-56 flex-1">
            <p className="text-sm font-semibold">
              {health.alerts.length ? `Next step: ${health.nextAction}` : "✓ Relationship complete"}
            </p>
            <p className="mt-0.5 text-sm text-slate-200">
              {health.alerts.length ? health.alerts.join(" · ") : "No alerts for this client."}
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${client.portalLinked ? "bg-emerald-100 text-emerald-900" : "bg-slate-200 text-slate-700"}`}>
                {client.portalLinked ? "Portal login linked ✓" : client.invited ? "Portal invite pending" : "Portal login not linked"}
              </span>
              <span className="rounded-full bg-white/15 px-2.5 py-1 text-xs font-semibold text-white">
                Owner: {ownerName(client.ownerId)}
              </span>
              {company && (
                <span className="rounded-full bg-white/15 px-2.5 py-1 text-xs font-semibold text-white">
                  Company team: {team.length} member(s)
                </span>
              )}
            </div>
          </div>
          <div className="w-44 rounded-2xl bg-white p-3">
            <ProgressBar value={health.score} label="Relationship complete" />
          </div>
        </div>
      </Hero>

      <ErrorNote error={error} />
      {notice && <Notice kind="success">{notice}</Notice>}

      <div className="grid grid-cols-2 gap-4 xl:grid-cols-5">
        <Kpi label="Active contracts"
          value={(data.contracts ?? []).filter((c) => ["active", "in_progress", "awarded"].includes(String(c.status ?? "").toLowerCase())).length}
          hint={`${(data.contracts ?? []).length} contract(s) linked`} />
        <Kpi label="Open requests"
          value={(data.requests ?? []).filter((r) => !/complet|closed|cancel|done/.test(`${r.status ?? ""} ${r.admin_status ?? ""}`.toLowerCase())).length}
          hint={`${(data.requests ?? []).length} request(s) linked`} />
        <Kpi label="Outstanding" tone={overdue ? "red" : "navy"}
          value={hat.canSeeValues ? money(outstanding) : "—"}
          hint={hat.canSeeValues ? (overdue ? `${overdue} overdue invoice(s)` : "Unpaid invoice balances") : "Admin/manager only"} />
        <Kpi label="Agreements" tone={unsigned ? "amber" : "green"}
          value={hat.canSeeValues ? `${(data.agreements ?? []).filter((a) => a.status === "signed").length} signed` : "—"}
          hint={hat.canSeeValues ? (unsigned ? `${unsigned} awaiting countersignature` : "MSA/SOW on file") : "Admin/manager only"} />
        <Kpi label="Rating" tone="navy"
          value={avgRating != null ? `${avgRating.toFixed(1)} / 5` : "—"}
          hint={(data.reviews ?? []).length ? `${(data.reviews ?? []).length} review(s)` : "No reviews yet"} />
      </div>

      <Tabs label="Client profile sections" active={tab} onChange={setTab} tabs={tabs} />

      {tab === "overview" && (
        <div className="grid items-start gap-6 xl:grid-cols-2">
          <section className={panel} aria-labelledby="client-overview">
            <h2 id="client-overview" className={panelTitle}>Client details</h2>
            {client.crm ? (
              <form onSubmit={saveCrm} className="grid gap-x-4 sm:grid-cols-2">
                <Field label="Contact name" required>
                  <input className={input} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
                </Field>
                <Field label="Company">
                  <input className={input} value={edit.company} onChange={(e) => setEdit({ ...edit, company: e.target.value })} />
                </Field>
                <Field label="Email">
                  <input type="email" className={input} value={edit.email} onChange={(e) => setEdit({ ...edit, email: e.target.value })} />
                </Field>
                <Field label="Phone">
                  <input type="tel" className={input} value={edit.phone} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} />
                </Field>
                <Field label="Type">
                  <select className={input} value={edit.kind} onChange={(e) => setEdit({ ...edit, kind: e.target.value })}>
                    <option value="client">Client</option>
                    <option value="lead">Lead</option>
                    <option value="contact">Contact</option>
                  </select>
                </Field>
                <Field label="Status">
                  <select className={input} value={edit.status} onChange={(e) => setEdit({ ...edit, status: e.target.value })}>
                    {["new", "contacted", "qualified", "proposal", "negotiation", "won", "lost", "active", "inactive"].map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Service interest">
                  <input className={input} value={edit.service_interest} onChange={(e) => setEdit({ ...edit, service_interest: e.target.value })} />
                </Field>
                <Field label="Next follow-up">
                  <input type="date" className={input} value={edit.next_follow_up} onChange={(e) => setEdit({ ...edit, next_follow_up: e.target.value })} />
                </Field>
                {hat.isAdmin ? (
                  <Field label="Owner (assignee)">
                    <select className={input} value={edit.owner_id} onChange={(e) => setEdit({ ...edit, owner_id: e.target.value })}>
                      <option value="">Unassigned</option>
                      {owners.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                    </select>
                  </Field>
                ) : (
                  <p className="mt-6 text-sm text-slate-600">Owner: <span className="font-semibold text-[#0a1f44]">{ownerName(client.ownerId)}</span></p>
                )}
                {hat.canSeeValues && (
                  <Field label="Estimated value ($)">
                    <input type="number" min="0" step="0.01" className={input} value={edit.estimated_value}
                      onChange={(e) => setEdit({ ...edit, estimated_value: e.target.value })} />
                  </Field>
                )}
                <div className="mt-5 flex flex-wrap gap-2 sm:col-span-2">
                  <button type="submit" className={btnGreenLg} disabled={busy}>Save client</button>
                  {client.kind === "lead" && (
                    <button type="button" className={btnNavy} disabled={busy}
                      onClick={() => setEdit({ ...edit, kind: "client", status: "active" })}>
                      Convert lead to client
                    </button>
                  )}
                </div>
              </form>
            ) : (
              <div className="mt-3 space-y-4">
                <DetailGrid rows={[
                  ["Name", client.name], ["Company", client.company],
                  ["Email", client.email], ["Phone", client.phone],
                  ["Source", client.source === "profile" ? "Portal profile (no CRM record yet)"
                    : client.source === "invitation" ? "Pending portal invitation"
                    : "Client company (no CRM record yet)"],
                  ["Since", fmtDate(client.createdAt)],
                ]} />
                <button type="button" className={btnGreenLg} disabled={busy} onClick={createCrmRecord}>
                  Create CRM client record
                </button>
                <p className="text-xs text-slate-500">
                  Creating the CRM record lets you assign an owner, add notes/tasks
                  and link requests, contracts, invoices and documents to this client.
                </p>
              </div>
            )}
          </section>

          <div className="space-y-6">
            <section className={panel} aria-labelledby="client-health">
              <h2 id="client-health" className={panelTitle}>Relationship checklist</h2>
              <ul className="mt-2 divide-y divide-slate-100">
                {health.items.map((i) => (
                  <li key={i.label} className="flex items-start gap-3 py-2.5">
                    <span aria-hidden="true" className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white ${i.done ? "bg-[#15803d]" : "bg-amber-500"}`}>
                      {i.done ? "✓" : "!"}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-[#0a1f44]">
                        {i.label}<span className="sr-only">{i.done ? " — complete" : " — incomplete"}</span>
                      </span>
                      <span className="block break-words text-xs text-slate-500">{i.detail}</span>
                    </span>
                  </li>
                ))}
              </ul>
              <div className="mt-4 flex flex-wrap gap-2">
                {hat.isAdmin && client.email && !client.portalLinked && (
                  <button type="button" className={btnGreenLg} disabled={busy} onClick={invite}>
                    {client.invited ? "Resend portal invitation" : "Invite to portal"}
                  </button>
                )}
                {hat.isAdmin && client.crm && client.email && !client.portalLinked && (
                  <button type="button" className={btnOutline} disabled={busy} onClick={linkLogin}>
                    Link existing login
                  </button>
                )}
                {hat.isAdmin && client.crm && client.portalLinked && (
                  <button type="button" className={btnOutline} disabled={busy} onClick={unlinkLogin}>
                    Unlink portal login
                  </button>
                )}
                <Link href="/requests/new" className={btnOutline}>New service request</Link>
                <Link href="/contracts/new" className={btnOutline}>New contract</Link>
                {hat.canSeeValues && <Link href="/invoices" className={btnOutline}>Invoices</Link>}
              </div>
              {!hat.isAdmin && !client.portalLinked && (
                <p className="mt-3 text-xs text-slate-500">Portal invitations are sent by an admin.</p>
              )}
            </section>

            {canLink && (
              <section className={panel} aria-labelledby="link-records">
                <h2 id="link-records" className={panelTitle}>Link records</h2>
                <p className="mt-1 text-sm text-slate-500">
                  Attach an existing unlinked record to this client. Matching-email
                  records show first; search to find others. Linked records appear
                  in the tabs above and in the client&apos;s portal.
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <div>
                    <label htmlFor="link-kind" className="sr-only">Record type to link</label>
                    <select id="link-kind" className={input} value={linkKind}
                      onChange={(e) => setLinkKind(e.target.value as LinkKind)}>
                      <option value="requests">Service requests</option>
                      <option value="contracts">Contracts</option>
                      {hat.canSeeValues && <option value="quotes">Quotes</option>}
                      {hat.canSeeValues && <option value="invoices">Invoices</option>}
                      <option value="documents">Documents</option>
                      {hat.canSeeValues && <option value="agreements">Agreements</option>}
                      <option value="reviews">Reviews</option>
                    </select>
                  </div>
                  <div className="min-w-48 flex-1">
                    <label htmlFor="link-search" className="sr-only">Search unlinked records</label>
                    <input id="link-search" type="search" className={input}
                      placeholder="Search title, number, email… (blank = email match)"
                      value={linkSearch} onChange={(e) => setLinkSearch(e.target.value)} />
                  </div>
                </div>
                <RecordList
                  empty={linkSearch ? "No unlinked records match that search." : "No unlinked records match this client's email. Search above to link another record."}
                  items={linkCandidates.map((r) => ({
                    id: r.id,
                    title: r.title || r.invoice_number || r.contract_number || r.quote_number || r.tracking_id || LINK_TABLE[linkKind].label,
                    detail: [r.tracking_id, r.contract_number, r.quote_number, r.invoice_number,
                      r.requester_email ?? r.client_email ?? r.billing_email ?? r.recipient_email,
                      fmtDate(r.created_at)].filter(Boolean).join(" · "),
                    status: r.status ?? null,
                    action: (
                      <button type="button" disabled={busy} onClick={() => linkRecord(linkKind, r)}
                        className="min-h-11 shrink-0 rounded-xl bg-[#15803d] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#166534]">
                        Link
                      </button>
                    ),
                  }))}
                />
              </section>
            )}
          </div>
        </div>
      )}

      {tab === "company" && (
        <div className="grid items-start gap-6 xl:grid-cols-2">
          <section className={panel} aria-labelledby="company-profile">
            <h2 id="company-profile" className={panelTitle}>Company profile</h2>
            {company ? (
              hat.isAdmin ? (
                <form onSubmit={saveCompany} className="grid gap-x-4 sm:grid-cols-2">
                  <Field label="Company name" required>
                    <input className={input} value={companyEdit.name} onChange={(e) => setCompanyEdit({ ...companyEdit, name: e.target.value })} />
                  </Field>
                  <Field label="Industry">
                    <input className={input} value={companyEdit.industry} onChange={(e) => setCompanyEdit({ ...companyEdit, industry: e.target.value })} />
                  </Field>
                  <Field label="Website">
                    <input className={input} value={companyEdit.website} onChange={(e) => setCompanyEdit({ ...companyEdit, website: e.target.value })} />
                  </Field>
                  <Field label="Company email">
                    <input type="email" className={input} value={companyEdit.email} onChange={(e) => setCompanyEdit({ ...companyEdit, email: e.target.value })} />
                  </Field>
                  <Field label="Phone">
                    <input type="tel" className={input} value={companyEdit.phone} onChange={(e) => setCompanyEdit({ ...companyEdit, phone: e.target.value })} />
                  </Field>
                  <Field label="City">
                    <input className={input} value={companyEdit.city} onChange={(e) => setCompanyEdit({ ...companyEdit, city: e.target.value })} />
                  </Field>
                  <Field label="State">
                    <input className={input} value={companyEdit.state} onChange={(e) => setCompanyEdit({ ...companyEdit, state: e.target.value })} />
                  </Field>
                  <div className="mt-5 sm:col-span-2">
                    <button type="submit" className={btnGreenLg} disabled={busy}>Save company</button>
                  </div>
                </form>
              ) : (
                <div className="mt-3">
                  <DetailGrid rows={[
                    ["Company", companyDisplayName(company)], ["Legal name", company.legal_name],
                    ["Website", company.website], ["Email", company.email],
                    ["Phone", company.phone], ["Industry", company.industry],
                    ["Address", [company.address_line1, company.address_line2, company.city, company.state, company.postal_code].filter(Boolean).join(", ") || null],
                    ["Team members", String(team.length)],
                  ]} />
                </div>
              )
            ) : (
              <div className="mt-3 space-y-3">
                <DetailGrid rows={[
                  ["Company (CRM)", client.company], ["Contact", client.name],
                  ["Email", client.email], ["Phone", client.phone],
                  ["Portal company", profileRow?.company ?? null],
                  ["Address", profileRow ? [profileRow.address_line1, profileRow.city, profileRow.state, profileRow.postal_code].filter(Boolean).join(", ") || null : null],
                ]} />
                <p className="text-sm text-slate-500">
                  No client company record yet. Companies/teams are created by the
                  client in their portal once migration 0039 runs; until then the
                  CRM company above is the record.
                </p>
              </div>
            )}
          </section>
          <section className={panel} aria-labelledby="company-org">
            <h2 id="company-org" className={panelTitle}>Account &amp; billing identity</h2>
            <div className="mt-3">
              <DetailGrid rows={[
                ["Portal login", client.portalLinked ? (client.profileName || client.email || "Linked") : client.invited ? "Invitation pending" : "Not linked"],
                ["Portal role", client.profileRole ?? (client.portalLinked ? "client" : null)],
                ["Organization", orgRow?.name ?? null],
                ["Client since", fmtDate(client.createdAt)],
                ["Last contact", fmtDate(client.lastContactAt)],
                ["Next follow-up", fmtDate(client.nextFollowUp)],
                ["Owner", ownerName(client.ownerId)],
                ...(hat.canSeeValues
                  ? [["Estimated value", money(client.estimatedValue)] as [string, string],
                     ["Outstanding balance", money(outstanding)] as [string, string]]
                  : []),
              ]} />
            </div>
            {sameCompany.length > 0 && (
              <>
                <h3 className="mt-5 text-sm font-bold text-[#0a1f44]">Other contacts at this company</h3>
                <RecordList empty="" items={sameCompany.map((c) => ({
                  id: c.id, title: c.name,
                  detail: [c.email, c.phone, c.kind].filter(Boolean).join(" · "),
                  status: c.status, href: `/clients/${c.id}`,
                }))} />
              </>
            )}
          </section>
        </div>
      )}

      {tab === "team" && (
        <div className="grid items-start gap-6 xl:grid-cols-2">
          <section className={panel} aria-labelledby="client-team">
            <h2 id="client-team" className={panelTitle}>Client team</h2>
            {team.length ? (
              <RecordList empty="" items={team.map((m) => ({
                id: m.id,
                title: memberName(m) || memberEmail(m) || "Team member",
                detail: [memberEmail(m), memberRole(m).replaceAll("_", " "),
                  memberProfileId(m) ? "portal linked" : "invited"].filter(Boolean).join(" · "),
                status: m.status ?? "active",
              }))} />
            ) : (
              <div className="mt-2 space-y-3">
                <RecordList empty="" items={[{
                  id: "primary", title: client.profileName || client.name,
                  detail: [client.email, "primary contact",
                    client.portalLinked ? "portal linked" : client.invited ? "invited" : "no portal login"]
                    .filter(Boolean).join(" · "),
                  status: client.status,
                }, ...sameCompany.map((c) => ({
                  id: c.id, title: c.name,
                  detail: [c.email, c.kind, c.profile_id ? "portal linked" : null].filter(Boolean).join(" · "),
                  status: c.status, href: `/clients/${c.id}`,
                }))]} />
                <p className="text-sm text-slate-500">
                  {company
                    ? "No team members recorded for this company yet."
                    : "Company teams appear here once migration 0039 runs and the client creates their company in the portal. Contacts above are CRM contacts at the same company."}
                </p>
              </div>
            )}
            {invitations.length > 0 && (
              <>
                <h3 className="mt-5 text-sm font-bold text-[#0a1f44]">Portal invitations</h3>
                <RecordList empty="" items={invitations.map((i) => ({
                  id: i.id, title: i.invitee_name || i.email,
                  detail: [i.role, `sent ${fmtDate(i.created_at)}`,
                    i.expires_at ? `expires ${fmtDate(i.expires_at)}` : null].filter(Boolean).join(" · "),
                  status: i.revoked_at ? "revoked" : i.accepted_at ? "accepted"
                    : i.expires_at && new Date(i.expires_at).getTime() < Date.now() ? "expired" : "pending",
                }))} />
              </>
            )}
          </section>
          <section className={panel} aria-labelledby="invite-teammate">
            <h2 id="invite-teammate" className={panelTitle}>Invite teammate</h2>
            {hat.isAdmin ? (
              <form onSubmit={inviteTeammate}>
                <p className="mt-1 text-sm text-slate-500">
                  Sends a client-portal invitation. Teammates see only this
                  client company&apos;s records — never staff or contractor areas.
                </p>
                <Field label="Teammate name">
                  <input className={input} value={teamForm.name}
                    onChange={(e) => setTeamForm({ ...teamForm, name: e.target.value })} />
                </Field>
                <Field label="Teammate email" required>
                  <input type="email" className={input} value={teamForm.email}
                    onChange={(e) => setTeamForm({ ...teamForm, email: e.target.value })} />
                </Field>
                <button type="submit" className={`${btnGreenLg} mt-4`} disabled={busy || !teamForm.email.trim()}>
                  Invite teammate
                </button>
              </form>
            ) : (
              <p className="mt-2 text-sm text-slate-500">Teammate invitations are sent by an admin.</p>
            )}
          </section>
        </div>
      )}

      {tab === "requests" && (
        <section className={panel} aria-labelledby="client-requests">
          <h2 id="client-requests" className={panelTitle}>Service requests</h2>
          <RecordList empty="No service requests linked to this client yet. Link one from Overview, or create a new request."
            items={(data.requests ?? []).map((r) => ({
              id: r.id, title: r.title || r.tracking_id || "Service request",
              detail: [r.tracking_id, r.gov_type, fmtDate(r.created_at)].filter(Boolean).join(" · "),
              status: r.admin_status || r.status, href: `/requests/${r.id}`,
              action: unlinkBtn("requests", r),
            }))} />
        </section>
      )}

      {tab === "quotes" && (
        <section className={panel} aria-labelledby="client-quotes">
          <h2 id="client-quotes" className={panelTitle}>Quotes</h2>
          {!hat.canSeeValues ? <div className="mt-3"><DollarGate /></div> : (
            <RecordList empty="No quotes for this client yet. Create a quote from a service request."
              items={(data.quotes ?? []).map((q) => ({
                id: q.id, title: q.title || q.quote_number || "Quote",
                detail: [q.quote_number, q.valid_until ? `valid until ${fmtDate(q.valid_until)}` : null,
                  q.sent_at ? `sent ${fmtDate(q.sent_at)}` : null].filter(Boolean).join(" · "),
                status: q.status, amount: money(q.amount),
                href: q.service_request_id ? `/requests/${q.service_request_id}`
                  : q.contract_id ? `/contracts/${q.contract_id}` : "/quotes",
                action: unlinkBtn("quotes", q),
              }))} />
          )}
        </section>
      )}

      {tab === "contracts" && (
        <section className={panel} aria-labelledby="client-contracts">
          <h2 id="client-contracts" className={panelTitle}>Contracts</h2>
          <RecordList empty="No contracts linked to this client yet."
            items={(data.contracts ?? []).map((c) => ({
              id: c.id, title: c.title || c.contract_number || "Contract",
              detail: [c.contract_number, c.tracking_id,
                c.progress_percentage != null ? `${c.progress_percentage}% progress` : null,
                c.period_start ? `${fmtDate(c.period_start)} – ${fmtDate(c.period_end)}` : null]
                .filter(Boolean).join(" · "),
              status: c.status,
              amount: hat.canSeeValues && c.final_amount != null ? money(c.final_amount) : null,
              href: `/contracts/${c.id}`, action: unlinkBtn("contracts", c),
            }))} />
        </section>
      )}

      {tab === "invoices" && (
        <section className={panel} aria-labelledby="client-invoices">
          <h2 id="client-invoices" className={panelTitle}>Invoices</h2>
          {!hat.canSeeValues ? <div className="mt-3"><DollarGate /></div> : (
            <RecordList empty="No invoices for this client yet."
              items={invoices.map((i) => ({
                id: i.id, title: i.invoice_number || "Invoice",
                detail: [`total ${money(Number(i.total_cents ?? 0) / 100)}`,
                  `balance ${money(Number(i.balance_due_cents ?? 0) / 100)}`,
                  i.due_date ? `due ${fmtDate(i.due_date)}` : null,
                  i.paid_at ? `paid ${fmtDate(i.paid_at)}` : null].filter(Boolean).join(" · "),
                status: i.status, amount: money(Number(i.balance_due_cents ?? 0) / 100),
                href: "/invoices", action: unlinkBtn("invoices", i),
              }))} />
          )}
        </section>
      )}

      {tab === "documents" && (
        <section className={panel} aria-labelledby="client-documents">
          <h2 id="client-documents" className={panelTitle}>Documents</h2>
          <RecordList empty="No documents shared with this client yet."
            items={(data.documents ?? []).map((d) => ({
              id: d.id, title: d.title || "Document",
              detail: [d.doc_type, fmtDate(d.created_at),
                d.client_visible === false ? "hidden from client" : d.client_visible ? "visible to client" : null]
                .filter(Boolean).join(" · "),
              href: httpUrl(d.file_url) ?? (d.storage_path ? `/api/client-documents/${d.id}/download` : null),
              action: unlinkBtn("documents", d),
            }))} />
        </section>
      )}

      {tab === "agreements" && (
        <section className={panel} aria-labelledby="client-agreements">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="client-agreements" className={panelTitle}>Agreements (MSA / SOW)</h2>
            <Link href="/contracts/client-agreements" className="text-sm font-semibold text-[#15803d] underline">
              Manage agreements
            </Link>
          </div>
          {!hat.canSeeValues ? <div className="mt-3"><DollarGate>Agreements are visible to admin and the assigned manager only.</DollarGate></div> : (
            <RecordList empty="No MSA/SOW sent to this client yet. Send one from Client Agreements — iVIbeZ signs first, the client countersigns by signed link or portal."
              items={(data.agreements ?? []).map((a) => ({
                id: a.id, title: a.title || "Agreement",
                detail: [String(a.doc_kind ?? "").toUpperCase(), a.client_company,
                  a.sent_at ? `sent ${fmtDate(a.sent_at)}` : null,
                  a.signed_at ? `signed ${fmtDate(a.signed_at)}` : null].filter(Boolean).join(" · "),
                status: a.status, href: "/contracts/client-agreements",
                action: unlinkBtn("agreements", a),
              }))} />
          )}
        </section>
      )}

      {tab === "reviews" && (
        <section className={panel} aria-labelledby="client-reviews">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="client-reviews" className={panelTitle}>Reviews</h2>
            <Link href="/contracts/client-reviews" className="text-sm font-semibold text-[#15803d] underline">
              Manage reviews
            </Link>
          </div>
          <RecordList empty="No reviews from this client yet."
            items={(data.reviews ?? []).map((r) => ({
              id: r.id,
              title: `${"★".repeat(Math.max(0, Math.min(5, Number(r.rating ?? 0))))} ${r.display_name || r.client_company || client.company || client.name}`,
              detail: [r.comment, fmtDate(r.created_at),
                r.public_approved && r.public_consent ? "public" : "not public"].filter(Boolean).join(" · "),
              status: r.public_approved ? "approved" : "submitted",
              href: "/contracts/client-reviews", action: unlinkBtn("reviews", r),
            }))} />
          {(data.reviewRequests ?? []).length > 0 && (
            <>
              <h3 className="mt-5 text-sm font-bold text-[#0a1f44]">Review requests</h3>
              <RecordList empty="" items={(data.reviewRequests ?? []).map((r) => ({
                id: r.id, title: "Review request",
                detail: [r.recipient_email, `sent ${fmtDate(r.requested_at ?? r.created_at)}`,
                  r.submitted_at ? `submitted ${fmtDate(r.submitted_at)}` : null].filter(Boolean).join(" · "),
                status: r.status, href: "/contracts/client-reviews",
              }))} />
            </>
          )}
        </section>
      )}

      {tab === "referrals" && (
        <section className={panel} aria-labelledby="client-referrals">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="client-referrals" className={panelTitle}>Referrals</h2>
            <Link href="/referrals" className="text-sm font-semibold text-[#15803d] underline">All referrals</Link>
          </div>
          <RecordList empty="No referrals made by or for this client yet."
            items={referrals.map((r) => {
              const made = (client.crm && r.referrer_crm_contact_id === client.id) ||
                (normEmail(r.referrer_email) && normEmail(r.referrer_email) === client.email) ||
                (r.partner?.profile_id && r.partner.profile_id === client.profileId);
              return {
                id: r.id,
                title: made ? `Referred: ${r.referee_name}` : `Referred by ${r.referrer_name || r.partner?.name || "a partner"}`,
                detail: [r.referral_type, r.service_interest, fmtDate(r.created_at),
                  hat.canSeeValues && r.reward_amount != null ? `reward ${money(r.reward_amount)} (${r.reward_status ?? ""})` : null]
                  .filter(Boolean).join(" · "),
                status: r.status, href: `/referrals/${r.id}`,
              };
            })} />
        </section>
      )}

      {tab === "activity" && (
        <div className="grid items-start gap-6 xl:grid-cols-2">
          <section className={panel} aria-labelledby="client-activity">
            <h2 id="client-activity" className={panelTitle}>Activity timeline</h2>
            <RecordList empty="No activity recorded for this client yet."
              items={activity.slice(0, 60).map((a) => ({
                id: a.id, title: a.title,
                detail: [a.detail, fmtDate(a.when)].filter(Boolean).join(" · "),
                href: a.href ?? null,
              }))} />
          </section>
          <div className="space-y-6">
            <section className={panel} aria-labelledby="client-notes">
              <h2 id="client-notes" className={panelTitle}>Notes</h2>
              {client.crm ? (
                <>
                  <Field label="Add note">
                    <textarea className={input} rows={3} value={noteBody}
                      onChange={(e) => setNoteBody(e.target.value)} />
                  </Field>
                  <button type="button" className={`${btnNavy} mt-2`} disabled={busy || !noteBody.trim()} onClick={addNote}>
                    Save note
                  </button>
                  <ul className="mt-4 space-y-3">
                    {(data.notes ?? []).map((n) => (
                      <li key={n.id} className="border-l-2 border-emerald-600 pl-3 text-sm">
                        {n.body}
                        <span className="block text-xs text-slate-500">{fmtDate(n.created_at)}</span>
                      </li>
                    ))}
                  </ul>
                  {(data.notes ?? []).length === 0 && <Empty text="No notes yet." />}
                </>
              ) : <p className="mt-2 text-sm text-slate-500">Create the CRM client record (Overview) to add notes.</p>}
            </section>
            <section className={panel} aria-labelledby="client-tasks">
              <h2 id="client-tasks" className={panelTitle}>Tasks</h2>
              {client.crm ? (
                <>
                  <RecordList empty="No tasks for this client yet."
                    items={(data.tasks ?? []).map((t) => ({
                      id: t.id, title: t.title,
                      detail: [t.priority, t.due_date ? `due ${fmtDate(t.due_date)}` : null].filter(Boolean).join(" · "),
                      status: t.status,
                    }))} />
                  <div className="mt-3 flex flex-wrap gap-2">
                    <div className="min-w-48 flex-1">
                      <label htmlFor="client-task-title" className="sr-only">New task title</label>
                      <input id="client-task-title" className={input} placeholder="New task…"
                        value={taskForm.title} onChange={(e) => setTaskForm({ ...taskForm, title: e.target.value })} />
                    </div>
                    <div>
                      <label htmlFor="client-task-due" className="sr-only">Task due date</label>
                      <input id="client-task-due" type="date" className={input} value={taskForm.due_date}
                        onChange={(e) => setTaskForm({ ...taskForm, due_date: e.target.value })} />
                    </div>
                    <button type="button" className={btnNavy} disabled={busy || !taskForm.title.trim()} onClick={addTask}>
                      Add task
                    </button>
                  </div>
                </>
              ) : <p className="mt-2 text-sm text-slate-500">Create the CRM client record (Overview) to add tasks.</p>}
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
