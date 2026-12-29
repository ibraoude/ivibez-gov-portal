/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

// CRM: leads / clients / contacts pipeline, notes, tasks, convert lead->client.
// Visibility (0016): reads go through crm_contacts_visible — admin sees all,
// manager/member only rows assigned to them (owner_id), and estimated_value
// is null for members. Dollar values/pipeline totals are also hidden in the
// UI for anyone who is not owner/admin/manager. Owner names come from
// profiles_directory (no email/phone); only admin can (re)assign owner_id.
// Writes go through crm_contacts_visible for ALL roles (0016 section 7
// INSTEAD OF triggers): a member has no direct SELECT on the base table,
// so a base-table UPDATE would match 0 rows. The trigger re-checks
// assignment and preserves the masked estimated_value for members.
// No fake data — empty until added.

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  supabase, useProfile, input, btnPrimary, btnGreen, btnGhost, card, Field,
  PageHeader, Stat, Badge, Empty, ErrorNote, money, fmtDate,
} from "@/app/components/backoffice/shared";
import { displayName } from "@/lib/display-name";

type Contact = {
  id: string; kind: string; name: string; company: string | null; email: string | null;
  phone: string | null; source: string | null; status: string; service_interest: string | null;
  estimated_value: number | null; next_follow_up: string | null; created_at: string;
  owner_id: string | null;
};
type DirectoryPerson = {
  id: string; full_name: string | null; first_name: string | null;
  last_name: string | null; role: string | null;
};
type Note = { id: string; body: string; created_at: string };
type Linked = { id: string; label: string; detail: string; href?: string };
type Task = { id: string; title: string; due_date: string | null; priority: string; status: string; contact_id: string | null };

const STATUSES = ["new", "contacted", "qualified", "proposal", "negotiation", "won", "lost", "active", "inactive"];
const SOURCES = ["manual", "website", "referral", "outreach", "phone", "event", "other"];

