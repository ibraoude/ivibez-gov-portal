"use client";

// Expenses: own expense drafts (receipt required over $75), submit for
// approval, and — for managers — an approval queue for OTHER people's
// submitted expenses (approve / reject / reimburse). No self-approval:
// your own expenses never appear in your queue, and the DB trigger in
// migration 0005 enforces the same rule server-side. The expenses table
// comes from migration 0005; until it runs this page shows a plain
// "not set up yet" message instead of breaking.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  supabase, useProfile, input, label, btnPrimary, btnGreen, btnGhost, card,
  PageHeader, Stat, Badge, Empty, money, fmtDate,
} from "@/app/components/backoffice/shared";

type Expense = {
  id: string; org_id: string | null; employee_id: string | null;
  profile_id: string | null; expense_date: string; category: string | null;
  vendor: string | null; amount: number; description: string | null;
  receipt_url: string | null; status: string;
  submitted_at: string | null; approved_by: string | null;
  approved_at: string | null; reimbursed_at: string | null;
};

const CATEGORIES = [
  "Supplies", "Equipment", "Fuel / mileage", "Travel", "Lodging", "Meals",
  "Software", "Phone / internet", "Training", "Other",
];

const RECEIPT_THRESHOLD = 75;
const receiptMissing = (amount: number, receiptUrl: string) =>
  amount > RECEIPT_THRESHOLD && !receiptUrl.trim();
const receiptMessage = `A receipt link is required for expenses over $${RECEIPT_THRESHOLD}.`;

const isMissingTable = (msg: string) =>
  /expenses|does not exist|schema cache|relation/i.test(msg);

