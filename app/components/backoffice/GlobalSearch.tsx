"use client";
// Global search: tracking reference / name / email / subject across
// inbox messages, service requests and contracts. STAFF ONLY
// (owner/admin/manager/member): it surfaces inbox content, so a
// contractor/client/auditor/viewer must never get it (0037 contractor
// isolation). ClientShell only mounts it for staff; the role check
// below is defense-in-depth if it is ever reused elsewhere. RLS
// scopes every query for the staff who do see it.
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { supabase } from "./shared";

type Hit = { kind: string; label: string; sub: string; href: string };
const clean = (q: string) => q.replace(/[%_,()]/g, " ").trim();

export default function GlobalSearch() {
  const [staff, setStaff] = useState(false);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data } = await supabase.auth.getUser();
      if (!data.user) return;
      const [{ data: profile }, { data: pa }, { data: aa }, { data: au }] =
        await Promise.all([
          supabase.from("profiles").select("role").eq("id", data.user.id).maybeSingle(),
          supabase.from("platform_admins").select("user_id").eq("user_id", data.user.id).maybeSingle(),
          supabase.from("app_admins").select("user_id").eq("user_id", data.user.id).maybeSingle(),
          supabase.from("admin_users").select("user_id").eq("user_id", data.user.id).limit(1).maybeSingle(),
        ]);
      if (!cancelled && (pa || aa || au ||
          ["owner", "admin", "super_admin", "manager", "member"].includes(profile?.role ?? ""))) {
        setStaff(true);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!staff) return;
    const term = clean(q);
    if (timer.current) clearTimeout(timer.current);
    if (term.length < 2) { setHits([]); return; }
    timer.current = setTimeout(async () => {
      const like = `%${term}%`;
      const [inbox, reqs, contracts] = await Promise.all([
        supabase.from("inbox_messages").select("id,name,email,subject,service,message")
          .or(`name.ilike.${like},email.ilike.${like},subject.ilike.${like},message.ilike.${like}`).limit(5),
        supabase.from("service_requests_visible").select("id,tracking_id,title,status")
          .or(`tracking_id.ilike.${like},title.ilike.${like}`).limit(5),
        supabase.from("contracts_visible").select("id,contract_number,tracking_id,title,status")
          .or(`contract_number.ilike.${like},tracking_id.ilike.${like},title.ilike.${like}`).limit(5),
      ]);
      const out: Hit[] = [];
      for (const m of inbox.data ?? []) out.push({
        kind: "Inbox", label: m.subject || m.service || m.name,
        sub: `${m.name} · ${m.email}${m.message?.match(/REQ-[A-Z0-9-]+/i) ? ` · ${m.message.match(/REQ-[A-Z0-9-]+/i)![0].toUpperCase()}` : ""}`,
        href: `/inbox?q=${encodeURIComponent(term)}`,
      });
      for (const r of reqs.data ?? []) out.push({
        kind: "Request", label: r.title || r.tracking_id, sub: `${r.tracking_id} · ${r.status}`,
        href: `/requests?q=${encodeURIComponent(r.tracking_id)}`,
      });
      for (const c of contracts.data ?? []) out.push({
        kind: "Contract", label: c.title || c.contract_number,
        sub: `${c.contract_number || ""} ${c.tracking_id || ""} · ${c.status}`,
        href: `/contracts/${c.id}`,
      });
      setHits(out); setOpen(true);
    }, 300);
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [q, staff]);

  if (!staff) return null;

  return (
    <div className="relative px-6 pb-2">
      <label htmlFor="global-search" className="sr-only">Search tracking reference, name, email or subject</label>
      <input id="global-search" type="search" value={q} autoComplete="off"
        onChange={(e) => setQ(e.target.value)} onFocus={() => hits.length && setOpen(true)}
        placeholder="Search REQ-…, name, email…"
        className="min-h-11 w-full rounded-lg border border-white/30 bg-white/10 px-3 text-sm text-white placeholder:text-slate-300 focus:outline-none focus:ring-2 focus:ring-emerald-400" />
      {open && q.trim().length >= 2 && (
        <div className="absolute inset-x-6 top-full z-50 max-h-80 overflow-y-auto rounded-lg bg-white text-slate-800 shadow-2xl">
          {hits.length === 0 ? <p className="px-4 py-3 text-sm">No matches.</p> :
            hits.map((h, i) => (
              <Link key={i} href={h.href} onClick={() => { setOpen(false); setQ(""); }}
                className="block border-b px-4 py-3 text-sm last:border-0 hover:bg-emerald-50">
                <span className="mr-2 rounded bg-emerald-100 px-1.5 py-0.5 text-xs font-bold text-emerald-800">{h.kind}</span>
                <span className="font-semibold">{h.label}</span>
                <span className="block break-words text-xs text-slate-500">{h.sub}</span>
              </Link>
            ))}
        </div>
      )}
    </div>
  );
}
