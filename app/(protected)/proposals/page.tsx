"use client";

// Proposals: government-contracting bid pipeline — solicitation, agency,
// NAICS, question + submission deadlines, status, estimated/awarded value.
// Visibility (0016): reads go through proposals_visible — admin sees all,
// manager/member only proposals assigned to them (owner_id), and
// estimated/awarded values are null for members (also hidden in the UI for
// anyone who is not owner/admin/manager). Owner names come from
// profiles_directory (no email/phone); only admin can (re)assign owner_id.
// Proposal files stay admin-only (0014): file controls are not rendered for
// manager/member and files are not even queried for them. Insert/update
// go through proposals_visible for ALL roles (0016 section 7 INSTEAD OF
// triggers — a member base-table UPDATE matches 0 rows, and the trigger
// preserves masked values). Delete stays on the base table: it is
// admin-only in the UI and the view DELETE trigger is admin-only too.
// org_id is taken from the signed-in profile on insert.

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  supabase, useProfile, input, btnGreen, btnGhost, card,
  PageHeader, Stat, Badge, Empty, Field, money,
} from "@/app/components/backoffice/shared";
import { displayName } from "@/lib/display-name";
import { notifyStatusEmail } from "@/lib/email/notify-client";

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
  // Migration 0020 client sharing (present only if proposals_visible
  // exposes them; used to prefill the Send-to-client prompt).
  client_email?: string | null;
  client_name?: string | null;
  notes: string | null;
  source_url: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

type OwnerOption = {
  id: string; full_name: string | null; first_name: string | null;
  last_name: string | null; role: string | null;
};

type ProposalFile = {
  id: string;
  proposal_id: string;
  org_id: string | null;
  file_name: string;
  file_name_key: string;
  storage_path: string;
  mime_type: string | null;
  size_bytes: number | null;
  uploaded_by: string | null;
  created_at: string | null;
  updated_at: string | null;
};

const FILE_BUCKET = "proposal-files";
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const FILE_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};
const fileExt = (name: string) =>
  name.trim().toLowerCase().split(".").pop() ?? "";
const fileKey = (name: string) => name.trim().toLowerCase();
/** Deterministic object name: re-uploading the same file name replaces it. */
const storageName = (name: string) =>
  fileKey(name).replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") ||
  "proposal-file";
