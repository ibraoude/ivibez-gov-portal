"use client";

// My Work: the signed-in person's own employee profile, timesheet calendar
// (month grid + week view, Sun–Sat weeks, Eastern) and own payments. Pick a
// past/today date on the calendar, enter hours + notes/project, save draft.
// Daily entries save as drafts; the
// week can only be submitted on Saturday ET (by 11:59 PM ET), approval is
// due the following Tuesday by 12:00 PM ET. Submitted entries lock.
// Approval: admins approve on /employees; managers (who cannot open the
// admin-only roster) get a submitted-timesheets queue at the bottom of
// this page — names/hours only, no pay rates or roster PII, and never
// their own entries (no self-approval; DB guard enforces it too).
// Own pay rate is shown ONLY to owner/admin: it lives
// in employee_pay, whose RLS blocks managers and employees, so it is not
// even queried for them.

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  supabase, useProfile, input, label, btnPrimary, btnGreen, btnGhost, card,
  PageHeader, Stat, Badge, Empty, ErrorNote, money, fmtDate,
} from "@/app/components/backoffice/shared";
import TimesheetCalendar, {
  ET, todayET, addDays, dowOf, weekStartOf, fmtDay, monthGridRange,
  ENTRY_TYPES, ENTRY_TYPE_META, FUTURE_ENTRY_TYPES, entryTypeOf, futureEntryError,
} from "@/app/components/backoffice/TimesheetCalendar";
import { ProfilePhotoUpload } from "@/app/components/backoffice/profile-photo";
import { displayName } from "@/lib/display-name";

