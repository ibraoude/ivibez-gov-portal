"use client";

// Notifications: the notifications table (status emails, signed-link
// client actions, membership/progress alerts mirror here), managers
// also see recent inbox_messages, and everyone sees their own
// invitation / application statuses.
// RLS decides what actually comes back — a blocked source is
// simply omitted, never an error page.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  supabase, useProfile, btnGhost, card, PageHeader, Badge, Empty, fmtDate,
} from "@/app/components/backoffice/shared";
import { clientNotificationAllowed, contractorNotificationAllowed } from "@/lib/permissions/roles";
import PushNotificationsCard from "@/app/components/pwa/PushNotificationsCard";

type Msg = {
  id: string; name: string; company: string | null; email: string;
  service: string | null; subject: string | null; message: string;
  status: string; created_at: string;
};
type Notif = {
  id: string; title: string; body: string | null; link: string | null;
  is_read: boolean; created_at: string | null;
  type?: string | null; related_type?: string | null; related_id?: string | null;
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
  const [notifs, setNotifs] = useState<Notif[]>([]);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!profile) return;
    const items: OwnItem[] = [];

    // Own in-app notifications (RLS: recipient only).
    {
      let rows: Notif[] = [];
      const full = await supabase
        .from("notifications")
        .select("id,title,body,link,is_read,created_at,type,related_type,related_id")
        .eq("user_id", profile.id)
        .order("created_at", { ascending: false })
        .limit(100);
      if (!full.error) rows = (full.data ?? []) as Notif[];
      else {
        // Pre-0029 database: no type/related columns yet.
        const { data } = await supabase
          .from("notifications")
          .select("id,title,body,link,is_read,created_at")
          .eq("user_id", profile.id)
          .order("created_at", { ascending: false })
          .limit(100);
        rows = (data ?? []) as Notif[];
      }
      // Contractor isolation (0037): old proposal/invoice/quote/
      // request/inbox notifications must not surface for a contractor
      // login (vendor role, or a roster row linked to this login /
      // email), even if they were created before the filter existed.
      const staff = ["owner", "admin", "super_admin", "manager", "member"].includes(profile.role ?? "");
      let isContractor = profile.role === "vendor" || profile.role === "contractor";
      if (!staff && !isContractor) {
        try {
          const { data: linked } = await supabase.from("contractors")
            .select("id").eq("profile_id", profile.id).limit(1);
          isContractor = Boolean(linked?.length);
          if (!isContractor && profile.email) {
            const { data: byEmail } = await supabase.from("contractors")
              .select("id").ilike("email", profile.email.replace(/[%_\\]/g, "\\$&")).limit(1);
            isContractor = Boolean(byEmail?.length);
          }
        } catch { /* pre-0016 */ }
      }
      if (!staff && !isContractor && profile.role === "client") {
        // Client isolation (mirror): old contractor/staff
        // notifications must not surface for a client login.
        rows = rows
          .filter((n) => clientNotificationAllowed({
            relatedType: n.related_type, type: n.type, link: n.link,
            title: n.title, body: n.body,
          }))
          .map((n) => {
            const link = (n.link ?? "").toLowerCase();
            if (/^\/(contracts|quotes)(\/|$|\?|#)/.test(link)) return { ...n, link: "/client" };
            if (/^\/invoices(\/|$|\?|#)/.test(link)) return { ...n, link: "/client/invoices" };
            return n;
          });
      }
      if (isContractor) {
        rows = rows
          .filter((n) => contractorNotificationAllowed({
            relatedType: n.related_type, type: n.type, link: n.link,
            title: n.title, body: n.body,
          }))
          .map((n) => {
            const link = (n.link ?? "").toLowerCase();
            if (n.related_type === "contract" && n.related_id &&
                (link.startsWith("/contracts/") || link === "/client" || link.startsWith("/client/"))) {
              return { ...n, link: `/vendor/contracts/${n.related_id}` };
            }
            return n;
          });
      }
      setNotifs(rows);
    }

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
        .ilike("email", profile.email.replace(/[%_\\]/g, "\\$&"))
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
        .ilike("email", profile.email.replace(/[%_\\]/g, "\\$&"))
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
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (profile) load();
  }, [profile, load]);

  async function markNotifRead(n: Notif) {
    const { error: err } = await supabase
      .from("notifications").update({ is_read: true }).eq("id", n.id);
    if (err) { setError(err.message); return; }
    setNotifs((prev) => prev.map((x) => (x.id === n.id ? { ...x, is_read: true } : x)));
  }

  async function markAllNotifsRead() {
    const unread = notifs.filter((n) => !n.is_read);
    if (!unread.length) return;
    const { error: err } = await supabase
      .from("notifications").update({ is_read: true })
      .in("id", unread.map((n) => n.id));
    if (err) { setError(err.message); return; }
    setNotifs((prev) => prev.map((x) => ({ ...x, is_read: true })));
  }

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
  const unreadNotifs = notifs.filter((n) => !n.is_read).length;

  return (
    <div className="w-full min-w-0">
      <PageHeader title="Notifications" sub="Recent messages and the status of your invitations and applications." />
      <PushNotificationsCard />
      {error && (
        <p role="alert" className="mb-4 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </p>
      )}

      <section aria-labelledby="notif-list" className={`${card} mb-6 p-0`}>
        <div className="flex flex-wrap items-center gap-3 px-5 pt-5">
          <h2 id="notif-list" className="text-lg font-bold text-[#0a1f44]">
            Your notifications{unreadNotifs ? ` (${unreadNotifs} unread)` : ""}
          </h2>
          {unreadNotifs > 0 && (
            <button type="button" onClick={markAllNotifsRead} className={`${btnGhost} ml-auto min-h-11`}>
              Mark all read
            </button>
          )}
        </div>
        {notifs.length === 0 ? (
          <Empty text="No notifications yet. Updates about your work will appear here." />
        ) : (
          <ul className="mt-3 divide-y">
            {notifs.map((n) => (
              <li key={n.id} className={`px-5 py-4 ${n.is_read ? "" : "border-l-4 border-l-emerald-600"}`}>
                <span className="flex flex-wrap items-center gap-2">
                  {n.link ? (
                    <Link href={n.link} onClick={() => { if (!n.is_read) markNotifRead(n); }}
                      className={`${n.is_read ? "font-semibold" : "font-bold"} text-[#0a1f44] underline`}>
                      {n.title}
                    </Link>
                  ) : (
                    <span className={`${n.is_read ? "font-semibold" : "font-bold"} text-[#0a1f44]`}>{n.title}</span>
                  )}
                  {!n.is_read && <Badge text="unread" />}
                  <span className="ml-auto text-xs text-slate-500">{fmtDate(n.created_at)}</span>
                </span>
                {n.body && <span className="block text-sm text-slate-600">{n.body}</span>}
                {!n.is_read && (
                  <button type="button" onClick={() => markNotifRead(n)} className={`${btnGhost} mt-2 min-h-11`}>
                    Mark read
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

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
              {messages.map((m) => {
                const open = openId === m.id;
                return (
                <li key={m.id} className={m.status === "unread" ? "border-l-4 border-l-emerald-600" : ""}>
                  <div onClick={() => setOpenId(open ? null : m.id)}
                    className={`cursor-pointer px-5 py-4 hover:bg-emerald-50/50 ${open ? "bg-emerald-50" : ""}`}>
                    <span className="flex flex-wrap items-center gap-2">
                      <button type="button"
                        onClick={(e) => { e.stopPropagation(); setOpenId(open ? null : m.id); }}
                        aria-expanded={open}
                        aria-label={`Open notification from ${m.name}`}
                        className={`min-h-6 text-left hover:underline ${m.status === "unread" ? "font-bold text-[#0a1f44]" : "font-semibold text-[#0a1f44]"}`}>
                        {m.name}
                      </button>
                      <Badge text={m.status} />
                      <span className="ml-auto text-xs text-slate-500">{fmtDate(m.created_at)}</span>
                    </span>
                    <span className="block truncate text-sm text-slate-500">
                      {[m.company, m.service ?? m.subject, m.email].filter(Boolean).join(" · ")}
                    </span>
                    {!open && <span className="block truncate text-sm text-slate-600">{m.message}</span>}
                  </div>
                  {open && (
                    <div className="border-t border-slate-100 bg-slate-50 px-5 py-3">
                      <p className="whitespace-pre-wrap break-words text-sm text-slate-700">{m.message}</p>
                      <p className="mt-3 flex flex-wrap gap-2">
                        {m.status === "unread" && (
                          <button type="button" onClick={() => markRead(m)} className={`${btnGhost} min-h-11`}>
                            Mark read
                          </button>
                        )}
                        <Link href="/inbox" className={`${btnGhost} inline-flex min-h-11 items-center`}>
                          Open in inbox
                        </Link>
                      </p>
                    </div>
                  )}
                </li>
                );
              })}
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
            {own.map((item) => {
              const open = openId === item.id;
              return (
              <li key={item.id}>
                <div onClick={() => setOpenId(open ? null : item.id)}
                  className={`cursor-pointer px-5 py-4 hover:bg-emerald-50/50 ${open ? "bg-emerald-50" : ""}`}>
                  <span className="flex flex-wrap items-center gap-2">
                    <button type="button"
                      onClick={(e) => { e.stopPropagation(); setOpenId(open ? null : item.id); }}
                      aria-expanded={open}
                      aria-label={`Open ${item.title}`}
                      className="min-h-6 text-left font-semibold text-[#0a1f44] hover:underline">
                      {item.title}
                    </button>
                    <Badge text={item.status} />
                    <span className="ml-auto text-xs text-slate-500">{fmtDate(item.when)}</span>
                  </span>
                  <span className="block text-sm text-slate-500">{item.detail}</span>
                </div>
                {open && (
                  <div className="border-t border-slate-100 bg-slate-50 px-5 py-3 text-sm text-slate-600">
                    {item.detail} — status: {item.status}
                    {item.when ? `, ${fmtDate(item.when)}` : ""}.
                  </div>
                )}
              </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
