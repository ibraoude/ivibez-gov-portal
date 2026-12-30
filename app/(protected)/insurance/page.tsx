"use client";

// Company insurance & bonding tracker (Part B). ADMIN-ONLY page
// (API + RLS enforce it; managers/employees/clients/contractors get
// nothing). Full-width: policy list with expiry states, add/edit form,
// certificate upload to the private bucket + signed-URL download, and
// the capability-statement-safe summary (entered data only — no
// policy numbers, no invented coverage). Expiry alerts email admins
// at 60/30/14/7/0 days via the daily cron. Nav entry added by parent.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Badge, btnGhost, btnGreen, btnPrimary, card, Empty, Field, fmtDate,
  input, supabase, useProfile,
} from "@/app/components/backoffice/shared";
import { invoiceApi } from "@/lib/invoices/invoice";
import {
  INSURANCE_ACCEPT, POLICY_STATUSES, POLICY_TYPES, policyTypeLabel,
  type InsurancePolicyRow,
} from "@/lib/insurance/insurance";
import { dollars, diffDays, todayUtc } from "@/lib/billing/recurring";

const toCents = (v: string) => (v.trim() === "" ? null : Math.round((Number(v) || 0) * 100));
const toDollars = (cents: number | null) => (cents == null ? "" : String(cents / 100));

const blankForm = {
  policyType: "general_liability", carrier: "", policyNumber: "",
  eachOccurrence: "", aggregate: "", deductible: "", premium: "",
  effectiveDate: "", expiryDate: "", status: "active",
  agentName: "", agentEmail: "", agentPhone: "", notes: "",
};

