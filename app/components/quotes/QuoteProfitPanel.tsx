"use client";

// Quote & profit panel (migration 0032: client_quotes,
// contracts.contractor_cost_amount / client_quote_id /
// original_budget_amount, contract_profitability view).
//
// Flow: service request -> quote for the client -> client approves
// (signed link via POST /api/quotes/send, or marked manually here)
// -> convert to / link a contract. The quote amount (what the client
// pays) may differ from the contract total (incl. approved scope
// changes) and from the contractor cost (what we pay the contractor);
// profit is revenue minus those costs.
//
// Visibility: render only for admin/manager (`canManage`). Employees
// and clients never see this panel — no dollar values, no costs.
// RLS on client_quotes / contract_profitability is the real gate;
// `canManage` only controls rendering. If 0032 has not run yet the
// panel degrades to a clear "run 0032" note instead of crashing.

import { useCallback, useEffect, useId, useMemo, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { QuotePreviewModal } from "./QuotePreviewModal";

export type QuoteProfitPanelProps = {
  mode: "request" | "contract";
  requestId?: string | null;
  contractId?: string | null;
  crmContactId?: string | null;
  clientEmail?: string | null;
  clientName?: string | null;
  title?: string | null;
  /** Exact client budget from the service request, if known. */
  originalBudget?: number | null;
  /** Admin or manager (assigned). False = render nothing. */
  canManage: boolean;
  isAdmin: boolean;
};

type QuoteStatus =
  | "draft" | "sent" | "approved" | "declined" | "expired" | "converted";

type QuoteRow = {
  id: string;
  quote_number: string | null;
  service_request_id: string | null;
  crm_contact_id: string | null;
  contract_id: string | null;
  client_email: string | null;
  client_name: string | null;
  title: string | null;
  scope: string | null;
  amount: number | null;
  status: QuoteStatus | string | null;
  valid_until: string | null;
  sent_at: string | null;
  decided_at: string | null;
  decision_note: string | null;
  created_at: string | null;
};

type Profitability = {
  revenue: number | null;
  quoteAmount: number | null;
  originalBudget: number | null;
  contractorCostPlanned: number | null;
  payout: number | null;
  expenses: number | null;
  labor: number | null;
  expectedProfit: number | null;
  expectedMargin: number | null;
  actualProfit: number | null;
  actualMargin: number | null;
};

type LinkedContract = {
  id: string;
  contract_number: string | null;
  title: string | null;
  final_amount: number | null;
};

const inputCls =
  "min-h-[44px] w-full rounded-lg border border-slate-500 bg-white px-3 py-2 text-sm text-slate-900 focus:border-green-700 focus:outline-none focus:ring-2 focus:ring-green-700/40 dark:border-white/30 dark:bg-white/5 dark:text-white";
const labelCls =
  "mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300";
const btnGreen =
  "inline-flex min-h-[44px] items-center justify-center rounded-lg bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-800 focus:outline-none focus:ring-2 focus:ring-green-700 focus:ring-offset-2 disabled:opacity-50";
const btnNavy =
  "inline-flex min-h-[44px] items-center justify-center rounded-lg bg-[#0a1f44] px-4 py-2 text-sm font-semibold text-white hover:bg-[#12306b] focus:outline-none focus:ring-2 focus:ring-emerald-700 focus:ring-offset-2 disabled:opacity-50";
const btnGhost =
  "inline-flex min-h-[44px] items-center justify-center rounded-lg border border-slate-500 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-green-700 focus:ring-offset-2 disabled:opacity-50 dark:border-white/30 dark:bg-transparent dark:text-slate-200 dark:hover:bg-white/10";

const money = (v: number | null | undefined) =>
  v == null || !Number.isFinite(Number(v))
    ? "—"
    : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number(v));
const moneySigned = (v: number | null | undefined) =>
  v == null || !Number.isFinite(Number(v))
    ? "—"
    : `${Number(v) > 0 ? "+" : ""}${money(Number(v))}`;
const pct = (v: number | null | undefined) =>
  v == null || !Number.isFinite(Number(v))
    ? "—"
    : `${(Math.abs(Number(v)) <= 1 ? Number(v) * 100 : Number(v)).toFixed(1)}%`;
const fmtDate = (v: string | null | undefined) =>
  v ? new Date(v.length <= 10 ? `${v}T12:00:00` : v).toLocaleDateString() : "—";
const num = (v: unknown): number | null =>
  v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v);
