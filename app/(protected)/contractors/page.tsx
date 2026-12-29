"use client";

// Contractor Command Center (admin/manager): full-width roster with
// compliance health, onboarding readiness, work + payout rollups,
// search/filters/sort, card + table views, add-contractor drawer and
// CSV export. Clicking a contractor opens the full profile workspace
// (/contractors/[id]) — no side buttons, actions live inside.
// Visibility: admin all, manager per RLS, employee no dollars/counts
// (values hidden here; RLS/views enforce server-side).

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { displayName, hasRealName, type NameLike } from "@/lib/display-name";
import {
  supabase, useProfile, input, Field, Empty, ErrorNote, money, fmtDate, useDialog,
} from "@/app/components/backoffice/shared";
import { Avatar } from "@/app/components/backoffice/profile-photo";
import {
  Hero, Kpi, Tabs, Notice, ExpiryPill, ReadinessRing, ProgressBar,
  readiness, complianceAlerts, payoutTotals, downloadCsv,
  pageWrap, panel, panelTitle, btnNavy, btnGreenLg, btnOutline, chip,
  type ContractorRow, type DocRow, type AssignmentRow,
} from "@/app/components/backoffice/contractor-system";

type Filter = "all" | "active" | "onboarding" | "attention" | "inactive";
type Sort = "name" | "readiness" | "expiry" | "owed";

const emptyForm = {
  company_name: "", contact_name: "", email: "", phone: "", trade: "",
  service_area: "", payout_method: "", notes: "",
};

