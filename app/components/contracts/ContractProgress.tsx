"use client";

// Contract progress: daily updates (+ photos), milestones, scope changes.
// Tables/bucket from migration 0025; RLS is the authorization gate — `mode`
// only controls which controls render (client is read-only). Notification
// emails go through POST /api/contracts/[id]/progress/notify, best-effort:
// a failed notify never blocks or rolls back the saved record.

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { displayName } from "@/lib/display-name";

export type ContractProgressMode = "contractor" | "admin" | "client" | "employee";

type Update = {
  id: string; contract_id: string; author_id: string | null;
  author_name: string | null; update_date: string | null;
  summary: string | null; percent_complete: number | null;
  hours_worked: number | null; crew_count: number | null;
  issues: string | null; next_steps: string | null;
  client_visible: boolean | null; created_at: string | null;
};
type Photo = {
  id: string; update_id: string; contract_id: string;
  storage_path: string; file_name: string | null;
  caption: string | null; created_at: string | null;
};
type MilestoneStatus = "pending" | "in_progress" | "done" | "blocked";
type Milestone = {
  id: string; contract_id: string; title: string;
  description: string | null; due_date: string | null;
  status: MilestoneStatus | string | null; sort_order: number | null;
  completed_at: string | null; client_visible: boolean | null;
};
type ScopeChange = {
  id: string; contract_id: string; requested_by: string | null;
  requested_by_name: string | null; title: string;
  description: string | null; reason: string | null;
  price_impact: number | null; time_impact_days: number | null;
  status: string | null; decided_at: string | null;
  decision_note: string | null; created_at: string | null;
  // 0026: set when approval added price_impact to the contract total.
  amount_applied_at?: string | null;
  contract_amount_before?: number | null;
  contract_amount_after?: number | null;
};

const MILESTONE_STATUSES: { value: MilestoneStatus; label: string }[] = [
  { value: "pending", label: "Pending" },
  { value: "in_progress", label: "In progress" },
  { value: "done", label: "Done" },
  { value: "blocked", label: "Blocked" },
];

const inputCls =
  "min-h-[44px] w-full rounded border border-slate-500 bg-white px-3 py-2 text-sm text-slate-900 focus:border-green-700 focus:outline-none focus:ring-2 focus:ring-green-700/40 dark:border-white/30 dark:bg-white/5 dark:text-white";
const labelCls = "mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300";
const btnGreen =
  "inline-flex min-h-[44px] items-center justify-center rounded bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-800 focus:outline-none focus:ring-2 focus:ring-green-700 focus:ring-offset-2 disabled:opacity-50";
const btnGhost =
  "inline-flex min-h-[44px] items-center justify-center rounded border border-slate-500 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-green-700 focus:ring-offset-2 disabled:opacity-50 dark:border-white/30 dark:bg-transparent dark:text-slate-200 dark:hover:bg-white/10";
const btnDanger =
  "inline-flex min-h-[44px] items-center justify-center rounded border border-red-700 bg-white px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-50 focus:outline-none focus:ring-2 focus:ring-red-700 focus:ring-offset-2 disabled:opacity-50 dark:bg-transparent dark:text-red-400 dark:hover:bg-red-950";

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const fmtDate = (v: string | null | undefined) =>
  v ? new Date(v.length <= 10 ? `${v}T12:00:00` : v).toLocaleDateString() : "—";
const money = (v: number | null | undefined) =>
  v == null
    ? "—"
    : `${Number(v) > 0 ? "+" : ""}${new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number(v))}`;
const moneyPlain = (v: number | null | undefined) =>
  v == null ? "—" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number(v));
const clampPct = (v: number) => Math.min(100, Math.max(0, Number.isFinite(v) ? v : 0));
const isMissingTable = (e: { code?: string; message?: string } | null | undefined) =>
  !!e &&
  (e.code === "42P01" ||
    e.code === "PGRST205" ||
    /does not exist|schema cache|relation .* not found|could not find the table/i.test(e.message ?? ""));

