"use client";

// Invoices (admin): list + search + status filter, create manually or from a
// contract / service request (line items, tax %, discount $, due date),
// send / remind, copy the signed client link, mark paid / void, PDF.
// Owner/admin see all org invoices; a manager sees ONLY invoices assigned
// to them (assigned_to/owner_id = them — RLS scopes rows too, this filter
// is the UI mirror). Employees (member) and employee-view get no access:
// no nav link (lib/permissions/roles.ts) and this page refuses to render
// amounts for them. Until the invoices migration runs, a plain
// "not set up yet" message shows instead of breaking.

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  supabase, useProfile, input, btnPrimary, btnGreen, btnGhost, card, Field,
  PageHeader, Stat, Badge, Empty, money, fmtDate,
} from "@/app/components/backoffice/shared";
import { InvoiceView } from "@/app/components/invoices/InvoiceView";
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
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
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
        setNotice(action === "send"
          ? `Invoice ${invoiceLabel(inv)} sent${inv.client_email ? ` to ${inv.client_email}` : ""}.`
          : `Reminder sent for invoice ${invoiceLabel(inv)}.`);
        await load();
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
        title={managerOnly ? "Assigned invoices" : "Invoices"}
        sub={managerOnly
          ? "Invoices assigned to you. Create, send, and remind from here."
          : "Create, send, and track client invoices. Clients pay by signed link or in their portal."}
      />
      {error && <p role="alert" className="mb-4 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      {notice && <p role="status" className="mb-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</p>}
      {notSetUp && (
        <p role="status" className="mb-4 rounded border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Invoicing is not set up yet — the invoices table has not been created in this
          Supabase project. Once that migration runs, this page works as-is.
        </p>
      )}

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
              <Field label="Assign to" hint="Managers only see invoices assigned to them.">
                <select className={input} value={form.assigned_to}
                  onChange={(e) => setForm({ ...form, assigned_to: e.target.value })}>
                  <option value="">Unassigned</option>
                  {people.map((p) => (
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

          <div className="mt-4 grid gap-4 sm:grid-cols-[1fr_1fr_1fr]">
            <Field label="Tax rate (%)">
              <input type="number" min="0" step="0.01" className={input} value={form.tax_rate}
                onChange={(e) => setForm({ ...form, tax_rate: e.target.value })} />
            </Field>
            <Field label="Discount ($)">
              <input type="number" min="0" step="0.01" className={input} value={form.discount_amount}
                onChange={(e) => setForm({ ...form, discount_amount: e.target.value })} />
            </Field>
            <dl className="space-y-1 self-end text-sm" aria-live="polite">
              <div className="flex justify-between"><dt className="text-slate-500">Subtotal</dt><dd>{money(totals.subtotal)}</dd></div>
              {totals.discount_amount > 0 && <div className="flex justify-between"><dt className="text-slate-500">Discount</dt><dd>-{money(totals.discount_amount)}</dd></div>}
              <div className="flex justify-between"><dt className="text-slate-500">Tax</dt><dd>{money(totals.tax_amount)}</dd></div>
              <div className="flex justify-between font-bold text-[#0a1f44]"><dt>Total</dt><dd>{money(totals.total)}</dd></div>
            </dl>
          </div>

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
                      onClick={() => setSelectedId(inv.id)}>
                      <td className="px-3 py-2 font-semibold text-[#0a1f44]">
                        <button type="button" className="underline-offset-2 hover:underline"
                          aria-label={`View invoice ${invoiceLabel(inv)}`}
                          onClick={() => setSelectedId(inv.id)}>{invoiceLabel(inv)}</button>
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
              <div className={`${card} flex flex-wrap gap-2`} aria-label="Invoice actions">
                {selected.status === "draft" && (
                  <button type="button" className={btnGreen} disabled={busy !== ""}
                    onClick={() => sendOrRemind(selected, "send")}>
                    {busy === `send-${selected.id}` ? "Sending…" : "Send invoice"}
                  </button>
                )}
                {["sent", "viewed", "partially_paid", "overdue"].includes(displayStatus(selected)) && (
                  <>
                    <button type="button" className={btnGreen} disabled={busy !== ""}
                      onClick={() => sendOrRemind(selected, "remind")}>
                      {busy === `remind-${selected.id}` ? "Sending…" : "Send reminder"}
                    </button>
                    <button type="button" className={btnGhost} disabled={busy !== ""}
                      onClick={() => setStatus(selected, "paid")}>Mark paid</button>
                  </>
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
                  Clients can pay from the signed link or their client portal — no account needed for the link.
                </p>
              </div>
            </>
          ) : (
            <section className={card}><Empty text="Select an invoice to view it, send it, copy its payment link, or download the PDF." /></section>
          )}
        </div>
      </div>
    </div>
  );
}