export default function ExpensesPage() {
  const { profile, loading } = useProfile();
  const [employeeId, setEmployeeId] = useState<string | null>(null);
  const [employeeLoaded, setEmployeeLoaded] = useState(false);
  const [mine, setMine] = useState<Expense[]>([]);
  const [queue, setQueue] = useState<Expense[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [notSetUp, setNotSetUp] = useState(false);
  const [notice, setNotice] = useState("");
  const [formError, setFormError] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState({
    expense_date: new Date().toISOString().slice(0, 10),
    category: "Supplies", vendor: "", amount: "", description: "", receipt_url: "",
  });

  const load = useCallback(async () => {
    if (!profile) return;
    const { data: emp } = await supabase
      .from("employees").select("id").eq("profile_id", profile.id).maybeSingle();
    setEmployeeId(emp?.id ?? null);
    setEmployeeLoaded(true);

    let q = supabase.from("expenses").select("*")
      .order("expense_date", { ascending: false }).limit(100);
    q = emp
      ? q.or(`profile_id.eq.${profile.id},employee_id.eq.${emp.id}`)
      : q.eq("profile_id", profile.id);
    const { data, error: err } = await q;
    if (err) {
      if (isMissingTable(err.message)) setNotSetUp(true);
      else setError(err.message);
      setMine([]);
    } else {
      setNotSetUp(false);
      setError("");
      setMine(data ?? []);
    }

    if (profile.isManager && !err) {
      const [{ data: pending }, { data: roster }] = await Promise.all([
        supabase.from("expenses").select("*")
          .in("status", ["submitted", "approved"])
          .order("submitted_at", { ascending: true }).limit(100),
        supabase.from("employees").select("id, full_name"),
      ]);
      const map: Record<string, string> = {};
      (roster ?? []).forEach((e: { id: string; full_name: string }) => { map[e.id] = e.full_name; });
      setNames(map);
      // No self-approval: own expenses are excluded from the queue.
      setQueue(
        (pending ?? []).filter(
          (x: Expense) => x.profile_id !== profile.id && x.employee_id !== emp?.id
        )
      );
    } else {
      setQueue([]);
    }
  }, [profile]);

  useEffect(() => { if (profile) load(); }, [profile, load]);

  function validate(amount: number, receiptUrl: string): boolean {
    if (!(amount > 0)) {
      setFormError("Enter an amount greater than $0.");
      return false;
    }
    if (receiptMissing(amount, receiptUrl)) {
      setFormError(receiptMessage);
      return false;
    }
    setFormError("");
    return true;
  }

  async function saveDraft(ev: React.FormEvent) {
    ev.preventDefault();
    if (!profile) return;
    const amount = Number(form.amount);
    if (!form.expense_date || !validate(amount, form.receipt_url)) return;
    setError("");
    setNotice("");
    const fields = {
      expense_date: form.expense_date,
      category: form.category || null,
      vendor: form.vendor || null,
      amount,
      description: form.description || null,
      receipt_url: form.receipt_url.trim() || null,
    };
    let err: { message: string } | null = null;
    if (editingId) {
      ({ error: err } = await supabase.from("expenses")
        .update(fields).eq("id", editingId).in("status", ["draft", "rejected"]));
    } else {
      ({ error: err } = await supabase.from("expenses").insert({
        ...fields,
        org_id: profile.org_id,
        employee_id: employeeId,
        profile_id: profile.id,
        status: "draft",
      }));
    }
    if (err) {
      if (isMissingTable(err.message)) setNotSetUp(true);
      else setError(err.message);
      return;
    }
    setEditingId(null);
    setForm({ ...form, vendor: "", amount: "", description: "", receipt_url: "" });
    setNotice("Expense saved as draft. Submit it when ready.");
    load();
  }

  async function submitExpense(x: Expense) {
    if (receiptMissing(Number(x.amount), x.receipt_url ?? "")) {
      setError(`${receiptMessage} Add a receipt link to the ${fmtDate(x.expense_date)} expense first.`);
      return;
    }
    setError("");
    const { error: err } = await supabase.from("expenses").update({
      status: "submitted", submitted_at: new Date().toISOString(),
    }).eq("id", x.id).in("status", ["draft", "rejected"]);
    if (err) setError(err.message);
    else {
      setNotice("Expense submitted. Another manager approves it — no self-approval.");
      load();
    }
  }

  async function deleteExpense(x: Expense) {
    const { error: err } = await supabase.from("expenses")
      .delete().eq("id", x.id).in("status", ["draft", "rejected"]);
    if (err) setError(err.message);
    else load();
  }

  // Manager queue actions. Own expenses never reach here (filtered out in
  // load); the guard below is belt-and-braces, DB trigger is the enforcer.
  async function review(x: Expense, status: "approved" | "rejected" | "reimbursed") {
    if (!profile) return;
    if (x.profile_id === profile.id || (employeeId && x.employee_id === employeeId)) {
      setError("You cannot approve, reject or reimburse your own expense — another manager must.");
      return;
    }
    setError("");
    const patch: Record<string, string> = { status };
    if (status === "approved" || status === "rejected") {
      patch.approved_by = profile.id;
      patch.approved_at = new Date().toISOString();
    }
    if (status === "reimbursed") patch.reimbursed_at = new Date().toISOString();
    const { error: err } = await supabase.from("expenses").update(patch).eq("id", x.id);
    if (err) setError(err.message);
    else load();
  }

  if (loading) return <p className="p-8 text-slate-500">Loading…</p>;

  const amountNum = Number(form.amount) || 0;
  const showReceiptError =
    formError === receiptMessage || receiptMissing(amountNum, form.receipt_url);

  return (
    <div className="mx-auto max-w-7xl p-6">
      <PageHeader
        title="Expenses"
        sub={`Your expense drafts and submissions. A receipt link is required over $${RECEIPT_THRESHOLD}. Another manager approves — no self-approval.`}
      />
      {error && (
        <p role="alert" className="mb-4 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="mb-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </p>
      )}
      {notSetUp && (
        <p role="status" className="mb-4 rounded border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Expenses are not set up in this database yet — run
          supabase/migrations/0005 (expenses/proposals) first, then reload this page.
        </p>
      )}
      {employeeLoaded && !employeeId && (
        <p className="mb-4 rounded border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600">
          You don&apos;t have an employee profile linked to this login yet.
          {profile?.isManager ? (
            <> Enable one from the Employee view in the sidebar or on{" "}
              <Link href="/my-work" className="font-semibold text-emerald-700 underline">My Work</Link>.</>
          ) : (
            <> Ask an admin to link one so expenses attach to your employee record.</>
          )}
        </p>
      )}

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="My drafts" value={mine.filter((x) => x.status === "draft").length} accent />
        <Stat label="Awaiting approval" value={mine.filter((x) => x.status === "submitted").length} />
        <Stat label="Approved" value={mine.filter((x) => x.status === "approved").length} />
        <Stat
          label="Reimbursed total"
          value={money(mine.filter((x) => x.status === "reimbursed")
            .reduce((s, x) => s + Number(x.amount || 0), 0))}
        />
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[1fr_360px]">
        <div className="space-y-6">
          <div tabIndex={0} role="region" aria-label="Scrollable table" className={`${card} overflow-x-auto p-0`}>
            <h2 className="px-5 pt-5 font-bold text-[#0a1f44]">My expenses</h2>
            {mine.length === 0 ? (
              <Empty text={notSetUp ? "Expenses table not set up yet." : "No expenses yet. Add your first draft on the right."} />
            ) : (
              <table className="mt-3 w-full text-left text-sm">
                <caption className="sr-only">My expenses</caption>
                <thead><tr className="border-b bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <th scope="col" className="px-4 py-3">Date</th>
                  <th scope="col" className="px-4 py-3">Category / vendor</th>
                  <th scope="col" className="px-4 py-3">Amount</th>
                  <th scope="col" className="px-4 py-3">Receipt</th>
                  <th scope="col" className="px-4 py-3">Status</th>
                  <th scope="col" className="px-4 py-3"><span className="sr-only">Actions</span></th>
                </tr></thead>
                <tbody>
                  {mine.map((x) => {
                    const editable = x.status === "draft" || x.status === "rejected";
                    return (
                      <tr key={x.id} className="border-b">
                        <td className="px-4 py-3">{fmtDate(x.expense_date)}</td>
                        <td className="px-4 py-3">
                          <span className="font-semibold text-[#0a1f44]">{x.category ?? "—"}</span>
                          <span className="block text-xs text-slate-500">
                            {[x.vendor, x.description].filter(Boolean).join(" · ")}
                          </span>
                        </td>
                        <td className="px-4 py-3">{money(x.amount)}</td>
                        <td className="px-4 py-3">
                          {x.receipt_url ? (
                            <a href={x.receipt_url} target="_blank" rel="noreferrer"
                              className="font-semibold text-emerald-700 underline"
                              aria-label={`Open receipt for ${x.category ?? "expense"} on ${fmtDate(x.expense_date)}`}>
                              Receipt
                            </a>
                          ) : Number(x.amount) > RECEIPT_THRESHOLD ? (
                            <span className="font-semibold text-red-700">Required &gt; ${RECEIPT_THRESHOLD}</span>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <Badge text={x.status} />
                          {x.status === "submitted" && (
                            <span className="block text-xs text-slate-500">Another manager approves yours</span>
                          )}
                          {x.reimbursed_at && (
                            <span className="block text-xs text-slate-500">{fmtDate(x.reimbursed_at)}</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {editable && (
                            <span className="flex justify-end gap-2">
                              <button type="button" className={btnGhost}
                                aria-label={`Edit expense on ${fmtDate(x.expense_date)}`}
                                onClick={() => {
                                  setEditingId(x.id);
                                  setForm({
                                    expense_date: x.expense_date,
                                    category: x.category ?? "Other",
                                    vendor: x.vendor ?? "",
                                    amount: String(x.amount),
                                    description: x.description ?? "",
                                    receipt_url: x.receipt_url ?? "",
                                  });
                                  setFormError("");
                                }}>Edit</button>
                              <button type="button" className={btnGreen}
                                aria-label={`Submit expense on ${fmtDate(x.expense_date)} for approval`}
                                onClick={() => submitExpense(x)}>Submit</button>
                              <button type="button" className={btnGhost}
                                aria-label={`Delete expense on ${fmtDate(x.expense_date)}`}
                                onClick={() => deleteExpense(x)}>Delete</button>
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {profile?.isManager && (
            <div tabIndex={0} role="region" aria-label="Scrollable table" className={`${card} overflow-x-auto p-0`}>
              <h2 className="px-5 pt-5 font-bold text-[#0a1f44]">Approval queue</h2>
              <p className="px-5 pt-1 text-sm text-slate-500">
                Other people&apos;s submitted expenses. Your own never appear here —
                another manager must approve yours.
              </p>
              {queue.length === 0 ? (
                <Empty text="Nothing waiting for approval." />
              ) : (
                <table className="mt-3 w-full text-left text-sm">
                  <caption className="sr-only">Expense approval queue</caption>
                  <thead><tr className="border-b bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                    <th scope="col" className="px-4 py-3">Employee</th>
                    <th scope="col" className="px-4 py-3">Date</th>
                    <th scope="col" className="px-4 py-3">Category / vendor</th>
                    <th scope="col" className="px-4 py-3">Amount</th>
                    <th scope="col" className="px-4 py-3">Receipt</th>
                    <th scope="col" className="px-4 py-3">Status</th>
                    <th scope="col" className="px-4 py-3"><span className="sr-only">Actions</span></th>
                  </tr></thead>
                  <tbody>
                    {queue.map((x) => {
                      const who = (x.employee_id && names[x.employee_id]) || "Employee";
                      return (
                        <tr key={x.id} className="border-b">
                          <td className="px-4 py-3 font-semibold text-[#0a1f44]">{who}</td>
                          <td className="px-4 py-3">{fmtDate(x.expense_date)}</td>
                          <td className="px-4 py-3">
                            {x.category ?? "—"}
                            <span className="block text-xs text-slate-500">
                              {[x.vendor, x.description].filter(Boolean).join(" · ")}
                            </span>
                          </td>
                          <td className="px-4 py-3">{money(x.amount)}</td>
                          <td className="px-4 py-3">
                            {x.receipt_url ? (
                              <a href={x.receipt_url} target="_blank" rel="noreferrer"
                                className="font-semibold text-emerald-700 underline"
                                aria-label={`Open receipt from ${who} on ${fmtDate(x.expense_date)}`}>
                                Receipt
                              </a>
                            ) : "—"}
                          </td>
                          <td className="px-4 py-3"><Badge text={x.status} /></td>
                          <td className="px-4 py-3 text-right">
                            <span className="flex justify-end gap-2">
                              {x.status === "submitted" && (
                                <>
                                  <button type="button" className={btnGhost}
                                    aria-label={`Approve expense from ${who} on ${fmtDate(x.expense_date)}`}
                                    onClick={() => review(x, "approved")}>Approve</button>
                                  <button type="button" className={btnGhost}
                                    aria-label={`Reject expense from ${who} on ${fmtDate(x.expense_date)}`}
                                    onClick={() => review(x, "rejected")}>Reject</button>
                                </>
                              )}
                              {x.status === "approved" && (
                                <button type="button" className={btnGreen}
                                  aria-label={`Mark expense from ${who} on ${fmtDate(x.expense_date)} reimbursed`}
                                  onClick={() => review(x, "reimbursed")}>Reimburse</button>
                              )}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </div>

        <form className={card} onSubmit={saveDraft} noValidate>
          <h2 className="font-bold text-[#0a1f44]">
            {editingId ? "Edit expense" : "New expense"}
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            Saved as a draft. Receipt link required over ${RECEIPT_THRESHOLD}.
          </p>
          <label htmlFor="expense-date" className={label}>Date *</label>
          <input id="expense-date" type="date" required className={input}
            value={form.expense_date}
            onChange={(e) => setForm({ ...form, expense_date: e.target.value })} />
          <label htmlFor="expense-category" className={label}>Category</label>
          <select id="expense-category" className={input}
            value={form.category}
            onChange={(e) => setForm({ ...form, category: e.target.value })}>
            {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            {!CATEGORIES.includes(form.category) && (
              <option value={form.category}>{form.category}</option>
            )}
          </select>
          <label htmlFor="expense-vendor" className={label}>Vendor</label>
          <input id="expense-vendor" className={input}
            value={form.vendor}
            onChange={(e) => setForm({ ...form, vendor: e.target.value })} />
          <label htmlFor="expense-amount" className={label}>Amount ($) *</label>
          <input id="expense-amount" type="number" min="0" step="0.01" required className={input}
            value={form.amount}
            aria-invalid={showReceiptError || undefined}
            aria-describedby={showReceiptError ? "expense-receipt-error" : undefined}
            onChange={(e) => setForm({ ...form, amount: e.target.value })} />
          <label htmlFor="expense-description" className={label}>Description</label>
          <input id="expense-description" className={input}
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })} />
          <label htmlFor="expense-receipt" className={label}>
            Receipt link{amountNum > RECEIPT_THRESHOLD ? " *" : ""}
          </label>
          <input id="expense-receipt" type="url" className={input}
            placeholder="https://…"
            value={form.receipt_url}
            aria-invalid={showReceiptError || undefined}
            aria-describedby={showReceiptError ? "expense-receipt-error" : "expense-receipt-hint"}
            onChange={(e) => setForm({ ...form, receipt_url: e.target.value })} />
          {showReceiptError ? (
            <p id="expense-receipt-error" role="alert" className="mt-1 text-sm text-red-700">
              {receiptMessage}
            </p>
          ) : (
            <p id="expense-receipt-hint" className="mt-1 text-xs text-slate-500">
              Paste a link to the receipt photo/file. Required over ${RECEIPT_THRESHOLD}.
            </p>
          )}
          {formError && formError !== receiptMessage && (
            <p role="alert" className="mt-2 text-sm text-red-700">{formError}</p>
          )}
          <button className={`${btnPrimary} mt-5 w-full`} type="submit">
            {editingId ? "Save changes" : "Save draft"}
          </button>
          {editingId && (
            <button type="button" className={`${btnGhost} mt-2 w-full`}
              onClick={() => {
                setEditingId(null);
                setForm({ ...form, vendor: "", amount: "", description: "", receipt_url: "" });
                setFormError("");
              }}>
              Cancel edit
            </button>
          )}
        </form>
      </div>
    </div>
  );
}
