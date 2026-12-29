"use client";

// Dashboard inbox: every public contact-form message lands here.
// Managers triage (read / replied / archived) and can push a sender to CRM.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  supabase, useProfile, input, btnPrimary, btnGhost, card,
  PageHeader, Stat, Badge, Empty, ErrorNote, fmtDate,
} from "@/app/components/backoffice/shared";

type Msg = {
  id: string; name: string; company: string | null; email: string; phone: string | null;
  service: string | null; subject: string | null; message: string; source_page: string | null;
  status: string; email_notification_status: string; client_confirmation_status: string;
  crm_contact_id: string | null; created_at: string;
  direction?: string | null; service_request_id?: string | null;
  contract_id?: string | null; proposal_id?: string | null; invoice_id?: string | null;
  seller_lead_id?: string | null; contractor_application_id?: string | null;
  contact_submission_id?: string | null; gov_submission_id?: string | null;
  realestate_submission_id?: string | null;
};

export default function InboxPage() {
  const { profile, loading } = useProfile();
  const [messages, setMessages] = useState<Msg[]>([]);
  const [selected, setSelected] = useState<Msg | null>(null);
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [reply, setReply] = useState("");
  const [replyBusy, setReplyBusy] = useState(false);

  const load = useCallback(async () => {
    const { data, error: err } = await supabase
      .from("inbox_messages").select("*").order("created_at", { ascending: false }).limit(200);
    if (err) setError(err.message);
    else { setMessages(data ?? []); setError(""); }
  }, []);

  useEffect(() => { if (profile) load(); }, [profile, load]);
  useEffect(() => { const q = new URLSearchParams(window.location.search).get("q"); if (q) setQuery(q); }, []);

  const needle = query.trim().toLowerCase();
  const filtered = messages.filter((m) => (filter === "all" || m.status === filter) &&
    (!needle || [m.name, m.company, m.email, m.phone, m.service, m.subject, m.message, m.source_page]
      .some((v) => (v ?? "").toLowerCase().includes(needle))));
  const trackingOf = (m: Msg) => m.message.match(/REQ-[A-Z0-9-]+/i)?.[0]?.toUpperCase() ?? null;

  async function setStatus(m: Msg, status: string) {
    const { error: err } = await supabase.from("inbox_messages").update({ status }).eq("id", m.id);
    if (err) { setError(err.message); return; }
    const updated = { ...m, status };
    setSelected(updated);
    setMessages((prev) => prev.map((x) => (x.id === m.id ? updated : x)));
  }

  function open(m: Msg) {
    setSelected(m);
    setReply("");
    if (m.status === "unread") setStatus(m, "read");
  }

  async function addToCrm(m: Msg) {
    if (!profile?.org_id) { setError("Your account has no organization yet."); return; }
    // Through the view (0016 write triggers) so manager INSERT...RETURNING
    // works the same as admin; owner_id is the caller either way.
    const { data, error: err } = await supabase.from("crm_contacts_visible").insert({
      org_id: profile.org_id, kind: "lead", name: m.name, company: m.company,
      email: m.email, phone: m.phone, source: "website",
      service_interest: m.service, status: "new", owner_id: profile.id, created_by: profile.id,
    }).select("id").single();
    if (err) { setError(err.message); return; }
    await supabase.from("crm_notes").insert({
      org_id: profile.org_id, contact_id: data.id, author_id: profile.id,
      body: `Website inquiry${m.service ? ` (${m.service})` : ""}: ${m.message}`,
    });
    await supabase.from("inbox_messages").update({ crm_contact_id: data.id }).eq("id", m.id);
    setNotice(`${m.name} added to CRM as a lead.`);
    load();
    setSelected({ ...m, crm_contact_id: data.id });
  }

  async function sendReply() {
    if (!selected || !reply.trim() || replyBusy) return;
    setReplyBusy(true); setError("");
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch("/api/inbox/reply", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
        },
        body: JSON.stringify({ messageId: selected.id, body: reply.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not send reply");
      setNotice(data.emailStatus === "sent"
        ? `Reply sent to ${selected.email} and saved to the record.`
        : `Reply saved; email status: ${data.emailStatus} (see Email Log).`);
      setReply("");
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send reply");
    } finally { setReplyBusy(false); }
  }

  if (loading) return <p className="p-8 text-slate-500">Loading…</p>;

  return (
    <div className="w-full min-w-0">
      <PageHeader title="Inbox" sub="Messages from the public contact form. Admin is emailed at Contact@ivibezsolutions.com; senders get a confirmation." />
      <ErrorNote error={error} />
      {notice && <p role="status" className="mb-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</p>}

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Unread" value={messages.filter((m) => m.status === "unread").length} accent />
        <Stat label="Read" value={messages.filter((m) => m.status === "read").length} />
        <Stat label="Replied" value={messages.filter((m) => m.status === "replied").length} />
        <Stat label="Total" value={messages.length} />
      </div>

      <div className="mb-4 flex flex-wrap gap-3">
        <div className="min-w-64 flex-1">
          <label htmlFor="inbox-search" className="sr-only">Search tracking reference, name, email or subject</label>
          <input id="inbox-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder="Search tracking reference (REQ-…), name, email, subject…"
            className={`${input} w-full min-h-11`} />
        </div>
        <label htmlFor="inbox-filter" className="sr-only">Filter messages by status</label>
        <select id="inbox-filter" className={`${input} w-auto`} value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="all">All messages</option><option value="unread">Unread</option>
          <option value="read">Read</option><option value="replied">Replied</option>
          <option value="archived">Archived</option>
        </select>
      </div>

      <div className="grid min-w-0 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className={`${card} min-w-0 overflow-hidden p-0`}>
          {filtered.length === 0 ? <Empty text="No messages yet. Public contact-form submissions appear here." /> : (
            <ul className="divide-y">
              {filtered.map((m) => (
                <li key={m.id} onClick={() => open(m)}
                  className={`cursor-pointer px-5 py-4 hover:bg-emerald-50/50 ${selected?.id === m.id ? "bg-emerald-50" : ""} ${m.status === "unread" ? "border-l-4 border-l-emerald-600" : ""}`}>
                  <span className="flex items-center gap-2">
                    <button type="button" onClick={(e) => { e.stopPropagation(); open(m); }}
                      aria-label={`Open message from ${m.name}${m.service ? ` about ${m.service}` : ""}`}
                      aria-current={selected?.id === m.id ? "true" : undefined}
                      className={`min-h-6 text-left text-[#0a1f44] hover:underline ${m.status === "unread" ? "font-bold" : "font-semibold"}`}>{m.name}</button>
                    <Badge text={m.status} />
                    <span className="ml-auto text-xs text-slate-500">{fmtDate(m.created_at)}</span>
                  </span>
                  <span className="block break-words text-sm text-slate-500">
                    {[m.company, m.subject, m.service, m.email, trackingOf(m)].filter(Boolean).join(" · ")}
                  </span>
                  <span className="block break-words text-sm text-slate-600">{m.message}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {selected && (
          <div className={`${card} min-w-0 break-words`}>
            <h2 className="text-lg font-bold text-[#0a1f44]">{selected.name}</h2>
            <p className="text-sm text-slate-500">
              {[selected.company, selected.email, selected.phone].filter(Boolean).join(" · ")}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {fmtDate(selected.created_at)}
              {selected.service ? ` · ${selected.service}` : ""}
              {selected.source_page ? ` · from ${selected.source_page}` : ""}
            </p>
            {trackingOf(selected) && (
              <p className="mt-3 text-sm">Tracking reference:{" "}
                <Link className="font-semibold text-emerald-700 underline" href={`/requests?q=${encodeURIComponent(trackingOf(selected)!)}`}>
                  {trackingOf(selected)}
                </Link>{" "}
                <Link className="text-emerald-700 underline" href={`/contracts?q=${encodeURIComponent(trackingOf(selected)!)}`}>Find contract</Link>
              </p>
            )}
            <p className="mt-4 whitespace-pre-wrap break-words rounded bg-slate-50 p-4 text-sm">{selected.message}</p>
            <p className="mt-3 text-xs text-slate-500">
              Admin notification: <Badge text={selected.email_notification_status} />{" "}
              Client confirmation: <Badge text={selected.client_confirmation_status} />
            </p>
            {(selected.service_request_id || selected.contract_id || selected.crm_contact_id ||
              selected.seller_lead_id || selected.contractor_application_id ||
              selected.contact_submission_id || selected.gov_submission_id ||
              selected.realestate_submission_id) && (
              <p className="mt-3 flex flex-wrap gap-3 text-sm">
                {selected.service_request_id && (
                  <Link className="font-semibold text-emerald-700 underline" href={`/requests/${selected.service_request_id}`}>Open service request</Link>
                )}
                {selected.contract_id && (
                  <Link className="font-semibold text-emerald-700 underline" href={`/contracts/${selected.contract_id}`}>Open contract</Link>
                )}
                {selected.seller_lead_id && (
                  <Link className="font-semibold text-emerald-700 underline" href="/dashboard#seller-leads">Open seller lead</Link>
                )}
                {selected.contractor_application_id && (
                  <Link className="font-semibold text-emerald-700 underline" href="/contractor-applications">Open contractor application</Link>
                )}
                {(selected.contact_submission_id || selected.gov_submission_id ||
                  selected.realestate_submission_id) && (
                  <span className="text-slate-600">Linked form submission</span>
                )}
                {selected.crm_contact_id && (
                  <Link className="font-semibold text-emerald-700 underline" href="/crm">Open in CRM</Link>
                )}
              </p>
            )}
            <div className="mt-5">
              <label htmlFor="inbox-reply" className="block text-sm font-semibold text-[#0a1f44]">
                Reply (sent by email and saved to this record)
              </label>
              <textarea id="inbox-reply" className={`${input} mt-2 w-full`} rows={4}
                value={reply} onChange={(e) => setReply(e.target.value)}
                placeholder={`Write a reply to ${selected.name}…`} />
              <button type="button" className={`${btnPrimary} mt-2 min-h-11`}
                disabled={replyBusy || !reply.trim()} onClick={sendReply}>
                {replyBusy ? "Sending…" : "Send reply"}
              </button>
            </div>
            <div className="mt-5 flex flex-wrap gap-2">
              {selected.status !== "replied" && (
                <button className={btnGhost} onClick={() => setStatus(selected, "replied")}>Mark replied</button>
              )}
              {selected.status !== "archived" && (
                <button className={btnGhost} onClick={() => setStatus(selected, "archived")}>Archive</button>
              )}
              {!selected.crm_contact_id && (
                <button className={btnGhost} onClick={() => addToCrm(selected)}>Add to CRM as lead</button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
