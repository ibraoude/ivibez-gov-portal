"use client";

// Proposals: government-contracting bid pipeline — solicitation, agency,
// NAICS, question + submission deadlines, status, estimated/awarded value.
// RLS (proposals migration) scopes rows to the org; org_id is taken from the
// signed-in profile on insert. If the table does not exist yet (migration not
// applied) the page shows an empty state with an explanatory error, no crash.

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  supabase, useProfile, input, btnGreen, btnGhost, card,
  PageHeader, Stat, Badge, Empty, Field, money,
} from "@/app/components/backoffice/shared";

type Proposal = {
  id: string;
  org_id: string | null;
  title: string;
  solicitation_number: string | null;
  agency: string | null;
  naics: string | null;
  due_at: string | null;
  questions_deadline: string | null;
  status: string;
  estimated_value: number | null;
  awarded_value: number | null;
  owner_id: string | null;
  notes: string | null;
  source_url: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

type OwnerOption = { id: string; email: string | null };

const STATUSES = [
  "draft", "in_review", "submitted", "won", "lost", "no_bid", "withdrawn",
] as const;
// Still being worked — deadline alerts apply to these.
const ACTIONABLE = ["draft", "in_review"];
// Not yet decided — counts toward pipeline value.
const OPEN = ["draft", "in_review", "submitted"];

const DAY = 864e5;
const label = (s: string) => s.replaceAll("_", " ");

function fmtDateTime(v: string | null | undefined) {
  if (!v) return "—";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, {
    month: "short", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit",
  });
}