function StatusBadge({ status }: { status: string | null | undefined }) {
  const s = (status ?? "pending").toLowerCase();
  const color =
    s === "done" || s === "approved"
      ? "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300"
      : s === "blocked" || s === "rejected"
        ? "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300"
        : s === "in_progress"
          ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300"
          : s === "withdrawn"
            ? "bg-slate-200 text-slate-600 dark:bg-white/10 dark:text-slate-300"
            : "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300";
  return (
    <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-semibold capitalize ${color}`}>
      {s.replaceAll("_", " ")}
    </span>
  );
}

export default function ContractProgress({
  contractId,
  mode,
}: {
  contractId: string;
  mode: ContractProgressMode;
}) {
  const supabase = useMemo(() => createClient(), []);
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const canWrite = mode === "contractor" || mode === "admin" || mode === "employee";

  const [updates, setUpdates] = useState<Update[]>([]);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [signedUrls, setSignedUrls] = useState<Record<string, string>>({});
  const [milestones, setMilestones] = useState<Milestone[]>([]);
  const [scopeChanges, setScopeChanges] = useState<ScopeChange[]>([]);
  const [me, setMe] = useState<{ id: string; name: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [missingTables, setMissingTables] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const [showUpdateForm, setShowUpdateForm] = useState(false);
  const [showMilestoneForm, setShowMilestoneForm] = useState(false);
  const [showScopeForm, setShowScopeForm] = useState(false);
  const [decisionNotes, setDecisionNotes] = useState<Record<string, string>>({});
  // 0026 admin-only budget/profit panel data.
  const [finance, setFinance] = useState<{
    budget: number | null; budgetRange: string | null; linkedRequest: string | null;
    total: number; payout: number; expenses: number;
  } | null>(null);

  const [updateForm, setUpdateForm] = useState({
    update_date: today(), summary: "", percent_complete: 0,
    hours_worked: "", crew_count: "", issues: "", next_steps: "",
    client_visible: true,
  });
  const [photoFiles, setPhotoFiles] = useState<File[]>([]);
  const photoInputRef = useRef<HTMLInputElement | null>(null);

  const [milestoneForm, setMilestoneForm] = useState({
    title: "", description: "", due_date: "", client_visible: true,
  });
  const [scopeForm, setScopeForm] = useState({
    title: "", description: "", reason: "", price_impact: "", time_impact_days: "",
  });

  const load = useCallback(async () => {
    // Initial `loading` is true; reloads after a save keep current data
    // on screen instead of flashing the loading state.
    const [u, p, m, s] = await Promise.all([
      supabase.from("contract_progress_updates").select("*")
        .eq("contract_id", contractId)
        .order("update_date", { ascending: false })
        .order("created_at", { ascending: false }),
      supabase.from("contract_progress_photos").select("*")
        .eq("contract_id", contractId)
        .order("created_at", { ascending: true }),
      supabase.from("contract_milestones").select("*")
        .eq("contract_id", contractId)
        .order("sort_order", { ascending: true })
        .order("due_date", { ascending: true }),
      supabase.from("contract_scope_changes_visible").select("*")
        .eq("contract_id", contractId)
        .order("created_at", { ascending: false }),
    ]);
    const errors = [u.error, p.error, m.error, s.error].filter(Boolean);
    setMissingTables(errors.some(isMissingTable));
    const other = errors.find((e) => !isMissingTable(e));
    setError(other ? other.message : "");
    setUpdates(u.error ? [] : ((u.data ?? []) as Update[]));
    setMilestones(m.error ? [] : ((m.data ?? []) as Milestone[]));
    setScopeChanges(s.error ? [] : ((s.data ?? []) as ScopeChange[]));
    const photoRows = p.error ? [] : ((p.data ?? []) as Photo[]);
    setPhotos(photoRows);
    if (photoRows.length) {
      const { data: signed } = await supabase.storage
        .from("contract-progress")
        .createSignedUrls(photoRows.map((x) => x.storage_path), 3600);
      const map: Record<string, string> = {};
      for (const row of signed ?? []) {
        if (row.path && row.signedUrl) map[row.path] = row.signedUrl;
      }
      setSignedUrls(map);
    } else {
      setSignedUrls({});
    }
    setLoading(false);
  }, [contractId, supabase]);

  // Initial fetch from Supabase (external system); state updates land after awaits.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data } = await supabase.auth.getUser();
      if (!data.user || cancelled) return;
      const { data: profile } = await supabase
        .from("profiles")
        .select("first_name,last_name,full_name,email")
        .eq("id", data.user.id)
        .maybeSingle();
      if (cancelled) return;
      setMe({
        id: data.user.id,
        name:
          displayName(profile ?? { email: data.user.email }) ||
          data.user.email ||
          "Contractor",
      });
    })();
    return () => { cancelled = true; };
  }, [supabase]);

  // Admin budget/profit: linked request budget vs contract total
  // (incl. approved scope) vs contractor payout paid vs linked
  // approved expenses. RLS scopes every query; client/contractor
  // modes never fetch it.
  useEffect(() => {
    if (mode !== "admin") return;
    let cancelled = false;
    (async () => {
      const { data: contract } = await supabase.from("contracts_visible")
        .select("final_amount,service_request_id,source_request_id")
        .eq("id", contractId).maybeSingle();
      if (!contract || cancelled) return;
      const reqId = contract.source_request_id ?? contract.service_request_id;
      const [req, payments, expenses, assignments] = await Promise.all([
        reqId
          ? supabase.from("service_requests_visible")
              .select("tracking_id,title,budget_amount,form_data").eq("id", reqId).maybeSingle()
          : Promise.resolve({ data: null }),
        supabase.from("contract_payments").select("amount,payment_status").eq("contract_id", contractId),
        supabase.from("expenses").select("amount,status").eq("contract_id", contractId),
        supabase.from("contractor_assignments").select("payout_amount,amount,payout_status,status").eq("contract_id", contractId),
      ]);
      if (cancelled) return;
      const paid = (payments.data ?? []).filter((x: any) => x.payment_status === "paid");
      const payout = paid.length
        ? paid.reduce((sum: number, x: any) => sum + Number(x.amount ?? 0), 0)
        : (assignments.data ?? [])
            .filter((x: any) => x.payout_status === "paid" && x.status !== "cancelled")
            .reduce((sum: number, x: any) => sum + Number(x.payout_amount ?? x.amount ?? 0), 0);
      setFinance({
        budget: req.data?.budget_amount != null ? Number(req.data.budget_amount) : null,
        budgetRange: req.data?.form_data?.budget ?? null,
        linkedRequest: req.data
          ? [req.data.tracking_id, req.data.title].filter(Boolean).join(" — ")
          : reqId
            ? "Linked (request details not visible to your role)"
            : null,
        total: Number(contract.final_amount ?? 0),
        payout,
        expenses: (expenses.data ?? [])
          .filter((x: any) => ["approved", "reimbursed"].includes(x.status))
          .reduce((sum: number, x: any) => sum + Number(x.amount ?? 0), 0),
      });
    })();
    return () => { cancelled = true; };
  }, [mode, contractId, supabase, scopeChanges]);

  // Client mode is client-visible ONLY (0039): an update/milestone
  // the contractor did not mark client-visible never renders, even
  // if RLS let the row through; scope changes show once approved.
  const visibleUpdates = mode === "client"
    ? updates.filter((u) => u.client_visible === true)
    : updates;
  const visibleMilestones = mode === "client"
    ? milestones.filter((m) => m.client_visible === true)
    : milestones;
  const visibleScopeChanges = mode === "client"
    ? scopeChanges.filter((x) => x.status === "approved")
    : scopeChanges;
  const latestPct = visibleUpdates.find((u) => u.percent_complete != null)?.percent_complete ?? null;
  const photosByUpdate = useMemo(() => {
    const map = new Map<string, Photo[]>();
    const visibleIds = mode === "client"
      ? new Set(visibleUpdates.map((u) => u.id)) : null;
    for (const p of photos) {
      if (visibleIds && !visibleIds.has(p.update_id)) continue;
      const list = map.get(p.update_id) ?? [];
      list.push(p);
      map.set(p.update_id, list);
    }
    return map;
  }, [photos, mode, visibleUpdates]);

  function notify(kind: "update" | "scope_requested" | "scope_decided", recordId: string) {
    // Best-effort: never surface or block on a notify failure.
    void fetch(`/api/contracts/${contractId}/progress/notify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, recordId }),
    }).catch(() => {});
  }

  async function submitUpdate(e: React.FormEvent) {
    e.preventDefault();
    if (!canWrite || busy) return;
    if (!updateForm.summary.trim()) { setError("A summary is required for a progress update."); return; }
    setBusy("update"); setError(""); setNotice("");
    const { data: inserted, error: insertError } = await supabase
      .from("contract_progress_updates")
      .insert({
        contract_id: contractId,
        author_id: me?.id ?? null,
        author_name: me?.name ?? null,
        update_date: updateForm.update_date || today(),
        summary: updateForm.summary.trim(),
        percent_complete: clampPct(updateForm.percent_complete),
        hours_worked: updateForm.hours_worked === "" ? null : Number(updateForm.hours_worked),
        crew_count: updateForm.crew_count === "" ? null : Number(updateForm.crew_count),
        issues: updateForm.issues.trim() || null,
        next_steps: updateForm.next_steps.trim() || null,
        client_visible: updateForm.client_visible,
      })
      .select("id")
      .single();
    if (insertError || !inserted) {
      setBusy(null);
      setMissingTables(isMissingTable(insertError));
      setError(insertError?.message ?? "Could not save the update.");
      return;
    }

    // Photos upload after the update row exists, under its id.
    const failed: string[] = [];
    for (const file of photoFiles) {
      const safeName = file.name.replace(/[^\w.\- ]+/g, "-").replace(/\s+/g, "-");
      const path = `${contractId}/${inserted.id}/${crypto.randomUUID()}-${safeName}`;
      const { error: uploadError } = await supabase.storage
        .from("contract-progress")
        .upload(path, file, { contentType: file.type || undefined });
      if (uploadError) { failed.push(file.name); continue; }
      const { error: photoError } = await supabase
        .from("contract_progress_photos")
        .insert({
          update_id: inserted.id,
          contract_id: contractId,
          storage_path: path,
          file_name: file.name,
          caption: null,
        });
      if (photoError) failed.push(file.name);
    }

    notify("update", inserted.id);
    setBusy(null);
    setUpdateForm({
      update_date: today(), summary: "",
      percent_complete: clampPct(updateForm.percent_complete),
      hours_worked: "", crew_count: "", issues: "", next_steps: "",
      client_visible: true,
    });
    setPhotoFiles([]);
    if (photoInputRef.current) photoInputRef.current.value = "";
    setShowUpdateForm(false);
    setNotice(
      failed.length
        ? `Update saved, but these photos did not upload: ${failed.join(", ")}.`
        : "Progress update saved."
    );
    await load();
  }

  async function submitMilestone(e: React.FormEvent) {
    e.preventDefault();
    if (!canWrite || busy) return;
    if (!milestoneForm.title.trim()) { setError("A milestone title is required."); return; }
    setBusy("milestone"); setError(""); setNotice("");
    const nextOrder = milestones.reduce((max, m) => Math.max(max, m.sort_order ?? 0), 0) + 1;
    const { error: insertError } = await supabase.from("contract_milestones").insert({
      contract_id: contractId,
      title: milestoneForm.title.trim(),
      description: milestoneForm.description.trim() || null,
      due_date: milestoneForm.due_date || null,
      status: "pending",
      sort_order: nextOrder,
      client_visible: milestoneForm.client_visible,
    });
    setBusy(null);
    if (insertError) {
      setMissingTables(isMissingTable(insertError));
      setError(insertError.message);
      return;
    }
    setMilestoneForm({ title: "", description: "", due_date: "", client_visible: true });
    setShowMilestoneForm(false);
    setNotice("Milestone added.");
    await load();
  }

  async function setMilestoneStatus(m: Milestone, status: MilestoneStatus) {
    if (!canWrite || busy) return;
    setBusy(`milestone-${m.id}`); setError(""); setNotice("");
    const { error: updateError } = await supabase
      .from("contract_milestones")
      .update({
        status,
        completed_at: status === "done" ? new Date().toISOString() : null,
      })
      .eq("id", m.id);
    setBusy(null);
    if (updateError) { setError(updateError.message); return; }
    await load();
  }

  async function submitScopeChange(e: React.FormEvent) {
    e.preventDefault();
    if (!canWrite || busy) return;
    if (!scopeForm.title.trim()) { setError("A scope-change title is required."); return; }
    setBusy("scope"); setError(""); setNotice("");
    const { data: inserted, error: insertError } = await supabase
      .from("contract_scope_changes")
      .insert({
        contract_id: contractId,
        requested_by: me?.id ?? null,
        requested_by_name: me?.name ?? null,
        title: scopeForm.title.trim(),
        description: scopeForm.description.trim() || null,
        reason: scopeForm.reason.trim() || null,
        price_impact: mode === "employee" || scopeForm.price_impact === "" ? null : Number(scopeForm.price_impact),
        time_impact_days: scopeForm.time_impact_days === "" ? null : Number(scopeForm.time_impact_days),
        status: "pending",
      })
      .select("id")
      .single();
    setBusy(null);
    if (insertError || !inserted) {
      setMissingTables(isMissingTable(insertError));
      setError(insertError?.message ?? "Could not save the scope-change request.");
      return;
    }
    notify("scope_requested", inserted.id);
    setScopeForm({ title: "", description: "", reason: "", price_impact: "", time_impact_days: "" });
    setShowScopeForm(false);
    setNotice("Scope-change request sent for review.");
    await load();
  }

  async function decideScopeChange(sc: ScopeChange, status: "approved" | "rejected" | "withdrawn") {
    if (busy) return;
    setBusy(`scope-${sc.id}`); setError(""); setNotice("");
    const note = (decisionNotes[sc.id] ?? "").trim();
    // .eq("status","pending") + the 0026 guard trigger make approval
    // apply price_impact to the contract total exactly once: a second
    // click / concurrent approve matches no pending row.
    const { data: decided, error: updateError } = await supabase
      .from("contract_scope_changes")
      .update({
        status,
        decided_at: new Date().toISOString(),
        decision_note: note || null,
      })
      .eq("id", sc.id)
      .eq("status", "pending")
      .select("id,status,price_impact,amount_applied_at,contract_amount_before,contract_amount_after");
    setBusy(null);
    if (updateError) { setError(updateError.message); return; }
    if (!decided?.length) {
      setError("This scope change was already decided — the contract total was not changed again.");
      await load();
      return;
    }
    if (status !== "withdrawn") notify("scope_decided", sc.id);
    const row = decided[0] as ScopeChange;
    setNotice(
      status === "approved"
        ? row.amount_applied_at
          ? `Scope change approved — ${money(row.price_impact)} added to the contract total (${moneyPlain(row.contract_amount_before)} → ${moneyPlain(row.contract_amount_after)}).`
          : "Scope change approved."
        : status === "rejected" ? "Scope change rejected — contract total unchanged."
          : "Scope-change request withdrawn."
    );
    await load();
  }

  return (
    <section
      className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-white/10 dark:bg-white/5 sm:p-6"
      aria-labelledby={`cp-heading-${uid}`}
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id={`cp-heading-${uid}`} className="text-lg font-semibold text-[#0a1f44] dark:text-white">
          Contract progress
        </h2>
        {latestPct != null && (
          <span className="text-sm font-semibold text-green-700 dark:text-green-400">
            {clampPct(Number(latestPct))}% complete
          </span>
        )}
      </div>

      {latestPct != null && (
        <div
          className="mt-3 h-3 overflow-hidden rounded-full bg-slate-100 dark:bg-white/10"
          role="progressbar"
          aria-valuenow={clampPct(Number(latestPct))}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Overall contract progress"
        >
          <div
            className="h-full rounded-full bg-green-700"
            style={{ width: `${clampPct(Number(latestPct))}%` }}
          />
        </div>
      )}

      {canWrite && (
        <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">
          One-day job? A single update + Submit Completion is enough.
        </p>
      )}

      {mode === "admin" && finance && (() => {
        const appliedScope = scopeChanges
          .filter((x) => x.status === "approved" && x.amount_applied_at)
          .reduce((sum, x) => sum + Number(x.price_impact ?? 0), 0);
        // Approved before 0026: amount not yet in the total until the
        // 0027 backfill runs. Show it instead of a misleading $0.00.
        const unappliedScope = scopeChanges
          .filter((x) => x.status === "approved" && !x.amount_applied_at)
          .reduce((sum, x) => sum + Number(x.price_impact ?? 0), 0);
        const approvedScope = appliedScope + unappliedScope;
        const profit = finance.total - finance.payout - finance.expenses;
        const rows: [string, string][] = [
          ["Linked service request", finance.linkedRequest ?? "Not linked — link it in Edit Contract (Source: Service Request)"],
          ["Client budget", finance.budget != null ? moneyPlain(finance.budget)
            : finance.budgetRange ? `Range: ${finance.budgetRange} (set exact budget on Requests)` : "—"],
          ["Base contract amount", moneyPlain(finance.total - appliedScope)],
          ["Approved scope changes", money(approvedScope)],
          ...(unappliedScope !== 0
            ? [["Approved, not yet in total — run migration 0027", money(unappliedScope)] as [string, string]]
            : []),
          ["Contract total", moneyPlain(finance.total)],
          ...(finance.budget != null
            ? [["Budget variance (total − budget)", money(finance.total - finance.budget)] as [string, string]]
            : []),
          ["Contractor payout paid", moneyPlain(finance.payout)],
          ["Expenses (approved, linked)", moneyPlain(finance.expenses)],
          ["Profit so far (contract total − payout paid − expenses)", moneyPlain(profit)],
        ];
        return (
          <div className="mt-4 rounded-lg border border-slate-200 p-4 dark:border-white/10">
            <h3 className="text-sm font-semibold text-[#0a1f44] dark:text-white">Budget &amp; profit (admin)</h3>
            <dl className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
              {rows.map(([k, v]) => (
                <div key={k} className="flex items-baseline justify-between gap-3">
                  <dt className="text-slate-500 dark:text-slate-400">{k}</dt>
                  <dd className="text-right font-medium text-slate-800 dark:text-slate-100">{v}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
              Quote (what the client pays) vs planned contractor cost (what we pay
              the contractor) and expected/actual profit are tracked in the
              Quote &amp; profit panel on this contract.
            </p>
          </div>
        );
      })()}

      {missingTables && (
        <p role="alert" className="mt-4 rounded border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200">
          Contract progress is not set up in this database yet — run migration 0025
          (contract progress updates, photos, milestones, and scope changes), then reload this page.
        </p>
      )}
      {error && !missingTables && (
        <p role="alert" className="mt-4 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-300">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="mt-4 rounded border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800 dark:border-green-800 dark:bg-green-950 dark:text-green-300">
          {notice}
        </p>
      )}

      {loading ? (
        <p role="status" className="py-6 text-sm text-slate-500 dark:text-slate-400">
          Loading progress…
        </p>
      ) : (
        <div className="mt-5 space-y-8">
          {/* ---- Daily updates ---- */}
          <div>
            <div className="flex flex-wrap items-center gap-3">
              <h3 className="font-semibold text-[#0a1f44] dark:text-white">Progress updates</h3>
              {canWrite && (
                <button
                  type="button"
                  className={`${btnGreen} ml-auto`}
                  aria-expanded={showUpdateForm}
                  onClick={() => {
                    setShowUpdateForm((v) => !v);
                    if (!showUpdateForm && latestPct != null) {
                      setUpdateForm((f) => ({ ...f, percent_complete: clampPct(Number(latestPct)) }));
                    }
                  }}
                >
                  {showUpdateForm ? "Close update form" : "Add progress update"}
                </button>
              )}
            </div>

            {canWrite && showUpdateForm && (
              <form onSubmit={submitUpdate} className="mt-4 space-y-4 rounded-lg border border-slate-200 p-4 dark:border-white/10">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor={`cp-date-${uid}`} className={labelCls}>Date</label>
                    <input
                      id={`cp-date-${uid}`} type="date" className={inputCls}
                      value={updateForm.update_date}
                      onChange={(e) => setUpdateForm({ ...updateForm, update_date: e.target.value })}
                    />
                  </div>
                  <div>
                    <label htmlFor={`cp-pct-num-${uid}`} className={labelCls}>Percent complete</label>
                    <div className="flex items-center gap-3">
                      <input
                        id={`cp-pct-range-${uid}`} type="range" min={0} max={100} step={1}
                        className="min-h-[44px] flex-1 accent-green-700"
                        aria-label="Percent complete (slider)"
                        value={updateForm.percent_complete}
                        onChange={(e) => setUpdateForm({ ...updateForm, percent_complete: clampPct(Number(e.target.value)) })}
                      />
                      <span className="flex items-center gap-1">
                        <input
                          id={`cp-pct-num-${uid}`} type="number" min={0} max={100} step={1}
                          className="min-h-[44px] w-20 rounded border border-slate-500 bg-white px-2 py-2 text-sm text-slate-900 focus:border-green-700 focus:outline-none focus:ring-2 focus:ring-green-700/40 dark:border-white/30 dark:bg-white/5 dark:text-white"
                          value={updateForm.percent_complete}
                          onChange={(e) => setUpdateForm({ ...updateForm, percent_complete: clampPct(Number(e.target.value)) })}
                        />
                        <span aria-hidden="true" className="text-sm text-slate-600 dark:text-slate-300">%</span>
                      </span>
                    </div>
                  </div>
                </div>
                <div>
                  <label htmlFor={`cp-summary-${uid}`} className={labelCls}>
                    Summary <span aria-hidden="true">*</span>
                    <span className="sr-only">(required)</span>
                  </label>
                  <textarea
                    id={`cp-summary-${uid}`} required rows={3} maxLength={10000} className={inputCls}
                    placeholder="What was done today?"
                    value={updateForm.summary}
                    onChange={(e) => setUpdateForm({ ...updateForm, summary: e.target.value })}
                  />
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor={`cp-hours-${uid}`} className={labelCls}>Hours worked</label>
                    <input
                      id={`cp-hours-${uid}`} type="number" min={0} step="0.25" inputMode="decimal"
                      className={inputCls} value={updateForm.hours_worked}
                      onChange={(e) => setUpdateForm({ ...updateForm, hours_worked: e.target.value })}
                    />
                  </div>
                  <div>
                    <label htmlFor={`cp-crew-${uid}`} className={labelCls}>Crew count</label>
                    <input
                      id={`cp-crew-${uid}`} type="number" min={0} step={1} inputMode="numeric"
                      className={inputCls} value={updateForm.crew_count}
                      onChange={(e) => setUpdateForm({ ...updateForm, crew_count: e.target.value })}
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor={`cp-issues-${uid}`} className={labelCls}>Issues / blockers</label>
                  <textarea
                    id={`cp-issues-${uid}`} rows={2} maxLength={10000} className={inputCls}
                    value={updateForm.issues}
                    onChange={(e) => setUpdateForm({ ...updateForm, issues: e.target.value })}
                  />
                </div>
                <div>
                  <label htmlFor={`cp-next-${uid}`} className={labelCls}>Next steps</label>
                  <textarea
                    id={`cp-next-${uid}`} rows={2} maxLength={10000} className={inputCls}
                    value={updateForm.next_steps}
                    onChange={(e) => setUpdateForm({ ...updateForm, next_steps: e.target.value })}
                  />
                </div>
                <div>
                  <label htmlFor={`cp-photos-${uid}`} className={labelCls}>Photos</label>
                  <input
                    ref={photoInputRef}
                    id={`cp-photos-${uid}`} type="file" accept="image/*" multiple
                    className="min-h-[44px] w-full rounded border border-slate-500 bg-white px-3 py-2 text-sm text-slate-900 file:mr-3 file:min-h-[44px] file:rounded file:border-0 file:bg-green-700 file:px-3 file:font-semibold file:text-white focus:border-green-700 focus:outline-none focus:ring-2 focus:ring-green-700/40 dark:border-white/30 dark:bg-white/5 dark:text-white"
                    onChange={(e) => setPhotoFiles([...(e.target.files ?? [])])}
                  />
                  {photoFiles.length > 0 && (
                    <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                      {photoFiles.length} photo{photoFiles.length === 1 ? "" : "s"} selected:{" "}
                      {photoFiles.map((f) => f.name).join(", ")}
                    </p>
                  )}
                </div>
                <label htmlFor={`cp-visible-${uid}`} className="flex min-h-[44px] cursor-pointer items-center gap-3 text-sm text-slate-700 dark:text-slate-200">
                  <input
                    id={`cp-visible-${uid}`} type="checkbox"
                    className="h-5 w-5 shrink-0 accent-green-700"
                    checked={updateForm.client_visible}
                    onChange={(e) => setUpdateForm({ ...updateForm, client_visible: e.target.checked })}
                  />
                  Visible to client
                </label>
                <button type="submit" className={btnGreen} disabled={busy === "update"}>
                  {busy === "update" ? "Saving…" : "Save progress update"}
                </button>
              </form>
            )}

            {visibleUpdates.length === 0 ? (
              <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">
                No progress updates yet.
              </p>
            ) : (
              <ol className="mt-4 space-y-0" aria-label="Progress update timeline">
                {visibleUpdates.map((u, i) => {
                  const updatePhotos = photosByUpdate.get(u.id) ?? [];
                  return (
                    <li key={u.id} className="relative border-l-2 border-slate-200 pb-6 pl-5 last:pb-0 dark:border-white/15">
                      <span
                        aria-hidden="true"
                        className={`absolute -left-[7px] top-1 h-3 w-3 rounded-full border-2 border-white dark:border-slate-900 ${i === 0 ? "bg-green-700" : "bg-slate-400"}`}
                      />
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="font-semibold text-[#0a1f44] dark:text-white">
                          {fmtDate(u.update_date ?? u.created_at)}
                        </span>
                        {u.percent_complete != null && (
                          <span className="rounded-full bg-green-100 px-2 py-0.5 text-xs font-semibold text-green-800 dark:bg-green-900/40 dark:text-green-300">
                            {clampPct(Number(u.percent_complete))}% complete
                          </span>
                        )}
                        {canWrite && u.client_visible === false && (
                          <span className="rounded-full bg-slate-200 px-2 py-0.5 text-xs font-semibold text-slate-600 dark:bg-white/10 dark:text-slate-300">
                            Not client-visible
                          </span>
                        )}
                        {mode !== "client" && u.author_name && (
                          <span className="text-xs text-slate-500 dark:text-slate-400">by {u.author_name}</span>
                        )}
                      </div>
                      {u.summary && (
                        <p className="mt-1 whitespace-pre-wrap text-sm text-slate-700 dark:text-slate-200">{u.summary}</p>
                      )}
                      {mode !== "client" && (u.hours_worked != null || u.crew_count != null) && (
                        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                          {[
                            u.hours_worked != null ? `${u.hours_worked} hrs worked` : null,
                            u.crew_count != null ? `crew of ${u.crew_count}` : null,
                          ].filter(Boolean).join(" · ")}
                        </p>
                      )}
                      {u.issues && (
                        <p className="mt-2 text-sm text-slate-700 dark:text-slate-200">
                          <span className="font-semibold text-red-700 dark:text-red-400">Issues: </span>
                          <span className="whitespace-pre-wrap">{u.issues}</span>
                        </p>
                      )}
                      {u.next_steps && (
                        <p className="mt-2 text-sm text-slate-700 dark:text-slate-200">
                          <span className="font-semibold text-[#0a1f44] dark:text-white">Next steps: </span>
                          <span className="whitespace-pre-wrap">{u.next_steps}</span>
                        </p>
                      )}
                      {updatePhotos.length > 0 && (
                        <ul className="mt-3 flex flex-wrap gap-3" aria-label="Update photos">
                          {updatePhotos.map((p) => {
                            const url = signedUrls[p.storage_path];
                            const alt = p.caption || p.file_name || "Progress photo";
                            return (
                              <li key={p.id}>
                                {url ? (
                                  <a
                                    href={url} target="_blank" rel="noopener noreferrer"
                                    className="block rounded focus:outline-none focus:ring-2 focus:ring-green-700 focus:ring-offset-2"
                                    aria-label={`Open photo ${alt} full size (opens in new tab)`}
                                  >
                                    {/* Signed storage URL — next/image cannot optimize it. */}
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img
                                      src={url} alt={alt} loading="lazy"
                                      className="h-24 w-24 rounded border border-slate-200 object-cover dark:border-white/15"
                                    />
                                  </a>
                                ) : (
                                  <span className="flex h-24 w-24 items-center justify-center rounded border border-slate-200 px-2 text-center text-xs text-slate-500 dark:border-white/15 dark:text-slate-400">
                                    {p.file_name || "Photo"}
                                  </span>
                                )}
                                {p.caption && (
                                  <span className="mt-1 block max-w-24 break-words text-xs text-slate-500 dark:text-slate-400">
                                    {p.caption}
                                  </span>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
          </div>

          {/* ---- Milestones ---- */}
          <div>
            <div className="flex flex-wrap items-center gap-3">
              <h3 className="font-semibold text-[#0a1f44] dark:text-white">Milestones</h3>
              {canWrite && (
                <button
                  type="button"
                  className={`${btnGhost} ml-auto`}
                  aria-expanded={showMilestoneForm}
                  onClick={() => setShowMilestoneForm((v) => !v)}
                >
                  {showMilestoneForm ? "Close milestone form" : "Add milestone"}
                </button>
              )}
            </div>

            {canWrite && showMilestoneForm && (
              <form onSubmit={submitMilestone} className="mt-4 space-y-4 rounded-lg border border-slate-200 p-4 dark:border-white/10">
                <div>
                  <label htmlFor={`cp-ms-title-${uid}`} className={labelCls}>
                    Title <span aria-hidden="true">*</span>
                    <span className="sr-only">(required)</span>
                  </label>
                  <input
                    id={`cp-ms-title-${uid}`} required maxLength={300} className={inputCls}
                    value={milestoneForm.title}
                    onChange={(e) => setMilestoneForm({ ...milestoneForm, title: e.target.value })}
                  />
                </div>
                <div>
                  <label htmlFor={`cp-ms-desc-${uid}`} className={labelCls}>Description</label>
                  <textarea
                    id={`cp-ms-desc-${uid}`} rows={2} maxLength={10000} className={inputCls}
                    value={milestoneForm.description}
                    onChange={(e) => setMilestoneForm({ ...milestoneForm, description: e.target.value })}
                  />
                </div>
                <div>
                  <label htmlFor={`cp-ms-due-${uid}`} className={labelCls}>Due date</label>
                  <input
                    id={`cp-ms-due-${uid}`} type="date" className={inputCls}
                    value={milestoneForm.due_date}
                    onChange={(e) => setMilestoneForm({ ...milestoneForm, due_date: e.target.value })}
                  />
                </div>
                <label htmlFor={`cp-ms-visible-${uid}`} className="flex min-h-[44px] cursor-pointer items-center gap-3 text-sm text-slate-700 dark:text-slate-200">
                  <input
                    id={`cp-ms-visible-${uid}`} type="checkbox"
                    className="h-5 w-5 shrink-0 accent-green-700"
                    checked={milestoneForm.client_visible}
                    onChange={(e) => setMilestoneForm({ ...milestoneForm, client_visible: e.target.checked })}
                  />
                  Visible to client
                </label>
                <button type="submit" className={btnGreen} disabled={busy === "milestone"}>
                  {busy === "milestone" ? "Saving…" : "Add milestone"}
                </button>
              </form>
            )}

            {visibleMilestones.length === 0 ? (
              <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">No milestones yet.</p>
            ) : (
              <ul className="mt-4 space-y-3" aria-label="Milestone checklist">
                {visibleMilestones.map((m) => {
                  const status = (m.status ?? "pending") as MilestoneStatus;
                  return (
                    <li
                      key={m.id}
                      className="flex flex-wrap items-start gap-3 rounded-lg border border-slate-200 p-3 dark:border-white/10"
                    >
                      <span
                        aria-hidden="true"
                        className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-sm font-bold ${
                          status === "done"
                            ? "bg-green-700 text-white"
                            : status === "blocked"
                              ? "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300"
                              : "border-2 border-slate-300 text-transparent dark:border-white/25"
                        }`}
                      >
                        {status === "done" ? "✓" : status === "blocked" ? "!" : "✓"}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className={`font-medium text-[#0a1f44] dark:text-white ${status === "done" ? "line-through opacity-70" : ""}`}>
                          {m.title}
                        </p>
                        {m.description && (
                          <p className="mt-0.5 whitespace-pre-wrap text-sm text-slate-600 dark:text-slate-300">{m.description}</p>
                        )}
                        <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                          {[
                            m.due_date ? `Due ${fmtDate(m.due_date)}` : null,
                            status === "done" && m.completed_at ? `Completed ${fmtDate(m.completed_at)}` : null,
                            canWrite && m.client_visible === false ? "Not client-visible" : null,
                          ].filter(Boolean).join(" · ")}
                        </p>
                      </div>
                      {canWrite ? (
                        <div>
                          <label htmlFor={`cp-ms-status-${uid}-${m.id}`} className="sr-only">
                            Status for milestone {m.title}
                          </label>
                          <select
                            id={`cp-ms-status-${uid}-${m.id}`}
                            className="min-h-[44px] rounded border border-slate-500 bg-white px-2 py-2 text-sm text-slate-900 focus:border-green-700 focus:outline-none focus:ring-2 focus:ring-green-700/40 disabled:opacity-50 dark:border-white/30 dark:bg-white/5 dark:text-white"
                            value={MILESTONE_STATUSES.some((s) => s.value === status) ? status : "pending"}
                            disabled={busy === `milestone-${m.id}`}
                            onChange={(e) => setMilestoneStatus(m, e.target.value as MilestoneStatus)}
                          >
                            {MILESTONE_STATUSES.map((s) => (
                              <option key={s.value} value={s.value}>{s.label}</option>
                            ))}
                          </select>
                        </div>
                      ) : (
                        <StatusBadge status={status} />
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* ---- Scope changes ---- */}
          <div>
            <div className="flex flex-wrap items-center gap-3">
              <h3 className="font-semibold text-[#0a1f44] dark:text-white">Scope changes</h3>
              {canWrite && (
                <button
                  type="button"
                  className={`${btnGhost} ml-auto`}
                  aria-expanded={showScopeForm}
                  onClick={() => setShowScopeForm((v) => !v)}
                >
                  {showScopeForm ? "Close request form" : "Request scope change"}
                </button>
              )}
            </div>

            {canWrite && showScopeForm && (
              <form onSubmit={submitScopeChange} className="mt-4 space-y-4 rounded-lg border border-slate-200 p-4 dark:border-white/10">
                <div>
                  <label htmlFor={`cp-sc-title-${uid}`} className={labelCls}>
                    Title <span aria-hidden="true">*</span>
                    <span className="sr-only">(required)</span>
                  </label>
                  <input
                    id={`cp-sc-title-${uid}`} required maxLength={300} className={inputCls}
                    placeholder="e.g. Add second floor restrooms"
                    value={scopeForm.title}
                    onChange={(e) => setScopeForm({ ...scopeForm, title: e.target.value })}
                  />
                </div>
                <div>
                  <label htmlFor={`cp-sc-desc-${uid}`} className={labelCls}>Description</label>
                  <textarea
                    id={`cp-sc-desc-${uid}`} rows={3} maxLength={10000} className={inputCls}
                    value={scopeForm.description}
                    onChange={(e) => setScopeForm({ ...scopeForm, description: e.target.value })}
                  />
                </div>
                <div>
                  <label htmlFor={`cp-sc-reason-${uid}`} className={labelCls}>Reason</label>
                  <textarea
                    id={`cp-sc-reason-${uid}`} rows={2} maxLength={10000} className={inputCls}
                    value={scopeForm.reason}
                    onChange={(e) => setScopeForm({ ...scopeForm, reason: e.target.value })}
                  />
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  {mode !== "employee" && (
                  <div>
                    <label htmlFor={`cp-sc-price-${uid}`} className={labelCls}>{mode === "contractor" ? "Requested additional amount ($)" : "Price impact ($)"}</label>
                    <input
                      id={`cp-sc-price-${uid}`} type="number" step="0.01" inputMode="decimal"
                      className={inputCls} placeholder="0.00"
                      value={scopeForm.price_impact}
                      onChange={(e) => setScopeForm({ ...scopeForm, price_impact: e.target.value })}
                    />
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      Positive adds cost; negative is a credit.
                    </p>
                  </div>
                  )}
                  <div>
                    <label htmlFor={`cp-sc-days-${uid}`} className={labelCls}>Time impact (days)</label>
                    <input
                      id={`cp-sc-days-${uid}`} type="number" step={1} inputMode="numeric"
                      className={inputCls} placeholder="0"
                      value={scopeForm.time_impact_days}
                      onChange={(e) => setScopeForm({ ...scopeForm, time_impact_days: e.target.value })}
                    />
                  </div>
                </div>
                <button type="submit" className={btnGreen} disabled={busy === "scope"}>
                  {busy === "scope" ? "Sending…" : "Send scope-change request"}
                </button>
              </form>
            )}

            {visibleScopeChanges.length === 0 ? (
              <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">
                No scope changes requested.
              </p>
            ) : (
              <ul className="mt-4 space-y-3" aria-label="Scope change requests">
                {visibleScopeChanges.map((sc) => {
                  const status = (sc.status ?? "pending").toLowerCase();
                  const isPending = status === "pending";
                  return (
                    <li key={sc.id} className="rounded-lg border border-slate-200 p-4 dark:border-white/10">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="font-medium text-[#0a1f44] dark:text-white">{sc.title}</span>
                        <StatusBadge status={status} />
                        <span className="ml-auto text-xs text-slate-500 dark:text-slate-400">
                          {[mode !== "client" && sc.requested_by_name ? `Requested by ${sc.requested_by_name}` : null,
                            fmtDate(sc.created_at)].filter(Boolean).join(" · ")}
                        </span>
                      </div>
                      {sc.description && (
                        <p className="mt-1 whitespace-pre-wrap text-sm text-slate-700 dark:text-slate-200">{sc.description}</p>
                      )}
                      {sc.reason && (
                        <p className="mt-1 text-sm text-slate-700 dark:text-slate-200">
                          <span className="font-semibold">Reason: </span>
                          <span className="whitespace-pre-wrap">{sc.reason}</span>
                        </p>
                      )}
                      <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
                        {(mode === "admin" || mode === "client") && (<>
                        Price impact: <span className="font-semibold">{money(sc.price_impact)}</span></>)}
                        {" · "}Time impact:{" "}
                        <span className="font-semibold">
                          {sc.time_impact_days == null
                            ? "—"
                            : `${sc.time_impact_days > 0 ? "+" : ""}${sc.time_impact_days} day${Math.abs(sc.time_impact_days) === 1 ? "" : "s"}`}
                        </span>
                      </p>
                      {status === "approved" && sc.amount_applied_at && mode === "admin" && (
                        <p className="mt-2 text-sm font-medium text-green-700 dark:text-green-400">
                          Added to contract total: {moneyPlain(sc.contract_amount_before)} → {moneyPlain(sc.contract_amount_after)}
                          {" "}({fmtDate(sc.amount_applied_at)})
                        </p>
                      )}
                      {status === "approved" && !sc.amount_applied_at && mode === "admin" && (
                        <p className="mt-2 text-sm font-medium text-amber-700 dark:text-amber-400">
                          Approved before amount tracking — not in the contract total yet.
                          Run migration 0027 to add {money(sc.price_impact)} once.
                        </p>
                      )}
                      {!isPending && (sc.decision_note || sc.decided_at) && (
                        <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
                          {sc.decided_at && <>Decided {fmtDate(sc.decided_at)}. </>}
                          {sc.decision_note && <span className="whitespace-pre-wrap">Note: {sc.decision_note}</span>}
                        </p>
                      )}
                      {isPending && mode === "admin" && (
                        <div className="mt-3 space-y-3">
                          <div>
                            <label htmlFor={`cp-sc-note-${uid}-${sc.id}`} className={labelCls}>
                              Decision note (optional)
                            </label>
                            <input
                              id={`cp-sc-note-${uid}-${sc.id}`} type="text" maxLength={2000}
                              className={inputCls}
                              placeholder="Note sent with the decision"
                              value={decisionNotes[sc.id] ?? ""}
                              onChange={(e) => setDecisionNotes({ ...decisionNotes, [sc.id]: e.target.value })}
                            />
                          </div>
                          <div className="flex flex-wrap gap-3">
                            <button
                              type="button" className={btnGreen}
                              disabled={busy === `scope-${sc.id}`}
                              onClick={() => decideScopeChange(sc, "approved")}
                            >
                              Approve{sc.price_impact ? ` (${money(sc.price_impact)} to contract total)` : ""}
                            </button>
                            <button
                              type="button" className={btnDanger}
                              disabled={busy === `scope-${sc.id}`}
                              onClick={() => decideScopeChange(sc, "rejected")}
                            >
                              Reject
                            </button>
                          </div>
                        </div>
                      )}
                      {isPending && (mode === "contractor" || mode === "employee") && me && sc.requested_by === me.id && (
                        <button
                          type="button" className={`${btnGhost} mt-3`}
                          disabled={busy === `scope-${sc.id}`}
                          onClick={() => decideScopeChange(sc, "withdrawn")}
                        >
                          Withdraw request
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
