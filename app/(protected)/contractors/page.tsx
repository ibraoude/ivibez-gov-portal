"use client";

// Contractors/vendors: onboarding checklist, documents + cert/insurance
// expiry, assignments, payout status. Managers manage; a contractor with a
// login sees only their own record, documents and assignments (RLS).

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { displayName, hasRealName, type NameLike } from "@/lib/display-name";
import {
  supabase, useProfile, input, label, btnPrimary, btnGreen, btnGhost, card,
  PageHeader, Stat, Badge, Empty, ErrorNote, money, fmtDate,
} from "@/app/components/backoffice/shared";

type Contractor = {
  id: string; profile_id: string | null;
  company_name: string; contact_name: string | null; email: string | null;
  phone: string | null; trade: string | null; status: string; w9_on_file: boolean;
  agreement_signed: boolean; insurance_expiry: string | null; license_expiry: string | null;
  payout_method: string | null;
};
type Doc = { id: string; contractor_id: string; doc_type: string; title: string; expiry_date: string | null; file_url: string | null; status: string };
type Assignment = {
  id: string; contractor_id: string; title: string; client_name: string | null;
  location: string | null; start_date: string | null; end_date: string | null;
  amount: number | null; status: string; payout_status: string; payout_amount: number | null;
};

const soon = (d: string | null) =>
  !!d && new Date(d).getTime() < Date.now() + 30 * 864e5;

