"use client";

// Expenses: own expense drafts (receipt required over $75), submit for
// approval, and — for managers — an approval queue for OTHER people's
// submitted expenses (approve / reject / reimburse). No self-approval:
// your own expenses never appear in your queue, and the DB trigger in
// migration 0005 enforces the same rule server-side. The expenses table
// comes from migration 0005; until it runs this page shows a plain
// "not set up yet" message instead of breaking.
//
// Receipts: image/PDF upload (max 10 MB) to the PRIVATE Supabase bucket
// 'expense-receipts' at {user_id}/{uuid}-{filename} (migration 0008).
// expenses.receipt_url stores that storage path; viewing uses a
// 60-minute signed URL. Legacy receipt_url values starting with
// http(s):// are old pasted links and open directly.

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  supabase, useProfile, input, label, btnPrimary, btnGreen, btnGhost, card,
  PageHeader, Stat, Badge, Empty, money, fmtDate,
} from "@/app/components/backoffice/shared";
import { displayName, hasRealName } from "@/lib/display-name";
import { notifyStatusEmail } from "@/lib/email/notify-client";

type Expense = {
  id: string; org_id: string | null; employee_id: string | null;
  profile_id: string | null; expense_date: string; category: string | null;
  vendor: string | null; amount: number; description: string | null;
  receipt_url: string | null; status: string; contract_id?: string | null;
  submitted_at: string | null; approved_by: string | null;
  approved_at: string | null; reimbursed_at: string | null;
};

const CATEGORIES = [
  "Supplies", "Equipment", "Fuel / mileage", "Travel", "Lodging", "Meals",
  "Software", "Phone / internet", "Training", "Other",
];

const RECEIPT_THRESHOLD = 75;
const RECEIPT_BUCKET = "expense-receipts";
const RECEIPT_MAX_BYTES = 10 * 1024 * 1024; // 10 MB, mirrors migration 0008
const receiptMissing = (amount: number, receipt: string) =>
  amount > RECEIPT_THRESHOLD && !receipt.trim();
const receiptMessage = `A receipt is required for expenses over $${RECEIPT_THRESHOLD}.`;

// Legacy rows hold a pasted http(s) link; new rows hold a storage path.
const isLegacyReceiptLink = (receipt: string) => /^https?:\/\//i.test(receipt.trim());

function receiptDisplayName(receipt: string): string {
  if (isLegacyReceiptLink(receipt)) return "Linked receipt";
  const base = receipt.split("/").pop() ?? receipt;
  return base.replace(/^[0-9a-f]{8}-[0-9a-f-]{27,}-/i, "") || "Receipt";
}

function validateReceiptFile(file: File): string {
  const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
  if (!file.type.startsWith("image/") && !isPdf) {
    return "Receipt must be an image or a PDF.";
  }
  if (file.size > RECEIPT_MAX_BYTES) {
    return "Receipt must be 10 MB or smaller.";
  }
  if (file.size === 0) return "That receipt file is empty.";
  return "";
}

