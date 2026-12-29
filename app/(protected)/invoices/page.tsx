"use client";

// Invoices (admin): list + search + status filter, create manually or from a
// contract / service request (line items, tax %, discount $, due date),
// edit + reassign manager + save & resend (PATCH /api/invoices/[id], then
// POST /[id]/send), send / remind, copy the signed client link, mark
// paid / void, PDF. Paid/void invoices are not editable.
// Owner/admin see all org invoices; a manager sees ONLY invoices assigned
// to them (assigned_to/owner_id = them — RLS scopes rows too, this filter
// is the UI mirror). Employees (member) and employee-view get no access:
// no nav link (lib/permissions/roles.ts) and this page refuses to render
// amounts for them. Until the invoices migration runs, a plain
// "not set up yet" message shows instead of breaking.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  supabase, useProfile, input, btnPrimary, btnGreen, btnGhost, card, Field,
  PageHeader, Stat, Badge, Empty, money, fmtDate,
} from "@/app/components/backoffice/shared";
import { InvoiceView } from "@/app/components/invoices/InvoiceView";
import { StripeStatusPanel } from "@/app/components/invoices/StripeStatusPanel";
import {
  InvoicePaymentsList,
  RecentInvoicePayments,
} from "@/app/components/invoices/PaymentPanels";
import {
  type Invoice, type InvoiceLineItem, INVOICE_STATUSES, computeTotals,
  displayStatus, invoiceLabel, isMissingInvoicesTable, newPublicToken,
  invoiceApi, normalizeInvoice, round2, signedInvoicePath,
} from "@/lib/invoices/invoice";
import { displayName, hasRealName } from "@/lib/display-name";

type Source = "manual" | "contract" | "request";
type ContractOption = {
  id: string; title: string | null; contract_number: string | null;
  final_amount: number | null; client_id: string | null; org_id: string | null;
  owner_id: string | null;
};
type RequestOption = {
  id: string; title: string | null; tracking_id: string | null;
  requester_email: string | null; client_id: string | null; org_id: string | null;
  assigned_to: string | null;
};
type Person = { id: string; role: string | null; name: string };

const today = () => new Date().toISOString().slice(0, 10);
const inDays = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const blankItem = (): InvoiceLineItem => ({ description: "", quantity: 1, unit_price: 0, amount: 0 });

/** Statuses the edit form/API accept (paid/void/uncollectible: no edit). */
const EDITABLE_STATUSES = ["draft", "sent", "viewed", "overdue", "partially_paid"];
const isEditable = (inv: Invoice) =>
  EDITABLE_STATUSES.includes(inv.status) && EDITABLE_STATUSES.includes(displayStatus(inv));

/**
 * Notice text for an email attempt, with the Email Log pointer.
 * `savedPrefix` (e.g. "Changes saved, but ") is used when the email did
 * not go out, so a save is never mistaken for a send.
 */
function emailNotice(
  verb: string, inv: Invoice, emailStatus: unknown, savedPrefix = "",
): React.ReactNode {
  const log = (
    <>
      {" "}Check the <Link href="/email-log" className="font-semibold underline">Email Log</Link> for
      the delivery record.
    </>
  );
  if (emailStatus === "sent") {
    return (
      <>
        Invoice {invoiceLabel(inv)} {verb}
        {inv.client_email ? ` to ${inv.client_email}` : ""} with a fresh signed payment link
        (any earlier emailed link no longer works).{log}
      </>
    );
  }
  if (emailStatus === "not_configured") {
    return (
      <>
        {savedPrefix}email is not configured on the server, so invoice {invoiceLabel(inv)}{" "}
        was not emailed to the client.{log}
      </>
    );
  }
  if (emailStatus === "failed") {
    return (
      <>
        {savedPrefix}the email for invoice {invoiceLabel(inv)} to
        {inv.client_email ? ` ${inv.client_email}` : " the client"} failed to send — the
        client has not received it yet. Try Send reminder, or check the address.{log}
      </>
    );
  }
  return <>Invoice {invoiceLabel(inv)} {verb}.{log}</>;
}

/** Line-items editor shared by the create and edit forms. */
function LineItemsEditor({
  items, setItems,
}: {
  items: InvoiceLineItem[];
  setItems: (items: InvoiceLineItem[]) => void;
}) {
  return (
    <>
      <h3 className="mt-5 text-xs font-semibold uppercase tracking-wide text-slate-500">Line items</h3>
      <div className="mt-2 space-y-2">
        {items.map((item, i) => (
          <div key={i} className="grid grid-cols-[1fr_64px_110px_auto] items-end gap-2 max-sm:grid-cols-[1fr_auto]">
            <Field label={i === 0 ? "Description" : `Item ${i + 1} description`}>
              <input className={input} value={item.description} maxLength={500}
                placeholder="e.g. Janitorial services — January"
                onChange={(e) => setItems(items.map((x, j) => j === i ? { ...x, description: e.target.value } : x))} />
            </Field>
            <Field label="Qty">
              <input type="number" min="0" step="any" className={input} value={item.quantity}
                onChange={(e) => setItems(items.map((x, j) => j === i ? { ...x, quantity: Number(e.target.value) } : x))} />
            </Field>
            <Field label="Unit price ($)">
              <input type="number" min="0" step="0.01" className={input} value={item.unit_price}
                onChange={(e) => setItems(items.map((x, j) => j === i ? { ...x, unit_price: Number(e.target.value) } : x))} />
            </Field>
            <button type="button" className={btnGhost} disabled={items.length === 1}
              aria-label={`Remove line item ${i + 1}`}
              onClick={() => setItems(items.filter((_, j) => j !== i))}>Remove</button>
          </div>
        ))}
      </div>
      <button type="button" className={`${btnGhost} mt-2`}
        onClick={() => setItems([...items, blankItem()])}>Add line item</button>
    </>
  );
}

