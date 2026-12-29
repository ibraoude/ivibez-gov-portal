"use client";

// Employees: admin create, role, 1099/W2 toggle, timesheets, pay runs.
// Timesheet entry uses the shared calendar (month + week views, no future
// dates); the approval table below keeps the no-self-approval rule.
// Visibility (0016): the roster is owner/admin ONLY — manager/member get an
// access message (no roster, no employee count, no other people's PII/pay)
// and no roster data is queried for them. Pay rates live in employee_pay —
// RLS owner/admin ONLY. Linked profile names/photos come from
// profiles_directory (no email/phone).

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  supabase, useProfile, input, label, btnPrimary, btnGreen, btnGhost, card,
  PageHeader, Stat, Badge, Empty, ErrorNote, money, fmtDate,
} from "@/app/components/backoffice/shared";
import TimesheetCalendar, {
  todayET, addDays, weekStartOf, fmtDay,
  ENTRY_TYPES, ENTRY_TYPE_META, FUTURE_ENTRY_TYPES, entryTypeOf, futureEntryError,
} from "@/app/components/backoffice/TimesheetCalendar";
import { Avatar } from "@/app/components/backoffice/profile-photo";
import { displayName, hasRealName, type NameLike } from "@/lib/display-name";
import { notifyStatusEmail } from "@/lib/email/notify-client";

type Employee = {
  id: string; full_name: string; email: string | null; phone: string | null;
  job_title: string | null; role: string; employment_type: string; status: string;
  start_date: string | null; profile_id: string | null;
};
type Pay = { employee_id: string; pay_rate: number | null; pay_type: string };
type Timesheet = {
  id: string; employee_id: string | null; profile_id?: string | null;
  work_date: string; hours: number;
  description: string | null; status: string;
  entry_type?: string | null; // migration 0013
};
type Payment = {
  id: string; employee_id: string; period_start: string | null; period_end: string | null;
  hours: number | null; gross_amount: number | null; status: string; method: string | null;
};