/** ISO timestamp -> value for <input type="datetime-local"> (local time). */
function toLocalInput(v: string | null | undefined) {
  if (!v) return "";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function daysUntil(v: string | null | undefined, now: number) {
  if (!v) return null;
  const t = new Date(v).getTime();
  if (Number.isNaN(t)) return null;
  return Math.ceil((t - now) / DAY);
}

const emptyForm = {
  title: "", solicitation_number: "", agency: "", naics: "",
  due_at: "", questions_deadline: "", status: "draft",
  estimated_value: "", awarded_value: "", owner_id: "",
  notes: "", source_url: "",
};

export default function ProposalsPage() {
  const { profile, loading } = useProfile();
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [owners, setOwners] = useState<OwnerOption[]>([]);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [form, setForm] = useState(emptyForm);
  const [editing, setEditing] = useState<Proposal | null>(null);
  const [saving, setSaving] = useState(false);
  const [now] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      const { data, error: err } = await supabase
        .from("proposals")
        .select("*")
        .order("due_at", { ascending: true, nullsFirst: false });
      if (err) {
        setProposals([]);
        setError(err.message);
      } else {
        setProposals((data ?? []) as Proposal[]);
        setError("");
      }
    } catch (e) {
      setProposals([]);
      setError(e instanceof Error ? e.message : "Could not load proposals.");
    }
    // Owner picker: org profiles if readable; fall back to just "me".
    try {
      let q = supabase.from("profiles").select("id,email");
      if (profile?.org_id) q = q.eq("org_id", profile.org_id);
      const { data } = await q.order("email");
      if (data?.length) setOwners(data as OwnerOption[]);
    } catch {
      /* owner select falls back to the current user only */
    }
  }, [profile?.org_id]);

  useEffect(() => { if (profile) load(); }, [profile, load]);

  const ownerName = useCallback(
    (id: string | null) => {
      if (!id) return "—";
      if (profile && id === profile.id) return profile.email ?? "Me";
      return owners.find((o) => o.id === id)?.email ?? `${id.slice(0, 8)}…`;
    },
    [owners, profile]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return proposals
      .filter((p) => statusFilter === "all" || p.status === statusFilter)
      .filter(
        (p) =>
          !q ||
          [p.title, p.solicitation_number, p.agency, p.naics]
            .some((v) => v?.toLowerCase().includes(q))
      )
      .sort((a, b) => {
        const ta = a.due_at ? new Date(a.due_at).getTime() : Infinity;
        const tb = b.due_at ? new Date(b.due_at).getTime() : Infinity;
        return ta - tb;
      });
  }, [proposals, search, statusFilter]);

  const stats = useMemo(() => {
    const won = proposals.filter((p) => p.status === "won").length;
    const lost = proposals.filter((p) => p.status === "lost").length;
    const decided = won + lost;
    return {
      won,
      lost,
      winRate: decided ? `${Math.round((won / decided) * 100)}%` : "—",
      pipeline: proposals
        .filter((p) => OPEN.includes(p.status))
        .reduce((s, p) => s + Number(p.estimated_value ?? 0), 0),
      open: proposals.filter((p) => OPEN.includes(p.status)).length,
    };
  }, [proposals]);

  // Deadline alerts: actionable proposals due within 7 days (incl. overdue),
  // plus actionable proposals whose questions deadline has already passed.
  const alerts = useMemo(
    () =>
      proposals
        .filter((p) => ACTIONABLE.includes(p.status))
        .map((p) => ({
          p,
          dueIn: daysUntil(p.due_at, now),
          questionsPassed:
            !!p.questions_deadline &&
            new Date(p.questions_deadline).getTime() < now,
        }))
        .filter(
          (a) => (a.dueIn !== null && a.dueIn <= 7) || a.questionsPassed
        )
        .sort((a, b) => (a.dueIn ?? Infinity) - (b.dueIn ?? Infinity)),
    [proposals, now]
  );

  function startEdit(p: Proposal) {
    setEditing(p);
    setForm({
      title: p.title ?? "",
      solicitation_number: p.solicitation_number ?? "",
      agency: p.agency ?? "",
      naics: p.naics ?? "",
      due_at: toLocalInput(p.due_at),
      questions_deadline: toLocalInput(p.questions_deadline),
      status: p.status ?? "draft",
      estimated_value: p.estimated_value == null ? "" : String(p.estimated_value),
      awarded_value: p.awarded_value == null ? "" : String(p.awarded_value),
      owner_id: p.owner_id ?? "",
      notes: p.notes ?? "",
      source_url: p.source_url ?? "",
    });
    setNotice("");
  }

  function resetForm() {
    setEditing(null);
    setForm(emptyForm);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!profile?.org_id) { setError("Your account has no organization yet."); return; }
    if (!form.title.trim()) { setError("Title is required."); return; }
    const payload = {
      org_id: profile.org_id,
      title: form.title.trim(),
      solicitation_number: form.solicitation_number.trim() || null,
      agency: form.agency.trim() || null,
      naics: form.naics.trim() || null,
      due_at: form.due_at ? new Date(form.due_at).toISOString() : null,
      questions_deadline: form.questions_deadline
        ? new Date(form.questions_deadline).toISOString()
        : null,
      status: form.status,
      estimated_value: form.estimated_value ? Number(form.estimated_value) : null,
      awarded_value: form.awarded_value ? Number(form.awarded_value) : null,
      owner_id: form.owner_id || profile.id,
      notes: form.notes.trim() || null,
      source_url: form.source_url.trim() || null,
    };
    setSaving(true);
    try {
      const { error: err } = editing
        ? await supabase.from("proposals").update(payload).eq("id", editing.id)
        : await supabase.from("proposals").insert({ ...payload, created_by: profile.id });
      if (err) { setError(err.message); return; }
      setNotice(editing ? `“${payload.title}” updated.` : `“${payload.title}” added.`);
      resetForm();
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save proposal.");
    } finally {
      setSaving(false);
    }
  }

  async function quickStatus(p: Proposal, status: string) {
    const { error: err } = await supabase
      .from("proposals").update({ status }).eq("id", p.id);
    if (err) { setError(err.message); return; }
    setProposals((prev) =>
      prev.map((x) => (x.id === p.id ? { ...x, status } : x))
    );
    if (editing?.id === p.id) setForm((f) => ({ ...f, status }));
  }

  async function remove(p: Proposal) {
    if (!profile?.isManager) return;
    if (!window.confirm(`Delete proposal “${p.title}”? This cannot be undone.`)) return;
    const { error: err } = await supabase.from("proposals").delete().eq("id", p.id);
    if (err) { setError(err.message); return; }
    if (editing?.id === p.id) resetForm();
    setNotice(`“${p.title}” deleted.`);
    load();
  }

  if (loading) return <p className="p-8 text-slate-500">Loading…</p>;

  const tableMissing =
    /does not exist|schema cache|relation .*proposals/i.test(error);

  return (
    <div className="mx-auto max-w-7xl p-6">
      <PageHeader
        title="Proposals"
        sub="Bid pipeline: solicitations, deadlines, status and estimated value. Sorted by due date."
      />

      {error && (
        <p role="alert" className="mb-4 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
          {tableMissing
            ? " — the proposals table is not in this Supabase project yet; apply the proposals migration, then reload."
            : ""}
        </p>
      )}
      {notice && (
        <p role="status" className="mb-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </p>
      )}

      {alerts.length > 0 && (
        <section
          aria-label="Proposal deadline alerts"
          className="mb-6 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3"
        >
          <h2 className="text-sm font-bold text-amber-900">
            Deadline alerts ({alerts.length})
          </h2>
          <ul className="mt-2 space-y-1 text-sm text-amber-900">
            {alerts.map(({ p, dueIn, questionsPassed }) => (
              <li key={p.id} className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-semibold text-[#0a1f44]">{p.title}</span>
                {p.agency && <span className="text-slate-600">{p.agency}</span>}
                {dueIn !== null && dueIn <= 7 && (
                  <span className={dueIn <= 3 ? "font-bold text-red-700" : "font-semibold text-amber-800"}>
                    {dueIn < 0
                      ? `overdue by ${Math.abs(dueIn)}d — was due ${fmtDateTime(p.due_at)}`
                      : dueIn === 0
                        ? `due today — ${fmtDateTime(p.due_at)}`
                        : `due in ${dueIn}d — ${fmtDateTime(p.due_at)}`}
                  </span>
                )}
                {questionsPassed && (
                  <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-800">
                    Questions deadline passed ({fmtDateTime(p.questions_deadline)})
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-5">
        <Stat label="Open proposals" value={stats.open} />
        <Stat label="Pipeline value" value={money(stats.pipeline)} accent />
        <Stat label="Won" value={stats.won} />
        <Stat label="Lost" value={stats.lost} />
        <Stat label="Win rate" value={stats.winRate} />
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[1fr_380px]">
        <div>
          <div className="mb-4 flex flex-wrap gap-2">
            <label htmlFor="proposals-search" className="sr-only">
              Search proposals by title, solicitation number, agency or NAICS
            </label>
            <input
              id="proposals-search" type="search" className={`${input} max-w-xs`}
              placeholder="Search title, solicitation #, agency, NAICS…"
              value={search} onChange={(e) => setSearch(e.target.value)}
            />
            <label htmlFor="proposals-status-filter" className="sr-only">
              Filter proposals by status
            </label>
            <select
              id="proposals-status-filter" className={`${input} w-auto`}
              value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="all">All statuses</option>
              {STATUSES.map((s) => (
                <option key={s} value={s} className="capitalize">{label(s)}</option>
              ))}
            </select>
          </div>

          <div
            tabIndex={0} role="region" aria-label="Scrollable proposals table"
            className={`${card} overflow-x-auto p-0`}
          >
            {filtered.length === 0 ? (
              <Empty
                text={
                  proposals.length === 0
                    ? "No proposals yet. Add the first solicitation with the form."
                    : "No proposals match this search / filter."
                }
              />
            ) : (
              <table className="w-full text-left text-sm">
                <caption className="sr-only">
                  Proposals sorted by due date, soonest first
                </caption>
                <thead>
                  <tr className="border-b bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                    <th scope="col" className="px-4 py-3">Proposal</th>
                    <th scope="col" className="px-4 py-3">Due</th>
                    <th scope="col" className="px-4 py-3">Status</th>
                    <th scope="col" className="px-4 py-3">Est. value</th>
                    <th scope="col" className="px-4 py-3">Owner</th>
                    <th scope="col" className="px-4 py-3">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((p) => {
                    const dueIn = daysUntil(p.due_at, now);
                    const actionable = ACTIONABLE.includes(p.status);
                    const questionsPassed =
                      actionable &&
                      !!p.questions_deadline &&
                      new Date(p.questions_deadline).getTime() < now;
                    const dueClass =
                      actionable && dueIn !== null && dueIn <= 3
                        ? "font-bold text-red-700"
                        : actionable && dueIn !== null && dueIn <= 7
                          ? "font-semibold text-amber-700"
                          : "text-slate-700";
                    return (
                      <tr
                        key={p.id}
                        className={`border-b hover:bg-emerald-50/50 ${editing?.id === p.id ? "bg-emerald-50" : ""}`}
                      >
                        <td className="px-4 py-3">
                          <span className="font-semibold text-[#0a1f44]">{p.title}</span>
                          <span className="block text-xs text-slate-500">
                            {[p.agency, p.solicitation_number, p.naics ? `NAICS ${p.naics}` : null]
                              .filter(Boolean).join(" · ") || "—"}
                          </span>
                          {p.source_url && /^https?:\/\//i.test(p.source_url) && (
                            <a
                              href={p.source_url} target="_blank" rel="noopener noreferrer"
                              className="text-xs font-medium text-emerald-700 hover:underline"
                            >
                              Source posting ↗
                            </a>
                          )}
                          {questionsPassed && (
                            <span className="mt-1 block w-fit rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-800">
                              Questions deadline passed
                            </span>
                          )}
                        </td>
                        <td className={`px-4 py-3 ${dueClass}`}>
                          {fmtDateTime(p.due_at)}
                          {actionable && dueIn !== null && (
                            <span className="block text-xs">
                              {dueIn < 0
                                ? `overdue ${Math.abs(dueIn)}d`
                                : dueIn === 0
                                  ? "due today"
                                  : `in ${dueIn}d`}
                            </span>
                          )}
                          {p.questions_deadline && (
                            <span className="block text-xs font-normal text-slate-500">
                              Questions by {fmtDateTime(p.questions_deadline)}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <Badge text={p.status} />
                          <label htmlFor={`proposal-status-${p.id}`} className="sr-only">
                            Change status for {p.title}
                          </label>
                          <select
                            id={`proposal-status-${p.id}`}
                            className={`${input} mt-1 w-auto py-1 text-xs capitalize`}
                            value={p.status}
                            onChange={(e) => quickStatus(p, e.target.value)}
                          >
                            {STATUSES.map((s) => (
                              <option key={s} value={s}>{label(s)}</option>
                            ))}
                          </select>
                        </td>
                        <td className="px-4 py-3">
                          {money(p.estimated_value)}
                          {p.awarded_value != null && (
                            <span className="block text-xs text-emerald-700">
                              Awarded {money(p.awarded_value)}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600">
                          {ownerName(p.owner_id)}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap gap-1">
                            <button type="button" className={btnGhost} onClick={() => startEdit(p)}>
                              Edit
                            </button>
                            {profile?.isManager && (
                              <button
                                type="button"
                                className="rounded border border-red-300 bg-white px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50"
                                onClick={() => remove(p)}
                                aria-label={`Delete proposal ${p.title}`}
                              >
                                Delete
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
          <p className="mt-3 text-xs text-slate-500">
            Pipeline value counts draft, in-review and submitted proposals.
            Deadline alerts cover draft / in-review proposals due within 7 days.
            {profile && !profile.isManager
              ? " Only managers can delete proposals."
              : ""}
          </p>
        </div>

        <form className={card} onSubmit={save}>
          <h2 className="font-bold text-[#0a1f44]">
            {editing ? `Edit proposal` : "Add proposal"}
          </h2>
          {editing && (
            <p className="mt-1 truncate text-sm text-slate-500">{editing.title}</p>
          )}
          <Field label="Title" required>
            <input
              required className={input} value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              placeholder="e.g. Janitorial services — federal building"
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Solicitation #">
              <input
                className={input} value={form.solicitation_number}
                onChange={(e) => setForm({ ...form, solicitation_number: e.target.value })}
              />
            </Field>
            <Field label="NAICS">
              <input
                className={input} inputMode="numeric" value={form.naics}
                onChange={(e) => setForm({ ...form, naics: e.target.value })}
                placeholder="561720"
              />
            </Field>
          </div>
          <Field label="Agency / buyer">
            <input
              className={input} value={form.agency}
              onChange={(e) => setForm({ ...form, agency: e.target.value })}
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Proposal due">
              <input
                type="datetime-local" className={input} value={form.due_at}
                onChange={(e) => setForm({ ...form, due_at: e.target.value })}
              />
            </Field>
            <Field label="Questions deadline">
              <input
                type="datetime-local" className={input} value={form.questions_deadline}
                onChange={(e) => setForm({ ...form, questions_deadline: e.target.value })}
              />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Status">
              <select
                className={`${input} capitalize`} value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value })}
              >
                {STATUSES.map((s) => (
                  <option key={s} value={s}>{label(s)}</option>
                ))}
              </select>
            </Field>
            <Field label="Owner">
              <select
                className={input} value={form.owner_id}
                onChange={(e) => setForm({ ...form, owner_id: e.target.value })}
              >
                <option value="">
                  {profile?.email ? `Me (${profile.email})` : "Me"}
                </option>
                {owners
                  .filter((o) => o.id !== profile?.id)
                  .map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.email ?? o.id}
                    </option>
                  ))}
                {form.owner_id &&
                  form.owner_id !== profile?.id &&
                  !owners.some((o) => o.id === form.owner_id) && (
                    <option value={form.owner_id}>
                      {ownerName(form.owner_id)}
                    </option>
                  )}
              </select>
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Est. value ($)">
              <input
                type="number" min="0" step="0.01" className={input}
                value={form.estimated_value}
                onChange={(e) => setForm({ ...form, estimated_value: e.target.value })}
              />
            </Field>
            <Field label="Awarded value ($)">
              <input
                type="number" min="0" step="0.01" className={input}
                value={form.awarded_value}
                onChange={(e) => setForm({ ...form, awarded_value: e.target.value })}
              />
            </Field>
          </div>
          <Field label="Source URL">
            <input
              type="url" className={input} value={form.source_url}
              onChange={(e) => setForm({ ...form, source_url: e.target.value })}
              placeholder="https://sam.gov/…"
            />
          </Field>
          <Field label="Notes">
            <textarea
              className={input} rows={4} value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              placeholder="Set-aside, site visit, partner, gating requirements…"
            />
          </Field>
          <button className={`${btnGreen} mt-5 w-full`} type="submit" disabled={saving}>
            {saving ? "Saving…" : editing ? "Save changes" : "Add proposal"}
          </button>
          {editing && (
            <button
              type="button" className={`${btnGhost} mt-2 w-full`} onClick={resetForm}
            >
              Cancel editing
            </button>
          )}
        </form>
      </div>
    </div>
  );
}
