"use client";

/* Business reports (SONED-style expansion beyond compliance):
   labor hours/cost, revenue, expenses, profit, invoices/payments,
   proposals win rate, CRM pipeline, contracts, employees, contractors,
   timesheets — date-range filtered, CSV/PDF export per report + all.
   Visibility: owner/admin = all; manager = assigned only (RLS *_visible
   views + invoices.assigned_to, plus client-side owner filter as defense);
   employees/members never reach this page (ReportsPage gate) and no
   dollar query is made for them. Pay rates (employee_pay) are admin-only
   in RLS; manager labor/profit come from contract_profitability
   (assigned contracts only, 0032/0034) — full profit for assigned
   work, nothing for unassigned. */

import { useCallback, useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { Download, FileText, Loader2, RefreshCcw } from "lucide-react";

type Row = Record<string, any>;
type Section = { key: string; title: string; head: string[]; rows: (string | number)[][] };

const money = (n: number) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const money2 = (n: number) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const num = (v: any) => (v == null || isNaN(Number(v)) ? 0 : Number(v));
const cents = (v: any) => num(v) / 100;
const dstr = (v: any) => (v ? String(v).slice(0, 10) : "—");
const numOrNull = (v: any) => (v == null || v === "" || isNaN(Number(v)) ? null : Number(v));
// contract_profitability margins are percent (0032: 26.32 = 26.32%).
const marginPct = (v: any) => numOrNull(v);

function csvCell(v: string | number) {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function sectionCsv(s: Section) {
  return [s.head, ...s.rows].map((r) => r.map(csvCell).join(",")).join("\n");
}
function sectionPdf(sections: Section[], title: string, range: string) {
  const doc = new jsPDF();
  doc.setFont("helvetica", "bold"); doc.setFontSize(16);
  doc.text(`iVIbeZ Solutions — ${title}`, 14, 16);
  doc.setFont("helvetica", "normal"); doc.setFontSize(10);
  doc.text(`Period: ${range}  •  Generated ${new Date().toLocaleString()}  •  Confidential`, 14, 23);
  let y = 30;
  for (const s of sections) {
    if (y > 250) { doc.addPage(); y = 16; }
    doc.setFont("helvetica", "bold"); doc.setFontSize(12);
    doc.text(s.title, 14, y); y += 3;
    autoTable(doc, {
      startY: y, head: [s.head], body: s.rows.map((r) => r.map(String)),
      styles: { fontSize: 8 }, headStyles: { fillColor: [10, 31, 68] },
    });
    y = (doc as any).lastAutoTable.finalY + 10;
  }
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i); doc.setFontSize(8);
    doc.text(`Page ${i} of ${pages}`, 196, 290, { align: "right" });
  }
  doc.save(`ivibez-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.pdf`);
}

const PRESETS = ["This month", "Last month", "This quarter", "Year to date", "Last 12 months", "All time", "Custom"] as const;
function presetRange(p: string): [string, string] {
  const now = new Date(); const y = now.getFullYear(), m = now.getMonth();
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const end = iso(now);
  switch (p) {
    case "This month": return [iso(new Date(y, m, 1)), end];
    case "Last month": return [iso(new Date(y, m - 1, 1)), iso(new Date(y, m, 0))];
    case "This quarter": return [iso(new Date(y, Math.floor(m / 3) * 3, 1)), end];
    case "Year to date": return [`${y}-01-01`, end];
    case "Last 12 months": return [iso(new Date(y - 1, m, now.getDate())), end];
    case "All time": return ["2000-01-01", end];
    default: return [iso(new Date(y, m, 1)), end];
  }
}

