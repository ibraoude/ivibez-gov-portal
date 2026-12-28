"use client";

// My Work: the signed-in person's own employee profile, weekly timesheet
// (Sun–Sat, Eastern) and own payments. Daily entries save as drafts; the
// week can only be submitted on Saturday ET (by 11:59 PM ET), approval is
// due the following Tuesday by 12:00 PM ET. Submitted entries lock.
// No approval controls here — another admin/manager approves on /employees
// (no self-approval). Own pay rate is shown ONLY to owner/admin: it lives
// in employee_pay, whose RLS blocks managers and employees, so it is not
// even queried for them.

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  supabase, useProfile, input, label, btnPrimary, btnGreen, btnGhost, card,
  PageHeader, Stat, Badge, Empty, ErrorNote, money, fmtDate,
} from "@/app/components/backoffice/shared";

type Employee = {
  id: string; org_id: string | null; full_name: string; email: string | null;
  phone: string | null; job_title: string | null; role: string;
  employment_type: string; status: string; start_date: string | null;
};
type Timesheet = {
  id: string; employee_id: string | null; profile_id: string | null;
  work_date: string; hours: number; description: string | null; status: string;
  submitted_at: string | null;
  // Added by migration 0005; absent before it runs — code tolerates both.
  week_start?: string | null; approval_due_at?: string | null;
  rejection_reason?: string | null;
};
type Payment = {
  id: string; period_start: string | null; period_end: string | null;
  hours: number | null; gross_amount: number | null; status: string;
  method: string | null; paid_at: string | null;
};

// ---- Eastern-time date helpers (all rules are ET, not browser-local) ----

const ET = "America/New_York";

/** Today's calendar date in ET as YYYY-MM-DD. */
function todayET(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: ET, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function addDays(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday, for a YYYY-MM-DD calendar date. */
function dowOf(dateStr: string): number {
  return new Date(`${dateStr}T12:00:00Z`).getUTCDay();
}

function weekStartOf(dateStr: string): string {
  return addDays(dateStr, -dowOf(dateStr));
}

/** ISO instant for a wall-clock time in ET on a YYYY-MM-DD date. */
function etWallToIso(dateStr: string, hour: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  let utc = Date.UTC(y, m - 1, d, hour, 0, 0);
  for (let i = 0; i < 2; i++) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: ET, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
    }).formatToParts(new Date(utc));
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
    const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
    utc += Date.UTC(y, m - 1, d, hour, 0, 0) - asUtc;
  }
  return new Date(utc).toISOString();
}

/** Approval due: Tuesday after the week's Saturday, 12:00 PM ET. */
function approvalDueIso(weekStart: string): string {
  return etWallToIso(addDays(weekStart, 9), 12);
}

const fmtDay = (dateStr: string) =>
  new Date(`${dateStr}T12:00:00Z`).toLocaleDateString("en-US", {
    weekday: "short", month: "short", day: "numeric", timeZone: "UTC",
  });

const fmtEtDateTime = (iso: string) =>
  new Date(iso).toLocaleString("en-US", {
    timeZone: ET, weekday: "short", month: "short", day: "numeric",
    hour: "numeric", minute: "2-digit",
  }) + " ET";

const isMissingColumn = (msg: string) =>
  /week_start|approval_due_at|rejection_reason|column|schema cache/i.test(msg);

