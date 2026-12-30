"use client";

// Award & Kickoff — post-win operations panel on the contract detail page.
//
// Shows, in one full-width navy/green panel: source proposal + award
// details, delivery model (self_performed / subcontracted / mixed) with
// employee crew assignments (contract_employee_assignments) and/or the
// contractor assignment, timesheet labor hours/cost for the contract,
// kickoff checklist (contract_kickoff_checklist), milestones/progress link,
// invoice schedule (contract_invoice_schedule) with a create-draft-
// invoice action reusing POST /api/invoices, compliance/reporting
// obligations (contract_compliance_obligations), and a profit summary
// (contract_profitability, labor-inclusive) linking to the full
// QuoteProfitPanel below.
//
// Migration 0033 owns the three post-win tables (+ delivery_model +
// contract_employee_assignments). Until it runs, each missing section
// degrades to a "run migration 0033" note and everything else (award,
// contractor, crew-if-present, labor, milestones, profit, existing
// invoices) keeps working. Reads use select("*") + alias picking and
// writes try canonical columns then fallbacks, so small naming
// differences in 0033 do not break the panel.
//
// Visibility: admin all · manager assigned only (RLS/views scope rows;
// this panel only mirrors) · employee no dollars — invoice schedule,
// amounts, labor cost and profit are not rendered (and the
// profitability/invoices queries are not even made) without
// canSeeValues. Crew/contractor add-remove and invoice creation are
// admin/manager (canSeeValues); checklist/compliance toggles are open
// to anyone who can see the contract, RLS is the real gate.

import { useCallback, useEffect, useId, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle, CalendarClock, CheckCircle2, ClipboardCheck, FileText,
  Loader2, Plus, Receipt, Rocket, ShieldCheck, Trash2, TrendingUp,
  Users, Wrench,
} from "lucide-react";
import {
  supabase, input, label, btnPrimary, btnGreen, btnGhost, Badge, money, fmtDate,
} from "@/app/components/backoffice/shared";
import { invoiceApi, invoiceLabel, normalizeInvoice } from "@/lib/invoices/invoice";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
type DeliveryModel = "self_performed" | "subcontracted" | "mixed" | null;

const control = `${input} min-h-11`;
const sectionCls =
  "rounded-xl border border-slate-200 bg-white p-4 sm:p-5 dark:border-white/10 dark:bg-white/5";
const h3Cls =
  "flex flex-wrap items-center gap-2 text-sm font-bold uppercase tracking-wide text-[#0a1f44] dark:text-white";
const linkCls =
  "inline-flex min-h-11 items-center font-semibold text-emerald-700 underline hover:text-emerald-800 dark:text-emerald-400";

const pick = (r: Row | null | undefined, keys: string[]) => {
  if (!r) return null;
  for (const k of keys) if (r[k] != null && r[k] !== "") return r[k];
  return null;
};
const str = (v: unknown) => (v == null || v === "" ? null : String(v));
const num = (v: unknown) => {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const dateOnly = (v: unknown) => (v ? String(v).slice(0, 10) : null);
const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const isMissingTable = (e: { code?: string; message?: string } | null | undefined) =>
  !!e &&
  (e.code === "42P01" ||
    e.code === "PGRST205" ||
    /does not exist|schema cache|relation .* not found|could not find the table/i.test(e.message ?? ""));
const isColumnError = (e: { code?: string; message?: string } | null | undefined) =>
  !!e &&
  (e.code === "42703" ||
    e.code === "PGRST204" ||
    /column .* does not exist|could not find the .* column|schema cache/i.test(e.message ?? ""));

const DONE_STATUSES = ["done", "completed", "complete", "submitted", "filed", "paid", "invoiced", "waived", "cancelled", "canceled", "skipped", "removed", "na", "void"];
function rowStatus(r: Row): string {
  const s = str(pick(r, ["status", "state"]))?.toLowerCase();
  if (s) return s;
  if (r.is_done === true || r.done === true || r.completed === true || r.completed_at) return "done";
  return "pending";
}
const isDone = (r: Row) => DONE_STATUSES.includes(rowStatus(r));
const rowTitle = (r: Row, fallback: string) =>
  str(pick(r, ["title", "name", "label", "description", "obligation", "task"])) ?? fallback;
const rowDue = (r: Row) =>
  dateOnly(pick(r, ["due_date", "next_due_date", "planned_date", "scheduled_date", "date", "deadline", "due_at"]));
const isOverdue = (r: Row) => {
  const d = rowDue(r);
  return !!d && d < todayIso() && !isDone(r);
};
function normalizeModel(v: unknown): DeliveryModel {
  const s = str(v)?.toLowerCase().replace(/[\s-]+/g, "_");
  if (!s) return null;
  if (["self_performed", "self_perform", "in_house", "internal", "own_crew", "crew"].includes(s)) return "self_performed";
  if (["subcontracted", "subcontractor", "contractor", "sub"].includes(s)) return "subcontracted";
  if (["mixed", "hybrid", "both"].includes(s)) return "mixed";
  return null;
}
const MODEL_LABEL: Record<Exclude<DeliveryModel, null>, string> = {
  self_performed: "Self-performed (own crew)",
  subcontracted: "Subcontracted",
  mixed: "Mixed (crew + contractor)",
};
const clean = (o: Row): Row =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== ""));

/**
 * Try write variants in order; only a column-shape error falls through
 * to the next variant. Returns the first success (or the last error).
 */
async function tryVariants(
  variants: Row[],
  run: (payload: Row) => PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>,
): Promise<{ data: unknown; error: { code?: string; message?: string } | null }> {
  let last: { data: unknown; error: { code?: string; message?: string } | null } = { data: null, error: null };
  for (const v of variants) {
    last = await run(clean(v));
    if (!last.error) return last;
    if (!isColumnError(last.error)) return last;
  }
  return last;
}

function MigrationNote({ what }: { what: string }) {
  return (
    <p role="status" className="mt-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
      {what} is not set up in this database yet — run migration{" "}
      <span className="font-semibold">0033</span> (post-win operations), then reload.
      Everything else on this contract keeps working.
    </p>
  );
}

function DueBadge({ row }: { row: Row }) {
  const due = rowDue(row);
  if (!due) return null;
  return (
    <span className={`text-xs ${isOverdue(row) ? "font-bold text-red-700" : "text-slate-500"}`}>
      {isOverdue(row) ? "Overdue · " : "Due "}
      {fmtDate(due)}
    </span>
  );
}