export default function CrmPage() {
  const { profile, loading } = useProfile();
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [linked, setLinked] = useState<Record<string, Linked[]>>({});
  // 0032 client quotes for the selected contact ([] pre-0032).
  const [contactQuotes, setContactQuotes] = useState<any[]>([]);
  const [selected, setSelected] = useState<Contact | null>(null);
  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [error, setError] = useState("");
  const [owners, setOwners] = useState<DirectoryPerson[]>([]);
  const [form, setForm] = useState({ name: "", company: "", email: "", phone: "", kind: "lead", source: "manual", service_interest: "", estimated_value: "", next_follow_up: "", owner_id: "" });

  // Employee = role 'member': no dollar values. Manager sees values only on
  // assigned rows (the view/RLS scopes the rows); admin sees everything.
  const isEmployee = profile?.role === "member";
  const canSeeValues = Boolean(profile?.canSeeValues); // owner/admin/manager, masked in employee view
  const ownerName = (id: string | null | undefined) => {
    if (!id) return "Unassigned";
    if (profile && id === profile.id) return `${profile.displayName} (you)`;
    const person = owners.find((o) => o.id === id);
    return person ? displayName(person, "Team member") : "Team member";
  };
  const [noteBody, setNoteBody] = useState("");
  const [taskForm, setTaskForm] = useState({ title: "", due_date: "", priority: "normal" });

  const orgId = profile?.org_id;
  const load = useCallback(async () => {
    let directoryQuery = supabase
      .from("profiles_directory")
      .select("id,full_name,first_name,last_name,role");
    if (orgId) directoryQuery = directoryQuery.eq("org_id", orgId);
    const [c, t, d] = await Promise.all([
      supabase.from("crm_contacts_visible").select("*").order("created_at", { ascending: false }),
      supabase.from("crm_tasks").select("*").order("due_date", { ascending: true, nullsFirst: false }),
      directoryQuery,
    ]);
    if (c.error) setError(c.error.message);
    else { setContacts(c.data ?? []); setError(""); }
    if (!t.error) setTasks(t.data ?? []);
    if (!d.error) setOwners((d.data ?? []) as DirectoryPerson[]);
  }, [orgId]);

  useEffect(() => { if (profile) load(); }, [profile, load]);

  useEffect(() => {
    if (!selected) { setNotes([]); setLinked({}); setContactQuotes([]); return; }
    supabase.from("crm_notes").select("*").eq("contact_id", selected.id)
      .order("created_at", { ascending: false })
      .then(({ data }) => setNotes(data ?? []));
    // 0032 linked client quotes (amount/status). Best-effort: the
    // table is absent pre-0032 and RLS scopes manager to assigned —
    // either way the block below simply does not render.
    setContactQuotes([]);
    (supabase as any).from("client_quotes")
      .select("id,quote_number,title,status,amount,valid_until,sent_at,decided_at,created_at")
      .eq("crm_contact_id", selected.id)
      .order("created_at", { ascending: false })
      .then(({ data, error }: any) => setContactQuotes(error ? [] : (data ?? [])),
        () => setContactQuotes([]));
    // Linked records (0029 FKs, email fallback for older rows):
    // requests, contracts, invoices, proposals, messages, emails,
    // documents for this contact. Each source best-effort — a table
    // or column the viewer's role cannot read is simply omitted.
    void (async () => {
      const email = selected.email?.trim().toLowerCase() || null;
      const esc = (v: string) => v.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
      const out: Record<string, Linked[]> = {};
      const collect = async (
        key: string,
        queries: PromiseLike<{ data: any[] | null; error: unknown }>[],
        map: (r: any) => Linked
      ) => {
        const seen = new Set<string>(); const rows: Linked[] = [];
        for (const q of queries) {
          try {
            const { data, error } = await q;
            if (error) continue;
            for (const r of data ?? []) {
              if (seen.has(r.id)) continue;
              seen.add(r.id); rows.push(map(r));
            }
          } catch { /* omitted */ }
        }
        if (rows.length) out[key] = rows.slice(0, 20);
      };
      const sb: any = supabase;
      await Promise.all([
        collect("Service requests", [
          sb.from("service_requests_visible").select("id,title,tracking_id,status,created_at").eq("crm_contact_id", selected.id),
          ...(email ? [sb.from("service_requests_visible").select("id,title,tracking_id,status,created_at").ilike("requester_email", esc(email))] : []),
        ], (r) => ({ id: r.id, label: r.title || r.tracking_id || "Service request",
          detail: [r.tracking_id, r.status, fmtDate(r.created_at)].filter(Boolean).join(" · "),
          href: `/requests/${r.id}` })),
        collect("Contracts", [
          sb.from("contracts_visible").select("id,title,contract_number,status,created_at").eq("source_crm_contact_id", selected.id),
          sb.from("contracts_visible").select("id,title,contract_number,status,created_at").eq("crm_contact_id", selected.id),
          ...(email ? [sb.from("contracts_visible").select("id,title,contract_number,status,created_at").ilike("client_email", esc(email))] : []),
        ], (r) => ({ id: r.id, label: r.title || r.contract_number || "Contract",
          detail: [r.contract_number, r.status, fmtDate(r.created_at)].filter(Boolean).join(" · "),
          href: `/contracts/${r.id}` })),
        collect("Invoices", [
          sb.from("invoices").select("id,invoice_number,status,total_cents,created_at").eq("crm_contact_id", selected.id),
          ...(email ? [sb.from("invoices").select("id,invoice_number,status,total_cents,created_at").ilike("billing_email", esc(email))] : []),
        ], (r) => ({ id: r.id, label: r.invoice_number || "Invoice",
          detail: [r.status, r.total_cents != null && canSeeValues ? money(r.total_cents / 100) : null, fmtDate(r.created_at)].filter(Boolean).join(" · "),
          href: "/invoices" })),
        collect("Proposals", [
          sb.from("proposals_visible").select("id,title,status,created_at").eq("crm_contact_id", selected.id),
          ...(email ? [sb.from("proposals_visible").select("id,title,status,created_at").ilike("client_email", esc(email))] : []),
        ], (r) => ({ id: r.id, label: r.title || "Proposal",
          detail: [r.status, fmtDate(r.created_at)].filter(Boolean).join(" · "), href: "/proposals" })),
        collect("Messages", [
          sb.from("inbox_messages").select("id,subject,service,status,created_at").eq("crm_contact_id", selected.id),
          ...(email ? [sb.from("inbox_messages").select("id,subject,service,status,created_at").ilike("email", esc(email))] : []),
        ], (r) => ({ id: r.id, label: r.subject || r.service || "Message",
          detail: [r.status, fmtDate(r.created_at)].filter(Boolean).join(" · "), href: "/inbox" })),
        collect("Emails sent", [
          sb.from("email_logs").select("id,subject,template,status,created_at").eq("crm_contact_id", selected.id),
          ...(email ? [sb.from("email_logs").select("id,subject,template,status,created_at").ilike("recipient", esc(email))] : []),
        ], (r) => ({ id: r.id, label: r.subject || r.template || "Email",
          detail: [r.template, r.status, fmtDate(r.created_at)].filter(Boolean).join(" · "),
          href: `/email-log/${r.id}` })),
        collect("Documents", [
          sb.from("client_documents").select("id,title,doc_type,created_at").eq("crm_contact_id", selected.id),
          ...(email ? [sb.from("client_documents").select("id,title,doc_type,created_at").ilike("client_email", esc(email))] : []),
        ], (r) => ({ id: r.id, label: r.title || "Document",
          detail: [r.doc_type, fmtDate(r.created_at)].filter(Boolean).join(" · ") })),
        // 0031 primary-row links (pre-0031 these queries error and are
        // skipped by collect; seller view is admin/manager-assigned).
        collect("Seller leads", [
          sb.from("seller_leads_visible")
            .select("id,first_name,last_name,property_address,city,state,created_at")
            .eq("crm_contact_id", selected.id),
        ], (r) => ({ id: r.id,
          label: [r.first_name, r.last_name].filter(Boolean).join(" ") || "Seller lead",
          detail: [[r.property_address, r.city, r.state].filter(Boolean).join(", "),
            fmtDate(r.created_at)].filter(Boolean).join(" · "),
          href: "/dashboard#seller-leads" })),
        collect("Contractor applications", [
          sb.from("contractor_applications")
            .select("id,company_name,trade,status,created_at")
            .eq("crm_contact_id", selected.id),
        ], (r) => ({ id: r.id, label: r.company_name || "Contractor application",
          detail: [r.trade, r.status, fmtDate(r.created_at)].filter(Boolean).join(" · "),
          href: "/contractor-applications" })),
      ]);
      setLinked(out);
    })();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  const filtered = useMemo(() => contacts.filter((c) => {
    if (kindFilter !== "all" && c.kind !== kindFilter) return false;
    if (statusFilter !== "all" && c.status !== statusFilter) return false;
    const q = search.toLowerCase();
    return !q || [c.name, c.company, c.email, c.phone].some((v) => v?.toLowerCase().includes(q));
  }), [contacts, search, kindFilter, statusFilter]);

  const counts = {
    leads: contacts.filter((c) => c.kind === "lead" && !["won", "lost"].includes(c.status)).length,
    clients: contacts.filter((c) => c.kind === "client").length,
    pipeline: contacts.filter((c) => c.kind === "lead" && !["won", "lost"].includes(c.status))
      .reduce((s, c) => s + Number(c.estimated_value ?? 0), 0),
    openTasks: tasks.filter((t) => t.status === "open").length,
  };

  async function addContact(e: React.FormEvent) {
    e.preventDefault();
    if (!profile?.org_id) { setError("Your account has no organization yet."); return; }
    const { error: err } = await supabase.from("crm_contacts_visible").insert({
      org_id: profile.org_id, name: form.name.trim(), company: form.company || null,
      email: form.email || null, phone: form.phone || null, kind: form.kind, source: form.source,
      service_interest: form.service_interest || null,
      // Member insert must carry a null value (0016); field is hidden too.
      estimated_value: canSeeValues && form.estimated_value ? Number(form.estimated_value) : null,
      next_follow_up: form.next_follow_up || null,
      status: form.kind === "client" ? "active" : "new",
      // Only admin assigns; manager/member always own what they create.
      owner_id: profile.isAdmin && form.owner_id ? form.owner_id : profile.id,
      created_by: profile.id,
    });
    if (err) { setError(err.message); return; }
    setForm({ name: "", company: "", email: "", phone: "", kind: "lead", source: "manual", service_interest: "", estimated_value: "", next_follow_up: "", owner_id: "" });
    load();
  }

  async function updateContact(c: Contact, patch: Partial<Contact> & { converted_at?: string }) {
    const safePatch = { ...patch };
    // Never let a non-admin reassign, or an employee write a value (the
    // masked null from the view must not overwrite the real value).
    if (!profile?.isAdmin) delete safePatch.owner_id;
    if (!canSeeValues) delete safePatch.estimated_value;
    const { data: updatedRows, error: err } = await supabase
      .from("crm_contacts_visible").update(safePatch).eq("id", c.id).select("id");
    if (err) { setError(err.message); return; }
    if (!updatedRows?.length) { setError("That contact is not assigned to you, so it was not updated."); return; }
    const updated = { ...c, ...safePatch } as Contact;
    setSelected(updated);
    setContacts((prev) => prev.map((x) => (x.id === c.id ? updated : x)));
  }

  async function addNote() {
    if (!selected || !noteBody.trim() || !profile) return;
    const { error: err } = await supabase.from("crm_notes").insert({
      org_id: profile.org_id, contact_id: selected.id, author_id: profile.id, body: noteBody.trim(),
    });
    if (err) { setError(err.message); return; }
    setNoteBody("");
    const { data } = await supabase.from("crm_notes").select("*").eq("contact_id", selected.id)
      .order("created_at", { ascending: false });
    setNotes(data ?? []);
  }

  async function addTask() {
    if (!taskForm.title.trim() || !profile) return;
    const { error: err } = await supabase.from("crm_tasks").insert({
      org_id: profile.org_id, contact_id: selected?.id ?? null, title: taskForm.title.trim(),
      due_date: taskForm.due_date || null, priority: taskForm.priority,
      assigned_to: profile.id, created_by: profile.id,
    });
    if (err) { setError(err.message); return; }
    setTaskForm({ title: "", due_date: "", priority: "normal" });
    load();
  }

  async function toggleTask(t: Task) {
    await supabase.from("crm_tasks").update({ status: t.status === "open" ? "done" : "open" }).eq("id", t.id);
    load();
  }

  if (loading) return <p className="p-8 text-slate-500">Loading…</p>;

  return (
    <div className="w-full min-w-0">
      <PageHeader title="CRM" sub="Leads, clients, contacts, pipeline, notes and follow-up tasks." />
      <ErrorNote error={error} />

      <div className={`mb-6 grid grid-cols-2 gap-4 ${canSeeValues ? "lg:grid-cols-4" : "lg:grid-cols-3"}`}>
        <Stat label="Open leads" value={counts.leads} />
        <Stat label="Clients" value={counts.clients} accent />
        {canSeeValues && <Stat label="Pipeline value" value={money(counts.pipeline)} />}
        <Stat label="Open tasks" value={counts.openTasks} />
      </div>
      {isEmployee && (
        <p className="mb-4 text-sm text-slate-500">Showing contacts assigned to you.</p>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-[1fr_380px]">
        <div>
          <div className="mb-4 flex flex-wrap gap-2">
            <label htmlFor="crm-search" className="sr-only">Search contacts</label>
            <input id="crm-search" type="search" className={`${input} max-w-xs`} placeholder="Search name, company, email, phone…" value={search} onChange={(e) => setSearch(e.target.value)} />
            <label htmlFor="crm-kind-filter" className="sr-only">Filter by type</label>
            <select id="crm-kind-filter" className={`${input} w-auto`} value={kindFilter} onChange={(e) => setKindFilter(e.target.value)}>
              <option value="all">All types</option><option value="lead">Leads</option>
              <option value="client">Clients</option><option value="contact">Contacts</option>
            </select>
            <label htmlFor="crm-status-filter" className="sr-only">Filter by status</label>
            <select id="crm-status-filter" className={`${input} w-auto`} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="all">All statuses</option>
              {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>

          <div tabIndex={0} role="region" aria-label="Scrollable table" className={`${card} overflow-x-auto p-0`}>
            {filtered.length === 0 ? <Empty text="No records yet. Add a lead, or website inquiries land here automatically." /> : (
              <table className="w-full text-left text-sm"><caption className="sr-only">Crm table</caption>
                <thead><tr className="border-b bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <th scope="col" className="px-4 py-3">Name</th><th scope="col" className="px-4 py-3">Type</th>
                  <th scope="col" className="px-4 py-3">Status</th><th scope="col" className="px-4 py-3">Source</th>
                  {canSeeValues && <th scope="col" className="px-4 py-3">Value</th>}
                  <th scope="col" className="px-4 py-3">Owner</th><th scope="col" className="px-4 py-3">Follow-up</th>
                </tr></thead>
                <tbody>
                  {filtered.map((c) => (
                    <tr key={c.id} onClick={() => setSelected(c)}
                      className={`cursor-pointer border-b hover:bg-emerald-50/50 ${selected?.id === c.id ? "bg-emerald-50" : ""}`}>
                      <td className="px-4 py-3"><button type="button" onClick={(e) => { e.stopPropagation(); setSelected(c); }}
                          aria-label={`Open ${c.name}${c.company ? `, ${c.company}` : ""}`}
                          aria-current={selected?.id === c.id ? "true" : undefined}
                          className="min-h-6 text-left font-semibold text-[#0a1f44] hover:underline">{c.name}</button>
                        {c.company && <span className="block text-xs text-slate-500">{c.company}</span>}
                        {c.email && <span className="block text-xs text-slate-500">{c.email}</span>}</td>
                      <td className="px-4 py-3 capitalize">{c.kind}</td>
                      <td className="px-4 py-3"><Badge text={c.status} /></td>
                      <td className="px-4 py-3 capitalize">{c.source ?? "—"}</td>
                      {canSeeValues && <td className="px-4 py-3">{money(c.estimated_value)}</td>}
                      <td className="px-4 py-3">{ownerName(c.owner_id)}</td>
                      <td className="px-4 py-3">{fmtDate(c.next_follow_up)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className={`${card} mt-6`}>
            <h2 className="font-bold text-[#0a1f44]">Tasks</h2>
            {tasks.length === 0 ? <Empty text="No tasks yet." /> : (
              <ul className="mt-3 divide-y">
                {tasks.map((t) => (
                  <li key={t.id} className="flex items-center gap-3 py-2 text-sm">
                    <input type="checkbox" checked={t.status === "done"} onChange={() => toggleTask(t)}
                      aria-label={`Mark task complete: ${t.title}`} />
                    <span className={t.status === "done" ? "text-slate-500 line-through" : ""}>{t.title}</span>
                    <span className="ml-auto text-xs text-slate-500">{fmtDate(t.due_date)}</span>
                    <Badge text={t.priority} />
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              <label htmlFor="crm-task-title" className="sr-only">New task title</label>
              <input id="crm-task-title" className={`${input} max-w-sm`} placeholder={selected ? `Task for ${selected.name}…` : "New task…"}
                value={taskForm.title} onChange={(e) => setTaskForm({ ...taskForm, title: e.target.value })} />
              <label htmlFor="crm-task-due" className="sr-only">Task due date</label>
              <input id="crm-task-due" type="date" className={`${input} w-auto`} value={taskForm.due_date}
                onChange={(e) => setTaskForm({ ...taskForm, due_date: e.target.value })} />
              <label htmlFor="crm-task-priority" className="sr-only">Task priority</label>
              <select id="crm-task-priority" className={`${input} w-auto`} value={taskForm.priority}
                onChange={(e) => setTaskForm({ ...taskForm, priority: e.target.value })}>
                <option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option>
              </select>
              <button className={btnPrimary} onClick={addTask}>Add task</button>
            </div>
          </div>
        </div>

        <div className="space-y-6">
          {selected ? (
            <div className={card}>
              <h2 className="text-lg font-bold text-[#0a1f44]">{selected.name}</h2>
              <p className="text-sm text-slate-500">
                {[selected.company, selected.email, selected.phone, selected.service_interest].filter(Boolean).join(" · ") || "—"}
              </p>
              <Field label="Pipeline status">
                <select className={input} value={selected.status}
                  onChange={(e) => updateContact(selected, { status: e.target.value })}>
                  {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </Field>
              {canSeeValues && (
                <p className="mt-3 text-sm text-slate-600">
                  Estimated value: <span className="font-semibold text-[#0a1f44]">{money(selected.estimated_value)}</span>
                </p>
              )}
              {canSeeValues && contactQuotes.length > 0 && (() => {
                const approvedQuote = contactQuotes.find(
                  (q) => q.status === "approved" || q.status === "converted");
                return (
                  <div className="mt-3">
                    {approvedQuote && (
                      <p className="text-sm font-semibold text-emerald-700">
                        Approved quote {money(approvedQuote.amount)}
                        {approvedQuote.quote_number ? ` (${approvedQuote.quote_number})` : ""}
                      </p>
                    )}
                    <h3 className="mt-2 text-sm font-bold text-[#0a1f44]">
                      Client quotes ({contactQuotes.length})
                    </h3>
                    <ul className="mt-1 space-y-1 text-sm">
                      {contactQuotes.map((q) => (
                        <li key={q.id} className="min-w-0 break-words">
                          <span className="font-semibold text-[#0a1f44]">
                            {q.quote_number || q.title || "Quote"}
                          </span>
                          <span className="block text-xs text-slate-500">
                            {[q.title && q.quote_number ? q.title : null, q.status,
                              money(q.amount),
                              q.valid_until ? `valid until ${fmtDate(q.valid_until)}` : null,
                            ].filter(Boolean).join(" · ")}
                          </span>
                        </li>
                      ))}
                    </ul>
                    <p className="mt-2 text-xs text-slate-500">
                      Estimated value stays the pipeline value; an approved quote is the
                      agreed client price and does not overwrite it.
                    </p>
                  </div>
                );
              })()}
              {profile?.isAdmin ? (
                <Field label="Owner (assignee)">
                  <select className={input} value={selected.owner_id ?? ""}
                    onChange={(e) => updateContact(selected, { owner_id: e.target.value || null })}>
                    <option value="">Unassigned</option>
                    {owners.map((o) => (
                      <option key={o.id} value={o.id}>{displayName(o, "Team member")}</option>
                    ))}
                    {selected.owner_id && !owners.some((o) => o.id === selected.owner_id) && (
                      <option value={selected.owner_id}>{ownerName(selected.owner_id)}</option>
                    )}
                  </select>
                </Field>
              ) : (
                <p className="mt-3 text-sm text-slate-600">
                  Owner: <span className="font-semibold text-[#0a1f44]">{ownerName(selected.owner_id)}</span>
                </p>
              )}
              <Field label="Next follow-up">
                <input type="date" className={input} value={selected.next_follow_up ?? ""}
                  onChange={(e) => updateContact(selected, { next_follow_up: e.target.value || null })} />
              </Field>
              {selected.kind === "lead" && (
                <button className={`${btnGreen} mt-4 w-full`}
                  onClick={() => updateContact(selected, { kind: "client", status: "active", converted_at: new Date().toISOString() })}>
                  Convert lead to client
                </button>
              )}
              {Object.entries(linked).map(([group, rows]) => (
                <div key={group} className="mt-4">
                  <h3 className="text-sm font-bold text-[#0a1f44]">{group} ({rows.length})</h3>
                  <ul className="mt-1 space-y-1 text-sm">
                    {rows.map((r) => (
                      <li key={r.id} className="min-w-0 break-words">
                        {r.href ? (
                          <a className="font-semibold text-emerald-700 underline" href={r.href}>{r.label}</a>
                        ) : (
                          <span className="font-semibold text-[#0a1f44]">{r.label}</span>
                        )}
                        {r.detail && <span className="block text-xs text-slate-500">{r.detail}</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              <Field label="Add note">
                <textarea className={input} rows={3} value={noteBody} onChange={(e) => setNoteBody(e.target.value)} />
              </Field>
              <button className={`${btnPrimary} mt-2`} onClick={addNote}>Save note</button>
              <ul className="mt-4 space-y-3">
                {notes.map((n) => (
                  <li key={n.id} className="border-l-2 border-emerald-600 pl-3 text-sm">
                    {n.body}<span className="block text-xs text-slate-500">{fmtDate(n.created_at)}</span>
                  </li>
                ))}
              </ul>
              <button className={`${btnGhost} mt-4`} onClick={() => setSelected(null)}>Close</button>
            </div>
          ) : (
            <form className={card} onSubmit={addContact}>
              <h2 className="font-bold text-[#0a1f44]">Add lead / client / contact</h2>
              <Field label="Name" required>
                <input required className={input} autoComplete="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </Field>
              <Field label="Company">
                <input className={input} autoComplete="organization" value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} />
              </Field>
              <Field label="Email">
                <input type="email" className={input} autoComplete="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
              </Field>
              <Field label="Phone">
                <input type="tel" className={input} autoComplete="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Type">
                  <select className={input} value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
                    <option value="lead">Lead</option><option value="client">Client</option><option value="contact">Contact</option>
                  </select>
                </Field>
                <Field label="Source">
                  <select className={input} value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })}>
                    {SOURCES.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                </Field>
              </div>
              <Field label="Service interest">
                <input className={input} value={form.service_interest} onChange={(e) => setForm({ ...form, service_interest: e.target.value })} />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                {canSeeValues && (
                  <Field label="Est. value ($)">
                    <input type="number" min="0" step="0.01" className={input} value={form.estimated_value} onChange={(e) => setForm({ ...form, estimated_value: e.target.value })} />
                  </Field>
                )}
                <Field label="Follow-up">
                  <input type="date" className={input} value={form.next_follow_up} onChange={(e) => setForm({ ...form, next_follow_up: e.target.value })} />
                </Field>
              </div>
              {profile?.isAdmin ? (
                <Field label="Owner (assignee)">
                  <select className={input} value={form.owner_id} onChange={(e) => setForm({ ...form, owner_id: e.target.value })}>
                    <option value="">Me ({profile.displayName})</option>
                    {owners.filter((o) => o.id !== profile.id).map((o) => (
                      <option key={o.id} value={o.id}>{displayName(o, "Team member")}</option>
                    ))}
                  </select>
                </Field>
              ) : (
                <p className="mt-3 text-sm text-slate-600">
                  Owner: <span className="font-semibold text-[#0a1f44]">{profile?.displayName ?? "You"}</span>
                </p>
              )}
              <button className={`${btnGreen} mt-5 w-full`} type="submit">Add to CRM</button>
              <p className="mt-3 text-xs text-slate-500">Tip: select a name in the table to open notes, status and convert-to-client.</p>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