export default function ContractorsPage() {
  const { profile, loading } = useProfile();
  const [contractors, setContractors] = useState<Contractor[]>([]);
  const [profileNames, setProfileNames] = useState<Record<string, NameLike>>({});
  const [docs, setDocs] = useState<Doc[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [selected, setSelected] = useState<Contractor | null>(null);
  const [error, setError] = useState("");
  const [form, setForm] = useState({ company_name: "", contact_name: "", email: "", phone: "", trade: "", payout_method: "" });
  const [docForm, setDocForm] = useState({ doc_type: "insurance", title: "", expiry_date: "", file_url: "" });
  const [asForm, setAsForm] = useState({ title: "", client_name: "", location: "", start_date: "", end_date: "", amount: "" });

  const load = useCallback(async () => {
    const [c, d, a] = await Promise.all([
      supabase.from("contractors").select("*").order("company_name"),
      supabase.from("contractor_documents").select("*").order("expiry_date", { ascending: true, nullsFirst: false }),
      supabase.from("contractor_assignments").select("*").order("created_at", { ascending: false }),
    ]);
    if (c.error) setError(c.error.message); else { setContractors(c.data ?? []); setError(""); }
    const profileIds = (c.data ?? [])
      .map((r: Contractor) => r.profile_id)
      .filter((id: string | null): id is string => Boolean(id));
    if (profileIds.length > 0) {
      // Linked-login names via profiles_directory (0016: base profiles
      // are self/admin-only; a manager managing their contractors still
      // gets names, never email/phone).
      const { data: nameRows } = await supabase.from("profiles_directory")
        .select("id, first_name, last_name, full_name")
        .in("id", profileIds);
      const names: Record<string, NameLike> = {};
      (nameRows ?? []).forEach((r: { id: string } & NonNullable<NameLike>) => {
        names[r.id] = r;
      });
      setProfileNames(names);
    } else {
      setProfileNames({});
    }
    if (!d.error) setDocs(d.data ?? []);
    if (!a.error) setAssignments(a.data ?? []);
  }, []);

  useEffect(() => { if (profile) load(); }, [profile, load]);

  // Actual contact full name from the linked profile when known.
  const contactName = (c: Contractor) => {
    const linked = c.profile_id ? profileNames[c.profile_id] : null;
    return hasRealName(linked) ? displayName(linked) : (c.contact_name ?? "");
  };

  const expiring = useMemo(() =>
    contractors.filter((c) => soon(c.insurance_expiry) || soon(c.license_expiry)).length +
    docs.filter((d) => soon(d.expiry_date)).length,
  [contractors, docs]);

  async function addContractor(e: React.FormEvent) {
    e.preventDefault();
    if (!profile?.org_id) { setError("Your account has no organization yet."); return; }
    const { error: err } = await supabase.from("contractors").insert({
      org_id: profile.org_id, company_name: form.company_name.trim(),
      contact_name: form.contact_name || null, email: form.email || null,
      phone: form.phone || null, trade: form.trade || null,
      payout_method: form.payout_method || null, status: "onboarding", created_by: profile.id,
    });
    if (err) { setError(err.message); return; }
    setForm({ company_name: "", contact_name: "", email: "", phone: "", trade: "", payout_method: "" });
    load();
  }

  async function updateContractor(c: Contractor, patch: Partial<Contractor>) {
    const { error: err } = await supabase.from("contractors").update(patch).eq("id", c.id);
    if (err) { setError(err.message); return; }
    const updated = { ...c, ...patch };
    setSelected(updated);
    setContractors((prev) => prev.map((x) => (x.id === c.id ? updated : x)));
  }

  async function addDoc(e: React.FormEvent) {
    e.preventDefault();
    if (!selected || !profile) return;
    const { error: err } = await supabase.from("contractor_documents").insert({
      org_id: profile.org_id, contractor_id: selected.id, doc_type: docForm.doc_type,
      title: docForm.title.trim(), expiry_date: docForm.expiry_date || null,
      file_url: docForm.file_url || null, status: "received", created_by: profile.id,
    });
    if (err) { setError(err.message); return; }
    setDocForm({ doc_type: "insurance", title: "", expiry_date: "", file_url: "" });
    load();
  }

  async function addAssignment(e: React.FormEvent) {
    e.preventDefault();
    if (!selected || !profile) return;
    const { error: err } = await supabase.from("contractor_assignments").insert({
      org_id: profile.org_id, contractor_id: selected.id, title: asForm.title.trim(),
      client_name: asForm.client_name || null, location: asForm.location || null,
      start_date: asForm.start_date || null, end_date: asForm.end_date || null,
      amount: asForm.amount ? Number(asForm.amount) : null,
      payout_amount: asForm.amount ? Number(asForm.amount) : null,
      status: "assigned", payout_status: "unpaid", created_by: profile.id,
    });
    if (err) { setError(err.message); return; }
    setAsForm({ title: "", client_name: "", location: "", start_date: "", end_date: "", amount: "" });
    load();
  }

  async function updateAssignment(a: Assignment, patch: Partial<Assignment> & { paid_at?: string }) {
    const { error: err } = await supabase.from("contractor_assignments").update(patch).eq("id", a.id);
    if (err) setError(err.message); else load();
  }

  if (loading) return <p className="p-8 text-slate-500">Loading…</p>;
  const selDocs = docs.filter((d) => d.contractor_id === selected?.id);
  const selAssignments = assignments.filter((a) => a.contractor_id === selected?.id);

  return (
    <div className="mx-auto max-w-7xl p-6">
      <PageHeader title="Contractors" sub="Vendor onboarding, documents and expiry, assignments and payouts." />
      <ErrorNote error={error} />

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Active contractors" value={contractors.filter((c) => c.status === "active").length} accent />
        <Stat label="Onboarding" value={contractors.filter((c) => c.status === "onboarding").length} />
        <Stat label="Expiring in 30 days" value={expiring} />
        <Stat label="Unpaid assignments" value={assignments.filter((a) => a.payout_status !== "paid" && a.status !== "cancelled").length} />
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[1fr_380px]">
        <div tabIndex={0} role="region" aria-label="Scrollable table" className={`${card} overflow-x-auto p-0`}>
          {contractors.length === 0 ? <Empty text="No contractors yet. Add the first vendor on the right." /> : (
            <table className="w-full text-left text-sm"><caption className="sr-only">Contractors table</caption>
              <thead><tr className="border-b bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <th scope="col" className="px-4 py-3">Company</th><th scope="col" className="px-4 py-3">Trade</th>
                <th scope="col" className="px-4 py-3">Onboarding</th><th scope="col" className="px-4 py-3">Insurance exp.</th>
                <th scope="col" className="px-4 py-3">Status</th>
              </tr></thead>
              <tbody>
                {contractors.map((c) => (
                  <tr key={c.id} onClick={() => setSelected(c)}
                    className={`cursor-pointer border-b hover:bg-emerald-50/50 ${selected?.id === c.id ? "bg-emerald-50" : ""}`}>
                    <td className="px-4 py-3">
                      <Link
                        href={`/contractors/${c.id}`}
                        onClick={(ev) => ev.stopPropagation()}
                        className="inline-flex min-h-11 items-center font-semibold text-[#0a1f44] underline"
                        aria-label={`Open profile for ${c.company_name}`}
                      >
                        {c.company_name}
                      </Link>
                      <span className="block text-xs text-slate-500">{[contactName(c), c.email, c.phone].filter(Boolean).join(" · ")}</span>
                    </td>
                    <td className="px-4 py-3">{c.trade ?? "—"}</td>
                    <td className="px-4 py-3 text-xs">
                      W-9 {c.w9_on_file ? "✓" : "✗"} · Agreement {c.agreement_signed ? "✓" : "✗"}
                    </td>
                    <td className={`px-4 py-3 ${soon(c.insurance_expiry) ? "font-semibold text-red-700" : ""}`}>
                      {fmtDate(c.insurance_expiry)}
                    </td>
                    <td className="px-4 py-3"><Badge text={c.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="space-y-6">
          {selected ? (
            <>
              <div className={card}>
                <h2 className="text-lg font-bold text-[#0a1f44]">{selected.company_name}</h2>
                <p className="text-sm text-slate-500">
                  {[contactName(selected), selected.email, selected.phone, selected.trade].filter(Boolean).join(" · ") || "—"}
                </p>
                <label htmlFor="status" className={label}>Status</label>
                <select id="status" className={input} value={selected.status}
                  onChange={(e) => updateContractor(selected, { status: e.target.value })}>
                  <option value="onboarding">Onboarding</option><option value="active">Active</option>
                  <option value="inactive">Inactive</option><option value="suspended">Suspended</option>
                </select>
                <div className="mt-4 space-y-2 text-sm">
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={selected.w9_on_file}
                      onChange={(e) => updateContractor(selected, { w9_on_file: e.target.checked })} /> W-9 on file
                  </label>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={selected.agreement_signed}
                      onChange={(e) => updateContractor(selected, { agreement_signed: e.target.checked })} /> Agreement signed
                  </label>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div><label htmlFor="insurance-expiry" className={label}>Insurance expiry</label>
                    <input id="insurance-expiry" type="date" className={input} value={selected.insurance_expiry ?? ""}
                      onChange={(e) => updateContractor(selected, { insurance_expiry: e.target.value || null })} /></div>
                  <div><label htmlFor="license-expiry" className={label}>License expiry</label>
                    <input id="license-expiry" type="date" className={input} value={selected.license_expiry ?? ""}
                      onChange={(e) => updateContractor(selected, { license_expiry: e.target.value || null })} /></div>
                </div>
                <label htmlFor="payout-method" className={label}>Payout method</label>
                <input id="payout-method" className={input} defaultValue={selected.payout_method ?? ""}
                  onBlur={(e) => updateContractor(selected, { payout_method: e.target.value || null })} />
                <span className="mt-4 flex flex-wrap gap-2">
                  <Link
                    href={`/contractors/${selected.id}`}
                    className={`${btnGhost} inline-flex min-h-11 items-center`}
                    aria-label={`View full profile for ${selected.company_name}`}
                  >
                    View full profile
                  </Link>
                  <button className={`${btnGhost} min-h-11`} onClick={() => setSelected(null)}>Close</button>
                </span>
              </div>

              <div className={card}>
                <h3 className="font-bold text-[#0a1f44]">Documents &amp; certifications</h3>
                {selDocs.length === 0 ? <Empty text="No documents recorded." /> : (
                  <ul className="mt-3 space-y-2 text-sm">
                    {selDocs.map((d) => (
                      <li key={d.id} className="flex items-center gap-2">
                        <span className="capitalize">{d.doc_type}: {d.title}</span>
                        {d.file_url && <a className="inline-flex min-h-6 items-center text-emerald-700 underline" href={d.file_url} target="_blank" rel="noopener noreferrer" aria-label={`Open document ${d.title} (opens in new tab)`}>Open document</a>}
                        <span className={`ml-auto text-xs ${soon(d.expiry_date) ? "font-semibold text-red-700" : "text-slate-500"}`}>
                          exp. {fmtDate(d.expiry_date)}
                        </span>
                        <Badge text={d.status} />
                      </li>
                    ))}
                  </ul>
                )}
                <form onSubmit={addDoc}>
                  <div className="grid grid-cols-2 gap-3">
                    <div><label htmlFor="type" className={label}>Type</label>
                      <select id="type" className={input} value={docForm.doc_type} onChange={(e) => setDocForm({ ...docForm, doc_type: e.target.value })}>
                        <option value="insurance">Insurance</option><option value="license">License</option>
                        <option value="w9">W-9</option><option value="agreement">Agreement</option>
                        <option value="cert">Certification</option><option value="other">Other</option>
                      </select></div>
                    <div><label htmlFor="expiry" className={label}>Expiry</label>
                      <input id="expiry" type="date" className={input} value={docForm.expiry_date} onChange={(e) => setDocForm({ ...docForm, expiry_date: e.target.value })} /></div>
                  </div>
                  <label htmlFor="title" className={label}>Title *</label>
                  <input id="title" required className={input} value={docForm.title} onChange={(e) => setDocForm({ ...docForm, title: e.target.value })} />
                  <label htmlFor="file-link-optional" className={label}>File link (optional)</label>
                  <input id="file-link-optional" className={input} placeholder="https://…" value={docForm.file_url} onChange={(e) => setDocForm({ ...docForm, file_url: e.target.value })} />
                  <button className={`${btnPrimary} mt-4`} type="submit">Add document</button>
                </form>
              </div>

              <div className={card}>
                <h3 className="font-bold text-[#0a1f44]">Assignments &amp; payouts</h3>
                {selAssignments.length === 0 ? <Empty text="No assignments yet." /> : (
                  <ul className="mt-3 space-y-3 text-sm">
                    {selAssignments.map((a) => (
                      <li key={a.id} className="border-b pb-3">
                        <span className="font-semibold text-[#0a1f44]">{a.title}</span>
                        <span className="block text-xs text-slate-500">
                          {[a.client_name, a.location, `${fmtDate(a.start_date)} – ${fmtDate(a.end_date)}`].filter(Boolean).join(" · ")}
                        </span>
                        <span className="mt-1 flex flex-wrap items-center gap-2">
                          <Badge text={a.status} /><Badge text={a.payout_status} />
                          <span>{money(a.payout_amount ?? a.amount)}</span>
                          {a.status === "assigned" && <button className={btnGhost} onClick={() => updateAssignment(a, { status: "in_progress" })}>Start</button>}
                          {a.status === "in_progress" && <button className={btnGhost} onClick={() => updateAssignment(a, { status: "completed" })}>Complete</button>}
                          {a.payout_status !== "paid" && (
                            <button className={btnGhost}
                              onClick={() => updateAssignment(a, { payout_status: "paid", paid_at: new Date().toISOString() })}>
                              Mark payout paid
                            </button>
                          )}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                <form onSubmit={addAssignment}>
                  <label htmlFor="assignment-title" className={label}>Assignment title *</label>
                  <input id="assignment-title" required className={input} value={asForm.title} onChange={(e) => setAsForm({ ...asForm, title: e.target.value })} />
                  <div className="grid grid-cols-2 gap-3">
                    <div><label htmlFor="client" className={label}>Client</label>
                      <input id="client" className={input} value={asForm.client_name} onChange={(e) => setAsForm({ ...asForm, client_name: e.target.value })} /></div>
                    <div><label htmlFor="location" className={label}>Location</label>
                      <input id="location" className={input} value={asForm.location} onChange={(e) => setAsForm({ ...asForm, location: e.target.value })} /></div>
                    <div><label htmlFor="start" className={label}>Start</label>
                      <input id="start" type="date" className={input} value={asForm.start_date} onChange={(e) => setAsForm({ ...asForm, start_date: e.target.value })} /></div>
                    <div><label htmlFor="end" className={label}>End</label>
                      <input id="end" type="date" className={input} value={asForm.end_date} onChange={(e) => setAsForm({ ...asForm, end_date: e.target.value })} /></div>
                  </div>
                  <label htmlFor="amount-payout" className={label}>Amount / payout ($)</label>
                  <input id="amount-payout" type="number" min="0" step="0.01" className={input} value={asForm.amount} onChange={(e) => setAsForm({ ...asForm, amount: e.target.value })} />
                  <button className={`${btnPrimary} mt-4`} type="submit">Add assignment</button>
                </form>
              </div>
            </>
          ) : (
            <form className={card} onSubmit={addContractor}>
              <h2 className="font-bold text-[#0a1f44]">Add contractor / vendor</h2>
              <label htmlFor="company-name" className={label}>Company name *</label>
              <input id="company-name" required className={input} value={form.company_name} onChange={(e) => setForm({ ...form, company_name: e.target.value })} />
              <label htmlFor="contact-name" className={label}>Contact name</label>
              <input id="contact-name" className={input} value={form.contact_name} onChange={(e) => setForm({ ...form, contact_name: e.target.value })} />
              <label htmlFor="email" className={label}>Email</label>
              <input id="email" type="email" className={input} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
              <label htmlFor="phone" className={label}>Phone</label>
              <input id="phone" className={input} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
              <label htmlFor="trade-services" className={label}>Trade / services</label>
              <input id="trade-services" className={input} placeholder="Janitorial, waste, shredding…" value={form.trade} onChange={(e) => setForm({ ...form, trade: e.target.value })} />
              <label htmlFor="payout-method-2" className={label}>Payout method</label>
              <input id="payout-method-2" className={input} placeholder="ACH, check, Zelle…" value={form.payout_method} onChange={(e) => setForm({ ...form, payout_method: e.target.value })} />
              <button className={`${btnGreen} mt-5 w-full`} type="submit">Start onboarding</button>
              <p className="mt-3 text-xs text-slate-500">Tip: click a row to edit documents, expiry dates and assignments; click the company name for its full profile.</p>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