type Employee = {
  id: string; org_id: string | null; full_name: string; email: string | null;
  phone: string | null; job_title: string | null; role: string;
  employment_type: string; status: string; start_date: string | null;
};
type Timesheet = {
  id: string; employee_id: string | null; profile_id: string | null;
  work_date: string; hours: number; description: string | null; status: string;
  entry_type?: string | null; // migration 0013; absent before it runs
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

const fmtEtDateTime = (iso: string) =>
  new Date(iso).toLocaleString("en-US", {
    timeZone: ET, weekday: "short", month: "short", day: "numeric",
    hour: "numeric", minute: "2-digit",
  }) + " ET";

const isMissingColumn = (msg: string) =>
  /week_start|approval_due_at|rejection_reason|entry_type|column|schema cache/i.test(msg);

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
  const [selectedDate, setSelectedDate] = useState(today);
  // Entries are loaded for whatever range the calendar is showing (month
  // grid or week); stats/submit stay scoped to the selected date's week.
  const [visibleRange, setVisibleRange] = useState(() => monthGridRange(today));
  const weekStart = weekStartOf(selectedDate);
  const weekEnd = addDays(weekStart, 6);
  // Always include the selected week, even while browsing another month,
  // so week total / submit count never read from unloaded entries.
  const range = useMemo(() => ({
    start: visibleRange.start < weekStart ? visibleRange.start : weekStart,
    end: visibleRange.end > weekEnd ? visibleRange.end : weekEnd,
  }), [visibleRange, weekStart, weekEnd]);
  const isSaturdayET = dowOf(today) === 6;
  const nextSaturday = isSaturdayET ? today : addDays(today, 6 - dowOf(today));

  const [form, setForm] = useState({ hours: "", description: "", entry_type: "work" });
  // Manager approval queue (manager-only; admins use /employees).
  const [approvalQueue, setApprovalQueue] = useState<Timesheet[]>([]);
  const [queueNames, setQueueNames] = useState<Record<string, string>>({});
  const [reviewingId, setReviewingId] = useState<string | null>(null);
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
      .gte("work_date", range.start).lte("work_date", range.end)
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

    // Manager timesheet approval queue: org submitted entries (timesheets
    // RLS allows manager org-wide approval), excluding the manager's own
    // (no self-approval). Names via profiles_directory — no roster, pay
    // rates, email or phone. Admins keep using /employees.
    if (profile.isManagerOnly && profile.org_id) {
      const { data: submitted } = await supabase
        .from("timesheets")
        .select("id, employee_id, profile_id, work_date, hours, description, status, entry_type, submitted_at, week_start, approval_due_at")
        .eq("org_id", profile.org_id)
        .eq("status", "submitted")
        .order("work_date", { ascending: true })
        .limit(200);
      const queue = (submitted ?? []).filter(
        (x: Timesheet) => x.profile_id !== profile.id && x.employee_id !== emp?.id
      );
      setApprovalQueue(queue);
      const ids = Array.from(new Set(
        queue.map((x: Timesheet) => x.profile_id).filter(Boolean)
      )) as string[];
      if (ids.length) {
        const { data: people } = await supabase
          .from("profiles_directory")
          .select("id, full_name, first_name, last_name")
          .in("id", ids);
        const map: Record<string, string> = {};
        (people ?? []).forEach((person) => {
          map[person.id] = displayName(person, "Employee");
        });
        setQueueNames(map);
      } else {
        setQueueNames({});
      }
    } else {
      setApprovalQueue([]);
      setQueueNames({});
    }
  }, [profile, range]);

  useEffect(() => { if (profile) load(); }, [profile, load]);

  async function enableEmployeeProfile() {
    if (!profile || enabling) return;
    setEnabling(true);
    setError("");
    const name =
      (profile.first_name || profile.last_name || profile.full_name)
        ? profile.displayName
        : "Employee";
    const { error: err } = await supabase.from("employees").insert({
      org_id: profile.org_id, profile_id: profile.id, full_name: name,
      email: profile.email, employment_type: "1099",
      // Mirror the profile role (was always "admin", even for a member).
      role: profile.role === "manager" ? "manager"
        : ["owner", "admin"].includes(profile.role ?? "") ? "admin" : "employee",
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
    const futureErr = futureEntryError(selectedDate, form.entry_type, today);
    if (futureErr) { setError(futureErr); return; }
    if (!(hours > 0) || hours > 24) {
      setError("Enter hours between 0 and 24.");
      return;
    }
    setError("");
    setNotice("");
    if (editingId) {
      const patch = {
        work_date: selectedDate, hours, description: form.description || null,
        entry_type: form.entry_type,
        week_start: weekStartOf(selectedDate),
      };
      let { error: err } = await supabase.from("timesheets")
        .update(patch).eq("id", editingId).in("status", ["draft", "rejected"]);
      if (err && isMissingColumn(err.message)) {
        const rest = { work_date: patch.work_date, hours: patch.hours, description: patch.description };
        ({ error: err } = await supabase.from("timesheets")
          .update(rest).eq("id", editingId).in("status", ["draft", "rejected"]));
      }
      if (err) { setError(err.message); return; }
      setEditingId(null);
    } else {
      const base = {
        org_id: employee?.org_id ?? profile.org_id,
        employee_id: employee?.id ?? null,
        profile_id: profile.id,
        work_date: selectedDate,
        hours,
        description: form.description || null,
        entry_type: form.entry_type,
        status: "draft",
      };
      let { error: err } = await supabase.from("timesheets")
        .insert({ ...base, week_start: weekStartOf(selectedDate) });
      if (err && isMissingColumn(err.message)) {
        const { entry_type: _et, ...rest } = base;
        ({ error: err } = await supabase.from("timesheets").insert(rest));
      }
      if (err) { setError(err.message); return; }
    }
    setForm({ hours: "", description: "", entry_type: "work" });
    setNotice(`Draft saved for ${fmtDay(selectedDate)}.`);
    load();
  }

  async function deleteEntry(t: Timesheet) {
    const { error: err } = await supabase.from("timesheets")
      .delete().eq("id", t.id).in("status", ["draft", "rejected"]);
    if (err) setError(err.message);
    else load();
  }

  const weekEntries = entries.filter((t) => t.work_date >= weekStart && t.work_date <= weekEnd);
  const submittable = weekEntries.filter((t) => t.status === "draft" || t.status === "rejected");
  // PTO/Holiday requests can be submitted any day so they can be approved
  // ahead of time; a week containing work (or sick/unpaid/other) entries
  // still submits only on Saturday ET.
  const leaveOnly = submittable.length > 0 &&
    submittable.every((t) => (FUTURE_ENTRY_TYPES as string[]).includes(entryTypeOf(t)));
  const canSubmit = submittable.length > 0 && (isSaturdayET || leaveOnly);

  async function reviewQueueEntry(entry: Timesheet, status: "approved" | "rejected") {
    if (!profile || reviewingId) return;
    if (entry.profile_id === profile.id || (employee && entry.employee_id === employee.id)) {
      setError("You cannot approve or reject your own timesheet — another admin/manager must.");
      return;
    }
    setReviewingId(entry.id);
    setError("");
    const { data: updatedRows, error: err } = await supabase
      .from("timesheets")
      .update({
        status,
        approved_by: profile.id,
        approved_at: new Date().toISOString(),
      })
      .eq("id", entry.id)
      .eq("status", "submitted")
      .select("id");
    setReviewingId(null);
    if (err) { setError(err.message); return; }
    if (!updatedRows?.length) {
      setError("That entry was already reviewed or is not yours to approve.");
      load();
      return;
    }
    setNotice(status === "approved" ? "Timesheet entry approved." : "Timesheet entry rejected.");
    load();
  }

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

  const weekHours = weekEntries.reduce((s, t) => s + Number(t.hours || 0), 0);
  const selectedEntries = entries.filter((t) => t.work_date === selectedDate);
  const submittedDue =
    weekEntries.find((t) => t.approval_due_at)?.approval_due_at ??
    (weekEntries.some((t) => ["submitted", "approved", "paid"].includes(t.status))
      ? approvalDueIso(weekStart)
      : null);

  function pickDate(date: string) {
    // Moving to another day starts a fresh entry there (an in-progress edit
    // of a different day is dropped, never silently moved).
    if (editingId && date !== selectedDate) {
      setEditingId(null);
      setForm({ hours: "", description: "", entry_type: "work" });
    }
    setSelectedDate(date);
  }

  return (
    <div className="w-full min-w-0">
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
          <div className="mb-5 border-b border-slate-100 pb-5">
            <ProfilePhotoUpload name={employee.full_name} />
          </div>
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
        <Stat label="Submitted" value={weekEntries.filter((t) => t.status === "submitted").length} />
        <Stat label="Approved / paid" value={weekEntries.filter((t) => t.status === "approved" || t.status === "paid").length} />
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[1fr_360px]">
        <div className="space-y-6">
          <div className="rounded-lg border border-slate-200 bg-white p-3 shadow-sm sm:p-5">
            <h2 className="font-bold text-[#0a1f44]">Timesheet calendar</h2>
            <p className="mb-3 mt-1 text-sm text-slate-500">
              Pick a day, choose the entry type (Work, Holiday, PTO, Sick, Unpaid,
              Other), enter hours and notes, and save the draft. Days up to 2 weeks
              ahead are for PTO/Holiday only. Badges show type, status and hours.
            </p>
            <TimesheetCalendar
              idPrefix="my-work-cal"
              entries={entries}
              today={today}
              selectedDate={selectedDate}
              onSelectDate={pickDate}
              onVisibleRangeChange={(start, end) =>
                setVisibleRange((r) => (r.start === start && r.end === end ? r : { start, end }))}
            />
            <p className="mt-4 flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded border border-slate-200 bg-slate-50 px-4 py-3 text-sm" role="status">
              <span className="font-semibold text-[#0a1f44]">
                Week of {fmtDay(weekStart)} – {fmtDay(weekEnd)}
              </span>
              <span>Week total: <strong>{weekHours} hrs</strong></span>
              <span className="text-slate-500">
                {submittable.length} draft {submittable.length === 1 ? "entry" : "entries"} to submit
              </span>
              {ENTRY_TYPES.map((t) => {
                const hrs = weekEntries.filter((e) => entryTypeOf(e) === t)
                  .reduce((sum, e) => sum + Number(e.hours || 0), 0);
                return hrs > 0 ? (
                  <span key={t} className={`rounded px-1.5 py-0.5 text-xs font-semibold ${ENTRY_TYPE_META[t].badge}`}>
                    {ENTRY_TYPE_META[t].symbol} {ENTRY_TYPE_META[t].label}: {hrs} hrs
                  </span>
                ) : null;
              })}
            </p>
            <div className="mt-5 rounded border border-slate-200 bg-slate-50 p-4">
              <p className="text-sm text-slate-600">
                Rule: save daily entries as drafts during the week, then submit the
                whole week on <strong>Saturday by 11:59 PM ET</strong>. PTO/Holiday
                can be entered up to 2 weeks ahead and submitted any day for advance
                approval; work hours can never be future-dated. Approval is
                due the following <strong>Tuesday by 12:00 PM ET</strong>
                {submittedDue ? <> (this week: {fmtEtDateTime(submittedDue)})</> : null}.
                Another admin/manager approves — you cannot approve your own week.
              </p>
              <p className="mt-1 text-sm text-slate-600" role="status">
                {isSaturdayET
                  ? "Today is Saturday (ET) — you can submit now."
                  : leaveOnly
                    ? "This week's drafts are PTO/Holiday only — you can submit now for advance approval."
                    : `Next submission day: Saturday, ${fmtDay(nextSaturday)} (ET).`}
              </p>
              <button
                type="button"
                className={`${btnGreen} mt-3 min-h-11`}
                onClick={submitWeek}
                disabled={!canSubmit}
                aria-describedby="submit-week-hint"
              >
                Submit week ({submittable.length} {submittable.length === 1 ? "entry" : "entries"})
              </button>
              <p id="submit-week-hint" className="mt-2 text-xs text-slate-500">
                {submittable.length === 0
                    ? "No draft entries in this week to submit."
                    : !canSubmit
                      ? "Disabled until Saturday ET (PTO/Holiday-only weeks can submit any day)."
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

        <div className="min-w-0 space-y-6">
          <form className={card} onSubmit={saveEntry}>
            <h2 className="font-bold text-[#0a1f44]">
              {editingId ? "Edit entry" : "Add entry"} — {fmtDay(selectedDate)}
              {selectedDate === today ? " (today, ET)" : ""}
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              Saved as a draft for the selected day until you submit the week on Saturday.
              Pick a different day on the calendar to log another date.
            </p>
            <label htmlFor="my-work-entry-type" className={label}>Entry type *</label>
            <select id="my-work-entry-type" className={`${input} min-h-11`}
              value={form.entry_type}
              onChange={(e) => setForm({ ...form, entry_type: e.target.value })}>
              {ENTRY_TYPES.map((t) => (
                <option key={t} value={t}>
                  {ENTRY_TYPE_META[t].label}
                  {(FUTURE_ENTRY_TYPES as string[]).includes(t) ? " (can enter 2 weeks ahead)" : ""}
                </option>
              ))}
            </select>
            {selectedDate > today && (
              <p className="mt-2 text-sm text-cyan-800" role="status">
                {fmtDay(selectedDate)} is ahead of today — PTO or Holiday entries only.
              </p>
            )}
            <label htmlFor="my-work-hours" className={label}>Hours *</label>
            <input id="my-work-hours" type="number" min="0" max="24" step="0.25" required
              className={`${input} min-h-11`}
              value={form.hours}
              onChange={(e) => setForm({ ...form, hours: e.target.value })} />
            <label htmlFor="my-work-description" className={label}>Notes / project</label>
            <textarea id="my-work-description" rows={3} className={input}
              placeholder="What did you work on? Project, site, contract…"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })} />
            <button className={`${btnPrimary} mt-5 min-h-11 w-full`} type="submit">
              {editingId ? "Save changes" : `Save draft for ${fmtDay(selectedDate)}`}
            </button>
            {editingId && (
              <button type="button" className={`${btnGhost} mt-2 min-h-11 w-full`}
                onClick={() => { setEditingId(null); setForm({ hours: "", description: "", entry_type: "work" }); }}>
                Cancel edit
              </button>
            )}
          </form>

          <div className={card}>
            <h2 className="font-bold text-[#0a1f44]">
              Entries on {fmtDay(selectedDate)}
            </h2>
            {selectedEntries.length === 0 ? (
              <p className="mt-2 text-sm text-slate-600">No entry yet for this day.</p>
            ) : (
              <ul className="mt-3 space-y-3">
                {selectedEntries.map((t) => {
                  const locked = !["draft", "rejected"].includes(t.status);
                  return (
                    <li key={t.id} className="min-w-0 rounded border border-slate-200 p-3 text-sm">
                      <p className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold">{t.hours} hrs</span>
                        <span className={`rounded px-1.5 py-0.5 text-xs font-semibold ${ENTRY_TYPE_META[entryTypeOf(t)].badge}`}>
                          {ENTRY_TYPE_META[entryTypeOf(t)].symbol} {ENTRY_TYPE_META[entryTypeOf(t)].label}
                        </span>
                        <Badge text={t.status} />
                        {locked && <span className="text-xs text-slate-600">Locked after submission</span>}
                      </p>
                      <p className="mt-1 break-words text-slate-500">{t.description ?? "—"}</p>
                      {t.status === "rejected" && t.rejection_reason && (
                        <p className="mt-1 text-red-700">Reason: {t.rejection_reason}</p>
                      )}
                      {!locked && (
                        <p className="mt-2 flex flex-wrap gap-2">
                          <button type="button" className={`${btnGhost} min-h-11`}
                            aria-label={`Edit entry on ${fmtDay(t.work_date)}`}
                            onClick={() => {
                              setEditingId(t.id);
                              setSelectedDate(t.work_date);
                              setForm({ hours: String(t.hours), description: t.description ?? "", entry_type: entryTypeOf(t) });
                            }}>Edit</button>
                          <button type="button" className={`${btnGhost} min-h-11`}
                            aria-label={`Delete entry on ${fmtDay(t.work_date)}`}
                            onClick={() => deleteEntry(t)}>Delete</button>
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            <p className="mt-3 text-sm text-slate-500" role="status">
              Day total: <strong className="text-[#0a1f44]">
                {selectedEntries.reduce((sum, t) => sum + Number(t.hours || 0), 0)} hrs
              </strong>
              {" · "}Week total: <strong className="text-[#0a1f44]">{weekHours} hrs</strong>
            </p>
          </div>
        </div>
      </div>

      {profile?.isManagerOnly && (
        <section id="timesheet-approvals" className={`${card} mt-6 overflow-x-auto p-0`}>
          <h2 className="px-5 pt-5 font-bold text-[#0a1f44]">Timesheet approvals</h2>
          <p className="px-5 pt-1 text-sm text-slate-500">
            Submitted entries from your organization. Your own entries never
            appear here — another admin/manager approves yours.
          </p>
          {approvalQueue.length === 0 ? (
            <Empty text="Nothing waiting for approval." />
          ) : (
            <table className="mt-3 w-full text-left text-sm">
              <caption className="sr-only">Submitted timesheets awaiting approval</caption>
              <thead><tr className="border-b bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <th scope="col" className="px-4 py-3">Employee</th>
                <th scope="col" className="px-4 py-3">Date</th>
                <th scope="col" className="px-4 py-3">Type</th>
                <th scope="col" className="px-4 py-3">Hours</th>
                <th scope="col" className="px-4 py-3">Notes</th>
                <th scope="col" className="px-4 py-3"><span className="sr-only">Actions</span></th>
              </tr></thead>
              <tbody>
                {approvalQueue.map((entry) => {
                  const who = (entry.profile_id && queueNames[entry.profile_id]) || "Employee";
                  return (
                    <tr key={entry.id} className="border-b">
                      <td className="px-4 py-3 font-semibold text-[#0a1f44]">{who}</td>
                      <td className="px-4 py-3">{fmtDay(entry.work_date)}</td>
                      <td className="px-4 py-3">{ENTRY_TYPE_META[entryTypeOf(entry)].label}</td>
                      <td className="px-4 py-3">{entry.hours}</td>
                      <td className="px-4 py-3 text-slate-500">{entry.description ?? "—"}</td>
                      <td className="px-4 py-3 text-right">
                        <span className="flex justify-end gap-2">
                          <button type="button" className={btnGhost}
                            disabled={reviewingId === entry.id}
                            aria-label={`Approve ${entry.hours} hours from ${who} on ${fmtDay(entry.work_date)}`}
                            onClick={() => reviewQueueEntry(entry, "approved")}>Approve</button>
                          <button type="button" className={btnGhost}
                            disabled={reviewingId === entry.id}
                            aria-label={`Reject ${entry.hours} hours from ${who} on ${fmtDay(entry.work_date)}`}
                            onClick={() => reviewQueueEntry(entry, "rejected")}>Reject</button>
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>
      )}
    </div>
  );
}
