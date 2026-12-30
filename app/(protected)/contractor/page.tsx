"use client";

// Contractor portal (2026-12-29 rebuild): own contractor record
// (profile_id, falling back to a matching email), dashboard with
// readiness checklist, work (assignments + my contracts), documents &
// agreement, payouts, and self-service profile. RLS: a contractor
// login sees/updates only its own record; contracts come from
// contracts_visible scoped vendor_id = me OR contractor_id = mine.
// Payout totals never double-count: an assignment linked to a
// contract that already has a contract_payment is listed but excluded
// from totals (same rule as BusinessReports).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  supabase, useProfile, input, Field, Badge, Empty,
} from "@/app/components/backoffice/shared";
import {
  Hero, Kpi, Tabs, Notice, Checklist, ReadinessRing, ProgressBar,
  ExpiryPill, readiness, complianceAlerts, payoutTotals, downloadCsv,
  expiryState, money, fmtDate, pageWrap, panel, panelTitle,
  btnGreenLg, btnOutline,
  type ContractorRow, type DocRow, type AssignmentRow,
} from "@/app/components/backoffice/contractor-system";
import { ContractorDocumentsPanel } from "@/app/components/backoffice/contractor-documents";
import { ContractorAgreementPortal } from "@/app/components/backoffice/contractor-agreement";

type ContractPayment = {
  id: string; contract_id: string | null; amount: number | null;
  payment_status: string | null; payment_method: string | null;
  paid_at: string | null; created_at: string | null;
  contracts?: { contract_number: string | null; title: string | null } | null;
};
type MyContract = {
  id: string; contract_number: string | null; title: string | null;
  agreed_payout_amount: number | null; status: string | null;
  completion_status: string | null; payment_status: string | null;
  progress_percentage?: number | null;
  period_start?: string | null; period_end?: string | null;
  location?: string | null; created_at?: string | null;
};

const escLike = (v: string) => v.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
const OPTIONAL = ["service_area", "website", "crew_size", "years_experience", "specialties"] as const;

const TAB_DEFS = [
  { key: "dashboard", label: "Dashboard" },
  { key: "work", label: "Work" },
  { key: "documents", label: "Documents & Agreement" },
  { key: "payouts", label: "Payouts" },
  { key: "profile", label: "Profile" },
];