export default function AwardKickoffPanel({
  contractId,
  orgId,
  proposalId,
  contractorId,
  vendorName,
  canSeeValues,
  isAdmin,
}: {
  contractId: string;
  orgId: string | null;
  proposalId: string | null;
  contractorId: string | null;
  vendorName: string | null;
  canSeeValues: boolean;
  isAdmin: boolean;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const [contract, setContract] = useState<Row | null>(null);
  const [proposal, setProposal] = useState<Row | null>(null);
  const [contractor, setContractor] = useState<Row | null>(null);
  const [assignments, setAssignments] = useState<Row[]>([]);
  const [crew, setCrew] = useState<Row[]>([]);
  const [crewMissing, setCrewMissing] = useState(false);
  const [employees, setEmployees] = useState<Row[]>([]);
  const [timesheets, setTimesheets] = useState<Row[]>([]);
  const [timesheetsUnavailable, setTimesheetsUnavailable] = useState(false);
  const [milestones, setMilestones] = useState<Row[]>([]);
  const [kickoff, setKickoff] = useState<Row[]>([]);
  const [kickoffMissing, setKickoffMissing] = useState(false);
  const [kickoffTable, setKickoffTable] = useState("contract_kickoff_checklist");
  const [schedule, setSchedule] = useState<Row[]>([]);
  const [scheduleMissing, setScheduleMissing] = useState(false);
  const [compliance, setCompliance] = useState<Row[]>([]);
  const [complianceMissing, setComplianceMissing] = useState(false);
  const [invoices, setInvoices] = useState<Row[]>([]);
  const [profit, setProfit] = useState<Row | null>(null);
  const [modelOverride, setModelOverride] = useState<DeliveryModel>(null);

  const [showKickoffForm, setShowKickoffForm] = useState(false);
  const [kickoffForm, setKickoffForm] = useState({ title: "", due_date: "", description: "" });
  const [showComplianceForm, setShowComplianceForm] = useState(false);
  const [complianceForm, setComplianceForm] = useState({ title: "", due_date: "", description: "" });
  const [showScheduleForm, setShowScheduleForm] = useState(false);
  const [scheduleForm, setScheduleForm] = useState({ title: "", planned_date: "", amount: "" });
  const [crewForm, setCrewForm] = useState({ employee_id: "", role: "crew", start_date: "" });

  const load = useCallback(async () => {
    const [
      contractRes, proposalRes, contractorRes, assignRes, crewRes,
      milestoneRes, scheduleRes, complianceRes, invoiceRes, profitRes,
    ] = await Promise.all([
      supabase.from("contracts_visible").select("*").eq("id", contractId).maybeSingle(),
      proposalId
        ? supabase.from("proposals_visible").select("*").eq("id", proposalId).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      contractorId
        ? supabase.from("contractors").select("id,company_name,contact_name,status").eq("id", contractorId).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      supabase.from("contractor_assignments").select("*").eq("contract_id", contractId)
        .order("created_at", { ascending: false }).limit(20),
      supabase.from("contract_employee_assignments").select("*").eq("contract_id", contractId).limit(100),
      supabase.from("contract_milestones").select("id,title,status,due_date")
        .eq("contract_id", contractId).order("due_date", { ascending: true, nullsFirst: false }),
      canSeeValues
        ? supabase.from("contract_invoice_schedule").select("*").eq("contract_id", contractId).limit(100)
        : Promise.resolve({ data: [], error: null }),
      supabase.from("contract_compliance_obligations").select("*").eq("contract_id", contractId).limit(100),
      canSeeValues
        ? supabase.from("invoices")
            .select("id,invoice_number,status,total_cents,due_date,issue_date,contract_id")
            .eq("contract_id", contractId).order("created_at", { ascending: false }).limit(20)
        : Promise.resolve({ data: [], error: null }),
      canSeeValues
        ? supabase.from("contract_profitability").select("*").eq("contract_id", contractId).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
    ]);
    // 0033 delivery_model/award_number live on contracts (not in
    // contracts_visible); base-table select is admin/manager-owner, so
    // only query it for dollar-seeing staff and ignore any error —
    // employees get the model from proposals_visible / inference.
    let contractExtra: Row | null = null;
    if (canSeeValues) {
      const extra = await supabase.from("contracts")
        .select("delivery_model,award_number,contractor_required,crew_required")
        .eq("id", contractId).maybeSingle();
      if (!extra.error) contractExtra = extra.data as Row;
    }

    // Kickoff checklist (0033 contract_kickoff_checklist, keyed by
    // contract); fall back to the proposal_kickoff_tasks name/shape if
    // that is what a database has.
    let kickoffRows: Row[] = [];
    let kickoffGone = false;
    let kickoffTbl = "contract_kickoff_checklist";
    const checklistRes = await supabase.from("contract_kickoff_checklist")
      .select("*").eq("contract_id", contractId)
      .order("sort_order", { ascending: true }).limit(100);
    if (!checklistRes.error) {
      kickoffRows = (checklistRes.data ?? []) as Row[];
    } else if (isMissingTable(checklistRes.error)) {
      const legacy = proposalId
        ? await supabase.from("proposal_kickoff_tasks").select("*")
            .or(`contract_id.eq.${contractId},proposal_id.eq.${proposalId}`).limit(100)
        : await supabase.from("proposal_kickoff_tasks").select("*")
            .eq("contract_id", contractId).limit(100);
      if (!legacy.error) {
        kickoffRows = (legacy.data ?? []) as Row[];
        kickoffTbl = "proposal_kickoff_tasks";
      } else kickoffGone = true;
    }
    setKickoffTable(kickoffTbl);

    // Labor: timesheets linked to this contract (0032 contract_id).
    let tsRows: Row[] = [];
    let tsUnavailable = false;
    const ts = await supabase.from("timesheets")
      .select("id,employee_id,profile_id,hours,status,work_date,entry_type")
      .eq("contract_id", contractId).limit(2000);
    if (!ts.error) tsRows = (ts.data ?? []) as Row[];
    else if (isColumnError(ts.error)) {
      const retry = await supabase.from("timesheets")
        .select("id,employee_id,profile_id,hours,status,work_date")
        .eq("contract_id", contractId).limit(2000);
      if (!retry.error) tsRows = (retry.data ?? []) as Row[];
      else tsUnavailable = true;
    } else tsUnavailable = true;

    // Employee directory for crew names + the add-crew picker. RLS may
    // scope this; names already on assignment rows are the fallback.
    let employeeRows: Row[] = [];
    if (canSeeValues || crewRes.data?.length) {
      const emp = await supabase.from("employees")
        .select("id,full_name,job_title,status").order("full_name").limit(500);
      if (!emp.error) employeeRows = (emp.data ?? []) as Row[];
    }

    setContract(contractRes.data ? { ...(contractRes.data as Row), ...(contractExtra ?? {}) } : contractExtra);
    setProposal((proposalRes.data as Row) ?? null);
    setContractor((contractorRes.data as Row) ?? null);
    setAssignments(assignRes.error ? [] : ((assignRes.data ?? []) as Row[]));
    setCrewMissing(isMissingTable(crewRes.error));
    setCrew(crewRes.error ? [] : ((crewRes.data ?? []) as Row[]));
    setEmployees(employeeRows);
    setTimesheets(tsRows);
    setTimesheetsUnavailable(tsUnavailable);
    setMilestones(milestoneRes.error ? [] : ((milestoneRes.data ?? []) as Row[]));
    setKickoff(kickoffRows);
    setKickoffMissing(kickoffGone);
    setScheduleMissing(isMissingTable(scheduleRes.error));
    // Unified schedule table (0033+0038): recurring-billing rows
    // (recurring_id set) belong to the Billing panel, not the award
    // schedule. Filter client-side so a pre-0038 database (no
    // recurring_id column) still loads its award rows.
    setSchedule(scheduleRes.error ? [] : ((scheduleRes.data ?? []) as Row[])
      .filter((r) => r.recurring_id == null));
    setComplianceMissing(isMissingTable(complianceRes.error));
    setCompliance(complianceRes.error ? [] : ((complianceRes.data ?? []) as Row[]));
    setInvoices(invoiceRes.error ? [] : ((invoiceRes.data ?? []) as Row[]));
    setProfit(profitRes.error ? null : ((profitRes.data as Row) ?? null));
    setLoading(false);
  }, [contractId, proposalId, contractorId, canSeeValues]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  // ---- Derived -------------------------------------------------------------
  const storedModel = normalizeModel(
    pick(contract, ["delivery_model", "fulfillment_model", "performance_model"]) ??
    pick(proposal, ["delivery_model"]),
  );
  const activeCrew = crew.filter((c) => !["removed", "cancelled", "canceled", "ended"].includes(rowStatus(c)));
  const hasContractor = Boolean(contractorId || vendorName || assignments.some((a) => rowStatus(a) !== "cancelled"));
  const inferredModel: DeliveryModel =
    activeCrew.length && hasContractor ? "mixed"
    : activeCrew.length ? "self_performed"
    : hasContractor ? "subcontracted"
    : null;
  const model = modelOverride ?? storedModel ?? inferredModel;
  const crewRequired = model === "self_performed" || model === "mixed";
  const contractorRequired = model === "subcontracted" || model === "mixed";

  const employeeName = useCallback(
    (id: unknown, row?: Row) => {
      const onRow = row ? str(pick(row, ["employee_name", "full_name", "name"])) : null;
      if (onRow) return onRow;
      const e = employees.find((x) => x.id === id);
      return str(e?.full_name) ?? "Crew member";
    },
    [employees],
  );

  const labor = useMemo(() => {
    const work = timesheets.filter((t) => (str(t.entry_type) ?? "work") === "work");
    const sum = (rows: Row[]) => rows.reduce((s, t) => s + (num(t.hours) ?? 0), 0);
    const approved = work.filter((t) => ["approved", "paid"].includes(rowStatus(t)));
    const pending = work.filter((t) => rowStatus(t) === "submitted");
    const draft = work.filter((t) => rowStatus(t) === "draft");
    const byEmployee = new Map<string, number>();
    for (const t of approved) {
      const key = str(t.employee_id) ?? str(t.profile_id) ?? "unknown";
      byEmployee.set(key, (byEmployee.get(key) ?? 0) + (num(t.hours) ?? 0));
    }
    return {
      approvedHours: sum(approved), pendingHours: sum(pending), draftHours: sum(draft),
      entries: work.length,
      byEmployee: [...byEmployee.entries()].sort((a, b) => b[1] - a[1]),
    };
  }, [timesheets]);

  const laborCost = num(pick(profit, ["labor_cost", "labor", "labor_amount"]));
  const laborUnrated = num(pick(profit, ["labor_unrated_hours"]));
  const milestonesDone = milestones.filter((m) => rowStatus(m) === "done").length;
  const nextMilestone = milestones.find((m) => rowStatus(m) !== "done" && m.due_date);
  const progress = num(contract?.progress_percentage);
  const awardAmount = num(contract?.final_amount) ?? num(proposal?.award_amount) ?? num(proposal?.awarded_value);
  const sortedKickoff = [...kickoff].sort((a, b) =>
    (num(a.sort_order) ?? 0) - (num(b.sort_order) ?? 0) ||
    String(rowDue(a) ?? "9999").localeCompare(String(rowDue(b) ?? "9999")));
  const sortedCompliance = [...compliance].sort((a, b) =>
    String(rowDue(a) ?? "9999").localeCompare(String(rowDue(b) ?? "9999")));
  const sortedSchedule = [...schedule].sort((a, b) =>
    String(rowDue(a) ?? "9999").localeCompare(String(rowDue(b) ?? "9999")));
  const scheduleAmount = (r: Row) =>
    num(pick(r, ["amount", "planned_amount", "total"])) ??
    (num(r.amount_cents) != null ? (num(r.amount_cents) as number) / 100 : null);
  const anyMissing = kickoffMissing || complianceMissing || crewMissing ||
    (canSeeValues && scheduleMissing);

  // ---- Writes ---------------------------------------------------------------
  async function setDeliveryModel(next: string) {
    if (!next || busy) return;
    setBusy("model"); setError(""); setNotice("");
    const value = next as Exclude<DeliveryModel, null>;
    // Base table first; contracts_visible (INSTEAD OF trigger) as fallback.
    let res = await supabase.from("contracts").update({ delivery_model: value }).eq("id", contractId).select("id");
    if (res.error && !isColumnError(res.error)) {
      res = await supabase.from("contracts_visible").update({ delivery_model: value }).eq("id", contractId).select("id");
    }
    setBusy(null);
    if (res.error || !res.data?.length) {
      setError(
        isColumnError(res.error)
          ? "Delivery model is not in this database yet — run migration 0033, then set it here."
          : `Could not save delivery model${res.error ? `: ${res.error.message}` : " (not assigned to you?)"}.`,
      );
      return;
    }
    setModelOverride(value);
    setNotice(`Delivery model set to ${MODEL_LABEL[value]}.`);
  }

  async function toggleRow(table: string, row: Row, setRows: (fn: (prev: Row[]) => Row[]) => void) {
    if (busy) return;
    const done = isDone(row);
    const now = new Date().toISOString();
    setBusy(`${table}-${row.id}`); setError(""); setNotice("");
    const variants: Row[] = done
      ? [{ status: "pending", completed_at: null }, { status: "pending" },
         { is_done: false, completed_at: null }, { done: false }, { completed: false }]
      : [{ status: "done", completed_at: now }, { status: "completed", completed_at: now },
         { status: "done" }, { is_done: true, completed_at: now }, { done: true }, { completed: true }];
    // completed_at: null must survive clean() for the un-check path.
    const res = await tryVariants(variants, (payload) => {
      const body: Row = { ...payload };
      if (done && variants[0].completed_at === null && "status" in body) body.completed_at = null;
      return supabase.from(table).update(body).eq("id", row.id).select("*");
    });
    setBusy(null);
    if (res.error || !(res.data as Row[] | null)?.length) {
      setError(`Could not update “${rowTitle(row, "item")}”${res.error ? `: ${res.error.message}` : " — it may not be assigned to you."}`);
      return;
    }
    const updated = (res.data as Row[])[0];
    setRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, ...updated } : r)));
  }

  async function addKickoff(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !kickoffForm.title.trim()) return;
    setBusy("kickoff-add"); setError(""); setNotice("");
    const base = {
      org_id: orgId, contract_id: contractId, proposal_id: proposalId,
      title: kickoffForm.title.trim(), description: kickoffForm.description.trim() || null,
      category: "kickoff", due_date: kickoffForm.due_date || null, status: "pending",
      sort_order: kickoff.length + 1,
    };
    const res = await tryVariants(
      [base, { ...base, category: undefined, sort_order: undefined, description: undefined },
       { org_id: orgId, proposal_id: proposalId, title: base.title, due_date: base.due_date, status: "pending" },
       { org_id: orgId, contract_id: contractId, title: base.title, due_date: base.due_date, is_done: false },
       { proposal_id: proposalId, title: base.title, due_date: base.due_date }],
      (payload) => supabase.from(kickoffTable).insert(payload).select("*"),
    );
    setBusy(null);
    if (res.error || !(res.data as Row[] | null)?.length) {
      if (isMissingTable(res.error)) setKickoffMissing(true);
      setError(`Could not add kickoff task${res.error ? `: ${res.error.message}` : ""}.`);
      return;
    }
    setKickoff((prev) => [...prev, (res.data as Row[])[0]]);
    setKickoffForm({ title: "", due_date: "", description: "" });
    setShowKickoffForm(false);
    setNotice("Kickoff task added.");
  }

  async function addCompliance(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !complianceForm.title.trim()) return;
    setBusy("compliance-add"); setError(""); setNotice("");
    const base = {
      org_id: orgId, contract_id: contractId,
      title: complianceForm.title.trim(), description: complianceForm.description.trim() || null,
      due_date: complianceForm.due_date || null, status: "pending",
    };
    const res = await tryVariants(
      [base, { ...base, description: undefined },
       { org_id: orgId, contract_id: contractId, title: base.title, due_date: base.due_date, is_done: false },
       { contract_id: contractId, title: base.title, due_date: base.due_date }],
      (payload) => supabase.from("contract_compliance_obligations").insert(payload).select("*"),
    );
    setBusy(null);
    if (res.error || !(res.data as Row[] | null)?.length) {
      if (isMissingTable(res.error)) setComplianceMissing(true);
      setError(`Could not add obligation${res.error ? `: ${res.error.message}` : ""}.`);
      return;
    }
    setCompliance((prev) => [...prev, (res.data as Row[])[0]]);
    setComplianceForm({ title: "", due_date: "", description: "" });
    setShowComplianceForm(false);
    setNotice("Compliance obligation added.");
  }

  async function addSchedule(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const amount = scheduleForm.amount.trim() === "" ? null : Number(scheduleForm.amount);
    if (!scheduleForm.planned_date) { setError("Planned invoice date is required."); return; }
    if (amount == null || Number.isNaN(amount) || amount <= 0) {
      setError("Planned amount must be more than $0."); return;
    }
    setBusy("schedule-add"); setError(""); setNotice("");
    const title = scheduleForm.title.trim() || str(contract?.title) || "Contract invoice";
    const res = await tryVariants(
      [
        // 0033 shape: label + due_date (billing date) + amount_cents.
        { org_id: orgId, contract_id: contractId, proposal_id: proposalId, label: title,
          due_date: scheduleForm.planned_date, amount_cents: Math.round(amount * 100),
          status: "scheduled", sort_order: schedule.length + 1 },
        { org_id: orgId, contract_id: contractId, title, description: title, planned_date: scheduleForm.planned_date, amount, status: "planned" },
        { contract_id: contractId, label: title, due_date: scheduleForm.planned_date, amount_cents: Math.round(amount * 100) },
      ],
      (payload) => supabase.from("contract_invoice_schedule").insert(payload).select("*"),
    );
    setBusy(null);
    if (res.error || !(res.data as Row[] | null)?.length) {
      if (isMissingTable(res.error)) setScheduleMissing(true);
      setError(`Could not add planned invoice${res.error ? `: ${res.error.message}` : ""}.`);
      return;
    }
    setSchedule((prev) => [...prev, (res.data as Row[])[0]]);
    setScheduleForm({ title: "", planned_date: "", amount: "" });
    setShowScheduleForm(false);
    setNotice("Planned invoice added to the schedule.");
  }

  async function createDraftInvoice(row: Row) {
    if (busy) return;
    const amount = scheduleAmount(row);
    if (amount == null || amount <= 0) { setError("This planned invoice has no amount yet."); return; }
    if (row.invoice_id || ["invoiced", "paid", "draft_created"].includes(rowStatus(row))) {
      setError("A draft invoice was already created for this schedule row."); return;
    }
    const planned = rowDue(row) ?? todayIso();
    if (!window.confirm(
      `Create a DRAFT invoice for ${money(amount)} (planned ${fmtDate(planned)})? ` +
      "It will not be sent — review and send it from Invoices.",
    )) return;
    setBusy(`invoice-${row.id}`); setError(""); setNotice("");
    const termsDays = (() => {
      const m = /net\s*(\d+)/i.exec(str(contract?.payment_terms) ?? "");
      return m ? Number(m[1]) : 30;
    })();
    const due = new Date(`${planned}T12:00:00`);
    due.setDate(due.getDate() + termsDays);
    const dueIso = due.toISOString().slice(0, 10);
    const description = rowTitle(row, str(contract?.title) ?? "Contract services");
    // Reuse the existing invoice create API: server computes totals,
    // inherits client/CRM/proposal links + billing email from the
    // contract, manager force-assigned to self. Draft only.
    const { ok, data } = await invoiceApi("/api/invoices", {
      method: "POST",
      body: {
        contractId,
        proposalId: proposalId ?? undefined,
        issueDate: planned,
        dueDate: dueIso,
        notes: `Created from invoice schedule (${fmtDate(planned)})${contract?.contract_number ? ` for contract ${contract.contract_number}` : ""}.`,
        lineItems: [{ description, quantity: 1, unitAmountCents: Math.round(amount * 100) }],
      },
    });
    if (!ok) {
      setBusy(null);
      setError(
        `Could not create draft invoice: ${str(data.error) ?? "unknown error"}. ` +
        "You can create it manually from Invoices instead.",
      );
      return;
    }
    const invoice = normalizeInvoice((data.invoice as Row) ?? {});
    // Mark the schedule row; failure here never un-creates the draft.
    const mark = await tryVariants(
      [
        { status: "invoiced", invoice_id: invoice.id },
        { status: "draft_created", invoice_id: invoice.id },
        { invoice_id: invoice.id },
        { status: "invoiced" },
      ],
      (payload) => supabase.from("contract_invoice_schedule").update(payload).eq("id", row.id).select("*"),
    );
    setBusy(null);
    if (!mark.error && (mark.data as Row[] | null)?.length) {
      const updated = (mark.data as Row[])[0];
      setSchedule((prev) => prev.map((r) => (r.id === row.id ? { ...r, ...updated } : r)));
    } else {
      setSchedule((prev) => prev.map((r) =>
        r.id === row.id ? { ...r, status: "invoiced", invoice_id: invoice.id } : r));
    }
    setInvoices((prev) => [{ id: invoice.id, invoice_number: invoice.invoice_number, status: "draft", total_cents: Math.round(amount * 100), due_date: dueIso, issue_date: planned }, ...prev]);
    setNotice(`Draft invoice ${invoiceLabel(invoice)} created for ${money(amount)} — review and send it from Invoices.`);
  }

  async function addCrew(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !crewForm.employee_id) return;
    if (activeCrew.some((c) => c.employee_id === crewForm.employee_id)) {
      setError("That crew member is already assigned to this contract."); return;
    }
    setBusy("crew-add"); setError(""); setNotice("");
    const base = {
      org_id: orgId, contract_id: contractId, employee_id: crewForm.employee_id,
      role_on_contract: crewForm.role || "crew", status: "assigned",
      start_date: crewForm.start_date || null,
    };
    const res = await tryVariants(
      [base,
       { ...base, role_on_contract: undefined, start_date: undefined },
       { contract_id: contractId, employee_id: crewForm.employee_id }],
      (payload) => supabase.from("contract_employee_assignments").insert(payload).select("*"),
    );
    setBusy(null);
    if (res.error || !(res.data as Row[] | null)?.length) {
      if (isMissingTable(res.error)) setCrewMissing(true);
      setError(`Could not assign crew member${res.error ? `: ${res.error.message}` : ""}.`);
      return;
    }
    setCrew((prev) => [...prev, (res.data as Row[])[0]]);
    setCrewForm({ employee_id: "", role: "crew", start_date: "" });
    setNotice("Crew member assigned.");
  }

  async function removeCrew(row: Row) {
    if (busy) return;
    if (!window.confirm(`Remove ${employeeName(row.employee_id, row)} from this contract's crew?`)) return;
    setBusy(`crew-${row.id}`); setError(""); setNotice("");
    const del = await supabase.from("contract_employee_assignments").delete().eq("id", row.id).select("id");
    if (del.error || !del.data?.length) {
      // No delete policy: soft-remove via status instead.
      const soft = await tryVariants(
        [{ status: "removed" }, { status: "cancelled" }, { status: "ended" }],
        (payload) => supabase.from("contract_employee_assignments").update(payload).eq("id", row.id).select("*"),
      );
      if (soft.error || !(soft.data as Row[] | null)?.length) {
        setBusy(null);
        setError(`Could not remove crew member${(soft.error ?? del.error) ? `: ${(soft.error ?? del.error)?.message}` : ""}.`);
        return;
      }
      const updated = (soft.data as Row[])[0];
      setCrew((prev) => prev.map((r) => (r.id === row.id ? { ...r, ...updated } : r)));
    } else {
      setCrew((prev) => prev.filter((r) => r.id !== row.id));
    }
    setBusy(null);
    setNotice("Crew member removed from this contract.");
  }

  // ---- Render ---------------------------------------------------------------
  const awardFacts: [string, React.ReactNode][] = [
    ["Contract", contract?.contract_number ?? "—"],
    ...((contract?.award_number ?? proposal?.award_number)
      ? [["Award number", str(contract?.award_number ?? proposal?.award_number)] as [string, React.ReactNode]] : []),
    ["Status", `${str(contract?.status) ?? "—"}${contract?.admin_status ? ` · ${contract.admin_status}` : ""}`],
    ["Awarded", fmtDate(dateOnly(proposal?.award_date) ?? dateOnly(pick(contract, ["awarded_at"])) ?? dateOnly(proposal?.decision_at))],
    ...(canSeeValues ? [["Award amount", money(awardAmount)] as [string, React.ReactNode]] : []),
    ...(canSeeValues && contract?.payment_terms
      ? [["Payment terms", str(contract.payment_terms)] as [string, React.ReactNode]] : []),
    ["Period", contract?.period_start || contract?.period_end
      ? `${fmtDate(dateOnly(contract?.period_start))} – ${fmtDate(dateOnly(contract?.period_end))}` : "—"],
    ["Entity / agency", str(contract?.entity_name) ?? str(proposal?.agency) ?? "—"],
    ...(proposal?.solicitation_number
      ? [["Solicitation", str(proposal.solicitation_number)] as [string, React.ReactNode]] : []),
    ...(canSeeValues && (proposal?.base_period_amount != null || proposal?.options_amount != null)
      ? [["Base / options", `${money(num(proposal?.base_period_amount))} / ${money(num(proposal?.options_amount))}${proposal?.option_years ? ` (${proposal.option_years} option yrs)` : ""}`] as [string, React.ReactNode]] : []),
    ...(proposal?.contracting_officer_name
      ? [["Contracting officer", str(proposal.contracting_officer_name)] as [string, React.ReactNode]] : []),
    ...(proposal?.place_of_performance
      ? [["Place of performance", str(proposal.place_of_performance)] as [string, React.ReactNode]] : []),
    ...(proposal?.invoicing_frequency
      ? [["Invoicing", str(proposal.invoicing_frequency)] as [string, React.ReactNode]] : []),
  ];

  const checklist = (
    rows: Row[],
    setRows: (fn: (prev: Row[]) => Row[]) => void,
    table: string,
    emptyText: string,
  ) => (
    rows.length === 0 ? (
      <p className="mt-3 text-sm text-slate-500">{emptyText}</p>
    ) : (
      <ul className="mt-3 divide-y divide-slate-100 dark:divide-white/10">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
            <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3">
              <input
                type="checkbox"
                className="h-5 w-5 shrink-0 accent-emerald-700"
                checked={isDone(r)}
                disabled={busy === `${table}-${r.id}`}
                onChange={() => toggleRow(table, r, setRows)}
                aria-label={`Mark “${rowTitle(r, "item")}” ${isDone(r) ? "not done" : "done"}`}
              />
              <span className="min-w-0">
                <span className={`block break-words text-sm ${isDone(r) ? "text-slate-400 line-through" : "font-medium text-slate-800 dark:text-slate-100"}`}>
                  {rowTitle(r, "Item")}
                </span>
                {(r.category || r.frequency || r.obligation_type || r.description) && (
                  <span className="block break-words text-xs text-slate-500">
                    {[str(r.category), str(r.obligation_type),
                      r.frequency && r.frequency !== "once" ? str(r.frequency) : null,
                      str(r.description)].filter(Boolean).join(" · ")}
                  </span>
                )}
              </span>
            </label>
            <DueBadge row={r} />
            <Badge text={rowStatus(r)} />
          </li>
        ))}
      </ul>
    )
  );

  const addForm = (
    kind: "kickoff" | "compliance",
    form: { title: string; due_date: string; description: string },
    setForm: (f: { title: string; due_date: string; description: string }) => void,
    onSubmit: (e: React.FormEvent) => void,
    titlePlaceholder: string,
  ) => (
    <form onSubmit={onSubmit} className="mt-3 grid grid-cols-1 gap-3 rounded-lg bg-slate-50 p-3 sm:grid-cols-2 dark:bg-white/5">
      <div className="sm:col-span-2">
        <label htmlFor={`${kind}-title-${uid}`} className={label}>Title *</label>
        <input id={`${kind}-title-${uid}`} required className={control} placeholder={titlePlaceholder}
          value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
      </div>
      <div>
        <label htmlFor={`${kind}-due-${uid}`} className={label}>Due date</label>
        <input id={`${kind}-due-${uid}`} type="date" className={control}
          value={form.due_date} onChange={(e) => setForm({ ...form, due_date: e.target.value })} />
      </div>
      <div>
        <label htmlFor={`${kind}-desc-${uid}`} className={label}>Notes (optional)</label>
        <input id={`${kind}-desc-${uid}`} className={control}
          value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
      </div>
      <div className="sm:col-span-2">
        <button type="submit" className={`${btnGreen} inline-flex min-h-11 items-center gap-2`}
          disabled={busy === `${kind}-add`}>
          {busy === `${kind}-add` ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Plus className="h-4 w-4" aria-hidden />}
          Add
        </button>
      </div>
    </form>
  );

  return (
    <section id="award-kickoff" aria-label="Award and kickoff"
      className="w-full min-w-0 scroll-mt-24 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-white/10 dark:bg-white/5">
      <header className="bg-[#0a1f44] px-4 py-4 text-white sm:px-5">
        <h2 className="flex flex-wrap items-center gap-2 text-lg font-bold">
          <Rocket className="h-5 w-5 text-emerald-400" aria-hidden />
          Award &amp; Kickoff
          {model && (
            <span className="rounded-full bg-emerald-700 px-2.5 py-0.5 text-xs font-semibold">
              {MODEL_LABEL[model]}
            </span>
          )}
        </h2>
        <p className="mt-1 text-sm text-slate-300">
          Post-win operations: award, crew/contractor, kickoff, billing schedule,
          compliance and profit for this contract.
        </p>
        {canSeeValues && (
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <div>
              <label htmlFor={`delivery-model-${uid}`}
                className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-300">
                Delivery model
              </label>
              <select id={`delivery-model-${uid}`} className={`${control} w-auto text-slate-900`}
                value={model ?? ""} disabled={busy === "model"}
                onChange={(e) => setDeliveryModel(e.target.value)}>
                <option value="">{model ? MODEL_LABEL[model] : "Select delivery model"}</option>
                <option value="self_performed">Self-performed (own crew)</option>
                <option value="subcontracted">Subcontracted</option>
                <option value="mixed">Mixed (crew + contractor)</option>
              </select>
            </div>
            {!storedModel && model && (
              <p className="pb-2 text-xs text-slate-300">
                Inferred from current assignments — select to save it on the contract.
              </p>
            )}
          </div>
        )}
      </header>

      <div className="space-y-4 p-4 sm:p-5">
        {error && (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>
        )}
        {notice && (
          <p role="status" className="rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">{notice}</p>
        )}
        {anyMissing && !loading && (
          <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            Some post-win sections need migration <span className="font-semibold">0033</span> in
            this database. Award, assignments, labor, milestones and profit below are live now.
          </p>
        )}

        {loading ? (
          <div className="space-y-3" aria-busy="true" aria-label="Loading award and kickoff">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-11 w-full animate-pulse rounded bg-slate-100" />
            ))}
          </div>
        ) : (
          <>
            {/* Award details + source proposal */}
            <div className={sectionCls}>
              <h3 className={h3Cls}><FileText className="h-4 w-4 text-emerald-700" aria-hidden /> Award details</h3>
              <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 lg:grid-cols-4">
                {awardFacts.map(([k, v]) => (
                  <div key={k} className="min-w-0">
                    <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">{k}</dt>
                    <dd className="mt-0.5 break-words text-sm font-medium text-slate-800 dark:text-slate-100">{v}</dd>
                  </div>
                ))}
              </dl>
              {proposalId ? (
                <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">
                  Source proposal:{" "}
                  <Link href={`/proposals?proposalId=${proposalId}`} className={linkCls}>
                    {str(proposal?.title) ?? "Open proposal"}
                  </Link>
                  {proposal?.status && <> · <Badge text={str(proposal.status) ?? ""} /></>}
                  {canSeeValues && proposal?.awarded_value != null && (
                    <> · awarded {money(num(proposal.awarded_value))}</>
                  )}
                </p>
              ) : (
                <p className="mt-3 text-sm text-slate-500">
                  No source proposal linked. Link one in Contract Information below, or{" "}
                  <Link href="/proposals" className={linkCls}>open Proposals</Link>.
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
              {/* Employee crew */}
              <div className={sectionCls}>
                <h3 className={h3Cls}>
                  <Users className="h-4 w-4 text-emerald-700" aria-hidden /> Employee crew
                  {!crewRequired && model && (
                    <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold normal-case text-slate-600">
                      optional — {MODEL_LABEL[model]}
                    </span>
                  )}
                </h3>
                {crewMissing ? (
                  <MigrationNote what="Crew assignments (contract_employee_assignments)" />
                ) : (
                  <>
                    {crewRequired && activeCrew.length === 0 && (
                      <p role="status" className="mt-3 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                        No crew assigned yet — this contract is {model ? MODEL_LABEL[model].toLowerCase() : "crew-delivered"}.
                      </p>
                    )}
                    {activeCrew.length === 0 ? (
                      <p className="mt-3 text-sm text-slate-500">No crew members assigned to this contract yet.</p>
                    ) : (
                      <ul className="mt-3 divide-y divide-slate-100 dark:divide-white/10">
                        {activeCrew.map((c) => (
                          <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                            <span className="min-w-0 flex-1">
                              <span className="block break-words text-sm font-medium text-slate-800 dark:text-slate-100">
                                {employeeName(c.employee_id, c)}
                              </span>
                              <span className="block text-xs text-slate-500">
                                {[str(pick(c, ["role_on_contract", "role", "title"]))?.replaceAll("_", " "),
                                  c.start_date ? `from ${fmtDate(dateOnly(c.start_date))}` : null,
                                  c.end_date ? `to ${fmtDate(dateOnly(c.end_date))}` : null,
                                ].filter(Boolean).join(" · ") || "Crew"}
                              </span>
                            </span>
                            <Badge text={rowStatus(c)} />
                            {canSeeValues && (
                              <button type="button" disabled={busy === `crew-${c.id}`}
                                onClick={() => removeCrew(c)}
                                aria-label={`Remove ${employeeName(c.employee_id, c)} from crew`}
                                className="inline-flex min-h-11 items-center gap-1 px-2 text-sm font-semibold text-red-700 underline disabled:opacity-50">
                                <Trash2 className="h-4 w-4" aria-hidden /> Remove
                              </button>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                    {canSeeValues && (
                      <form onSubmit={addCrew} className="mt-3 grid grid-cols-1 gap-3 rounded-lg bg-slate-50 p-3 sm:grid-cols-2 dark:bg-white/5">
                        <div className="sm:col-span-2">
                          <label htmlFor={`crew-employee-${uid}`} className={label}>Add crew member</label>
                          <select id={`crew-employee-${uid}`} required className={control}
                            value={crewForm.employee_id}
                            onChange={(e) => setCrewForm({ ...crewForm, employee_id: e.target.value })}>
                            <option value="">Select employee</option>
                            {employees
                              .filter((e) => e.status !== "inactive" &&
                                !activeCrew.some((c) => c.employee_id === e.id))
                              .map((e) => (
                                <option key={e.id} value={e.id}>
                                  {e.full_name}{e.job_title ? ` — ${e.job_title}` : ""}
                                </option>
                              ))}
                          </select>
                          {employees.length === 0 && (
                            <p className="mt-1 text-xs text-slate-500">
                              No employees visible to you — add them under{" "}
                              <Link href="/employees" className="font-semibold text-emerald-700 underline">Employees</Link> first.
                            </p>
                          )}
                        </div>
                        <div>
                          <label htmlFor={`crew-role-${uid}`} className={label}>Role on contract</label>
                          <select id={`crew-role-${uid}`} className={control}
                            value={crewForm.role}
                            onChange={(e) => setCrewForm({ ...crewForm, role: e.target.value })}>
                            <option value="crew_lead">Crew lead</option>
                            <option value="crew">Crew</option>
                            <option value="supervisor">Supervisor</option>
                            <option value="other">Other</option>
                          </select>
                        </div>
                        <div>
                          <label htmlFor={`crew-start-${uid}`} className={label}>Start date (optional)</label>
                          <input id={`crew-start-${uid}`} type="date" className={control}
                            value={crewForm.start_date}
                            onChange={(e) => setCrewForm({ ...crewForm, start_date: e.target.value })} />
                        </div>
                        <div className="sm:col-span-2">
                          <button type="submit" disabled={busy === "crew-add" || !crewForm.employee_id}
                            className={`${btnGreen} inline-flex min-h-11 items-center gap-2`}>
                            {busy === "crew-add" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Plus className="h-4 w-4" aria-hidden />}
                            Assign to crew
                          </button>
                        </div>
                      </form>
                    )}
                  </>
                )}

                {/* Labor summary */}
                <h4 className="mt-5 flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-slate-500">
                  <Wrench className="h-4 w-4 text-emerald-700" aria-hidden /> Labor on this contract
                </h4>
                {timesheetsUnavailable ? (
                  <p className="mt-2 text-sm text-slate-500">
                    Timesheet labor is not available yet — it needs timesheets linked to
                    contracts (migration 0032) and approved entries.
                  </p>
                ) : (
                  <>
                    <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
                      <div><dt className="text-xs text-slate-500">Approved hours</dt>
                        <dd className="font-bold text-[#0a1f44] dark:text-white">{labor.approvedHours.toFixed(2)}</dd></div>
                      <div><dt className="text-xs text-slate-500">Submitted</dt>
                        <dd className="font-medium">{labor.pendingHours.toFixed(2)} h</dd></div>
                      <div><dt className="text-xs text-slate-500">Draft</dt>
                        <dd className="font-medium">{labor.draftHours.toFixed(2)} h</dd></div>
                      {canSeeValues && (
                        <div><dt className="text-xs text-slate-500">Labor cost (approved)</dt>
                          <dd className="font-bold text-[#0a1f44] dark:text-white">{money(laborCost)}</dd></div>
                      )}
                    </dl>
                    {canSeeValues && laborUnrated != null && laborUnrated > 0 && (
                      <p className="mt-1 text-xs text-amber-800">
                        {laborUnrated.toFixed(2)} approved hours have no hourly rate on file, so they
                        are counted in hours but not in labor cost / profit.
                      </p>
                    )}
                    {labor.byEmployee.length > 0 && (
                      <ul className="mt-2 space-y-1 text-sm text-slate-600 dark:text-slate-300">
                        {labor.byEmployee.slice(0, 8).map(([id, hours]) => (
                          <li key={id} className="flex justify-between gap-3">
                            <span className="min-w-0 truncate">{employeeName(id)}</span>
                            <span className="shrink-0">{hours.toFixed(2)} h approved</span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {labor.entries === 0 && (
                      <p className="mt-2 text-sm text-slate-500">
                        No timesheet entries linked to this contract yet. Crew log time in
                        My Work / Timesheets and pick this contract; approved hours flow
                        into profit automatically.
                      </p>
                    )}
                  </>
                )}
              </div>

              {/* Contractor assignment */}
              <div className={sectionCls}>
                <h3 className={h3Cls}>
                  <Users className="h-4 w-4 text-emerald-700" aria-hidden /> Contractor assignment
                  {!contractorRequired && model && (
                    <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold normal-case text-slate-600">
                      optional — {MODEL_LABEL[model]}
                    </span>
                  )}
                </h3>
                {contractorRequired && !hasContractor && (
                  <p role="status" className="mt-3 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                    No contractor assigned yet — assign one in Ownership &amp; Assignment below.
                  </p>
                )}
                {contractor || vendorName ? (
                  <p className="mt-3 text-sm text-slate-700 dark:text-slate-200">
                    {contractorId ? (
                      <Link href={`/contractors/${contractorId}`} className={linkCls}>
                        {[str(contractor?.company_name), str(contractor?.contact_name)].filter(Boolean).join(" — ") || vendorName || "Assigned contractor"}
                      </Link>
                    ) : (
                      <span className="font-semibold">{vendorName}</span>
                    )}
                    {contractor?.status && <> · <Badge text={str(contractor.status) ?? ""} /></>}
                  </p>
                ) : (
                  <p className="mt-3 text-sm text-slate-500">
                    {model === "self_performed"
                      ? "Self-performed — no subcontractor required. Assign one below only if part of the work is subbed out (then switch the model to Mixed)."
                      : "No contractor assigned yet."}
                  </p>
                )}
                {assignments.length > 0 && (
                  <ul className="mt-2 divide-y divide-slate-100 dark:divide-white/10">
                    {assignments.map((a) => (
                      <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
                        <span className="min-w-0 flex-1 break-words font-medium text-slate-800 dark:text-slate-100">
                          {str(a.title) ?? "Assignment"}
                          <span className="block text-xs font-normal text-slate-500">
                            {[a.start_date ? fmtDate(dateOnly(a.start_date)) : null,
                              a.end_date ? `– ${fmtDate(dateOnly(a.end_date))}` : null,
                              a.progress_percentage != null ? `${num(a.progress_percentage)}% complete` : null,
                            ].filter(Boolean).join(" ")}
                          </span>
                        </span>
                        <Badge text={rowStatus(a)} />
                        {a.payout_status && <Badge text={`payout ${a.payout_status}`} />}
                        {canSeeValues && (a.payout_amount ?? a.amount) != null && (
                          <span className="font-semibold">{money(num(a.payout_amount ?? a.amount))}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                <p className="mt-2 flex flex-wrap gap-x-4">
                  <Link href="/contractors" className={linkCls}>All contractors</Link>
                  <Link href="#contract-progress" className={linkCls}>Milestones &amp; progress ↓</Link>
                </p>
                <div className="mt-1">
                  <div className="flex justify-between text-xs text-slate-500">
                    <span>Contract progress</span>
                    <span>{progress != null ? `${progress}%` : "—"} · {milestonesDone}/{milestones.length} milestones done
                      {nextMilestone ? ` · next due ${fmtDate(dateOnly(nextMilestone.due_date))}` : ""}</span>
                  </div>
                  <div className="mt-1 h-2.5 rounded-full bg-slate-100" role="progressbar"
                    aria-valuenow={progress ?? 0} aria-valuemin={0} aria-valuemax={100}
                    aria-label="Overall contract progress">
                    <div className="h-2.5 rounded-full bg-emerald-600"
                      style={{ width: `${Math.min(100, Math.max(0, progress ?? 0))}%` }} />
                  </div>
                </div>
              </div>
            </div>

            {/* Kickoff checklist */}
            <div className={sectionCls}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className={h3Cls}>
                  <ClipboardCheck className="h-4 w-4 text-emerald-700" aria-hidden /> Kickoff checklist
                  {kickoff.length > 0 && (
                    <span className="text-xs font-semibold normal-case text-slate-500">
                      {kickoff.filter(isDone).length}/{kickoff.length} done
                    </span>
                  )}
                </h3>
                {!kickoffMissing && (
                  <button type="button" className={`${btnGhost} inline-flex min-h-11 items-center gap-1`}
                    aria-expanded={showKickoffForm}
                    onClick={() => setShowKickoffForm((s) => !s)}>
                    <Plus className="h-4 w-4" aria-hidden /> Add task
                  </button>
                )}
              </div>
              {kickoffMissing ? <MigrationNote what="Kickoff checklist (contract_kickoff_checklist)" /> : (
                <>
                  {checklist(sortedKickoff, (fn) => setKickoff(fn), kickoffTable,
                    "No kickoff tasks yet — add the first steps (site visit, insurance certs, crew/contractor onboarding, client intro…).")}
                  {showKickoffForm && addForm("kickoff", kickoffForm, setKickoffForm, addKickoff,
                    "e.g. Schedule kickoff call with client")}
                </>
              )}
            </div>

            {/* Invoice schedule (dollars: admin/manager only) */}
            {canSeeValues && (
              <div className={sectionCls}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className={h3Cls}>
                    <Receipt className="h-4 w-4 text-emerald-700" aria-hidden /> Invoice schedule
                  </h3>
                  <span className="flex flex-wrap gap-2">
                    {!scheduleMissing && (
                      <button type="button" className={`${btnGhost} inline-flex min-h-11 items-center gap-1`}
                        aria-expanded={showScheduleForm}
                        onClick={() => setShowScheduleForm((s) => !s)}>
                        <Plus className="h-4 w-4" aria-hidden /> Plan invoice
                      </button>
                    )}
                    <Link href={`/invoices?contractId=${contractId}`} className={linkCls}>Open invoices</Link>
                  </span>
                </div>
                {scheduleMissing ? <MigrationNote what="Invoice schedule (contract_invoice_schedule)" /> : (
                  <>
                    {sortedSchedule.length === 0 ? (
                      <p className="mt-3 text-sm text-slate-500">
                        No planned invoices yet — plan the billing dates/amounts for this
                        contract, then create each draft invoice from here when due.
                      </p>
                    ) : (
                      <ul className="mt-3 divide-y divide-slate-100 dark:divide-white/10">
                        {sortedSchedule.map((r) => {
                          const linked = invoices.find((i) => i.id === r.invoice_id);
                          const canCreate = !r.invoice_id &&
                            !["invoiced", "paid", "draft_created", "cancelled", "skipped"].includes(rowStatus(r));
                          return (
                            <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                              <span className="min-w-0 flex-1">
                                <span className="block break-words text-sm font-medium text-slate-800 dark:text-slate-100">
                                  {rowTitle(r, "Planned invoice")}
                                </span>
                                <span className="block text-xs text-slate-500">
                                  Planned {fmtDate(rowDue(r))}
                                  {r.period_start && r.period_end && <> · period {fmtDate(dateOnly(r.period_start))} – {fmtDate(dateOnly(r.period_end))}</>}
                                  {isOverdue(r) && <span className="font-bold text-red-700"> · overdue</span>}
                                  {linked && <> · {invoiceLabel(normalizeInvoice(linked))} ({str(linked.status)})</>}
                                </span>
                              </span>
                              <span className="font-bold text-[#0a1f44] dark:text-white">{money(scheduleAmount(r))}</span>
                              <Badge text={rowStatus(r)} />
                              {canCreate && (
                                <button type="button" disabled={busy === `invoice-${r.id}`}
                                  onClick={() => createDraftInvoice(r)}
                                  className={`${btnPrimary} inline-flex min-h-11 items-center gap-1`}>
                                  {busy === `invoice-${r.id}`
                                    ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                                    : <Receipt className="h-4 w-4" aria-hidden />}
                                  Create draft invoice
                                </button>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    {showScheduleForm && (
                      <form onSubmit={addSchedule} className="mt-3 grid grid-cols-1 gap-3 rounded-lg bg-slate-50 p-3 sm:grid-cols-3 dark:bg-white/5">
                        <div>
                          <label htmlFor={`schedule-title-${uid}`} className={label}>Description</label>
                          <input id={`schedule-title-${uid}`} className={control}
                            placeholder="e.g. Month 1 services"
                            value={scheduleForm.title}
                            onChange={(e) => setScheduleForm({ ...scheduleForm, title: e.target.value })} />
                        </div>
                        <div>
                          <label htmlFor={`schedule-date-${uid}`} className={label}>Planned date *</label>
                          <input id={`schedule-date-${uid}`} type="date" required className={control}
                            value={scheduleForm.planned_date}
                            onChange={(e) => setScheduleForm({ ...scheduleForm, planned_date: e.target.value })} />
                        </div>
                        <div>
                          <label htmlFor={`schedule-amount-${uid}`} className={label}>Amount ($) *</label>
                          <input id={`schedule-amount-${uid}`} type="number" min="0" step="0.01"
                            inputMode="decimal" required className={control} placeholder="e.g. 5000"
                            value={scheduleForm.amount}
                            onChange={(e) => setScheduleForm({ ...scheduleForm, amount: e.target.value })} />
                        </div>
                        <div className="sm:col-span-3">
                          <button type="submit" disabled={busy === "schedule-add"}
                            className={`${btnGreen} inline-flex min-h-11 items-center gap-2`}>
                            {busy === "schedule-add" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Plus className="h-4 w-4" aria-hidden />}
                            Add to schedule
                          </button>
                        </div>
                      </form>
                    )}
                  </>
                )}
                {invoices.length > 0 && (
                  <div className="mt-4">
                    <h4 className="text-xs font-bold uppercase tracking-wide text-slate-500">
                      Invoices on this contract
                    </h4>
                    <ul className="mt-1 divide-y divide-slate-100 dark:divide-white/10">
                      {invoices.slice(0, 6).map((i) => (
                        <li key={i.id} className="flex flex-wrap items-center gap-x-3 py-2 text-sm">
                          <Link href="/invoices" className={`${linkCls} min-h-0`}>
                            {invoiceLabel(normalizeInvoice(i))}
                          </Link>
                          <span className="text-xs text-slate-500">
                            issued {fmtDate(dateOnly(i.issue_date))} · due {fmtDate(dateOnly(i.due_date))}
                          </span>
                          <span className="ml-auto font-semibold">
                            {money(num(i.total_cents) != null ? (num(i.total_cents) as number) / 100 : null)}
                          </span>
                          <Badge text={str(i.status) ?? "draft"} />
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
              {/* Compliance / reporting obligations */}
              <div className={sectionCls}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className={h3Cls}>
                    <ShieldCheck className="h-4 w-4 text-emerald-700" aria-hidden /> Compliance &amp; reporting
                    {compliance.length > 0 && (
                      <span className="text-xs font-semibold normal-case text-slate-500">
                        {compliance.filter(isDone).length}/{compliance.length} done
                        {compliance.some(isOverdue) && (
                          <span className="font-bold text-red-700"> · {compliance.filter(isOverdue).length} overdue</span>
                        )}
                      </span>
                    )}
                  </h3>
                  {!complianceMissing && (
                    <button type="button" className={`${btnGhost} inline-flex min-h-11 items-center gap-1`}
                      aria-expanded={showComplianceForm}
                      onClick={() => setShowComplianceForm((s) => !s)}>
                      <Plus className="h-4 w-4" aria-hidden /> Add obligation
                    </button>
                  )}
                </div>
                {complianceMissing ? <MigrationNote what="Compliance obligations (contract_compliance_obligations)" /> : (
                  <>
                    {checklist(sortedCompliance, (fn) => setCompliance(fn), "contract_compliance_obligations",
                      "No compliance/reporting obligations yet — add monthly reports, insurance renewals, wage reports, option-year notices…")}
                    {showComplianceForm && addForm("compliance", complianceForm, setComplianceForm, addCompliance,
                      "e.g. Monthly performance report")}
                  </>
                )}
              </div>

              {/* Profit summary (dollars: admin/manager only) */}
              {canSeeValues ? (
                <div className={sectionCls}>
                  <h3 className={h3Cls}>
                    <TrendingUp className="h-4 w-4 text-emerald-700" aria-hidden /> Profit summary
                  </h3>
                  {profit ? (
                    <dl className="mt-3 space-y-1.5 text-sm">
                      {([
                        ["Revenue", num(pick(profit, ["revenue_amount", "revenue", "contract_total"]))],
                        ["Contractor cost (planned / paid)",
                          num(pick(profit, ["contractor_cost_planned"])) ?? num(pick(profit, ["contractor_payout_paid", "payout"]))],
                        [`Labor cost (${labor.approvedHours.toFixed(2)} approved h)`, laborCost],
                        ["Expenses (approved)", num(pick(profit, ["expenses_approved", "expenses"]))],
                        ["Expected profit", num(profit.expected_profit)],
                        ["Actual profit so far", num(profit.actual_profit)],
                      ] as [string, number | null][]).map(([k, v]) => (
                        <div key={k} className="flex justify-between gap-3">
                          <dt className="text-slate-600 dark:text-slate-300">{k}</dt>
                          <dd className={`font-semibold ${v != null && v < 0 ? "text-red-700" : "text-[#0a1f44] dark:text-white"}`}>
                            {money(v)}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  ) : (
                    <p className="mt-3 text-sm text-slate-500">
                      Profit totals appear once the profitability view (migration 0032) is
                      in this database. Labor cost from approved timesheets is included
                      automatically.
                    </p>
                  )}
                  <p className="mt-2 flex flex-wrap gap-x-4">
                    <Link href="#contract-profit" className={linkCls}>Full quote &amp; profit panel ↓</Link>
                    <Link href="/reports" className={linkCls}>Reports</Link>
                  </p>
                </div>
              ) : (
                <div className={sectionCls}>
                  <h3 className={h3Cls}>
                    <CalendarClock className="h-4 w-4 text-emerald-700" aria-hidden /> What&apos;s next
                  </h3>
                  <ul className="mt-3 space-y-2 text-sm text-slate-600 dark:text-slate-300">
                    <li className="flex items-center gap-2">
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden />
                      Kickoff: {kickoff.filter(isDone).length}/{kickoff.length} done
                    </li>
                    <li className="flex items-center gap-2">
                      <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden />
                      Compliance: {compliance.filter(isDone).length}/{compliance.length} done
                      {compliance.some(isOverdue) && <span className="font-bold text-red-700">({compliance.filter(isOverdue).length} overdue)</span>}
                    </li>
                    <li className="flex items-center gap-2">
                      <Wrench className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden />
                      {labor.approvedHours.toFixed(2)} approved labor hours on this contract
                    </li>
                  </ul>
                  <Link href="#contract-progress" className={linkCls}>Milestones &amp; progress ↓</Link>
                </div>
              )}
            </div>
            {isAdmin && anyMissing && (
              <p className="text-xs text-slate-500">
                Admin note: run migration 0033 in Supabase (test project first), then reload
                this page — no other setup is needed for the sections above.
              </p>
            )}
          </>
        )}
      </div>
    </section>
  );
}