export default function MyWorkPage() {
  const { profile, loading } = useProfile();
  const [employee, setEmployee] = useState<Employee | null>(null);
  const [employeeLoaded, setEmployeeLoaded] = useState(false);
  const [payRate, setPayRate] = useState<{ pay_rate: number | null; pay_type: string } | null>(null);
  const [entries, setEntries] = useState<Timesheet[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [enabling, setEnabling] = useState(false);

  const today = useMemo(() => todayET(), []);
  const [weekStart, setWeekStart] = useState(() => weekStartOf(todayET()));
  const weekEnd = addDays(weekStart, 6);
  const isSaturdayET = dowOf(today) === 6;
  const nextSaturday = isSaturdayET ? today : addDays(today, 6 - dowOf(today));

  const [form, setForm] = useState({ work_date: today, hours: "", description: "" });
  const [editingId, setEditingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!profile) return;
    const { data: emp, error: empErr } = await supabase
      .from("employees").select("*").eq("profile_id", profile.id).maybeSingle();
    if (empErr) setError(empErr.message);
    setEmployee(emp ?? null);
    setEmployeeLoaded(true);

    // Own pay rate: owner/admin only, mirroring employee_pay RLS.
    if (emp && profile.isAdmin) {
      const { data: pay } = await supabase
        .from("employee_pay").select("pay_rate, pay_type").eq("employee_id", emp.id).maybeSingle();
      setPayRate(pay ?? null);
    } else {
      setPayRate(null);
    }

    let q = supabase.from("timesheets").select("*")
      .gte("work_date", weekStart).lte("work_date", addDays(weekStart, 6))
      .order("work_date");
    q = emp
      ? q.or(`profile_id.eq.${profile.id},employee_id.eq.${emp.id}`)
      : q.eq("profile_id", profile.id);
    const { data: ts, error: tsErr } = await q;
    if (tsErr) setError(tsErr.message);
    else { setEntries(ts ?? []); if (!empErr) setError(""); }

    if (emp) {
      const { data: pays } = await supabase
        .from("employee_payments").select("*").eq("employee_id", emp.id)
        .order("created_at", { ascending: false }).limit(50);
      setPayments(pays ?? []);
    } else {
      setPayments([]);
    }
  }, [profile, weekStart]);

  useEffect(() => { if (profile) load(); }, [profile, load]);

  async function enableEmployeeProfile() {
    if (!profile || enabling) return;
    setEnabling(true);
    setError("");
    const name =
      (profile.email ? profile.email.split("@")[0].replace(/[._-]+/g, " ").trim() : "") ||
      "Employee";
    const { error: err } = await supabase.from("employees").insert({
      org_id: profile.org_id, profile_id: profile.id, full_name: name,
      email: profile.email, employment_type: "1099", role: "admin",
      created_by: profile.id,
    });
    setEnabling(false);
    if (err) { setError(err.message); return; }
    setNotice("Employee profile enabled. You can log timesheets and expenses now.");
    load();
  }

  async function saveEntry(ev: React.FormEvent) {
    ev.preventDefault();
    if (!profile) return;
    const hours = Number(form.hours);
    if (!form.work_date || !(hours > 0) || hours > 24) {
      setError("Enter a work date and hours between 0 and 24.");
      return;
    }
    setError("");
    setNotice("");
    if (editingId) {
      const { error: err } = await supabase.from("timesheets")
        .update({ work_date: form.work_date, hours, description: form.description || null })
        .eq("id", editingId).in("status", ["draft", "rejected"]);
      if (err) { setError(err.message); return; }
      setEditingId(null);
    } else {
      const base = {
        org_id: employee?.org_id ?? profile.org_id,
        employee_id: employee?.id ?? null,
        profile_id: profile.id,
        work_date: form.work_date,
        hours,
        description: form.description || null,
        status: "draft",
      };
      let { error: err } = await supabase.from("timesheets")
        .insert({ ...base, week_start: weekStartOf(form.work_date) });
      if (err && isMissingColumn(err.message)) {
        ({ error: err } = await supabase.from("timesheets").insert(base));
      }
      if (err) { setError(err.message); return; }
    }
    setForm({ work_date: form.work_date, hours: "", description: "" });
    // Jump to the week the entry belongs to so it's visible.
    setWeekStart(weekStartOf(form.work_date));
    load();
  }

  async function deleteEntry(t: Timesheet) {
    const { error: err } = await supabase.from("timesheets")
      .delete().eq("id", t.id).in("status", ["draft", "rejected"]);
    if (err) setError(err.message);
    else load();
  }

  const submittable = entries.filter((t) => t.status === "draft" || t.status === "rejected");
  const canSubmit = isSaturdayET && submittable.length > 0;

  async function submitWeek() {
    if (!canSubmit) return;
    setError("");
    setNotice("");
    const ids = submittable.map((t) => t.id);
    const submittedAt = new Date().toISOString();
    let { error: err } = await supabase.from("timesheets").update({
      status: "submitted",
      submitted_at: submittedAt,
      week_start: weekStart,
      approval_due_at: approvalDueIso(weekStart),
      rejection_reason: null,
    }).in("id", ids);
    if (err && isMissingColumn(err.message)) {
      // Pre-0005 schema: same submission without the new columns.
      ({ error: err } = await supabase.from("timesheets").update({
        status: "submitted", submitted_at: submittedAt,
      }).in("id", ids));
    }
    if (err) { setError(err.message); return; }
    setNotice(
      `Week submitted. Approval is due ${fmtEtDateTime(approvalDueIso(weekStart))} — another admin/manager approves it (no self-approval).`
    );
    load();
  }

  if (loading) return <p className="p-8 text-slate-500">Loading…</p>;

  const weekHours = entries.reduce((s, t) => s + Number(t.hours || 0), 0);
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const submittedDue =
    entries.find((t) => t.approval_due_at)?.approval_due_at ??
    (entries.some((t) => ["submitted", "approved", "paid"].includes(t.status))
      ? approvalDueIso(weekStart)
      : null);

  return (
    <div className="mx-auto max-w-7xl p-6">
      <PageHeader
        title="My Work"
        sub="Your employee profile, weekly timesheet and payments. Entries save as drafts; submit the week on Saturday (ET)."
      />
      <ErrorNote error={error} />
      {notice && (
        <p role="status" className="mb-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </p>
      )}

      {employeeLoaded && !employee && (
        <div className={`${card} mb-6`}>
          <h2 className="font-bold text-[#0a1f44]">No employee profile yet</h2>
          <p className="mt-1 text-sm text-slate-500">
            {profile?.isManager
              ? "Enable your employee profile to log timesheets and expenses under your own name. You can also do this from the Employee view in the sidebar."
              : "Ask an admin to add you as an employee and link your login, then your timesheet will appear here."}
          </p>
          {profile?.isManager && (
            <button type="button" className={`${btnGreen} mt-4`} onClick={enableEmployeeProfile} disabled={enabling}>
              {enabling ? "Creating…" : "Enable my employee profile"}
            </button>
          )}
        </div>
      )}

      {employee && (
        <div className={`${card} mb-6`}>
          <h2 className="font-bold text-[#0a1f44]">{employee.full_name}</h2>
          <p className="mt-1 text-sm text-slate-500">
            {[employee.job_title, employee.email, employee.phone].filter(Boolean).join(" · ")}
          </p>
          <p className="mt-2 flex flex-wrap items-center gap-2 text-sm">
            <Badge text={employee.employment_type} />
            <Badge text={employee.status} />
            <span className="capitalize text-slate-600">{employee.role}</span>
            {employee.start_date && (
              <span className="text-slate-500">since {fmtDate(employee.start_date)}</span>
            )}
          </p>
          {profile?.isAdmin && (
            <p className="mt-2 text-sm text-slate-600">
              My pay rate (owner/admin only):{" "}
              <strong className="text-[#0a1f44]">
                {payRate?.pay_rate != null ? `${money(payRate.pay_rate)} / ${payRate.pay_type}` : "not set"}
              </strong>
            </p>
          )}
          <p className="mt-3 text-sm">
            <Link href="/expenses" className="font-semibold text-emerald-700 underline">
              My expenses
            </Link>
          </p>
        </div>
      )}

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Hours this week" value={weekHours} accent />
        <Stat label="Draft entries" value={submittable.length} />
        <Stat label="Submitted" value={entries.filter((t) => t.status === "submitted").length} />
        <Stat label="Approved / paid" value={entries.filter((t) => t.status === "approved" || t.status === "paid").length} />
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[1fr_360px]">
        <div className="space-y-6">
          <div className={card}>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-bold text-[#0a1f44]">
                Week of {fmtDay(weekStart)} – {fmtDay(weekEnd)}
              </h2>
              <span className="ml-auto flex gap-2">
                <button type="button" className={btnGhost} aria-label="Previous week"
                  onClick={() => setWeekStart(addDays(weekStart, -7))}>← Prev</button>
                <button type="button" className={btnGhost}
                  onClick={() => setWeekStart(weekStartOf(today))}>This week</button>
                <button type="button" className={btnGhost} aria-label="Next week"
                  onClick={() => setWeekStart(addDays(weekStart, 7))}>Next →</button>
              </span>
            </div>

            <div className="mt-4 divide-y">
              {days.map((day) => {
                const dayEntries = entries.filter((t) => t.work_date === day);
                return (
                  <div key={day} className={`py-3 ${day === today ? "rounded bg-emerald-50/60 px-2" : ""}`}>
                    <p className="text-sm font-semibold text-[#0a1f44]">
                      {fmtDay(day)}{day === today ? " (today, ET)" : ""}
                      <span className="ml-2 font-normal text-slate-500">
                        {dayEntries.reduce((s, t) => s + Number(t.hours || 0), 0)} hrs
                      </span>
                    </p>
                    {dayEntries.length === 0 ? (
                      <p className="text-sm text-slate-400">No entry</p>
                    ) : (
                      <ul className="mt-1 space-y-2">
                        {dayEntries.map((t) => {
                          const locked = !["draft", "rejected"].includes(t.status);
                          return (
                            <li key={t.id} className="flex flex-wrap items-center gap-2 text-sm">
                              <span className="font-semibold">{t.hours} hrs</span>
                              <span className="text-slate-500">{t.description ?? "—"}</span>
                              <Badge text={t.status} />
                              {t.status === "rejected" && t.rejection_reason && (
                                <span className="text-red-700">Reason: {t.rejection_reason}</span>
                              )}
                              {locked ? (
                                <span className="text-xs text-slate-400">Locked after submission</span>
                              ) : (
                                <span className="ml-auto flex gap-2">
                                  <button type="button" className={btnGhost}
                                    aria-label={`Edit entry on ${fmtDay(t.work_date)}`}
                                    onClick={() => {
                                      setEditingId(t.id);
                                      setForm({ work_date: t.work_date, hours: String(t.hours), description: t.description ?? "" });
                                    }}>Edit</button>
                                  <button type="button" className={btnGhost}
                                    aria-label={`Delete entry on ${fmtDay(t.work_date)}`}
                                    onClick={() => deleteEntry(t)}>Delete</button>
                                </span>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="mt-5 rounded border border-slate-200 bg-slate-50 p-4">
              <p className="text-sm text-slate-600">
                Rule: save daily entries as drafts during the week, then submit the
                whole week on <strong>Saturday by 11:59 PM ET</strong>. Approval is
                due the following <strong>Tuesday by 12:00 PM ET</strong>
                {submittedDue ? <> (this week: {fmtEtDateTime(submittedDue)})</> : null}.
                Another admin/manager approves — you cannot approve your own week.
              </p>
              <p className="mt-1 text-sm text-slate-600" role="status">
                {isSaturdayET
                  ? "Today is Saturday (ET) — you can submit now."
                  : `Next submission day: Saturday, ${fmtDay(nextSaturday)} (ET).`}
              </p>
              <button
                type="button"
                className={`${btnGreen} mt-3`}
                onClick={submitWeek}
                disabled={!canSubmit}
                aria-describedby="submit-week-hint"
              >
                Submit week ({submittable.length} {submittable.length === 1 ? "entry" : "entries"})
              </button>
              <p id="submit-week-hint" className="mt-2 text-xs text-slate-500">
                {!isSaturdayET
                  ? "Disabled until Saturday ET."
                  : submittable.length === 0
                    ? "No draft entries in this week to submit."
                    : "Submitted entries lock and go to the approval queue."}
              </p>
            </div>
          </div>

          <div tabIndex={0} role="region" aria-label="Scrollable table" className={`${card} overflow-x-auto p-0`}>
            <h2 className="px-5 pt-5 font-bold text-[#0a1f44]">My payments</h2>
            {payments.length === 0 ? (
              <Empty text="No payments yet." />
            ) : (
              <table className="mt-3 w-full text-left text-sm">
                <caption className="sr-only">My payments</caption>
                <thead><tr className="border-b bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <th scope="col" className="px-4 py-3">Period</th>
                  <th scope="col" className="px-4 py-3">Hours</th>
                  <th scope="col" className="px-4 py-3">Gross</th>
                  <th scope="col" className="px-4 py-3">Method</th>
                  <th scope="col" className="px-4 py-3">Status</th>
                </tr></thead>
                <tbody>
                  {payments.map((p) => (
                    <tr key={p.id} className="border-b">
                      <td className="px-4 py-3">{fmtDate(p.period_start)} – {fmtDate(p.period_end)}</td>
                      <td className="px-4 py-3">{p.hours ?? "—"}</td>
                      <td className="px-4 py-3">{money(p.gross_amount)}</td>
                      <td className="px-4 py-3">{p.method ?? "—"}</td>
                      <td className="px-4 py-3">
                        <Badge text={p.status} />
                        {p.paid_at && <span className="block text-xs text-slate-500">{fmtDate(p.paid_at)}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>

        <form className={card} onSubmit={saveEntry}>
          <h2 className="font-bold text-[#0a1f44]">
            {editingId ? "Edit entry" : "Add daily entry"}
          </h2>
          <p className="mt-1 text-sm text-slate-500">Saved as a draft until you submit the week on Saturday.</p>
          <label htmlFor="my-work-date" className={label}>Work date *</label>
          <input id="my-work-date" type="date" required className={input}
            value={form.work_date}
            onChange={(e) => setForm({ ...form, work_date: e.target.value })} />
          <label htmlFor="my-work-hours" className={label}>Hours *</label>
          <input id="my-work-hours" type="number" min="0" max="24" step="0.25" required className={input}
            value={form.hours}
            onChange={(e) => setForm({ ...form, hours: e.target.value })} />
          <label htmlFor="my-work-description" className={label}>What did you work on?</label>
          <input id="my-work-description" className={input}
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })} />
          <button className={`${btnPrimary} mt-5 w-full`} type="submit">
            {editingId ? "Save changes" : "Save draft entry"}
          </button>
          {editingId && (
            <button type="button" className={`${btnGhost} mt-2 w-full`}
              onClick={() => { setEditingId(null); setForm({ work_date: today, hours: "", description: "" }); }}>
              Cancel edit
            </button>
          )}
        </form>
      </div>
    </div>
  );
}