export default function EmployeesPage() {
  const router = useRouter();
  const { profile, loading } = useProfile();
  const [openTsId, setOpenTsId] = useState<string | null>(null);
  const [openPayId, setOpenPayId] = useState<string | null>(null);
  const [employees, setEmployees] = useState<Employee[]>([]);
  // profile_id -> profiles.avatar_url (storage path or legacy http link)
  const [photos, setPhotos] = useState<Record<string, string | null>>({});
  // profile_id -> linked profile name fields (actual full name wins over
  // the employee record name, which may predate the profile name)
  const [profileNames, setProfileNames] = useState<Record<string, NameLike>>({});
  const [pay, setPay] = useState<Record<string, Pay>>({});
  const [timesheets, setTimesheets] = useState<Timesheet[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [error, setError] = useState("");
  const [form, setForm] = useState({ full_name: "", email: "", phone: "", job_title: "", role: "employee", employment_type: "1099", start_date: "", pay_rate: "", pay_type: "hourly" });
  const today = useMemo(() => todayET(), []);
  const [tsForm, setTsForm] = useState({ employee_id: "", work_date: todayET(), hours: "", description: "", status: "submitted", entry_type: "work" });
  const [tsTypeFilter, setTsTypeFilter] = useState("");
  const [tsStatusFilter, setTsStatusFilter] = useState("");
  const [payForm, setPayForm] = useState({ employee_id: "", period_start: "", period_end: "", hours: "", gross_amount: "", method: "" });

  const isAdmin = Boolean(profile?.isAdmin);
  const profileId = profile?.id ?? null;
  const loadingRef = useRef(false);
  const load = useCallback(async (attempt = 0): Promise<void> => {
    if (!isAdmin || loadingRef.current) return; // roster admin-only; no overlap
    loadingRef.current = true;
    try {
      const [e, t, p] = await Promise.all([
        supabase.from("employees").select("*").order("full_name"),
        supabase.from("timesheets").select("*").order("work_date", { ascending: false }).limit(100),
        supabase.from("employee_payments").select("*").order("created_at", { ascending: false }).limit(50),
      ]);
      const firstError = e.error ?? t.error ?? p.error;
      if (firstError) throw firstError;
      setEmployees(e.data ?? []);
      setTimesheets(t.data ?? []);
      setPayments(p.data ?? []);
      setError("");
      // Linked profile names/photos. profiles_directory (0016) first;
      // fall back to profiles so names still show pre-0016.
      const profileIds = (e.data ?? [])
        .map((r: Employee) => r.profile_id)
        .filter((id: string | null): id is string => Boolean(id));
      if (profileIds.length > 0) {
        let { data: nameRows, error: nameErr } = await supabase
          .from("profiles_directory")
          .select("id, first_name, last_name, full_name, avatar_url")
          .in("id", profileIds);
        if (nameErr || !nameRows?.length) {
          const fb = await supabase
            .from("profiles")
            .select("id, first_name, last_name, full_name, avatar_url")
            .in("id", profileIds);
          if (!fb.error && fb.data?.length) nameRows = fb.data;
        }
        const map: Record<string, string | null> = {};
        const names: Record<string, NameLike> = {};
        (nameRows ?? []).forEach(
          (r: { id: string; avatar_url: string | null } & NonNullable<NameLike>) => {
            map[r.id] = r.avatar_url;
            names[r.id] = r;
          }
        );
        setPhotos(map);
        setProfileNames(names);
      } else {
        setPhotos({});
        setProfileNames({});
      }
      const { data: payRows } = await supabase.from("employee_pay").select("*");
      const payMap: Record<string, Pay> = {};
      (payRows ?? []).forEach((r: Pay) => { payMap[r.employee_id] = r; });
      setPay(payMap);
    } catch (err) {
      // Network hiccup ("TypeError: Failed to fetch"): retry with backoff,
      // keep showing last good data, never raw-error banner / flicker.
      const msg = err instanceof Error ? err.message : String((err as { message?: string })?.message ?? err);
      const isNetwork = /failed to fetch|network|fetch/i.test(msg);
      loadingRef.current = false;
      if (isNetwork && attempt < 2) {
        await new Promise((r) => setTimeout(r, attempt === 0 ? 800 : 2000));
        return load(attempt + 1);
      }
      setError(isNetwork
        ? "Connection hiccup — showing last loaded data. Check your connection and refresh."
        : msg);
      return;
    } finally {
      loadingRef.current = false;
    }
  }, [isAdmin]);

  // Depend on stable primitives only — never the profile object identity.
  useEffect(() => { if (profileId && isAdmin) load(); }, [profileId, isAdmin, load]);

  // Actual full name from the linked profile when known.
  const empName = (e: Employee) => {
    const linked = e.profile_id ? profileNames[e.profile_id] : null;
    if (hasRealName(linked)) return displayName(linked);
    // Own employee record: use my profile name even if the employee row
    // was created with the email prefix ("iedou") as its name.
    const isSelf =
      (e.profile_id && e.profile_id === profile?.id) ||
      (e.email && profile?.email && e.email.toLowerCase() === profile.email.toLowerCase());
    if (isSelf && profile && hasRealName(profile)) return profile.displayName;
    return displayName(e, "—");
  };
  const nameOf = (id: string | null) => {
    const e = employees.find((x) => x.id === id);
    return e ? empName(e) : "—";
  };

  async function addEmployee(ev: React.FormEvent) {
    ev.preventDefault();
    if (!profile?.org_id) { setError("Your account has no organization yet."); return; }
    // Identity link: an invited member already has a login; adding the
    // roster row without profile_id left two unlinked halves (My Work
    // found nothing). Link by exact same-org profile email, and refuse
    // a duplicate roster row for the same email/profile.
    const email = form.email.trim().toLowerCase();
    let profileId: string | null = null;
    if (email) {
      const esc = email.replace(/[%_\\]/g, "\\$&");
      const { data: dup } = await supabase.from("employees").select("id, full_name")
        .eq("org_id", profile.org_id).ilike("email", esc).limit(1).maybeSingle();
      if (dup) { setError(`An employee record already exists for ${email} (${dup.full_name}). Link or edit that record instead.`); return; }
      const { data: match } = await supabase.from("profiles").select("id")
        .eq("org_id", profile.org_id).ilike("email", esc).limit(1).maybeSingle();
      if (match?.id) {
        const { data: linked } = await supabase.from("employees").select("id")
          .eq("profile_id", match.id).limit(1).maybeSingle();
        if (linked) { setError("That login already has an employee record."); return; }
        profileId = match.id;
      }
    }
    const { data, error: err } = await supabase.from("employees").insert({
      org_id: profile.org_id, profile_id: profileId, full_name: form.full_name.trim(), email: form.email || null,
      phone: form.phone || null, job_title: form.job_title || null, role: form.role,
      employment_type: form.employment_type, start_date: form.start_date || null,
      created_by: profile.id,
    }).select("id").single();
    if (err) { setError(err.message); return; }
    if (form.pay_rate) {
      const { error: payErr } = await supabase.from("employee_pay").insert({
        employee_id: data.id, org_id: profile.org_id,
        pay_rate: Number(form.pay_rate), pay_type: form.pay_type, updated_by: profile.id,
      });
      if (payErr) setError(`Employee saved, pay rate failed: ${payErr.message}`);
    }
    setForm({ full_name: "", email: "", phone: "", job_title: "", role: "employee", employment_type: "1099", start_date: "", pay_rate: "", pay_type: "hourly" });
    load();
  }


  async function addTimesheet(ev: React.FormEvent) {
    ev.preventDefault();
    if (!profile?.org_id) return;
    const futureErr = futureEntryError(tsForm.work_date, tsForm.entry_type, today);
    if (futureErr) { setError(futureErr); return; }
    const emp = employees.find((e) => e.id === tsForm.employee_id);
    const row = {
      org_id: profile.org_id, employee_id: tsForm.employee_id || null,
      profile_id: emp?.profile_id ?? profile.id,
      work_date: tsForm.work_date, hours: Number(tsForm.hours),
      description: tsForm.description || null, status: tsForm.status,
      entry_type: tsForm.entry_type,
      submitted_at: tsForm.status === "submitted" ? new Date().toISOString() : null,
    };
    let { error: err } = await supabase.from("timesheets").insert(row);
    if (err && /entry_type|column|schema cache/i.test(err.message)) {
      // Pre-0013 schema: save without the type column.
      const { entry_type: _et, ...rest } = row;
      ({ error: err } = await supabase.from("timesheets").insert(rest));
    }
    if (err) { setError(err.message); return; }
    setTsForm({ ...tsForm, hours: "", description: "" });
    load();
  }

  async function reviewTimesheet(t: Timesheet, status: string) {
    if (!profile) return;
    // No self-approval: another admin/manager must review your own hours.
    const emp = employees.find((e) => e.id === t.employee_id);
    if (emp?.profile_id === profile.id || t.profile_id === profile.id) {
      setError("You cannot approve or reject your own timesheet — another admin must.");
      return;
    }
    const { error: err } = await supabase.from("timesheets").update({
      status, approved_by: profile.id, approved_at: new Date().toISOString(),
    }).eq("id", t.id);
    if (err) setError(err.message);
    else {
      // Email the employee the decision (hours only, never pay).
      notifyStatusEmail("timesheet", t.id);
      load();
    }
  }

  async function addPayment(ev: React.FormEvent) {
    ev.preventDefault();
    if (!profile?.org_id) return;
    const { error: err } = await supabase.from("employee_payments").insert({
      org_id: profile.org_id, employee_id: payForm.employee_id,
      period_start: payForm.period_start || null, period_end: payForm.period_end || null,
      hours: payForm.hours ? Number(payForm.hours) : null,
      gross_amount: payForm.gross_amount ? Number(payForm.gross_amount) : null,
      method: payForm.method || null, status: "pending", created_by: profile.id,
    });
    if (err) { setError(err.message); return; }
    setPayForm({ employee_id: "", period_start: "", period_end: "", hours: "", gross_amount: "", method: "" });
    load();
  }

  async function markPaid(p: Payment) {
    await supabase.from("employee_payments")
      .update({ status: "paid", paid_at: new Date().toISOString() }).eq("id", p.id);
    load();
  }

  if (loading) return <p className="p-8 text-slate-500">Loading…</p>;

  if (!profile?.isAdmin) {
    return (
      <div className="w-full min-w-0">
        <PageHeader title="Employees" />
        <div className={card}>
          <p className="text-sm text-slate-600">
            The employee roster is available to owner/admin accounts only.
            Your own profile, timesheet, and payments are in My Work.
          </p>
          <p className="mt-4 flex flex-wrap gap-2">
            <Link href="/settings/profile" className={`${btnGhost} inline-flex min-h-11 items-center`}>
              My Profile
            </Link>
            <Link href="/my-work" className={`${btnGhost} inline-flex min-h-11 items-center`}>
              My Work
            </Link>
          </p>
        </div>
      </div>
    );
  }

  const active = employees.filter((e) => e.status === "active");
  // Approval queue excludes your own entries (no self-approval).
  const isOwnTs = (t: Timesheet) =>
    t.profile_id === profile?.id ||
    employees.find((e) => e.id === t.employee_id)?.profile_id === profile?.id;
  const pendingTs = timesheets.filter((t) => t.status === "submitted" && !isOwnTs(t));
  // Calendar badges/week total follow the employee chosen in the entry form.
  const calEntries = tsForm.employee_id
    ? timesheets.filter((t) => t.employee_id === tsForm.employee_id)
    : [];
  const calWeekStart = weekStartOf(tsForm.work_date);
  const calWeekHours = calEntries
    .filter((t) => t.work_date >= calWeekStart && t.work_date <= addDays(calWeekStart, 6))
    .reduce((sum, t) => sum + Number(t.hours || 0), 0);
  // Admin tracking by entry type: filter + totals + CSV of what's shown.
  const shownTimesheets = timesheets.filter((t) =>
    (!tsTypeFilter || entryTypeOf(t) === tsTypeFilter) &&
    (!tsStatusFilter || t.status === tsStatusFilter));
  const typeTotals = ENTRY_TYPES.map((t) => ({
    type: t,
    entries: shownTimesheets.filter((e) => entryTypeOf(e) === t).length,
    hours: shownTimesheets.filter((e) => entryTypeOf(e) === t)
      .reduce((sum, e) => sum + Number(e.hours || 0), 0),
  }));
  function exportTimesheetsCsv() {
    const esc = (v: unknown) => {
      const str = String(v ?? "");
      return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
    };
    const lines = [
      ["Date", "Employee", "Type", "Hours", "Notes", "Status"].join(","),
      ...shownTimesheets.map((t) => [
        t.work_date, nameOf(t.employee_id), ENTRY_TYPE_META[entryTypeOf(t)].label,
        t.hours, t.description ?? "", t.status,
      ].map(esc).join(",")),
    ];
    const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `timesheets_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="w-full min-w-0">
      <PageHeader title="Employees" sub="Roster, 1099/W2, timesheets and pay. Owner/admin only." />
      <p className="mb-6 flex flex-wrap gap-2">
        <Link href="/my-work" className={btnGhost}>My Work (my timesheet)</Link>
        <Link href="/expenses" className={btnGhost}>Expenses</Link>
      </p>
      <ErrorNote error={error} />

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Active employees" value={active.length} accent />
        <Stat label="1099" value={active.filter((e) => e.employment_type === "1099").length} />
        <Stat label="W2" value={active.filter((e) => e.employment_type === "W2").length} />
        <Stat label="Timesheets to approve" value={pendingTs.length} />
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[1fr_400px]">
        <div className="space-y-6">
          <div tabIndex={0} role="region" aria-label="Scrollable table" className={`${card} overflow-x-auto p-0`}>
            {employees.length === 0 ? <Empty text="No employees yet. Admin adds the first one on the right." /> : (
              <table className="w-full text-left text-sm"><caption className="sr-only">Employee roster</caption>
                <thead><tr className="border-b bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <th scope="col" className="px-4 py-3">Employee</th><th scope="col" className="px-4 py-3">Role</th>
                  <th scope="col" className="px-4 py-3">Type</th>
                  {profile?.isAdmin && <th scope="col" className="px-4 py-3">Pay rate (admin only)</th>}
                  <th scope="col" className="px-4 py-3">Status</th>
                </tr></thead>
                <tbody>
                  {employees.map((e) => (
                    <tr key={e.id} onClick={() => router.push(`/employees/${e.id}`)}
                      className="cursor-pointer border-b hover:bg-emerald-50/50">
                      <td className="px-4 py-3">
                        <Link
                          href={`/employees/${e.id}`}
                          className="flex min-h-11 items-center gap-3"
                          aria-label={`Open profile for ${empName(e)}`}
                        >
                          <Avatar
                            name={empName(e)}
                            photo={e.profile_id ? photos[e.profile_id] : null}
                          />
                          <span className="min-w-0">
                            <span className="block font-semibold text-[#0a1f44] underline">{empName(e)}</span>
                            <span className="block text-xs text-slate-500">{[e.job_title, e.email, e.phone].filter(Boolean).join(" · ")}</span>
                          </span>
                        </Link>
                      </td>
                      <td className="px-4 py-3 capitalize">{e.role}</td>
                      <td className="px-4 py-3"><Badge text={e.employment_type} /></td>
                      {profile?.isAdmin && (
                        <td className="px-4 py-3">
                          {pay[e.id]?.pay_rate != null ? `${money(pay[e.id].pay_rate)} / ${pay[e.id].pay_type}` : "—"}
                        </td>
                      )}
                      <td className="px-4 py-3"><Badge text={e.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div tabIndex={0} role="region" aria-label="Scrollable table" className={`${card} overflow-x-auto p-0`}>
            <h2 id="timesheets" className="scroll-mt-6 px-5 pt-5 font-bold text-[#0a1f44]">Timesheets</h2>
            <div className="flex flex-wrap items-end gap-3 px-5 pt-3">
              <div>
                <label htmlFor="ts-type-filter" className={label}>Entry type</label>
                <select id="ts-type-filter" className={`${input} min-h-11`} value={tsTypeFilter}
                  onChange={(e) => setTsTypeFilter(e.target.value)}>
                  <option value="">All types</option>
                  {ENTRY_TYPES.map((t) => (
                    <option key={t} value={t}>{ENTRY_TYPE_META[t].label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="ts-status-filter" className={label}>Status</label>
                <select id="ts-status-filter" className={`${input} min-h-11`} value={tsStatusFilter}
                  onChange={(e) => setTsStatusFilter(e.target.value)}>
                  <option value="">All statuses</option>
                  {["draft", "submitted", "approved", "rejected", "paid"].map((st) => (
                    <option key={st} value={st}>{st[0].toUpperCase() + st.slice(1)}</option>
                  ))}
                </select>
              </div>
              <button type="button" className={`${btnGhost} min-h-11`} onClick={exportTimesheetsCsv}
                disabled={shownTimesheets.length === 0}>
                Export CSV ({shownTimesheets.length})
              </button>
            </div>
            <p className="flex flex-wrap gap-2 px-5 pt-3" role="status" aria-label="Hours by entry type">
              {typeTotals.map(({ type, entries, hours }) => (
                <span key={type} className={`rounded px-2 py-1 text-xs font-semibold ${ENTRY_TYPE_META[type].badge}`}>
                  {ENTRY_TYPE_META[type].symbol} {ENTRY_TYPE_META[type].label}: {hours} hrs · {entries} {entries === 1 ? "entry" : "entries"}
                </span>
              ))}
            </p>
            {shownTimesheets.length === 0 ? <Empty text="No timesheet entries match." /> : (
              <table className="mt-3 w-full text-left text-sm"><caption className="sr-only">Timesheets</caption>
                <thead><tr className="border-b bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <th scope="col" className="px-4 py-3">Date</th><th scope="col" className="px-4 py-3">Employee</th>
                  <th scope="col" className="px-4 py-3">Type</th>
                  <th scope="col" className="px-4 py-3">Hours</th><th scope="col" className="px-4 py-3">Notes</th>
                  <th scope="col" className="px-4 py-3">Status</th>
                </tr></thead>
                <tbody>
                  {shownTimesheets.map((t) => (
                    <Fragment key={t.id}>
                    <tr onClick={() => setOpenTsId(openTsId === t.id ? null : t.id)}
                      className={`cursor-pointer border-b hover:bg-emerald-50/50 ${openTsId === t.id ? "bg-emerald-50" : ""}`}>
                      <td className="px-4 py-3">
                        <button type="button" onClick={(e) => { e.stopPropagation(); setOpenTsId(openTsId === t.id ? null : t.id); }}
                          aria-expanded={openTsId === t.id}
                          aria-label={`Open timesheet for ${nameOf(t.employee_id)} on ${fmtDate(t.work_date)}`}
                          className="min-h-6 text-left font-semibold text-[#0a1f44] hover:underline">{fmtDate(t.work_date)}</button>
                        {t.work_date > today && (
                        <span className="block text-xs font-semibold text-cyan-800">Ahead (PTO/Holiday)</span>
                      )}</td>
                      <td className="px-4 py-3">{nameOf(t.employee_id)}</td>
                      <td className="px-4 py-3">
                        <span className={`rounded px-1.5 py-0.5 text-xs font-semibold ${ENTRY_TYPE_META[entryTypeOf(t)].badge}`}>
                          {ENTRY_TYPE_META[entryTypeOf(t)].symbol} {ENTRY_TYPE_META[entryTypeOf(t)].label}
                        </span>
                      </td>
                      <td className="px-4 py-3">{t.hours}</td>
                      <td className="px-4 py-3 text-slate-500">{t.description ?? "—"}</td>
                      <td className="px-4 py-3"><Badge text={t.status} /></td>
                    </tr>
                    {openTsId === t.id && (
                      <tr key={`${t.id}-detail`} className="border-b bg-slate-50">
                        <td colSpan={6} className="px-4 py-3">
                          <p className="text-sm text-slate-600">
                            {nameOf(t.employee_id)} · {fmtDate(t.work_date)} · {t.hours} hrs · {ENTRY_TYPE_META[entryTypeOf(t)].label}
                            {t.description ? ` · ${t.description}` : ""}
                          </p>
                          {profile?.isManager && t.status === "submitted" && (
                            isOwnTs(t) ? (
                              <p className="mt-2 text-xs text-slate-500">Yours — another admin must approve</p>
                            ) : (
                              <p className="mt-2 flex flex-wrap gap-2">
                                <button className={`${btnGhost} min-h-11`} aria-label={`Approve timesheet for ${nameOf(t.employee_id)} on ${fmtDate(t.work_date)}`} onClick={() => reviewTimesheet(t, "approved")}>Approve</button>
                                <button className={`${btnGhost} min-h-11`} aria-label={`Reject timesheet for ${nameOf(t.employee_id)} on ${fmtDate(t.work_date)}`} onClick={() => reviewTimesheet(t, "rejected")}>Reject</button>
                              </p>
                            )
                          )}
                        </td>
                      </tr>
                    )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {profile?.isAdmin && (
            <div tabIndex={0} role="region" aria-label="Scrollable table" className={`${card} overflow-x-auto p-0`}>
              <h2 id="pay-runs" className="scroll-mt-6 px-5 pt-5 font-bold text-[#0a1f44]">Pay runs</h2>
              {payments.length === 0 ? <Empty text="No pay runs yet. Gross only — W2 withholding stays with external payroll." /> : (
                <table className="mt-3 w-full text-left text-sm"><caption className="sr-only">Pay runs</caption>
                  <thead><tr className="border-b bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                    <th scope="col" className="px-4 py-3">Employee</th><th scope="col" className="px-4 py-3">Period</th>
                    <th scope="col" className="px-4 py-3">Hours</th><th scope="col" className="px-4 py-3">Gross</th>
                    <th scope="col" className="px-4 py-3">Status</th>
                  </tr></thead>
                  <tbody>
                    {payments.map((p) => (
                      <Fragment key={p.id}>
                      <tr onClick={() => setOpenPayId(openPayId === p.id ? null : p.id)}
                        className={`cursor-pointer border-b hover:bg-emerald-50/50 ${openPayId === p.id ? "bg-emerald-50" : ""}`}>
                        <td className="px-4 py-3">
                          <button type="button" onClick={(e) => { e.stopPropagation(); setOpenPayId(openPayId === p.id ? null : p.id); }}
                            aria-expanded={openPayId === p.id}
                            aria-label={`Open pay run for ${nameOf(p.employee_id)}, ${fmtDate(p.period_start)} to ${fmtDate(p.period_end)}`}
                            className="min-h-6 text-left font-semibold text-[#0a1f44] hover:underline">{nameOf(p.employee_id)}</button>
                        </td>
                        <td className="px-4 py-3">{fmtDate(p.period_start)} – {fmtDate(p.period_end)}</td>
                        <td className="px-4 py-3">{p.hours ?? "—"}</td>
                        <td className="px-4 py-3">{money(p.gross_amount)}</td>
                        <td className="px-4 py-3"><Badge text={p.status} /></td>
                      </tr>
                      {openPayId === p.id && (
                        <tr key={`${p.id}-detail`} className="border-b bg-slate-50">
                          <td colSpan={5} className="px-4 py-3">
                            <p className="text-sm text-slate-600">
                              {nameOf(p.employee_id)} · {fmtDate(p.period_start)} – {fmtDate(p.period_end)} · {money(p.gross_amount)} gross
                            </p>
                            {p.status === "pending" && (
                              <p className="mt-2">
                                <button className={`${btnGhost} min-h-11`} aria-label={`Mark pay run paid for ${nameOf(p.employee_id)}, ${fmtDate(p.period_start)} to ${fmtDate(p.period_end)}`} onClick={() => markPaid(p)}>Mark paid</button>
                              </p>
                            )}
                          </td>
                        </tr>
                      )}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </div>

        <div className="space-y-6">
          {profile?.isAdmin ? (
            <form className={card} onSubmit={addEmployee}>
              <h2 className="font-bold text-[#0a1f44]">Add employee</h2>
              <label htmlFor="full-name" className={label}>Full name *</label>
              <input id="full-name" required className={input} value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} />
              <label htmlFor="email" className={label}>Email</label>
              <input id="email" type="email" className={input} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
              <label htmlFor="phone" className={label}>Phone</label>
              <input id="phone" className={input} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
              <label htmlFor="job-title" className={label}>Job title</label>
              <input id="job-title" className={input} value={form.job_title} onChange={(e) => setForm({ ...form, job_title: e.target.value })} />
              <div className="grid grid-cols-2 gap-3">
                <div><label htmlFor="role" className={label}>Role</label>
                  <select id="role" className={input} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
                    <option value="employee">Employee</option><option value="lead">Lead</option>
                    <option value="manager">Manager</option><option value="admin">Admin</option>
                  </select></div>
                <div><label htmlFor="employment-type" className={label}>Employment type</label>
                  <select id="employment-type" className={input} value={form.employment_type} onChange={(e) => setForm({ ...form, employment_type: e.target.value })}>
                    <option value="1099">1099</option><option value="W2">W2</option>
                  </select></div>
              </div>
              <label htmlFor="start-date" className={label}>Start date</label>
              <input id="start-date" type="date" className={input} value={form.start_date} onChange={(e) => setForm({ ...form, start_date: e.target.value })} />
              <div className="grid grid-cols-2 gap-3">
                <div><label htmlFor="pay-rate-admin-only" className={label}>Pay rate ($, admin only)</label>
                  <input id="pay-rate-admin-only" type="number" min="0" step="0.01" className={input} value={form.pay_rate} onChange={(e) => setForm({ ...form, pay_rate: e.target.value })} /></div>
                <div><label htmlFor="pay-type" className={label}>Pay type</label>
                  <select id="pay-type" className={input} value={form.pay_type} onChange={(e) => setForm({ ...form, pay_type: e.target.value })}>
                    <option value="hourly">Hourly</option><option value="salary">Salary</option><option value="per_job">Per job</option>
                  </select></div>
              </div>
              <button className={`${btnGreen} mt-5 w-full`} type="submit">Add employee</button>
            </form>
          ) : (
            <div className={card}><p className="text-sm text-slate-500">Only owner/admin can add employees or see pay rates.</p></div>
          )}

          <form className="rounded-lg border border-slate-200 bg-white p-3 shadow-sm sm:p-5" onSubmit={addTimesheet}>
            <h2 className="font-bold text-[#0a1f44]">Add timesheet entry</h2>
            <label htmlFor="employee" className={label}>Employee *</label>
            <select id="employee" required className={`${input} min-h-11`} value={tsForm.employee_id} onChange={(e) => setTsForm({ ...tsForm, employee_id: e.target.value })}>
              <option value="">Choose employee</option>
              {employees.map((e) => <option key={e.id} value={e.id}>{empName(e)}</option>)}
            </select>
            <label htmlFor="ts-entry-type" className={label}>Entry type *</label>
            <select id="ts-entry-type" className={`${input} min-h-11`} value={tsForm.entry_type}
              onChange={(e) => setTsForm({ ...tsForm, entry_type: e.target.value })}>
              {ENTRY_TYPES.map((t) => (
                <option key={t} value={t}>
                  {ENTRY_TYPE_META[t].label}
                  {(FUTURE_ENTRY_TYPES as string[]).includes(t) ? " (can enter 2 weeks ahead)" : ""}
                </option>
              ))}
            </select>
            <p className={`${label}`}>Date — pick a day (ahead = PTO/Holiday only)</p>
            <TimesheetCalendar
              idPrefix="employees-cal"
              entries={calEntries}
              today={today}
              selectedDate={tsForm.work_date}
              onSelectDate={(date) => setTsForm((f) => ({ ...f, work_date: date }))}
            />
            <p className="mt-2 text-sm text-slate-500" role="status">
              {tsForm.employee_id ? (
                <>Badges show {nameOf(tsForm.employee_id)}&apos;s logged hours. Week of{" "}
                  {fmtDay(calWeekStart)} total: <strong className="text-[#0a1f44]">{calWeekHours} hrs</strong>.</>
              ) : (
                "Choose an employee to see their logged hours on the calendar."
              )}
            </p>
            <label htmlFor="hours" className={label}>Hours for {fmtDay(tsForm.work_date)} *</label>
            <input id="hours" type="number" min="0" max="24" step="0.25" required className={`${input} min-h-11`} value={tsForm.hours} onChange={(e) => setTsForm({ ...tsForm, hours: e.target.value })} />
            <label htmlFor="work-description" className={label}>Notes / project</label>
            <input id="work-description" className={input} value={tsForm.description} onChange={(e) => setTsForm({ ...tsForm, description: e.target.value })} />
            <label htmlFor="status" className={label}>Status</label>
            <select id="status" className={`${input} min-h-11`} value={tsForm.status} onChange={(e) => setTsForm({ ...tsForm, status: e.target.value })}>
              <option value="draft">Draft</option><option value="submitted">Submitted for approval</option>
            </select>
            <button className={`${btnPrimary} mt-5 min-h-11 w-full`} type="submit">Save entry for {fmtDay(tsForm.work_date)}</button>
          </form>

          {profile?.isAdmin && (
            <form className={card} onSubmit={addPayment}>
              <h2 className="font-bold text-[#0a1f44]">New pay run</h2>
              <label htmlFor="employee-2" className={label}>Employee *</label>
              <select id="employee-2" required className={input} value={payForm.employee_id} onChange={(e) => setPayForm({ ...payForm, employee_id: e.target.value })}>
                <option value="">Choose employee</option>
                {employees.map((e) => <option key={e.id} value={e.id}>{empName(e)} ({e.employment_type})</option>)}
              </select>
              <div className="grid grid-cols-2 gap-3">
                <div><label htmlFor="period-start" className={label}>Period start</label>
                  <input id="period-start" type="date" className={input} value={payForm.period_start} onChange={(e) => setPayForm({ ...payForm, period_start: e.target.value })} /></div>
                <div><label htmlFor="period-end" className={label}>Period end</label>
                  <input id="period-end" type="date" className={input} value={payForm.period_end} onChange={(e) => setPayForm({ ...payForm, period_end: e.target.value })} /></div>
                <div><label htmlFor="hours-2" className={label}>Hours</label>
                  <input id="hours-2" type="number" min="0" step="0.25" className={input} value={payForm.hours} onChange={(e) => setPayForm({ ...payForm, hours: e.target.value })} /></div>
                <div><label htmlFor="gross" className={label}>Gross ($)</label>
                  <input id="gross" type="number" min="0" step="0.01" className={input} value={payForm.gross_amount} onChange={(e) => setPayForm({ ...payForm, gross_amount: e.target.value })} /></div>
              </div>
              <label htmlFor="method" className={label}>Method</label>
              <input id="method" className={input} placeholder="Direct deposit, check, Zelle…" value={payForm.method} onChange={(e) => setPayForm({ ...payForm, method: e.target.value })} />
              <button className={`${btnPrimary} mt-5 w-full`} type="submit">Create pay run</button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