export default function InsurancePage() {
  const { profile, loading: profileLoading } = useProfile();
  const [policies, setPolicies] = useState<InsurancePolicyRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState(blankForm);
  const [summary, setSummary] = useState<{ text: string; warnings: string[] } | null>(null);
  const fileRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));

  const load = useCallback(async () => {
    const [list, sum] = await Promise.all([
      invoiceApi("/api/insurance"),
      invoiceApi("/api/insurance/summary"),
    ]);
    if (!list.ok) setError(String(list.data.error ?? "Could not load policies"));
    else setPolicies((list.data.policies as InsurancePolicyRow[]) ?? []);
    if (sum.ok) {
      setSummary({
        text: String(sum.data.text ?? ""),
        warnings: (sum.data.warnings as string[]) ?? [],
      });
    }
    setLoaded(true);
  }, []);

  useEffect(() => { if (profile?.isAdmin) void load(); }, [profile, load]);

  if (profileLoading) {
    return <div className={card}><p className="text-sm text-slate-500">Loading…</p></div>;
  }
  if (!profile?.isAdmin) {
    return (
      <div className="w-full">
        <div className={card}>
          <h1 className="text-xl font-bold text-[#0a1f44]">Insurance &amp; bonding</h1>
          <p className="mt-2 text-sm text-slate-600">
            Company insurance and bonding records are owner/admin only.
          </p>
        </div>
      </div>
    );
  }

  function startEdit(p: InsurancePolicyRow) {
    setEditingId(p.id);
    setForm({
      policyType: p.policy_type, carrier: p.carrier,
      policyNumber: p.policy_number ?? "",
      eachOccurrence: toDollars(p.each_occurrence_cents),
      aggregate: toDollars(p.aggregate_cents),
      deductible: toDollars(p.deductible_cents),
      premium: toDollars(p.premium_cents),
      effectiveDate: p.effective_date ?? "", expiryDate: p.expiry_date ?? "",
      status: p.status, agentName: p.agent_name ?? "",
      agentEmail: p.agent_email ?? "", agentPhone: p.agent_phone ?? "",
      notes: p.notes ?? "",
    });
    document.getElementById("policy-form")?.scrollIntoView({ behavior: "smooth" });
  }

  async function save() {
    setBusy(true); setError(""); setNotice("");
    const body = {
      policyType: form.policyType, carrier: form.carrier,
      policyNumber: form.policyNumber || null,
      eachOccurrenceCents: toCents(form.eachOccurrence),
      aggregateCents: toCents(form.aggregate),
      deductibleCents: toCents(form.deductible),
      premiumCents: toCents(form.premium),
      effectiveDate: form.effectiveDate || null,
      expiryDate: form.expiryDate || null,
      status: form.status, agentName: form.agentName || null,
      agentEmail: form.agentEmail || null, agentPhone: form.agentPhone || null,
      notes: form.notes || null,
    };
    const res = editingId
      ? await invoiceApi(`/api/insurance/${editingId}`, { method: "PATCH", body })
      : await invoiceApi("/api/insurance", { method: "POST", body });
    setBusy(false);
    if (!res.ok) { setError(String(res.data.error ?? "Save failed")); return; }
    setNotice(editingId ? "Policy updated." : "Policy added.");
    setEditingId(null); setForm(blankForm);
    void load();
  }

  async function remove(p: InsurancePolicyRow) {
    if (!window.confirm(`Delete the ${policyTypeLabel(p.policy_type)} policy with ${p.carrier}? Its certificate file is removed too.`)) return;
    setBusy(true); setError("");
    const res = await invoiceApi(`/api/insurance/${p.id}`, { method: "DELETE" });
    setBusy(false);
    if (!res.ok) { setError(String(res.data.error ?? "Delete failed")); return; }
    setNotice("Policy deleted.");
    void load();
  }

  async function uploadCertificate(p: InsurancePolicyRow, file: File) {
    setBusy(true); setError(""); setNotice("");
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch(`/api/insurance/${p.id}/certificate`, {
        method: "POST",
        headers: session?.access_token
          ? { Authorization: `Bearer ${session.access_token}` } : {},
        body: formData,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Upload failed");
      setNotice(`Certificate uploaded for ${policyTypeLabel(p.policy_type)} (${p.carrier}).`);
      void load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function downloadCertificate(p: InsurancePolicyRow) {
    setError("");
    const res = await invoiceApi(`/api/insurance/${p.id}/certificate`);
    if (!res.ok || !res.data.url) {
      setError(String(res.data.error ?? "Could not create download link"));
      return;
    }
    window.open(String(res.data.url), "_blank", "noopener");
  }

  const today = todayUtc();

  return (
    <div className="w-full">
      <div className="mb-6 border-b-2 border-[#0a1f44] pb-4">
        <h1 className="text-2xl font-bold tracking-tight text-[#0a1f44]">
          Insurance &amp; bonding
        </h1>
        <p className="mt-1 text-sm text-slate-500">
          Company policies, limits, certificates and expiry alerts
          (60/30/14/7/0 days, admins only). Only coverage entered here is
          ever quoted — nothing is invented for capability statements.
        </p>
      </div>

      {error && <p role="alert" className="mb-4 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      {notice && <p role="status" className="mb-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</p>}

      <section className={`${card} w-full`} aria-labelledby="policies-heading">
        <h2 id="policies-heading" className="font-bold text-[#0a1f44]">Policies</h2>
        {!loaded ? (
          <p className="mt-3 text-sm text-slate-500">Loading policies…</p>
        ) : policies.length === 0 ? (
          <Empty text="No policies entered yet. Add the first policy below — until then, no coverage can be claimed." />
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[980px] text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                  <th className="px-3 py-2">Policy</th>
                  <th className="px-3 py-2">Carrier / number</th>
                  <th className="px-3 py-2 text-right">Each occurrence</th>
                  <th className="px-3 py-2 text-right">Aggregate</th>
                  <th className="px-3 py-2">Effective</th>
                  <th className="px-3 py-2">Expiry</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Certificate</th>
                  <th className="px-3 py-2">Actions</th>
                </tr>
              </thead>
              <tbody>
                {policies.map((p) => {
                  const daysLeft = p.expiry_date ? diffDays(today, p.expiry_date) : null;
                  const expiryClass = daysLeft == null ? "text-slate-500"
                    : daysLeft < 0 ? "font-semibold text-red-700"
                    : daysLeft <= 60 ? "font-semibold text-amber-700"
                    : "text-emerald-700";
                  return (
                    <tr key={p.id} className="border-b border-slate-100 align-top">
                      <td className="px-3 py-2 font-semibold text-[#0a1f44]">
                        {policyTypeLabel(p.policy_type)}
                        {p.agent_name && <span className="block text-xs font-normal text-slate-500">Agent: {p.agent_name}</span>}
                      </td>
                      <td className="px-3 py-2">
                        {p.carrier}
                        {p.policy_number && <span className="block text-xs text-slate-500">#{p.policy_number}</span>}
                      </td>
                      <td className="px-3 py-2 text-right">{dollars(p.each_occurrence_cents)}</td>
                      <td className="px-3 py-2 text-right">{dollars(p.aggregate_cents)}</td>
                      <td className="px-3 py-2">{fmtDate(p.effective_date)}</td>
                      <td className={`px-3 py-2 ${expiryClass}`}>
                        {fmtDate(p.expiry_date)}
                        {daysLeft != null && (
                          <span className="block text-xs">
                            {daysLeft < 0 ? `expired ${Math.abs(daysLeft)}d ago` : `${daysLeft}d left`}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2"><Badge text={p.status} /></td>
                      <td className="px-3 py-2">
                        {p.certificate_path ? (
                          <button type="button" className={btnGhost} disabled={busy} onClick={() => downloadCertificate(p)}>
                            Download
                          </button>
                        ) : (
                          <span className="text-xs text-slate-400">None uploaded</span>
                        )}
                        <span className="mt-1 block">
                          <input
                            ref={(el) => { fileRefs.current[p.id] = el; }}
                            type="file" accept={INSURANCE_ACCEPT} className="hidden"
                            aria-label={`Upload certificate for ${policyTypeLabel(p.policy_type)}`}
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) void uploadCertificate(p, file);
                              e.target.value = "";
                            }}
                          />
                          <button
                            type="button" className={btnGhost} disabled={busy}
                            onClick={() => fileRefs.current[p.id]?.click()}
                          >
                            {p.certificate_path ? "Replace" : "Upload"}
                          </button>
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        <span className="flex gap-2">
                          <button type="button" className={btnGhost} disabled={busy} onClick={() => startEdit(p)}>Edit</button>
                          <button type="button" className={btnGhost} disabled={busy} onClick={() => remove(p)}>Delete</button>
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section id="policy-form" className={`${card} mt-6 w-full`} aria-labelledby="policy-form-heading">
        <h2 id="policy-form-heading" className="font-bold text-[#0a1f44]">
          {editingId ? "Edit policy" : "Add policy"}
        </h2>
        <div className="grid grid-cols-1 gap-x-6 md:grid-cols-2 xl:grid-cols-4">
          <Field label="Policy type" required>
            <select className={input} value={form.policyType} onChange={(e) => set("policyType", e.target.value)}>
              {POLICY_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
          </Field>
          <Field label="Carrier" required>
            <input className={input} value={form.carrier} onChange={(e) => set("carrier", e.target.value)} />
          </Field>
          <Field label="Policy number (admin only)">
            <input className={input} value={form.policyNumber} onChange={(e) => set("policyNumber", e.target.value)} />
          </Field>
          <Field label="Status">
            <select className={input} value={form.status} onChange={(e) => set("status", e.target.value)}>
              {POLICY_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </Field>
          <Field label="Each occurrence limit ($)">
            <input className={input} inputMode="decimal" value={form.eachOccurrence} onChange={(e) => set("eachOccurrence", e.target.value)} placeholder="1000000" />
          </Field>
          <Field label="Aggregate limit ($)">
            <input className={input} inputMode="decimal" value={form.aggregate} onChange={(e) => set("aggregate", e.target.value)} placeholder="2000000" />
          </Field>
          <Field label="Deductible ($)">
            <input className={input} inputMode="decimal" value={form.deductible} onChange={(e) => set("deductible", e.target.value)} />
          </Field>
          <Field label="Premium ($, admin only)">
            <input className={input} inputMode="decimal" value={form.premium} onChange={(e) => set("premium", e.target.value)} />
          </Field>
          <Field label="Effective date">
            <input className={input} type="date" value={form.effectiveDate} onChange={(e) => set("effectiveDate", e.target.value)} />
          </Field>
          <Field label="Expiry date" hint="Drives the 60/30/14/7/0-day admin alerts.">
            <input className={input} type="date" value={form.expiryDate} onChange={(e) => set("expiryDate", e.target.value)} />
          </Field>
          <Field label="Agent name">
            <input className={input} value={form.agentName} onChange={(e) => set("agentName", e.target.value)} />
          </Field>
          <Field label="Agent email">
            <input className={input} type="email" value={form.agentEmail} onChange={(e) => set("agentEmail", e.target.value)} />
          </Field>
          <Field label="Agent phone">
            <input className={input} value={form.agentPhone} onChange={(e) => set("agentPhone", e.target.value)} />
          </Field>
          <Field label="Internal notes (admin only)">
            <input className={input} value={form.notes} onChange={(e) => set("notes", e.target.value)} />
          </Field>
        </div>
        <div className="mt-5 flex flex-wrap gap-3">
          <button type="button" className={btnPrimary} disabled={busy} onClick={save}>
            {editingId ? "Save policy" : "Add policy"}
          </button>
          {editingId && (
            <button
              type="button" className={btnGhost} disabled={busy}
              onClick={() => { setEditingId(null); setForm(blankForm); }}
            >
              Cancel edit
            </button>
          )}
        </div>
      </section>

      <section className={`${card} mt-6 w-full`} aria-labelledby="summary-heading">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 id="summary-heading" className="font-bold text-[#0a1f44]">
              Capability-statement summary
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              Active, unexpired policies only, exactly as entered. No policy
              numbers. Copy into a capability statement as-is.
            </p>
          </div>
          <button
            type="button" className={btnGreen} disabled={!summary?.text}
            onClick={() => {
              if (summary?.text) {
                void navigator.clipboard.writeText(summary.text)
                  .then(() => setNotice("Summary copied."))
                  .catch(() => setError("Copy failed — select the text manually."));
              }
            }}
          >
            Copy summary
          </button>
        </div>
        {summary?.warnings.map((w) => (
          <p key={w} role="alert" className="mt-3 rounded border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">{w}</p>
        ))}
        <pre className="mt-4 whitespace-pre-wrap rounded border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-800">
          {summary?.text ?? "Loading summary…"}
        </pre>
      </section>
    </div>
  );
}
