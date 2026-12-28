"use client";

// CRM: leads / clients / contacts pipeline, notes, tasks, convert lead->client.
// RLS: owner/admin/manager/member of the org. No fake data — empty until added.

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  supabase, useProfile, input, btnPrimary, btnGreen, btnGhost, card, Field,
  PageHeader, Stat, Badge, Empty, ErrorNote, money, fmtDate,
} from "@/app/components/backoffice/shared";

type Contact = {
  id: string; kind: string; name: string; company: string | null; email: string | null;
  phone: string | null; source: string | null; status: string; service_interest: string | null;
  estimated_value: number | null; next_follow_up: string | null; created_at: string;
};
type Note = { id: string; body: string; created_at: string };
type Task = { id: string; title: string; due_date: string | null; priority: string; status: string; contact_id: string | null };

const STATUSES = ["new", "contacted", "qualified", "proposal", "negotiation", "won", "lost", "active", "inactive"];
const SOURCES = ["manual", "website", "referral", "outreach", "phone", "event", "other"];

export default function CrmPage() {
  const { profile, loading } = useProfile();
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [selected, setSelected] = useState<Contact | null>(null);
  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [error, setError] = useState("");
  const [form, setForm] = useState({ name: "", company: "", email: "", phone: "", kind: "lead", source: "manual", service_interest: "", estimated_value: "", next_follow_up: "" });
  const [noteBody, setNoteBody] = useState("");
  const [taskForm, setTaskForm] = useState({ title: "", due_date: "", priority: "normal" });

  const load = useCallback(async () => {
    const [c, t] = await Promise.all([
      supabase.from("crm_contacts").select("*").order("created_at", { ascending: false }),
      supabase.from("crm_tasks").select("*").order("due_date", { ascending: true, nullsFirst: false }),
    ]);
    if (c.error) setError(c.error.message);
    else { setContacts(c.data ?? []); setError(""); }
    if (!t.error) setTasks(t.data ?? []);
  }, []);

  useEffect(() => { if (profile) load(); }, [profile, load]);

  useEffect(() => {
    if (!selected) { setNotes([]); return; }
    supabase.from("crm_notes").select("*").eq("contact_id", selected.id)
      .order("created_at", { ascending: false })
      .then(({ data }) => setNotes(data ?? []));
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
    const { error: err } = await supabase.from("crm_contacts").insert({
      org_id: profile.org_id, name: form.name.trim(), company: form.company || null,
      email: form.email || null, phone: form.phone || null, kind: form.kind, source: form.source,
      service_interest: form.service_interest || null,
      estimated_value: form.estimated_value ? Number(form.estimated_value) : null,
      next_follow_up: form.next_follow_up || null,
      status: form.kind === "client" ? "active" : "new",
      owner_id: profile.id, created_by: profile.id,
    });
    if (err) { setError(err.message); return; }
    setForm({ name: "", company: "", email: "", phone: "", kind: "lead", source: "manual", service_interest: "", estimated_value: "", next_follow_up: "" });
    load();
  }

  async function updateContact(c: Contact, patch: Partial<Contact> & { converted_at?: string }) {
    const { error: err } = await supabase.from("crm_contacts").update(patch).eq("id", c.id);
    if (err) { setError(err.message); return; }
    const updated = { ...c, ...patch } as Contact;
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
    <div className="mx-auto max-w-7xl p-6">
      <PageHeader title="CRM" sub="Leads, clients, contacts, pipeline, notes and follow-up tasks." />
      <ErrorNote error={error} />

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Open leads" value={counts.leads} />
        <Stat label="Clients" value={counts.clients} accent />
        <Stat label="Pipeline value" value={money(counts.pipeline)} />
        <Stat label="Open tasks" value={counts.openTasks} />
      </div>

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
                  <th scope="col" className="px-4 py-3">Value</th><th scope="col" className="px-4 py-3">Follow-up</th>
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
                      <td className="px-4 py-3">{money(c.estimated_value)}</td>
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
                <Field label="Est. value ($)">
                  <input type="number" min="0" step="0.01" className={input} value={form.estimated_value} onChange={(e) => setForm({ ...form, estimated_value: e.target.value })} />
                </Field>
                <Field label="Follow-up">
                  <input type="date" className={input} value={form.next_follow_up} onChange={(e) => setForm({ ...form, next_follow_up: e.target.value })} />
                </Field>
              </div>
              <button className={`${btnGreen} mt-5 w-full`} type="submit">Add to CRM</button>
              <p className="mt-3 text-xs text-slate-500">Tip: select a name in the table to open notes, status and convert-to-client.</p>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