/** Tax/discount inputs + live totals, shared by create and edit. */
function TaxDiscountTotals({
  taxRate, discount, totals, amountPaid, onTaxRate, onDiscount,
}: {
  taxRate: string;
  discount: string;
  totals: ReturnType<typeof computeTotals>;
  amountPaid?: number;
  onTaxRate: (v: string) => void;
  onDiscount: (v: string) => void;
}) {
  return (
    <div className="mt-4 grid gap-4 sm:grid-cols-[1fr_1fr_1fr]">
      <Field label="Tax rate (%)">
        <input type="number" min="0" step="0.01" className={input} value={taxRate}
          onChange={(e) => onTaxRate(e.target.value)} />
      </Field>
      <Field label="Discount ($)">
        <input type="number" min="0" step="0.01" className={input} value={discount}
          onChange={(e) => onDiscount(e.target.value)} />
      </Field>
      <dl className="space-y-1 self-end text-sm" aria-live="polite">
        <div className="flex justify-between"><dt className="text-slate-500">Subtotal</dt><dd>{money(totals.subtotal)}</dd></div>
        {totals.discount_amount > 0 && <div className="flex justify-between"><dt className="text-slate-500">Discount</dt><dd>-{money(totals.discount_amount)}</dd></div>}
        <div className="flex justify-between"><dt className="text-slate-500">Tax</dt><dd>{money(totals.tax_amount)}</dd></div>
        <div className="flex justify-between font-bold text-[#0a1f44]"><dt>Total</dt><dd>{money(totals.total)}</dd></div>
        {amountPaid != null && amountPaid > 0 && (
          <>
            <div className="flex justify-between"><dt className="text-slate-500">Already paid</dt><dd>-{money(amountPaid)}</dd></div>
            <div className="flex justify-between font-bold text-[#0a1f44]">
              <dt>New balance due</dt><dd>{money(round2(totals.total - amountPaid))}</dd>
            </div>
          </>
        )}
      </dl>
    </div>
  );
}

