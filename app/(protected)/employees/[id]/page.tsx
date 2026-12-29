"use client";

// Employee profile detail: photo, role/contact/employment type, timesheet
// history and expense history for one employee. Admin actions (1099/W2
// switch, pay rate) live here inside the opened record; timesheet entry
// (shared calendar) and approvals stay on /employees,
// which this page does not touch.
// Visibility (0016): owner/admin, or the employee themselves
// (profile_id = signed-in user) ONLY. Anyone else gets an access message
// and no history/PII is queried or rendered for them. Pay rate is queried
// and shown ONLY for owner/admin (profile.isAdmin) and employee_pay RLS
// enforces the same server-side. Linked profile name/photo come from
// profiles_directory (no email/phone).

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  supabase, useProfile, btnGhost, card,
  PageHeader, Stat, Badge, Empty, ErrorNote, money, fmtDate,
} from "@/app/components/backoffice/shared";
import { Avatar } from "@/app/components/backoffice/profile-photo";
import { displayName, hasRealName } from "@/lib/display-name";

type Employee = {
  id: string; org_id: string | null; full_name: string;
  email: string | null; phone: string | null; job_title: string | null;
  role: string; employment_type: string; status: string;
  start_date: string | null; profile_id: string | null;
};
type Timesheet = {
  id: string; work_date: string; hours: number;
  description: string | null; status: string;
  week_start?: string | null; approval_due_at?: string | null;
};
type Expense = {
  id: string; expense_date: string; category: string | null;
  vendor: string | null; amount: number; description: string | null;
  receipt_url: string | null; status: string;
};
type Pay = { pay_rate: number | null; pay_type: string };

const isMissingTable = (msg: string) =>
  /does not exist|schema cache|relation/i.test(msg);

