
// app/(protected)/dashboard/DashboardClient.tsx
"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  AlertTriangle,
  TrendingUp,
  Shield,
  DollarSign,
  Inbox,
  Users,
  Briefcase,
  FileText,
  CalendarClock,
  Trophy,
  ListTodo,
  Home,
  Receipt,
} from "lucide-react";
import { motion, AnimatePresence, animate } from "framer-motion";
import { AreaChart, Area, ResponsiveContainer, LineChart, Line } from "recharts";
import { createClient } from "@/lib/supabase/client";
import OrganizationOnboarding from "@/app/components/OrganizationOnboarding";
import { greetingFirstName, type NameLike } from "@/lib/display-name";
import { useProfile } from "@/app/components/backoffice/shared";
import { DashboardInvoicePayments } from "@/app/components/invoices/PaymentPanels";

const supabase = createClient();

/* ===================== UI Model (strict, non-null where you render) ===================== */
interface GovernmentContract {
  id: string;
  contract_number?: string;
  tracking_id: string;
  gov_type: string;
  title: string;
  status: string;
  final_amount?: number | null; // null = masked for employees (contracts_visible)
  owner_id?: string | null;
  period_of_performance?: string;
  progress_percentage?: number;
  created_at: string;
  last_updated?: string;
  period_start?: Date | string;
  period_end?: Date | string;
}

/* ===================== DB Row Shape (nullable columns) ===================== */
type ContractRow = {
  id: string;
  tracking_id: string;
  contract_number: string | null;
  gov_type: string | null;
  title: string | null;
  status: string | null;
  final_amount: number | null;
  period_of_performance: string | null;
  progress_percentage: number | null;
  created_at: string | null;
  last_updated: string | null;
  period_start: string | null;
  period_end: string | null;
  owner_id?: string | null;
};

/* ===================== Mapper: ContractRow -> GovernmentContract ===================== */
function normalizeContract(row: ContractRow): GovernmentContract {
  return {
    id: row.id,
    tracking_id: row.tracking_id,
    contract_number: row.contract_number ?? "",
    gov_type: row.gov_type ?? "unknown",
    title: row.title ?? "(untitled)",
    status: row.status ?? "unknown",
    final_amount: row.final_amount ?? null,
    owner_id: row.owner_id ?? null,
    period_of_performance: row.period_of_performance ?? "",
    progress_percentage: row.progress_percentage ?? 0,
    created_at: row.created_at ?? new Date().toISOString(),
    last_updated: row.last_updated ?? undefined,
    period_start: row.period_start ?? undefined,
    period_end: row.period_end ?? undefined,
  };
}