function fmtBytes(v: number | null | undefined) {
  if (v == null) return "—";
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / (1024 * 1024)).toFixed(1)} MB`;
}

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
  const [files, setFiles] = useState<ProposalFile[]>([]);
  const [filesError, setFilesError] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [sendingToClientId, setSendingToClientId] = useState<string | null>(null);
  const [stagedFiles, setStagedFiles] = useState<File[]>([]);
  const [now] = useState(() => Date.now());

  const isEmployee = profile?.role === "member";
  const canSeeValues = Boolean(profile?.isManager); // owner/admin/manager
  const isAdmin = Boolean(profile?.isAdmin);
  const orgId = profile?.org_id;

  const load = useCallback(async () => {
    try {
      const { data, error: err } = await supabase
        .from("proposals_visible")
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
    // Proposal files are admin-only (0014 RLS) — do not query or show file
    // names/controls to manager/member at all.
    if (!isAdmin) {
      setFiles([]);
      setFilesError("");
    } else try {
      const { data, error: ferr } = await supabase
        .from("proposal_files")
        .select("*")
        .order("file_name_key");
      if (ferr) {
        setFiles([]);
        setFilesError(ferr.message);
      } else {
        setFiles((data ?? []) as ProposalFile[]);
        setFilesError("");
      }
    } catch {
      setFiles([]);
    }
    // Owner names/picker: profiles_directory (names/roles only — base
    // profiles are self/admin-only under 0016, so manager/member cannot
    // read other people's profile rows or emails).
    try {
      let q = supabase
        .from("profiles_directory")
        .select("id,full_name,first_name,last_name,role");
      if (orgId) q = q.eq("org_id", orgId);
      const { data } = await q.order("full_name");
      if (data?.length) setOwners(data as OwnerOption[]);
    } catch {
      /* owner select falls back to the current user only */
    }
  }, [orgId, isAdmin]);

  useEffect(() => { if (profile) load(); }, [profile, load]);

  const ownerName = useCallback(
    (id: string | null) => {
      if (!id) return "—";
      if (profile && id === profile.id) return `${profile.displayName} (you)`;
      const person = owners.find((o) => o.id === id);
      return person ? displayName(person, "Team member") : "Team member";
    },
    [owners, profile]
  );

  const filesByProposal = useMemo(() => {
    const m = new Map<string, ProposalFile[]>();
    for (const f of files) {
      const list = m.get(f.proposal_id) ?? [];
      list.push(f);
      m.set(f.proposal_id, list);
    }
    return m;
  }, [files]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return proposals
      .filter((p) => statusFilter === "all" || p.status === statusFilter)
      .filter(
        (p) =>
          !q ||
          [p.title, p.solicitation_number, p.agency, p.naics]
            .some((v) => v?.toLowerCase().includes(q)) ||
          (filesByProposal.get(p.id) ?? []).some((f) =>
            f.file_name.toLowerCase().includes(q)
          )
      )
      .sort((a, b) => {
        const ta = a.due_at ? new Date(a.due_at).getTime() : Infinity;
        const tb = b.due_at ? new Date(b.due_at).getTime() : Infinity;
        return ta - tb;
      });
  }, [proposals, search, statusFilter, filesByProposal]);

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
    setStagedFiles([]);
  }

  function openFilesPanel(p: Proposal) {
    setSelectedId(p.id);
    // Panel renders below the table/form — bring it into view (mobile too).
    window.setTimeout(() => {
      document.getElementById("proposal-files-panel")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 50);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!profile?.org_id) { setError("Your account has no organization yet."); return; }
    if (!form.title.trim()) { setError("Title is required."); return; }
    const payload: Record<string, unknown> = {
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
      notes: form.notes.trim() || null,
      source_url: form.source_url.trim() || null,
    };
    if (canSeeValues) {
      payload.estimated_value = form.estimated_value ? Number(form.estimated_value) : null;
      payload.awarded_value = form.awarded_value ? Number(form.awarded_value) : null;
    } else if (!editing) {
      // Member insert must carry null values (0016). On update the keys are
      // omitted entirely so the masked nulls from the view cannot wipe the
      // real values stored on the base row.
      payload.estimated_value = null;
      payload.awarded_value = null;
    }
    if (isAdmin) {
      payload.owner_id = form.owner_id || profile.id;
    } else if (!editing) {
      payload.owner_id = profile.id; // manager/member own what they create
    }
    // Non-admin update: owner_id omitted — only admin reassigns.
    setSaving(true);
    try {
      let savedId = editing?.id ?? null;
      if (editing) {
        const { data: updatedRows, error: err } = await supabase
          .from("proposals_visible").update(payload).eq("id", editing.id).select("id");
        if (err) { setError(err.message); return; }
        if (!updatedRows?.length) { setError("That proposal is not assigned to you, so it was not updated."); return; }
      } else {
        const { data: inserted, error: err } = await supabase
          .from("proposals_visible")
          .insert({ ...payload, created_by: profile.id })
          .select("id").single();
        if (err) { setError(err.message); return; }
        savedId = inserted?.id ?? null;
      }
      // Email the proposal owner on a status change (server re-reads
      // the row and skips self/draft; no values in the email).
      if (savedId && form.status !== (editing?.status ?? "draft")) {
        notifyStatusEmail("proposal", savedId);
      }
      setNotice(editing ? `“${form.title.trim()}” updated.` : `“${form.title.trim()}” added.`);
      const staged = stagedFiles;
      resetForm();
      load();
      if (staged.length && savedId && isAdmin) {
        const dt = new DataTransfer();
        staged.forEach((f) => dt.items.add(f));
        await uploadFiles(
          { id: savedId, org_id: profile.org_id } as Proposal, dt.files);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save proposal.");
    } finally {
      setSaving(false);
    }
  }

  async function quickStatus(p: Proposal, status: string) {
    const { data: updatedRows, error: err } = await supabase
      .from("proposals_visible").update({ status }).eq("id", p.id).select("id");
    if (err) { setError(err.message); return; }
    if (!updatedRows?.length) { setError("That proposal is not assigned to you, so it was not updated."); return; }
    if (status !== p.status) notifyStatusEmail("proposal", p.id);
    setProposals((prev) =>
      prev.map((x) => (x.id === p.id ? { ...x, status } : x))
    );
    if (editing?.id === p.id) setForm((f) => ({ ...f, status }));
  }

  // Signed-link parity: email the client a secure view/approve link
  // (/api/access/send, migration 0020) — no client account needed.
  // The server authorizes (owner/admin/manager, same org), stamps
  // proposals.client_email, and logs the email with the token scrubbed.
  async function sendToClient(p: Proposal) {
    const entered = window.prompt(
      `Send a secure view-and-approve link for "${p.title}" to which client email? The client does not need an account.`,
      p.client_email ?? ""
    );
    if (entered === null) return;
    const email = entered.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setError("Enter a valid client email address to send the proposal link.");
      return;
    }
    setSendingToClientId(p.id);
    setError("");
    setNotice("");
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error("Sign in again to send the proposal link.");
      const res = await fetch("/api/access/send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          resourceType: "proposal",
          resourceId: p.id,
          email,
          name: p.client_name ?? undefined,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "Could not send the proposal link.");
      if (data?.emailStatus === "sent") {
        setNotice(`Secure proposal link sent to ${email}.`);
      } else if (data?.emailStatus === "not_configured") {
        setError("The link was created, but email is not configured in this environment, so nothing was sent. See the Email Log.");
      } else {
        setError(`The link was created, but the email to ${email} failed. See the Email Log, then try again.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send the proposal link.");
    } finally {
      setSendingToClientId(null);
    }
  }

  async function uploadFiles(p: Proposal, picked: FileList | null) {
    if (!picked?.length || !profile) return;
    // No client-side admin gate: RLS (platform admin or org owner/admin)
    // decides; a denial surfaces as a clear per-file error below.
    const orgId = p.org_id ?? profile.org_id;
    if (!orgId) { setError("This proposal has no organization."); return; }
    // Same name picked twice in one batch: keep the last, upload once.
    const byKey = new Map<string, File>();
    for (const f of Array.from(picked)) byKey.set(fileKey(f.name), f);
    const existing = new Set(
      (filesByProposal.get(p.id) ?? []).map((f) => f.file_name_key)
    );
    setUploading(true);
    setError("");
    const done: string[] = [];
    const replaced: string[] = [];
    const failed: string[] = [];
    try {
      for (const file of byKey.values()) {
        const ext = fileExt(file.name);
        if (!FILE_TYPES[ext]) {
          failed.push(`${file.name} (only Word, Excel or PDF)`);
          continue;
        }
        if (file.size > MAX_FILE_BYTES) {
          failed.push(`${file.name} (over 25 MB)`);
          continue;
        }
        if (file.size === 0) {
          failed.push(`${file.name} (empty file)`);
          continue;
        }
        const path = `${orgId}/${p.id}/${storageName(file.name)}`;
        const { error: upErr } = await supabase.storage
          .from(FILE_BUCKET)
          .upload(path, file, {
            upsert: true, // same name replaces, never duplicates
            contentType: FILE_TYPES[ext],
            cacheControl: "3600",
          });
        if (upErr) {
          failed.push(`${file.name} (${/row-level security|permission|policy/i.test(upErr.message) ? 'upload denied — only platform admin or org owner/admin, and migration 0014 must be run in this Supabase project' : upErr.message})`);
          continue;
        }
        const { error: dbErr } = await supabase
          .from("proposal_files")
          .upsert(
            {
              proposal_id: p.id,
              org_id: orgId,
              file_name: file.name.trim(),
              file_name_key: fileKey(file.name),
              storage_path: path,
              mime_type: FILE_TYPES[ext],
              size_bytes: file.size,
              uploaded_by: profile.id,
            },
            { onConflict: "proposal_id,file_name_key" }
          );
        if (dbErr) {
          failed.push(`${file.name} (${dbErr.message})`);
          continue;
        }
        (existing.has(fileKey(file.name)) ? replaced : done).push(file.name);
      }
    } finally {
      setUploading(false);
    }
    const parts: string[] = [];
    if (done.length) parts.push(`Uploaded: ${done.join(", ")}`);
    if (replaced.length) parts.push(`Replaced: ${replaced.join(", ")}`);
    if (parts.length) setNotice(parts.join(". ") + ".");
    if (failed.length) setError(`Could not upload: ${failed.join("; ")}`);
    load();
  }

  async function openFile(f: ProposalFile, download: boolean) {
    const { data, error: err } = await supabase.storage
      .from(FILE_BUCKET)
      .createSignedUrl(f.storage_path, 3600, {
        download: download ? f.file_name : undefined,
      });
    if (err || !data?.signedUrl) {
      setError(err?.message ?? "Could not open that file.");
      return;
    }
    window.open(data.signedUrl, "_blank", "noopener,noreferrer");
  }

  async function deleteFile(f: ProposalFile) {
    if (!window.confirm(`Delete file “${f.file_name}”? This cannot be undone.`))
      return;
    const { error: rmErr } = await supabase.storage
      .from(FILE_BUCKET)
      .remove([f.storage_path]);
    if (rmErr) { setError(rmErr.message); return; }
    const { error: err } = await supabase
      .from("proposal_files").delete().eq("id", f.id);
    if (err) { setError(err.message); return; }
    setNotice(`“${f.file_name}” deleted.`);
    load();
  }

  async function remove(p: Proposal) {
    // Admin only: proposal files are admin-only, so a manager delete would
    // orphan uploaded files it cannot see or remove.
    if (!profile?.isAdmin) return;
    const pFiles = filesByProposal.get(p.id) ?? [];
    if (!window.confirm(
      `Delete proposal “${p.title}”${pFiles.length ? ` and its ${pFiles.length} uploaded file(s)` : ""}? This cannot be undone.`
    )) return;
    if (pFiles.length) {
      await supabase.storage.from(FILE_BUCKET)
        .remove(pFiles.map((f) => f.storage_path));
    }
    const { error: err } = await supabase.from("proposals").delete().eq("id", p.id);
    if (err) { setError(err.message); return; }
    if (editing?.id === p.id) resetForm();
    if (selectedId === p.id) setSelectedId(null);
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
        sub={canSeeValues
          ? "Bid pipeline: solicitations, deadlines, status and estimated value. Sorted by due date."
          : "Proposals assigned to you: solicitations, deadlines and status. Sorted by due date."}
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

      <div className={`mb-6 grid grid-cols-2 gap-4 ${canSeeValues ? "lg:grid-cols-5" : "lg:grid-cols-4"}`}>
        <Stat label="Open proposals" value={stats.open} />
        {canSeeValues && <Stat label="Pipeline value" value={money(stats.pipeline)} accent />}
        <Stat label="Won" value={stats.won} />
        <Stat label="Lost" value={stats.lost} />
        <Stat label="Win rate" value={stats.winRate} />
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[1fr_380px]">
        <div>
          <div className="mb-4 flex flex-wrap gap-2">
            <label htmlFor="proposals-search" className="sr-only">
              Search proposals by title, solicitation number, agency, NAICS or uploaded file name
            </label>
            <input
              id="proposals-search" type="search" className={`${input} max-w-xs`}
              placeholder="Search title, solicitation #, agency, NAICS, file name…"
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
                    {canSeeValues && <th scope="col" className="px-4 py-3">Est. value</th>}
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
                          {isAdmin && (filesByProposal.get(p.id)?.length ?? 0) > 0 && (
                            <span className="mt-1 block text-xs text-slate-600">
                              {(filesByProposal.get(p.id) ?? []).length} file(s):{" "}
                              {(filesByProposal.get(p.id) ?? [])
                                .map((f) => f.file_name)
                                .join(", ")}
                            </span>
                          )}
                          {p.source_url && /^https?:\/\//i.test(p.source_url) && (
                            <a
                              href={p.source_url} target="_blank" rel="noopener noreferrer"
                              className="text-xs font-medium text-emerald-700 hover:underline"
                            >
                              Source posting ↗
                            </a>
                          )}
                          {isAdmin && (
                            <button
                              type="button"
                              aria-expanded={selectedId === p.id}
                              onClick={() => openFilesPanel(p)}
                              className="mt-2 flex min-h-11 items-center rounded border border-emerald-700 bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-800 hover:bg-emerald-100"
                            >
                              Upload files ({(filesByProposal.get(p.id) ?? []).length})
                            </button>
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
                        {canSeeValues && (
                          <td className="px-4 py-3">
                            {money(p.estimated_value)}
                            {p.awarded_value != null && (
                              <span className="block text-xs text-emerald-700">
                                Awarded {money(p.awarded_value)}
                              </span>
                            )}
                          </td>
                        )}
                        <td className="px-4 py-3 text-xs text-slate-600">
                          {ownerName(p.owner_id)}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap gap-1">
                            <button type="button" className={btnGhost} onClick={() => startEdit(p)}>
                              Edit
                            </button>
                            {canSeeValues && (
                              <button
                                type="button"
                                className={`${btnGhost} min-h-11`}
                                disabled={sendingToClientId === p.id}
                                onClick={() => sendToClient(p)}
                                aria-label={`Send proposal ${p.title} to client`}
                              >
                                {sendingToClientId === p.id ? "Sending…" : "Send to client"}
                              </button>
                            )}
                            {isAdmin && (
                              <button
                                type="button" className={`${btnGhost} min-h-11`}
                                aria-expanded={selectedId === p.id}
                                onClick={() => openFilesPanel(p)}
                              >
                                Files ({(filesByProposal.get(p.id) ?? []).length})
                              </button>
                            )}
                            {isAdmin && (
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
            {canSeeValues
              ? "Pipeline value counts draft, in-review and submitted proposals. "
              : isEmployee
                ? "Showing proposals assigned to you. "
                : ""}
            Deadline alerts cover draft / in-review proposals due within 7 days.
            {profile && !isAdmin
              ? " Proposal files and deletion are admin-only."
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
            {isAdmin ? (
              <Field label="Owner">
                <select
                  className={input} value={form.owner_id}
                  onChange={(e) => setForm({ ...form, owner_id: e.target.value })}
                >
                  <option value="">
                    Me ({profile?.displayName ?? "Me"})
                  </option>
                  {owners
                    .filter((o) => o.id !== profile?.id)
                    .map((o) => (
                      <option key={o.id} value={o.id}>
                        {displayName(o, "Team member")}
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
            ) : (
              <Field label="Owner">
                <p className="px-1 py-2 text-sm font-semibold text-[#0a1f44]">
                  {editing ? ownerName(editing.owner_id) : `${profile?.displayName ?? "You"} (you)`}
                </p>
              </Field>
            )}
          </div>
          {canSeeValues && (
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
          )}
          <Field label="Source URL">
            <input
              type="url" className={input} value={form.source_url}
              onChange={(e) => setForm({ ...form, source_url: e.target.value })}
              placeholder="https://sam.gov/…"
            />
          </Field>
          {isAdmin && (
          <div className="mt-4 rounded border border-emerald-200 bg-emerald-50/60 p-3">
            <label
              htmlFor="proposal-form-file-upload"
              className="mb-1 block text-xs font-semibold uppercase tracking-wide text-emerald-900"
            >
              Submitted proposal files — upload Word / Excel / PDF
            </label>
            <input
              id="proposal-form-file-upload"
              type="file"
              multiple
              accept=".doc,.docx,.xls,.xlsx,.pdf,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              disabled={uploading}
              className={`${input} min-h-11`}
              onChange={(e) => {
                if (editing) {
                  uploadFiles(editing, e.target.files);
                } else if (e.target.files?.length) {
                  setStagedFiles(Array.from(e.target.files));
                  setNotice(
                    `${e.target.files.length} file(s) ready — they upload when you save this proposal.`);
                }
                e.target.value = "";
              }}
            />
            <p className="mt-1 text-xs text-slate-600">
              {editing
                ? "Uploads immediately. Same file name replaces the old one — no duplicates. Use the Files button on the row to view/download."
                : stagedFiles.length
                  ? `Ready to upload on save: ${stagedFiles.map((f) => f.name).join(", ")}`
                  : "Pick files now; they upload automatically when you save. Multiple allowed, 25 MB each."}
            </p>
            {editing && (filesByProposal.get(editing.id)?.length ?? 0) > 0 && (
              <ul className="mt-2 space-y-1 text-sm">
                {(filesByProposal.get(editing.id) ?? []).map((f) => (
                  <li key={f.id} className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 break-all font-medium text-[#0a1f44]">
                      {f.file_name}
                    </span>
                    <button type="button" className={`${btnGhost} min-h-11`}
                      onClick={() => openFile(f, false)}>View</button>
                    <button type="button" className={`${btnGhost} min-h-11`}
                      onClick={() => openFile(f, true)}>Download</button>
                  </li>
                ))}
              </ul>
            )}
            {uploading && <p role="status" className="mt-2 text-sm">Uploading…</p>}
          </div>
          )}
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

      {isAdmin && selectedId && (() => {
        const sel = proposals.find((x) => x.id === selectedId);
        if (!sel) return null;
        const selFiles = filesByProposal.get(sel.id) ?? [];
        return (
          <section
            id="proposal-files-panel"
            aria-label={`Submitted files for ${sel.title}`}
            className={`${card} mt-6 scroll-mt-24`}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="font-bold text-[#0a1f44]">
                  Submitted files — {sel.title}
                </h2>
                <p className="mt-1 text-sm text-slate-500">
                  {[sel.agency, sel.solicitation_number].filter(Boolean).join(" · ")}
                  {sel.agency || sel.solicitation_number ? " · " : ""}
                  Word, Excel or PDF, up to 25 MB each. Uploading a file with
                  the same name replaces the old one — no duplicates.
                </p>
              </div>
              <button
                type="button" className={btnGhost}
                onClick={() => setSelectedId(null)}
              >
                Close
              </button>
            </div>

            {filesError && (
              <p role="alert" className="mt-3 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                {filesError} — if this mentions proposal_files, run migration
                0014 in this Supabase project, then reload.
              </p>
            )}

            <div className="mt-4">
              <label
                htmlFor="proposal-file-upload"
                className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500"
              >
                Upload submitted proposal files (multiple allowed)
              </label>
              <input
                id="proposal-file-upload"
                type="file"
                multiple
                accept=".doc,.docx,.xls,.xlsx,.pdf,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                disabled={uploading}
                className={`${input} min-h-11`}
                onChange={(e) => {
                  uploadFiles(sel, e.target.files);
                  e.target.value = "";
                }}
              />
              {uploading && (
                <p role="status" className="mt-2 text-sm text-slate-600">
                  Uploading…
                </p>
              )}
            </div>

            {selFiles.length === 0 ? (
              <Empty text="No files uploaded for this proposal yet." />
            ) : (
              <ul className="mt-4 divide-y">
                {selFiles.map((f) => (
                  <li
                    key={f.id}
                    className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block break-all font-semibold text-[#0a1f44]">
                        {f.file_name}
                      </span>
                      <span className="block text-xs text-slate-500">
                        {fileExt(f.file_name).toUpperCase()} ·{" "}
                        {fmtBytes(f.size_bytes)} · uploaded{" "}
                        {fmtDateTime(f.updated_at ?? f.created_at)}
                      </span>
                    </span>
                    <button
                      type="button" className={`${btnGhost} min-h-11`}
                      onClick={() => openFile(f, false)}
                      aria-label={`View ${f.file_name} in browser`}
                    >
                      View
                    </button>
                    <button
                      type="button" className={`${btnGhost} min-h-11`}
                      onClick={() => openFile(f, true)}
                      aria-label={`Download ${f.file_name}`}
                    >
                      Download
                    </button>
                    <button
                      type="button"
                      className="min-h-11 rounded border border-red-300 bg-white px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50"
                      onClick={() => deleteFile(f)}
                      aria-label={`Delete ${f.file_name}`}
                    >
                      Delete
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-3 text-xs text-slate-500">
              PDFs preview in the browser; Word/Excel open or download
              depending on the browser. Files are private — admin only,
              opened through a signed link that expires in 60 minutes.
            </p>
          </section>
        );
      })()}
    </div>
  );
}
