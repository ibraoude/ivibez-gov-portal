"use client";

// Contractor profile workspace (admin/manager): full-width tabbed
// record — Overview (edit + readiness), Documents & Agreement,
// Work (contracts + assignments), Payouts, Performance, Activity
// (notes + reviews, migration 0028). All actions live inside the
// opened contractor. RLS decides visibility; documents/agreement
// stay admin + contractor-own (W-9 PII), managers excluded there.

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  supabase, useProfile, input, Field, Empty, ErrorNote, money, fmtDate,
} from "@/app/components/backoffice/shared";
import { ContractorDocumentsPanel } from "@/app/components/backoffice/contractor-documents";
import { ContractorAgreementAdmin } from "@/app/components/backoffice/contractor-agreement";
import { Avatar } from "@/app/components/backoffice/profile-photo";
import { displayName, hasRealName } from "@/lib/display-name";
import {
  Hero, Kpi, Tabs, Notice, ExpiryPill, ReadinessRing, Checklist, ProgressBar,
  readiness, complianceAlerts, payoutTotals, assignmentValue, downloadCsv,
  pageWrap, panel, panelTitle, btnNavy, btnGreenLg, btnOutline,
  type ContractorRow, type DocRow, type AssignmentRow,
} from "@/app/components/backoffice/contractor-system";

type ContractRow = {
  id: string; contract_number: string | null; title: string | null;
  status: string | null; completion_status: string | null;
  payment_status: string | null; final_amount: number | null;
  progress_percentage: number | null; period_start: string | null;
  period_end: string | null; location?: string | null;
};
type PaymentRow = {
  id: string; amount: number | null; payment_status: string | null;
  payment_method: string | null; paid_at: string | null; created_at: string | null;
  contract_id?: string | null;
};
type NoteRow = { id: string; body: string; visible_to_contractor: boolean; created_at: string };
type ReviewRow = {
  id: string; rating: number; quality: number | null;
  timeliness: number | null; communication: number | null;
  comment: string | null; created_at: string;
};

const TABS = [
  { key: "overview", label: "Overview" },
  { key: "documents", label: "Documents & Agreement" },
  { key: "work", label: "Work" },
  { key: "payouts", label: "Payouts" },
  { key: "performance", label: "Performance" },
  { key: "activity", label: "Notes & Reviews" },
];

