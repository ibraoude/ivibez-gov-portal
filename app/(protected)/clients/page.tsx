"use client";

/* eslint-disable @typescript-eslint/no-explicit-any -- see client-admin-system header. */

// Client Command Center (admin/manager/employee): full-width roster
// like Contractors — KPIs, search/filter/sort, cards + clickable
// table rows, add-client and invite-client drawers, CSV export.
// Clicking a client opens /clients/[id]; all actions live inside.
// Visibility: admin all; manager assigned only (crm_contacts_visible
// owner_id scope + RLS on linked tables); employee assigned only
// and NO dollar values (invoices/quotes are not even queried);
// client/contractor/auditor/viewer no access (ClientShell allowlist
// redirects client/contractor before this mounts; the guard below
// is defense-in-depth). Admin additionally merges unlinked client
// portal profiles, pending client invitations and client companies
// (0039) so nobody with a login/invite/company is missing; before
// 0039 those sources simply contribute nothing.

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { displayName, hasRealName } from "@/lib/display-name";
import { useProfile, ErrorNote } from "@/app/components/backoffice/shared";
import { Avatar } from "@/app/components/backoffice/profile-photo";
import {
  Hero, Kpi, Tabs, Notice, ProgressBar, downloadCsv, pageWrap, panel,
  panelTitle, btnGreenLg, btnOutline, chip, input, Field, Empty, money,
  fmtDate, useDialog, supabase, clientStaffHat, crmToClient, clientHealth,
  inviteClientLogin, loadClientCompanies, loadClientTeamMembers,
  companyDisplayName, memberEmail, memberProfileId, normEmail, StatusPill,
  type ClientRecord, type Row,
} from "@/app/components/backoffice/client-admin-system";

type Filter = "all" | "active" | "attention" | "portal" | "noportal" | "leads" | "inactive";
type Sort = "name" | "recent" | "health" | "outstanding";

const sb: any = supabase;
const emptyForm = {
  name: "", company: "", email: "", phone: "", service_interest: "",
  source: "manual", owner_id: "", invite: false,
};

type Agg = { contracts: number; activeContracts: number; requests: number; openRequests: number; outstanding: number; overdue: number };