/* ===================== Dashboard Client ===================== */
export default function DashboardClient({
  user: userProp,
  initialContracts,
}: {
  user: any;
  initialContracts: GovernmentContract[]; // already normalized on the server
}) {
  const router = useRouter();

  // Seed state from server props (no spinner)
  const [user] = useState<any>(userProp);
  const [contracts, setContracts] = useState<GovernmentContract[]>(initialContracts);
  const [loading] = useState(false);
  const [hasOrg, setHasOrg] = useState<boolean | null>(null);
  const [orgId, setOrgId] = useState<string | null>(null);
  const [profileName, setProfileName] = useState<NameLike>(null);
  const { profile, loading: profileLoading } = useProfile();

  // Visibility mode. Fail closed: no profile / member / admin-or-manager in
  // employee view (localStorage ivibez-view=employee) all get the employee
  // dashboard — no dollar values, no headcounts, assigned work only.
  const employeeView = profile?.employeeView ?? false;
  const effectiveEmployee = !profile || !profile.canSeeValues;
  const managerMode = Boolean(profile?.isManagerOnly && !employeeView);
  const canSeeValues = Boolean(profile?.canSeeValues);
  const dashMode: DashMode = effectiveEmployee
    ? "employee"
    : managerMode
      ? "manager"
      : "admin";

  useEffect(() => {
    // Keep data fresh with Realtime; no auth gating here
    const channel = supabase
      .channel("contracts-realtime")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "contracts" },
        () => void fetchContracts()
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);


  useEffect(() => {
    async function checkOrgMembership() {
      if (!user?.id) {
        setHasOrg(false);
        return;
      }

      const { data, error } = await supabase
        .from("profiles")
        .select("org_id, first_name, last_name, full_name, email")
        .eq("id", user.id)
        .maybeSingle();

      if (error) {
        console.error("checkOrgMembership", error);
        setHasOrg(false);
        return;
      }

      setOrgId(data?.org_id ?? null);
      setProfileName(data ?? null);
      setHasOrg(!!data?.org_id);
    }

    checkOrgMembership();
  }, [user]);

  async function fetchContracts() {
    // contracts_visible (0016) scopes rows + masks final_amount for
    // employees; never read the base contracts table from the dashboard.
    const cols =
      "id,tracking_id,contract_number,gov_type,title,status,final_amount,period_of_performance,progress_percentage,created_at,last_updated,period_start,period_end,owner_id";
    let { data, error } = await supabase
      .from("contracts_visible")
      .select(cols)
      .returns<ContractRow[]>();
    if (error) {
      // View may not expose owner_id yet — retry without it.
      ({ data, error } = await supabase
        .from("contracts_visible")
        .select(cols.replace(",owner_id", ""))
        .returns<ContractRow[]>());
    }

    if (!error) {
      // ✅ Normalize DB rows to UI model
      const normalized: GovernmentContract[] =
        ((data as ContractRow[] | null) ?? []).map(normalizeContract);
      setContracts(normalized);
    }
  }

  function daysBetween(a: Date, b: Date) {
    const diff = a.getTime() - b.getTime();
    return Math.floor(diff / (1000 * 60 * 60 * 24));
  }

  function calculateBurnMetrics(c: GovernmentContract) {
    if (!c.final_amount || !c.period_start || !c.period_end) return null;

    const start = new Date(c.period_start);
    const end = new Date(c.period_end);
    const now = new Date();

    const total = (end.getTime() - start.getTime()) / 86400000;
    const elapsed = (now.getTime() - start.getTime()) / 86400000;

    const timeBurn = Math.min(Math.max(elapsed / total, 0), 1);
    const progressBurn = (c.progress_percentage || 0) / 100;

    return {
      earnedRevenue: c.final_amount * progressBurn,
      expectedRevenue: c.final_amount * timeBurn,
      variance: progressBurn - timeBurn,
      timeBurnPercent: Math.round(timeBurn * 100),
    };
  }

  function isAutoAtRisk(c: GovernmentContract) {
    if (c.status === "at_risk") return true;

    const burn = calculateBurnMetrics(c);
    if (burn && burn.variance < -0.1) return true;

    const now = new Date();
    const updated = c.last_updated ? new Date(c.last_updated) : null;

    if (c.status === "active" && updated) {
      if (daysBetween(now, updated) >= 14) return true;
    }
    if (c.status === "active" && (c.progress_percentage || 0) < 10) return true;

    return false;
  }

  /* ===================== Metrics ===================== */
  // Employee view of an admin/manager: the view returns their full rows,
  // so scope to assigned (owner_id) here and strip amounts. A plain
  // member's rows are already scoped + masked by contracts_visible.
  const assignedContracts =
    effectiveEmployee && profile && !profile.isEmployee && user?.id &&
    contracts.some((c) => c.owner_id)
      ? contracts.filter((c) => c.owner_id === user.id)
      : contracts;
  const visibleContracts = effectiveEmployee
    ? assignedContracts.map((c) => ({ ...c, final_amount: null }))
    : assignedContracts;
  const activeContracts = visibleContracts.filter((c) => c.status === "active");
  const atRiskContracts = visibleContracts.filter((c) => isAutoAtRisk(c));
  const portfolioValue = visibleContracts.reduce( (s, c) => s + (c.final_amount || 0), 0);
  const activeExposure = activeContracts.reduce((s, c) => s + (c.final_amount || 0),0);
  const atRiskRevenue = atRiskContracts.reduce( (s, c) => s + (c.final_amount || 0), 0);
  let avgCompletion = 0;
  if (activeContracts.length > 0) {
    const sum = activeContracts.reduce(
      (s, c) => s + (c.progress_percentage || 0),
      0
    );
    avgCompletion = Math.round(sum / activeContracts.length);
  }
  /* ===================== Sparklines ===================== */
  const sparkWeeks = 12;
  const sparklineData = (() => {
    const now = new Date();
    const weeks: { label: string; portfolio: number; active: number; risk: number; avg: number }[] = [];

    // Helper: get Monday of week offset
    const mondayOf = (d: Date) => {
      const tmp = new Date(d);
      const day = tmp.getDay(); // 0..6; 1=Mon
      const diff = (day === 0 ? -6 : 1) - day;
      tmp.setDate(tmp.getDate() + diff);
      tmp.setHours(0, 0, 0, 0);
      return tmp;
    };

    // Build week buckets
    for (let i = sparkWeeks - 1; i >= 0; i--) {
  const end = new Date(now);
  end.setDate(end.getDate() - i * 7);

  const start = mondayOf(end);

  const endWeek = new Date(start);
  endWeek.setDate(start.getDate() + 7);

  const weekContracts = visibleContracts.filter((c) => {
    if (!c.created_at) return false;
    const created = new Date(c.created_at);
    return created >= start && created < endWeek;
  });

  const weekActive = weekContracts.filter((c) => c.status === "active");
  const weekRisk = weekContracts.filter((c) => isAutoAtRisk(c));
  const portfolio = weekContracts.reduce( (sum, c) => sum + (c.final_amount ?? 0), 0);
  const active = weekActive.reduce((sum, c) => sum + (c.final_amount ?? 0), 0);
  const risk = weekRisk.reduce((sum, c) => sum + (c.final_amount ?? 0), 0);
  const avg = weekActive.length === 0 ? 0: weekActive.reduce((sum, c) => sum + (c.progress_percentage ?? 0), 0) / weekActive.length;

  weeks.push({
    label: start.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    }),
    portfolio,
    active,
    risk,
    avg: Math.round(avg),
  });
}

    // Cumulative for nicer sparkline
    let cumP = 0,
      cumA = 0,
      cumR = 0;
    return weeks.map((w) => {
      cumP += w.portfolio;
      cumA += w.active;
      cumR += w.risk;
      return { label: w.label, portfolio: cumP, active: cumA, risk: cumR, avg: w.avg };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  })();


  const firstName = greetingFirstName(profileName);
  // Wait for the role/view too: initialContracts may carry amounts for an
  // admin in employee view, and they must never flash on screen.
  if (hasOrg === null || profileLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center text-gray-500">
        Loading workspace...
      </div>
    );
  }

  if (!hasOrg) {
    return <OrganizationOnboarding user={user} />;
  }

  return (
    <div className="text-slate-900">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b-2 border-emerald-500 pb-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-[#0a1f44]">Dashboard</h1>
          <p className="mt-1 text-slate-500">Welcome back, {firstName}</p>
        </div>
        <Link href="/contracts" prefetch={false} className="rounded-lg bg-[#0a1f44] px-4 py-2 text-sm font-semibold text-white transition hover:bg-[#12305f]">
          View contracts
        </Link>
      </div>

      {/* MAIN */}
      <div className="mx-auto max-w-7xl space-y-8 py-8">
        <RichDashboard
          orgId={orgId}
          contractsCount={visibleContracts.length}
          mode={dashMode}
          userId={user?.id ?? null}
        />
        {/* KPIs — money cards only for owner/admin (org-wide) and manager
            (assigned rows, scoped by contracts_visible). Employees get
            counts/percentages of their assigned work, never dollars. */}
        {loading ? (
          <KPISkeleton />
        ) : (
          <motion.div
            className="grid md:grid-cols-4 gap-6"
            initial="hidden"
            animate="visible"
            variants={{
              hidden: { opacity: 0, y: 8 },
              visible: { opacity: 1, y: 0, transition: { staggerChildren: 0.06 } },
            }}
          >
            {canSeeValues ? (
              <>
                <motion.div variants={{ hidden: { opacity: 0, y: 8 }, visible: { opacity: 1, y: 0 } }}>
                  <StatCard
                    title={managerMode ? "Assigned Portfolio Value" : "Total Portfolio Value"}
                    value={portfolioValue}
                    icon={<DollarSign className="h-6 w-6 text-green-700 dark:text-green-400" />}
                    gradient="from-green-50 to-green-100 dark:from-green-500/10 dark:to-emerald-500/10"
                    sparkData={sparklineData}
                    sparkKey="portfolio"
                    money
                  />
                </motion.div>
                <motion.div variants={{ hidden: { opacity: 0, y: 8 }, visible: { opacity: 1, y: 0 } }}>
                  <StatCard
                    title={managerMode ? "Assigned Active Exposure" : "Active Exposure"}
                    value={activeExposure}
                    icon={<TrendingUp className="h-6 w-6 text-[#0a1f44]" />}
                    gradient="from-slate-50 to-blue-50"
                    sparkData={sparklineData}
                    sparkKey="active"
                    money
                  />
                </motion.div>
                <motion.div variants={{ hidden: { opacity: 0, y: 8 }, visible: { opacity: 1, y: 0 } }}>
                  <StatCard
                    title={managerMode ? "Assigned At Risk Revenue" : "At Risk Revenue"}
                    value={atRiskRevenue}
                    icon={<AlertTriangle className="h-6 w-6 text-red-600 dark:text-red-400" />}
                    gradient="from-red-50 to-red-100 dark:from-red-500/10 dark:to-rose-500/10"
                    sparkData={sparklineData}
                    sparkKey="risk"
                    money
                  />
                </motion.div>
              </>
            ) : (
              <>
                <motion.div variants={{ hidden: { opacity: 0, y: 8 }, visible: { opacity: 1, y: 0 } }}>
                  <StatCard
                    title="Assigned Contracts"
                    value={visibleContracts.length}
                    icon={<FileText className="h-6 w-6 text-[#0a1f44]" />}
                    gradient="from-slate-50 to-blue-50"
                    sparkData={sparklineData}
                    sparkKey="avg"
                  />
                </motion.div>
                <motion.div variants={{ hidden: { opacity: 0, y: 8 }, visible: { opacity: 1, y: 0 } }}>
                  <StatCard
                    title="Active Assigned Contracts"
                    value={activeContracts.length}
                    icon={<TrendingUp className="h-6 w-6 text-emerald-700" />}
                    gradient="from-emerald-50 to-white"
                    sparkData={sparklineData}
                    sparkKey="avg"
                  />
                </motion.div>
                <motion.div variants={{ hidden: { opacity: 0, y: 8 }, visible: { opacity: 1, y: 0 } }}>
                  <StatCard
                    title="Assigned Contracts Needing Attention"
                    value={atRiskContracts.length}
                    icon={<AlertTriangle className="h-6 w-6 text-red-600 dark:text-red-400" />}
                    gradient="from-red-50 to-red-100 dark:from-red-500/10 dark:to-rose-500/10"
                    sparkData={sparklineData}
                    sparkKey="avg"
                  />
                </motion.div>
              </>
            )}
            <motion.div variants={{ hidden: { opacity: 0, y: 8 }, visible: { opacity: 1, y: 0 } }}>
              <StatCard
                title={effectiveEmployee ? "Avg Completion (Assigned)" : managerMode ? "Avg Completion (Assigned)" : "Avg Completion"}
                value={avgCompletion}
                icon={<Shield className="h-6 w-6 text-emerald-700" />}
                gradient="from-emerald-50 to-white"
                sparkData={sparklineData}
                sparkKey="avg"
                isPercent
                showRing
              />
            </motion.div>
          </motion.div>
        )}

        {/* Invoice payments KPI — admin all / manager assigned /
            employee none (canSeeValues gate + API scope). */}
        {canSeeValues && <DashboardInvoicePayments managerOnly={managerMode} />}

        {/* ATTENTION PANEL */}
        <section className="bg-white dark:bg-white/5 rounded-xl shadow-lg border border-gray-100 dark:border-white/10 p-6">
          <h2 className="text-xl font-semibold mb-4 text-gray-900 dark:text-white">
            {effectiveEmployee || managerMode
              ? "Assigned Contracts Requiring Attention"
              : "Contracts Requiring Attention"}
          </h2>

          {loading ? (
            <ListSkeleton count={3} />
          ) : atRiskContracts.length === 0 ? (
            <p className="text-gray-500 dark:text-gray-400">All active contracts are performing normally.</p>
          ) : (
            <AnimatePresence initial={false}>
              {atRiskContracts.map((contract) => (
                <motion.div
                  key={contract.id}
                  layout
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  className="border border-red-200/60 dark:border-red-400/20 rounded-xl p-4 mb-3 flex justify-between items-center bg-red-50/60 dark:bg-red-500/10 hover:bg-red-100 dark:hover:bg-red-500/20 transition"
                >
                  <div>
                    <p className="font-semibold text-red-700 dark:text-red-300">
                      {contract.contract_number || contract.tracking_id}
                    </p>
                    <p className="text-sm text-red-600 dark:text-red-400">Low progress or stale update</p>
                  </div>
                  <Link
                    href={`/contracts/${contract.id}`}
                    className="text-red-700 dark:text-red-300 font-medium hover:underline"
                    prefetch={false}
                  >
                    Review →
                  </Link>
                </motion.div>
              ))}
            </AnimatePresence>
          )}
        </section>

        {/* ACTIVE CONTRACTS */}
        <section className="bg-white dark:bg-white/5 rounded-xl shadow-lg border border-gray-100 dark:border-white/10">
          <div className="px-6 py-4 border-b border-gray-100 dark:border-white/10">
            <h2 className="text-xl font-semibold text-gray-900 dark:text-white">
              {effectiveEmployee || managerMode ? "Assigned Active Contracts" : "Active Contracts"}
            </h2>
          </div>

          <div className="p-6 space-y-4">
            {loading ? (
              <ListSkeleton count={4} />
            ) : activeContracts.length === 0 ? (
              <p className="text-gray-500 dark:text-gray-400 text-center">
                {effectiveEmployee ? "No active contracts assigned to you." : "No active contracts."}
              </p>
            ) : (
              <AnimatePresence initial={false}>
                {activeContracts.map((contract) => {
                  const burn = calculateBurnMetrics(contract);
                  const progress = contract.progress_percentage || 0;

                  return (
                    <motion.div
                      key={contract.id}
                      layout
                      initial={{ opacity: 0, scale: 0.98 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.98 }}
                      className="border rounded-xl px-6 py-5 hover:shadow-md hover:border-gray-500 dark:hover:border-white/20 transition bg-white dark:bg-white/5"
                    >
                      <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
                        {/* MAIN INFO */}
                        <div className="min-w-0">
                          <h3 className="font-semibold text-lg text-gray-900 dark:text-white truncate">
                            {contract.contract_number || contract.tracking_id}
                          </h3>
                          {canSeeValues && contract.final_amount != null && (
                            <p className="text-gray-600 dark:text-gray-300">
                              ${contract.final_amount.toLocaleString()}
                            </p>
                          )}
                          {contract.title && contract.title !== "(untitled)" && (
                            <p className="text-sm text-gray-600 dark:text-gray-300">{contract.title}</p>
                          )}
                          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                            {contract.period_of_performance || "No period set"}
                          </p>
                        </div>

                        {/* PROGRESS RING + STATUS + BURN */}
                        <div className="flex items-center gap-8 ml-auto">
                          <ProgressRing
                            size={72}
                            stroke={8}
                            progress={progress}
                            trackColor="stroke-gray-200 dark:stroke-white/10"
                            progressColor={isAutoAtRisk(contract) ? "stroke-red-500" : "stroke-emerald-600"}
                            label={`${progress}%`}
                          />

                          <div className="text-right space-y-2">
                            <span
                              className={`px-3 py-1 text-xs font-medium rounded-full ${
                                isAutoAtRisk(contract)
                                  ? "bg-red-100 text-red-800 dark:bg-red-500/10 dark:text-red-300"
                                  : "bg-emerald-50 text-emerald-800"
                              }`}
                            >
                              {isAutoAtRisk(contract) ? "At Risk" : "Active"}
                            </span>

                            {canSeeValues && burn && (
                              <div className="mt-2 text-xs space-y-1 text-gray-700 dark:text-gray-200">
                                <FlexRow label="Earned Revenue" value={`$${burn.earnedRevenue.toLocaleString()}`} />
                                <FlexRow label="Expected by Now" value={`$${burn.expectedRevenue.toLocaleString()}`} />
                                <FlexRow
                                  label="Schedule Variance"
                                  value={`${(burn.variance * 100).toFixed(1)}%`}
                                  className={
                                    burn.variance < -0.05
                                      ? "text-red-600 dark:text-red-400"
                                      : burn.variance > 0.05
                                      ? "text-green-700 dark:text-green-400"
                                      : "text-gray-700 dark:text-gray-300"
                                  }
                                />
                              </div>
                            )}

                            <Link
                              href={`/contracts/${contract.id}`}
                              className="inline-block mt-2 px-4 py-1.5 text-sm bg-[#0a1f44] text-white rounded-lg hover:bg-[#12305f] transition"
                              prefetch={false}
                            >
                              Manage
                            </Link>
                          </div>
                        </div>
                      </div>
                    </motion.div>
                  );
                })}
              </AnimatePresence>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

/* ===================== Components (unchanged) ===================== */

function KPISkeleton() {
  return (
    <div className="grid md:grid-cols-4 gap-6">
      {Array.from({ length: 4 }).map((_, i) => (
        <div
          key={i}
          className="relative rounded-xl border border-gray-100 dark:border-white/10 bg-white dark:bg-white/5 p-6 overflow-hidden"
        >
          <div className="absolute inset-0 bg-gradient-to-br from-gray-50 to-gray-100 dark:from-white/5 dark:to-white/0 opacity-50" />
          <div className="animate-pulse relative space-y-3">
            <div className="h-5 w-40 bg-gray-200 dark:bg-white/10 rounded" />
            <div className="h-8 w-28 bg-gray-200 dark:bg-white/10 rounded" />
            <div className="h-16 w-full bg-gray-200 dark:bg-white/10 rounded" />
          </div>
        </div>
      ))}
    </div>
  );
}

function ListSkeleton({ count = 3 }: { count?: number }) {
  return (
    <div className="space-y-3">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="animate-pulse border border-gray-100 dark:border-white/10 rounded-xl p-4 bg-white dark:bg-white/5">
          <div className="h-4 w-52 bg-gray-200 dark:bg-white/10 rounded mb-2" />
          <div className="h-3 w-80 bg-gray-200 dark:bg-white/10 rounded" />
        </div>
      ))}
    </div>
  );
}

function StatCard({
  title,
  value,
  icon,
  gradient,
  sparkData,
  sparkKey,
  money,
  isPercent,
  showRing,
}: {
  title: string;
  value: number;
  icon: React.ReactNode;
  gradient: string;
  sparkData: any[];
  sparkKey: "portfolio" | "active" | "risk" | "avg";
  money?: boolean;
  isPercent?: boolean;
  showRing?: boolean;
}) {
  return (
    <motion.div whileHover={{ y: -2 }} className="relative bg-white dark:bg-white/5 rounded-xl shadow-md p-5 overflow-hidden group border border-gray-100 dark:border-white/10">
      <div className={`absolute inset-0 bg-gradient-to-br ${gradient} opacity-60 group-hover:opacity-80 transition pointer-events-none`} />
      <div className="relative flex items-center gap-4">
        <div className="p-3 rounded-lg bg-white dark:bg-white/10 shadow-sm text-gray-700 dark:text-gray-100">
          {icon}
        </div>

        <div className="flex-1 min-w-0">
          <p className="text-sm text-gray-700/80 dark:text-gray-300/90">{title}</p>

          <AnimatedNumber
            value={value}
            formatter={(n) => (isPercent ? `${n.toFixed(0)}%` : money ? `$${Math.round(n).toLocaleString()}` : `${Math.round(n)}`)}
            className="text-3xl font-bold tracking-tight text-gray-900 dark:text-white"
          />

          {/* Sparkline */}
          <div className="h-14 mt-3" aria-hidden="true">
            <ResponsiveContainer width="100%" height="100%">
              {sparkKey === "avg" ? (
                <LineChart data={sparkData}>
                  <Line type="monotone" dataKey="avg" stroke="currentColor" strokeWidth={2} dot={false} />
                </LineChart>
              ) : (
                <AreaChart data={sparkData}>
                  <defs>
                    <linearGradient id={`grad-${sparkKey}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="currentColor" stopOpacity={0.35} />
                      <stop offset="100%" stopColor="currentColor" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <Area type="monotone" dataKey={sparkKey} stroke="currentColor" fill={`url(#grad-${sparkKey})`} strokeWidth={2} />
                </AreaChart>
              )}
            </ResponsiveContainer>
          </div>
        </div>

        {/* Optional animated ring for % */}
        {showRing && (
          <div className="hidden sm:block">
            <ProgressRing
              size={64}
              stroke={8}
              progress={Math.max(0, Math.min(100, value))}
              label={`${Math.max(0, Math.min(100, value))}%`}
              trackColor="stroke-gray-200 dark:stroke-white/10"
              progressColor="stroke-purple-600"
            />
          </div>
        )}
      </div>
    </motion.div>
  );
}

function AnimatedNumber({
  value,
  formatter = (n: number) => n.toFixed(0),
  className = "",
}: {
  value: number;
  formatter?: (n: number) => string;
  className?: string;
}) {
  const [display, setDisplay] = useState(value);
  useEffect(() => {
    const controls = animate(display, value, {
      type: "spring",
      stiffness: 120,
      damping: 18,
      duration: 0.6,
      onUpdate: (v) => setDisplay(v),
    });
    return () => controls.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  return <div className={className}>{formatter(display)}</div>;
}

function ProgressRing({
  size = 72,
  stroke = 8,
  progress = 0,
  label,
  trackColor = "stroke-gray-200",
  progressColor = "stroke-emerald-600",
}: {
  size?: number;
  stroke?: number;
  progress?: number; // 0..100
  label?: string;
  trackColor?: string;
  progressColor?: string;
}) {
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(progress, 100));
  const offset = circumference - (clamped / 100) * circumference;

  return (
    <svg width={size} height={size} className="overflow-visible">
      <circle cx={size / 2} cy={size / 2} r={radius} className={trackColor} strokeWidth={stroke} fill="none" />
      <motion.circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        className={progressColor}
        strokeWidth={stroke}
        fill="none"
        strokeLinecap="round"
        initial={{ strokeDashoffset: circumference }}
        animate={{ strokeDashoffset: offset }}
        transition={{ type: "spring", stiffness: 120, damping: 18 }}
        strokeDasharray={circumference}
      />
      {label && (
        <text x="50%" y="50%" dominantBaseline="middle" textAnchor="middle" className="text-sm fill-gray-900 dark:fill-gray-100 font-semibold">
          {label}
        </text>
      )}
    </svg>
  );
}

function FlexRow({ label, value, className = "" }: { label: string; value: string; className?: string }) {
  return (
    <div className="flex justify-between">
      <span>{label}</span>
      <span className={`font-semibold ${className}`}>{value}</span>
    </div>
  );
}
``

/* ===================== Rich dashboard (CRM / inbox / proposals / people) =====================
 * All queries are client-side Supabase and individually guarded: a table
 * that does not exist yet (migration not applied) or an RLS denial yields
 * "—" / an empty section for that card only, never a crashed dashboard. */

type DashMode = "admin" | "manager" | "employee";
type CrmRow = {
  kind: string; status: string; estimated_value: number | null;
  owner_id?: string | null;
};
type ProposalRow = {
  id: string; title: string; agency: string | null; status: string;
  estimated_value: number | null; due_at: string | null;
  owner_id?: string | null;
};
type InboxRow = {
  id: string; name: string; company: string | null; service: string | null;
  subject: string | null; message: string; status: string; created_at: string;
};
type SellerLeadRow = {
  id: string; first_name: string | null; last_name: string | null;
  property_address: string | null; city: string | null; state: string | null;
  asking_price: number | null; sell_timeline: string | null; created_at: string;
};
type CrmTaskRow = {
  id: string; title: string; due_date: string | null;
  priority: string | null; status: string;
};

type RichData = {
  crm: CrmRow[] | null;
  proposals: ProposalRow[] | null;
  inboxRecent: InboxRow[] | null;
  inboxUnread: number | null;
  sellerLeads: SellerLeadRow[] | null;
  tasks: CrmTaskRow[] | null;
  tasksCount: number | null;
  requestsAssigned: number | null;
  timesheetDrafts: number | null;
  expensesOpen: number | null;
  activeEmployees: number | null;
  activeContractors: number | null;
};

const PROPOSAL_STATUSES = [
  "draft", "in_review", "submitted", "won", "lost", "no_bid", "withdrawn",
];
const LEAD_STATUSES = [
  "new", "contacted", "qualified", "proposal", "negotiation", "won", "lost",
];
const ACTIONABLE_PROPOSALS = ["draft", "in_review"];
const OPEN_PROPOSALS = ["draft", "in_review", "submitted"];
const DAY_MS = 864e5;

const fmtMoney = (v: number) =>
  new Intl.NumberFormat(undefined, {
    style: "currency", currency: "USD",
    notation: Math.abs(v) >= 100000 ? "compact" : "standard",
    maximumFractionDigits: Math.abs(v) >= 100000 ? 1 : 0,
  }).format(v);

const fmtDay = (v: string | null | undefined) => {
  if (!v) return "—";
  const d = new Date(v.length <= 10 ? `${v}T12:00:00` : v);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString();
};

const fmtDayTime = (v: string | null | undefined) => {
  if (!v) return "—";
  const d = new Date(v);
  return Number.isNaN(d.getTime())
    ? "—"
    : d.toLocaleString(undefined, {
        month: "short", day: "numeric",
        hour: "numeric", minute: "2-digit",
      });
};

function RichDashboard({
  orgId,
  contractsCount,
  mode,
  userId,
}: {
  orgId: string | null;
  contractsCount: number;
  mode: DashMode;
  userId: string | null;
}) {
  const employee = mode === "employee";
  const manager = mode === "manager";
  const canSeeValues = !employee; // manager: assigned values; admin: all
  const canSeeCounts = mode === "admin"; // headcounts: owner/admin/platform only
  const [data, setData] = useState<RichData | null>(null);
  const [unavailable, setUnavailable] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    const missing: string[] = [];
    setData(null); // never show the previous mode's numbers after a view switch

    // Run one query; on any error record the friendly name and return null.
    async function safe<TData, TOut>(
      friendlyName: string,
      run: () => PromiseLike<{ data: TData | null; error: unknown; count?: number | null }>,
      pick: (r: { data: TData | null; count?: number | null }) => TOut | null
    ): Promise<TOut | null> {
      try {
        const r = await run();
        if (r.error) throw r.error;
        return pick(r);
      } catch {
        missing.push(friendlyName);
        return null;
      }
    }

    // *_visible views (0016) scope rows to the caller and mask values for
    // employees. owner_id lets an admin in employee view scope to their
    // assigned rows client-side; if a view doesn't expose it, retry without.
    async function visibleRows<T>(
      friendlyName: string,
      table: string,
      cols: string,
      order?: { col: string; ascending: boolean; nullsFirst?: boolean }
    ): Promise<T[] | null> {
      const run = (c: string, useOrg = true) => {
        let q = supabase.from(table).select(c).limit(1000);
        if (useOrg && orgId && table !== "seller_leads_visible") q = q.eq("org_id", orgId);
        if (order) q = q.order(order.col, { ascending: order.ascending, nullsFirst: order.nullsFirst });
        return q as unknown as PromiseLike<{ data: T[] | null; error: unknown }>;
      };
      const first = await run(cols);
      if (!first.error) return first.data;
      const retry = await run(cols.replace(",owner_id", ""), false);
      if (retry.error) { missing.push(friendlyName); return null; }
      return retry.data;
    }

    (async () => {
      const orgEq = <Q extends { eq: (c: string, v: string) => Q }>(q: Q): Q =>
        orgId ? q.eq("org_id", orgId) : q;
      const skip = Promise.resolve(null);
      const [crm, proposals, inboxRecent, inboxUnread, sellerLeads, tasks,
        tasksCount, requestsAssigned, timesheetDrafts, expensesOpen,
        activeEmployees, activeContractors] = await Promise.all([
        visibleRows<CrmRow>("CRM", "crm_contacts_visible",
          "kind,status,estimated_value,owner_id"),
        visibleRows<ProposalRow>("Proposals", "proposals_visible",
          "id,title,agency,status,estimated_value,due_at,owner_id",
          { col: "due_at", ascending: true, nullsFirst: false }),
        // Inbox is manager/admin only — employees don't even fetch it.
        employee ? skip : safe("Inbox", () => {
          let q = supabase.from("inbox_messages")
            .select("id,name,company,service,subject,message,status,created_at")
            .order("created_at", { ascending: false }).limit(5);
          if (orgId) q = q.or(`org_id.eq.${orgId},org_id.is.null`);
          return q;
        }, (r) => r.data),
        employee ? skip : safe("Inbox", () => {
          let q = supabase.from("inbox_messages")
            .select("id", { count: "exact", head: true })
            .eq("status", "unread");
          if (orgId) q = q.or(`org_id.eq.${orgId},org_id.is.null`);
          return q;
        }, (r) => r.count ?? 0),
        // Seller leads (names/addresses/prices): not fetched for employees.
        employee ? skip : safe("Seller leads", () =>
          supabase.from("seller_leads_visible")
            .select("id,first_name,last_name,property_address,city,state,asking_price,sell_timeline,created_at")
            .order("created_at", { ascending: false }).limit(5),
          (r) => r.data),
        safe("CRM tasks", () => {
          let q = orgEq(supabase.from("crm_tasks")
            .select("id,title,due_date,priority,status")
            .eq("status", "open")
            .order("due_date", { ascending: true, nullsFirst: false })
            .limit(10));
          // Employee/manager: own assigned tasks only (also scopes an
          // admin in employee view, whose RLS would return everything).
          if (mode !== "admin" && userId) q = q.eq("assigned_to", userId);
          return q;
        }, (r) => r.data),
        mode === "admin" ? skip : safe("CRM tasks", () => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          let q: any = supabase.from("crm_tasks")
            .select("id", { count: "exact", head: true })
            .eq("status", "open");
          if (orgId) q = q.eq("org_id", orgId);
          if (userId) q = q.eq("assigned_to", userId);
          return q;
        }, (r) => r.count ?? 0),
        mode === "admin" ? skip : safe("Service requests", () => {
          let q = supabase.from("service_requests_visible")
            .select("id", { count: "exact", head: true });
          if (userId) q = q.eq("assigned_to", userId);
          return q;
        }, (r) => r.count ?? 0),
        // Own timesheet/expense shortcuts — counts only, never amounts.
        employee && userId ? safe("Timesheet", () =>
          supabase.from("timesheets")
            .select("id", { count: "exact", head: true })
            .eq("profile_id", userId).eq("status", "draft"),
          (r) => r.count ?? 0) : skip,
        employee && userId ? safe("Expenses", () =>
          supabase.from("expenses")
            .select("id", { count: "exact", head: true })
            .eq("profile_id", userId).in("status", ["draft", "submitted"]),
          (r) => r.count ?? 0) : skip,
        // Headcounts: owner/admin/platform only — not fetched otherwise.
        canSeeCounts ? safe("Employees", () => {
          let q = supabase.from("employees")
            .select("id", { count: "exact", head: true })
            .eq("status", "active");
          if (orgId) q = q.eq("org_id", orgId);
          return q;
        }, (r) => r.count ?? 0) : skip,
        canSeeCounts ? safe("Contractors", () => {
          let q = supabase.from("contractors")
            .select("id", { count: "exact", head: true })
            .eq("status", "active");
          if (orgId) q = q.eq("org_id", orgId);
          return q;
        }, (r) => r.count ?? 0) : skip,
      ]);
      if (cancelled) return;
      setUnavailable([...new Set(missing)]);
      setData({
        crm, proposals, inboxRecent, inboxUnread, sellerLeads, tasks,
        tasksCount, requestsAssigned, timesheetDrafts, expensesOpen,
        activeEmployees, activeContractors,
      });
    })();

    return () => { cancelled = true; };
  }, [orgId, mode, userId, employee, canSeeCounts]);

  if (!data) {
    return (
      <section aria-busy="true" aria-label="Loading dashboard summary">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="animate-pulse rounded-xl border border-slate-200 bg-white p-5">
              <div className="h-4 w-24 rounded bg-slate-200" />
              <div className="mt-3 h-8 w-16 rounded bg-slate-200" />
              <div className="mt-3 h-3 w-32 rounded bg-slate-200" />
            </div>
          ))}
        </div>
        <p className="mt-3 text-sm text-slate-500">
          {employee ? "Loading your assigned work…" : "Loading CRM, inbox, proposals and people…"}
        </p>
      </section>
    );
  }

  const now = Date.now();
  // Admin/manager in employee view: views return full rows, so scope to
  // assigned (owner_id) here. A plain member's rows arrive already scoped
  // + value-masked. If owner_id isn't exposed, rows are used as returned.
  const scopeAssigned = <T extends { owner_id?: string | null }>(rows: T[] | null): T[] | null =>
    employee && userId && rows?.some((r) => r.owner_id)
      ? rows.filter((r) => r.owner_id === userId)
      : rows;
  const crmRows = scopeAssigned(data.crm);
  const proposalRows = scopeAssigned(data.proposals);
  const leads = (crmRows ?? []).filter((c) => c.kind === "lead");
  const openLeads = leads.filter((c) => !["won", "lost"].includes(c.status));
  const crmPipeline = openLeads.reduce(
    (s, c) => s + Number(c.estimated_value ?? 0), 0
  );
  const proposals = proposalRows ?? [];
  const proposalPipeline = proposals
    .filter((p) => OPEN_PROPOSALS.includes(p.status))
    .reduce((s, p) => s + Number(p.estimated_value ?? 0), 0);
  const won = proposals.filter((p) => p.status === "won").length;
  const lost = proposals.filter((p) => p.status === "lost").length;
  const winRate = won + lost ? Math.round((won / (won + lost)) * 100) : null;
  const actionable = proposals.filter((p) =>
    ACTIONABLE_PROPOSALS.includes(p.status)
  );
  const dueIn14 = actionable.filter((p) => {
    if (!p.due_at) return false;
    const t = new Date(p.due_at).getTime();
    return t >= now && t <= now + 14 * DAY_MS;
  }).length;
  const overdueProposals = actionable.filter(
    (p) => p.due_at && new Date(p.due_at).getTime() < now
  ).length;
  const upcomingDeadlines = actionable
    .filter((p) => p.due_at)
    .sort(
      (a, b) =>
        new Date(a.due_at as string).getTime() -
        new Date(b.due_at as string).getTime()
    )
    .slice(0, 7);

  const pipelineKnown = crmRows !== null || proposalRows !== null;
  const pipelineValue =
    (crmRows ? crmPipeline : 0) + (proposalRows ? proposalPipeline : 0);
  const openProposals = proposals.filter((p) => OPEN_PROPOSALS.includes(p.status)).length;
  const assigned = manager || employee ? "Assigned " : "";

  type Kpi = {
    label: string; value: string; sub: string; href: string;
    icon: React.ReactNode; accent?: boolean;
  };
  const crmKpi: Kpi = {
    label: `${assigned}CRM leads open`,
    value: crmRows ? String(openLeads.length) : "—",
    sub: crmRows
      ? employee || manager
        ? `${leads.length} assigned leads total`
        : `${leads.length} leads total`
      : "CRM unavailable",
    href: "/crm",
    icon: <ListTodo className="h-5 w-5" aria-hidden="true" />,
  };
  const proposalsDueKpi: Kpi = {
    label: `${assigned}proposals due ≤14 days`,
    value: proposalRows ? String(dueIn14) : "—",
    sub: !proposalRows
      ? "Proposals unavailable"
      : overdueProposals
        ? `Draft / in review · ${overdueProposals} overdue`
        : "Draft / in review",
    href: "/proposals",
    icon: <CalendarClock className="h-5 w-5" aria-hidden="true" />,
    accent: dueIn14 > 0 || overdueProposals > 0,
  };
  const contractsKpi: Kpi = {
    label: employee || manager ? "Assigned contracts" : "Contracts",
    value: String(contractsCount),
    sub: employee || manager ? "Assigned to you" : "All contracts on file",
    href: "/contracts",
    icon: <FileText className="h-5 w-5" aria-hidden="true" />,
  };
  const tasksKpi: Kpi = {
    label: "My open tasks",
    value: data.tasksCount === null ? "—" : String(data.tasksCount),
    sub: data.tasksCount === null ? "Tasks unavailable" : "Assigned to you",
    href: "/crm",
    icon: <ListTodo className="h-5 w-5" aria-hidden="true" />,
    accent: (data.tasksCount ?? 0) > 0,
  };
  const requestsKpi: Kpi = {
    label: "Requests assigned",
    value: data.requestsAssigned === null ? "—" : String(data.requestsAssigned),
    sub: data.requestsAssigned === null ? "Requests unavailable" : "Assigned to you",
    href: "/requests",
    icon: <Inbox className="h-5 w-5" aria-hidden="true" />,
  };
  const pipelineKpi: Kpi = {
    // Dollar values: admin (org-wide) and manager (assigned) only.
    label: manager ? "Assigned pipeline value" : "Pipeline value",
    value: pipelineKnown ? fmtMoney(pipelineValue) : "—",
    sub: pipelineKnown
      ? `CRM ${crmRows ? fmtMoney(crmPipeline) : "—"} + proposals ${
          proposalRows ? fmtMoney(proposalPipeline) : "—"
        }`
      : "CRM and proposals unavailable",
    href: "/proposals",
    icon: <DollarSign className="h-5 w-5" aria-hidden="true" />,
    accent: true,
  };
  const inboxKpi: Kpi = {
    label: "Inbox unread",
    value: data.inboxUnread === null ? "—" : String(data.inboxUnread),
    sub: data.inboxUnread === null ? "Inbox unavailable" : "Website messages to triage",
    href: "/inbox",
    icon: <Inbox className="h-5 w-5" aria-hidden="true" />,
    accent: (data.inboxUnread ?? 0) > 0,
  };
  const wonLostKpi: Kpi = {
    label: manager ? "Assigned won / lost" : "Won / Lost",
    value: proposalRows ? `${won}W · ${lost}L` : "—",
    sub: !proposalRows
      ? "Proposals unavailable"
      : winRate === null
        ? "Win rate — (none decided yet)"
        : `${winRate}% win rate`,
    href: "/proposals",
    icon: <Trophy className="h-5 w-5" aria-hidden="true" />,
  };

  const kpis: Kpi[] = employee
    ? [
        tasksKpi,
        contractsKpi,
        {
          label: "Proposals assigned",
          value: proposalRows ? String(openProposals) : "—",
          sub: proposalRows
            ? `${proposals.length} assigned total · count only`
            : "Proposals unavailable",
          href: "/proposals",
          icon: <FileText className="h-5 w-5" aria-hidden="true" />,
        },
        requestsKpi,
        crmKpi,
        proposalsDueKpi,
        {
          label: "My timesheet drafts",
          value: data.timesheetDrafts === null ? "—" : String(data.timesheetDrafts),
          sub: data.timesheetDrafts === null ? "Open My Work" : "Draft entries to finish",
          href: "/my-work",
          icon: <CalendarClock className="h-5 w-5" aria-hidden="true" />,
        },
        {
          label: "My open expenses",
          value: data.expensesOpen === null ? "—" : String(data.expensesOpen),
          sub: data.expensesOpen === null ? "Open Expenses" : "Draft / submitted by you",
          href: "/expenses",
          icon: <Receipt className="h-5 w-5" aria-hidden="true" />,
        },
      ]
    : manager
      ? [
          crmKpi, inboxKpi, proposalsDueKpi, wonLostKpi,
          pipelineKpi, contractsKpi, requestsKpi, tasksKpi,
        ]
      : [
          crmKpi,
          inboxKpi,
          proposalsDueKpi,
          wonLostKpi,
          pipelineKpi,
          {
            label: "Active employees",
            value: data.activeEmployees === null ? "—" : String(data.activeEmployees),
            sub: data.activeEmployees === null ? "Employees unavailable" : "On the roster",
            href: "/employees",
            icon: <Users className="h-5 w-5" aria-hidden="true" />,
          },
          {
            label: "Active contractors",
            value: data.activeContractors === null ? "—" : String(data.activeContractors),
            sub: data.activeContractors === null ? "Contractors unavailable" : "Ready for assignments",
            href: "/contractors",
            icon: <Briefcase className="h-5 w-5" aria-hidden="true" />,
          },
          contractsKpi,
        ];

  const proposalBars = PROPOSAL_STATUSES.map((s) => ({
    label: s.replaceAll("_", " "),
    count: proposals.filter((p) => p.status === s).length,
  }));
  const leadBars = [
    ...LEAD_STATUSES,
    ...["active", "inactive"].filter((s) =>
      leads.some((c) => c.status === s)
    ),
  ].map((s) => ({
    label: s,
    count: leads.filter((c) => c.status === s).length,
  }));

  return (
    <div className="space-y-8">
      {unavailable.length > 0 && (
        <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Some dashboard data is unavailable ({unavailable.join(", ")}) — the
          matching migration may not be applied to this Supabase project yet,
          or your role cannot read it. Everything else is live.
        </p>
      )}

      {/* KPI cards */}
      <section aria-label="Key numbers">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {kpis.map((k) => (
            <Link
              key={k.label}
              href={k.href}
              prefetch={false}
              aria-label={`${k.label}: ${k.value}. ${k.sub}. Open ${k.href.slice(1)}.`}
              className="group rounded-xl border border-slate-200 bg-white p-5 shadow-sm transition hover:border-emerald-600 hover:shadow focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
            >
              <span className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  {k.label}
                </span>
                <span className={k.accent ? "text-emerald-700" : "text-[#0a1f44]"}>
                  {k.icon}
                </span>
              </span>
              <span
                className={`mt-1 block text-3xl font-bold tracking-tight ${
                  k.accent ? "text-emerald-700" : "text-[#0a1f44]"
                }`}
              >
                {k.value}
              </span>
              <span className="mt-1 block text-xs text-slate-500 group-hover:text-slate-700">
                {k.sub}
              </span>
            </Link>
          ))}
        </div>
      </section>

      {/* Charts */}
      <div className="grid gap-6 lg:grid-cols-2">
        <StatusBarChart
          title={employee || manager ? "Assigned proposals by status" : "Proposals by status"}
          href="/proposals"
          rows={proposalBars}
          barClass="bg-[#0a1f44]"
          emptyText={
            proposalRows
              ? employee || manager ? "No proposals assigned to you yet." : "No proposals yet."
              : "Proposals unavailable — migration may not be applied yet."
          }
        />
        <StatusBarChart
          title={employee || manager ? "Assigned CRM leads by status" : "CRM leads by status"}
          href="/crm"
          rows={leadBars}
          barClass="bg-emerald-700"
          emptyText={
            crmRows
              ? employee || manager ? "No CRM leads assigned to you yet." : "No CRM leads yet."
              : "CRM unavailable — migration may not be applied yet."
          }
        />
      </div>

      {/* Recent activity + deadlines + tasks */}
      <div className="grid items-start gap-6 lg:grid-cols-2">
        {!employee && (
        <DashboardListCard title="Recent inbox" href="/inbox" linkLabel="Open inbox">
          {data.inboxRecent === null ? (
            <EmptyLine text="Inbox unavailable — migration may not be applied yet, or managers only." />
          ) : data.inboxRecent.length === 0 ? (
            <EmptyLine text="No messages yet. Public contact-form submissions appear here." />
          ) : (
            <ul className="divide-y">
              {data.inboxRecent.map((m) => (
                <li key={m.id} className="py-3">
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    <Link
                      href="/inbox" prefetch={false}
                      className={`text-[#0a1f44] hover:underline ${
                        m.status === "unread" ? "font-bold" : "font-semibold"
                      }`}
                    >
                      {m.name}
                    </Link>
                    <MiniBadge text={m.status} />
                    <span className="ml-auto text-xs text-slate-500">
                      {fmtDay(m.created_at)}
                    </span>
                  </span>
                  <span className="block truncate text-sm text-slate-500">
                    {[m.company, m.service ?? m.subject].filter(Boolean).join(" · ") ||
                      m.message}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </DashboardListCard>
        )}

        {!employee && (
        <div id="seller-leads" className="scroll-mt-6"><DashboardListCard title={manager ? "Assigned seller leads" : "Recent seller leads"}>
          {data.sellerLeads === null ? (
            <EmptyLine text="Seller leads unavailable — migration may not be applied yet, or platform admins only." />
          ) : data.sellerLeads.length === 0 ? (
            <EmptyLine text="No seller leads yet. Property-evaluation submissions appear here." />
          ) : (
            <ul className="divide-y">
              {data.sellerLeads.map((s) => {
                const name = [s.first_name, s.last_name].filter(Boolean).join(" ");
                const place = [s.property_address, s.city, s.state]
                  .filter(Boolean).join(", ");
                return (
                  <li key={s.id} className="py-3">
                    <span className="flex flex-wrap items-baseline gap-x-2">
                      <Home className="h-4 w-4 shrink-0 self-center text-emerald-700" aria-hidden="true" />
                      <span className="font-semibold text-[#0a1f44]">
                        {name || place || "Seller lead"}
                      </span>
                      <span className="ml-auto text-xs text-slate-500">
                        {fmtDay(s.created_at)}
                      </span>
                    </span>
                    <span className="block truncate text-sm text-slate-500">
                      {[
                        name ? place : null,
                        canSeeValues && s.asking_price != null
                          ? `Asking ${fmtMoney(Number(s.asking_price))}`
                          : null,
                        s.sell_timeline,
                      ].filter(Boolean).join(" · ") || "—"}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </DashboardListCard></div>
        )}

        <DashboardListCard
          title={employee || manager ? "Upcoming assigned proposal deadlines" : "Upcoming proposal deadlines"}
          href="/proposals"
          linkLabel="Open proposals"
        >
          {proposalRows === null ? (
            <EmptyLine text="Proposals unavailable — migration may not be applied yet." />
          ) : upcomingDeadlines.length === 0 ? (
            <EmptyLine text={employee || manager ? "No assigned draft / in-review proposals with a due date." : "No draft / in-review proposals with a due date."} />
          ) : (
            <ul className="divide-y">
              {upcomingDeadlines.map((p) => {
                const days = Math.ceil(
                  (new Date(p.due_at as string).getTime() - now) / DAY_MS
                );
                const urgency =
                  days <= 3
                    ? "border-l-4 border-l-red-600 bg-red-50"
                    : days <= 7
                      ? "border-l-4 border-l-amber-500 bg-amber-50"
                      : "border-l-4 border-l-slate-200";
                const when =
                  days < 0
                    ? `overdue ${Math.abs(days)}d`
                    : days === 0
                      ? "due today"
                      : `in ${days}d`;
                return (
                  <li key={p.id} className={`px-3 py-3 ${urgency}`}>
                    <span className="flex flex-wrap items-baseline gap-x-2">
                      <Link
                        href="/proposals" prefetch={false}
                        className="font-semibold text-[#0a1f44] hover:underline"
                      >
                        {p.title}
                      </Link>
                      <MiniBadge text={p.status} />
                      <span
                        className={`ml-auto text-xs font-bold ${
                          days <= 3
                            ? "text-red-700"
                            : days <= 7
                              ? "text-amber-800"
                              : "text-slate-500"
                        }`}
                      >
                        {when}
                      </span>
                    </span>
                    <span className="block text-sm text-slate-500">
                      {[p.agency, `Due ${fmtDayTime(p.due_at)}`]
                        .filter(Boolean).join(" · ")}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </DashboardListCard>

        <DashboardListCard title={employee || manager ? "My tasks due" : "CRM tasks due"} href="/crm" linkLabel="Open CRM">
          {data.tasks === null ? (
            <EmptyLine text="CRM tasks unavailable — migration may not be applied yet." />
          ) : data.tasks.length === 0 ? (
            <EmptyLine text={employee || manager ? "No open tasks assigned to you." : "No open CRM tasks."} />
          ) : (
            <ul className="divide-y">
              {data.tasks.map((t) => {
                const overdue =
                  !!t.due_date &&
                  new Date(`${t.due_date}T23:59:59`).getTime() < now;
                return (
                  <li key={t.id} className="flex items-baseline gap-2 py-3">
                    <span className="min-w-0">
                      <Link
                        href="/crm" prefetch={false}
                        className="font-semibold text-[#0a1f44] hover:underline"
                      >
                        {t.title}
                      </Link>
                      <span
                        className={`block text-xs ${
                          overdue ? "font-bold text-red-700" : "text-slate-500"
                        }`}
                      >
                        {t.due_date
                          ? `${overdue ? "Overdue — was due " : "Due "}${fmtDay(t.due_date)}`
                          : "No due date"}
                      </span>
                    </span>
                    {t.priority && (
                      <span className="ml-auto shrink-0">
                        <MiniBadge text={t.priority} />
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </DashboardListCard>
      </div>
    </div>
  );
}

function DashboardListCard({
  title, href, linkLabel, children,
}: {
  title: string; href?: string; linkLabel?: string; children: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h2 className="text-lg font-semibold text-[#0a1f44]">{title}</h2>
        {href && (
          <Link
            href={href} prefetch={false}
            className="shrink-0 text-sm font-semibold text-emerald-700 hover:underline"
          >
            {linkLabel ?? "View all"} →
          </Link>
        )}
      </div>
      {children}
    </section>
  );
}

function EmptyLine({ text }: { text: string }) {
  return <p className="py-6 text-center text-sm text-slate-500">{text}</p>;
}

function MiniBadge({ text }: { text: string }) {
  const t = text.toLowerCase();
  const color =
    ["won", "active", "high"].includes(t)
      ? "bg-emerald-100 text-emerald-800"
      : ["lost", "overdue"].includes(t)
        ? "bg-red-100 text-red-800"
        : ["unread", "new", "submitted", "in_review"].includes(t)
          ? "bg-amber-100 text-amber-800"
          : "bg-slate-100 text-slate-700";
  return (
    <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-semibold capitalize ${color}`}>
      {text.replaceAll("_", " ")}
    </span>
  );
}

/** Simple accessible bar chart: visual divs (role="img" + summary label for
 *  assistive tech) backed by a screen-reader-only data table. */
function StatusBarChart({
  title, href, rows, barClass, emptyText,
}: {
  title: string;
  href: string;
  rows: { label: string; count: number }[];
  barClass: string;
  emptyText: string;
}) {
  const total = rows.reduce((s, r) => s + r.count, 0);
  const max = Math.max(1, ...rows.map((r) => r.count));
  const summary =
    total === 0
      ? `${title}: no records.`
      : `${title}: ${rows.map((r) => `${r.label} ${r.count}`).join(", ")}. Total ${total}.`;
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
      <div className="mb-4 flex items-baseline justify-between gap-3">
        <h2 className="text-lg font-semibold text-[#0a1f44]">{title}</h2>
        <Link
          href={href} prefetch={false}
          className="shrink-0 text-sm font-semibold text-emerald-700 hover:underline"
        >
          View all →
        </Link>
      </div>
      {total === 0 ? (
        <EmptyLine text={emptyText} />
      ) : (
        <>
          <div role="img" aria-label={summary}>
            <div aria-hidden="true" className="space-y-2">
              {rows.map((r) => (
                <div key={r.label} className="flex items-center gap-3 text-sm">
                  <span className="w-24 shrink-0 capitalize text-slate-600">
                    {r.label}
                  </span>
                  <span className="h-5 flex-1 overflow-hidden rounded bg-slate-100">
                    <span
                      className={`block h-full rounded ${barClass}`}
                      style={{
                        width: r.count
                          ? `${Math.max(4, (r.count / max) * 100)}%`
                          : "0%",
                      }}
                    />
                  </span>
                  <span className="w-8 shrink-0 text-right font-semibold text-[#0a1f44]">
                    {r.count}
                  </span>
                </div>
              ))}
            </div>
          </div>
          <table className="sr-only">
            <caption>{title}</caption>
            <thead>
              <tr>
                <th scope="col">Status</th>
                <th scope="col">Count</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.label}>
                  <th scope="row">{r.label}</th>
                  <td>{r.count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