export default function ContractorsPage() {
  const router = useRouter();
  const { profile, loading } = useProfile();
  const [contractors, setContractors] = useState<ContractorRow[]>([]);
  const [docs, setDocs] = useState<DocRow[]>([]);
  const [assignments, setAssignments] = useState<AssignmentRow[]>([]);
  const [profileNames, setProfileNames] = useState<Record<string, NameLike>>({});
  const [pendingApps, setPendingApps] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [trade, setTrade] = useState("all");
  const [sort, setSort] = useState<Sort>("name");
  const [view, setView] = useState<"cards" | "table">("cards");
  const [addOpen, setAddOpen] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [busy, setBusy] = useState(false);
  const dialogRef = useDialog(addOpen, () => setAddOpen(false));

  const load = useCallback(async () => {
    const [c, d, a, apps] = await Promise.all([
      supabase.from("contractors").select("*").order("company_name"),
      supabase.from("contractor_documents")
        .select("id,contractor_id,doc_type,title,expiry_date,file_url,status,review_status,created_at")
        .order("expiry_date", { ascending: true, nullsFirst: false }),
      supabase.from("contractor_assignments").select("*").order("created_at", { ascending: false }),
      supabase.from("contractor_applications").select("id", { count: "exact", head: true }).eq("status", "pending"),
    ]);
    if (c.error) { setError(c.error.message); return; }
    setError("");
    setContractors((c.data ?? []) as ContractorRow[]);
    if (!d.error) setDocs((d.data ?? []) as DocRow[]);
    if (!a.error) setAssignments((a.data ?? []) as AssignmentRow[]);
    if (!apps.error) setPendingApps(apps.count ?? 0);
    const ids = (c.data ?? []).map((r: ContractorRow) => r.profile_id)
      .filter((id: string | null): id is string => Boolean(id));
    if (ids.length) {
      const { data: nameRows } = await supabase.from("profiles_directory")
        .select("id, first_name, last_name, full_name").in("id", ids);
      const names: Record<string, NameLike> = {};
      (nameRows ?? []).forEach((r: { id: string } & NonNullable<NameLike>) => { names[r.id] = r; });
      setProfileNames(names);
    }
  }, []);

  useEffect(() => { if (profile) load(); }, [profile, load]);

  const contactName = useCallback((c: ContractorRow) => {
    const linked = c.profile_id ? profileNames[c.profile_id] : null;
    return hasRealName(linked) ? displayName(linked) : (c.contact_name ?? "");
  }, [profileNames]);

  const enriched = useMemo(() => contractors.map((c) => {
    const cDocs = docs.filter((d) => d.contractor_id === c.id);
    const cAssign = assignments.filter((a) => a.contractor_id === c.id);
    const r = readiness(c, cDocs);
    return { c, docs: cDocs, assignments: cAssign, r, alerts: complianceAlerts(c, cDocs), totals: payoutTotals(cAssign) };
  }), [contractors, docs, assignments]);

  const trades = useMemo(() =>
    [...new Set(contractors.map((c) => c.trade).filter(Boolean) as string[])].sort(),
  [contractors]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const rows = enriched.filter(({ c, alerts }) => {
      if (filter === "active" && c.status !== "active") return false;
      if (filter === "onboarding" && c.status !== "onboarding") return false;
      if (filter === "inactive" && !["inactive", "suspended"].includes(c.status)) return false;
      if (filter === "attention" && alerts.length === 0) return false;
      if (trade !== "all" && c.trade !== trade) return false;
      if (!q) return true;
      return [c.company_name, contactName(c), c.email, c.phone, c.trade, c.service_area, c.status]
        .some((v) => v?.toLowerCase().includes(q));
    });
    const expiryKey = (c: ContractorRow) =>
      Math.min(...[c.insurance_expiry, c.license_expiry]
        .map((d) => (d ? new Date(d).getTime() : Infinity)));
    return [...rows].sort((x, y) =>
      sort === "readiness" ? x.r.score - y.r.score
      : sort === "expiry" ? expiryKey(x.c) - expiryKey(y.c)
      : sort === "owed" ? y.totals.owed - x.totals.owed
      : x.c.company_name.localeCompare(y.c.company_name));
  }, [enriched, search, filter, trade, sort, contactName]);

  const canValues = Boolean(profile?.canSeeValues);
  const attention = enriched.filter((e) => e.alerts.length > 0);
  const pendingDocCount = docs.filter((d) => (d.review_status ?? "pending") === "pending" && d.status !== "rejected").length;
  const totalOwed = enriched.reduce((s, e) => s + e.totals.owed, 0);
  const activeWork = enriched.reduce((s, e) => s + e.totals.active, 0);

  async function addContractor(e: React.FormEvent) {
    e.preventDefault();
    if (!profile?.org_id || busy) { if (!profile?.org_id) setError("Your account has no organization yet."); return; }
    setBusy(true); setError("");
    // Internal notes never go on the contractors row: the contractor's
    // own login can select that row (RLS is row-level), so notes /
    // internal_notes there were contractor-readable. They go to
    // contractor_notes (visible_to_contractor = false: admin + creating
    // manager only); 0031 migrates legacy row notes there and nulls
    // the row columns. Pre-0028 fallback keeps the old row-notes path.
    const base = {
      org_id: profile.org_id, company_name: form.company_name.trim(),
      contact_name: form.contact_name.trim() || null,
      email: form.email.trim().toLowerCase() || null,
      phone: form.phone.trim() || null, trade: form.trade.trim() || null,
      payout_method: form.payout_method.trim() || null,
      status: "onboarding", created_by: profile.id,
    };
    let { data, error: err } = await supabase.from("contractors")
      .insert({ ...base, service_area: form.service_area.trim() || null })
      .select("id,company_name").single();
    if (err && /service_area|schema cache/i.test(err.message)) {
      // Pre-0028 database: keep the service area in notes instead.
      ({ data, error: err } = await supabase.from("contractors").insert({
        ...base,
        notes: form.service_area.trim() ? `Service area: ${form.service_area.trim()}` : null,
      }).select("id,company_name").single());
    }
    let noteWarning = "";
    if (!err && data?.id && form.notes.trim()) {
      const { error: noteErr } = await supabase.from("contractor_notes").insert({
        org_id: profile.org_id, contractor_id: data.id,
        author_id: profile.id, body: form.notes.trim(),
        visible_to_contractor: false,
      });
      if (noteErr) {
        // Pre-0028 (no contractor_notes table): legacy row notes,
        // appended so a pre-0028 service-area line there survives.
        const { data: cur } = await supabase.from("contractors")
          .select("notes").eq("id", data.id).maybeSingle();
        const { error: legacyErr } = await supabase.from("contractors")
          .update({ notes: [cur?.notes, form.notes.trim()].filter(Boolean).join("\n") })
          .eq("id", data.id);
        if (legacyErr) noteWarning = " The internal note could not be saved — add it from Notes & Reviews on their profile.";
      }
    }
    setBusy(false);
    if (err) { setError(err.message); return; }
    setForm(emptyForm); setAddOpen(false);
    setNotice(`${data?.company_name ?? "Contractor"} added — onboarding started. Open their profile to send the agreement and request documents.${noteWarning}`);
    load();
  }

  function exportCsv() {
    downloadCsv("ivibez-contractors.csv", [
      ["Company", "Contact", "Email", "Phone", "Trade", "Service area", "Status",
       "Readiness %", "W-9", "Agreement", "Insurance expiry", "License expiry",
       "Payout method", "Active assignments", "Owed", "Alerts"],
      ...shown.map(({ c, r, alerts, totals }) => [
        c.company_name, contactName(c), c.email, c.phone, c.trade, c.service_area,
        c.status, r.score, c.w9_on_file ? "yes" : "no",
        c.agreement_signed ? "yes" : "no", c.insurance_expiry, c.license_expiry,
        c.payout_method, totals.active, canValues ? totals.owed.toFixed(2) : "",
        alerts.join("; "),
      ]),
    ]);
  }

  if (loading) return <p className="p-8 text-slate-500" role="status">Loading contractors…</p>;
  if (!profile?.isManager) {
    // Roster is staff work (manager: assigned/created only via RLS);
    // a contractor's own record lives in /contractor.
    return <p className="p-8 text-slate-500">Only owners, admins and managers can open the contractor roster. Contractors: see your Contractor Portal.</p>;
  }

  return (
    <div className={pageWrap}>
      <Hero
        eyebrow="People · Contractor network"
        title="Contractor Command Center"
        sub="Onboarding, compliance, documents, agreements, work and payouts for every subcontractor — one full-width workspace. Click any contractor to open their profile; all actions live inside."
        actions={<>
          <Link href="/contractor-applications" className={btnOutline}>
            Applications{pendingApps ? ` (${pendingApps} pending)` : ""}
          </Link>
          <button type="button" className={btnOutline} onClick={exportCsv} disabled={!shown.length}>
            Export CSV
          </button>
          <button type="button" className={btnGreenLg} onClick={() => setAddOpen(true)}>
            + Add contractor
          </button>
        </>}
      />

      <ErrorNote error={error} />
      {notice && <Notice kind="success">{notice}</Notice>}

      <div className="grid grid-cols-2 gap-4 xl:grid-cols-5">
        <Kpi label="Active contractors" tone="green"
          value={contractors.filter((c) => c.status === "active").length}
          hint={`${contractors.filter((c) => c.status === "onboarding").length} still onboarding`} />
        <Kpi label="Needs attention" tone={attention.length ? "red" : "green"}
          value={attention.length}
          hint="Missing W-9/agreement, expired cover or documents to review" />
        <Kpi label="Documents to review" tone={pendingDocCount ? "amber" : "navy"}
          value={pendingDocCount} hint="Uploaded and waiting for admin approval" />
        <Kpi label="Active assignments" value={activeWork}
          hint="Assigned or in progress across the network" />
        <Kpi label="Payouts owed" tone="navy"
          value={canValues ? money(totalOwed) : "—"}
          hint={canValues ? "Unpaid assignment payouts" : "Admin/manager only"} />
      </div>

      {attention.length > 0 && (
        <section className={panel} aria-labelledby="compliance-strip">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="compliance-strip" className={panelTitle}>Compliance alerts</h2>
            <button type="button" className="text-sm font-semibold text-[#15803d] underline"
              onClick={() => setFilter("attention")}>
              Show only these
            </button>
          </div>
          <ul className="mt-3 grid gap-2 md:grid-cols-2 2xl:grid-cols-3">
            {attention.slice(0, 9).map(({ c, alerts }) => (
              <li key={c.id}>
                <Link href={`/contractors/${c.id}`}
                  className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-red-100 bg-red-50 px-3 py-2 text-sm transition hover:border-red-300 focus-visible:outline-2 focus-visible:outline-emerald-700">
                  <span className="font-semibold text-[#0a1f44]">{c.company_name}</span>
                  <span className="text-red-800">{alerts.join(" · ")}</span>
                </Link>
              </li>
            ))}
          </ul>
          {attention.length > 9 && (
            <p className="mt-2 text-xs text-slate-500">
              +{attention.length - 9} more — use the Needs attention filter.
            </p>
          )}
        </section>
      )}

      <section className={panel} aria-labelledby="roster-heading">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="roster-heading" className={panelTitle}>
            Contractor roster
            <span className="ml-2 text-sm font-medium text-slate-500">
              {shown.length} of {contractors.length}
            </span>
          </h2>
          <Tabs label="Roster view" active={view} onChange={(k) => setView(k as "cards" | "table")}
            tabs={[{ key: "cards", label: "Cards" }, { key: "table", label: "Table" }]} />
        </div>

        <div className="mt-4 flex flex-wrap items-end gap-3">
          <div className="min-w-56 flex-1">
            <label htmlFor="contractor-search" className="sr-only">Search contractors</label>
            <input id="contractor-search" type="search" className={input}
              placeholder="Search company, contact, email, phone, trade, area…"
              value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <div>
            <label htmlFor="trade-filter" className="sr-only">Filter by trade</label>
            <select id="trade-filter" className={input} value={trade} onChange={(e) => setTrade(e.target.value)}>
              <option value="all">All trades</option>
              {trades.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="sort-select" className="sr-only">Sort contractors</label>
            <select id="sort-select" className={input} value={sort}
              onChange={(e) => setSort(e.target.value as Sort)}>
              <option value="name">Sort: name</option>
              <option value="readiness">Sort: least ready first</option>
              <option value="expiry">Sort: expiry soonest</option>
              <option value="owed">Sort: most owed</option>
            </select>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Filter by status">
          {([
            ["all", "All"], ["active", "Active"], ["onboarding", "Onboarding"],
            ["attention", `Needs attention${attention.length ? ` (${attention.length})` : ""}`],
            ["inactive", "Inactive / suspended"],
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
          <Empty text={contractors.length
            ? "No contractors match this search/filter."
            : "No contractors yet. Add the first contractor, or approve an application."} />
        ) : view === "cards" ? (
          <ul className="mt-5 grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
            {shown.map(({ c, r, alerts, totals }) => (
              <li key={c.id}>
                <Link href={`/contractors/${c.id}`}
                  aria-label={`Open ${c.company_name} profile`}
                  className="group block h-full rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition hover:-translate-y-0.5 hover:border-emerald-600 hover:shadow-md focus-visible:outline-2 focus-visible:outline-emerald-700">
                  <span className="flex items-start gap-4">
                    <Avatar name={c.company_name} photo={c.logo_url ?? null} sizeClass="h-14 w-14 text-lg" />
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-base font-bold text-[#0a1f44] group-hover:underline">
                        {c.company_name}
                      </span>
                      <span className="block break-words text-sm text-slate-500">
                        {[contactName(c), c.trade, c.service_area].filter(Boolean).join(" · ") || "—"}
                      </span>
                      <span className="mt-1.5 flex flex-wrap gap-1.5">
                        <span className={`rounded-full px-2.5 py-1 text-xs font-bold capitalize ${
                          c.status === "active" ? "bg-emerald-100 text-emerald-900"
                          : c.status === "onboarding" ? "bg-amber-100 text-amber-900"
                          : "bg-slate-100 text-slate-600"}`}>{c.status}</span>
                        <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                          c.profile_id ? "bg-emerald-100 text-emerald-900" : "bg-slate-100 text-slate-600"}`}>
                          {c.profile_id ? "Portal linked" : "No portal login"}
                        </span>
                      </span>
                    </span>
                    <ReadinessRing score={r.score} size={62} />
                  </span>
                  <span className="mt-4 block">
                    <ProgressBar value={r.score} label="Onboarding readiness" />
                  </span>
                  <span className="mt-3 flex flex-wrap gap-1.5">
                    <ExpiryPill label="Insurance" date={c.insurance_expiry} />
                    <ExpiryPill label="License" date={c.license_expiry} />
                  </span>
                  <span className="mt-3 grid grid-cols-3 gap-2 border-t border-slate-100 pt-3 text-center">
                    <span><span className="block text-base font-bold text-[#0a1f44]">{totals.active}</span>
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Active work</span></span>
                    <span><span className="block text-base font-bold text-[#0a1f44]">{totals.completed}</span>
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Completed</span></span>
                    <span><span className="block text-base font-bold text-[#0a1f44]">{canValues ? money(totals.owed) : "—"}</span>
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Owed</span></span>
                  </span>
                  <span className={`mt-3 block rounded-xl px-3 py-2 text-sm font-medium ${
                    alerts.length ? "bg-red-50 text-red-800" : "bg-emerald-50 text-emerald-900"}`}>
                    {alerts.length ? `Next: ${r.nextAction} — ${alerts.join(" · ")}` : "✓ Ready for work"}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <div tabIndex={0} role="region" aria-label="Scrollable contractors table"
            className="mt-5 overflow-x-auto rounded-2xl border border-slate-200">
            <table className="w-full min-w-[900px] text-left text-sm">
              <caption className="sr-only">Contractors</caption>
              <thead>
                <tr className="border-b bg-[#0a1f44] text-xs uppercase tracking-wide text-white">
                  <th scope="col" className="px-4 py-3">Company</th>
                  <th scope="col" className="px-4 py-3">Trade / area</th>
                  <th scope="col" className="px-4 py-3">Readiness</th>
                  <th scope="col" className="px-4 py-3">Compliance</th>
                  <th scope="col" className="px-4 py-3">Insurance</th>
                  <th scope="col" className="px-4 py-3">Work</th>
                  <th scope="col" className="px-4 py-3">Owed</th>
                  <th scope="col" className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody>
                {shown.map(({ c, r, alerts, totals }) => (
                  <tr key={c.id} onClick={() => router.push(`/contractors/${c.id}`)} className="cursor-pointer border-b transition hover:bg-emerald-50/60">
                    <td className="px-4 py-3">
                      <Link href={`/contractors/${c.id}`}
                        className="inline-flex min-h-11 items-center font-semibold text-[#0a1f44] underline">
                        {c.company_name}
                      </Link>
                      <span className="block text-xs text-slate-500">
                        {[contactName(c), c.email, c.phone].filter(Boolean).join(" · ")}
                      </span>
                    </td>
                    <td className="px-4 py-3">{[c.trade, c.service_area].filter(Boolean).join(" · ") || "—"}</td>
                    <td className="min-w-36 px-4 py-3"><ProgressBar value={r.score} label="Ready" /></td>
                    <td className="px-4 py-3 text-xs">
                      W-9 {c.w9_on_file ? "✓" : "✗"} · Agreement {c.agreement_signed ? "✓" : "✗"}
                      {alerts.length > 0 && <span className="block font-semibold text-red-700">{alerts.join(" · ")}</span>}
                    </td>
                    <td className="px-4 py-3"><ExpiryPill label="Ins." date={c.insurance_expiry} /></td>
                    <td className="px-4 py-3">{totals.active} active · {totals.completed} done</td>
                    <td className="px-4 py-3 font-semibold">{canValues ? money(totals.owed) : "—"}</td>
                    <td className="px-4 py-3 capitalize">{c.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-4 text-xs text-slate-500">
          Readiness counts contact, portal login, W-9, signed agreement, current
          insurance/license, payout method and reviewed documents. A contractor
          cannot be marked Active until the required items are complete.
        </p>
      </section>

      {addOpen && (
        <div className="fixed inset-0 z-50 flex items-end bg-black/50 sm:items-center sm:justify-center"
          role="presentation" onClick={() => setAddOpen(false)}>
          <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true"
            aria-labelledby="add-contractor-title"
            className="max-h-[92dvh] w-full overflow-y-auto rounded-t-3xl bg-white p-5 shadow-2xl sm:max-w-2xl sm:rounded-3xl sm:p-7"
            onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="add-contractor-title" className="text-xl font-bold text-[#0a1f44]">Add contractor</h2>
                <p className="mt-1 text-sm text-slate-500">
                  Creates the onboarding record. Next: send the agreement (you sign
                  first) and request W-9 + insurance from their profile.
                </p>
              </div>
              <button type="button" aria-label="Close add contractor"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-300 text-xl"
                onClick={() => setAddOpen(false)}>×</button>
            </div>
            <form onSubmit={addContractor} className="mt-2 grid gap-x-4 sm:grid-cols-2">
              <Field label="Company name" required>
                <input className={input} autoComplete="organization" value={form.company_name}
                  onChange={(e) => setForm({ ...form, company_name: e.target.value })} />
              </Field>
              <Field label="Contact name">
                <input className={input} autoComplete="name" value={form.contact_name}
                  onChange={(e) => setForm({ ...form, contact_name: e.target.value })} />
              </Field>
              <Field label="Email" hint="Used for the portal invitation and document requests.">
                <input type="email" className={input} autoComplete="email" value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })} />
              </Field>
              <Field label="Phone">
                <input type="tel" className={input} autoComplete="tel" value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })} />
              </Field>
              <Field label="Trade / services">
                <input className={input} placeholder="Janitorial, waste, shredding…" value={form.trade}
                  onChange={(e) => setForm({ ...form, trade: e.target.value })} />
              </Field>
              <Field label="Service area">
                <input className={input} placeholder="MD / DC / VA, counties…" value={form.service_area}
                  onChange={(e) => setForm({ ...form, service_area: e.target.value })} />
              </Field>
              <Field label="Payout method">
                <input className={input} placeholder="ACH, check…" value={form.payout_method}
                  onChange={(e) => setForm({ ...form, payout_method: e.target.value })} />
              </Field>
              <Field label="Internal notes">
                <input className={input} value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })} />
              </Field>
              <div className="mt-5 flex flex-wrap gap-2 sm:col-span-2">
                <button type="submit" className={btnGreenLg} disabled={busy}>
                  {busy ? "Adding…" : "Start onboarding"}
                </button>
                <button type="button" className={btnOutline} onClick={() => setAddOpen(false)}>Cancel</button>
                <span className="ml-auto self-center text-xs text-slate-500">
                  Added {fmtDate(new Date().toISOString())} · status: onboarding
                </span>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
