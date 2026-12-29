"use client";

// Contractor portal: own contractor record (profile_id, falling back to a
// matching email), assignments, documents/expiry, payouts (assignment
// payouts + contract_payments where vendor_id = user), and profile edit.
// RLS (0004): a contractor login sees/updates only the row whose
// profile_id = auth.uid(); an email-only match stays invisible until an
// admin links profile_id (or 0006 adds an email policy) — empty state
// below says so instead of pretending.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  supabase, useProfile, input, btnGreen, card, Field,
  PageHeader, Stat, Badge, Empty, ErrorNote, money, fmtDate,
} from "@/app/components/backoffice/shared";
import { ContractorDocumentsPanel } from "@/app/components/backoffice/contractor-documents";
import { ContractorAgreementPortal } from "@/app/components/backoffice/contractor-agreement";

type Contractor = {
  id: string; org_id: string | null; profile_id: string | null;
  company_name: string; contact_name: string | null; email: string | null;
  phone: string | null; trade: string | null; status: string;
  w9_on_file: boolean; agreement_signed: boolean;
  insurance_expiry: string | null; license_expiry: string | null;
  payout_method: string | null;
};
type Doc = {
  id: string; doc_type: string; title: string; expiry_date: string | null;
  file_url: string | null; status: string;
};
type Assignment = {
  id: string; title: string; client_name: string | null; location: string | null;
  start_date: string | null; end_date: string | null; amount: number | null;
  status: string; payout_status: string; payout_amount: number | null;
  paid_at: string | null;
};
type ContractPayment = {
  id: string; amount: number | null; payment_status: string | null;
  payment_method: string | null; paid_at: string | null; created_at: string | null;
};

const escLike = (v: string) => v.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
const soon = (d: string | null) => !!d && new Date(d).getTime() < Date.now() + 30 * 864e5;