export default function ClientsPage() {
  const router = useRouter();
  const { profile, loading } = useProfile();
  const hat = clientStaffHat(profile);
  const [clients, setClients] = useState<ClientRecord[]>([]);
  const [agg, setAgg] = useState<Record<string, Agg>>({});
  const [owners, setOwners] = useState<{ id: string; name: string }[]>([]);
  const [companyReady, setCompanyReady] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [status, setStatus] = useState("all");
  const [owner, setOwner] = useState("all");
  const [sort, setSort] = useState<Sort>("name");
  const [view, setView] = useState<"cards" | "table">("cards");
  const [addOpen, setAddOpen] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [busy, setBusy] = useState(false);
  const dialogRef = useDialog(addOpen, () => setAddOpen(false));

  const load = useCallback(async () => {
    if (!profile || !hat.allowed) return;
    const [crmRes, dirRes] = await Promise.all([
      sb.from("crm_contacts_visible").select("*").order("name"),
      sb.from("profiles_directory")
        .select("id,org_id,full_name,first_name,last_name,role,avatar_url").limit(500),
    ]);
    if (crmRes.error) { setError(crmRes.error.message); return; }
    setError("");
    let crmRows: Row[] = crmRes.data ?? [];
    // Admin/manager wearing the employee hat: assigned rows only.
    if (profile.employeeView) crmRows = crmRows.filter((c) => c.owner_id === profile.id);
    const directory: Row[] = dirRes.error ? [] : (dirRes.data ?? []);
    const dirById = new Map(directory.map((d) => [d.id, d]));
    setOwners(directory
      .filter((d) => ["owner", "admin", "manager", "member"].includes(d.role ?? ""))
      .map((d) => ({ id: d.id, name: hasRealName(d) ? displayName(d) : "Team member" }))
      .sort((a, b) => a.name.localeCompare(b.name)));

    const records = new Map<string, ClientRecord>();
    for (const c of crmRows) {
      const rec = crmToClient(c);
      const linked = rec.profileId ? dirById.get(rec.profileId) : null;
      if (linked) {
        rec.profileName = hasRealName(linked) ? displayName(linked) : null;
        rec.profileRole = linked.role ?? null;
      }
      records.set(rec.id, rec);
    }
    const byEmail = new Map<string, ClientRecord>();
    const byProfile = new Map<string, ClientRecord>();
    for (const rec of records.values()) {
      if (rec.email) byEmail.set(rec.email, rec);
      if (rec.profileId) byProfile.set(rec.profileId, rec);
    }

    // Client companies (0039): attach to the matching CRM client by
    // owner/team email; admin also gets company-only records.
    // Manager/member only ever see a company through an assigned
    // CRM contact — never a standalone company list.
    const [companies, teamMembers] = await Promise.all([
      loadClientCompanies(), loadClientTeamMembers(),
    ]);
    setCompanyReady(companies.length > 0 || teamMembers.length > 0);
    const teamByCompany = new Map<string, Row[]>();
    for (const m of teamMembers) {
      const cid = m.company_id ?? m.client_company_id;
      if (!cid) continue;
      teamByCompany.set(cid, [...(teamByCompany.get(cid) ?? []), m]);
    }
    for (const co of companies) {
      const members = teamByCompany.get(co.id) ?? [];
      const ownerId = co.principal_profile_id ?? co.owner_id ?? co.profile_id ?? null;
      const match =
        (co.crm_contact_id ? records.get(co.crm_contact_id) : undefined) ??
        (ownerId ? byProfile.get(ownerId) : undefined) ??
        members.map((m) => {
          const pid = memberProfileId(m);
          const em = memberEmail(m);
          return (pid ? byProfile.get(pid) : undefined) ?? (em ? byEmail.get(em) : undefined);
        }).find(Boolean) ??
        (normEmail(co.email) ? byEmail.get(normEmail(co.email)!) : undefined);
      if (match) {
        match.companyId = co.id;
        match.companyName = companyDisplayName(co);
        if (!match.company) match.company = match.companyName;
        if (members.some((m) => memberProfileId(m))) match.portalLinked = true;
      } else if (hat.isAdmin) {
        const rec: ClientRecord = {
          id: co.id, source: "company", crm: null,
          profileId: ownerId, profileName: null, profileRole: "client",
          companyId: co.id, companyName: companyDisplayName(co),
          name: companyDisplayName(co) || "Client company",
          company: companyDisplayName(co),
          email: normEmail(co.email ?? co.billing_email ?? co.contact_email),
          phone: co.phone ?? null, kind: "client", status: co.status ?? "active",
          ownerId: null, orgId: co.org_id ?? null,
          createdAt: co.created_at ?? null, lastContactAt: null,
          nextFollowUp: null, serviceInterest: co.industry ?? null,
          estimatedValue: null,
          portalLinked: Boolean(ownerId || members.some((m) => memberProfileId(m))),
          invited: members.some((m) => !memberProfileId(m)),
        };
        records.set(rec.id, rec);
        if (rec.email) byEmail.set(rec.email, rec);
        if (rec.profileId) byProfile.set(rec.profileId, rec);
      }
    }

    if (hat.isAdmin) {
      // Unlinked client portal profiles + pending client invitations
      // (admin only: no assignment field exists to scope these to a
      // manager/employee, so they never merge for them).
      const [profRes, invRes] = await Promise.all([
        sb.from("profiles")
          .select("id,email,role,org_id,full_name,first_name,last_name,company,phone,created_at")
          .eq("role", "client").limit(500),
        sb.from("invitations")
          .select("id,email,invitee_name,role,org_id,created_at,expires_at,accepted_at,revoked_at")
          .eq("role", "client").is("accepted_at", null).is("revoked_at", null)
          .order("created_at", { ascending: false }).limit(200),
      ]);
      const clientProfiles: Row[] = !profRes.error && profRes.data?.length
        ? profRes.data
        : directory.filter((d) => d.role === "client");
      for (const p of clientProfiles) {
        const email = normEmail(p.email);
        const match = byProfile.get(p.id) ?? (email ? byEmail.get(email) : undefined);
        if (match) {
          match.profileId = match.profileId ?? p.id;
          match.profileRole = "client";
          match.portalLinked = true;
          if (!match.email && email) match.email = email;
          if (!match.company && p.company) match.company = p.company;
          if (!match.phone && p.phone) match.phone = p.phone;
          continue;
        }
        const rec: ClientRecord = {
          id: p.id, source: "profile", crm: null, profileId: p.id,
          profileName: hasRealName(p) ? displayName(p) : null, profileRole: "client",
          companyId: null, companyName: null,
          name: hasRealName(p) ? displayName(p) : (p.company || email || "Client"),
          company: p.company ?? null, email, phone: p.phone ?? null,
          kind: "client", status: "active", ownerId: null,
          orgId: p.org_id ?? null, createdAt: p.created_at ?? null,
          lastContactAt: null, nextFollowUp: null, serviceInterest: null,
          estimatedValue: null, portalLinked: true, invited: false,
        };
        records.set(rec.id, rec);
        if (email) byEmail.set(email, rec);
        byProfile.set(p.id, rec);
      }
      for (const inv of (invRes.error ? [] : invRes.data ?? [])) {
        if (inv.expires_at && new Date(inv.expires_at).getTime() < Date.now()) continue;
        const email = normEmail(inv.email);
        const match = email ? byEmail.get(email) : undefined;
        if (match) { if (!match.portalLinked) match.invited = true; continue; }
        const rec: ClientRecord = {
          id: inv.id, source: "invitation", crm: null, profileId: null,
          profileName: null, profileRole: "client",
          companyId: null, companyName: null,
          name: inv.invitee_name || email || "Invited client",
          company: null, email, phone: null, kind: "client", status: "invited",
          ownerId: null, orgId: inv.org_id ?? null,
          createdAt: inv.created_at ?? null, lastContactAt: null,
          nextFollowUp: null, serviceInterest: null, estimatedValue: null,
          portalLinked: false, invited: true,
        };
        records.set(rec.id, rec);
        if (email) byEmail.set(email, rec);
      }
    }

    const all = [...records.values()];
    setClients(all);

    // Rollups. Contracts/requests via the masked views (employee
    // amounts are NULL there); invoices only when dollars allowed.
    const [contractsRes, requestsRes, invoicesRes] = await Promise.all([
      sb.from("contracts_visible")
        .select("id,status,crm_contact_id,source_crm_contact_id,client_id,client_email,owner_id")
        .order("created_at", { ascending: false }).limit(1000),
      sb.from("service_requests_visible")
        .select("id,status,admin_status,crm_contact_id,client_id,requester_email,assigned_to")
        .order("created_at", { ascending: false }).limit(1000),
      hat.canSeeValues
        ? sb.from("invoices")
            .select("id,status,crm_contact_id,client_profile_id,billing_email,balance_due_cents,due_date,assigned_to")
            .order("created_at", { ascending: false }).limit(1000)
        : Promise.resolve({ data: [], error: null }),
    ]);
    const nextAgg: Record<string, Agg> = {};
    const blank = (): Agg => ({ contracts: 0, activeContracts: 0, requests: 0, openRequests: 0, outstanding: 0, overdue: 0 });
    const findRec = (crmId: any, profileId: any, email: any) =>
      (crmId ? records.get(crmId) : undefined) ??
      (profileId ? byProfile.get(profileId) : undefined) ??
      (normEmail(email) ? byEmail.get(normEmail(email)!) : undefined);
    for (const c of contractsRes.error ? [] : contractsRes.data ?? []) {
      if (profile.employeeView && c.owner_id !== profile.id) continue;
      const rec = findRec(c.crm_contact_id ?? c.source_crm_contact_id, c.client_id, c.client_email);
      if (!rec) continue;
      const a = (nextAgg[rec.id] ??= blank());
      a.contracts++;
      if (["active", "in_progress", "awarded"].includes(String(c.status ?? "").toLowerCase())) a.activeContracts++;
    }
    for (const r of requestsRes.error ? [] : requestsRes.data ?? []) {
      if (profile.employeeView && r.assigned_to !== profile.id) continue;
      const rec = findRec(r.crm_contact_id, r.client_id, r.requester_email);
      if (!rec) continue;
      const a = (nextAgg[rec.id] ??= blank());
      a.requests++;
      if (!/complet|closed|cancel|done/.test(`${r.status ?? ""} ${r.admin_status ?? ""}`.toLowerCase())) a.openRequests++;
    }
    for (const inv of invoicesRes.error ? [] : invoicesRes.data ?? []) {
      const rec = findRec(inv.crm_contact_id, inv.client_profile_id, inv.billing_email);
      if (!rec) continue;
      const a = (nextAgg[rec.id] ??= blank());
      if (["sent", "viewed", "partially_paid", "overdue"].includes(inv.status)) {
        a.outstanding += Number(inv.balance_due_cents ?? 0) / 100;
      }
      if (inv.status === "overdue" ||
          (["sent", "viewed", "partially_paid"].includes(inv.status) && inv.due_date &&
           new Date(`${inv.due_date}T12:00:00`).getTime() < Date.now())) a.overdue++;
    }
    setAgg(nextAgg);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.id, profile?.role, profile?.employeeView, hat.isAdmin, hat.canSeeValues]);

  useEffect(() => { if (profile && hat.allowed) load(); }, [profile, hat.allowed, load]);

  const enriched = useMemo(() => clients.map((c) => {
    const a = agg[c.id] ?? { contracts: 0, activeContracts: 0, requests: 0, openRequests: 0, outstanding: 0, overdue: 0 };
    return { c, a, h: clientHealth(c, { overdueInvoices: a.overdue, openRequests: a.openRequests }) };
  }), [clients, agg]);

  const statuses = useMemo(() =>
    [...new Set(clients.map((c) => c.status).filter(Boolean))].sort(), [clients]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const rows = enriched.filter(({ c, h }) => {
      if (filter === "all" && c.kind === "lead") return false;
      if (filter === "leads" && c.kind !== "lead") return false;
      if (filter === "active" && !["active", "won"].includes(c.status)) return false;
      if (filter === "inactive" && !["inactive", "lost"].includes(c.status)) return false;
      if (filter === "attention" && h.alerts.length === 0) return false;
      if (filter === "portal" && !c.portalLinked) return false;
      if (filter === "noportal" && c.portalLinked) return false;
      if (status !== "all" && c.status !== status) return false;
      if (owner !== "all" && (owner === "unassigned" ? c.ownerId : c.ownerId !== owner)) return false;
      if (!q) return true;
      return [c.name, c.company, c.companyName, c.email, c.phone, c.status, c.kind, c.serviceInterest, c.profileName]
        .some((v) => v?.toLowerCase().includes(q));
    });
    return [...rows].sort((x, y) =>
      sort === "health" ? x.h.score - y.h.score
      : sort === "outstanding" ? y.a.outstanding - x.a.outstanding
      : sort === "recent" ? String(y.c.createdAt ?? "").localeCompare(String(x.c.createdAt ?? ""))
      : x.c.name.localeCompare(y.c.name));
  }, [enriched, search, filter, status, owner, sort]);

  const clientRows = enriched.filter(({ c }) => c.kind !== "lead");
  const attention = clientRows.filter(({ h }) => h.alerts.length > 0);
  const totalOutstanding = clientRows.reduce((s, e) => s + e.a.outstanding, 0);
  const ownerName = (id: string | null) =>
    !id ? "Unassigned" : id === profile?.id ? `${profile.displayName} (you)`
    : owners.find((o) => o.id === id)?.name ?? "Team member";

  async function addClient(e: React.FormEvent) {
    e.preventDefault();
    if (!profile?.org_id || busy) { if (!profile?.org_id) setError("Your account has no organization yet."); return; }
    setBusy(true); setError(""); setNotice("");
    const email = form.email.trim().toLowerCase() || null;
    const { data, error: err } = await sb.from("crm_contacts_visible").insert({
      org_id: profile.org_id, name: form.name.trim(),
      company: form.company.trim() || null, email,
      phone: form.phone.trim() || null, kind: "client", source: form.source,
      service_interest: form.service_interest.trim() || null,
      status: "active",
      owner_id: hat.isAdmin && form.owner_id ? form.owner_id : profile.id,
      created_by: profile.id,
    }).select("id").single();
    if (err) { setBusy(false); setError(err.message); return; }
    let inviteNote = "";
    if (form.invite && email && hat.isAdmin) {
      try {
        const { emailStatus } = await inviteClientLogin({
          email, name: form.name.trim(), orgId: profile.org_id,
        });
        inviteNote = emailStatus === "sent"
          ? " Portal invitation emailed — they claim their records when they sign up."
          : " Invitation created but the email was not sent — check Email Log, then resend from Invitations.";
      } catch (invErr) {
        inviteNote = ` Client saved, but the invitation failed: ${invErr instanceof Error ? invErr.message : "unknown error"}`;
      }
    }
    setBusy(false);
    setForm(emptyForm); setAddOpen(false);
    setNotice(`Client added.${inviteNote}`);
    await load();
    if (data?.id) router.push(`/clients/${data.id}`);
  }

  function exportCsv() {
    downloadCsv("ivibez-clients.csv", [
      ["Name", "Company", "Email", "Phone", "Type", "Status", "Owner",
       "Portal linked", "Health %", "Active contracts", "Open requests",
       "Outstanding", "Next follow-up", "Alerts"],
      ...shown.map(({ c, a, h }) => [
        c.name, c.company || c.companyName, c.email, c.phone, c.kind, c.status,
        ownerName(c.ownerId), c.portalLinked ? "yes" : c.invited ? "invited" : "no",
        h.score, a.activeContracts, a.openRequests,
        hat.canSeeValues ? a.outstanding.toFixed(2) : "",
        c.nextFollowUp, h.alerts.join("; "),
      ]),
    ]);
  }

  if (loading) return <p className="p-8 text-slate-500" role="status">Loading clients…</p>;
  if (!hat.allowed) {
    return (
      <div className={pageWrap}>
        <Hero eyebrow="Clients" title="Staff only"
          sub="Only owners, admins, managers and employees can open the Clients command center. Clients: see your Client Portal. Contractors: see your Contractor Portal." />
      </div>
    );
  }

  return (
    <div className={pageWrap}>
      <Hero
        eyebrow="People · Client relationships"
        title={hat.isAdmin ? "Client Command Center" : "Assigned Clients"}
        sub={hat.isAdmin
          ? "Every client, company, portal login, request, quote, contract, invoice, document, agreement, review and referral — one full-width workspace. Click any client to open their profile; all actions live inside."
          : hat.isManagerOnly
            ? "Clients assigned to you, with their requests, quotes, contracts, invoices and documents. Click a client to open their profile."
            : "Clients assigned to you. Dollar values are admin/manager only. Click a client to open their profile."}
        actions={<>
          <Link href="/crm" className={btnOutline}>CRM pipeline</Link>
          <button type="button" className={btnOutline} onClick={exportCsv} disabled={!shown.length}>
            Export CSV
          </button>
          <button type="button" className={btnGreenLg} onClick={() => setAddOpen(true)}>
            + Add / invite client
          </button>
        </>}
      />

      <ErrorNote error={error} />
      {notice && <Notice kind="success">{notice}</Notice>}
      {!companyReady && (
        <Notice kind="info">
          Client companies/teams appear here once migration 0039 runs; until then
          clients are tracked by CRM contact + portal login.
        </Notice>
      )}

      <div className="grid grid-cols-2 gap-4 xl:grid-cols-5">
        <Kpi label={hat.isAdmin ? "Clients" : "Assigned clients"} tone="green"
          value={clientRows.length}
          hint={`${clientRows.filter(({ c }) => c.status === "active").length} active · ${clientRows.filter(({ c }) => c.invited && !c.portalLinked).length} invite pending`} />
        <Kpi label="Needs attention" tone={attention.length ? "red" : "green"}
          value={attention.length}
          hint="No email/portal, unassigned, overdue invoice or follow-up" />
        <Kpi label="Portal linked"
          value={clientRows.filter(({ c }) => c.portalLinked).length}
          hint="Can sign in and see their own records" />
        <Kpi label="Active work"
          value={clientRows.reduce((s, e) => s + e.a.activeContracts + e.a.openRequests, 0)}
          hint="Active contracts + open requests" />
        <Kpi label="Outstanding" tone="navy"
          value={hat.canSeeValues ? money(totalOutstanding) : "—"}
          hint={hat.canSeeValues ? "Unpaid invoice balances" : "Admin/manager only"} />
      </div>

      {attention.length > 0 && (
        <section className={panel} aria-labelledby="client-alerts">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="client-alerts" className={panelTitle}>Needs attention</h2>
            <button type="button" className="text-sm font-semibold text-[#15803d] underline"
              onClick={() => setFilter("attention")}>Show only these</button>
          </div>
          <ul className="mt-3 grid gap-2 md:grid-cols-2 2xl:grid-cols-3">
            {attention.slice(0, 9).map(({ c, h }) => (
              <li key={c.id}>
                <Link href={`/clients/${c.id}`}
                  className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-red-100 bg-red-50 px-3 py-2 text-sm transition hover:border-red-300 focus-visible:outline-2 focus-visible:outline-emerald-700">
                  <span className="font-semibold text-[#0a1f44]">{c.company || c.name}</span>
                  <span className="text-red-800">{h.alerts.join(" · ")}</span>
                </Link>
              </li>
            ))}
          </ul>
          {attention.length > 9 && (
            <p className="mt-2 text-xs text-slate-500">+{attention.length - 9} more — use the Needs attention filter.</p>
          )}
        </section>
      )}

      <section className={panel} aria-labelledby="clients-heading">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="clients-heading" className={panelTitle}>
            {hat.isAdmin ? "Client roster" : "Assigned clients"}
            <span className="ml-2 text-sm font-medium text-slate-500">{shown.length} shown</span>
          </h2>
          <Tabs label="Roster view" active={view} onChange={(k) => setView(k as "cards" | "table")}
            tabs={[{ key: "cards", label: "Cards" }, { key: "table", label: "Table" }]} />
        </div>

        <div className="mt-4 flex flex-wrap items-end gap-3">
          <div className="min-w-56 flex-1">
            <label htmlFor="client-search" className="sr-only">Search clients</label>
            <input id="client-search" type="search" className={input}
              placeholder="Search name, company, email, phone, service…"
              value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <div>
            <label htmlFor="client-status" className="sr-only">Filter by status</label>
            <select id="client-status" className={input} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="all">All statuses</option>
              {statuses.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
          {hat.isAdmin && (
            <div>
              <label htmlFor="client-owner" className="sr-only">Filter by owner</label>
              <select id="client-owner" className={input} value={owner} onChange={(e) => setOwner(e.target.value)}>
                <option value="all">All owners</option>
                <option value="unassigned">Unassigned</option>
                {owners.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </select>
            </div>
          )}
          <div>
            <label htmlFor="client-sort" className="sr-only">Sort clients</label>
            <select id="client-sort" className={input} value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
              <option value="name">Sort: name</option>
              <option value="recent">Sort: newest</option>
              <option value="health">Sort: least complete</option>
              {hat.canSeeValues && <option value="outstanding">Sort: most outstanding</option>}
            </select>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Filter clients">
          {([
            ["all", "All clients"], ["active", "Active"],
            ["attention", `Needs attention${attention.length ? ` (${attention.length})` : ""}`],
            ["portal", "Portal linked"], ["noportal", "No portal"],
            ["leads", "Leads"], ["inactive", "Inactive / lost"],
          ] as [Filter, string][]).map(([key, text]) => (
            <button key={key} type="button" aria-pressed={filter === key}
              onClick={() => setFilter(key)}
              className={`${chip} ${filter === key
                ? "border-[#0a1f44] bg-[#0a1f44] font-semibold text-white"
                : "border-slate-400 bg-white text-slate-700 hover:border-[#0a1f44]"}`}>
              {text}
            </button>
          ))}
        </div>

        {shown.length === 0 ? (
          <Empty text={clients.length
            ? "No clients match this search/filter."
            : hat.isAdmin
              ? "No clients yet. Add the first client, or invite them to the portal."
              : "No clients assigned to you yet. An admin assigns clients in CRM / Clients."} />
        ) : view === "cards" ? (
          <ul className="mt-5 grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
            {shown.map(({ c, a, h }) => (
              <li key={c.id}>
                <Link href={`/clients/${c.id}`} aria-label={`Open ${c.company || c.name} profile`}
                  className="group block h-full rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition hover:-translate-y-0.5 hover:border-emerald-600 hover:shadow-md focus-visible:outline-2 focus-visible:outline-emerald-700">
                  <span className="flex items-start gap-4">
                    <Avatar name={c.company || c.name} photo={null} sizeClass="h-14 w-14 text-lg" />
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-base font-bold text-[#0a1f44] group-hover:underline">
                        {c.company || c.name}
                      </span>
                      <span className="block break-words text-sm text-slate-500">
                        {[c.company ? c.name : null, c.email, c.phone].filter(Boolean).join(" · ") || "—"}
                      </span>
                      <span className="mt-1.5 flex flex-wrap gap-1.5">
                        <StatusPill text={c.status} />
                        <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${c.portalLinked ? "bg-emerald-100 text-emerald-900" : "bg-slate-100 text-slate-600"}`}>
                          {c.portalLinked ? "Portal linked" : c.invited ? "Invite pending" : "No portal login"}
                        </span>
                        {c.companyId && (
                          <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-900">Company team</span>
                        )}
                        {c.kind === "lead" && <StatusPill text="lead" />}
                      </span>
                    </span>
                  </span>
                  <span className="mt-4 block"><ProgressBar value={h.score} label="Relationship complete" /></span>
                  <span className="mt-3 grid grid-cols-3 gap-2 border-t border-slate-100 pt-3 text-center">
                    <span><span className="block text-base font-bold text-[#0a1f44]">{a.activeContracts}</span>
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Contracts</span></span>
                    <span><span className="block text-base font-bold text-[#0a1f44]">{a.openRequests}</span>
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Open requests</span></span>
                    <span><span className="block text-base font-bold text-[#0a1f44]">{hat.canSeeValues ? money(a.outstanding) : "—"}</span>
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Outstanding</span></span>
                  </span>
                  <span className="mt-2 block text-xs text-slate-500">
                    Owner: {ownerName(c.ownerId)}
                    {c.nextFollowUp ? ` · Follow-up ${fmtDate(c.nextFollowUp)}` : ""}
                    {c.serviceInterest ? ` · ${c.serviceInterest}` : ""}
                  </span>
                  <span className={`mt-3 block rounded-xl px-3 py-2 text-sm font-medium ${h.alerts.length ? "bg-red-50 text-red-800" : "bg-emerald-50 text-emerald-900"}`}>
                    {h.alerts.length ? `Next: ${h.nextAction} — ${h.alerts.join(" · ")}` : "✓ Relationship complete"}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <div tabIndex={0} role="region" aria-label="Scrollable clients table"
            className="mt-5 overflow-x-auto rounded-2xl border border-slate-200">
            <table className="w-full min-w-[900px] text-left text-sm">
              <caption className="sr-only">Clients</caption>
              <thead>
                <tr className="border-b bg-[#0a1f44] text-xs uppercase tracking-wide text-white">
                  <th scope="col" className="px-4 py-3">Client</th>
                  <th scope="col" className="px-4 py-3">Owner</th>
                  <th scope="col" className="px-4 py-3">Health</th>
                  <th scope="col" className="px-4 py-3">Portal</th>
                  <th scope="col" className="px-4 py-3">Work</th>
                  <th scope="col" className="px-4 py-3">Outstanding</th>
                  <th scope="col" className="px-4 py-3">Follow-up</th>
                  <th scope="col" className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody>
                {shown.map(({ c, a, h }) => (
                  <tr key={c.id} onClick={() => router.push(`/clients/${c.id}`)}
                    className="cursor-pointer border-b transition hover:bg-emerald-50/60">
                    <td className="px-4 py-3">
                      <Link href={`/clients/${c.id}`}
                        className="inline-flex min-h-11 items-center font-semibold text-[#0a1f44] underline">
                        {c.company || c.name}
                      </Link>
                      <span className="block text-xs text-slate-500">
                        {[c.company ? c.name : null, c.email, c.phone].filter(Boolean).join(" · ")}
                      </span>
                    </td>
                    <td className="px-4 py-3">{ownerName(c.ownerId)}</td>
                    <td className="min-w-32 px-4 py-3"><ProgressBar value={h.score} label="Complete" /></td>
                    <td className="px-4 py-3">{c.portalLinked ? "Linked ✓" : c.invited ? "Invited" : "—"}</td>
                    <td className="px-4 py-3">{a.activeContracts} contracts · {a.openRequests} open</td>
                    <td className="px-4 py-3 font-semibold">{hat.canSeeValues ? money(a.outstanding) : "—"}</td>
                    <td className="px-4 py-3">{fmtDate(c.nextFollowUp)}</td>
                    <td className="px-4 py-3"><StatusPill text={c.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {addOpen && (
        <div className="fixed inset-0 z-50 flex items-end bg-black/50 sm:items-center sm:justify-center"
          role="presentation" onClick={() => setAddOpen(false)}>
          <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true"
            aria-labelledby="add-client-title"
            className="max-h-[92dvh] w-full overflow-y-auto rounded-t-3xl bg-white p-5 shadow-2xl sm:max-w-2xl sm:rounded-3xl sm:p-7"
            onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="add-client-title" className="text-xl font-bold text-[#0a1f44]">Add client</h2>
                <p className="mt-1 text-sm text-slate-500">
                  Creates the CRM client record{hat.isAdmin ? " and, if checked, emails a portal invitation (role: client). They claim requests, quotes, contracts, invoices and documents shared with that email when they sign up." : ". Portal invitations are sent by an admin from the client profile."}
                </p>
              </div>
              <button type="button" aria-label="Close add client"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-300 text-xl"
                onClick={() => setAddOpen(false)}>×</button>
            </div>
            <form onSubmit={addClient} className="mt-2 grid gap-x-4 sm:grid-cols-2">
              <Field label="Contact name" required>
                <input className={input} autoComplete="name" value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </Field>
              <Field label="Company">
                <input className={input} autoComplete="organization" value={form.company}
                  onChange={(e) => setForm({ ...form, company: e.target.value })} />
              </Field>
              <Field label="Email" hint="Used for quotes, invoices, signed links and the portal invitation.">
                <input type="email" className={input} autoComplete="email" value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })} />
              </Field>
              <Field label="Phone">
                <input type="tel" className={input} autoComplete="tel" value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })} />
              </Field>
              <Field label="Service interest">
                <input className={input} placeholder="Janitorial, facility, paper, shredding…" value={form.service_interest}
                  onChange={(e) => setForm({ ...form, service_interest: e.target.value })} />
              </Field>
              <Field label="Source">
                <select className={input} value={form.source}
                  onChange={(e) => setForm({ ...form, source: e.target.value })}>
                  {["manual", "website", "referral", "outreach", "phone", "event", "other"].map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </Field>
              {hat.isAdmin && (
                <Field label="Owner (assignee)">
                  <select className={input} value={form.owner_id}
                    onChange={(e) => setForm({ ...form, owner_id: e.target.value })}>
                    <option value="">Me ({profile?.displayName})</option>
                    {owners.filter((o) => o.id !== profile?.id).map((o) => (
                      <option key={o.id} value={o.id}>{o.name}</option>
                    ))}
                  </select>
                </Field>
              )}
              {hat.isAdmin && (
                <label className="mt-6 flex min-h-11 items-center gap-2 text-sm font-medium text-[#0a1f44]">
                  <input type="checkbox" checked={form.invite}
                    onChange={(e) => setForm({ ...form, invite: e.target.checked })} />
                  Email portal invitation now
                </label>
              )}
              <div className="mt-5 flex flex-wrap gap-2 sm:col-span-2">
                <button type="submit" className={btnGreenLg} disabled={busy || !form.name.trim()}>
                  {busy ? "Adding…" : "Add client"}
                </button>
                <button type="button" className={btnOutline} onClick={() => setAddOpen(false)}>Cancel</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
