"use client";

// RecurringBillingPanel — recurring contract billing + invoice
// schedule (Part B). Full-width panel for the contract billing page
// (parent may also embed it in the contract detail page). Access is
// enforced by /api/contracts/[id]/recurring-billing: owner/admin all,
// assigned manager only, employee/client/contractor none. The
// auto-send toggle is admin-only (disabled here for managers, 403 +
// DB guard behind it). Generated invoices are DRAFTS unless auto-send
// is on; amounts never render for non-value roles.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  btnGhost, btnGreen, btnPrimary, card, Field, fmtDate, input, money,
  useProfile,
} from "@/app/components/backoffice/shared";
import { invoiceApi } from "@/lib/invoices/invoice";
import {
  FREQUENCIES, PAYMENT_TERMS_OPTIONS, dollars, termsLabel,
  type RecurringBillingRow, type ScheduleRow,
} from "@/lib/billing/recurring";

type InvoiceRef = {
  id: string; invoice_number: string | null; status: string;
  total_cents: number; balance_due_cents: number; due_date: string | null;
};

const toCents = (v: string) => Math.round((Number(v) || 0) * 100);
const toDollars = (cents: number | null | undefined) =>
  cents == null ? "" : String(cents / 100);

export function RecurringBillingPanel({ contractId }: { contractId: string }) {
  const { profile, loading: profileLoading } = useProfile();
  const [config, setConfig] = useState<RecurringBillingRow | null>(null);
  const [schedule, setSchedule] = useState<ScheduleRow[]>([]);
  const [invoices, setInvoices] = useState<InvoiceRef[]>([]);
  const [canAutoSend, setCanAutoSend] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Form state (strings; converted on save).
  const [form, setForm] = useState({
    enabled: true, frequency: "monthly", amount: "", quantity: "1",
    description: "Recurring services", taxPercent: "0", discount: "0",
    termsDays: "30", startDate: new Date().toISOString().slice(0, 10),
    endDate: "", occurrences: "", autoSend: false,
    depositType: "none", depositAmount: "", depositPercent: "50",
    billingName: "", billingEmail: "", billingAddress: "", notes: "",
  });
  const set = (k: string, v: string | boolean) =>
    setForm((f) => ({ ...f, [k]: v }));

  const applyConfig = useCallback((c: RecurringBillingRow | null) => {
    setConfig(c);
    if (!c) return;
    setForm({
      enabled: c.enabled, frequency: c.frequency,
      amount: toDollars(c.amount_cents), quantity: String(c.quantity),
      description: c.description, taxPercent: String(c.tax_rate_bps / 100),
      discount: toDollars(c.discount_cents) || "0",
      termsDays: String(c.payment_terms_days), startDate: c.start_date,
      endDate: c.end_date ?? "",
      occurrences: c.occurrences_total ? String(c.occurrences_total) : "",
      autoSend: c.auto_send, depositType: c.deposit_type,
      depositAmount: toDollars(c.deposit_amount_cents),
      depositPercent: c.deposit_percent_bps ? String(c.deposit_percent_bps / 100) : "50",
      billingName: c.billing_name ?? "", billingEmail: c.billing_email ?? "",
      billingAddress: c.billing_address ?? "", notes: c.notes ?? "",
    });
  }, []);

  const load = useCallback(async () => {
    const res = await invoiceApi(`/api/contracts/${contractId}/recurring-billing`);
    if (!res.ok) {
      setError(String(res.data.error ?? "Could not load recurring billing"));
      setLoaded(true);
      return;
    }
    applyConfig((res.data.config as RecurringBillingRow | null) ?? null);
    setSchedule((res.data.schedule as ScheduleRow[]) ?? []);
    setInvoices((res.data.invoices as InvoiceRef[]) ?? []);
    setCanAutoSend(res.data.canAutoSend === true);
    setLoaded(true);
  }, [contractId, applyConfig]);

  useEffect(() => { if (profile) void load(); }, [profile, load]);

  if (profileLoading || !loaded) {
    return <div className={card}><p className="text-sm text-slate-500">Loading recurring billing…</p></div>;
  }
  if (!profile?.canSeeValues) {
    return (
      <div className={card}>
        <h2 className="font-bold text-[#0a1f44]">Recurring billing</h2>
        <p className="mt-2 text-sm text-slate-600">
          Recurring billing amounts are available to owner/admins and the
          assigned manager only.
        </p>
      </div>
    );
  }

  const invoiceById = new Map(invoices.map((i) => [i.id, i]));

  async function save() {
    setBusy(true); setError(""); setNotice("");
    const res = await invoiceApi(`/api/contracts/${contractId}/recurring-billing`, {
      method: "PUT",
      body: {
        enabled: form.enabled, frequency: form.frequency,
        amountCents: toCents(form.amount), quantity: Number(form.quantity) || 1,
        description: form.description,
        taxRateBps: Math.round((Number(form.taxPercent) || 0) * 100),
        discountCents: toCents(form.discount),
        paymentTermsDays: Number(form.termsDays),
        startDate: form.startDate, endDate: form.endDate || null,
        occurrencesTotal: form.occurrences ? Number(form.occurrences) : null,
        autoSend: form.autoSend, depositType: form.depositType,
        depositAmountCents: form.depositType === "fixed" ? toCents(form.depositAmount) : null,
        depositPercentBps: form.depositType === "percent"
          ? Math.round((Number(form.depositPercent) || 0) * 100) : null,
        billingName: form.billingName || null,
        billingEmail: form.billingEmail || null,
        billingAddress: form.billingAddress || null,
        notes: form.notes || null,
        assignedTo: config?.assigned_to ?? null,
      },
    });
    setBusy(false);
    if (!res.ok) { setError(String(res.data.error ?? "Save failed")); return; }
    applyConfig(res.data.config as RecurringBillingRow);
    setSchedule((res.data.schedule as ScheduleRow[]) ?? []);
    setNotice("Recurring billing saved. Future schedule rows were rebuilt; generated invoices were not changed.");
    void load();
  }

  async function act(action: string, scheduleId?: string) {
    setBusy(true); setError(""); setNotice("");
    const res = await invoiceApi(`/api/contracts/${contractId}/recurring-billing`, {
      method: "POST", body: { action, scheduleId },
    });
    setBusy(false);
    if (!res.ok) { setError(String(res.data.error ?? "Action failed")); return; }
    if (Array.isArray(res.data.schedule)) setSchedule(res.data.schedule as ScheduleRow[]);
    if (action === "generate_now" || action === "generate_deposit") {
      const n = Number(res.data.generated ?? (res.data.result ? 1 : 0));
      setNotice(n > 0
        ? `Generated ${n} invoice${n === 1 ? "" : "s"}${form.autoSend ? " (auto-send on)" : " as draft(s) for review"}.`
        : "Nothing was due to generate.");
    }
    void load();
  }

  async function remove() {
    if (!window.confirm("Remove recurring billing for this contract? Generated invoices stay; ungenerated schedule rows are deleted.")) return;
    setBusy(true); setError(""); setNotice("");
    const res = await invoiceApi(`/api/contracts/${contractId}/recurring-billing`, { method: "DELETE" });
    setBusy(false);
    if (!res.ok) { setError(String(res.data.error ?? "Remove failed")); return; }
    applyConfig(null); setSchedule([]); setInvoices([]);
    setNotice("Recurring billing removed.");
  }

  return (
    <section className={`${card} w-full`} aria-labelledby="recurring-billing-heading">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b-2 border-[#0a1f44] pb-3">
        <div>
          <h2 id="recurring-billing-heading" className="text-lg font-bold text-[#0a1f44]">
            Recurring billing &amp; invoice schedule
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            The daily cron creates a <strong>draft</strong> invoice for each due
            period{config?.auto_send ? " and auto-sends it (auto-send is ON)" : ""}.
            Payment reminders go out before, on, and after the due date.
          </p>
        </div>
        {config && (
          <div className="text-right text-sm">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Next invoice</p>
            <p className="font-bold text-[#0a1f44]">{fmtDate(config.next_invoice_date)}</p>
            <p className="text-slate-500">{termsLabel(config.payment_terms_days)}</p>
          </div>
        )}
      </div>

      {error && <p role="alert" className="mt-4 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      {notice && <p role="status" className="mt-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</p>}

      <div className="mt-2 grid grid-cols-1 gap-x-6 md:grid-cols-2 xl:grid-cols-4">
        <Field label="Frequency">
          <select className={input} value={form.frequency} onChange={(e) => set("frequency", e.target.value)}>
            {FREQUENCIES.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
          </select>
        </Field>
        <Field label="Amount per period ($)" required>
          <input className={input} inputMode="decimal" value={form.amount} onChange={(e) => set("amount", e.target.value)} placeholder="0.00" />
        </Field>
        <Field label="Quantity">
          <input className={input} inputMode="decimal" value={form.quantity} onChange={(e) => set("quantity", e.target.value)} />
        </Field>
        <Field label="Payment terms">
          <select className={input} value={form.termsDays} onChange={(e) => set("termsDays", e.target.value)}>
            {PAYMENT_TERMS_OPTIONS.map((t) => <option key={t.days} value={t.days}>{t.label}</option>)}
          </select>
        </Field>
        <Field label="Line description">
          <input className={input} value={form.description} maxLength={500} onChange={(e) => set("description", e.target.value)} />
        </Field>
        <Field label="Start date (first invoice)" required>
          <input className={input} type="date" value={form.startDate} onChange={(e) => set("startDate", e.target.value)} />
        </Field>
        <Field label="End date (optional)">
          <input className={input} type="date" value={form.endDate} onChange={(e) => set("endDate", e.target.value)} />
        </Field>
        <Field label="Number of invoices (optional)">
          <input className={input} inputMode="numeric" value={form.occurrences} onChange={(e) => set("occurrences", e.target.value)} placeholder="Open-ended" />
        </Field>
        <Field label="Tax %">
          <input className={input} inputMode="decimal" value={form.taxPercent} onChange={(e) => set("taxPercent", e.target.value)} />
        </Field>
        <Field label="Discount per period ($)">
          <input className={input} inputMode="decimal" value={form.discount} onChange={(e) => set("discount", e.target.value)} />
        </Field>
        <Field label="Deposit">
          <select className={input} value={form.depositType} onChange={(e) => set("depositType", e.target.value)}>
            <option value="none">No deposit</option>
            <option value="percent">Percent of one period</option>
            <option value="fixed">Fixed amount</option>
          </select>
        </Field>
        {form.depositType === "percent" && (
          <Field label="Deposit % of period">
            <input className={input} inputMode="decimal" value={form.depositPercent} onChange={(e) => set("depositPercent", e.target.value)} />
          </Field>
        )}
        {form.depositType === "fixed" && (
          <Field label="Deposit amount ($)">
            <input className={input} inputMode="decimal" value={form.depositAmount} onChange={(e) => set("depositAmount", e.target.value)} />
          </Field>
        )}
        <Field label="Billing name (optional override)">
          <input className={input} value={form.billingName} onChange={(e) => set("billingName", e.target.value)} />
        </Field>
        <Field label="Billing email (optional override)" hint="Blank = contract client / CRM contact email.">
          <input className={input} type="email" value={form.billingEmail} onChange={(e) => set("billingEmail", e.target.value)} />
        </Field>
        <Field label="Billing address (optional)">
          <input className={input} value={form.billingAddress} onChange={(e) => set("billingAddress", e.target.value)} />
        </Field>
        <Field label="Invoice notes (client-visible)">
          <input className={input} value={form.notes} onChange={(e) => set("notes", e.target.value)} />
        </Field>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-6">
        <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
          <input type="checkbox" checked={form.enabled} onChange={(e) => set("enabled", e.target.checked)} />
          Recurring billing enabled
        </label>
        <label className={`flex items-center gap-2 text-sm font-medium ${canAutoSend ? "text-slate-700" : "text-slate-400"}`}>
          <input
            type="checkbox" checked={form.autoSend} disabled={!canAutoSend}
            onChange={(e) => set("autoSend", e.target.checked)}
          />
          Auto-send generated invoices to the client
          {!canAutoSend && <span className="text-xs">(owner/admin only)</span>}
        </label>
      </div>

      <div className="mt-5 flex flex-wrap gap-3">
        <button type="button" className={btnPrimary} disabled={busy} onClick={save}>
          {config ? "Save recurring billing" : "Set up recurring billing"}
        </button>
        {config && (
          <>
            <button type="button" className={btnGreen} disabled={busy} onClick={() => act("generate_now")}>
              Generate due invoices now
            </button>
            {config.deposit_type !== "none" && !config.deposit_invoice_id && (
              <button type="button" className={btnGhost} disabled={busy} onClick={() => act("generate_deposit")}>
                Generate deposit invoice now
              </button>
            )}
            {canAutoSend && (
              <button type="button" className={btnGhost} disabled={busy} onClick={remove}>
                Remove recurring billing
              </button>
            )}
          </>
        )}
      </div>

      {schedule.length > 0 && (
        <div className="mt-8 overflow-x-auto">
          <h3 className="mb-2 font-bold text-[#0a1f44]">Invoice schedule</h3>
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                <th className="px-3 py-2">Period</th>
                <th className="px-3 py-2">Issue date</th>
                <th className="px-3 py-2">Due date</th>
                <th className="px-3 py-2 text-right">Amount</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Invoice</th>
                <th className="px-3 py-2">Actions</th>
              </tr>
            </thead>
            <tbody>
              {schedule.map((row) => {
                const inv = row.invoice_id ? invoiceById.get(row.invoice_id) : undefined;
                return (
                  <tr key={row.id} className="border-b border-slate-100 align-top">
                    <td className="px-3 py-2">
                      {row.kind === "deposit" ? "Deposit" : `${fmtDate(row.period_start)} – ${fmtDate(row.period_end)}`}
                      {row.error && <span className="block text-xs text-red-700">{row.error}</span>}
                    </td>
                    <td className="px-3 py-2">{fmtDate(row.scheduled_date)}</td>
                    <td className="px-3 py-2">{fmtDate(row.due_date)}</td>
                    <td className="px-3 py-2 text-right font-semibold text-[#0a1f44]">{dollars(row.amount_cents)}</td>
                    <td className="px-3 py-2 capitalize">
                      {row.status.replaceAll("_", " ")}
                      {row.auto_sent_at && <span className="block text-xs text-emerald-700">auto-sent</span>}
                    </td>
                    <td className="px-3 py-2">
                      {inv ? (
                        <Link href="/invoices" className="font-semibold text-emerald-700 underline">
                          {inv.invoice_number ?? "Invoice"} · {inv.status.replaceAll("_", " ")} · {money(inv.total_cents / 100)}
                        </Link>
                      ) : "—"}
                    </td>
                    <td className="px-3 py-2">
                      {row.status === "scheduled" && (
                        <span className="flex gap-2">
                          <button type="button" className={btnGhost} disabled={busy} onClick={() => act("generate_now", row.id)}>Generate</button>
                          <button type="button" className={btnGhost} disabled={busy} onClick={() => act("skip", row.id)}>Skip</button>
                        </span>
                      )}
                      {row.status === "failed" && (
                        <button type="button" className={btnGhost} disabled={busy} onClick={() => act("generate_now", row.id)}>Retry</button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