export default function BusinessReports({ role, userId }: { role: string; userId: string }) {
  const supabase = useMemo(() => createClient(), []);
  const isAdmin = role === "owner" || role === "admin";
  const [preset, setPreset] = useState<string>("This month");
  const [[from, to], setRange] = useState<[string, string]>(() => presetRange("This month"));
  const [data, setData] = useState<Record<string, Row[]>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [truncated, setTruncated] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError("");
    const LIM = 5000;
    const q = async (table: string, cols: string, dateCol?: string) => {
      let query: any = supabase.from(table).select(cols).limit(LIM);
      if (dateCol) query = query.gte(dateCol, from).lte(dateCol, dateCol.endsWith("_at") ? `${to}T23:59:59` : to);
      const { data: rows, error: e } = await query;
      if (e) return { rows: [] as Row[], err: `${table}: ${e.message}` };
      return { rows: (rows ?? []) as Row[], err: "" };
    };
    const specs: [string, string, string, string?][] = [
      ["invoices", "invoices", "id,invoice_number,status,billing_name,total_cents,amount_paid_cents,balance_due_cents,issue_date,due_date,paid_at,assigned_to,created_by", "issue_date"],
      ["payments", "invoice_payments", "amount_cents,status,method,paid_at,created_at,invoice_id", "created_at"],
      ["expenses", "expenses", "expense_date,category,vendor,amount,status,description,profile_id,contract_id", "expense_date"],
      ["timesheets", "timesheets", "work_date,hours,status,entry_type,employee_id,profile_id", "work_date"],
      ["employees", "employees", "id,full_name,job_title,role,employment_type,status,start_date,profile_id"],
      ["pay", "employee_pay", "employee_id,pay_rate,pay_type"],
      ["payRuns", "employee_payments", "employee_id,period_start,period_end,hours,gross_amount,status,paid_at,created_at", "created_at"],
      ["proposals", "proposals_visible", "title,agency,naics,status,estimated_value,awarded_value,owner_id,created_at,decision_at,due_at", "created_at"],
      ["crm", "crm_contacts_visible", "name,company,kind,status,source,estimated_value,owner_id,created_at,next_follow_up", "created_at"],
      ["contracts", "contracts_visible", "id,contract_number,title,status,payment_status,final_amount,owner_id,created_at,period_start,period_end,service_request_id,source_request_id,entity_name", "created_at"],
      ["contractors", "contractors", "id,company_name,contact_name,trade,status,insurance_expiry,license_expiry,w9_on_file,agreement_signed"],
      ["assignments", "contractor_assignments", "title,client_name,amount,payout_amount,payout_status,status,start_date,end_date,contractor_id,contract_id,created_by", "start_date"],
      // 0026 profit tracking: unfiltered by period so a contract's lifetime
      // costs are complete; RLS scopes manager to assigned contracts.
      ["requests", "service_requests_visible", "id,tracking_id,title,budget_amount,form_data,requester_email,assigned_to"],
      ["scopeChanges", "contract_scope_changes_visible", "contract_id,title,price_impact,status,amount_applied_at,decided_at"],
      ["contractPayments", "contract_payments", "contract_id,amount,payment_status,paid_at"],
      ["contractExpenses", "expenses", "contract_id,amount,status"],
      ["contractAssignments", "contractor_assignments", "contract_id,payout_amount,amount,payout_status,status"],
      // 0032 client quotes + profitability: unfiltered lifetime like
      // the contract-profit specs above (a quote/contract is not a
      // period event). select("*") + error-tolerant below so the page
      // degrades to empty pre-0032 instead of an error banner; RLS /
      // the view scope a manager to assigned rows.
      ["quotes", "client_quotes", "*"],
      ["profitability", "contract_profitability", "*"],
    ];
    const results = await Promise.all(specs.map(([, t, c, d]) => q(t, c, d)));
    const out: Record<string, Row[]> = {}; const errs: string[] = [];
    let trunc = false;
    specs.forEach(([key], i) => {
      out[key] = results[i].rows;
      if (results[i].rows.length >= LIM) trunc = true;
      // employee_pay / roster are expected to be denied for managers — not an error banner.
      // quotes / profitability are absent pre-0032 — empty, not an error.
      if (results[i].err && !["pay", "employees", "quotes", "profitability"].includes(key)) errs.push(results[i].err);
    });
    // Manager: assigned only (defense-in-depth on top of RLS).
    if (!isAdmin) {
      out.invoices = out.invoices.filter((r) => r.assigned_to === userId || r.created_by === userId);
      out.proposals = out.proposals.filter((r) => r.owner_id === userId);
      out.crm = out.crm.filter((r) => r.owner_id === userId);
      out.contracts = out.contracts.filter((r) => r.owner_id === userId);
      // Quotes: assigned only. Profitability rows are only rendered
      // joined to the (already scoped) contracts list, so they need
      // no client-side filter on top of the view/RLS scoping.
      out.quotes = out.quotes.filter((r) => r.assigned_to === userId || r.created_by === userId);
      // 0034: every dollar list scoped to assigned contracts / own
      // records — RLS lets a manager approve org expenses, so the
      // report must not aggregate unassigned costs.
      const assignedIds = new Set(out.contracts.map((r) => r.id));
      const invoiceIds = new Set(out.invoices.map((r) => r.id));
      out.payments = out.payments.filter((r) => invoiceIds.has(r.invoice_id));
      out.expenses = out.expenses.filter((r) =>
        r.profile_id === userId || (r.contract_id && assignedIds.has(r.contract_id)));
      out.assignments = out.assignments.filter((r) =>
        r.created_by === userId || (r.contract_id && assignedIds.has(r.contract_id)));
      out.scopeChanges = out.scopeChanges.filter((r) => assignedIds.has(r.contract_id));
      out.contractPayments = out.contractPayments.filter((r) => assignedIds.has(r.contract_id));
      out.contractExpenses = out.contractExpenses.filter((r) => assignedIds.has(r.contract_id));
      out.contractAssignments = out.contractAssignments.filter((r) => assignedIds.has(r.contract_id));
      out.profitability = out.profitability.filter((r) => assignedIds.has(r.contract_id));
      const linkedReqIds = new Set(out.contracts.flatMap((r) =>
        [r.service_request_id, r.source_request_id].filter(Boolean)));
      out.requests = out.requests.filter((r) =>
        r.assigned_to === userId || linkedReqIds.has(r.id));
    }
    setData(out); setTruncated(trunc); setError(errs.join("  •  ")); setLoading(false);
  }, [supabase, from, to, isAdmin, userId]);

  useEffect(() => { load(); }, [load]);

  const m = useMemo(() => {
    const g = (k: string) => data[k] ?? [];
    const inv = g("invoices"), pay = g("payments"), exp = g("expenses"), ts = g("timesheets");
    const collected = pay.filter((p) => p.status === "succeeded").reduce((s, p) => s + cents(p.amount_cents), 0)
      - pay.filter((p) => p.status === "refunded").reduce((s, p) => s + cents(p.amount_cents), 0);
    const invoiced = inv.filter((i) => i.status !== "void").reduce((s, i) => s + cents(i.total_cents), 0);
    const outstanding = inv.filter((i) => ["sent", "viewed", "partially_paid", "overdue"].includes(i.status))
      .reduce((s, i) => s + cents(i.balance_due_cents), 0);
    const today = new Date().toISOString().slice(0, 10);
    const overdue = inv.filter((i) => cents(i.balance_due_cents) > 0 && i.due_date && i.due_date < today
      && !["paid", "void", "draft"].includes(i.status));
    const expApproved = exp.filter((e) => ["approved", "reimbursed"].includes(e.status));
    const expenseTotal = expApproved.reduce((s, e) => s + num(e.amount), 0);
    const workTs = ts.filter((t) => (t.entry_type ?? "work") === "work");
    const approvedTs = workTs.filter((t) => ["approved", "paid"].includes(t.status));
    const laborHours = approvedTs.reduce((s, t) => s + num(t.hours), 0);
    const allHours = workTs.reduce((s, t) => s + num(t.hours), 0);
    const payByEmp = new Map(g("pay").map((p) => [p.employee_id, p]));
    let laborCost = 0, unratedHours = 0;
    for (const t of approvedTs) {
      const p = payByEmp.get(t.employee_id);
      if (p && p.pay_type === "hourly" && p.pay_rate != null) laborCost += num(t.hours) * num(p.pay_rate);
      else unratedHours += num(t.hours);
    }
    const payRunGross = g("payRuns").filter((p) => p.status === "paid").reduce((s, p) => s + num(p.gross_amount), 0);
    const contractorPaid = g("assignments").filter((a) => a.payout_status === "paid")
      .reduce((s, a) => s + num(a.payout_amount ?? a.amount), 0);
    const totalCost = expenseTotal + laborCost + contractorPaid;
    const profit = collected - totalCost;
    const props = g("proposals");
    const won = props.filter((p) => p.status === "won"), lost = props.filter((p) => p.status === "lost");
    const decided = won.length + lost.length;
    const crmOpen = g("crm").filter((c) => !["won", "lost", "inactive"].includes(c.status));
    return {
      inv, pay, exp, ts, collected, invoiced, outstanding, overdue, expenseTotal, expApproved,
      laborHours, allHours, laborCost, unratedHours, payRunGross, contractorPaid, totalCost,
      profit, margin: collected > 0 ? (profit / collected) * 100 : 0,
      props, won, lost, winRate: decided ? (won.length / decided) * 100 : 0,
      wonValue: won.reduce((s, p) => s + num(p.awarded_value ?? p.estimated_value), 0),
      crmOpen, pipeline: crmOpen.reduce((s, c) => s + num(c.estimated_value), 0)
        + props.filter((p) => ["draft", "in_review", "submitted"].includes(p.status))
          .reduce((s, p) => s + num(p.estimated_value), 0),
      contracts: g("contracts"),
      contractValue: g("contracts").reduce((s, c) => s + num(c.final_amount), 0),
      // 0032 client quotes (lifetime, RLS/manager-scoped; [] pre-0032).
      quotes: g("quotes"),
      quotesApprovedTotal: g("quotes")
        .filter((q) => ["approved", "converted"].includes(q.status))
        .reduce((s, q) => s + num(q.amount), 0),
      quotesSentTotal: g("quotes")
        .filter((q) => q.status === "sent")
        .reduce((s, q) => s + num(q.amount), 0),
      // Per-contract budget/profit (0026). Profit = contract total
      // (incl. approved scope changes) - contractor payout paid -
      // approved/reimbursed expenses linked to the contract. Payout =
      // paid contract_payments, plus paid linked assignments only when
      // no contract_payment exists (same job tracked in both systems
      // must not double-count).
      contractProfit: g("contracts").map((c) => {
        const reqId = c.source_request_id ?? c.service_request_id;
        const req = reqId ? g("requests").find((r) => r.id === reqId) : null;
        // All approved scope; base subtracts only the applied part
        // (pre-0026 approvals join the total via the 0027 backfill).
        const appliedScope = g("scopeChanges")
          .filter((x) => x.contract_id === c.id && x.status === "approved" && x.amount_applied_at)
          .reduce((sum, x) => sum + num(x.price_impact), 0);
        const approvedScope = g("scopeChanges")
          .filter((x) => x.contract_id === c.id && x.status === "approved")
          .reduce((sum, x) => sum + num(x.price_impact), 0);
        const total = num(c.final_amount);
        const paidPayments = g("contractPayments")
          .filter((x) => x.contract_id === c.id && x.payment_status === "paid");
        const payoutFromPayments = paidPayments.reduce((sum, x) => sum + num(x.amount), 0);
        const payoutFromAssignments = paidPayments.length ? 0 : g("contractAssignments")
          .filter((x) => x.contract_id === c.id && x.payout_status === "paid" && x.status !== "cancelled")
          .reduce((sum, x) => sum + num(x.payout_amount ?? x.amount), 0);
        const payout = payoutFromPayments + payoutFromAssignments;
        const expenses = g("contractExpenses")
          .filter((x) => x.contract_id === c.id && ["approved", "reimbursed"].includes(x.status))
          .reduce((sum, x) => sum + num(x.amount), 0);
        const profit = total - payout - expenses;
        // 0032 profitability view (joined by contract_id) is the
        // source when present; every field falls back to the
        // existing calculation / linked records when the view is
        // empty (pre-0032) or a column is null.
        const prof = g("profitability").find((p) => p.contract_id === c.id) ?? null;
        const budget = req?.budget_amount != null ? num(req.budget_amount) : null;
        const approvedQuote = g("quotes")
          .filter((q) => q.contract_id === c.id && ["approved", "converted"].includes(q.status))
          .sort((x, y) => String(y.decided_at ?? "").localeCompare(String(x.decided_at ?? "")))[0];
        const plannedFromAssignments = g("contractAssignments")
          .filter((x) => x.contract_id === c.id && x.status !== "cancelled")
          .reduce((sum, x) => sum + num(x.payout_amount ?? x.amount), 0);
        const originalBudget = numOrNull(prof?.original_budget) ?? budget;
        const quoteAmount = numOrNull(prof?.quote_amount)
          ?? (approvedQuote ? num(approvedQuote.amount) : null);
        const revenue = numOrNull(prof?.revenue_amount) ?? total;
        const contractTotal = numOrNull(prof?.contract_total) ?? total;
        const contractorCostPlanned = numOrNull(prof?.contractor_cost_planned)
          ?? (plannedFromAssignments > 0 ? plannedFromAssignments : null);
        const payoutPaid = numOrNull(prof?.contractor_payout_paid) ?? payout;
        const expensesApproved = numOrNull(prof?.expenses_approved) ?? expenses;
        const labor = numOrNull(prof?.labor_cost);
        // Expected = client price (quote, else contract total) minus
        // planned contractor cost, expenses and labor; actual =
        // revenue minus what was actually paid out. Without the view
        // both collapse to the existing profit calc above.
        const expectedProfit = numOrNull(prof?.expected_profit)
          ?? (prof || quoteAmount != null || contractorCostPlanned != null
            ? (quoteAmount ?? contractTotal) - (contractorCostPlanned ?? payoutPaid)
              - expensesApproved - (labor ?? 0)
            : profit);
        const actualProfit = numOrNull(prof?.actual_profit)
          ?? (prof ? revenue - payoutPaid - expensesApproved - (labor ?? 0) : profit);
        const expectedMargin = marginPct(prof?.expected_margin_pct)
          ?? ((quoteAmount ?? contractTotal) > 0
            ? (expectedProfit / (quoteAmount ?? contractTotal)) * 100 : 0);
        const actualMargin = marginPct(prof?.actual_margin_pct)
          ?? (revenue > 0 ? (actualProfit / revenue) * 100 : 0);
        return {
          contract: c, req, budget,
          budgetRange: req?.form_data?.budget ?? null,
          base: total - appliedScope, approvedScope, total, payout, expenses, profit,
          margin: total > 0 ? (profit / total) * 100 : 0,
          originalBudget, quoteAmount, revenue, contractTotal,
          contractorCostPlanned, payoutPaid, expensesApproved, labor,
          expectedProfit, expectedMargin, actualProfit, actualMargin,
        };
      }),
    };
  }, [data]);

  // Assigned-manager labor/profit: aggregate from contract_profitability
  // (assigned contracts only); individual pay rates stay admin-only.
  const assignedLabor = m.contractProfit.reduce((sum, r) => sum + (r.labor ?? 0), 0);
  const assignedProfit = m.contractProfit.reduce((sum, r) => sum + r.actualProfit, 0);
  const assignedRevenue = m.contractProfit.reduce((sum, r) => sum + r.revenue, 0);
  const laborCostShown = isAdmin ? m.laborCost : assignedLabor;
  const totalCostShown = isAdmin ? m.totalCost
    : m.expenseTotal + assignedLabor + m.contractorPaid;
  const profitShown = isAdmin ? m.profit : assignedProfit;
  const marginShown = isAdmin ? m.margin
    : assignedRevenue > 0 ? (assignedProfit / assignedRevenue) * 100 : 0;

  const sections = useMemo<Section[]>(() => {
    const g = (k: string) => data[k] ?? [];
    const empName = new Map(g("employees").map((e) => [e.id, e.full_name]));
    const conName = new Map(g("contractors").map((c) => [c.id, c.company_name]));
    const byCat = new Map<string, { n: number; total: number }>();
    m.expApproved.forEach((e) => {
      const k = e.category || "Uncategorized"; const v = byCat.get(k) ?? { n: 0, total: 0 };
      v.n++; v.total += num(e.amount); byCat.set(k, v);
    });
    const laborByEmp = new Map<string, { hours: number; cost: number }>();
    const payByEmp = new Map(g("pay").map((p) => [p.employee_id, p]));
    m.ts.filter((t) => (t.entry_type ?? "work") === "work" && ["approved", "paid"].includes(t.status))
      .forEach((t) => {
        const k = empName.get(t.employee_id) ?? "Unknown employee";
        const v = laborByEmp.get(k) ?? { hours: 0, cost: 0 };
        v.hours += num(t.hours);
        const p = payByEmp.get(t.employee_id);
        if (p?.pay_type === "hourly" && p.pay_rate != null) v.cost += num(t.hours) * num(p.pay_rate);
        laborByEmp.set(k, v);
      });
    const statusCount = (rows: Row[], field = "status") => {
      const map = new Map<string, number>();
      rows.forEach((r) => map.set(r[field] ?? "—", (map.get(r[field] ?? "—") ?? 0) + 1));
      return [...map.entries()].sort((a, b) => b[1] - a[1]);
    };
    return [
      { key: "summary", title: "Summary — revenue, cost & profit", head: ["Metric", "Amount"],
        rows: [
          ["Revenue collected (payments − refunds)", money2(m.collected)],
          ["Invoiced (excl. void)", money2(m.invoiced)],
          ["Outstanding balance", money2(m.outstanding)],
          [`Overdue invoices (${m.overdue.length})`, money2(m.overdue.reduce((s, i) => s + cents(i.balance_due_cents), 0))],
          ["Expenses (approved/reimbursed)", money2(m.expenseTotal)],
          [`Labor — approved work hours`, m.laborHours.toFixed(2)],
          [isAdmin ? "Labor cost (approved hours × hourly rate)" : "Labor cost (assigned contracts)", money2(laborCostShown)],
          ["Pay runs paid (gross)", money2(m.payRunGross)],
          ["Contractor payouts paid", money2(m.contractorPaid)],
          ["Total cost (expenses + labor + contractors)", money2(totalCostShown)],
          [isAdmin ? "Gross profit (collected − total cost)" : "Actual profit (assigned contracts)", money2(profitShown)],
          ["Gross margin %", marginShown.toFixed(1)],
          ["CRM + proposal pipeline value", money2(m.pipeline)],
          ["Proposal win rate %", m.winRate.toFixed(1)],
          ["Won proposal value", money2(m.wonValue)],
          ["Contract value", money2(m.contractValue)],
          [`Client quotes approved (${m.quotes.filter((q) => ["approved", "converted"].includes(q.status)).length})`, money2(m.quotesApprovedTotal)],
          [`Client quotes awaiting decision (${m.quotes.filter((q) => q.status === "sent").length})`, money2(m.quotesSentTotal)],
        ] },
      { key: "invoices", title: "Invoices", head: ["Invoice", "Client", "Status", "Issued", "Due", "Total", "Paid", "Balance"],
        rows: m.inv.map((i) => [i.invoice_number ?? "—", i.billing_name ?? "—", i.status, dstr(i.issue_date), dstr(i.due_date),
          money2(cents(i.total_cents)), money2(cents(i.amount_paid_cents)), money2(cents(i.balance_due_cents))]) },
      { key: "payments", title: "Payments received", head: ["Date", "Method", "Status", "Amount"],
        rows: m.pay.map((p) => [dstr(p.paid_at ?? p.created_at), p.method, p.status, money2(cents(p.amount_cents))]) },
      { key: "expenses", title: "Expenses by category", head: ["Category", "Count", "Total"],
        rows: [...byCat.entries()].sort((a, b) => b[1].total - a[1].total)
          .map(([k, v]) => [k, v.n, money2(v.total)]) },
      { key: "expense-detail", title: "Expense detail", head: ["Date", "Category", "Vendor", "Status", "Amount", "Description"],
        rows: m.exp.map((e) => [dstr(e.expense_date), e.category ?? "—", e.vendor ?? "—", e.status, money2(num(e.amount)), e.description ?? ""]) },
      { key: "labor", title: "Labor by employee (approved work)", head: ["Employee", "Hours", "Labor cost"],
        rows: [...laborByEmp.entries()].sort((a, b) => b[1].hours - a[1].hours)
          .map(([k, v]) => [k, v.hours.toFixed(2), isAdmin ? money2(v.cost) : "Admin only"]) },
      { key: "timesheets", title: "Timesheets", head: ["Date", "Employee", "Type", "Hours", "Status"],
        rows: m.ts.map((t) => [dstr(t.work_date), empName.get(t.employee_id) ?? "—", t.entry_type ?? "work", num(t.hours).toFixed(2), t.status]) },
      { key: "proposals", title: "Proposals & win rate", head: ["Title", "Agency", "NAICS", "Status", "Estimated", "Awarded", "Due"],
        rows: [...m.props.map((p) => [p.title, p.agency ?? "—", p.naics ?? "—", p.status,
          money2(num(p.estimated_value)), money2(num(p.awarded_value)), dstr(p.due_at)]),
          ["WIN RATE", `${m.won.length} won / ${m.lost.length} lost`, "", `${m.winRate.toFixed(1)}%`, "", money2(m.wonValue), ""]] },
      { key: "crm", title: "CRM pipeline", head: ["Name", "Company", "Kind", "Status", "Source", "Estimated value", "Next follow-up"],
        rows: g("crm").map((c) => [c.name, c.company ?? "—", c.kind, c.status, c.source ?? "—", money2(num(c.estimated_value)), dstr(c.next_follow_up)]) },
      { key: "contracts", title: "Contracts", head: ["Contract #", "Title", "Status", "Payment status", "Value", "Period start", "Period end"],
        rows: m.contracts.map((c) => [c.contract_number ?? "—", c.title ?? "—", c.status ?? "—", c.payment_status ?? "—",
          money2(num(c.final_amount)), dstr(c.period_start), dstr(c.period_end)]) },
      { key: "request-budget-profit", title: "Request budget & contract profit",
        head: ["Contract", "Client / entity", "Original budget", "Client quote", "Revenue", "Contract total", "Contractor cost planned", "Payout paid", "Expenses", "Labor", "Expected profit", "Expected margin %", "Actual profit", "Actual margin %"],
        rows: [
          ...m.contractProfit.map((r) => [
            [r.contract.contract_number, r.contract.title].filter(Boolean).join(" — ") || "Contract",
            r.contract.entity_name ?? "—",
            r.originalBudget != null ? money2(r.originalBudget)
              : r.budgetRange ? `Range: ${r.budgetRange}` : "—",
            r.quoteAmount != null ? money2(r.quoteAmount) : "—",
            money2(r.revenue), money2(r.contractTotal),
            r.contractorCostPlanned != null ? money2(r.contractorCostPlanned) : "—",
            money2(r.payoutPaid), money2(r.expensesApproved),
            r.labor != null ? money2(r.labor) : "—",
            money2(r.expectedProfit), r.expectedMargin.toFixed(1),
            money2(r.actualProfit), r.actualMargin.toFixed(1),
          ]),
          ["TOTAL", `${m.contractProfit.length} contracts`,
            money2(m.contractProfit.reduce((sum, r) => sum + (r.originalBudget ?? 0), 0)),
            money2(m.contractProfit.reduce((sum, r) => sum + (r.quoteAmount ?? 0), 0)),
            money2(m.contractProfit.reduce((sum, r) => sum + r.revenue, 0)),
            money2(m.contractProfit.reduce((sum, r) => sum + r.contractTotal, 0)),
            money2(m.contractProfit.reduce((sum, r) => sum + (r.contractorCostPlanned ?? 0), 0)),
            money2(m.contractProfit.reduce((sum, r) => sum + r.payoutPaid, 0)),
            money2(m.contractProfit.reduce((sum, r) => sum + r.expensesApproved, 0)),
            money2(m.contractProfit.reduce((sum, r) => sum + (r.labor ?? 0), 0)),
            money2(m.contractProfit.reduce((sum, r) => sum + r.expectedProfit, 0)),
            (() => { const rev = m.contractProfit.reduce((sum, r) => sum + (r.quoteAmount ?? r.contractTotal), 0);
              return rev > 0 ? (m.contractProfit.reduce((sum, r) => sum + r.expectedProfit, 0) / rev * 100).toFixed(1) : "—"; })(),
            money2(m.contractProfit.reduce((sum, r) => sum + r.actualProfit, 0)),
            (() => { const rev = m.contractProfit.reduce((sum, r) => sum + r.revenue, 0);
              return rev > 0 ? (m.contractProfit.reduce((sum, r) => sum + r.actualProfit, 0) / rev * 100).toFixed(1) : "—"; })(),
          ],
        ] },
      { key: "client-quotes", title: "Client quotes",
        head: ["Quote #", "Client", "Title", "Status", "Amount", "Valid until", "Sent", "Decided"],
        rows: [
          ...[...m.quotes]
            .sort((x, y) => String(y.created_at ?? "").localeCompare(String(x.created_at ?? "")))
            .map((q) => [
              q.quote_number ?? "—",
              q.client_name ?? q.client_email ?? "—",
              q.title ?? "—",
              q.status ?? "—",
              money2(num(q.amount)),
              dstr(q.valid_until), dstr(q.sent_at), dstr(q.decided_at),
            ]),
          ["TOTAL", `${m.quotes.length} quotes`, "", "",
            money2(m.quotes.reduce((sum, q) => sum + num(q.amount), 0)), "", "", ""],
          ["APPROVED", "", "", "",
            money2(m.quotesApprovedTotal), "", "", ""],
          ["AWAITING DECISION", "", "", "",
            money2(m.quotesSentTotal), "", "", ""],
        ] },
      { key: "employees", title: "Employees", head: ["Name", "Title", "Role", "Type", "Status", "Start date"],
        rows: g("employees").map((e) => [e.full_name, e.job_title ?? "—", e.role ?? "—", e.employment_type, e.status, dstr(e.start_date)]) },
      { key: "contractors", title: "Contractors", head: ["Company", "Contact", "Trade", "Status", "W-9", "Agreement", "Insurance expiry", "License expiry"],
        rows: g("contractors").map((c) => [c.company_name, c.contact_name ?? "—", c.trade ?? "—", c.status,
          c.w9_on_file ? "Yes" : "No", c.agreement_signed ? "Yes" : "No", dstr(c.insurance_expiry), dstr(c.license_expiry)]) },
      { key: "assignments", title: "Contractor assignments & payouts", head: ["Assignment", "Contractor", "Client", "Status", "Amount", "Payout", "Payout status"],
        rows: g("assignments").map((a) => [a.title, conName.get(a.contractor_id) ?? "—", a.client_name ?? "—", a.status,
          money2(num(a.amount)), money2(num(a.payout_amount)), a.payout_status]) },
      { key: "status", title: "Counts by status", head: ["Area", "Status", "Count"],
        rows: [
          ...statusCount(m.inv).map(([s, n]) => ["Invoices", s, n]),
          ...statusCount(m.props).map(([s, n]) => ["Proposals", s, n]),
          ...statusCount(g("crm")).map(([s, n]) => ["CRM", s, n]),
          ...statusCount(m.ts).map(([s, n]) => ["Timesheets", s, n]),
          ...statusCount(m.exp).map(([s, n]) => ["Expenses", s, n]),
          ...statusCount(m.quotes).map(([s, n]) => ["Client quotes", s, n]),
        ] as (string | number)[][] },
    ];
  }, [data, m, isAdmin, laborCostShown, totalCostShown, profitShown, marginShown]);

  const rangeLabel = `${from} to ${to}`;
  const kpis: [string, string, string][] = [
    ["Revenue collected", money(m.collected), "payments − refunds"],
    ["Invoiced", money(m.invoiced), `${m.inv.length} invoices`],
    ["Outstanding", money(m.outstanding), `${m.overdue.length} overdue`],
    ["Expenses", money(m.expenseTotal), "approved / reimbursed"],
    ["Labor hours", m.laborHours.toFixed(1), `${m.allHours.toFixed(1)} logged total`],
    ["Labor cost", money(laborCostShown), isAdmin ? (m.unratedHours > 0 ? `${m.unratedHours.toFixed(1)}h no hourly rate` : "approved × rate") : "assigned contracts"],
    ["Total cost", money(totalCostShown), "expenses+labor+contractors"],
    [isAdmin ? "Gross profit" : "Actual profit", money(profitShown), `${marginShown.toFixed(1)}% margin`],
    ["Pipeline", money(m.pipeline), "CRM + open proposals"],
    ["Win rate", `${m.winRate.toFixed(0)}%`, `${m.won.length}W / ${m.lost.length}L`],
    ["Contract value", money(m.contractValue), `${m.contracts.length} contracts`],
    ["Contractor payouts", money(m.contractorPaid), "paid assignments"],
  ];

  // Monthly revenue vs expenses bars
  const monthly = useMemo(() => {
    const map = new Map<string, { rev: number; exp: number }>();
    const key = (v: any) => String(v ?? "").slice(0, 7);
    m.pay.filter((p) => p.status === "succeeded").forEach((p) => {
      const k = key(p.paid_at ?? p.created_at); if (!k) return;
      const v = map.get(k) ?? { rev: 0, exp: 0 }; v.rev += cents(p.amount_cents); map.set(k, v);
    });
    m.expApproved.forEach((e) => {
      const k = key(e.expense_date); if (!k) return;
      const v = map.get(k) ?? { rev: 0, exp: 0 }; v.exp += num(e.amount); map.set(k, v);
    });
    return [...map.entries()].sort().slice(-12);
  }, [m]);
  const maxBar = Math.max(1, ...monthly.flatMap(([, v]) => [v.rev, v.exp]));

  const btn = "inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-gray-400 px-3 py-2 text-sm dark:border-gray-600";
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3 rounded-xl border bg-white p-4 dark:border-gray-700 dark:bg-gray-900">
        <label className="text-sm">Period
          <select aria-label="Report period" value={preset}
            onChange={(e) => { setPreset(e.target.value); if (e.target.value !== "Custom") setRange(presetRange(e.target.value)); }}
            className="mt-1 block min-h-[44px] rounded-lg border px-3 dark:bg-gray-800">
            {PRESETS.map((p) => <option key={p}>{p}</option>)}
          </select>
        </label>
        <label className="text-sm">From
          <input type="date" value={from} aria-label="From date"
            onChange={(e) => { setPreset("Custom"); setRange([e.target.value, to]); }}
            className="mt-1 block min-h-[44px] rounded-lg border px-3 dark:bg-gray-800" />
        </label>
        <label className="text-sm">To
          <input type="date" value={to} aria-label="To date"
            onChange={(e) => { setPreset("Custom"); setRange([from, e.target.value]); }}
            className="mt-1 block min-h-[44px] rounded-lg border px-3 dark:bg-gray-800" />
        </label>
        <button onClick={load} className={btn}><RefreshCcw className="h-4 w-4" /> Refresh</button>
        <button className={btn} onClick={() => download(`ivibez-reports-${from}-${to}.csv`,
          new Blob([sections.map((s) => `${s.title}\n${sectionCsv(s)}`).join("\n\n")], { type: "text/csv" }))}>
          <Download className="h-4 w-4" /> Export all CSV
        </button>
        <button className={btn} onClick={() => sectionPdf(sections, "Business Reports", rangeLabel)}>
          <FileText className="h-4 w-4" /> Export all PDF
        </button>
        <p className="w-full text-xs text-gray-500">
          {isAdmin ? "Admin view: all organization data." :
            "Manager view: only records assigned to you, with full amounts/profit for your assigned contracts; nothing for unassigned work. Individual pay rates are admin-only."}
          {truncated && " Some lists hit the 5,000-row cap — narrow the date range for exact totals."}
        </p>
      </div>

      {error && <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">{error}</p>}
      {loading ? (
        <p className="flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin" /> Loading reports…</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
            {kpis.map(([label, value, sub]) => (
              <div key={label} className="rounded-xl border bg-white p-4 dark:border-gray-700 dark:bg-gray-900">
                <div className="text-xs text-gray-500">{label}</div>
                <div className="text-2xl font-semibold">{value}</div>
                <div className="text-xs text-gray-500">{sub}</div>
              </div>
            ))}
          </div>

          {monthly.length > 0 && (
            <section aria-label="Monthly revenue versus expenses" className="rounded-xl border bg-white p-4 dark:border-gray-700 dark:bg-gray-900">
              <h2 className="font-semibold">Revenue vs expenses by month</h2>
              <div className="mt-3 space-y-2">
                {monthly.map(([k, v]) => (
                  <div key={k} className="grid grid-cols-[64px_1fr] items-center gap-2 text-xs">
                    <span>{k}</span>
                    <span>
                      <span className="block h-3 rounded bg-emerald-600" style={{ width: `${(v.rev / maxBar) * 100}%` }} title={`Revenue ${money2(v.rev)}`} />
                      <span className="mt-0.5 block h-3 rounded bg-red-400" style={{ width: `${(v.exp / maxBar) * 100}%` }} title={`Expenses ${money2(v.exp)}`} />
                    </span>
                  </div>
                ))}
              </div>
              <p className="mt-2 text-xs text-gray-500">Green = collected revenue · Red = approved expenses</p>
            </section>
          )}

          {sections.map((s) => (
            <section key={s.key} className="rounded-xl border bg-white p-4 dark:border-gray-700 dark:bg-gray-900">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-semibold">{s.title} <span className="text-xs font-normal text-gray-500">({s.rows.length} rows)</span></h2>
                <span className="flex gap-2">
                  <button className={btn} onClick={() => download(`ivibez-${s.key}-${from}-${to}.csv`,
                    new Blob([sectionCsv(s)], { type: "text/csv" }))}><Download className="h-4 w-4" /> CSV</button>
                  <button className={btn} onClick={() => sectionPdf([s], s.title, rangeLabel)}>
                    <FileText className="h-4 w-4" /> PDF</button>
                </span>
              </div>
              <div className="mt-3 overflow-x-auto">
                <table className="min-w-full text-left text-sm">
                  <thead><tr>{s.head.map((h) => <th key={h} className="border-b px-2 py-1 text-xs text-gray-500">{h}</th>)}</tr></thead>
                  <tbody>
                    {s.rows.slice(0, 25).map((r, i) => (
                      <tr key={i}>{r.map((c, j) => <td key={j} className="border-b px-2 py-1">{c}</td>)}</tr>
                    ))}
                    {s.rows.length === 0 && <tr><td className="px-2 py-3 text-gray-500" colSpan={s.head.length}>No data in this period.</td></tr>}
                  </tbody>
                </table>
                {s.rows.length > 25 && <p className="mt-2 text-xs text-gray-500">Showing first 25 — export CSV/PDF for all {s.rows.length} rows.</p>}
              </div>
            </section>
          ))}
        </>
      )}
    </div>
  );
}
