// app/(protected)/dashboard/DashboardClient.tsx
// iVIbeZ ONE dashboard — recreated Dec 29, 2026. Relevant operations only:
// money in, quotes, profit, contract progress, requests/inbox, proposals due,
// contractor compliance/payouts, timesheets, scope changes, recent activity.
// Role visibility: admin all · manager assigned (RLS/views scope rows) ·
// employee no dollars/counts (money tables are not even fetched) ·
// client/contractor get portal shortcuts. Every query is guarded: a missing
// table/view (migration not run yet) blanks only its own card.
"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle, Briefcase, CalendarClock, ClipboardList, DollarSign,
  FileText, Inbox, Receipt, ShieldCheck, TrendingUp, Users, Wallet,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import OrganizationOnboarding from "@/app/components/OrganizationOnboarding";
import { greetingFirstName, type NameLike } from "@/lib/display-name";
import { useProfile } from "@/app/components/backoffice/shared";
import PostWinCounts from "@/app/components/contracts/PostWinCounts";

const supabase = createClient();
const DAY = 864e5;
const money = (v: number) =>
  new Intl.NumberFormat(undefined, {
    style: "currency", currency: "USD",
    notation: Math.abs(v) >= 100000 ? "compact" : "standard",
    maximumFractionDigits: Math.abs(v) >= 100000 ? 1 : 0,
  }).format(v);
const day = (v?: string | null) =>
  v ? new Date(v.length <= 10 ? `${v}T12:00:00` : v).toLocaleDateString() : "—";
const ago = (v?: string | null) => {
  if (!v) return "";
  const s = Math.max(0, (Date.now() - new Date(v).getTime()) / 1000);
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
};

type Mode = "admin" | "manager" | "employee" | "client" | "contractor";
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

type Data = {
  payments: Row[] | null; invoices: Row[] | null; quotes: Row[] | null;
  profit: Row[] | null; contracts: Row[] | null; requests: Row[] | null;
  inboxUnread: number | null; inboxRecent: Row[] | null;
  proposals: Row[] | null; compliance: Row[] | null;
  assignments: Row[] | null; contractPayments: Row[] | null; timesheetsPending: number | null;
  scopePending: Row[] | null; notifications: Row[] | null;
  tasks: Row[] | null; myTimesheetDrafts: number | null;
  myExpensesOpen: number | null; sellerLeads: Row[] | null;
};