function receiptStoragePath(userId: string, file: File): string {
  const safeName =
    file.name.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^\.+/, "").slice(0, 100) ||
    "receipt";
  return `${userId}/${crypto.randomUUID()}-${safeName}`;
}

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
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [receiptFileError, setReceiptFileError] = useState("");
  // Stored path removed/replaced in the form; deleted from the bucket only
  // after the expense saves, so cancelling an edit keeps the old receipt.
  const [removedReceiptPath, setRemovedReceiptPath] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [openingReceiptId, setOpeningReceiptId] = useState<string | null>(null);
  const receiptInputRef = useRef<HTMLInputElement>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState({
    expense_date: new Date().toISOString().slice(0, 10),
    category: "Supplies", vendor: "", amount: "", description: "", receipt_url: "",
    contract_id: "",
  });
  const [contractOptions, setContractOptions] = useState<{ id: string; contract_number: string | null; title: string | null }[]>([]);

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

    // Contract picker (0026 cost attribution). contracts_visible is
    // RLS-scoped; no amounts selected, so employees see no dollars.
    const { data: contractRows } = await supabase.from("contracts_visible")
      .select("id,contract_number,title").order("created_at", { ascending: false }).limit(200);
    setContractOptions(contractRows ?? []);

    if (profile.isManager && !err) {
      const { data: pending } = await supabase.from("expenses").select("*")
        .in("status", ["submitted", "approved"])
        .order("submitted_at", { ascending: true }).limit(100);
      // Submitter/approver names via profiles_directory (0016: employees
      // roster and base profiles are closed to managers — name/role only,
      // no email/phone). Keyed by profile_id; rows with no linked profile
      // fall back to "Employee" in the queue.
      const map: Record<string, string> = {};
      const profileIds = Array.from(new Set(
        (pending ?? []).flatMap((x: Expense) => [x.profile_id, x.approved_by])
          .filter((id): id is string => Boolean(id))
      ));
      if (profileIds.length > 0) {
        const { data: nameRows } = await supabase.from("profiles_directory")
          .select("id, first_name, last_name, full_name")
          .in("id", profileIds);
        (nameRows ?? []).forEach((r) => {
          if (hasRealName(r)) map[r.id] = displayName(r);
        });
      }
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

  function validate(amount: number): boolean {
    if (!(amount > 0)) {
      setFormError("Enter an amount greater than $0.");
      return false;
    }
    // A newly chosen file counts, as does the receipt already on the row.
    if (receiptMissing(amount, receiptFile ? receiptFile.name : form.receipt_url)) {
      setFormError(receiptMessage);
      return false;
    }
    if (receiptFile) {
      const fileError = validateReceiptFile(receiptFile);
      if (fileError) {
        setReceiptFileError(fileError);
        return false;
      }
    }
    setFormError("");
    return true;
  }

  function clearReceiptSelection() {
    setReceiptFile(null);
    setReceiptFileError("");
    if (receiptInputRef.current) receiptInputRef.current.value = "";
  }

  function resetForm() {
    setEditingId(null);
    setForm((f) => ({ ...f, vendor: "", amount: "", description: "", receipt_url: "", contract_id: "" }));
    clearReceiptSelection();
    setRemovedReceiptPath(null);
    setFormError("");
  }

  function onReceiptChange(file: File | null) {
    if (!file) {
      clearReceiptSelection();
      return;
    }
    const fileError = validateReceiptFile(file);
    setReceiptFileError(fileError);
    setReceiptFile(fileError ? null : file);
    if (fileError && receiptInputRef.current) receiptInputRef.current.value = "";
  }

  // Remove the receipt already saved on the row being edited. The stored
  // file itself is deleted only after the expense saves (see saveDraft).
  function removeCurrentReceipt() {
    const current = form.receipt_url.trim();
    if (current && !isLegacyReceiptLink(current)) setRemovedReceiptPath(current);
    setForm((f) => ({ ...f, receipt_url: "" }));
  }

  // View a receipt: legacy http(s) links open directly; stored paths get a
  // 60-minute signed URL from the private bucket.
  async function openReceipt(receipt: string, expenseId?: string) {
    const value = receipt.trim();
    if (!value) return;
    if (isLegacyReceiptLink(value)) {
      window.open(value, "_blank", "noopener,noreferrer");
      return;
    }
    // Open the tab inside the click so popup blockers allow it, then point
    // it at the signed URL once Supabase returns it.
    const win = window.open("", "_blank");
    if (win) win.opener = null;
    setOpeningReceiptId(expenseId ?? "form");
    setError("");
    const { data, error: err } = await supabase.storage
      .from(RECEIPT_BUCKET)
      .createSignedUrl(value, 3600);
    setOpeningReceiptId(null);
    if (err || !data?.signedUrl) {
      win?.close();
      setError(
        `Could not open that receipt${err ? `: ${err.message}` : ""}. ` +
        "If uploads were just set up, migration 0008 may not have run in this database yet."
      );
      return;
    }
    if (win) win.location.href = data.signedUrl;
    else window.open(data.signedUrl, "_blank", "noopener,noreferrer");
  }

  async function saveDraft(ev: React.FormEvent) {
    ev.preventDefault();
    if (!profile || saving) return;
    const amount = Number(form.amount);
    if (!form.expense_date || !validate(amount)) return;
    setError("");
    setNotice("");
    setSaving(true);
    try {
      // Upload first; if the upload fails the expense is not saved without
      // its receipt. If the DB write then fails, remove the orphan upload.
      let receiptValue = form.receipt_url.trim() || null;
      let uploadedPath: string | null = null;
      if (receiptFile) {
        uploadedPath = receiptStoragePath(profile.id, receiptFile);
        const { error: uploadErr } = await supabase.storage
          .from(RECEIPT_BUCKET)
          .upload(uploadedPath, receiptFile, {
            upsert: false,
            contentType: receiptFile.type || "application/octet-stream",
          });
        if (uploadErr) {
          setError(
            `Receipt upload failed: ${uploadErr.message}. ` +
            "If this is the first upload, run supabase/migrations/0008 " +
            "(expense-receipts bucket) in this database, then try again."
          );
          return;
        }
        receiptValue = uploadedPath;
      }
      const fields = {
        expense_date: form.expense_date,
        category: form.category || null,
        vendor: form.vendor || null,
        amount,
        description: form.description || null,
        receipt_url: receiptValue,
        contract_id: form.contract_id || null,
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
        if (uploadedPath) {
          await supabase.storage.from(RECEIPT_BUCKET).remove([uploadedPath]);
        }
        if (isMissingTable(err.message)) setNotSetUp(true);
        else if (/expenses_receipt_over_75_check/i.test(err.message)) setError(receiptMessage);
        else setError(err.message);
        return;
      }
      // Saved: now delete a removed/replaced old receipt file (best effort;
      // a leftover private file is harmless if this fails).
      const stalePath =
        removedReceiptPath ??
        (uploadedPath && form.receipt_url.trim() && !isLegacyReceiptLink(form.receipt_url)
          ? form.receipt_url.trim()
          : null);
      if (stalePath && stalePath !== uploadedPath) {
        await supabase.storage.from(RECEIPT_BUCKET).remove([stalePath]);
      }
      resetForm();
      setNotice("Expense saved as draft. Submit it when ready.");
      load();
    } finally {
      setSaving(false);
    }
  }

  async function submitExpense(x: Expense) {
    if (receiptMissing(Number(x.amount), x.receipt_url ?? "")) {
      setError(`${receiptMessage} Edit the ${fmtDate(x.expense_date)} expense and upload a receipt first.`);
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
    else {
      // Best effort: remove the stored receipt file with its expense.
      if (x.receipt_url && !isLegacyReceiptLink(x.receipt_url)) {
        await supabase.storage.from(RECEIPT_BUCKET).remove([x.receipt_url]);
      }
      if (editingId === x.id) resetForm();
      load();
    }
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
    else {
      // Email the submitter their decision (own amount only).
      notifyStatusEmail("expense", x.id);
      load();
    }
  }

  if (loading) return <p className="p-8 text-slate-500">Loading…</p>;

  const amountNum = Number(form.amount) || 0;
  const showReceiptError =
    formError === receiptMessage ||
    receiptMissing(amountNum, receiptFile ? receiptFile.name : form.receipt_url);

  return (
    <div className="w-full min-w-0">
      <PageHeader
        title="Expenses"
        sub={`Your expense drafts and submissions. A receipt upload is required over $${RECEIPT_THRESHOLD}. Another manager approves — no self-approval.`}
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
                            <button type="button"
                              className="min-h-11 font-semibold text-emerald-700 underline disabled:opacity-50"
                              disabled={openingReceiptId === x.id}
                              onClick={() => openReceipt(x.receipt_url ?? "", x.id)}
                              aria-label={`Open receipt for ${x.category ?? "expense"} on ${fmtDate(x.expense_date)}`}>
                              {openingReceiptId === x.id ? "Opening…" : "Receipt"}
                            </button>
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
                                    contract_id: x.contract_id ?? "",
                                  });
                                  clearReceiptSelection();
                                  setRemovedReceiptPath(null);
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
                      const who = (x.profile_id && names[x.profile_id]) || "Employee";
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
                              <button type="button"
                                className="min-h-11 font-semibold text-emerald-700 underline disabled:opacity-50"
                                disabled={openingReceiptId === x.id}
                                onClick={() => openReceipt(x.receipt_url ?? "", x.id)}
                                aria-label={`Open receipt from ${who} on ${fmtDate(x.expense_date)}`}>
                                {openingReceiptId === x.id ? "Opening…" : "Receipt"}
                              </button>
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
            Saved as a draft. Receipt upload required over ${RECEIPT_THRESHOLD}.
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
          <label htmlFor="expense-contract" className={label}>Contract (optional, for profit tracking)</label>
          <select id="expense-contract" className={input}
            value={form.contract_id}
            onChange={(e) => setForm({ ...form, contract_id: e.target.value })}>
            <option value="">Not linked to a contract</option>
            {contractOptions.map((c) => (
              <option key={c.id} value={c.id}>
                {[c.contract_number, c.title].filter(Boolean).join(" — ") || "Contract"}
              </option>
            ))}
          </select>
          <label htmlFor="expense-description" className={label}>Description</label>
          <input id="expense-description" className={input}
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })} />
          <label htmlFor="expense-receipt" className={label}>
            Receipt photo or PDF{amountNum > RECEIPT_THRESHOLD ? " *" : ""}
          </label>
          {form.receipt_url.trim() && !receiptFile && (
            <div className="mb-2 flex flex-wrap items-center gap-2 rounded border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 break-all text-slate-700">
                Current receipt: {receiptDisplayName(form.receipt_url)}
              </span>
              <button type="button"
                className="min-h-11 font-semibold text-emerald-700 underline disabled:opacity-50"
                disabled={openingReceiptId === "form"}
                onClick={() => openReceipt(form.receipt_url)}
                aria-label="Open current receipt">
                {openingReceiptId === "form" ? "Opening…" : "View"}
              </button>
              <button type="button"
                className="min-h-11 font-semibold text-red-700 underline"
                onClick={removeCurrentReceipt}
                aria-label="Remove current receipt">
                Remove
              </button>
            </div>
          )}
          <input id="expense-receipt" type="file" ref={receiptInputRef}
            accept="image/*,.pdf"
            className={`${input} min-h-11 file:mr-3 file:rounded file:border-0 file:bg-[#0a1f44] file:px-3 file:py-1.5 file:text-sm file:font-semibold file:text-white`}
            aria-invalid={showReceiptError || receiptFileError ? true : undefined}
            aria-describedby={[
              showReceiptError ? "expense-receipt-error" : "",
              receiptFileError ? "expense-receipt-file-error" : "",
              "expense-receipt-hint",
            ].filter(Boolean).join(" ")}
            onChange={(e) => onReceiptChange(e.target.files?.[0] ?? null)} />
          {receiptFile && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
              <span className="min-w-0 flex-1 break-all text-slate-700" role="status">
                {form.receipt_url.trim() ? "Replaces current receipt: " : "Selected: "}
                {receiptFile.name} ({(receiptFile.size / (1024 * 1024)).toFixed(1)} MB)
              </span>
              <button type="button"
                className="min-h-11 font-semibold text-red-700 underline"
                onClick={clearReceiptSelection}
                aria-label="Remove selected receipt file">
                Remove
              </button>
            </div>
          )}
          {showReceiptError && (
            <p id="expense-receipt-error" role="alert" className="mt-1 text-sm text-red-700">
              {receiptMessage}
            </p>
          )}
          {receiptFileError && (
            <p id="expense-receipt-file-error" role="alert" className="mt-1 text-sm text-red-700">
              {receiptFileError}
            </p>
          )}
          <p id="expense-receipt-hint" className="mt-1 text-xs text-slate-500">
            Image or PDF, up to 10 MB. Required over ${RECEIPT_THRESHOLD}.
            Stored privately — only you and an approving manager can view it.
          </p>
          {formError && formError !== receiptMessage && (
            <p role="alert" className="mt-2 text-sm text-red-700">{formError}</p>
          )}
          <button className={`${btnPrimary} mt-5 min-h-11 w-full`} type="submit"
            disabled={saving} aria-busy={saving || undefined}>
            {saving
              ? receiptFile ? "Uploading receipt…" : "Saving…"
              : editingId ? "Save changes" : "Save draft"}
          </button>
          {editingId && (
            <button type="button" className={`${btnGhost} mt-2 min-h-11 w-full`}
              disabled={saving}
              onClick={resetForm}>
              Cancel edit
            </button>
          )}
        </form>
      </div>
    </div>
  );
}