/** First present numeric field among alias names (view column names). */
const pick = (row: Record<string, unknown> | null, keys: string[]): number | null => {
  if (!row) return null;
  for (const k of keys) {
    const v = num(row[k]);
    if (v != null) return v;
  }
  return null;
};
const isMissing0032 = (e: { code?: string; message?: string } | null | undefined) =>
  !!e &&
  (e.code === "42P01" ||
    e.code === "PGRST205" ||
    e.code === "PGRST204" ||
    /does not exist|schema cache|could not find the (table|column)|relation .* not found/i.test(
      e.message ?? ""
    ));

function StatusBadge({ quote }: { quote: QuoteRow }) {
  const raw = (quote.status ?? "draft").toLowerCase();
  const expired =
    raw === "sent" &&
    !!quote.valid_until &&
    new Date(`${quote.valid_until.slice(0, 10)}T23:59:59`) < new Date();
  const s = expired ? "expired" : raw;
  const color =
    s === "approved" || s === "converted"
      ? "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300"
      : s === "declined" || s === "expired"
        ? "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300"
        : s === "sent"
          ? "bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-300"
          : "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300";
  return (
    <span className={`inline-block shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold capitalize ${color}`}>
      {s}
    </span>
  );
}

const emptyForm = (p: QuoteProfitPanelProps) => ({
  title: p.title ?? "",
  scope: "",
  amount: p.originalBudget != null ? String(p.originalBudget) : "",
  valid_until: "",
  client_email: p.clientEmail ?? "",
  client_name: p.clientName ?? "",
});