export default function EmployeeProfilePage() {
  const params = useParams() as { id: string };
  const employeeId = params.id;
  const { profile, loading } = useProfile();
  const [employee, setEmployee] = useState<Employee | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const [profileDisplayName, setProfileDisplayName] = useState<string | null>(null);
  const [timesheets, setTimesheets] = useState<Timesheet[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [pay, setPay] = useState<Pay | null>(null);
  const [expensesMissing, setExpensesMissing] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [denied, setDenied] = useState(false);
  const [error, setError] = useState("");
  const [openingReceiptId, setOpeningReceiptId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!profile || !employeeId) return;
    const { data: emp, error: empErr } = await supabase
      .from("employees").select("*").eq("id", employeeId).maybeSingle();
    if (empErr) {
      setError(empErr.message);
      setLoaded(true);
      return;
    }
    if (!emp) {
      setEmployee(null);
      setLoaded(true);
      return;
    }
    // Admin or self only — stop before querying history/PII for anyone else.
    if (!profile.isAdmin && emp.profile_id !== profile.id) {
      setDenied(true);
      setEmployee(null);
      setLoaded(true);
      return;
    }
    setDenied(false);
    setEmployee(emp as Employee);
    setError("");

    // Photo, fetched separately: before migration 0008 avatar_url may not
    // exist — then the initials avatar shows.
    if (emp.profile_id) {
      const { data: nameRow } = await supabase
        .from("profiles_directory")
        .select("first_name, last_name, full_name, avatar_url")
        .eq("id", emp.profile_id)
        .maybeSingle();
      setPhoto(
        (nameRow as { avatar_url?: string | null } | null)?.avatar_url ?? null
      );
      setProfileDisplayName(hasRealName(nameRow) ? displayName(nameRow) : null);
    } else {
      setPhoto(null);
      setProfileDisplayName(null);
    }

    // History rows attach by employee_id and/or the linked login profile.
    const ownerFilter = emp.profile_id
      ? `employee_id.eq.${emp.id},profile_id.eq.${emp.profile_id}`
      : `employee_id.eq.${emp.id}`;
    const [ts, ex] = await Promise.all([
      supabase.from("timesheets").select("*").or(ownerFilter)
        .order("work_date", { ascending: false }).limit(100),
      supabase.from("expenses").select("*").or(ownerFilter)
        .order("expense_date", { ascending: false }).limit(100),
    ]);
    if (!ts.error) setTimesheets(ts.data ?? []);
    if (ex.error) {
      if (isMissingTable(ex.error.message)) setExpensesMissing(true);
      else setError(ex.error.message);
      setExpenses([]);
    } else {
      setExpensesMissing(false);
      setExpenses(ex.data ?? []);
    }

    // Pay rate: owner/admin only — not even queried for anyone else.
    if (profile.isAdmin) {
      const { data } = await supabase
        .from("employee_pay").select("pay_rate, pay_type")
        .eq("employee_id", emp.id).maybeSingle();
      setPay((data as Pay | null) ?? null);
    } else {
      setPay(null);
    }
    setLoaded(true);
  }, [profile, employeeId]);

  useEffect(() => {
    if (!profile) return;
    let cancelled = false;
    (async () => {
      if (!cancelled) await load();
    })();
    return () => { cancelled = true; };
  }, [profile, load]);

  // Receipts: legacy http(s) links open directly; stored paths get a
  // 60-minute signed URL from the private bucket (migration 0008).
  async function openReceipt(x: Expense) {
    const value = (x.receipt_url ?? "").trim();
    if (!value) return;
    if (/^https?:\/\//i.test(value)) {
      window.open(value, "_blank", "noopener,noreferrer");
      return;
    }
    const win = window.open("", "_blank");
    if (win) win.opener = null;
    setOpeningReceiptId(x.id);
    const { data, error: err } = await supabase.storage
      .from("expense-receipts")
      .createSignedUrl(value, 3600);
    setOpeningReceiptId(null);
    if (err || !data?.signedUrl) {
      win?.close();
      setError(`Could not open that receipt${err ? `: ${err.message}` : ""}.`);
      return;
    }
    if (win) win.location.href = data.signedUrl;
    else window.open(data.signedUrl, "_blank", "noopener,noreferrer");
  }

  // Admin-only record actions (moved off the roster row).
  async function toggleType() {
    if (!employee || !profile?.isAdmin) return;
    const next = employee.employment_type === "1099" ? "W2" : "1099";
    const { error: err } = await supabase.from("employees")
      .update({ employment_type: next }).eq("id", employee.id);
    if (err) setError(err.message); else load();
  }

  async function setPayRate() {
    if (!employee || !profile?.isAdmin) return;
    const value = window.prompt(
      `Pay rate for ${employeeNameForPrompt()} (admin-only, $/hour unless changed in DB pay_type)`,
      pay?.pay_rate != null ? String(pay.pay_rate) : "");
    if (value === null) return;
    const { error: err } = await supabase.from("employee_pay").upsert({
      employee_id: employee.id, org_id: profile.org_id,
      pay_rate: value ? Number(value) : null, pay_type: pay?.pay_type ?? "hourly",
      updated_by: profile.id,
    });
    if (err) setError(err.message); else load();
  }

  function employeeNameForPrompt() {
    return profileDisplayName ?? (employee ? displayName(employee, "Employee") : "Employee");
  }

  if (loading || (profile && !loaded)) {
    return <p className="p-8 text-slate-500">Loading…</p>;
  }

  if (!employee) {
    return (
      <div className="w-full min-w-0">
        <PageHeader title="Employee profile" />
        <ErrorNote error={error} />
        <div className={card}>
          <p className="text-sm text-slate-600">
            {denied
              ? "Employee records are available to owner/admin accounts, or to the employee themselves. Your own profile and timesheet are in My Work."
              : "This employee was not found, or you do not have access to their record."}
          </p>
          <p className="mt-4 flex flex-wrap gap-2">
            {profile?.isAdmin ? (
              <Link href="/employees" className={`${btnGhost} inline-flex min-h-11 items-center`}>
                ← Back to employees
              </Link>
            ) : (
              <>
                <Link href="/settings/profile" className={`${btnGhost} inline-flex min-h-11 items-center`}>
                  My Profile
                </Link>
                <Link href="/my-work" className={`${btnGhost} inline-flex min-h-11 items-center`}>
                  My Work
                </Link>
              </>
            )}
          </p>
        </div>
      </div>
    );
  }

  const totalHours = timesheets.reduce((s, t) => s + Number(t.hours || 0), 0);
  const approvedHours = timesheets
    .filter((t) => t.status === "approved" || t.status === "paid")
    .reduce((s, t) => s + Number(t.hours || 0), 0);
  const expensesTotal = expenses.reduce((s, x) => s + Number(x.amount || 0), 0);
  const reimbursedTotal = expenses
    .filter((x) => x.status === "reimbursed")
    .reduce((s, x) => s + Number(x.amount || 0), 0);
  const isSelf = Boolean(profile && employee.profile_id === profile.id);
  const employeeName = profileDisplayName ?? displayName(employee, "Employee");

  return (
    <div className="w-full min-w-0">
      <p className="mb-4">
        {profile?.isAdmin ? (
          <Link href="/employees" className="inline-flex min-h-11 items-center font-semibold text-emerald-700 underline">
            ← Back to employees
          </Link>
        ) : (
          <Link href="/my-work" className="inline-flex min-h-11 items-center font-semibold text-emerald-700 underline">
            ← My Work
          </Link>
        )}
      </p>
      <PageHeader
        title={employeeName}
        sub={[employee.job_title, employee.role].filter(Boolean).join(" · ") || undefined}
      />
      <ErrorNote error={error} />

      <div className={`${card} mb-6`}>
        <div className="flex flex-wrap items-start gap-5">
          <Avatar name={employeeName} photo={photo} sizeClass="h-24 w-24 text-3xl" />
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-2 text-sm">
              <Badge text={employee.employment_type} />
              <Badge text={employee.status} />
              <span className="capitalize text-slate-600">{employee.role}</span>
              {isSelf && <span className="text-xs text-slate-500">(you)</span>}
            </p>
            <dl className="mt-4 grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">Email</dt>
                <dd className="mt-0.5 break-all text-slate-800">
                  {employee.email ? (
                    <a href={`mailto:${employee.email}`} className="font-semibold text-emerald-700 underline">
                      {employee.email}
                    </a>
                  ) : "—"}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">Phone</dt>
                <dd className="mt-0.5 text-slate-800">
                  {employee.phone ? (
                    <a href={`tel:${employee.phone}`} className="font-semibold text-emerald-700 underline">
                      {employee.phone}
                    </a>
                  ) : "—"}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">Job title</dt>
                <dd className="mt-0.5 text-slate-800">{employee.job_title ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">Employment type</dt>
                <dd className="mt-0.5 text-slate-800">{employee.employment_type}</dd>
              </div>
              <div>
                <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">Start date</dt>
                <dd className="mt-0.5 text-slate-800">{fmtDate(employee.start_date)}</dd>
              </div>
              <div>
                <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">Portal login</dt>
                <dd className="mt-0.5 text-slate-800">
                  {employee.profile_id ? "Linked" : "Not linked yet"}
                </dd>
              </div>
              {profile?.isAdmin && (
                <div>
                  <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Pay rate (owner/admin only)
                  </dt>
                  <dd className="mt-0.5 font-semibold text-[#0a1f44]">
                    {pay?.pay_rate != null
                      ? `${money(pay.pay_rate)} / ${pay.pay_type}`
                      : "Not set"}
                  </dd>
                </div>
              )}
            </dl>
            {profile?.isAdmin && (
              <p className="mt-4 flex flex-wrap gap-2" aria-label="Employee actions">
                <button type="button" className={`${btnGhost} min-h-11`}
                  aria-label={`Switch ${employeeName} to ${employee.employment_type === "1099" ? "W2" : "1099"}`}
                  onClick={toggleType}>
                  Switch to {employee.employment_type === "1099" ? "W2" : "1099"}
                </button>
                <button type="button" className={`${btnGhost} min-h-11`}
                  aria-label={`Set pay rate for ${employeeName}`}
                  onClick={setPayRate}>
                  Set pay rate
                </button>
              </p>
            )}
            {isSelf && (
              <p className="mt-4 text-sm">
                <Link href="/my-work" className="font-semibold text-emerald-700 underline">
                  My Work — update your photo, timesheet and expenses
                </Link>
              </p>
            )}
          </div>
        </div>
      </div>

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Hours logged" value={totalHours} accent />
        <Stat label="Approved hours" value={approvedHours} />
        <Stat label="Expenses total" value={money(expensesTotal)} />
        <Stat label="Reimbursed" value={money(reimbursedTotal)} />
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <section
          aria-labelledby="employee-timesheets"
          tabIndex={0}
          className={`${card} overflow-x-auto p-0`}
        >
          <h2 id="employee-timesheets" className="px-5 pt-5 font-bold text-[#0a1f44]">
            Timesheet history
          </h2>
          {timesheets.length === 0 ? (
            <Empty text="No timesheet entries yet." />
          ) : (
            <table className="mt-3 w-full text-left text-sm">
              <caption className="sr-only">
                Timesheet history for {employeeName}
              </caption>
              <thead>
                <tr className="border-b bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <th scope="col" className="px-4 py-3">Date</th>
                  <th scope="col" className="px-4 py-3">Hours</th>
                  <th scope="col" className="px-4 py-3">Notes</th>
                  <th scope="col" className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody>
                {timesheets.map((t) => (
                  <tr key={t.id} className="border-b">
                    <td className="px-4 py-3">{fmtDate(t.work_date)}</td>
                    <td className="px-4 py-3">{t.hours}</td>
                    <td className="px-4 py-3 text-slate-500">{t.description ?? "—"}</td>
                    <td className="px-4 py-3"><Badge text={t.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="px-5 py-3 text-xs text-slate-500">
            Showing the latest {Math.min(timesheets.length, 100)} entries.
            {profile?.isAdmin ? (
              <>
                Entry and approvals stay on{" "}
                <Link href="/employees" className="font-semibold text-emerald-700 underline">
                  Employees
                </Link>
                .
              </>
            ) : (
              <>
                Entry stays in{" "}
                <Link href="/my-work" className="font-semibold text-emerald-700 underline">
                  My Work
                </Link>
                .
              </>
            )}
          </p>
        </section>

        <section
          aria-labelledby="employee-expenses"
          tabIndex={0}
          className={`${card} overflow-x-auto p-0`}
        >
          <h2 id="employee-expenses" className="px-5 pt-5 font-bold text-[#0a1f44]">
            Expense history
          </h2>
          {expensesMissing ? (
            <Empty text="Expenses are not set up in this database yet (migration 0005)." />
          ) : expenses.length === 0 ? (
            <Empty text="No expenses yet." />
          ) : (
            <table className="mt-3 w-full text-left text-sm">
              <caption className="sr-only">
                Expense history for {employeeName}
              </caption>
              <thead>
                <tr className="border-b bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <th scope="col" className="px-4 py-3">Date</th>
                  <th scope="col" className="px-4 py-3">Category / vendor</th>
                  <th scope="col" className="px-4 py-3">Amount</th>
                  <th scope="col" className="px-4 py-3">Receipt</th>
                  <th scope="col" className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody>
                {expenses.map((x) => (
                  <tr key={x.id} className="border-b">
                    <td className="px-4 py-3">{fmtDate(x.expense_date)}</td>
                    <td className="px-4 py-3">
                      <span className="font-semibold text-[#0a1f44]">{x.category ?? "—"}</span>
                      <span className="block text-xs text-slate-500">
                        {[x.vendor, x.description].filter(Boolean).join(" · ")}
                      </span>
                    </td>
                    <td className="px-4 py-3">{money(x.amount)}</td>
                    <td className="px-4 py-3">
                      {x.receipt_url ? (
                        <button
                          type="button"
                          className="min-h-11 font-semibold text-emerald-700 underline disabled:opacity-50"
                          disabled={openingReceiptId === x.id}
                          onClick={() => openReceipt(x)}
                          aria-label={`Open receipt for ${x.category ?? "expense"} on ${fmtDate(x.expense_date)}`}
                        >
                          {openingReceiptId === x.id ? "Opening…" : "Receipt"}
                        </button>
                      ) : "—"}
                    </td>
                    <td className="px-4 py-3"><Badge text={x.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="px-5 py-3 text-xs text-slate-500">
            Showing the latest {Math.min(expenses.length, 100)} expenses.
          </p>
        </section>
      </div>
    </div>
  );
}