export default function ContractorPortalPage() {
  const { profile, loading } = useProfile();
  const [contractor, setContractor] = useState<ContractorRow | null>(null);
  const [docs, setDocs] = useState<DocRow[]>([]);
  const [assignments, setAssignments] = useState<AssignmentRow[]>([]);
  const [payments, setPayments] = useState<ContractPayment[]>([]);
  const [contracts, setContracts] = useState<MyContract[]>([]);
  const [tab, setTab] = useState("dashboard");
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState<Record<string, string>>({
    company_name: "", contact_name: "", phone: "", trade: "", payout_method: "",
    service_area: "", website: "", crew_size: "", years_experience: "", specialties: "",
  });

  const claimTried = useRef(false);
  const load = useCallback(async () => {
    if (!profile) return;
    // Self-heal: link this login to the contractor record by verified
    // email (records created before signup were found by email fallback
    // but never linked, so admin showed "Not linked yet").
    if (!claimTried.current) {
      claimTried.current = true;
      try {
        await fetch("/api/access/claim", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        });
      } catch { /* best-effort */ }
    }
    let { data: own, error: err } = await supabase.from("contractors")
      // Explicit columns only. Internal remarks live in
      // contractor_notes (unshared), never on this row: 0031 migrates
      // legacy notes/internal_notes there and nulls the row columns,
      // so even a direct PostgREST select of them returns null.
      .select("id,org_id,profile_id,company_name,contact_name,email,phone,trade,status,w9_on_file,agreement_signed,insurance_expiry,license_expiry,payout_method,created_at,updated_at").eq("profile_id", profile.id).maybeSingle();
    if (!own && !err && profile.email) {
      const byEmail = await supabase.from("contractors").select("id,org_id,profile_id,company_name,contact_name,email,phone,trade,status,w9_on_file,agreement_signed,insurance_expiry,license_expiry,payout_method,created_at,updated_at")
        .ilike("email", escLike(profile.email))
        .order("created_at", { ascending: true }).limit(1).maybeSingle();
      own = byEmail.data; err = byEmail.error;
    }
    if (err) { setError(err.message); return; }
    setError("");
    setContractor((own as ContractorRow) ?? null);
    if (own) {
      const o = own as Record<string, unknown>;
      setEdit({
        company_name: String(o.company_name ?? ""), contact_name: String(o.contact_name ?? ""),
        phone: String(o.phone ?? ""), trade: String(o.trade ?? ""),
        payout_method: String(o.payout_method ?? ""),
        service_area: String(o.service_area ?? ""), website: String(o.website ?? ""),
        crew_size: o.crew_size == null ? "" : String(o.crew_size),
        years_experience: o.years_experience == null ? "" : String(o.years_experience),
        specialties: String(o.specialties ?? ""),
      });
    }
    const [p, d, a, c] = await Promise.all([
      supabase.from("contract_payments")
        .select("id,contract_id,amount,payment_status,payment_method,paid_at,created_at,contracts(contract_number,title)")
        .eq("vendor_id", profile.id)
        .order("created_at", { ascending: false }),
      // Explicit columns (0037): own documents only, no internal
      // review/storage fields beyond what the portal renders.
      own ? supabase.from("contractor_documents").select("id,contractor_id,doc_type,title,expiry_date,file_url,status,review_status,created_at").eq("contractor_id", own.id)
        .order("expiry_date", { ascending: true, nullsFirst: false })
        : Promise.resolve({ data: [], error: null }),
      own ? supabase.from("contractor_assignments").select("id,contractor_id,title,client_name,location,start_date,end_date,amount,status,payout_status,payout_amount,paid_at,contract_id,created_at").eq("contractor_id", own.id)
        .order("start_date", { ascending: false, nullsFirst: false })
        : Promise.resolve({ data: [], error: null }),
      // Own contracts only, explicit safe columns: never client
      // email/ids, proposal/request/CRM links or internal amounts
      // (0037 also masks those in contracts_visible itself).
      supabase.from("contracts_visible").select("id,contract_number,title,agreed_payout_amount,status,completion_status,payment_status,progress_percentage,period_start,period_end,location,created_at")
        .or(own ? `vendor_id.eq.${profile.id},contractor_id.eq.${own.id}` : `vendor_id.eq.${profile.id}`)
        .order("created_at", { ascending: false }),
    ]);
    setPayments(p.error ? [] : ((p.data ?? []) as unknown as ContractPayment[]));
    setDocs(d.error ? [] : ((d.data ?? []) as DocRow[]));
    setAssignments(a.error ? [] : ((a.data ?? []) as AssignmentRow[]));
    setContracts(c.error ? [] : ((c.data ?? []) as MyContract[]));
  }, [profile]);

  useEffect(() => { if (profile) load(); }, [profile, load]);

  const hasOptional = contractor
    ? OPTIONAL.filter((k) => k in contractor)
    : [];

  // Totals without double-counting linked assignment/contract payouts.
  const paymentContractIds = useMemo(
    () => new Set(payments.map((p) => p.contract_id).filter(Boolean)), [payments]);
  const countableAssignments = useMemo(
    () => assignments.filter((a) => !(a.contract_id && paymentContractIds.has(a.contract_id))),
    [assignments, paymentContractIds]);
  const aTotals = payoutTotals(countableAssignments);
  const paidOut = aTotals.paid + payments.filter((p) => p.payment_status === "paid")
    .reduce((s, p) => s + Number(p.amount ?? 0), 0);
  const owed = aTotals.owed + payments.filter((p) => p.payment_status !== "paid")
    .reduce((s, p) => s + Number(p.amount ?? 0), 0);
  const activeContracts = contracts.filter((c) =>
    ["active", "in_progress", "awarded"].includes((c.status ?? "").toLowerCase())).length;
  const alerts = contractor ? complianceAlerts(contractor, docs) : [];
  const ready = contractor ? readiness(contractor, docs) : null;
  const expiringDocs = docs.filter((d) => ["expired", "soon"].includes(expiryState(d.expiry_date)));

  const q = search.trim().toLowerCase();
  const shownAssignments = assignments.filter((a) =>
    !q || [a.title, a.client_name, a.location, a.status, a.payout_status]
      .some((v) => v?.toLowerCase().includes(q)));
  const shownContracts = contracts.filter((c) =>
    !q || [c.title, c.contract_number, c.status, c.location]
      .some((v) => v?.toLowerCase().includes(q)));

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!contractor || busy) return;
    setBusy(true); setError(""); setNotice("");
    // Only self-service fields; status / W-9 / agreement / expiry stay admin-set.
    const base: Record<string, unknown> = {
      company_name: edit.company_name.trim(),
      contact_name: edit.contact_name.trim() || null,
      phone: edit.phone.trim() || null,
      trade: edit.trade.trim() || null,
      payout_method: edit.payout_method.trim() || null,
    };
    const optional: Record<string, unknown> = {};
    if (hasOptional.includes("service_area")) optional.service_area = edit.service_area.trim() || null;
    if (hasOptional.includes("website")) optional.website = edit.website.trim() || null;
    if (hasOptional.includes("specialties")) optional.specialties = edit.specialties.trim() || null;
    if (hasOptional.includes("crew_size"))
      optional.crew_size = edit.crew_size.trim() === "" ? null : Number(edit.crew_size);
    if (hasOptional.includes("years_experience"))
      optional.years_experience = edit.years_experience.trim() === "" ? null : Number(edit.years_experience);

    const attempt = (payload: Record<string, unknown>) =>
      supabase.from("contractors").update(payload).eq("id", contractor.id).select("id");
    let { data: updated, error: err } = await attempt({ ...base, ...optional });
    if (err && Object.keys(optional).length &&
        /column|schema cache|does not exist/i.test(err.message)) {
      // 0028 not run in this database yet — retry without optional fields.
      ({ data: updated, error: err } = await attempt(base));
      if (!err) setNotice("Profile saved. (Service area / website / crew fields unlock after the next database update.)");
    }
    setBusy(false);
    if (err) { setError(err.message); return; }
    if (!updated?.length) {
      setError("Profile could not be saved — your contractor record is not linked to this login yet. Ask iVIbeZ admin to link it, then try again.");
      return;
    }
    setNotice((n) => n || "Profile saved.");
    load();
  }

  function exportPayouts() {
    downloadCsv("my-payouts.csv", [
      ["Source", "For", "Amount", "Status", "Method", "Date"],
      ...assignments.filter((a) => a.status !== "cancelled").map((a) => [
        "Assignment", a.title, a.payout_amount ?? a.amount ?? "", a.payout_status, "",
        a.paid_at ? fmtDate(a.paid_at) : "",
      ]),
      ...payments.map((p) => [
        "Contract", p.contracts?.title || p.contracts?.contract_number || "Contract payment",
        p.amount ?? "", p.payment_status ?? "", p.payment_method ?? "",
        fmtDate(p.paid_at ?? p.created_at),
      ]),
    ]);
  }

  if (loading)
    return <div className={pageWrap}><section className={panel}>
      <p className="text-sm text-slate-500" role="status">Loading your contractor portal…</p>
    </section></div>;
  if (!profile)
    return <div className={pageWrap}><section className={panel}>
      <Empty text="Sign in to see your contractor portal." />
    </section></div>;

  if (!contractor) {
    return (
      <div className={pageWrap}>
        <Hero eyebrow="Contractor portal" title="No contractor record linked yet"
          sub={`We could not find a contractor record for ${profile.email ?? "this account"}.`} />
        {error && <Notice kind="error">{error}</Notice>}
        <section className={panel} aria-labelledby="no-record-heading">
          <h2 id="no-record-heading" className={panelTitle}>Get set up</h2>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            If you already work with iVIbeZ, ask an admin to link your contractor
            record to this login. New to iVIbeZ? Apply to join our vendor network —
            once approved, your assignments, contracts, documents and payouts
            will all live here.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Link href="/contractor-apply" className={btnGreenLg}>Apply as a contractor</Link>
            <Link href="/vendor/contracts" className={btnOutline}>My Contracts</Link>
            <Link href="/vendor/payments" className={btnOutline}>My Payouts</Link>
          </div>
          {(payments.length > 0 || contracts.length > 0) && (
            <p className="mt-4 text-sm text-slate-600">
              Already on file for this login: {contracts.length} contract(s),{" "}
              {payments.length} contract payment(s) (
              {money(payments.reduce((s, p) => s + Number(p.amount ?? 0), 0))} total).
            </p>
          )}
        </section>
      </div>
    );
  }

  const tabs = TAB_DEFS.map((t) => ({
    ...t,
    badge: t.key === "documents" ? alerts.length
      : t.key === "work" ? aTotals.active + activeContracts
      : undefined,
  }));
  const upcoming = assignments
    .filter((a) => ["assigned", "in_progress"].includes(a.status))
    .slice(0, 5);
  const nextTabFor = (key: string) =>
    ["w9", "agreement", "insurance", "license", "docs"].includes(key) ? "documents" : "profile";

  return (
    <div className={pageWrap}>
      <Hero
        eyebrow="Contractor portal"
        title={contractor.company_name}
        sub={[contractor.trade, contractor.contact_name, contractor.email, contractor.phone]
          .filter(Boolean).join(" · ")}
        actions={<>
          {ready && (
            <div className="flex items-center gap-3 rounded-2xl bg-white px-3 py-2">
              <ReadinessRing score={ready.score} size={56} />
              <span className="text-left">
                <span className="block text-xs font-bold uppercase tracking-wide text-slate-500">Readiness</span>
                <span className="block text-sm font-semibold text-[#0a1f44]">
                  {ready.ready ? "Ready for work" : `Next: ${ready.nextAction}`}
                </span>
              </span>
            </div>
          )}
          <Link href="/vendor/contracts" className={btnOutline}>My Contracts</Link>
          <Link href="/vendor/payments" className={btnOutline}>My Payouts</Link>
        </>}>
        <div className="flex flex-wrap items-center gap-1.5" aria-label="Contractor status">
          <Badge text={contractor.status} />
          <ExpiryPill label="Insurance" date={contractor.insurance_expiry} />
          <ExpiryPill label="License" date={contractor.license_expiry} />
          {contractor.w9_on_file
            ? <span className="inline-flex items-center rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-900">W-9 on file</span>
            : <span className="inline-flex items-center rounded-full bg-red-100 px-2.5 py-1 text-xs font-semibold text-red-800">W-9 missing</span>}
          {contractor.agreement_signed
            ? <span className="inline-flex items-center rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-900">Agreement signed</span>
            : <span className="inline-flex items-center rounded-full bg-red-100 px-2.5 py-1 text-xs font-semibold text-red-800">Agreement not signed</span>}
        </div>
      </Hero>

      {error && <Notice kind="error">{error}</Notice>}
      {notice && <Notice kind="success">{notice}</Notice>}

      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4" aria-label="Portal summary">
        <Kpi label="Active work" value={aTotals.active + activeContracts}
          hint={`${aTotals.active} assignment(s) · ${activeContracts} contract(s)`} />
        <Kpi label="Owed to you" value={money(owed)} tone={owed ? "amber" : "green"} />
        <Kpi label="Paid out" value={money(paidOut)} tone="green" />
        <Kpi label="Compliance alerts" value={alerts.length}
          tone={alerts.length ? "red" : "green"}
          hint={alerts.length ? alerts.join(" · ") : "Everything current"} />
      </div>

      <Tabs tabs={tabs} active={tab} onChange={setTab} label="Contractor portal sections" />

      {tab === "dashboard" && ready && (
        <div className="grid items-start gap-6 xl:grid-cols-2">
          <section className={panel} aria-labelledby="dash-readiness">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 id="dash-readiness" className={panelTitle}>Onboarding readiness</h2>
              <ReadinessRing score={ready.score} size={56} />
            </div>
            <Checklist items={ready.items} />
            {ready.items.some((i) => !i.done) && (
              <div className="mt-4 flex flex-wrap gap-2">
                {ready.items.filter((i) => !i.done).slice(0, 3).map((i) => (
                  <button key={i.key} type="button" onClick={() => setTab(nextTabFor(i.key))}
                    className={i.critical ? btnGreenLg : btnOutline}>
                    Fix: {i.label}
                  </button>
                ))}
              </div>
            )}
          </section>

          <div className="min-w-0 space-y-6">
            <section className={panel} aria-labelledby="dash-upcoming">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="dash-upcoming" className={panelTitle}>Upcoming work</h2>
                <button type="button" onClick={() => setTab("work")} className={btnOutline}>All work</button>
              </div>
              {upcoming.length === 0 && contracts.length === 0
                ? <Empty text="No active assignments or contracts yet. New work assigned to you will appear here." />
                : <ul className="mt-3 divide-y divide-slate-100">
                    {upcoming.map((a) => (
                      <li key={a.id} className="flex flex-wrap items-center gap-2 py-3">
                        <span className="min-w-0 flex-1">
                          <span className="block break-words text-sm font-semibold text-[#0a1f44]">{a.title}</span>
                          <span className="block break-words text-xs text-slate-500">
                            {[a.client_name, a.location,
                              a.start_date ? `${fmtDate(a.start_date)} – ${fmtDate(a.end_date)}` : null]
                              .filter(Boolean).join(" · ")}
                          </span>
                        </span>
                        <Badge text={a.status} />
                        <span className="text-sm font-semibold">{money(a.payout_amount ?? a.amount)}</span>
                      </li>
                    ))}
                    {contracts.slice(0, 3).map((c) => (
                      <li key={c.id} className="py-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link href={`/vendor/contracts/${c.id}`}
                            className="min-w-0 flex-1 break-words text-sm font-semibold text-[#0a1f44] hover:underline focus-visible:outline-2 focus-visible:outline-emerald-700">
                            {c.title || c.contract_number || "Contract"}
                          </Link>
                          {c.status && <Badge text={c.status} />}
                          <span className="text-sm font-semibold">{money(c.agreed_payout_amount)}</span>
                        </div>
                        <div className="mt-2">
                          <ProgressBar value={Number(c.progress_percentage ?? 0)} label="Contract progress" />
                        </div>
                      </li>
                    ))}
                  </ul>}
            </section>

            <section className={panel} aria-labelledby="dash-expiring">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="dash-expiring" className={panelTitle}>Expiring documents</h2>
                <button type="button" onClick={() => setTab("documents")} className={btnOutline}>
                  Documents
                </button>
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">
                <ExpiryPill label="Insurance" date={contractor.insurance_expiry} />
                <ExpiryPill label="License" date={contractor.license_expiry} />
              </div>
              {expiringDocs.length === 0
                ? <p className="mt-3 text-sm text-slate-500">No uploaded documents expired or expiring within 30 days.</p>
                : <ul className="mt-3 divide-y divide-slate-100">
                    {expiringDocs.map((d) => (
                      <li key={d.id} className="flex flex-wrap items-center gap-2 py-2.5 text-sm">
                        <span className="min-w-0 flex-1 break-words font-medium text-[#0a1f44]">{d.title}</span>
                        <ExpiryPill label={d.doc_type.replaceAll("_", " ")} date={d.expiry_date} />
                      </li>
                    ))}
                  </ul>}
            </section>
          </div>
        </div>
      )}

      {tab === "work" && (
        <div className="space-y-6">
          <div>
            <label htmlFor="work-search" className="sr-only">Search assignments and contracts</label>
            <input id="work-search" type="search" className={`${input} min-h-11 sm:max-w-sm`}
              placeholder="Search assignments and contracts…"
              value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>

          <section className={panel} aria-labelledby="work-assignments">
            <h2 id="work-assignments" className={panelTitle}>My assignments</h2>
            {shownAssignments.length === 0
              ? <Empty text={assignments.length ? "No assignments match your search." : "No assignments yet. New work assigned to you will appear here."} />
              : <ul className="mt-4 grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
                  {shownAssignments.map((a) => (
                    <li key={a.id} className="min-w-0 rounded-2xl border border-slate-200 p-4">
                      <div className="flex flex-wrap items-start gap-2">
                        <span className="min-w-0 flex-1 break-words font-semibold text-[#0a1f44]">{a.title}</span>
                        <span className="font-bold text-[#0a1f44]">{money(a.payout_amount ?? a.amount)}</span>
                      </div>
                      <p className="mt-1 break-words text-xs text-slate-500">
                        {[a.client_name, a.location,
                          a.start_date ? `${fmtDate(a.start_date)} – ${fmtDate(a.end_date)}` : null,
                          a.paid_at ? `paid ${fmtDate(a.paid_at)}` : null]
                          .filter(Boolean).join(" · ")}
                      </p>
                      <p className="mt-2 flex flex-wrap gap-1.5">
                        <Badge text={a.status} /><Badge text={a.payout_status} />
                      </p>
                      {a.contract_id && (
                        <Link href={`/vendor/contracts/${a.contract_id}`}
                          className="mt-3 inline-flex min-h-11 items-center text-sm font-semibold text-[#15803d] underline focus-visible:outline-2 focus-visible:outline-emerald-700">
                          Open linked contract
                        </Link>
                      )}
                    </li>
                  ))}
                </ul>}
          </section>

          <section className={panel} aria-labelledby="work-contracts">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="work-contracts" className={panelTitle}>My contracts</h2>
              <Link href="/vendor/contracts" className={btnOutline}>All contracts</Link>
            </div>
            {shownContracts.length === 0
              ? <Empty text={contracts.length ? "No contracts match your search." : "No contracts assigned to you yet."} />
              : <ul className="mt-4 grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
                  {shownContracts.map((c) => (
                    <li key={c.id} className="min-w-0 rounded-2xl border border-slate-200 p-4">
                      <div className="flex flex-wrap items-start gap-2">
                        <Link href={`/vendor/contracts/${c.id}`}
                          className="min-w-0 flex-1 break-words font-semibold text-[#0a1f44] hover:underline focus-visible:outline-2 focus-visible:outline-emerald-700">
                          {c.title || "Untitled contract"}
                        </Link>
                        <span className="font-bold text-[#0a1f44]">{money(c.agreed_payout_amount)}</span>
                      </div>
                      <p className="mt-1 break-words text-xs text-slate-500">
                        {[c.contract_number, c.location,
                          c.period_start ? `${fmtDate(c.period_start)} – ${fmtDate(c.period_end)}` : null]
                          .filter(Boolean).join(" · ")}
                      </p>
                      <p className="mt-2 flex flex-wrap gap-1.5">
                        {c.status && <Badge text={c.status} />}
                        <Badge text={c.completion_status ?? "not_submitted"} />
                        <Badge text={c.payment_status ?? "unpaid"} />
                      </p>
                      <div className="mt-3">
                        <ProgressBar value={Number(c.progress_percentage ?? 0)} label="Progress" />
                      </div>
                    </li>
                  ))}
                </ul>}
          </section>
        </div>
      )}

      {tab === "documents" && (
        <div className="grid items-start gap-6 xl:grid-cols-2">
          <section className={panel} aria-label="Uploaded documents">
            <ContractorDocumentsPanel contractor={contractor} isAdmin={false} onChanged={load} />
          </section>
          <section className={panel} aria-labelledby="contractor-agreement">
            <h2 id="contractor-agreement" className="sr-only">Subcontractor agreement</h2>
            <ContractorAgreementPortal contractorId={contractor.id}
              agreementSigned={contractor.agreement_signed} onChanged={load} />
          </section>
        </div>
      )}

      {tab === "payouts" && (
        <section className={panel} aria-labelledby="portal-payouts">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="portal-payouts" className={panelTitle}>Payouts</h2>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={exportPayouts}
                disabled={!assignments.length && !payments.length} className={btnOutline}>
                Export CSV
              </button>
              <Link href="/vendor/payments" className={btnOutline}>My Payouts page</Link>
            </div>
          </div>
          <p className="mt-2 text-sm text-slate-500">
            Owed <strong className="text-[#0a1f44]">{money(owed)}</strong> · Paid{" "}
            <strong className="text-[#15803d]">{money(paidOut)}</strong>
          </p>
          {assignments.length === 0 && payments.length === 0
            ? <Empty text="No payouts yet." />
            : <div tabIndex={0} role="region" aria-label="Scrollable payouts table" className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[640px] text-left text-sm">
                  <caption className="sr-only">Assignment and contract payouts</caption>
                  <thead>
                    <tr className="border-b bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                      <th scope="col" className="px-3 py-2.5">For</th>
                      <th scope="col" className="px-3 py-2.5">Source</th>
                      <th scope="col" className="px-3 py-2.5">Amount</th>
                      <th scope="col" className="px-3 py-2.5">Status</th>
                      <th scope="col" className="px-3 py-2.5">Paid</th>
                    </tr>
                  </thead>
                  <tbody>
                    {assignments.filter((a) => a.status !== "cancelled").map((a) => (
                      <tr key={`a-${a.id}`} className="border-b border-slate-100">
                        <td className="px-3 py-3 font-medium text-[#0a1f44]">{a.title}</td>
                        <td className="px-3 py-3">Assignment</td>
                        <td className="px-3 py-3 font-semibold">{money(a.payout_amount ?? a.amount)}</td>
                        <td className="px-3 py-3"><Badge text={a.payout_status} /></td>
                        <td className="px-3 py-3">{fmtDate(a.paid_at)}</td>
                      </tr>
                    ))}
                    {payments.map((p) => (
                      <tr key={`p-${p.id}`} className="border-b border-slate-100">
                        <td className="px-3 py-3 font-medium text-[#0a1f44]">
                          {p.contract_id
                            ? <Link href={`/vendor/contracts/${p.contract_id}`}
                                className="rounded hover:underline focus-visible:outline-2 focus-visible:outline-emerald-700">
                                {p.contracts?.title || p.contracts?.contract_number || "Contract payment"}
                              </Link>
                            : (p.contracts?.title || "Contract payment")}
                          {p.payment_method ? <span className="block text-xs font-normal text-slate-500">{p.payment_method}</span> : null}
                        </td>
                        <td className="px-3 py-3">Contract</td>
                        <td className="px-3 py-3 font-semibold">{money(p.amount)}</td>
                        <td className="px-3 py-3">{p.payment_status ? <Badge text={p.payment_status} /> : "—"}</td>
                        <td className="px-3 py-3">{fmtDate(p.paid_at ?? p.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>}
        </section>
      )}

      {tab === "profile" && (
        <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,420px)]">
          <form className={panel} onSubmit={saveProfile} aria-labelledby="contractor-profile">
            <h2 id="contractor-profile" className={panelTitle}>Company profile</h2>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-slate-500">
              <Badge text={contractor.status} /> <span>{contractor.email ?? "—"}</span>
            </p>
            <div className="grid gap-x-5 sm:grid-cols-2">
              <Field label="Company name" required>
                <input className={`${input} min-h-11`} autoComplete="organization" value={edit.company_name}
                  onChange={(e) => setEdit({ ...edit, company_name: e.target.value })} />
              </Field>
              <Field label="Contact name">
                <input className={`${input} min-h-11`} autoComplete="name" value={edit.contact_name}
                  onChange={(e) => setEdit({ ...edit, contact_name: e.target.value })} />
              </Field>
              <Field label="Phone">
                <input type="tel" className={`${input} min-h-11`} autoComplete="tel" value={edit.phone}
                  onChange={(e) => setEdit({ ...edit, phone: e.target.value })} />
              </Field>
              <Field label="Trade / services">
                <input className={`${input} min-h-11`} value={edit.trade} placeholder="Janitorial, waste, shredding…"
                  onChange={(e) => setEdit({ ...edit, trade: e.target.value })} />
              </Field>
              <Field label="Payout method" hint="How you prefer to be paid, e.g. ACH or check. Never enter bank account numbers here.">
                <input className={`${input} min-h-11`} value={edit.payout_method} placeholder="ACH, check…"
                  onChange={(e) => setEdit({ ...edit, payout_method: e.target.value })} />
              </Field>
              {hasOptional.includes("service_area") && (
                <Field label="Service area">
                  <input className={`${input} min-h-11`} value={edit.service_area}
                    placeholder="MD / DC / VA, counties, radius…"
                    onChange={(e) => setEdit({ ...edit, service_area: e.target.value })} />
                </Field>
              )}
              {hasOptional.includes("website") && (
                <Field label="Website">
                  <input type="url" className={`${input} min-h-11`} value={edit.website}
                    placeholder="https://…" autoComplete="url"
                    onChange={(e) => setEdit({ ...edit, website: e.target.value })} />
                </Field>
              )}
              {hasOptional.includes("crew_size") && (
                <Field label="Crew size">
                  <input type="number" min={0} inputMode="numeric" className={`${input} min-h-11`}
                    value={edit.crew_size}
                    onChange={(e) => setEdit({ ...edit, crew_size: e.target.value })} />
                </Field>
              )}
              {hasOptional.includes("years_experience") && (
                <Field label="Years of experience">
                  <input type="number" min={0} inputMode="numeric" className={`${input} min-h-11`}
                    value={edit.years_experience}
                    onChange={(e) => setEdit({ ...edit, years_experience: e.target.value })} />
                </Field>
              )}
              {hasOptional.includes("specialties") && (
                <Field label="Specialties">
                  <input className={`${input} min-h-11`} value={edit.specialties}
                    placeholder="Floor care, post-construction, secure destruction…"
                    onChange={(e) => setEdit({ ...edit, specialties: e.target.value })} />
                </Field>
              )}
            </div>
            <button className={`${btnGreenLg} mt-5 w-full sm:w-auto`} type="submit" disabled={busy}>
              {busy ? "Saving…" : "Save profile"}
            </button>
            <p className="mt-3 text-xs text-slate-500">
              Status, W-9, agreement and expiry dates are confirmed by iVIbeZ admin.
            </p>
          </form>

          <section className={panel} aria-labelledby="profile-compliance">
            <h2 id="profile-compliance" className={panelTitle}>Compliance on file</h2>
            <div className="mt-3 flex flex-wrap gap-1.5">
              <ExpiryPill label="Insurance" date={contractor.insurance_expiry} />
              <ExpiryPill label="License" date={contractor.license_expiry} />
            </div>
            {ready && <div className="mt-2"><Checklist items={ready.items} /></div>}
            <button type="button" onClick={() => setTab("documents")} className={`${btnOutline} mt-4`}>
              Manage documents & agreement
            </button>
          </section>
        </div>
      )}
    </div>
  );
}