export default function QuoteProfitPanel(props: QuoteProfitPanelProps) {
  const { mode, requestId, contractId, crmContactId, canManage } = props;
  const supabase = useMemo(() => createClient(), []);
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");

  const [quotes, setQuotes] = useState<QuoteRow[]>([]);
  const [profit, setProfit] = useState<Profitability | null>(null);
  const [profitFromView, setProfitFromView] = useState(false);
  const [linkedContracts, setLinkedContracts] = useState<LinkedContract[]>([]);
  const [contractTotal, setContractTotal] = useState<number | null>(null);
  const [me, setMe] = useState<{ id: string; orgId: string | null } | null>(null);
  const [loading, setLoading] = useState(true);
  const [missing0032, setMissing0032] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [previewQuote, setPreviewQuote] = useState<QuoteRow | null>(null);

  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState(() => emptyForm(props));
  const [decisionNotes, setDecisionNotes] = useState<Record<string, string>>({});
  const [linkContractId, setLinkContractId] = useState<Record<string, string>>({});
  const [costDraft, setCostDraft] = useState<string | null>(null);

  // Effective contract for profit numbers: the contract itself, or the
  // first contract already linked to this request.
  const effectiveContractId =
    mode === "contract" ? contractId ?? null : linkedContracts[0]?.id ?? null;

  const load = useCallback(async () => {
    if (!canManage) return;
    let missing = false;

    // Quotes for this request and/or contract.
    let q = supabase.from("client_quotes").select("*").order("created_at", { ascending: false });
    if (mode === "contract" && contractId && requestId) {
      q = q.or(`contract_id.eq.${contractId},service_request_id.eq.${requestId}`);
    } else if (mode === "contract" && contractId) {
      q = q.eq("contract_id", contractId);
    } else if (requestId) {
      q = q.eq("service_request_id", requestId);
    } else if (crmContactId) {
      q = q.eq("crm_contact_id", crmContactId);
    }
    const quotesRes = await q;
    if (quotesRes.error) {
      if (isMissing0032(quotesRes.error)) missing = true;
      else setError(quotesRes.error.message);
      setQuotes([]);
    } else {
      setQuotes((quotesRes.data ?? []) as QuoteRow[]);
    }

    // Contracts linked to the request (convert target + profit source).
    let linked: LinkedContract[] = [];
    if (mode === "request" && requestId) {
      const { data } = await supabase
        .from("contracts_visible")
        .select("id,contract_number,title,final_amount")
        .eq("service_request_id", requestId)
        .order("created_at", { ascending: false });
      linked = (data ?? []) as LinkedContract[];
      setLinkedContracts(linked);
    }
    const effContractId = mode === "contract" ? contractId : linked[0]?.id ?? null;

    if (effContractId) {
      // Preferred: 0032 profitability view (select * + alias picking so
      // exact column naming in the view does not break the panel).
      const view = await supabase
        .from("contract_profitability")
        .select("*")
        .eq("contract_id", effContractId)
        .maybeSingle();
      if (!view.error && view.data) {
        const r = view.data as Record<string, unknown>;
        setProfitFromView(true);
        setProfit({
          revenue: pick(r, ["revenue_amount", "revenue", "contract_total", "final_amount"]),
          quoteAmount: pick(r, ["quote_amount", "client_quote_amount"]),
          originalBudget: pick(r, ["original_budget", "original_budget_amount", "budget_amount"]),
          contractorCostPlanned: pick(r, ["contractor_cost_planned", "contractor_cost_amount", "planned_contractor_cost"]),
          payout: pick(r, ["payout", "payout_paid", "payout_amount", "contractor_payout_paid"]),
          expenses: pick(r, ["expenses_approved", "expenses", "expenses_amount", "expense_total"]),
          labor: pick(r, ["labor", "labor_cost", "labor_amount"]),
          expectedProfit: pick(r, ["expected_profit"]),
          expectedMargin: (() => { const v = pick(r, ["expected_margin_pct"]); return v != null ? v / 100 : pick(r, ["expected_margin"]); })(),
          actualProfit: pick(r, ["actual_profit"]),
          actualMargin: (() => { const v = pick(r, ["actual_margin_pct"]); return v != null ? v / 100 : pick(r, ["actual_margin"]); })(),
        });
        setContractTotal(pick(r, ["contract_total", "final_amount", "revenue_amount"]));
      } else {
        // View missing (0032 not run / partial) is not fatal: quotes may
        // still work, and profit falls back to computed totals below.
        // Fallback: compute from the contract total + paid payout +
        // approved expenses (same sources as ContractProgress).
        setProfitFromView(false);
        const [contract, payments, expenses, assignments] = await Promise.all([
          supabase.from("contracts_visible").select("final_amount").eq("id", effContractId).maybeSingle(),
          supabase.from("contract_payments").select("amount,payment_status").eq("contract_id", effContractId),
          supabase.from("expenses").select("amount,status").eq("contract_id", effContractId),
          supabase.from("contractor_assignments").select("payout_amount,amount,payout_status,status").eq("contract_id", effContractId),
        ]);
        const total = num(contract.data?.final_amount);
        setContractTotal(total);
        const paid = (payments.data ?? []).filter((x: any) => x.payment_status === "paid");
        const payout = paid.length
          ? paid.reduce((s: number, x: any) => s + Number(x.amount ?? 0), 0)
          : (assignments.data ?? [])
              .filter((x: any) => x.payout_status === "paid" && x.status !== "cancelled")
              .reduce((s: number, x: any) => s + Number(x.payout_amount ?? x.amount ?? 0), 0);
        const exp = (expenses.data ?? [])
          .filter((x: any) => ["approved", "reimbursed"].includes(x.status))
          .reduce((s: number, x: any) => s + Number(x.amount ?? 0), 0);
        setProfit({
          revenue: total, quoteAmount: null, originalBudget: null,
          contractorCostPlanned: null, payout, expenses: exp, labor: null,
          expectedProfit: null, expectedMargin: null,
          actualProfit: total != null ? total - payout - exp : null,
          actualMargin: total ? (total - payout - exp) / total : null,
        });
      }
    } else {
      setProfit(null);
      setContractTotal(null);
    }

    setMissing0032(missing);
    setLoading(false);
  }, [canManage, mode, contractId, requestId, crmContactId, supabase]);

  useEffect(() => {
    if (!canManage) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [canManage, load]);

  useEffect(() => {
    if (!canManage) return;
    let cancelled = false;
    (async () => {
      const { data } = await supabase.auth.getUser();
      if (!data.user || cancelled) return;
      const { data: profile } = await supabase
        .from("profiles").select("org_id").eq("id", data.user.id).maybeSingle();
      if (!cancelled) setMe({ id: data.user.id, orgId: profile?.org_id ?? null });
    })();
    return () => { cancelled = true; };
  }, [canManage, supabase]);

  if (!canManage) return null;

  const approvedQuote =
    quotes.find((x) => x.status === "converted") ??
    quotes.find((x) => x.status === "approved") ??
    null;
  const latestQuote = quotes[0] ?? null;
  const quoteAmount = profit?.quoteAmount ?? num((approvedQuote ?? latestQuote)?.amount);
  const budget = profit?.originalBudget ?? props.originalBudget ?? null;
  const revenue = profit?.revenue ?? contractTotal ?? quoteAmount;
  const plannedCost = profit?.contractorCostPlanned ?? null;
  const expectedProfit =
    profit?.expectedProfit ??
    (revenue != null && plannedCost != null
      ? revenue - plannedCost - (profit?.expenses ?? 0) - (profit?.labor ?? 0)
      : null);
  const expectedMargin =
    profit?.expectedMargin ??
    (expectedProfit != null && revenue ? expectedProfit / revenue : null);
  const actualProfit =
    profit?.actualProfit ??
    (revenue != null && profit
      ? revenue - (profit.payout ?? 0) - (profit.expenses ?? 0) - (profit.labor ?? 0)
      : null);
  const actualMargin =
    profit?.actualMargin ??
    (actualProfit != null && revenue ? actualProfit / revenue : null);

  function openCreate() {
    setEditingId(null);
    setForm(emptyForm(props));
    setShowForm(true);
    setError(""); setNotice("");
  }

  function openEdit(quote: QuoteRow) {
    setEditingId(quote.id);
    setForm({
      title: quote.title ?? "",
      scope: quote.scope ?? "",
      amount: quote.amount != null ? String(quote.amount) : "",
      valid_until: quote.valid_until ? quote.valid_until.slice(0, 10) : "",
      client_email: quote.client_email ?? "",
      client_name: quote.client_name ?? "",
    });
    setShowForm(true);
    setError(""); setNotice("");
  }

  async function saveQuote(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const amount = form.amount.trim() === "" ? null : Number(form.amount);
    if (!form.title.trim()) { setError("Quote title is required."); return; }
    if (amount == null || Number.isNaN(amount) || amount < 0) {
      setError("Quote amount must be a number of 0 or more — this is what the client pays.");
      return;
    }
    const email = form.client_email.trim();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setError("Client email does not look like a valid email address.");
      return;
    }
    setBusy("save"); setError(""); setNotice("");
    const payload: Record<string, unknown> = {
      title: form.title.trim(),
      scope: form.scope.trim() || null,
      amount,
      valid_until: form.valid_until || null,
      client_email: email || null,
      client_name: form.client_name.trim() || null,
    };
    let res;
    if (editingId) {
      // Draft and sent quotes stay editable (a sent quote should be
      // resent after an amount change); approved/converted are locked
      // by not offering Edit, and the status guard here.
      res = await supabase.from("client_quotes").update(payload)
        .eq("id", editingId).in("status", ["draft", "sent"]).select("id");
    } else {
      res = await supabase.from("client_quotes").insert({
        ...payload,
        org_id: me?.orgId ?? null,
        service_request_id: requestId ?? null,
        crm_contact_id: crmContactId ?? null,
        contract_id: mode === "contract" ? contractId ?? null : null,
        status: "draft",
        created_by: me?.id ?? null,
        assigned_to: me?.id ?? null,
      }).select("id");
    }
    setBusy(null);
    if (res.error || !res.data?.length) {
      if (isMissing0032(res.error)) setMissing0032(true);
      setError(
        res.error
          ? `Could not save quote: ${res.error.message}`
          : "Could not save quote — it may already be approved/converted (locked) or not assigned to you."
      );
      return;
    }
    setShowForm(false);
    setEditingId(null);
    setNotice(editingId ? "Quote saved. If it was already sent, resend it so the client sees the new amount." : "Draft quote saved.");
    await load();
  }

  async function sendQuote(quote: QuoteRow) {
    if (busy) return;
    if (!quote.client_email) {
      setError("Add the client's email to this quote before sending.");
      return;
    }
    setBusy(`send-${quote.id}`); setError(""); setNotice("");
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const res = await fetch("/api/quotes/send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(sessionData.session?.access_token
            ? { Authorization: `Bearer ${sessionData.session.access_token}` }
            : {}),
        },
        body: JSON.stringify({ quoteId: quote.id }),
      });
      const json = await res.json().catch(() => ({} as Record<string, unknown>));
      if (!res.ok || json.ok === false) {
        setError(
          `Could not send quote: ${(json.error as string) || (json.message as string) || `send endpoint returned ${res.status}. If migration 0032 / the send endpoint is not deployed yet, run/deploy it first.`}`
        );
        return;
      }
      setNotice(
        `Quote sent to ${quote.client_email}${json.emailStatus ? ` (email: ${String(json.emailStatus)})` : ""}. The client can approve or decline from the signed link — no account needed.`
      );
      await load();
    } catch {
      setError("Could not send quote — network error. Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  }

  async function decideQuote(quote: QuoteRow, status: "approved" | "declined") {
    if (busy) return;
    setBusy(`decide-${quote.id}`); setError(""); setNotice("");
    const { data, error: err } = await supabase.from("client_quotes")
      .update({
        status,
        decided_at: new Date().toISOString(),
        decision_note: (decisionNotes[quote.id] ?? "").trim() || null,
      })
      .eq("id", quote.id).in("status", ["draft", "sent"]).select("id");
    setBusy(null);
    if (err || !data?.length) {
      if (isMissing0032(err)) setMissing0032(true);
      setError(err ? `Could not mark quote ${status}: ${err.message}` : "This quote was already decided — reload to see its current status.");
      return;
    }
    setNotice(status === "approved"
      ? "Quote marked approved. You can now convert it to a contract below."
      : "Quote marked declined.");
    await load();
  }

  async function duplicateQuote(quote: QuoteRow) {
    if (busy) return;
    setBusy(`dup-${quote.id}`); setError(""); setNotice("");
    const { error: err } = await supabase.from("client_quotes").insert({
      org_id: me?.orgId ?? null,
      service_request_id: quote.service_request_id ?? requestId ?? null,
      crm_contact_id: quote.crm_contact_id ?? crmContactId ?? null,
      contract_id: mode === "contract" ? contractId ?? null : null,
      client_email: quote.client_email, client_name: quote.client_name,
      title: quote.title, scope: quote.scope, amount: quote.amount,
      status: "draft", created_by: me?.id ?? null, assigned_to: me?.id ?? null,
    });
    setBusy(null);
    if (err) {
      if (isMissing0032(err)) setMissing0032(true);
      setError(`Could not duplicate quote: ${err.message}`);
      return;
    }
    setNotice("Copied as a new draft quote — edit the amount/date, then send.");
    await load();
  }

  /** Link an approved quote to an existing contract (both directions). */
  async function convertToContract(quote: QuoteRow, targetContractId: string) {
    if (busy || !targetContractId) return;
    setBusy(`convert-${quote.id}`); setError(""); setNotice("");
    const contractPatch: Record<string, unknown> = { client_quote_id: quote.id };
    if (props.originalBudget != null) contractPatch.original_budget_amount = props.originalBudget;
    const { data: updated, error: contractErr } = await supabase
      .from("contracts").update(contractPatch).eq("id", targetContractId).select("id");
    if (contractErr || !updated?.length) {
      setBusy(null);
      if (isMissing0032(contractErr)) setMissing0032(true);
      setError(contractErr
        ? `Could not link quote to contract: ${contractErr.message}`
        : "Could not link quote to contract — contract not found or not assigned to you.");
      return;
    }
    const { error: quoteErr } = await supabase.from("client_quotes")
      .update({ contract_id: targetContractId, status: "converted" })
      .eq("id", quote.id).eq("status", "approved");
    setBusy(null);
    if (quoteErr) {
      setError(`Contract linked, but the quote status did not update: ${quoteErr.message}`);
      await load();
      return;
    }
    setNotice("Quote converted — linked to the contract. Profit below now compares quote, contract total, and contractor cost.");
    await load();
  }

  async function saveContractorCost() {
    if (busy || !effectiveContractId) return;
    const raw = (costDraft ?? "").trim();
    const value = raw === "" ? null : Number(raw);
    if (value != null && (Number.isNaN(value) || value < 0)) {
      setError("Contractor cost must be a number of 0 or more — this is what we pay the contractor.");
      return;
    }
    setBusy("cost"); setError(""); setNotice("");
    const { data, error: err } = await supabase.from("contracts")
      .update({ contractor_cost_amount: value }).eq("id", effectiveContractId).select("id");
    setBusy(null);
    if (err || !data?.length) {
      if (isMissing0032(err)) setMissing0032(true);
      setError(err
        ? `Could not save contractor cost: ${err.message}`
        : "Could not save contractor cost — contract not found or not assigned to you.");
      return;
    }
    setCostDraft(null);
    setNotice("Planned contractor cost saved. Expected profit updated below.");
    await load();
  }

  const profitRows: [string, string][] = [
    ["Original client budget", money(budget)],
    [
      approvedQuote ? "Quote — what the client pays (approved)" : "Quote — what the client pays (latest)",
      money(quoteAmount),
    ],
    ...(budget != null && quoteAmount != null
      ? [["Quote vs budget variance", moneySigned(quoteAmount - budget)] as [string, string]]
      : []),
    ["Contract total — incl. approved scope changes", money(contractTotal ?? profit?.revenue)],
    ["Contractor cost planned — what we pay the contractor", money(plannedCost)],
    ["Contractor payout paid so far", money(profit?.payout)],
    ["Expenses (approved, linked)", money(profit?.expenses)],
    ["Labor cost", money(profit?.labor)],
    ["Expected profit (revenue − planned cost − expenses − labor)", money(expectedProfit)],
    ["Expected margin", pct(expectedMargin)],
    ["Actual profit so far (revenue − payout paid − expenses − labor)", money(actualProfit)],
    ["Actual margin so far", pct(actualMargin)],
  ];

  return (
    <section
      aria-labelledby={`qp-heading-${uid}`}
      className="w-full min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-white/10 dark:bg-white/5"
    >
      <div className="flex flex-wrap items-center gap-3 bg-[#0a1f44] px-5 py-4 sm:px-6">
        <div className="min-w-0 flex-1">
          <h2 id={`qp-heading-${uid}`} className="text-base font-semibold text-white">
            Quote &amp; profit
          </h2>
          <p className="mt-0.5 text-xs text-slate-300">
            Admin/manager only — clients see only their quote, never costs or profit.
          </p>
        </div>
        <button type="button" className={btnGreen} onClick={openCreate} disabled={missing0032}>
          New quote
        </button>
      </div>

      <div className="space-y-5 p-5 sm:p-6">
        <p className="text-sm text-slate-600 dark:text-slate-300">
          <strong className="text-[#0a1f44] dark:text-white">Quote</strong> = what the client pays.{" "}
          <strong className="text-[#0a1f44] dark:text-white">Contract total</strong> = quote plus any
          approved scope changes.{" "}
          <strong className="text-[#0a1f44] dark:text-white">Contractor cost</strong> = what we pay the
          contractor. <strong className="text-[#0a1f44] dark:text-white">Profit</strong> = revenue
          (contract total, or quote before a contract exists) minus contractor cost, expenses, and labor.
        </p>

        {missing0032 && (
          <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200">
            Quotes are not set up in this database yet — run migration 0032
            (client_quotes, contract quote/cost columns, contract_profitability),
            then reload this page. Nothing was saved.
          </p>
        )}
        {error && !missing0032 && (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-300">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800 dark:border-green-800 dark:bg-green-950 dark:text-green-300">
            {notice}
          </p>
        )}

        {showForm && !missing0032 && (
          <form onSubmit={saveQuote} className="space-y-4 rounded-lg border border-slate-200 p-4 dark:border-white/10">
            <h3 className="font-semibold text-[#0a1f44] dark:text-white">
              {editingId ? "Edit quote" : "New draft quote"}
            </h3>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label htmlFor={`qp-title-${uid}`} className={labelCls}>
                  Title <span aria-hidden="true">*</span><span className="sr-only">(required)</span>
                </label>
                <input id={`qp-title-${uid}`} required maxLength={300} className={inputCls}
                  value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
              </div>
              <div>
                <label htmlFor={`qp-amount-${uid}`} className={labelCls}>
                  Quote amount — client pays ($) <span aria-hidden="true">*</span>
                  <span className="sr-only">(required)</span>
                </label>
                <input id={`qp-amount-${uid}`} required type="number" min="0" step="0.01"
                  inputMode="decimal" className={inputCls} placeholder="0.00"
                  value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
                {budget != null && (
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Original client budget: {money(budget)} — the quote can differ.
                  </p>
                )}
              </div>
              <div>
                <label htmlFor={`qp-valid-${uid}`} className={labelCls}>Valid until</label>
                <input id={`qp-valid-${uid}`} type="date" className={inputCls}
                  value={form.valid_until}
                  onChange={(e) => setForm({ ...form, valid_until: e.target.value })} />
              </div>
              <div>
                <label htmlFor={`qp-name-${uid}`} className={labelCls}>Client name</label>
                <input id={`qp-name-${uid}`} maxLength={200} className={inputCls}
                  value={form.client_name}
                  onChange={(e) => setForm({ ...form, client_name: e.target.value })} />
              </div>
              <div>
                <label htmlFor={`qp-email-${uid}`} className={labelCls}>Client email (for sending)</label>
                <input id={`qp-email-${uid}`} type="email" maxLength={320} className={inputCls}
                  value={form.client_email}
                  onChange={(e) => setForm({ ...form, client_email: e.target.value })} />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor={`qp-scope-${uid}`} className={labelCls}>Scope shown to client</label>
                <textarea id={`qp-scope-${uid}`} rows={3} maxLength={10000} className={inputCls}
                  placeholder="What is included, frequency, exclusions…"
                  value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value })} />
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="submit" className={btnGreen} disabled={busy === "save"}>
                {busy === "save" ? "Saving…" : editingId ? "Save quote" : "Save draft quote"}
              </button>
              <button type="button" className={btnGhost}
                onClick={() => { setShowForm(false); setEditingId(null); }}>
                Cancel
              </button>
            </div>
          </form>
        )}

        {loading ? (
          <p role="status" className="text-sm text-slate-500 dark:text-slate-400">Loading quotes…</p>
        ) : quotes.length === 0 && !missing0032 ? (
          <p className="text-sm text-slate-500 dark:text-slate-400">
            No quotes yet. Create a draft, then send it — the client approves or declines
            from the signed link, or you can mark their decision here.
          </p>
        ) : (
          <ul className="space-y-3" aria-label="Client quotes">
            {quotes.map((quote) => {
              const status = (quote.status ?? "draft").toLowerCase();
              const editable = status === "draft" || status === "sent";
              const decidable = editable;
              const targetContract =
                mode === "contract"
                  ? contractId ?? ""
                  : linkContractId[quote.id] ?? linkedContracts[0]?.id ?? "";
              return (
                <li key={quote.id} className="rounded-lg border border-slate-200 p-4 dark:border-white/10">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="min-w-0 break-words font-medium text-[#0a1f44] dark:text-white">
                      {quote.title || "Quote"}
                    </span>
                    <StatusBadge quote={quote} />
                    <span className="ml-auto text-base font-semibold text-[#0a1f44] dark:text-white">
                      {money(quote.amount)}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    {[
                      quote.quote_number,
                      quote.client_name || quote.client_email
                        ? `For ${[quote.client_name, quote.client_email].filter(Boolean).join(" · ")}`
                        : null,
                      quote.valid_until ? `Valid until ${fmtDate(quote.valid_until)}` : null,
                      quote.sent_at ? `Sent ${fmtDate(quote.sent_at)}` : null,
                      quote.decided_at ? `Decided ${fmtDate(quote.decided_at)}` : null,
                      quote.contract_id ? "Linked to a contract" : null,
                    ].filter(Boolean).join(" · ")}
                  </p>
                  {quote.scope && (
                    <p className="mt-2 whitespace-pre-wrap break-words text-sm text-slate-700 dark:text-slate-200">
                      {quote.scope}
                    </p>
                  )}
                  {quote.decision_note && (
                    <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                      Decision note: {quote.decision_note}
                    </p>
                  )}
                  {(status === "approved" || status === "converted") && (
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      Approved quotes are locked — duplicate as a new draft to change the amount.
                    </p>
                  )}

                  {decidable && (
                    <div className="mt-3">
                      <label htmlFor={`qp-note-${uid}-${quote.id}`} className={labelCls}>
                        Decision note (optional, for manual approve/decline)
                      </label>
                      <input id={`qp-note-${uid}-${quote.id}`} maxLength={1000} className={inputCls}
                        placeholder="e.g. Approved by phone"
                        value={decisionNotes[quote.id] ?? ""}
                        onChange={(e) => setDecisionNotes({ ...decisionNotes, [quote.id]: e.target.value })} />
                    </div>
                  )}

                  {status === "approved" && mode === "request" && linkedContracts.length > 1 && (
                    <div className="mt-3">
                      <label htmlFor={`qp-link-${uid}-${quote.id}`} className={labelCls}>
                        Link to contract
                      </label>
                      <select id={`qp-link-${uid}-${quote.id}`} className={inputCls}
                        value={targetContract}
                        onChange={(e) => setLinkContractId({ ...linkContractId, [quote.id]: e.target.value })}>
                        {linkedContracts.map((c) => (
                          <option key={c.id} value={c.id}>
                            {[c.contract_number, c.title].filter(Boolean).join(" — ") || c.id}
                            {c.final_amount != null ? ` (${money(c.final_amount)})` : ""}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" className={btnGreen} onClick={() => setPreviewQuote(quote)}>
                      Preview quote
                    </button>
                    {editable && (
                      <button type="button" className={btnGhost} onClick={() => openEdit(quote)}>
                        Edit
                      </button>
                    )}
                    {editable && (
                      <button type="button" className={btnNavy}
                        disabled={busy === `send-${quote.id}`}
                        onClick={() => sendQuote(quote)}>
                        {busy === `send-${quote.id}`
                          ? "Sending…"
                          : status === "sent" ? "Resend quote" : "Send quote"}
                      </button>
                    )}
                    {decidable && (
                      <>
                        <button type="button" className={btnGreen}
                          disabled={busy === `decide-${quote.id}`}
                          onClick={() => decideQuote(quote, "approved")}>
                          Mark approved
                        </button>
                        <button type="button" className={btnGhost}
                          disabled={busy === `decide-${quote.id}`}
                          onClick={() => decideQuote(quote, "declined")}>
                          Mark declined
                        </button>
                      </>
                    )}
                    {status === "approved" && targetContract && (
                      <button type="button" className={btnGreen}
                        disabled={busy === `convert-${quote.id}`}
                        onClick={() => convertToContract(quote, targetContract)}>
                        {busy === `convert-${quote.id}`
                          ? "Linking…"
                          : mode === "contract"
                            ? "Convert: link quote to this contract"
                            : "Convert: link quote to contract"}
                      </button>
                    )}
                    {status === "approved" && mode === "request" && !targetContract && requestId && (
                      <Link
                        href={`/contracts/new?source_type=service_request&source_id=${requestId}&quote_id=${quote.id}`}
                        className={btnGreen}
                      >
                        Create contract from quote
                      </Link>
                    )}
                    {(status === "declined" || status === "expired" || status === "approved" || status === "converted") && (
                      <button type="button" className={btnGhost}
                        disabled={busy === `dup-${quote.id}`}
                        onClick={() => duplicateQuote(quote)}>
                        Duplicate as draft
                      </button>
                    )}
                  </div>
                  {status === "approved" && mode === "request" && !targetContract && (
                    <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                      After creating the contract, come back here and convert this quote
                      to link it (quote amount vs contract total vs contractor cost).
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {/* ---- Profit summary (admin/manager only; panel never renders otherwise) ---- */}
        <div className="rounded-lg border border-slate-200 p-4 dark:border-white/10">
          <h3 className="text-sm font-semibold text-[#0a1f44] dark:text-white">
            Profit summary{props.isAdmin ? " (admin)" : " (manager)"}
          </h3>
          <dl className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
            {profitRows.map(([k, v]) => (
              <div key={k} className="flex items-baseline justify-between gap-3">
                <dt className="text-slate-500 dark:text-slate-400">{k}</dt>
                <dd className="shrink-0 text-right font-medium text-slate-800 dark:text-slate-100">{v}</dd>
              </div>
            ))}
          </dl>

          {effectiveContractId ? (
            <div className="mt-4">
              <label htmlFor={`qp-cost-${uid}`} className={labelCls}>
                Contractor cost planned — what we pay the contractor ($)
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <input id={`qp-cost-${uid}`} type="number" min="0" step="0.01" inputMode="decimal"
                  className="min-h-[44px] w-44 rounded-lg border border-slate-500 bg-white px-3 py-2 text-sm text-slate-900 focus:border-green-700 focus:outline-none focus:ring-2 focus:ring-green-700/40 dark:border-white/30 dark:bg-white/5 dark:text-white"
                  placeholder="Planned $"
                  value={costDraft ?? (plannedCost ?? "")}
                  onChange={(e) => setCostDraft(e.target.value)} />
                <button type="button" className={btnGhost} disabled={busy === "cost" || missing0032}
                  onClick={saveContractorCost}>
                  {busy === "cost" ? "Saving…" : "Save contractor cost"}
                </button>
              </div>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Expected profit uses this planned cost; actual profit uses payout already paid.
                {profitFromView
                  ? ""
                  : " Profitability view not available yet (run 0032) — totals above are computed from contract total, payout paid, and approved expenses; labor and planned cost need 0032."}
              </p>
            </div>
          ) : (
            <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
              No contract linked yet — contractor cost and actual profit appear once the
              approved quote is converted to a contract. Until then, compare the quote
              against the original budget above.
            </p>
          )}
        </div>
      </div>
      {previewQuote && (
        <QuotePreviewModal
          quote={{
            quoteNumber: previewQuote.quote_number,
            clientName: previewQuote.client_name,
            clientEmail: previewQuote.client_email,
            title: previewQuote.title,
            scope: previewQuote.scope,
            amount: previewQuote.amount,
            status: previewQuote.status,
            validUntil: previewQuote.valid_until,
            sentAt: previewQuote.sent_at,
            createdAt: previewQuote.created_at,
          }}
          onClose={() => setPreviewQuote(null)}
        />
      )}
    </section>
  );
}