export default function InvoicesPage() {
  const { profile, loading } = useProfile();
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [contracts, setContracts] = useState<ContractOption[]>([]);
  const [requests, setRequests] = useState<RequestOption[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState<React.ReactNode>("");
  const [notice, setNotice] = useState<React.ReactNode>("");
  const [notSetUp, setNotSetUp] = useState(false);
  const [busy, setBusy] = useState("");

  const [source, setSource] = useState<Source>("manual");
  const [contractId, setContractId] = useState("");
  const [requestId, setRequestId] = useState("");
  const [form, setForm] = useState({
    client_name: "", client_email: "", client_id: "", assigned_to: "",
    issue_date: today(), due_date: inDays(30), tax_rate: "0",
    discount_amount: "0", notes: "",
  });
  const [items, setItems] = useState<InvoiceLineItem[]>([blankItem()]);
  const [formError, setFormError] = useState("");

  // Edit form (selected invoice): prefilled copy, saved via PATCH.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState({
    client_name: "", client_email: "", billing_address: "", assigned_to: "",
    issue_date: "", due_date: "", tax_rate: "0", discount_amount: "0", notes: "",
  });
  const [editItems, setEditItems] = useState<InvoiceLineItem[]>([blankItem()]);
  const [editError, setEditError] = useState("");
  const editFormRef = useRef<HTMLFormElement | null>(null);

  // Manual payment (cash/check/ACH/wire received outside Stripe).
  const [payingId, setPayingId] = useState<string | null>(null);
  const [payForm, setPayForm] = useState({
    amount: "", method: "check", paid_at: today(), reference: "", note: "",
    send_receipt: true,
  });
  const [payError, setPayError] = useState("");
  const payFormRef = useRef<HTMLFormElement | null>(null);

  // The edit / record-payment forms render below the invoice preview —
  // scroll them into view and focus, otherwise clicking the button
  // looks like nothing happened.
  useEffect(() => {
    if (editingId) editFormRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [editingId]);
  useEffect(() => {
    if (payingId) payFormRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [payingId]);

  const canUse = Boolean(profile?.canSeeValues); // owner/admin/manager, not employee view
  const managerOnly = Boolean(profile?.isManagerOnly);

  const load = useCallback(async () => {
    if (!profile || !profile.canSeeValues) return;
    let rawRows: Record<string, unknown>[] | null = null;
    const api = await invoiceApi("/api/invoices?pageSize=100").catch(() => null);
    if (api?.ok && Array.isArray(api.data.rows)) {
      rawRows = api.data.rows as Record<string, unknown>[];
    } else if (api && api.status !== 404 && api.status !== 405) {
      const msg = String(api.data.error ?? "Failed to load invoices");
      if (isMissingInvoicesTable(msg)) setNotSetUp(true); else setError(msg);
      setInvoices([]);
      return;
    } else {
      const { data, error: err } = await supabase
        .from("invoices").select("*")
        .order("created_at", { ascending: false }).limit(500);
      if (err) {
        if (isMissingInvoicesTable(err.message)) setNotSetUp(true);
        else setError(err.message);
        setInvoices([]);
        return;
      }
      rawRows = (data ?? []) as Record<string, unknown>[];
    }
    setNotSetUp(false);
    setError("");
    let rows = rawRows.map((r) => normalizeInvoice(r));
    // Manager: assigned only (UI mirror of RLS scoping).
    if (profile.isManagerOnly) {
      rows = rows.filter((r) => r.assigned_to === profile.id || r.owner_id === profile.id);
    }
    setInvoices(rows);

    const [c, r, p] = await Promise.all([
      supabase.from("contracts")
        .select("id,title,contract_number,final_amount,client_id,org_id,owner_id")
        .order("created_at", { ascending: false }).limit(200),
      supabase.from("service_requests")
        .select("id,title,tracking_id,requester_email,client_id,org_id,assigned_to")
        .order("created_at", { ascending: false }).limit(200),
      supabase.from("profiles_directory")
        .select("id,role,first_name,last_name,full_name").limit(200),
    ]);
    let contractRows = (c.data ?? []) as ContractOption[];
    let requestRows = (r.data ?? []) as RequestOption[];
    if (profile.isManagerOnly) {
      contractRows = contractRows.filter((x) => x.owner_id === profile.id);
      requestRows = requestRows.filter((x) => x.assigned_to === profile.id);
    }
    setContracts(contractRows);
    setRequests(requestRows);
    setPeople(
      (p.data ?? [])
        .filter((x) => hasRealName(x))
        .map((x) => ({ id: x.id, role: x.role, name: displayName(x) })),
    );
  }, [profile]);

  useEffect(() => { if (profile) load(); }, [profile, load]);

  // List rows carry no line items (separate table) — fetch detail on select.
  useEffect(() => {
    if (!selectedId) return;
    const current = invoices.find((i) => i.id === selectedId);
    if (!current || current.line_items.length > 0) return;
    let cancelled = false;
    void (async () => {
      const api = await invoiceApi(`/api/invoices/${selectedId}`).catch(() => null);
      if (cancelled || !api?.ok) return;
      const detail = normalizeInvoice({
        ...((api.data.invoice ?? {}) as Record<string, unknown>),
        lineItems: api.data.lineItems,
      });
      setInvoices((prev) => prev.map((i) => (i.id === detail.id ? detail : i)));
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  const totals = useMemo(
    () => computeTotals(items, Number(form.tax_rate) || 0, Number(form.discount_amount) || 0),
    [items, form.tax_rate, form.discount_amount],
  );
  const editTotals = useMemo(
    () => computeTotals(editItems, Number(editForm.tax_rate) || 0, Number(editForm.discount_amount) || 0),
    [editItems, editForm.tax_rate, editForm.discount_amount],
  );
  // Manager picker: only owner/admin/manager can see invoices, so only
  // they are assignable (the API enforces the same).
  const assignablePeople = useMemo(
    () => people.filter((p) => ["owner", "admin", "manager"].includes(p.role ?? "")),
    [people],
  );
  const personName = useCallback(
    (id: string | null) => (id ? people.find((p) => p.id === id)?.name ?? null : null),
    [people],
  );

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return invoices.filter((inv) => {
      if (statusFilter !== "all" && displayStatus(inv) !== statusFilter) return false;
      if (!q) return true;
      return [invoiceLabel(inv), inv.client_name, inv.client_email, displayStatus(inv),
        ...inv.line_items.map((i) => i.description)]
        .some((v) => v?.toLowerCase().includes(q));
    });
  }, [invoices, search, statusFilter]);

  const selected = invoices.find((i) => i.id === selectedId) ?? null;
  const outstanding = invoices
    .filter((i) => ["sent", "viewed", "partially_paid", "overdue"].includes(displayStatus(i)))
    .reduce((s, i) => s + i.balance_due, 0);
  const overdueCount = invoices.filter((i) => displayStatus(i) === "overdue").length;
  const paidTotal = invoices.reduce((s, i) => s + i.amount_paid, 0);

  function pickContract(id: string) {
    setContractId(id);
    const c = contracts.find((x) => x.id === id);
    if (!c) return;
    setForm((f) => ({ ...f, client_id: c.client_id ?? "", assigned_to: c.owner_id ?? f.assigned_to }));
    setItems([{
      description: c.title || `Contract ${c.contract_number ?? ""}`.trim(),
      quantity: 1, unit_price: Number(c.final_amount ?? 0),
      amount: Number(c.final_amount ?? 0),
    }]);
  }

  function pickRequest(id: string) {
    setRequestId(id);
    const r = requests.find((x) => x.id === id);
    if (!r) return;
    setForm((f) => ({
      ...f,
      client_id: r.client_id ?? "",
      client_email: r.requester_email ?? f.client_email,
      assigned_to: r.assigned_to ?? f.assigned_to,
    }));
    setItems([{ description: r.title || "Service request", quantity: 1, unit_price: 0, amount: 0 }]);
  }

  function resetForm() {
    setSource("manual"); setContractId(""); setRequestId("");
    setForm({
      client_name: "", client_email: "", client_id: "",
      assigned_to: managerOnly && profile ? profile.id : "",
      issue_date: today(), due_date: inDays(30), tax_rate: "0",
      discount_amount: "0", notes: "",
    });
    setItems([blankItem()]);
    setFormError("");
  }

  /** Fetch one invoice with line items and merge it into the list state. */
  async function fetchDetail(id: string): Promise<Invoice | null> {
    const api = await invoiceApi(`/api/invoices/${id}`).catch(() => null);
    if (!api?.ok) return null;
    const detail = normalizeInvoice({
      ...((api.data.invoice ?? {}) as Record<string, unknown>),
      lineItems: api.data.lineItems,
    });
    setInvoices((prev) => prev.map((i) => (i.id === detail.id ? detail : i)));
    return detail;
  }

  async function startEdit(inv: Invoice) {
    if (busy) { setError("Please wait for the current action to finish, then click Edit again."); return; }
    setPayingId(null);
    setError(""); setNotice(""); setEditError("");
    // List rows have no line items — make sure the form is prefilled
    // from the real detail, not an empty shell.
    let detail = inv;
    if (inv.line_items.length === 0) {
      setBusy(`edit-load-${inv.id}`);
      const fetched = await fetchDetail(inv.id);
      setBusy("");
      if (!fetched) {
        // Never open the form on a list row with no line items: saving
        // it would replace the real items with a blank shell.
        setError(`Could not load invoice ${invoiceLabel(inv)} for editing. Try again.`);
        return;
      }
      detail = fetched;
    }
    setEditForm({
      client_name: detail.client_name ?? "",
      client_email: detail.client_email ?? "",
      billing_address: detail.billing_address ?? "",
      assigned_to: detail.assigned_to ?? "",
      issue_date: (detail.issue_date ?? today()).slice(0, 10),
      due_date: (detail.due_date ?? "").slice(0, 10),
      tax_rate: String(detail.tax_rate),
      discount_amount: String(detail.discount_amount),
      notes: detail.notes ?? "",
    });
    setEditItems(detail.line_items.length ? detail.line_items.map((i) => ({ ...i })) : [blankItem()]);
    setEditingId(detail.id);
  }

  /**
   * Save edits via PATCH; with resend, immediately POST /send (rotates
   * the signed link and emails the client). The notice always states
   * the email outcome plainly — a save alone never emails the client.
   */
  async function saveEdit(inv: Invoice, resend: boolean) {
    if (!profile || busy) return;
    const cleanItems = editItems
      .map((i) => ({
        description: i.description.trim(),
        quantity: Number(i.quantity) || 1,
        unit_price: round2(Number(i.unit_price) || 0),
        amount: round2((Number(i.quantity) || 1) * (Number(i.unit_price) || 0)),
      }))
      .filter((i) => i.description);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(editForm.client_email.trim())) {
      setEditError("Enter a valid client email — the signed payment link is sent there.");
      return;
    }
    if (cleanItems.length === 0) { setEditError("Add at least one line item with a description."); return; }
    if (!editForm.issue_date || !editForm.due_date) { setEditError("Set both the issue date and the due date."); return; }
    if (editForm.due_date < editForm.issue_date) { setEditError("Due date cannot be before the issue date."); return; }
    if (!(Number(editForm.tax_rate) >= 0 && Number(editForm.tax_rate) <= 100)) {
      setEditError("Tax rate must be between 0% and 100%.");
      return;
    }
    if ((Number(editForm.discount_amount) || 0) > editTotals.subtotal) {
      setEditError("Discount cannot exceed the subtotal.");
      return;
    }
    if (!(editTotals.total > 0)) { setEditError("Invoice total must be greater than $0."); return; }
    if (editTotals.total < inv.amount_paid) {
      setEditError(
        `New total (${money(editTotals.total)}) is below the amount already paid ` +
        `(${money(inv.amount_paid)}) — the balance due cannot go negative. ` +
        "Raise the total to at least the amount paid, or refund the difference first.",
      );
      return;
    }
    setEditError("");
    setBusy(resend ? `edit-resend-${inv.id}` : `edit-save-${inv.id}`);
    setError(""); setNotice("");
    try {
      const api = await invoiceApi(`/api/invoices/${inv.id}`, {
        method: "PATCH",
        body: {
          billingName: editForm.client_name.trim() || null,
          billingEmail: editForm.client_email.trim(),
          billingAddress: editForm.billing_address.trim() || null,
          // Managers keep the invoice assigned to themselves (the API
          // rejects a manager reassigning away); admins pick freely.
          assignedTo: managerOnly ? profile.id : (editForm.assigned_to || null),
          issueDate: editForm.issue_date,
          dueDate: editForm.due_date,
          taxRateBps: Math.round((Number(editForm.tax_rate) || 0) * 100),
          discountCents: Math.round((Number(editForm.discount_amount) || 0) * 100),
          notes: editForm.notes.trim() || null,
          lineItems: cleanItems.map((i) => ({
            description: i.description,
            quantity: i.quantity,
            unitAmountCents: Math.round(i.unit_price * 100),
          })),
        },
      });
      if (!api.ok) {
        throw new Error(String(api.data.error ?? `Could not save the invoice (${api.status}).`));
      }
      const saved = normalizeInvoice({
        ...((api.data.invoice ?? {}) as Record<string, unknown>),
        lineItems: api.data.lineItems,
      });
      setInvoices((prev) => prev.map((i) => (i.id === saved.id ? saved : i)));
      setEditingId(null);

      if (!resend) {
        setNotice(
          saved.status === "draft"
            ? `Invoice ${invoiceLabel(saved)} saved as draft. It has not been emailed yet — use Send invoice when ready.`
            : `Invoice ${invoiceLabel(saved)} saved. The client has NOT been emailed these changes — use Edit → Save & Resend, or Send reminder, to send the updated invoice.`,
        );
        return;
      }
      const send = await invoiceApi(`/api/invoices/${saved.id}/send`, { method: "POST", body: {} });
      if (!send.ok) {
        setError(
          `Changes to invoice ${invoiceLabel(saved)} were saved, but resending failed: ` +
          `${String(send.data.error ?? `send failed (${send.status})`)}. ` +
          "The client has not received the update — try Send reminder, and check the Email Log.",
        );
        return;
      }
      await fetchDetail(saved.id);
      const node = emailNotice(
        saved.sent_at ? "updated and resent" : "sent",
        saved,
        send.data.emailStatus,
        "Changes saved, but ",
      );
      if (send.data.emailStatus === "failed" || send.data.emailStatus === "not_configured") {
        setError(node);
      } else {
        setNotice(node);
      }
    } catch (e) {
      setEditError(e instanceof Error ? e.message : "Could not save the invoice.");
    } finally {
      setBusy("");
    }
  }

  async function createInvoice(e: React.FormEvent, sendNow: boolean) {
    e.preventDefault();
    if (!profile || busy) return;
    const cleanItems = items
      .map((i) => ({
        description: i.description.trim(),
        quantity: Number(i.quantity) || 1,
        unit_price: round2(Number(i.unit_price) || 0),
        amount: round2((Number(i.quantity) || 1) * (Number(i.unit_price) || 0)),
      }))
      .filter((i) => i.description);
    if (!form.client_email.trim()) {
      setFormError("Enter the client's email — the signed payment link is sent there.");
      return;
    }
    if (form.client_email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.client_email.trim())) {
      setFormError("Enter a valid client email, or leave it blank.");
      return;
    }
    if (source === "contract" && !contractId) { setFormError("Choose a contract."); return; }
    if (source === "request" && !requestId) { setFormError("Choose a service request."); return; }
    if (cleanItems.length === 0) { setFormError("Add at least one line item with a description."); return; }
    if (!(totals.total > 0)) { setFormError("Invoice total must be greater than $0."); return; }
    if (!form.due_date) { setFormError("Set a due date."); return; }
    setFormError("");
    setBusy("create");
    setError(""); setNotice("");

    const contract = contracts.find((c) => c.id === contractId);
    const request = requests.find((r) => r.id === requestId);
    const assignedTo = managerOnly ? profile.id : (form.assigned_to || null);
    const row = {
      org_id: contract?.org_id ?? request?.org_id ?? profile.org_id,
      invoice_number: `INV-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`,
      status: "draft",
      client_id: form.client_id || null,
      client_name: form.client_name.trim() || null,
      client_email: form.client_email.trim() || null,
      contract_id: source === "contract" ? contractId : null,
      service_request_id: source === "request" ? requestId : null,
      assigned_to: assignedTo,
      owner_id: assignedTo,
      created_by: profile.id,
      issue_date: form.issue_date || today(),
      due_date: form.due_date,
      line_items: cleanItems,
      subtotal: totals.subtotal,
      tax_rate: Number(form.tax_rate) || 0,
      tax_amount: totals.tax_amount,
      discount_amount: totals.discount_amount,
      total: totals.total,
      amount_paid: 0,
      balance_due: totals.total,
      currency: "USD",
      notes: form.notes.trim() || null,
      public_token: newPublicToken(),
    };
    let created: Invoice;
    const api = await invoiceApi("/api/invoices", {
      method: "POST",
      body: {
        orgId: row.org_id ?? undefined,
        clientProfileId: form.client_id || undefined,
        contractId: source === "contract" ? contractId : undefined,
        serviceRequestId: source === "request" ? requestId : undefined,
        billingName: form.client_name.trim() || undefined,
        billingEmail: form.client_email.trim() || undefined,
        assignedTo: assignedTo ?? undefined,
        issueDate: row.issue_date,
        dueDate: row.due_date,
        taxRateBps: Math.round((Number(form.tax_rate) || 0) * 100),
        discountCents: Math.round(totals.discount_amount * 100),
        notes: form.notes.trim() || undefined,
        lineItems: cleanItems.map((i) => ({
          description: i.description,
          quantity: i.quantity,
          unitAmountCents: Math.round(i.unit_price * 100),
        })),
      },
    }).catch(() => null);
    if (api?.ok) {
      created = normalizeInvoice({
        ...((api.data.invoice ?? {}) as Record<string, unknown>),
        lineItems: api.data.lineItems,
      });
    } else if (api && api.status !== 404 && api.status !== 405) {
      setBusy("");
      const msg = String(api.data.error ?? "Could not create the invoice.");
      if (isMissingInvoicesTable(msg)) setNotSetUp(true); else setFormError(msg);
      return;
    } else {
      const { data, error: err } = await supabase
        .from("invoices").insert(row).select("*").single();
      if (err) {
        setBusy("");
        if (isMissingInvoicesTable(err.message)) setNotSetUp(true);
        else setFormError(err.message);
        return;
      }
      created = normalizeInvoice(data as Record<string, unknown>);
    }
    setShowForm(false);
    resetForm();
    setSelectedId(created.id);
    await load();
    if (sendNow) {
      await sendOrRemind(created, "send");
    } else {
      setNotice(`Draft invoice ${invoiceLabel(created)} created.`);
    }
    setBusy("");
  }

  // Send / remind via the invoices API when present; if that endpoint is not
  // deployed yet (404/405), fall back to updating status + handing the admin
  // the signed link to share. Never silently pretend an email went out.
  async function sendOrRemind(inv: Invoice, action: "send" | "remind") {
    if (busy && action === "remind") return;
    setBusy(`${action}-${inv.id}`);
    setError(""); setNotice("");
    try {
      const api = await invoiceApi(
        `/api/invoices/${inv.id}/${action === "send" ? "send" : "reminder"}`,
        { method: "POST", body: {} },
      );
      const res = { ok: api.ok, status: api.status };
      if (res.ok) {
        const node = emailNotice(
          action === "send" ? (inv.sent_at ? "resent" : "sent") : "— reminder sent",
          inv,
          api.data.emailStatus,
        );
        if (api.data.emailStatus === "failed" || api.data.emailStatus === "not_configured") {
          setError(node);
        } else {
          setNotice(node);
        }
        await load();
        await fetchDetail(inv.id);
        return;
      }
      if (res.status !== 404 && res.status !== 405) {
        throw new Error(String(api.data.error ?? `Could not ${action} the invoice (${res.status}).`));
      }
      // Endpoint not deployed: mark sent, surface the signed link instead.
      if (action === "send") {
        const { error: err } = await supabase.from("invoices")
          .update({ status: "sent", sent_at: new Date().toISOString() })
          .eq("id", inv.id);
        if (err) throw new Error(err.message);
        await load();
      }
      const link = inv.public_token
        ? `${window.location.origin}${signedInvoicePath(inv.public_token)}`
        : "";
      if (link) await navigator.clipboard?.writeText(link).catch(() => undefined);
      setNotice(
        `Invoice ${invoiceLabel(inv)} marked sent. Email sending is not set up yet — ` +
        (link ? "the client's payment link was copied to your clipboard; share it with the client." : "share the signed link from the invoice once a token exists."),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : `Could not ${action} the invoice.`);
    } finally {
      setBusy("");
    }
  }

  async function copyLink(inv: Invoice) {
    if (!inv.public_token) {
      setNotice(
        `The payment link for ${invoiceLabel(inv)} is in the email sent to the client. ` +
        "Use Send / Send reminder to issue a fresh signed link by email.",
      );
      return;
    }
    const link = `${window.location.origin}${signedInvoicePath(inv.public_token)}`;
    try {
      await navigator.clipboard.writeText(link);
      setNotice(`Payment link for ${invoiceLabel(inv)} copied.`);
    } catch {
      setNotice(`Payment link for ${invoiceLabel(inv)}: ${link}`);
    }
  }

  function startRecordPayment(inv: Invoice) {
    setEditingId(null); setPayError(""); setError(""); setNotice("");
    setPayForm({
      amount: inv.balance_due > 0 ? String(inv.balance_due) : "",
      method: "check", paid_at: today(), reference: "", note: "",
      send_receipt: true,
    });
    setPayingId(inv.id);
  }

  async function recordPayment(inv: Invoice) {
    if (busy) return;
    const amount = Number(payForm.amount);
    if (!(amount > 0)) { setPayError("Enter the amount received."); return; }
    if (amount > inv.balance_due + 0.001) {
      setPayError(`Amount is more than the balance due (${money(inv.balance_due)}).`);
      return;
    }
    if (!payForm.paid_at) { setPayError("Enter the date the payment was received."); return; }
    setPayError(""); setBusy(`record-pay-${inv.id}`);
    const api = await invoiceApi(`/api/invoices/${inv.id}/record-payment`, {
      method: "POST",
      body: {
        amount, method: payForm.method, paidAt: payForm.paid_at,
        reference: payForm.reference.trim(), note: payForm.note.trim(),
        sendReceipt: payForm.send_receipt,
      },
    }).catch(() => null);
    setBusy("");
    if (!api?.ok) {
      setPayError(String(api?.data?.error ?? "Could not record the payment. Try again."));
      return;
    }
    setPayingId(null);
    const receipt = api.data.receiptEmail;
    setNotice(
      `Recorded ${money(amount)} ${payForm.method.toUpperCase()} payment on ${invoiceLabel(inv)}.` +
      (payForm.send_receipt
        ? receipt === "sent"
          ? " Receipt emailed to the client (see Email Log)."
          : " Receipt email did not go out — check the Email Log."
        : ""),
    );
    load();
  }

  async function setStatus(inv: Invoice, status: "paid" | "void" | "draft") {
    if (busy) return;
    const verb = status === "paid" ? "mark paid" : status === "void" ? "void" : "move back to draft";
    if (!window.confirm(`${verb[0].toUpperCase()}${verb.slice(1)} invoice ${invoiceLabel(inv)} (${money(inv.total)})?`)) return;
    setBusy(`status-${inv.id}`);
    setError(""); setNotice("");
    const patch: Record<string, unknown> = { status };
    if (status === "paid") {
      patch.amount_paid_cents = Math.round(inv.total * 100);
      patch.balance_due_cents = 0;
      patch.paid_at = new Date().toISOString();
    }
    if (status === "draft") { patch.sent_at = null; }
    if (status === "void") { patch.voided_at = new Date().toISOString(); }
    let { error: err } = await supabase.from("invoices").update(patch).eq("id", inv.id);
    if (err && /column|schema cache/i.test(err.message)) {
      const dollarPatch: Record<string, unknown> = { status };
      if (status === "paid") {
        dollarPatch.amount_paid = inv.total;
        dollarPatch.balance_due = 0;
        dollarPatch.paid_at = patch.paid_at;
      }
      if (status === "draft") dollarPatch.sent_at = null;
      ({ error: err } = await supabase.from("invoices").update(dollarPatch).eq("id", inv.id));
    }
    setBusy("");
    if (err) { setError(err.message); return; }
    setNotice(`Invoice ${invoiceLabel(inv)} ${status === "paid" ? "marked paid" : status}.`);
    load();
  }

  if (loading) return <p className="p-8 text-slate-500">Loading…</p>;
  if (!profile) return <div className="mx-auto max-w-3xl p-6"><Empty text="Sign in to see invoices." /></div>;
  if (!canUse) {
    return (
      <div className="mx-auto max-w-3xl p-6">
        <PageHeader title="Invoices" />
        <Empty text="Invoices are available to owners, admins, and managers (assigned invoices only). If you need an invoice, ask an admin." />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-7xl p-4 sm:p-6">
      <PageHeader
        title={managerOnly ? "Assigned invoices" : "Billing — Client Invoices"}
        sub={managerOnly
          ? "Invoices assigned to you. Create, send, and remind from here."
          : "Money IN — create, send, and track client invoices. Clients pay by card (Stripe) via signed link/portal, or record cash/check/ACH/wire with Record payment. Contractor payouts (money OUT) are under Contractor Payouts."}
      />
      {error && <p role="alert" className="mb-4 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      {notice && <p role="status" className="mb-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</p>}
      {notSetUp && (
        <p role="status" className="mb-4 rounded border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Invoicing is not set up yet — the invoices table has not been created in this
          Supabase project. Once that migration runs, this page works as-is.
        </p>
      )}

      {!managerOnly && <StripeStatusPanel />}

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label={managerOnly ? "Assigned invoices" : "Invoices"} value={invoices.length} accent />
        <Stat label="Outstanding" value={money(outstanding)} />
        <Stat label="Overdue" value={overdueCount} />
        <Stat label="Collected" value={money(paidTotal)} />
      </div>

      <div className="mb-6 flex flex-wrap gap-2">
        <label htmlFor="invoice-search" className="sr-only">Search invoices</label>
        <input id="invoice-search" type="search" className={`${input} min-w-0 flex-1 sm:max-w-xs`}
          placeholder="Search number, client, email…"
          value={search} onChange={(e) => setSearch(e.target.value)} />
        <label htmlFor="invoice-status" className="sr-only">Filter by status</label>
        <select id="invoice-status" className={`${input} w-auto`} value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="all">All statuses</option>
          {INVOICE_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <button type="button" className={`${btnPrimary} ml-auto`}
          onClick={() => { setShowForm((v) => !v); if (!showForm) resetForm(); }}>
          {showForm ? "Close" : "New invoice"}
        </button>
      </div>

      {showForm && (
        <form className={`${card} mb-6`} aria-labelledby="new-invoice"
          onSubmit={(e) => createInvoice(e, false)}>
          <h2 id="new-invoice" className="font-bold text-[#0a1f44]">New invoice</h2>
          <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Invoice source">
            {([["manual", "Manual"], ["contract", "From contract"], ["request", "From service request"]] as [Source, string][])
              .map(([value, text]) => (
                <button key={value} type="button" aria-pressed={source === value}
                  className={source === value ? btnPrimary : btnGhost}
                  onClick={() => setSource(value)}>{text}</button>
              ))}
          </div>

          {source === "contract" && (
            <Field label="Contract" required>
              <select className={input} value={contractId} onChange={(e) => pickContract(e.target.value)}>
                <option value="">Choose a contract…</option>
                {contracts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {[c.contract_number, c.title].filter(Boolean).join(" — ") || c.id}
                    {c.final_amount != null ? ` (${money(c.final_amount)})` : ""}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {source === "request" && (
            <Field label="Service request" required>
              <select className={input} value={requestId} onChange={(e) => pickRequest(e.target.value)}>
                <option value="">Choose a service request…</option>
                {requests.map((r) => (
                  <option key={r.id} value={r.id}>
                    {[r.tracking_id, r.title, r.requester_email].filter(Boolean).join(" — ") || r.id}
                  </option>
                ))}
              </select>
            </Field>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Client name">
              <input className={input} value={form.client_name} maxLength={300}
                autoComplete="organization"
                onChange={(e) => setForm({ ...form, client_name: e.target.value })} />
            </Field>
            <Field label="Client email" hint="The signed payment link is sent here.">
              <input type="email" className={input} value={form.client_email} maxLength={320}
                autoComplete="email"
                onChange={(e) => setForm({ ...form, client_email: e.target.value })} />
            </Field>
            {!managerOnly && (
              <Field label="Assign to manager" hint="Managers only see invoices assigned to them.">
                <select className={input} value={form.assigned_to}
                  onChange={(e) => setForm({ ...form, assigned_to: e.target.value })}>
                  <option value="">Unassigned</option>
                  {assignablePeople.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}{p.role ? ` (${p.role})` : ""}</option>
                  ))}
                </select>
              </Field>
            )}
            <div className="grid grid-cols-2 gap-4">
              <Field label="Issue date">
                <input type="date" className={input} value={form.issue_date}
                  onChange={(e) => setForm({ ...form, issue_date: e.target.value })} />
              </Field>
              <Field label="Due date" required>
                <input type="date" className={input} value={form.due_date}
                  onChange={(e) => setForm({ ...form, due_date: e.target.value })} />
              </Field>
            </div>
          </div>

          <LineItemsEditor items={items} setItems={setItems} />

          <TaxDiscountTotals
            taxRate={form.tax_rate} discount={form.discount_amount} totals={totals}
            onTaxRate={(v) => setForm({ ...form, tax_rate: v })}
            onDiscount={(v) => setForm({ ...form, discount_amount: v })}
          />

          <Field label="Notes" hint="Shown on the invoice and PDF (payment terms, PO number…).">
            <textarea className={input} rows={3} maxLength={5000} value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </Field>

          {formError && <p role="alert" className="mt-3 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{formError}</p>}
          <div className="mt-5 flex flex-wrap gap-2">
            <button type="submit" className={btnGhost} disabled={busy !== ""}>
              {busy === "create" ? "Saving…" : "Save draft"}
            </button>
            <button type="button" className={btnGreen} disabled={busy !== ""}
              onClick={(e) => createInvoice(e, true)}>
              Create &amp; send
            </button>
          </div>
        </form>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-[1fr_460px]">
        <section className={card} aria-labelledby="invoice-list">
          <h2 id="invoice-list" className="font-bold text-[#0a1f44]">
            {managerOnly ? "Assigned to me" : "All invoices"}
          </h2>
          {shown.length === 0 ? (
            <Empty text={invoices.length
              ? "No invoices match your search or filter."
              : "No invoices yet. Use New invoice to create one manually, from a contract, or from a service request."} />
          ) : (
            <div tabIndex={0} role="region" aria-label="Scrollable invoice list" className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <caption className="sr-only">Invoices</caption>
                <thead>
                  <tr className="border-b bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                    <th scope="col" className="px-3 py-2">Invoice</th>
                    <th scope="col" className="px-3 py-2">Client</th>
                    <th scope="col" className="px-3 py-2">Status</th>
                    <th scope="col" className="px-3 py-2">Due</th>
                    <th scope="col" className="px-3 py-2 text-right">Balance</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((inv) => (
                    <tr key={inv.id}
                      className={`cursor-pointer border-b hover:bg-slate-50 ${selectedId === inv.id ? "bg-emerald-50" : ""}`}
                      onClick={() => { setSelectedId(inv.id); setEditingId(null); setPayingId(null); }}>
                      <td className="px-3 py-2 font-semibold text-[#0a1f44]">
                        <button type="button" className="underline-offset-2 hover:underline"
                          aria-label={`View invoice ${invoiceLabel(inv)}`}
                          onClick={() => { setSelectedId(inv.id); setEditingId(null); setPayingId(null); }}>{invoiceLabel(inv)}</button>
                        <span className="block text-xs font-normal text-slate-500">
                          {inv.contract_id ? "From contract" : inv.service_request_id ? "From request" : "Manual"}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        <span className="block max-w-[180px] truncate">{inv.client_name || "—"}</span>
                        {inv.client_email && <span className="block max-w-[180px] truncate text-xs text-slate-500">{inv.client_email}</span>}
                      </td>
                      <td className="px-3 py-2"><Badge text={displayStatus(inv)} /></td>
                      <td className="px-3 py-2">{fmtDate(inv.due_date)}</td>
                      <td className="px-3 py-2 text-right font-semibold">{money(inv.balance_due)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <div className="min-w-0 space-y-4">
          {selected ? (
            <>
              <InvoiceView invoice={selected} showPay={false} />
              <InvoicePaymentsList invoiceId={selected.id} />
              {editingId === selected.id && isEditable(selected) ? (
                <form ref={editFormRef} className={card} aria-labelledby="edit-invoice"
                  onSubmit={(e) => { e.preventDefault(); saveEdit(selected, false); }}>
                  <h2 id="edit-invoice" className="font-bold text-[#0a1f44]">
                    Edit invoice {invoiceLabel(selected)}
                  </h2>
                  <p className="mt-1 text-xs text-slate-500">
                    Saving alone does not email the client.
                    {selected.sent_at
                      ? " Use Save & Resend to email the updated invoice with a fresh payment link (the old link stops working)."
                      : " Use Save & Send to email it with its payment link."}
                    {selected.amount_paid > 0 &&
                      ` ${money(selected.amount_paid)} has already been paid, so the new total cannot go below that.`}
                  </p>
                  <div className="mt-3 grid gap-4 sm:grid-cols-2">
                    <Field label="Client name">
                      <input className={input} value={editForm.client_name} maxLength={200}
                        autoComplete="organization"
                        onChange={(e) => setEditForm({ ...editForm, client_name: e.target.value })} />
                    </Field>
                    <Field label="Client email" hint="The signed payment link is sent here.">
                      <input type="email" className={input} value={editForm.client_email} maxLength={320}
                        autoComplete="email"
                        onChange={(e) => setEditForm({ ...editForm, client_email: e.target.value })} />
                    </Field>
                  </div>
                  <Field label="Billing address">
                    <textarea className={input} rows={2} maxLength={500}
                      value={editForm.billing_address} autoComplete="street-address"
                      onChange={(e) => setEditForm({ ...editForm, billing_address: e.target.value })} />
                  </Field>
                  <div className="grid gap-4 sm:grid-cols-2">
                    {managerOnly ? (
                      <Field label="Assign to manager"
                        hint="Assigned to you. Only an admin can reassign this invoice to another manager.">
                        <select className={input} value={profile.id} disabled
                          aria-label="Assign to manager (only an admin can change this)">
                          <option value={profile.id}>{personName(profile.id) ?? "You"} (you)</option>
                        </select>
                      </Field>
                    ) : (
                      <Field label="Assign to manager"
                        hint="Managers only see invoices assigned to them.">
                        <select className={input} value={editForm.assigned_to}
                          onChange={(e) => setEditForm({ ...editForm, assigned_to: e.target.value })}>
                          <option value="">Unassigned</option>
                          {editForm.assigned_to &&
                            !assignablePeople.some((p) => p.id === editForm.assigned_to) && (
                              <option value={editForm.assigned_to}>
                                {personName(editForm.assigned_to) ?? "Current assignee"} (current)
                              </option>
                            )}
                          {assignablePeople.map((p) => (
                            <option key={p.id} value={p.id}>{p.name}{p.role ? ` (${p.role})` : ""}</option>
                          ))}
                        </select>
                      </Field>
                    )}
                    <div className="grid grid-cols-2 gap-4">
                      <Field label="Issue date" required>
                        <input type="date" className={input} value={editForm.issue_date}
                          onChange={(e) => setEditForm({ ...editForm, issue_date: e.target.value })} />
                      </Field>
                      <Field label="Due date" required>
                        <input type="date" className={input} value={editForm.due_date}
                          onChange={(e) => setEditForm({ ...editForm, due_date: e.target.value })} />
                      </Field>
                    </div>
                  </div>

                  <LineItemsEditor items={editItems} setItems={setEditItems} />

                  <TaxDiscountTotals
                    taxRate={editForm.tax_rate} discount={editForm.discount_amount}
                    totals={editTotals} amountPaid={selected.amount_paid}
                    onTaxRate={(v) => setEditForm({ ...editForm, tax_rate: v })}
                    onDiscount={(v) => setEditForm({ ...editForm, discount_amount: v })}
                  />

                  <Field label="Notes" hint="Shown on the invoice and PDF (payment terms, PO number…).">
                    <textarea className={input} rows={3} maxLength={2000} value={editForm.notes}
                      onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })} />
                  </Field>

                  {editError && <p role="alert" className="mt-3 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{editError}</p>}
                  <div className="mt-5 flex flex-wrap gap-2">
                    <button type="submit" className={btnGhost} disabled={busy !== ""}>
                      {busy === `edit-save-${selected.id}` ? "Saving…" : "Save"}
                    </button>
                    <button type="button" className={btnGreen}
                      disabled={busy !== "" ||
                        (selected.amount_paid > 0 && editTotals.total <= selected.amount_paid)}
                      title={selected.amount_paid > 0 && editTotals.total <= selected.amount_paid
                        ? "Nothing left to collect at this total — save without resending."
                        : undefined}
                      onClick={() => saveEdit(selected, true)}>
                      {busy === `edit-resend-${selected.id}`
                        ? "Saving & sending…"
                        : selected.sent_at ? "Save & Resend to client" : "Save & Send to client"}
                    </button>
                    <button type="button" className={btnGhost} disabled={busy !== ""}
                      onClick={() => { setEditingId(null); setEditError(""); }}>Cancel</button>
                  </div>
                  <p className="mt-3 text-xs text-slate-500">
                    After sending, the delivery record is in the{" "}
                    <Link href="/email-log" className="font-semibold underline">Email Log</Link>.
                  </p>
                </form>
              ) : (
              <div className={`${card} flex flex-wrap gap-2`} aria-label="Invoice actions">
                {isEditable(selected) && (
                  <button type="button" className={btnPrimary} disabled={busy !== ""}
                    onClick={() => startEdit(selected)}>
                    {busy === `edit-load-${selected.id}` ? "Loading…" : "Edit invoice"}
                  </button>
                )}
                {selected.status === "draft" && (
                  <button type="button" className={btnGreen} disabled={busy !== ""}
                    onClick={() => sendOrRemind(selected, "send")}>
                    {busy === `send-${selected.id}` ? "Sending…" : "Send invoice"}
                  </button>
                )}
                {["sent", "viewed", "partially_paid", "overdue"].includes(displayStatus(selected)) && (
                  <>
                    <button type="button" className={btnGreen} disabled={busy !== ""}
                      onClick={() => sendOrRemind(selected, "send")}>
                      {busy === `send-${selected.id}` ? "Sending…" : "Resend invoice"}
                    </button>
                    <button type="button" className={btnGhost} disabled={busy !== ""}
                      onClick={() => sendOrRemind(selected, "remind")}>
                      {busy === `remind-${selected.id}` ? "Sending…" : "Send reminder"}
                    </button>
                  </>
                )}
                {selected.balance_due > 0 && selected.status !== "void" && (
                  <button type="button" className={btnGreen} disabled={busy !== ""}
                    onClick={() => startRecordPayment(selected)}>
                    Record payment
                  </button>
                )}
                <button type="button" className={btnGhost} onClick={() => copyLink(selected)}>
                  Copy payment link
                </button>
                {selected.status !== "void" && selected.status !== "paid" && (
                  <button type="button" className={btnGhost} disabled={busy !== ""}
                    onClick={() => setStatus(selected, "void")}>Void</button>
                )}
                {selected.status === "void" && (
                  <button type="button" className={btnGhost} disabled={busy !== ""}
                    onClick={() => setStatus(selected, "draft")}>Restore draft</button>
                )}
                <p className="w-full text-xs text-slate-500">
                  {selected.sent_at ? `Sent ${fmtDate(selected.sent_at)}. ` : "Not sent yet. "}
                  {selected.assigned_to
                    ? `Assigned to ${personName(selected.assigned_to) ?? "a manager"}${managerOnly ? " (you)" : ""}. `
                    : "Unassigned — no manager can see it until an admin assigns it. "}
                  {!isEditable(selected) && (selected.status === "paid" || selected.status === "void")
                    ? `A ${selected.status} invoice cannot be edited. `
                    : ""}
                  Clients can pay from the signed link or their client portal — no account needed for the link.
                  {" "}Email delivery records are in the{" "}
                  <Link href="/email-log" className="font-semibold underline">Email Log</Link>.
                </p>
              </div>
              )}
              {payingId === selected.id && selected.balance_due > 0 && (
                <form ref={payFormRef} className={card} aria-labelledby="record-payment"
                  onSubmit={(e) => { e.preventDefault(); recordPayment(selected); }}>
                  <h2 id="record-payment" className="font-bold text-[#0a1f44]">
                    Record payment — {invoiceLabel(selected)}
                  </h2>
                  <p className="mt-1 text-xs text-slate-500">
                    For money received outside Stripe (cash, check, ACH, wire).
                    Balance due {money(selected.balance_due)}. A partial amount
                    leaves the rest outstanding.
                    {selected.status === "draft" && " This draft will be marked sent (no email) so the payment counts."}
                  </p>
                  <div className="mt-3 grid gap-4 sm:grid-cols-2">
                    <Field label="Amount received ($)" required>
                      <input className={input} type="number" min="0.01" step="0.01"
                        value={payForm.amount}
                        onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })} />
                    </Field>
                    <Field label="How did they pay?" required>
                      <select className={input} value={payForm.method}
                        onChange={(e) => setPayForm({ ...payForm, method: e.target.value })}>
                        <option value="cash">Cash</option>
                        <option value="check">Check</option>
                        <option value="ach">ACH</option>
                        <option value="wire">Wire</option>
                        <option value="other">Other</option>
                      </select>
                    </Field>
                    <Field label="Date received" required>
                      <input className={input} type="date" value={payForm.paid_at} max={today()}
                        onChange={(e) => setPayForm({ ...payForm, paid_at: e.target.value })} />
                    </Field>
                    <Field label="Reference" hint="Check number, ACH/wire confirmation…">
                      <input className={input} value={payForm.reference} maxLength={120}
                        onChange={(e) => setPayForm({ ...payForm, reference: e.target.value })} />
                    </Field>
                  </div>
                  <Field label="Note">
                    <textarea className={input} rows={2} maxLength={500} value={payForm.note}
                      onChange={(e) => setPayForm({ ...payForm, note: e.target.value })} />
                  </Field>
                  <label className="mt-3 flex min-h-[44px] items-center gap-2 text-sm">
                    <input type="checkbox" className="h-5 w-5" checked={payForm.send_receipt}
                      onChange={(e) => setPayForm({ ...payForm, send_receipt: e.target.checked })} />
                    Email receipt to client (tracked in Email Log)
                  </label>
                  {payError && <p role="alert" className="mt-3 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{payError}</p>}
                  <div className="mt-4 flex flex-wrap gap-2">
                    <button type="submit" className={btnGreen} disabled={busy !== ""}>
                      {busy === `record-pay-${selected.id}` ? "Recording…" : "Save payment"}
                    </button>
                    <button type="button" className={btnGhost} disabled={busy !== ""}
                      onClick={() => { setPayingId(null); setPayError(""); }}>Cancel</button>
                  </div>
                </form>
              )}
            </>
          ) : (
            <section className={card}><Empty text="Select an invoice to view it, send it, copy its payment link, or download the PDF." /></section>
          )}
        </div>
      </div>

      <RecentInvoicePayments
        managerOnly={managerOnly}
        onSelectInvoice={setSelectedId}
      />
    </div>
  );
}