export default function DashboardClient({ user }: { user: any; initialContracts?: unknown }) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const { profile, loading: profileLoading } = useProfile();
  const [hasOrg, setHasOrg] = useState<boolean | null>(null);
  const [profileName, setProfileName] = useState<NameLike>(null);
  const [data, setData] = useState<Data | null>(null);
  const [unavailable, setUnavailable] = useState<string[]>([]);

  const role = profile?.role ?? null;
  const mode: Mode =
    role === "client" ? "client"
    : role === "vendor" ? "contractor"
    : !profile || !profile.canSeeValues ? "employee"
    : profile.isManagerOnly ? "manager" : "admin";
  const staff = mode === "admin" || mode === "manager";
  const orgId = profile?.org_id ?? null;
  const userId = user?.id ?? profile?.id ?? null;

  useEffect(() => {
    if (!user?.id) { setHasOrg(false); return; }
    supabase.from("profiles")
      .select("org_id, first_name, last_name, full_name, email")
      .eq("id", user.id).maybeSingle()
      .then(({ data: p, error }) => {
        if (error) { setHasOrg(false); return; }
        setProfileName(p ?? null);
        // Client/contractor accounts may have no org row — never trap
        // them in org onboarding; only staff need an organization.
        setHasOrg(Boolean(p?.org_id) || role === "client" || role === "vendor");
      });
  }, [user, role]);

  useEffect(() => {
    if (profileLoading || hasOrg !== true) return;
    let cancelled = false;
    const missing: string[] = [];
    setData(null);
    async function safe<T>(name: string, run: () => PromiseLike<{ data: T | null; error: unknown; count?: number | null }>, pick: (r: { data: T | null; count?: number | null }) => any): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
      try { const r = await run(); if (r.error) throw r.error; return pick(r); }
      catch { missing.push(name); return null; }
    }
    const rows = (name: string, table: string, cols: string, tweak?: (q: any) => any) => // eslint-disable-line @typescript-eslint/no-explicit-any
      safe(name, () => { let q: any = supabase.from(table).select(cols).limit(500); if (tweak) q = tweak(q); return q; }, (r) => r.data); // eslint-disable-line @typescript-eslint/no-explicit-any
    const count = (name: string, table: string, tweak?: (q: any) => any) => // eslint-disable-line @typescript-eslint/no-explicit-any
      safe(name, () => { let q: any = supabase.from(table).select("id", { count: "exact", head: true }); if (tweak) q = tweak(q); return q; }, (r) => r.count ?? 0); // eslint-disable-line @typescript-eslint/no-explicit-any
    const org = (q: any) => (orgId ? q.eq("org_id", orgId) : q); // eslint-disable-line @typescript-eslint/no-explicit-any
    const skip = Promise.resolve(null);

    (async () => {
      const [payments, invoices, quotes, profit, contracts, requests,
        inboxUnread, inboxRecent, proposals, compliance, assignments, contractPayments,
        timesheetsPending, scopePending, notifications, tasks,
        myTimesheetDrafts, myExpensesOpen, sellerLeads] = await Promise.all([
        // Money tables: staff only. Employees never fetch them.
        staff ? rows("Payments", "invoice_payments",
          "amount_cents,status,paid_at,created_at,invoice_id",
          (q) => org(q).order("created_at", { ascending: false })) : skip,
        staff ? rows("Invoices", "invoices",
          "id,invoice_number,billing_name,status,balance_due_cents,total_cents,due_date,created_at",
          (q) => org(q).order("created_at", { ascending: false })) : skip,
        staff ? rows("Quotes", "client_quotes",
          "id,quote_number,client_name,title,amount,status,valid_until,service_request_id,contract_id,created_at",
          (q) => org(q).order("created_at", { ascending: false })) : skip,
        staff ? rows("Profit", "contract_profitability",
          "contract_id,expected_profit,actual_profit,revenue_amount,status",
          (q) => org(q)) : skip,
        rows("Contracts", "contracts_visible",
          "id,contract_number,title,status,progress_percentage,final_amount,agreed_payout_amount,entity_name,period_end,created_at,last_updated",
          (q) => q.order("last_updated", { ascending: false, nullsFirst: false })),
        rows("Service requests", "service_requests_visible",
          "id,tracking_id,title,status,assigned_to,created_at",
          (q) => q.order("created_at", { ascending: false })),
        staff ? count("Inbox", "inbox_messages", (q) => {
          q = q.eq("status", "unread");
          return orgId ? q.or(`org_id.eq.${orgId},org_id.is.null`) : q;
        }) : skip,
        staff ? rows("Inbox", "inbox_messages",
          "id,name,subject,service,status,created_at",
          (q) => { q = q.order("created_at", { ascending: false }).limit(5);
            return orgId ? q.or(`org_id.eq.${orgId},org_id.is.null`) : q; }) : skip,
        staff ? rows("Proposals", "proposals_visible",
          "id,title,agency,status,estimated_value,due_at",
          (q) => q.order("due_at", { ascending: true, nullsFirst: false })) : skip,
        staff ? rows("Contractor compliance", "contractor_compliance",
          "contractor_id,company_name,status,is_compliant,insurance_state,license_state,w9_on_file,agreement_signed",
          (q) => org(q)) : skip,
        staff ? rows("Contractor payouts", "contractor_assignments",
          "id,contractor_id,contract_id,amount,payout_amount,payout_status,status",
          (q) => q.neq("status", "cancelled")) : skip,
        staff ? rows("Contractor payouts", "contract_payments",
          "id,contract_id,amount,payment_status",
          (q) => q.neq("payment_status", "paid")) : skip,
        staff ? count("Timesheets", "timesheets",
          (q) => { q = q.eq("status", "submitted");
            return userId ? q.neq("profile_id", userId) : q; }) : skip,
        staff ? rows("Scope changes", "contract_scope_changes",
          "id,contract_id,title,price_impact,requested_by_name,created_at",
          (q) => org(q).eq("status", "pending").order("created_at", { ascending: true })) : skip,
        userId ? rows("Notifications", "notifications",
          "id,title,body,link,is_read,created_at",
          (q) => q.eq("user_id", userId).order("created_at", { ascending: false }).limit(8)) : skip,
        userId ? rows("Tasks", "crm_tasks", "id,title,due_date,priority,status",
          (q) => org(q).eq("status", "open")
            .eq("assigned_to", userId)
            .order("due_date", { ascending: true, nullsFirst: false }).limit(8)) : skip,
        mode === "employee" && userId ? count("Timesheet", "timesheets",
          (q) => q.eq("profile_id", userId).eq("status", "draft")) : skip,
        mode === "employee" && userId ? count("Expenses", "expenses",
          (q) => q.eq("profile_id", userId).in("status", ["draft", "submitted"])) : skip,
        staff ? rows("Seller leads", "seller_leads_visible",
          "id,first_name,last_name,property_address,city,state,asking_price,sell_timeline,created_at",
          (q) => q.order("created_at", { ascending: false }).limit(6)) : skip,
      ]);
      if (cancelled) return;
      setUnavailable([...new Set(missing)]);
      setData({ payments, invoices, quotes, profit, contracts, requests,
        inboxUnread, inboxRecent, proposals, compliance, assignments, contractPayments,
        timesheetsPending, scopePending, notifications, tasks,
        myTimesheetDrafts, myExpensesOpen, sellerLeads });
    })();
    return () => { cancelled = true; };
  }, [profileLoading, hasOrg, mode, staff, orgId, userId]);

  const m = useMemo(() => {
    if (!data) return null;
    const now = Date.now();
    const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
    const pays = (data.payments ?? []).filter((p) => p.status === "succeeded" || p.status === "refunded");
    const signed = (p: Row) => (p.status === "refunded" ? -1 : 1) * Number(p.amount_cents ?? 0) / 100;
    const revenueAll = pays.reduce((s, p) => s + signed(p), 0);
    const revenueMonth = pays
      .filter((p) => new Date(p.paid_at ?? p.created_at) >= monthStart)
      .reduce((s, p) => s + signed(p), 0);
    const openInvoices = (data.invoices ?? []).filter((i) =>
      ["sent", "viewed", "partially_paid", "overdue"].includes(i.status));
    const outstanding = openInvoices.reduce((s, i) => s + Number(i.balance_due_cents ?? 0) / 100, 0);
    const overdueInvoices = openInvoices.filter((i) =>
      i.status === "overdue" || (i.due_date && new Date(i.due_date).getTime() < now));
    const quotes = data.quotes ?? [];
    const quoteSent = quotes.filter((q) => q.status === "sent");
    const quoteApproved = quotes.filter((q) => ["approved", "converted"].includes(q.status));
    const profitRows = (data.profit ?? []).filter((p) => !["cancelled", "void"].includes(p.status ?? ""));
    const expectedProfit = profitRows.reduce((s, p) => s + Number(p.expected_profit ?? 0), 0);
    const actualProfit = profitRows.reduce((s, p) => s + Number(p.actual_profit ?? 0), 0);
    const contracts = data.contracts ?? [];
    const activeContracts = contracts.filter((c) => ["active", "awarded", "in_progress"].includes((c.status ?? "").toLowerCase()));
    const avgProgress = activeContracts.length
      ? Math.round(activeContracts.reduce((s, c) => s + Number(c.progress_percentage ?? 0), 0) / activeContracts.length) : 0;
    const requests = data.requests ?? [];
    const newRequests = requests.filter((r) => ["new", "pending", "submitted"].includes((r.status ?? "").toLowerCase()));
    const proposals = data.proposals ?? [];
    const proposalsDue = proposals.filter((p) => ["draft", "in_review"].includes(p.status) &&
      p.due_at && new Date(p.due_at).getTime() <= now + 14 * DAY);
    const compliance = (data.compliance ?? []).filter((c) => c.status === "active" || c.status === "onboarding");
    const nonCompliant = compliance.filter((c) => !c.is_compliant ||
      ["expired", "expiring_30d"].includes(c.insurance_state) ||
      ["expired", "expiring_30d"].includes(c.license_state));
    const paidContractIds = new Set((data.contractPayments ?? []).map((p) => p.contract_id));
    const payoutsOwed =
      (data.assignments ?? [])
        .filter((a) => ["unpaid", "pending"].includes(a.payout_status) &&
          !(a.contract_id && paidContractIds.has(a.contract_id)))
        .reduce((s, a) => s + Number(a.payout_amount ?? a.amount ?? 0), 0) +
      (data.contractPayments ?? [])
        .reduce((s, p) => s + Number(p.amount ?? 0), 0);
    return { revenueAll, revenueMonth, openInvoices, outstanding, overdueInvoices,
      quotes, quoteSent, quoteApproved, expectedProfit, actualProfit, contracts,
      activeContracts, avgProgress, requests, newRequests, proposals, proposalsDue,
      compliance, nonCompliant, payoutsOwed };
  }, [data]);

  if (hasOrg === null || profileLoading) {
    return <div className="p-6 text-sm text-slate-500" aria-busy="true">Loading dashboard…</div>;
  }
  if (!hasOrg) return <OrganizationOnboarding user={user} />;

  const first = greetingFirstName(profileName ?? profile, "there");
  const scopeLabel = mode === "manager" ? "Your assigned work" : mode === "admin" ? "Whole organization" : "Your work";

  return (
    <main className="w-full min-w-0 space-y-6 p-4 sm:p-6">
      <header className="rounded-2xl bg-[#0a1f44] px-6 py-6 text-white">
        <p className="text-sm text-emerald-300">{scopeLabel}</p>
        <h1 className="mt-1 text-2xl font-bold sm:text-3xl">Welcome back, {first}</h1>
        <p className="mt-1 text-sm text-slate-300">
          {mode === "client" ? "Your requests, contracts and invoices in one place."
            : mode === "contractor" ? "Your contracts, documents and payouts in one place."
            : mode === "employee" ? "Your assigned contracts, requests and timesheet."
            : "Money, quotes, profit and work that needs attention — today."}
        </p>
        {staff && (
          <div className="mt-4 flex flex-wrap gap-2">
            {[["New quote", "/quotes"], ["Invoices", "/invoices"], ["Contracts", "/contracts"],
              ["Requests", "/requests"], ["Reports", "/reports"]].map(([label, href]) => (
              <Link key={href} href={href}
                className="rounded-lg bg-white/10 px-3 py-2 text-sm font-medium hover:bg-white/20 focus:outline-none focus:ring-2 focus:ring-emerald-400">
                {label}
              </Link>
            ))}
          </div>
        )}
      </header>

      {unavailable.length > 0 && (
        <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Some sections could not load yet ({unavailable.join(", ")}). Run the latest
          migrations in this database, then refresh. Everything else is live.
        </p>
      )}

      {!data || !m ? (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4" aria-busy="true" aria-label="Loading dashboard">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="animate-pulse rounded-xl border border-slate-200 bg-white p-5">
              <div className="h-4 w-24 rounded bg-slate-200" />
              <div className="mt-3 h-8 w-20 rounded bg-slate-200" />
            </div>
          ))}
        </div>
      ) : mode === "client" || mode === "contractor" ? (
        <PortalHome mode={mode} data={data} m={m} />
      ) : mode === "employee" ? (
        <EmployeeHome data={data} m={m} />
      ) : (
        <>
          <section aria-label="Key numbers" className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Kpi icon={<DollarSign />} label="Revenue collected" href="/invoices"
              value={data.payments ? money(m.revenueMonth) : "—"}
              sub={data.payments ? `this month · ${money(m.revenueAll)} all time` : "payments unavailable"} />
            <Kpi icon={<Receipt />} label="Outstanding invoices" href="/invoices"
              value={data.invoices ? money(m.outstanding) : "—"}
              sub={data.invoices ? `${m.openInvoices.length} open · ${m.overdueInvoices.length} overdue` : "invoices unavailable"}
              alert={m.overdueInvoices.length > 0} />
            <Kpi icon={<FileText />} label="Quote pipeline" href="/quotes"
              value={data.quotes ? money(m.quoteSent.reduce((s, q) => s + Number(q.amount ?? 0), 0)) : "—"}
              sub={data.quotes ? `${m.quoteSent.length} sent awaiting decision · ${m.quoteApproved.length} approved` : "quotes unavailable"} />
            <Kpi icon={<TrendingUp />} label="Profit (expected / actual)" href="/reports"
              value={data.profit ? `${money(m.expectedProfit)} / ${money(m.actualProfit)}` : "—"}
              sub="across contracts — detail in Reports" />
            <Kpi icon={<Briefcase />} label="Active contracts" href="/contracts"
              value={String(m.activeContracts.length)}
              sub={`average progress ${m.avgProgress}%`} />
            <Kpi icon={<Inbox />} label="Inbox unread" href="/inbox"
              value={data.inboxUnread == null ? "—" : String(data.inboxUnread)}
              sub={`${m.newRequests.length} new service requests`}
              alert={(data.inboxUnread ?? 0) > 0} />
            <Kpi icon={<CalendarClock />} label="Proposals due ≤14 days" href="/proposals"
              value={String(m.proposalsDue.length)}
              sub={m.proposalsDue[0] ? `next: ${m.proposalsDue[0].title} · ${day(m.proposalsDue[0].due_at)}` : "nothing due soon"}
              alert={m.proposalsDue.some((p) => p.due_at && new Date(p.due_at).getTime() < Date.now())} />
            <Kpi icon={<Wallet />} label="Contractor payouts owed" href="/payments"
              value={data.assignments ? money(m.payoutsOwed) : "—"}
              sub={`${m.nonCompliant.length} contractor${m.nonCompliant.length === 1 ? "" : "s"} need compliance attention`}
              alert={m.nonCompliant.length > 0} />
          </section>

          {/* Post-win counts (0033); renders nothing until those tables exist. */}
          <PostWinCounts canSeeValues />

          <div className="grid gap-6 xl:grid-cols-3">
            <section aria-label="Needs attention" className="rounded-2xl border border-slate-200 bg-white p-5 xl:col-span-1">
              <h2 className="flex items-center gap-2 font-semibold text-[#0a1f44]">
                <AlertTriangle className="h-5 w-5 text-amber-600" aria-hidden /> Needs attention
              </h2>
              <AttentionList data={data} m={m} />
            </section>

            <section aria-label="Quotes" className="rounded-2xl border border-slate-200 bg-white p-5 xl:col-span-1">
              <div className="flex items-center justify-between">
                <h2 className="font-semibold text-[#0a1f44]">Quotes</h2>
                <Link href="/quotes" className="text-sm font-medium text-emerald-700 hover:underline">All quotes →</Link>
              </div>
              <p className="mt-1 text-xs text-slate-500">
                Quotes live on the service request and contract, and in the Quotes list.
              </p>
              {m.quotes.length === 0 ? <Empty text="No quotes yet. Open a service request to create one." />
                : <ul className="mt-3 divide-y divide-slate-100">
                    {m.quotes.slice(0, 6).map((q) => (
                      <li key={q.id}>
                        <Link href={q.contract_id ? `/contracts/${q.contract_id}` : q.service_request_id ? `/requests/${q.service_request_id}` : "/quotes"}
                          className="flex items-center justify-between gap-3 py-2.5 hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-emerald-500 rounded px-1">
                          <span className="min-w-0">
                            <span className="block truncate text-sm font-medium">{q.quote_number ?? "Quote"} · {q.client_name ?? q.title ?? "Client"}</span>
                            <span className="block text-xs text-slate-500">{q.status}{q.valid_until ? ` · valid to ${day(q.valid_until)}` : ""}</span>
                          </span>
                          <span className="shrink-0 text-sm font-semibold">{money(Number(q.amount ?? 0))}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>}
            </section>

            <section aria-label="Recent activity" className="rounded-2xl border border-slate-200 bg-white p-5 xl:col-span-1">
              <h2 className="font-semibold text-[#0a1f44]">Recent activity</h2>
              <ActivityList data={data} />
            </section>
          </div>

          <section id="seller-leads" aria-label="Seller leads" className="rounded-2xl border border-slate-200 bg-white p-5">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold text-[#0a1f44]">Seller leads</h2>
              <Link href="/crm" className="text-sm font-medium text-emerald-700 hover:underline">CRM →</Link>
            </div>
            {!data.sellerLeads?.length ? <Empty text="No seller leads yet." />
              : <ul className="mt-3 grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
                  {data.sellerLeads.map((l) => (
                    <li key={l.id} className="rounded-xl border border-slate-200 p-4">
                      <span className="block truncate text-sm font-semibold">
                        {[l.first_name, l.last_name].filter(Boolean).join(" ") || "Seller"}
                      </span>
                      <span className="mt-1 block truncate text-xs text-slate-500">
                        {[l.property_address, l.city, l.state].filter(Boolean).join(", ")}
                      </span>
                      <span className="mt-1 block text-xs text-slate-500">
                        {l.asking_price != null ? money(Number(l.asking_price)) : "Price not stated"}
                        {l.sell_timeline ? ` · ${l.sell_timeline}` : ""} · {ago(l.created_at)}
                      </span>
                    </li>
                  ))}
                </ul>}
          </section>

          <section aria-label="Contracts progress" className="rounded-2xl border border-slate-200 bg-white p-5">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold text-[#0a1f44]">Contracts progress</h2>
              <Link href="/contracts" className="text-sm font-medium text-emerald-700 hover:underline">All contracts →</Link>
            </div>
            {m.contracts.length === 0 ? <Empty text="No contracts yet." />
              : <ul className="mt-3 grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
                  {m.contracts.slice(0, 9).map((c) => (
                    <li key={c.id}>
                      <Link href={`/contracts/${c.id}`}
                        className="block rounded-xl border border-slate-200 p-4 hover:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500">
                        <span className="flex justify-between gap-2">
                          <span className="min-w-0 truncate text-sm font-semibold">{c.title ?? "Contract"}</span>
                          <span className="shrink-0 text-xs text-slate-500">{c.contract_number ?? ""}</span>
                        </span>
                        <span className="mt-1 block text-xs text-slate-500">
                          {c.entity_name ?? ""} · {c.status}{staff && c.final_amount != null ? ` · ${money(Number(c.final_amount))}` : ""}
                        </span>
                        <span className="mt-3 block h-2 rounded-full bg-slate-100" role="img"
                          aria-label={`${Number(c.progress_percentage ?? 0)} percent complete`}>
                          <span className="block h-2 rounded-full bg-emerald-600"
                            style={{ width: `${Math.min(100, Math.max(0, Number(c.progress_percentage ?? 0)))}%` }} />
                        </span>
                        <span className="mt-1 block text-xs text-slate-500">{Number(c.progress_percentage ?? 0)}% complete</span>
                      </Link>
                    </li>
                  ))}
                </ul>}
          </section>
        </>
      )}
    </main>
  );
}

function Kpi({ icon, label, value, sub, href, alert }: {
  icon: React.ReactNode; label: string; value: string; sub: string; href: string; alert?: boolean;
}) {
  return (
    <Link href={href}
      className={`rounded-2xl border bg-white p-5 hover:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500 ${alert ? "border-amber-300" : "border-slate-200"}`}>
      <span className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
        <span className="text-emerald-700 [&>svg]:h-4 [&>svg]:w-4" aria-hidden>{icon}</span>{label}
      </span>
      <span className="mt-2 block truncate text-2xl font-bold text-[#0a1f44]">{value}</span>
      <span className="mt-1 block text-xs text-slate-500">{sub}</span>
    </Link>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="mt-3 text-sm text-slate-500">{text}</p>;
}

function AttentionList({ data, m }: { data: Data; m: any }) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const items: { text: string; href: string; urgent?: boolean }[] = [];
  for (const i of m.overdueInvoices.slice(0, 3))
    items.push({ text: `Invoice ${i.invoice_number ?? ""} overdue — ${money(Number(i.balance_due_cents ?? 0) / 100)} (${i.billing_name ?? "client"})`, href: "/invoices", urgent: true });
  for (const p of m.proposalsDue.slice(0, 3))
    items.push({ text: `Proposal due ${day(p.due_at)} — ${p.title}`, href: "/proposals", urgent: new Date(p.due_at).getTime() < Date.now() });
  for (const s of (data.scopePending ?? []).slice(0, 3))
    items.push({ text: `Scope change pending: ${s.title} (${money(Number(s.price_impact ?? 0))})`, href: `/contracts/${s.contract_id}` });
  if ((data.timesheetsPending ?? 0) > 0)
    items.push({ text: `${data.timesheetsPending} timesheet${data.timesheetsPending === 1 ? "" : "s"} awaiting approval`, href: "/employees#timesheets" });
  for (const c of m.nonCompliant.slice(0, 3))
    items.push({ text: `${c.company_name ?? "Contractor"}: ${!c.w9_on_file ? "W-9 missing" : !c.agreement_signed ? "agreement unsigned" : c.insurance_state !== "ok" ? `insurance ${c.insurance_state.replace("_", " ")}` : `license ${c.license_state.replace("_", " ")}`}`, href: "/contractors" });
  if ((data.inboxUnread ?? 0) > 0)
    items.push({ text: `${data.inboxUnread} unread inbox message${data.inboxUnread === 1 ? "" : "s"}`, href: "/inbox" });
  if (m.newRequests.length > 0)
    items.push({ text: `${m.newRequests.length} new service request${m.newRequests.length === 1 ? "" : "s"} to triage`, href: "/requests" });
  if (items.length === 0) return <Empty text="All clear — nothing needs attention right now." />;
  return (
    <ul className="mt-3 space-y-1">
      {items.slice(0, 9).map((it, i) => (
        <li key={i}>
          <Link href={it.href}
            className={`block rounded-lg px-3 py-2 text-sm hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-emerald-500 ${it.urgent ? "font-medium text-red-700" : "text-slate-700"}`}>
            {it.text}
          </Link>
        </li>
      ))}
    </ul>
  );
}

function ActivityList({ data }: { data: Data }) {
  const items: { text: string; when: string; href: string }[] = [];
  for (const n of data.notifications ?? [])
    items.push({ text: n.title, when: n.created_at, href: n.link || "/notifications" });
  for (const q of (data.quotes ?? []).slice(0, 3))
    items.push({ text: `Quote ${q.quote_number ?? ""} ${q.status} — ${q.client_name ?? ""}`, when: q.created_at, href: "/quotes" });
  for (const i of (data.inboxRecent ?? []).slice(0, 3))
    items.push({ text: `Inbox: ${i.subject ?? i.service ?? "message"} from ${i.name}`, when: i.created_at, href: "/inbox" });
  items.sort((a, b) => new Date(b.when).getTime() - new Date(a.when).getTime());
  if (items.length === 0) return <Empty text="No recent activity yet." />;
  return (
    <ul className="mt-3 divide-y divide-slate-100">
      {items.slice(0, 8).map((it, i) => (
        <li key={i}>
          <Link href={it.href} className="flex justify-between gap-3 py-2.5 text-sm hover:bg-slate-50 rounded px-1 focus:outline-none focus:ring-2 focus:ring-emerald-500">
            <span className="min-w-0 truncate">{it.text}</span>
            <span className="shrink-0 text-xs text-slate-500">{ago(it.when)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function EmployeeHome({ data, m }: { data: Data; m: any }) { // eslint-disable-line @typescript-eslint/no-explicit-any
  return (
    <>
      <section aria-label="Your work" className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Kpi icon={<Briefcase />} label="Assigned contracts" href="/contracts"
          value={String(m.activeContracts.length)} sub={`average progress ${m.avgProgress}%`} />
        <Kpi icon={<ClipboardList />} label="Open tasks" href="/crm"
          value={String((data.tasks ?? []).length)} sub="assigned to you" />
        <Kpi icon={<FileText />} label="Service requests" href="/requests"
          value={String(m.requests.length)} sub={`${m.newRequests.length} new`} />
        <Kpi icon={<CalendarClock />} label="Timesheet drafts" href="/my-work"
          value={data.myTimesheetDrafts == null ? "—" : String(data.myTimesheetDrafts)}
          sub={`submit Saturday by 11:59 PM ET · ${data.myExpensesOpen ?? 0} expenses open`} />
      </section>
      {/* Kickoff/compliance counts only — no dollars for employees. */}
      <PostWinCounts canSeeValues={false} />
      <div className="grid gap-6 xl:grid-cols-2">
        <section aria-label="Assigned contracts" className="rounded-2xl border border-slate-200 bg-white p-5">
          <h2 className="font-semibold text-[#0a1f44]">Assigned contracts</h2>
          {m.contracts.length === 0 ? <Empty text="No contracts assigned yet." />
            : <ul className="mt-3 divide-y divide-slate-100">
                {m.contracts.slice(0, 8).map((c: Row) => (
                  <li key={c.id}>
                    <Link href={`/contracts/${c.id}`} className="flex justify-between gap-3 py-2.5 text-sm hover:bg-slate-50 rounded px-1 focus:outline-none focus:ring-2 focus:ring-emerald-500">
                      <span className="min-w-0 truncate font-medium">{c.title ?? "Contract"}</span>
                      <span className="shrink-0 text-slate-500">{Number(c.progress_percentage ?? 0)}%</span>
                    </Link>
                  </li>
                ))}
              </ul>}
        </section>
        <section aria-label="Recent activity" className="rounded-2xl border border-slate-200 bg-white p-5">
          <h2 className="font-semibold text-[#0a1f44]">Recent activity</h2>
          <ActivityList data={data} />
        </section>
      </div>
    </>
  );
}

function PortalHome({ mode, data, m }: { mode: Mode; data: Data; m: any }) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const cards = mode === "client"
    ? [["My portal", "/client", "Requests, contracts, documents"],
       ["My invoices", "/client/invoices", "View and pay invoices"],
       ["New request", "/request-service", "Ask for a service"]]
    : [["Contractor portal", "/contractor", "Work, documents, payouts"],
       ["My contracts", "/vendor/contracts", "Progress updates and completion"],
       ["Uploaded documents", "/contractor", "W-9, insurance, agreement"]];
  return (
    <>
      <section aria-label="Your portal" className="grid gap-4 md:grid-cols-3">
        {cards.map(([label, href, sub]) => (
          <Link key={label} href={href}
            className="rounded-2xl border border-slate-200 bg-white p-6 hover:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500">
            <span className="flex items-center gap-2 font-semibold text-[#0a1f44]">
              <Users className="h-5 w-5 text-emerald-700" aria-hidden />{label}
            </span>
            <span className="mt-1 block text-sm text-slate-500">{sub}</span>
          </Link>
        ))}
      </section>
      <section aria-label="Recent activity" className="rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="flex items-center gap-2 font-semibold text-[#0a1f44]">
          <ShieldCheck className="h-5 w-5 text-emerald-700" aria-hidden /> Recent activity
        </h2>
        <ActivityList data={data} />
        {m.contracts.length > 0 && (
          <p className="mt-3 text-sm text-slate-500">{m.contracts.length} contract{m.contracts.length === 1 ? "" : "s"} on file.</p>
        )}
      </section>
    </>
  );
}