export default function ContractorPortalPage() {
  const { profile, loading } = useProfile();
  const [contractor, setContractor] = useState<Contractor | null>(null);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [payments, setPayments] = useState<ContractPayment[]>([]);
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState({ company_name: "", contact_name: "", phone: "", trade: "", payout_method: "" });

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
      .select("*").eq("profile_id", profile.id).maybeSingle();
    if (!own && !err && profile.email) {
      const byEmail = await supabase.from("contractors").select("*")
        .ilike("email", escLike(profile.email))
        .order("created_at", { ascending: true }).limit(1).maybeSingle();
      own = byEmail.data; err = byEmail.error;
    }
    if (err) { setError(err.message); return; }
    setError("");
    setContractor(own ?? null);
    if (own) setEdit({
      company_name: own.company_name ?? "", contact_name: own.contact_name ?? "",
      phone: own.phone ?? "", trade: own.trade ?? "", payout_method: own.payout_method ?? "",
    });
    const [p, d, a] = await Promise.all([
      supabase.from("contract_payments").select("*").eq("vendor_id", profile.id)
        .order("created_at", { ascending: false }),
      own ? supabase.from("contractor_documents").select("*").eq("contractor_id", own.id)
        .order("expiry_date", { ascending: true, nullsFirst: false })
        : Promise.resolve({ data: [], error: null }),
      own ? supabase.from("contractor_assignments").select("*").eq("contractor_id", own.id)
        .order("start_date", { ascending: false, nullsFirst: false })
        : Promise.resolve({ data: [], error: null }),
    ]);
    setPayments(p.error ? [] : (p.data ?? []));
    setDocs(d.error ? [] : (d.data ?? []));
    setAssignments(a.error ? [] : (a.data ?? []));
  }, [profile]);

  useEffect(() => { if (profile) load(); }, [profile, load]);

  const q = search.trim().toLowerCase();
  const shownAssignments = useMemo(() => assignments.filter((a) =>
    !q || [a.title, a.client_name, a.location, a.status, a.payout_status]
      .some((v) => v?.toLowerCase().includes(q))), [assignments, q]);
  const paidOut = assignments.filter((a) => a.payout_status === "paid")
    .reduce((s, a) => s + Number(a.payout_amount ?? a.amount ?? 0), 0)
    + payments.filter((p) => p.payment_status === "paid")
      .reduce((s, p) => s + Number(p.amount ?? 0), 0);
  const owed = assignments
    .filter((a) => a.payout_status !== "paid" && a.status !== "cancelled")
    .reduce((s, a) => s + Number(a.payout_amount ?? a.amount ?? 0), 0);
  const expiring = docs.filter((d) => soon(d.expiry_date)).length
    + (contractor && soon(contractor.insurance_expiry) ? 1 : 0)
    + (contractor && soon(contractor.license_expiry) ? 1 : 0);

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!contractor || busy) return;
    setBusy(true); setError(""); setNotice("");
    // Only self-service fields; status / W-9 / agreement / expiry stay admin-set.
    const { error: err } = await supabase.from("contractors").update({
      company_name: edit.company_name.trim(),
      contact_name: edit.contact_name.trim() || null,
      phone: edit.phone.trim() || null,
      trade: edit.trade.trim() || null,
      payout_method: edit.payout_method.trim() || null,
    }).eq("id", contractor.id);
    setBusy(false);
    if (err) { setError(err.message); return; }
    setNotice("Profile saved.");
    load();
  }

  if (loading) return <p className="p-8 text-slate-500">Loading…</p>;
  if (!profile) return <div className="mx-auto max-w-3xl p-6"><Empty text="Sign in to see your contractor portal." /></div>;

  return (
    <div className="mx-auto max-w-7xl p-4 sm:p-6">
      <PageHeader title="Contractor portal"
        sub="Your assignments, uploaded documents, payouts and company profile." />
      <ErrorNote error={error} />
      {notice && <p role="status" className="mb-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</p>}

      {!contractor ? (
        <div className={card}>
          <h2 className="font-bold text-[#0a1f44]">No contractor record linked to this login yet</h2>
          <p className="mt-2 text-sm text-slate-600">
            We could not find a contractor record for {profile.email ?? "this account"}.
            If you already work with iVIbeZ, ask an admin to link your contractor
            record to this login. New to iVIbeZ? Apply to join our vendor network.
          </p>
          <Link href="/contractor-apply"
            className="mt-4 inline-block rounded bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800">
            Apply as a contractor
          </Link>
          {payments.length > 0 && (
            <p className="mt-4 text-sm text-slate-600">
              Contract payments on file for this login: {payments.length} (
              {money(payments.reduce((s, p) => s + Number(p.amount ?? 0), 0))} total).
            </p>
          )}
        </div>
      ) : (
        <>
          <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Stat label="Active assignments"
              value={assignments.filter((a) => ["assigned", "in_progress"].includes(a.status)).length} accent />
            <Stat label="Payouts owed to you" value={money(owed)} />
            <Stat label="Paid out" value={money(paidOut)} />
            <Stat label="Expiring in 30 days" value={expiring} />
          </div>

          <div className="mb-6">
            <label htmlFor="contractor-search" className="sr-only">Search assignments and documents</label>
            <input id="contractor-search" type="search" className={`${input} sm:max-w-xs`}
              placeholder="Search assignments, uploaded documents…"
              value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>

          <div className="grid items-start gap-6 lg:grid-cols-[1fr_380px]">
            <div className="min-w-0 space-y-6">
              <section className={card} aria-labelledby="contractor-assignments">
                <h2 id="contractor-assignments" className="font-bold text-[#0a1f44]">My assignments</h2>
                {shownAssignments.length === 0
                  ? <Empty text={assignments.length ? "No assignments match your search." : "No assignments yet. New work assigned to you will appear here."} />
                  : <ul className="mt-4 space-y-4">
                      {shownAssignments.map((a) => (
                        <li key={a.id} className="rounded border border-slate-200 p-4">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-[#0a1f44]">{a.title}</span>
                            <Badge text={a.status} /><Badge text={a.payout_status} />
                            <span className="ml-auto font-semibold">{money(a.payout_amount ?? a.amount)}</span>
                          </div>
                          <p className="mt-1 text-xs text-slate-500">
                            {[a.client_name, a.location,
                              a.start_date ? `${fmtDate(a.start_date)} – ${fmtDate(a.end_date)}` : null,
                              a.paid_at ? `paid ${fmtDate(a.paid_at)}` : null]
                              .filter(Boolean).join(" · ")}
                          </p>
                        </li>
                      ))}
                    </ul>}
              </section>

              <section className={card} aria-labelledby="contractor-payouts">
                <h2 id="contractor-payouts" className="font-bold text-[#0a1f44]">Payouts</h2>
                {assignments.length === 0 && payments.length === 0
                  ? <Empty text="No payouts yet." />
                  : <div tabIndex={0} role="region" aria-label="Scrollable payouts table" className="mt-3 overflow-x-auto">
                      <table className="w-full text-left text-sm">
                        <caption className="sr-only">Assignment and contract payouts</caption>
                        <thead><tr className="border-b bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                          <th scope="col" className="px-3 py-2">For</th>
                          <th scope="col" className="px-3 py-2">Amount</th>
                          <th scope="col" className="px-3 py-2">Status</th>
                          <th scope="col" className="px-3 py-2">Paid</th>
                        </tr></thead>
                        <tbody>
                          {shownAssignments.map((a) => (
                            <tr key={`a-${a.id}`} className="border-b">
                              <td className="px-3 py-2">{a.title}</td>
                              <td className="px-3 py-2">{money(a.payout_amount ?? a.amount)}</td>
                              <td className="px-3 py-2"><Badge text={a.payout_status} /></td>
                              <td className="px-3 py-2">{fmtDate(a.paid_at)}</td>
                            </tr>
                          ))}
                          {payments.map((p) => (
                            <tr key={`p-${p.id}`} className="border-b">
                              <td className="px-3 py-2">Contract payment{p.payment_method ? ` (${p.payment_method})` : ""}</td>
                              <td className="px-3 py-2">{money(p.amount)}</td>
                              <td className="px-3 py-2">{p.payment_status ? <Badge text={p.payment_status} /> : "—"}</td>
                              <td className="px-3 py-2">{fmtDate(p.paid_at ?? p.created_at)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>}
              </section>

              <section className={card} aria-labelledby="contractor-docs">
                <ContractorDocumentsPanel contractor={contractor} isAdmin={false} onChanged={load} />
              </section>

              <section className={card} aria-labelledby="contractor-agreement">
                <h2 id="contractor-agreement" className="sr-only">Subcontractor agreement</h2>
                <ContractorAgreementPortal contractorId={contractor.id}
                  agreementSigned={contractor.agreement_signed} onChanged={load} />
              </section>
            </div>

            <form className={card} onSubmit={saveProfile} aria-labelledby="contractor-profile">
              <h2 id="contractor-profile" className="text-lg font-bold text-[#0a1f44]">{contractor.company_name}</h2>
              <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-slate-500">
                <Badge text={contractor.status} /> <span>{contractor.email ?? "—"}</span>
              </p>
              <Field label="Company name" required>
                <input className={input} autoComplete="organization" value={edit.company_name}
                  onChange={(e) => setEdit({ ...edit, company_name: e.target.value })} />
              </Field>
              <Field label="Contact name">
                <input className={input} autoComplete="name" value={edit.contact_name}
                  onChange={(e) => setEdit({ ...edit, contact_name: e.target.value })} />
              </Field>
              <Field label="Phone">
                <input type="tel" className={input} autoComplete="tel" value={edit.phone}
                  onChange={(e) => setEdit({ ...edit, phone: e.target.value })} />
              </Field>
              <Field label="Trade / services">
                <input className={input} value={edit.trade} placeholder="Janitorial, waste, shredding…"
                  onChange={(e) => setEdit({ ...edit, trade: e.target.value })} />
              </Field>
              <Field label="Payout method" hint="How you prefer to be paid, e.g. ACH or check. Never enter bank account numbers here.">
                <input className={input} value={edit.payout_method} placeholder="ACH, check…"
                  onChange={(e) => setEdit({ ...edit, payout_method: e.target.value })} />
              </Field>
              <button className={`${btnGreen} mt-5 w-full`} type="submit" disabled={busy}>
                {busy ? "Saving…" : "Save profile"}
              </button>
              <p className="mt-3 text-xs text-slate-500">
                Status, W-9, agreement and expiry dates are confirmed by iVIbeZ admin.
              </p>
            </form>
          </div>
        </>
      )}
    </div>
  );
}