export default function ContractorProfilePage() {
  const params = useParams() as { id: string };
  const contractorId = params.id;
  const { profile, loading } = useProfile();
  const [contractor, setContractor] = useState<ContractorRow | null>(null);
  const [logo, setLogo] = useState<string | null>(null);
  const [contactDisplayName, setContactDisplayName] = useState<string | null>(null);
  const [docs, setDocs] = useState<DocRow[]>([]);
  const [assignments, setAssignments] = useState<AssignmentRow[]>([]);
  const [contracts, setContracts] = useState<ContractRow[]>([]);
  const [payments, setPayments] = useState<PaymentRow[]>([]);
  const [notes, setNotes] = useState<NoteRow[]>([]);
  const [reviews, setReviews] = useState<ReviewRow[]>([]);
  const [notesReady, setNotesReady] = useState(true);
  const [contractOptions, setContractOptions] = useState<{ id: string; contract_number: string | null; title: string | null }[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState("overview");
  const [busy, setBusy] = useState(false);
  const [linkBusy, setLinkBusy] = useState(false);
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [asForm, setAsForm] = useState({
    title: "", client_name: "", location: "", start_date: "", end_date: "",
    amount: "", contract_id: "", priority: "normal",
  });
  const [noteForm, setNoteForm] = useState({ body: "", visible: false });
  const [reviewForm, setReviewForm] = useState({ rating: "5", comment: "" });

  const load = useCallback(async () => {
    if (!profile || !contractorId) return;
    const { data: row, error: err } = await supabase
      .from("contractors").select("*").eq("id", contractorId).maybeSingle();
    if (err) { setError(err.message); setLoaded(true); return; }
    if (!row) { setContractor(null); setLoaded(true); return; }
    const c = row as ContractorRow;
    setContractor(c); setError("");
    setEdit({
      company_name: c.company_name ?? "", contact_name: c.contact_name ?? "",
      email: c.email ?? "", phone: c.phone ?? "", trade: c.trade ?? "",
      service_area: c.service_area ?? "", website: c.website ?? "",
      payout_method: c.payout_method ?? "",
      insurance_expiry: c.insurance_expiry ?? "", license_expiry: c.license_expiry ?? "",
      crew_size: c.crew_size?.toString() ?? "",
      years_experience: c.years_experience?.toString() ?? "",
      specialties: c.specialties ?? "",
      // No internal_notes/notes here: those row columns are readable
      // by the contractor's own login. Internal remarks live in
      // contractor_notes (Notes & Reviews tab); 0031 migrates legacy
      // row notes there and nulls the columns.
    });

    let logoUrl = c.logo_url ?? null;
    if (c.profile_id) {
      const { data: nameRow } = await supabase.from("profiles_directory")
        .select("first_name, last_name, full_name, avatar_url")
        .eq("id", c.profile_id).maybeSingle();
      if (!logoUrl) logoUrl = (nameRow as { avatar_url?: string | null } | null)?.avatar_url ?? null;
      setContactDisplayName(hasRealName(nameRow) ? displayName(nameRow) : null);
    } else setContactDisplayName(null);
    setLogo(logoUrl);

    const contractQuery = c.profile_id
      ? supabase.from("contracts_visible").select("*")
          .or(`contractor_id.eq.${c.id},vendor_id.eq.${c.profile_id}`)
          .order("created_at", { ascending: false })
      : supabase.from("contracts_visible").select("*")
          .eq("contractor_id", c.id).order("created_at", { ascending: false });

    const [d, a, ct, pay, opts, nt, rv] = await Promise.all([
      supabase.from("contractor_documents")
        .select("id,contractor_id,doc_type,title,expiry_date,file_url,status,review_status,created_at")
        .eq("contractor_id", c.id).order("created_at", { ascending: false }),
      supabase.from("contractor_assignments").select("*")
        .eq("contractor_id", c.id).order("created_at", { ascending: false }),
      contractQuery,
      c.profile_id
        ? supabase.from("contract_payments").select("*").eq("vendor_id", c.profile_id)
            .order("created_at", { ascending: false })
        : Promise.resolve({ data: [], error: null }),
      supabase.from("contracts_visible").select("id,contract_number,title")
        .order("created_at", { ascending: false }).limit(200),
      supabase.from("contractor_notes").select("*")
        .eq("contractor_id", c.id).order("created_at", { ascending: false }),
      supabase.from("contractor_reviews").select("*")
        .eq("contractor_id", c.id).order("created_at", { ascending: false }),
    ]);
    if (!d.error) setDocs((d.data ?? []) as DocRow[]);
    if (!a.error) setAssignments((a.data ?? []) as AssignmentRow[]);
    if (!ct.error) setContracts((ct.data ?? []) as ContractRow[]);
    if (!pay.error) setPayments((pay.data ?? []) as PaymentRow[]);
    if (!opts.error) setContractOptions(opts.data ?? []);
    if (nt.error || rv.error) setNotesReady(false);
    else {
      setNotesReady(true);
      setNotes((nt.data ?? []) as NoteRow[]);
      setReviews((rv.data ?? []) as ReviewRow[]);
    }
    setLoaded(true);
  }, [profile, contractorId]);

  useEffect(() => { if (profile) load(); }, [profile, load]);

  const r = useMemo(
    () => (contractor ? readiness(contractor, docs) : null),
    [contractor, docs]);
  const alerts = useMemo(
    () => (contractor ? complianceAlerts(contractor, docs) : []),
    [contractor, docs]);
  const totals = useMemo(() => payoutTotals(assignments), [assignments]);
  const contractPaid = payments.filter((p) => p.payment_status === "paid")
    .reduce((s, p) => s + Number(p.amount ?? 0), 0);
  const avgRating = reviews.length
    ? reviews.reduce((s, x) => s + x.rating, 0) / reviews.length : null;
  const completionRate = assignments.length
    ? Math.round((totals.completed / Math.max(1, assignments.filter((a) => a.status !== "cancelled").length)) * 100)
    : null;
  const pendingDocs = docs.filter((d) => (d.review_status ?? "pending") === "pending" && d.status !== "rejected").length;
  const canValues = Boolean(profile?.canSeeValues);

  async function patchContractor(patchIn: Record<string, unknown>, success: string) {
    if (!contractor || busy) return false;
    // Internal remarks never ride on the contractors row (the
    // contractor login can read it) — they belong in contractor_notes.
    const patch = { ...patchIn };
    delete patch.internal_notes;
    delete patch.notes;
    setBusy(true); setError(""); setNotice("");
    let { error: err } = await supabase.from("contractors").update(patch).eq("id", contractor.id);
    if (err && /service_area|website|crew_size|years_experience|specialties|schema cache/i.test(err.message)) {
      const stripped = { ...patch };
      // internal_notes/notes are never written to the row (contractor-
      // readable; see contractor_notes) — strip defensively, no retry
      // into the legacy notes column.
      ["service_area", "website", "crew_size", "years_experience", "specialties",
       "internal_notes", "notes"]
        .forEach((k) => delete stripped[k]);
      ({ error: err } = await supabase.from("contractors").update(stripped).eq("id", contractor.id));
      if (!err) success += " (Run migration 0028 to save service area, website, crew and specialties.)";
    }
    setBusy(false);
    if (err) { setError(err.message); return false; }
    setNotice(success);
    await load();
    return true;
  }

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!contractor) return;
    await patchContractor({
      company_name: edit.company_name.trim(),
      contact_name: edit.contact_name.trim() || null,
      email: edit.email.trim().toLowerCase() || null,
      phone: edit.phone.trim() || null,
      trade: edit.trade.trim() || null,
      service_area: edit.service_area.trim() || null,
      website: edit.website.trim() || null,
      payout_method: edit.payout_method.trim() || null,
      insurance_expiry: edit.insurance_expiry || null,
      license_expiry: edit.license_expiry || null,
      crew_size: edit.crew_size ? Number(edit.crew_size) : null,
      years_experience: edit.years_experience ? Number(edit.years_experience) : null,
      specialties: edit.specialties.trim() || null,
    }, "Contractor profile saved.");
  }

  async function setStatus(status: string) {
    if (!contractor || !r) return;
    if (status === "active" && !r.ready) {
      const missing = r.items.filter((i) => i.critical && !i.done).map((i) => i.label).join(", ");
      if (!window.confirm(
        `This contractor is not fully compliant yet (${missing}). Activate anyway? ` +
        "They should not be assigned client work until required items are complete.")) return;
    }
    await patchContractor({ status }, `Status set to ${status}.`);
  }

  async function linkPortalLogin() {
    if (!contractor || linkBusy) return;
    setLinkBusy(true); setError(""); setNotice("");
    try {
      const res = await fetch("/api/contractors/link-login", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contractorId: contractor.id }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? "Could not link portal login");
      setNotice(`Portal login linked${json?.email ? ` — ${json.email}` : ""}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not link portal login");
    } finally { setLinkBusy(false); }
  }

  async function addAssignment(e: React.FormEvent) {
    e.preventDefault();
    if (!contractor || !profile || busy) return;
    if (contractor.status === "suspended" || contractor.status === "inactive") {
      setError(`This contractor is ${contractor.status}. Reactivate them before assigning work.`);
      return;
    }
    setBusy(true); setError(""); setNotice("");
    const amount = asForm.amount ? Number(asForm.amount) : null;
    const base = {
      org_id: contractor.org_id ?? profile.org_id, contractor_id: contractor.id,
      title: asForm.title.trim(), client_name: asForm.client_name.trim() || null,
      location: asForm.location.trim() || null,
      start_date: asForm.start_date || null, end_date: asForm.end_date || null,
      amount, payout_amount: amount, contract_id: asForm.contract_id || null,
      status: "assigned", payout_status: "unpaid", created_by: profile.id,
    };
    let { error: err } = await supabase.from("contractor_assignments")
      .insert({ ...base, priority: asForm.priority });
    if (err && /priority|schema cache/i.test(err.message)) {
      ({ error: err } = await supabase.from("contractor_assignments").insert(base));
    }
    setBusy(false);
    if (err) { setError(err.message); return; }
    setAsForm({ title: "", client_name: "", location: "", start_date: "", end_date: "", amount: "", contract_id: "", priority: "normal" });
    setNotice("Assignment added. The contractor sees it in their portal Work tab.");
    load();
  }

  async function updateAssignment(a: AssignmentRow, patch: Record<string, unknown>) {
    const { error: err } = await supabase.from("contractor_assignments").update(patch).eq("id", a.id);
    if (err) setError(err.message);
    else { setNotice("Assignment updated."); load(); }
  }

  async function addNote(e: React.FormEvent) {
    e.preventDefault();
    if (!contractor || !profile || !noteForm.body.trim()) return;
    const { error: err } = await supabase.from("contractor_notes").insert({
      org_id: contractor.org_id ?? profile.org_id, contractor_id: contractor.id,
      author_id: profile.id, body: noteForm.body.trim(),
      visible_to_contractor: noteForm.visible,
    });
    if (err) { setError(/does not exist|schema cache/i.test(err.message)
      ? "Notes need migration 0028_contractor_system.sql — run it in ivibez-test first."
      : err.message); return; }
    setNoteForm({ body: "", visible: false }); setNotice("Note added."); load();
  }

  async function addReview(e: React.FormEvent) {
    e.preventDefault();
    if (!contractor || !profile) return;
    const { error: err } = await supabase.from("contractor_reviews").insert({
      org_id: contractor.org_id ?? profile.org_id, contractor_id: contractor.id,
      rating: Number(reviewForm.rating), comment: reviewForm.comment.trim() || null,
      created_by: profile.id,
    });
    if (err) { setError(/does not exist|schema cache/i.test(err.message)
      ? "Reviews need migration 0028_contractor_system.sql — run it in ivibez-test first."
      : err.message); return; }
    setReviewForm({ rating: "5", comment: "" }); setNotice("Review recorded."); load();
  }

  if (loading || (profile && !loaded)) {
    return <p className="p-8 text-slate-500" role="status">Loading contractor…</p>;
  }
  if (profile && !profile.isManager) {
    // Admin/manager workspace; a contractor's own record is /contractor
    // (this page shows internal notes/payouts for the record).
    return (
      <div className={pageWrap}>
        <Hero eyebrow="Contractor profile" title="Staff only"
          sub="Only owners, admins and managers can open contractor profiles. Contractors: see your Contractor Portal." />
      </div>
    );
  }
  if (!contractor || !r) {
    return (
      <div className={pageWrap}>
        <Hero eyebrow="Contractor profile" title="Not found"
          sub="This contractor was not found, or you do not have access to their record." />
        <ErrorNote error={error} />
        <div><Link href="/contractors" className={btnOutline}>← Back to contractors</Link></div>
      </div>
    );
  }

  const tabs = TABS.map((t) => ({
    ...t,
    badge: t.key === "documents" ? pendingDocs
      : t.key === "work" ? totals.active
      : t.key === "payouts" ? assignments.filter((a) => a.payout_status !== "paid" && a.status !== "cancelled").length
      : undefined,
  }));

  return (
    <div className={pageWrap}>
      <p>
        <Link href="/contractors"
          className="inline-flex min-h-11 items-center font-semibold text-[#15803d] underline">
          ← Back to Contractor Command Center
        </Link>
      </p>

      <Hero
        eyebrow={`Contractor · ${contractor.status}`}
        title={contractor.company_name}
        sub={[contactDisplayName ?? contractor.contact_name, contractor.trade,
          contractor.service_area, contractor.email, contractor.phone]
          .filter(Boolean).join(" · ") || undefined}
        actions={<>
          {contractor.email && (
            <a className={btnOutline} href={`mailto:${contractor.email}`}>Email</a>
          )}
          {contractor.phone && (
            <a className={btnOutline} href={`tel:${contractor.phone}`}>Call</a>
          )}
          <button type="button" className={btnGreenLg} onClick={() => setTab("work")}>
            Assign work
          </button>
        </>}
      >
        <div className="flex flex-wrap items-center gap-5">
          <Avatar name={contractor.company_name} photo={logo} sizeClass="h-16 w-16 text-xl" />
          <div className="rounded-2xl bg-white p-2">
            <ReadinessRing score={r.score} size={72} />
          </div>
          <div className="min-w-56 flex-1">
            <p className="text-sm font-semibold">
              {r.ready ? "✓ Compliant and ready for work" : `Next step: ${r.nextAction}`}
            </p>
            <p className="mt-0.5 text-sm text-slate-200">
              {alerts.length ? alerts.join(" · ") : "No compliance alerts."}
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <ExpiryPill label="Insurance" date={contractor.insurance_expiry} />
              <ExpiryPill label="License" date={contractor.license_expiry} />
              <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${contractor.profile_id ? "bg-emerald-100 text-emerald-900" : "bg-slate-200 text-slate-700"}`}>
                {contractor.profile_id ? "Portal login linked ✓" : "Portal login not linked"}
              </span>
            </div>
          </div>
          <label className="block">
            <span className="mb-1 block text-xs font-bold uppercase tracking-wide text-emerald-300">Status</span>
            <select aria-label="Contractor status" value={contractor.status}
              onChange={(e) => setStatus(e.target.value)}
              className="min-h-11 rounded-xl border border-white/40 bg-white px-3 py-2 text-sm font-semibold text-[#0a1f44]">
              <option value="onboarding">Onboarding</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
              <option value="suspended">Suspended</option>
            </select>
          </label>
        </div>
      </Hero>

      <ErrorNote error={error} />
      {notice && <Notice kind="success">{notice}</Notice>}

      <div className="grid grid-cols-2 gap-4 xl:grid-cols-5">
        <Kpi label="Readiness" tone={r.ready ? "green" : "amber"} value={`${r.score}%`}
          hint={r.ready ? "Required items complete" : r.nextAction} />
        <Kpi label="Active work" value={totals.active + contracts.filter((c) => c.status === "active").length}
          hint={`${contracts.length} contract(s) linked`} />
        <Kpi label="Completed" tone="green" value={totals.completed}
          hint={completionRate != null ? `${completionRate}% completion rate` : "No assignments yet"} />
        <Kpi label="Owed" value={canValues ? money(totals.owed) : "—"}
          hint={canValues ? `${money(totals.paid + contractPaid)} paid to date` : "Admin/manager only"} />
        <Kpi label="Rating" tone="navy"
          value={avgRating != null ? `${avgRating.toFixed(1)} / 5` : "—"}
          hint={reviews.length ? `${reviews.length} review(s)` : "No reviews yet"} />
      </div>

      <Tabs tabs={tabs} active={tab} onChange={setTab} label="Contractor profile sections" />

      {tab === "overview" && (
        <div className="grid items-start gap-6 xl:grid-cols-[1fr_420px]">
          <form className={panel} onSubmit={saveProfile} aria-labelledby="edit-contractor">
            <h2 id="edit-contractor" className={panelTitle}>Company profile</h2>
            <p className="mt-1 text-sm text-slate-500">
              Everything iVIbeZ needs to assign, contact and pay this contractor.
            </p>
            <div className="grid gap-x-4 sm:grid-cols-2">
              <Field label="Company name" required>
                <input className={input} value={edit.company_name}
                  onChange={(e) => setEdit({ ...edit, company_name: e.target.value })} />
              </Field>
              <Field label="Contact name">
                <input className={input} value={edit.contact_name}
                  onChange={(e) => setEdit({ ...edit, contact_name: e.target.value })} />
              </Field>
              <Field label="Email">
                <input type="email" className={input} value={edit.email}
                  onChange={(e) => setEdit({ ...edit, email: e.target.value })} />
              </Field>
              <Field label="Phone">
                <input type="tel" className={input} value={edit.phone}
                  onChange={(e) => setEdit({ ...edit, phone: e.target.value })} />
              </Field>
              <Field label="Trade / services">
                <input className={input} value={edit.trade}
                  onChange={(e) => setEdit({ ...edit, trade: e.target.value })} />
              </Field>
              <Field label="Service area">
                <input className={input} placeholder="MD / DC / VA…" value={edit.service_area}
                  onChange={(e) => setEdit({ ...edit, service_area: e.target.value })} />
              </Field>
              <Field label="Specialties">
                <input className={input} placeholder="Floor care, post-construction…" value={edit.specialties}
                  onChange={(e) => setEdit({ ...edit, specialties: e.target.value })} />
              </Field>
              <Field label="Website">
                <input type="url" className={input} placeholder="https://…" value={edit.website}
                  onChange={(e) => setEdit({ ...edit, website: e.target.value })} />
              </Field>
              <Field label="Crew size">
                <input type="number" min="0" className={input} value={edit.crew_size}
                  onChange={(e) => setEdit({ ...edit, crew_size: e.target.value })} />
              </Field>
              <Field label="Years of experience">
                <input type="number" min="0" className={input} value={edit.years_experience}
                  onChange={(e) => setEdit({ ...edit, years_experience: e.target.value })} />
              </Field>
              <Field label="Insurance expiry">
                <input type="date" className={input} value={edit.insurance_expiry}
                  onChange={(e) => setEdit({ ...edit, insurance_expiry: e.target.value })} />
              </Field>
              <Field label="License expiry">
                <input type="date" className={input} value={edit.license_expiry}
                  onChange={(e) => setEdit({ ...edit, license_expiry: e.target.value })} />
              </Field>
              <Field label="Payout method" hint="Never store bank account numbers here.">
                <input className={input} placeholder="ACH, check…" value={edit.payout_method}
                  onChange={(e) => setEdit({ ...edit, payout_method: e.target.value })} />
              </Field>
              <div className="flex items-end gap-4 pb-1">
                <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
                  <input type="checkbox" className="h-5 w-5" checked={contractor.w9_on_file}
                    onChange={(e) => patchContractor({ w9_on_file: e.target.checked }, "W-9 status updated.")} />
                  W-9 on file
                </label>
                <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
                  <input type="checkbox" className="h-5 w-5" checked={contractor.agreement_signed}
                    onChange={(e) => patchContractor({ agreement_signed: e.target.checked }, "Agreement status updated.")} />
                  Agreement signed
                </label>
              </div>
            </div>
            <p className="mt-3 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-500">
              Internal remarks belong in Notes &amp; Reviews (unshared notes are
              admin/manager-only). They are never stored on the contractor record
              itself, which the contractor login can read.
            </p>
            <div className="mt-5 flex flex-wrap gap-2">
              <button type="submit" className={btnNavy} disabled={busy}>
                {busy ? "Saving…" : "Save profile"}
              </button>
              {!contractor.profile_id && profile?.isAdmin && (
                <button type="button" className={btnOutline} disabled={linkBusy} onClick={linkPortalLogin}>
                  {linkBusy ? "Linking…" : "Link portal login"}
                </button>
              )}
              <Link href="/invitations" className={btnOutline}>Invite to portal</Link>
            </div>
            {!contractor.profile_id && (
              <p className="mt-3 text-xs text-slate-500">
                No portal login yet. Invite them (role: Contractor) or, if they
                already signed up with this email, use Link portal login. It also
                links automatically when they sign in.
              </p>
            )}
          </form>

          <div className="space-y-6">
            <section className={panel} aria-labelledby="readiness-heading">
              <h2 id="readiness-heading" className={panelTitle}>Onboarding checklist</h2>
              <div className="mt-3"><ProgressBar value={r.score} label="Readiness" /></div>
              <div className="mt-2"><Checklist items={r.items} /></div>
              <div className="mt-4 flex flex-wrap gap-2">
                <button type="button" className={btnGreenLg} onClick={() => setTab("documents")}>
                  Documents &amp; agreement
                </button>
                {contractor.status !== "active" && (
                  <button type="button" className={btnOutline} onClick={() => setStatus("active")}>
                    Mark active
                  </button>
                )}
              </div>
            </section>
            <section className={panel} aria-labelledby="snapshot-heading">
              <h2 id="snapshot-heading" className={panelTitle}>Snapshot</h2>
              <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
                {([
                  ["Uploaded documents", String(docs.length)],
                  ["Pending review", String(pendingDocs)],
                  ["Contracts", String(contracts.length)],
                  ["Assignments", String(assignments.length)],
                  ["Paid to date", canValues ? money(totals.paid + contractPaid) : "—"],
                  ["Owed", canValues ? money(totals.owed) : "—"],
                  ["Crew / experience",
                    [contractor.crew_size ? `${contractor.crew_size} crew` : null,
                     contractor.years_experience ? `${contractor.years_experience} yrs` : null]
                      .filter(Boolean).join(" · ") || "—"],
                  ["Record created", fmtDate(contractor.created_at)],
                ] as [string, string][]).map(([k, v]) => (
                  <div key={k} className="rounded-xl bg-slate-50 p-3">
                    <dt className="text-[11px] font-bold uppercase tracking-wide text-slate-500">{k}</dt>
                    <dd className="mt-0.5 font-semibold text-[#0a1f44]">{v}</dd>
                  </div>
                ))}
              </dl>
            </section>
          </div>
        </div>
      )}

      {tab === "documents" && (
        <div className="grid items-start gap-6 2xl:grid-cols-2">
          <section className={panel} aria-label="Uploaded Documents">
            <ContractorDocumentsPanel contractor={contractor}
              isAdmin={Boolean(profile?.isAdmin)} onChanged={load} />
          </section>
          <section className={panel} aria-label="Subcontractor agreement">
            {profile?.isAdmin ? (
              <ContractorAgreementAdmin contractor={contractor} onChanged={load} />
            ) : (
              <>
                <h2 className={panelTitle}>Subcontractor agreement</h2>
                <p className="mt-2 text-sm text-slate-600">
                  Agreement sending and signing is admin-only. Current status:{" "}
                  <strong>{contractor.agreement_signed ? "signed ✓" : "not signed yet"}</strong>.
                </p>
              </>
            )}
          </section>
        </div>
      )}

      {tab === "work" && (
        <div className="space-y-6">
          <section className={panel} aria-labelledby="contracts-heading">
            <h2 id="contracts-heading" className={panelTitle}>Linked contracts</h2>
            {contracts.length === 0
              ? <Empty text="No contracts linked yet. Assign this contractor on a contract, or add an assignment below." />
              : <ul className="mt-4 grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
                  {contracts.map((c) => (
                    <li key={c.id}>
                      <Link href={`/contracts/${c.id}`}
                        className="block h-full rounded-2xl border border-slate-200 p-4 transition hover:border-emerald-600 hover:shadow-md focus-visible:outline-2 focus-visible:outline-emerald-700">
                        <span className="block font-bold text-[#0a1f44]">{c.title || "Contract"}</span>
                        <span className="text-xs text-slate-500">
                          {[c.contract_number, c.location,
                            c.period_start ? `${fmtDate(c.period_start)} – ${fmtDate(c.period_end)}` : null]
                            .filter(Boolean).join(" · ")}
                        </span>
                        <span className="mt-3 block">
                          <ProgressBar value={Number(c.progress_percentage ?? 0)} label="Progress" />
                        </span>
                        <span className="mt-2 flex flex-wrap gap-1.5 text-xs font-semibold capitalize">
                          <span className="rounded-full bg-slate-100 px-2.5 py-1">{(c.status ?? "—").replaceAll("_", " ")}</span>
                          <span className="rounded-full bg-slate-100 px-2.5 py-1">{(c.completion_status ?? "not submitted").replaceAll("_", " ")}</span>
                          <span className="rounded-full bg-slate-100 px-2.5 py-1">Pay: {(c.payment_status ?? "pending").replaceAll("_", " ")}</span>
                          {canValues && <span className="ml-auto text-sm font-bold text-[#0a1f44]">{money(c.final_amount)}</span>}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>}
          </section>

          <div className="grid items-start gap-6 xl:grid-cols-[1fr_420px]">
            <section className={panel} aria-labelledby="assignments-heading">
              <h2 id="assignments-heading" className={panelTitle}>Assignments</h2>
              {assignments.length === 0
                ? <Empty text="No assignments yet." />
                : <ul className="mt-4 space-y-3">
                    {assignments.map((a) => (
                      <li key={a.id} className="rounded-2xl border border-slate-200 p-4">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-[#0a1f44]">{a.title}</span>
                          <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold capitalize">{a.status.replaceAll("_", " ")}</span>
                          <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold capitalize">Payout {a.payout_status}</span>
                          {canValues && <span className="ml-auto font-bold text-[#0a1f44]">{money(assignmentValue(a))}</span>}
                        </div>
                        <p className="mt-1 text-xs text-slate-500">
                          {[a.client_name, a.location,
                            a.start_date ? `${fmtDate(a.start_date)} – ${fmtDate(a.end_date)}` : null,
                            a.paid_at ? `paid ${fmtDate(a.paid_at)}` : null]
                            .filter(Boolean).join(" · ")}
                        </p>
                        <div className="mt-3 flex flex-wrap gap-2">
                          {a.status === "assigned" && (
                            <button type="button" className={btnOutline}
                              onClick={() => updateAssignment(a, { status: "in_progress" })}>Start work</button>)}
                          {a.status === "in_progress" && (
                            <button type="button" className={btnGreenLg}
                              onClick={() => updateAssignment(a, { status: "completed" })}>Mark completed</button>)}
                          {a.status !== "cancelled" && a.status !== "completed" && (
                            <button type="button" className={btnOutline}
                              onClick={() => updateAssignment(a, { status: "cancelled" })}>Cancel</button>)}
                          {a.payout_status !== "paid" && a.status !== "cancelled" && (
                            <button type="button" className={btnNavy}
                              onClick={() => updateAssignment(a, { payout_status: "paid", paid_at: new Date().toISOString() })}>
                              Mark payout paid
                            </button>)}
                        </div>
                      </li>
                    ))}
                  </ul>}
            </section>

            <form className={panel} onSubmit={addAssignment} aria-labelledby="add-assignment">
              <h2 id="add-assignment" className={panelTitle}>Assign work</h2>
              {!r.ready && (
                <p className="mt-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  Heads up: required compliance items are incomplete ({alerts.join(" · ")}).
                </p>
              )}
              <Field label="Assignment title" required>
                <input className={input} value={asForm.title}
                  onChange={(e) => setAsForm({ ...asForm, title: e.target.value })} />
              </Field>
              <div className="grid grid-cols-2 gap-x-3">
                <Field label="Client">
                  <input className={input} value={asForm.client_name}
                    onChange={(e) => setAsForm({ ...asForm, client_name: e.target.value })} />
                </Field>
                <Field label="Location">
                  <input className={input} value={asForm.location}
                    onChange={(e) => setAsForm({ ...asForm, location: e.target.value })} />
                </Field>
                <Field label="Start">
                  <input type="date" className={input} value={asForm.start_date}
                    onChange={(e) => setAsForm({ ...asForm, start_date: e.target.value })} />
                </Field>
                <Field label="End">
                  <input type="date" className={input} value={asForm.end_date}
                    onChange={(e) => setAsForm({ ...asForm, end_date: e.target.value })} />
                </Field>
              </div>
              <Field label="Payout amount ($)">
                <input type="number" min="0" step="0.01" className={input} value={asForm.amount}
                  onChange={(e) => setAsForm({ ...asForm, amount: e.target.value })} />
              </Field>
              <Field label="Priority">
                <select className={input} value={asForm.priority}
                  onChange={(e) => setAsForm({ ...asForm, priority: e.target.value })}>
                  <option value="low">Low</option><option value="normal">Normal</option>
                  <option value="high">High</option><option value="urgent">Urgent</option>
                </select>
              </Field>
              <Field label="Link to contract" hint="For budget and profit tracking.">
                <select className={input} value={asForm.contract_id}
                  onChange={(e) => setAsForm({ ...asForm, contract_id: e.target.value })}>
                  <option value="">Not linked to a contract</option>
                  {contractOptions.map((c) => (
                    <option key={c.id} value={c.id}>
                      {[c.contract_number, c.title].filter(Boolean).join(" — ") || "Contract"}
                    </option>
                  ))}
                </select>
              </Field>
              <button type="submit" className={`${btnGreenLg} mt-5 w-full`} disabled={busy}>
                {busy ? "Assigning…" : "Add assignment"}
              </button>
            </form>
          </div>
        </div>
      )}

      {tab === "payouts" && (
        <section className={panel} aria-labelledby="payouts-heading">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="payouts-heading" className={panelTitle}>Payouts</h2>
            <button type="button" className={btnOutline}
              onClick={() => downloadCsv(`${contractor.company_name}-payouts.csv`, [
                ["Type", "For", "Amount", "Status", "Paid date"],
                ...assignments.map((a) => ["Assignment", a.title, assignmentValue(a).toFixed(2), a.payout_status, a.paid_at ?? ""]),
                ...payments.map((p) => ["Contract payment", p.payment_method ?? "", Number(p.amount ?? 0).toFixed(2), p.payment_status ?? "", p.paid_at ?? ""]),
              ])}>
              Export CSV
            </button>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Kpi label="Owed" value={canValues ? money(totals.owed) : "—"} tone={totals.owed ? "amber" : "green"} />
            <Kpi label="Assignment payouts paid" value={canValues ? money(totals.paid) : "—"} tone="green" />
            <Kpi label="Contract payments paid" value={canValues ? money(contractPaid) : "—"} />
            <Kpi label="Payout method" value={contractor.payout_method ?? "Not set"} />
          </div>
          {assignments.length === 0 && payments.length === 0
            ? <Empty text="No payouts yet. Assignment and contract payments will appear here." />
            : <div tabIndex={0} role="region" aria-label="Scrollable payouts table"
                className="mt-5 overflow-x-auto rounded-2xl border border-slate-200">
                <table className="w-full min-w-[720px] text-left text-sm">
                  <caption className="sr-only">Payouts for {contractor.company_name}</caption>
                  <thead><tr className="border-b bg-[#0a1f44] text-xs uppercase tracking-wide text-white">
                    <th scope="col" className="px-4 py-3">For</th>
                    <th scope="col" className="px-4 py-3">Amount</th>
                    <th scope="col" className="px-4 py-3">Status</th>
                    <th scope="col" className="px-4 py-3">Paid</th>
                    <th scope="col" className="px-4 py-3">Action</th>
                  </tr></thead>
                  <tbody>
                    {assignments.map((a) => (
                      <tr key={`a-${a.id}`} className="border-b hover:bg-emerald-50/50">
                        <td className="px-4 py-3 font-medium">{a.title}
                          <span className="block text-xs text-slate-500">Assignment</span></td>
                        <td className="px-4 py-3 font-semibold">{canValues ? money(assignmentValue(a)) : "—"}</td>
                        <td className="px-4 py-3 capitalize">{a.payout_status}</td>
                        <td className="px-4 py-3">{fmtDate(a.paid_at)}</td>
                        <td className="px-4 py-3">
                          {a.payout_status !== "paid" && a.status !== "cancelled" && (
                            <button type="button" className={btnOutline}
                              onClick={() => updateAssignment(a, { payout_status: "paid", paid_at: new Date().toISOString() })}>
                              Mark paid
                            </button>)}
                        </td>
                      </tr>
                    ))}
                    {payments.map((p) => (
                      <tr key={`p-${p.id}`} className="border-b hover:bg-emerald-50/50">
                        <td className="px-4 py-3 font-medium">Contract payment
                          <span className="block text-xs text-slate-500">{p.payment_method ?? ""}</span></td>
                        <td className="px-4 py-3 font-semibold">{canValues ? money(p.amount) : "—"}</td>
                        <td className="px-4 py-3 capitalize">{(p.payment_status ?? "—").replaceAll("_", " ")}</td>
                        <td className="px-4 py-3">{fmtDate(p.paid_at ?? p.created_at)}</td>
                        <td className="px-4 py-3" />
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>}
        </section>
      )}

      {tab === "performance" && (
        <div className="grid items-start gap-6 xl:grid-cols-2">
          <section className={panel} aria-labelledby="perf-heading">
            <h2 id="perf-heading" className={panelTitle}>Performance</h2>
            <div className="mt-4 space-y-4">
              <ProgressBar value={r.score} label="Compliance readiness" />
              <ProgressBar value={completionRate ?? 0}
                label={`Assignment completion${completionRate == null ? " (no assignments yet)" : ""}`} />
              <ProgressBar value={contracts.length
                ? contracts.reduce((s, c) => s + Number(c.progress_percentage ?? 0), 0) / contracts.length : 0}
                label="Average contract progress" />
            </div>
            <dl className="mt-5 grid grid-cols-2 gap-3 text-sm">
              {([
                ["Assignments total", String(assignments.length)],
                ["Completed", String(totals.completed)],
                ["Cancelled", String(assignments.filter((a) => a.status === "cancelled").length)],
                ["Contracts linked", String(contracts.length)],
                ["Documents uploaded", String(docs.length)],
                ["Average rating", avgRating != null ? `${avgRating.toFixed(1)} / 5` : "—"],
              ] as [string, string][]).map(([k, v]) => (
                <div key={k} className="rounded-xl bg-slate-50 p-3">
                  <dt className="text-[11px] font-bold uppercase tracking-wide text-slate-500">{k}</dt>
                  <dd className="mt-0.5 text-lg font-bold text-[#0a1f44]">{v}</dd>
                </div>
              ))}
            </dl>
          </section>
          <section className={panel} aria-labelledby="reviews-heading">
            <h2 id="reviews-heading" className={panelTitle}>Reviews</h2>
            {!notesReady && (
              <p className="mt-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
                Reviews need migration 0028 — run it in ivibez-test first, then production.
              </p>
            )}
            {reviews.length === 0
              ? <Empty text="No reviews yet. Rate completed work to build a track record." />
              : <ul className="mt-3 space-y-3">
                  {reviews.map((rev) => (
                    <li key={rev.id} className="rounded-2xl border border-slate-200 p-4">
                      <p className="font-bold text-[#0a1f44]" aria-label={`Rated ${rev.rating} of 5`}>
                        {"★".repeat(rev.rating)}<span className="text-slate-300">{"★".repeat(5 - rev.rating)}</span>
                        <span className="ml-2 text-xs font-medium text-slate-500">{fmtDate(rev.created_at)}</span>
                      </p>
                      {rev.comment && <p className="mt-1 whitespace-pre-wrap text-sm text-slate-700">{rev.comment}</p>}
                    </li>
                  ))}
                </ul>}
            <form onSubmit={addReview} className="mt-4 border-t border-slate-100 pt-2">
              <div className="grid grid-cols-[140px_1fr] gap-x-3">
                <Field label="Rating">
                  <select className={input} value={reviewForm.rating}
                    onChange={(e) => setReviewForm({ ...reviewForm, rating: e.target.value })}>
                    {[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{n} / 5</option>)}
                  </select>
                </Field>
                <Field label="Comment">
                  <input className={input} placeholder="Quality, timeliness, communication…"
                    value={reviewForm.comment}
                    onChange={(e) => setReviewForm({ ...reviewForm, comment: e.target.value })} />
                </Field>
              </div>
              <button type="submit" className={`${btnNavy} mt-4`}>Record review</button>
            </form>
          </section>
        </div>
      )}

      {tab === "activity" && (
        <div className="grid items-start gap-6 xl:grid-cols-[1fr_420px]">
          <section className={panel} aria-labelledby="timeline-heading">
            <h2 id="timeline-heading" className={panelTitle}>Activity timeline</h2>
            <ol className="mt-4 space-y-0">
              {[
                ...notes.map((n) => ({
                  id: `n-${n.id}`, at: n.created_at, title: n.visible_to_contractor ? "Note shared with contractor" : "Internal note",
                  body: n.body,
                })),
                ...docs.map((d) => ({
                  id: `d-${d.id}`, at: d.created_at ?? "", title: `Document: ${d.title}`,
                  body: `${d.doc_type} · ${d.review_status ?? d.status}${d.expiry_date ? ` · expires ${fmtDate(d.expiry_date)}` : ""}`,
                })),
                ...assignments.map((a) => ({
                  id: `a-${a.id}`, at: a.created_at ?? "", title: `Assignment: ${a.title}`,
                  body: `${a.status.replaceAll("_", " ")} · payout ${a.payout_status}`,
                })),
                ...reviews.map((rev) => ({
                  id: `r-${rev.id}`, at: rev.created_at, title: `Review ${rev.rating}/5`,
                  body: rev.comment ?? "",
                })),
              ].sort((x, y) => (y.at || "").localeCompare(x.at || "")).map((item) => (
                <li key={item.id} className="relative border-l-2 border-emerald-200 pb-5 pl-5 last:pb-0">
                  <span aria-hidden="true" className="absolute -left-[7px] top-1 h-3 w-3 rounded-full bg-[#15803d]" />
                  <p className="text-sm font-bold text-[#0a1f44]">{item.title}</p>
                  <p className="text-xs text-slate-500">{item.at ? fmtDate(item.at) : ""}</p>
                  {item.body && <p className="mt-0.5 whitespace-pre-wrap break-words text-sm text-slate-700">{item.body}</p>}
                </li>
              ))}
            </ol>
            {notes.length + docs.length + assignments.length + reviews.length === 0 && (
              <Empty text="No activity yet." />
            )}
          </section>
          <form className={panel} onSubmit={addNote} aria-labelledby="add-note">
            <h2 id="add-note" className={panelTitle}>Add note</h2>
            {!notesReady && (
              <p className="mt-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
                Notes need migration 0028 — run it in ivibez-test first, then production.
              </p>
            )}
            <Field label="Note" required>
              <textarea className={input} rows={4} value={noteForm.body}
                onChange={(e) => setNoteForm({ ...noteForm, body: e.target.value })} />
            </Field>
            <label className="mt-3 flex min-h-11 items-center gap-2 text-sm font-medium">
              <input type="checkbox" className="h-5 w-5" checked={noteForm.visible}
                onChange={(e) => setNoteForm({ ...noteForm, visible: e.target.checked })} />
              Share with contractor in their portal
            </label>
            <button type="submit" className={`${btnGreenLg} mt-3 w-full`}>Add note</button>
          </form>
        </div>
      )}
    </div>
  );
}
