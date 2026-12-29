"use client";

// Notifications: managers see recent inbox_messages (mark read);
// everyone sees their own invitation / application statuses.
// RLS decides what actually comes back — a blocked source is
// simply omitted, never an error page.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  supabase, useProfile, btnGhost, card, PageHeader, Badge, Empty, fmtDate,
} from "@/app/components/backoffice/shared";

type Msg = {
  id: string; name: string; company: string | null; email: string;
  service: string | null; subject: string | null; message: string;
  status: string; created_at: string;
};
type OwnItem = {
  id: string; title: string; detail: string; status: string; when: string | null;
};

function inviteStatus(r: {
  accepted_at: string | null; revoked_at: string | null; expires_at: string | null;
}) {
  if (r.revoked_at) return "revoked";
  if (r.accepted_at) return "accepted";
  if (!r.expires_at || new Date(r.expires_at).getTime() <= Date.now()) return "expired"; // null expiry = expired
  return "pending";
}

export default function NotificationsPage() {
  const { profile, loading } = useProfile();
  const [messages, setMessages] = useState<Msg[]>([]);
  const [own, setOwn] = useState<OwnItem[]>([]);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    if (!profile) return;
    const items: OwnItem[] = [];

    if (profile.isManager) {
      const { data, error: err } = await supabase
        .from("inbox_messages")
        .select("id,name,company,email,service,subject,message,status,created_at")
        .order("created_at", { ascending: false })
        .limit(50);
      if (err) setError(err.message);
      else setMessages(data ?? []);
    }

    // Own invitations (by email; RLS may return none for non-managers).
    if (profile.email) {
      const { data } = await supabase
        .from("invitations")
        .select("id,role,created_at,expires_at,accepted_at,revoked_at")
        .ilike("email", profile.email)
        .order("created_at", { ascending: false })
        .limit(20);
      for (const r of data ?? []) {
        items.push({
          id: `inv-${r.id}`,
          title: `Invitation — ${r.role}`,
          detail: "Organization invitation sent to your email",
          status: inviteStatus(r),
          when: r.created_at,
        });
      }
    }

    // Own membership (join) applications.
    const { data: memberships } = await supabase
      .from("membership_requests")
      .select("id,status,requested_at")
      .eq("user_id", profile.id)
      .order("requested_at", { ascending: false })
      .limit(20);
    for (const r of memberships ?? []) {
      items.push({
        id: `mem-${r.id}`,
        title: "Membership application",
        detail: "Request to join an organization",
        status: r.status ?? "pending",
        when: r.requested_at,
      });
    }

    // Own contractor application, if that table exists in this project.
    if (profile.email) {
      const { data, error: appErr } = await supabase
        .from("contractor_applications")
        .select("*")
        .ilike("email", profile.email)
        .order("created_at", { ascending: false })
        .limit(5);
      if (!appErr) {
        for (const r of (data ?? []) as Record<string, unknown>[]) {
          items.push({
            id: `app-${String(r.id)}`,
            title: "Contractor application",
            detail: String(r.company ?? r.company_name ?? r.trade ?? "Application on file"),
            status: String(r.status ?? "submitted"),
            when: (r.created_at as string | null) ?? null,
          });
        }
      }
    }

    items.sort((a, b) => String(b.when ?? "").localeCompare(String(a.when ?? "")));
    setOwn(items);
    setLoaded(true);
  }, [profile]);

  useEffect(() => {
    if (profile) load();
  }, [profile, load]);

  async function markRead(m: Msg) {
    const { error: err } = await supabase
      .from("inbox_messages").update({ status: "read" }).eq("id", m.id);
    if (err) { setError(err.message); return; }
    setMessages((prev) => prev.map((x) => (x.id === m.id ? { ...x, status: "read" } : x)));
  }

  async function markAllRead() {
    const unread = messages.filter((m) => m.status === "unread");
    if (!unread.length) return;
    const { error: err } = await supabase
      .from("inbox_messages").update({ status: "read" })
      .in("id", unread.map((m) => m.id));
    if (err) { setError(err.message); return; }
    setMessages((prev) =>
      prev.map((x) => (x.status === "unread" ? { ...x, status: "read" } : x))
    );
  }

  if (loading || !loaded) return <p className="p-8 text-slate-500">Loading…</p>;

  const unreadCount = messages.filter((m) => m.status === "unread").length;

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Notifications" sub="Recent messages and the status of your invitations and applications." />
      {error && (
        <p role="alert" className="mb-4 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </p>
      )}

      {profile?.isManager && (
        <section aria-labelledby="notif-inbox" className={`${card} mb-6 p-0`}>
          <div className="flex flex-wrap items-center gap-3 px-5 pt-5">
            <h2 id="notif-inbox" className="text-lg font-bold text-[#0a1f44]">
              Inbox messages{unreadCount ? ` (${unreadCount} unread)` : ""}
            </h2>
            {unreadCount > 0 && (
              <button type="button" onClick={markAllRead} className={`${btnGhost} ml-auto min-h-11`}>
                Mark all read
              </button>
            )}
            <Link href="/inbox" className="text-sm font-semibold text-emerald-700 underline">
              Open inbox
            </Link>
          </div>
          {messages.length === 0 ? (
            <Empty text="No inbox messages yet." />
          ) : (
            <ul className="mt-3 divide-y">
              {messages.map((m) => (
                <li
                  key={m.id}
                  className={`px-5 py-4 ${m.status === "unread" ? "border-l-4 border-l-emerald-600" : ""}`}
                >
                  <span className="flex flex-wrap items-center gap-2">
                    <span className={m.status === "unread" ? "font-bold text-[#0a1f44]" : "font-semibold text-[#0a1f44]"}>
                      {m.name}
                    </span>
                    <Badge text={m.status} />
                    <span className="ml-auto text-xs text-slate-500">{fmtDate(m.created_at)}</span>
                  </span>
                  <span className="block truncate text-sm text-slate-500">
                    {[m.company, m.service ?? m.subject, m.email].filter(Boolean).join(" · ")}
                  </span>
                  <span className="block truncate text-sm text-slate-600">{m.message}</span>
                  {m.status === "unread" && (
                    <button type="button" onClick={() => markRead(m)} className={`${btnGhost} mt-2 min-h-11`}>
                      Mark read
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section aria-labelledby="notif-own" className={`${card} p-0`}>
        <h2 id="notif-own" className="px-5 pt-5 text-lg font-bold text-[#0a1f44]">
          Your invitations &amp; applications
        </h2>
        {own.length === 0 ? (
          <Empty text="Nothing here yet. Invitations and application updates will appear here." />
        ) : (
          <ul className="mt-3 divide-y">
            {own.map((item) => (
              <li key={item.id} className="px-5 py-4">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-[#0a1f44]">{item.title}</span>
                  <Badge text={item.status} />
                  <span className="ml-auto text-xs text-slate-500">{fmtDate(item.when)}</span>
                </span>
                <span className="block text-sm text-slate-500">{item.detail}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
