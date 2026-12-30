"use client";

// Settings -> System Health (Part C, admin only). Live checks for
// database, email, Stripe, push, cron last-runs, backups and error
// monitoring; manual backup recording with export/pg_dump guidance.
// Supabase free plan has NO automated backups or PITR — the warning
// here is deliberate until a backup is recorded (and weekly after).
import { useCallback, useEffect, useState } from "react";
import {
  useProfile, input, label, btnPrimary, btnGhost, card,
  PageHeader, Badge, Empty, ErrorNote,
} from "@/app/components/backoffice/shared";

type Check = {
  key: string; label: string; status: "ok" | "info" | "warning" | "failing";
  detail: string; action?: string; optional?: boolean; at?: string | null;
};
type HealthData = {
  health: {
    status: string; checkedAt: string; environment: string;
    checks: Check[]; failureSignature: string;
  };
  cronRuns: {
    id: string; job_name: string; status: string;
    started_at: string; finished_at: string | null; error: string | null;
  }[];
  backups: {
    id: string; backup_type: string; status: string;
    performed_at: string; size_bytes: number | null;
    location_note: string | null; notes: string | null;
    next_due_at: string | null;
  }[];
  alertState: {
    check_key: string; status: string;
    last_checked_at: string | null; last_alerted_at: string | null;
    last_recovered_at: string | null;
  }[];
  config: {
    cronSecretSet: boolean; healthAlertEmailSet: boolean;
    supabasePlanNote: string;
    runtime?: {
      environment: string; vercelEnv: string | null;
      nodeEnv: string | null; isVercel: boolean; host: string | null;
    };
  };
};

const statusStyle = (s: string) =>
  s === "ok"
    ? "bg-emerald-100 text-emerald-800"
    : s === "failing"
      ? "bg-red-100 text-red-800"
      : s === "info"
        ? "bg-sky-100 text-sky-800"
        : "bg-amber-100 text-amber-800";
const statusLabel = (s: string) => s === "ok" ? "OK — green" : s === "info" ? "Optional" : s;

const fmt = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString() : "—";

const fmtSize = (bytes: number | null) =>
  bytes == null
    ? ""
    : bytes >= 1048576
      ? ` · ${(bytes / 1048576).toFixed(1)} MB`
      : ` · ${Math.round(bytes / 1024)} KB`;

export default function SystemHealthPage() {
  const { profile, loading } = useProfile();
  const [data, setData] = useState<HealthData | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    backupType: "pg_dump",
    performedAt: new Date().toISOString().slice(0, 16),
    sizeMb: "",
    locationNote: "",
    notes: "",
  });

  const load = useCallback(async () => {
    try {
      // no-store + cache-buster: Re-check must hit the server live,
      // never a cached response from before an env change/redeploy.
      const res = await fetch(`/api/system-health?t=${Date.now()}`, {
        cache: "no-store",
        headers: { "Cache-Control": "no-cache" },
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Could not load system health.");
      setData(json);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => { if (profile?.isAdmin) load(); }, [profile, load]);

  async function recordBackup() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/system-health", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "record_backup",
          backupType: form.backupType,
          performedAt: new Date(form.performedAt).toISOString(),
          sizeBytes: form.sizeMb
            ? Math.round(Number(form.sizeMb) * 1048576)
            : null,
          locationNote: form.locationNote,
          notes: form.notes,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Could not record the backup.");
      setNotice("Backup recorded. Next one due in 7 days.");
      setForm({ ...form, sizeMb: "", locationNote: "", notes: "" });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <p className="p-8 text-slate-500">Loading…</p>;
  if (!profile?.isAdmin) {
    return (
      <div className="w-full min-w-0">
        <PageHeader title="System Health" />
        <Empty text="Admin access required." />
      </div>
    );
  }

  const backupCheck = data?.health.checks.find((c) => c.key === "backup");

  return (
    <div className="w-full min-w-0">
      <PageHeader
        title="System Health"
        sub="Database, email, Stripe, push, cron jobs and backups. A daily cron emails an alert on failure (deduped) and once on recovery."
      />
      <ErrorNote error={error} />
      {notice && (
        <p role="status" className="mb-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </p>
      )}

      {backupCheck && backupCheck.status !== "ok" && (
        <div
          role="alert"
          className="mb-6 rounded border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          <strong>Backup warning:</strong> {backupCheck.detail}{" "}
          {data?.config.supabasePlanNote}
        </div>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <section className={card} aria-label="Health checks">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-bold text-[#0a1f44]">
              Checks{" "}
              {data && (
                <span
                  className={`ml-1 rounded px-2 py-0.5 text-xs font-semibold capitalize ${statusStyle(data.health.status)}`}
                >
                  {statusLabel(data.health.status)}
                </span>
              )}
            </h2>
            <button type="button" className={btnGhost} onClick={load}>
              Re-check
            </button>
          </div>
          {data ? (
            <>
              <p className="mt-1 text-xs text-slate-500">
                {data.health.environment}
                {data.config.runtime?.host ? ` (${data.config.runtime.host})` : ""}
                {" · "}checked {fmt(data.health.checkedAt)}
                {" · "}CRON_SECRET {data.config.cronSecretSet ? "set" : "NOT set"}
                {" · "}alert email{" "}
                {data.config.healthAlertEmailSet
                  ? "HEALTH_ALERT_EMAIL"
                  : "admin inbox (fallback)"}
              </p>
              <p className="mt-1 text-xs font-medium text-slate-600">
                {data.health.checks.filter((c) => c.status === "warning" || c.status === "failing").length} required action(s) blocking green ·{" "}
                {data.health.checks.filter((c) => c.status === "info").length} optional item(s) not set up (do not block green)
              </p>
              {data.config.runtime && !data.config.runtime.isVercel && (
                <p className="mt-1 text-xs text-amber-700">
                  This page is running on your local dev server, so it only
                  sees <code>.env.local</code> — Vercel Production/Preview
                  variables do not reach localhost. Add CRON_SECRET to{" "}
                  <code>.env.local</code> and restart <code>npm run dev</code>,
                  or open this page on the deployed site to verify the
                  Vercel value.
                </p>
              )}
              <ul className="mt-3 divide-y divide-slate-100">
                {data.health.checks.map((c) => (
                  <li key={c.key} className="py-2.5 text-sm">
                    <p className="flex flex-wrap items-center gap-2">
                      <strong className="text-[#0a1f44]">{c.label}</strong>
                      <span
                        className={`rounded px-2 py-0.5 text-xs font-semibold capitalize ${statusStyle(c.status)}`}
                      >
                        {statusLabel(c.status)}
                      </span>
                    </p>
                    <p className="mt-0.5 text-slate-500">{c.detail}</p>
                    {c.action && c.status !== "ok" && (
                      <p className="mt-1 text-slate-700"><strong>Action:</strong> {c.action}</p>
                    )}
                  </li>
                ))}
              </ul>
              {data.alertState.length > 0 && (
                <p className="mt-3 text-xs text-slate-500">
                  Alert state:{" "}
                  {data.alertState
                    .map(
                      (a) =>
                        `${a.check_key} ${a.status}, last checked ${fmt(a.last_checked_at)}` +
                        (a.last_alerted_at
                          ? `, last alert ${fmt(a.last_alerted_at)}`
                          : "") +
                        (a.last_recovered_at
                          ? `, recovered ${fmt(a.last_recovered_at)}`
                          : "")
                    )
                    .join(" · ")}
                </p>
              )}
            </>
          ) : (
            <p className="mt-2 text-sm text-slate-500">Running checks…</p>
          )}

          <h3 className="mt-6 font-bold text-[#0a1f44]">Recent cron runs</h3>
          {data?.cronRuns.length ? (
            <ul className="mt-2 divide-y divide-slate-100 text-sm">
              {data.cronRuns.slice(0, 10).map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-2 py-2">
                  <strong className="text-[#0a1f44]">{r.job_name}</strong>
                  <Badge text={r.status} />
                  <span className="text-slate-500">{fmt(r.started_at)}</span>
                  {r.error && <span className="text-red-700">{r.error}</span>}
                </li>
              ))}
            </ul>
          ) : (
            <Empty text="No cron runs recorded yet. They appear after the next scheduled run (invoice reminders daily, health check daily)." />
          )}
        </section>

        <div className="space-y-6">
          <section className={card} aria-label="Backups">
            <h2 className="font-bold text-[#0a1f44]">Backups</h2>
            <div className="mt-2 space-y-2 text-sm text-slate-600">
              <p>
                <strong className="text-[#0a1f44]">Free-plan reality:</strong>{" "}
                Supabase free plan has no automated backups and no
                point-in-time recovery. If the project is lost or a bad
                migration runs, only your own exports can restore it.
                Take one weekly and record it here; upgrading to Pro
                ($25/mo) adds daily backups + PITR and is strongly
                recommended before relying on this in production.
              </p>
              <p>
                <strong className="text-[#0a1f44]">Option A — pg_dump (full database):</strong>{" "}
                Supabase Dashboard → Project Settings → Database →
                Connection string (URI). From your own computer, with
                PostgreSQL tools installed, run:
              </p>
              <pre className="overflow-x-auto rounded bg-[#0a1f44] p-3 text-xs text-white">
{`pg_dump "<connection-string>" \\
  --no-owner --no-privileges \\
  -f ivibez-backup-YYYY-MM-DD.sql`}
              </pre>
              <p>
                Or with the Supabase CLI:{" "}
                <code className="rounded bg-slate-100 px-1">
                  supabase db dump --db-url &quot;&lt;connection-string&gt;&quot; -f backup.sql
                </code>
                . Never paste the connection string into chat, email, or
                the location note below — it contains the database
                password.
              </p>
              <p>
                <strong className="text-[#0a1f44]">Option B — table exports:</strong>{" "}
                Dashboard → Table Editor → each critical table → Export
                CSV. Slower and partial; pg_dump is preferred.
              </p>
              <p>
                <strong className="text-[#0a1f44]">Files too:</strong>{" "}
                pg_dump does not include Storage files (contractor
                documents, proposal files, receipts). Download the
                buckets from Dashboard → Storage, or accept that files
                would need re-upload after a restore.
              </p>
              <p>
                Store the backup somewhere encrypted and off this
                computer (password-manager vault attachment, encrypted
                drive, private cloud folder). Test-restore into the
                test project at least once.
              </p>
            </div>

            <div className="mt-5 rounded border border-slate-200 bg-slate-50 p-4">
              <h3 className="font-bold text-[#0a1f44]">Record a backup</h3>
              <label className={label} htmlFor="backup-type">Type</label>
              <select
                id="backup-type" className={input} value={form.backupType}
                onChange={(e) => setForm({ ...form, backupType: e.target.value })}
              >
                <option value="pg_dump">pg_dump (full database)</option>
                <option value="manual_export">Manual export (CSV/dashboard)</option>
                <option value="storage_export">Storage files export</option>
                <option value="supabase_managed">Supabase managed (Pro plan)</option>
                <option value="other">Other</option>
              </select>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={label} htmlFor="backup-when">Taken at</label>
                  <input
                    id="backup-when" type="datetime-local" className={input}
                    value={form.performedAt}
                    onChange={(e) => setForm({ ...form, performedAt: e.target.value })}
                  />
                </div>
                <div>
                  <label className={label} htmlFor="backup-size">Size (MB, optional)</label>
                  <input
                    id="backup-size" className={input} inputMode="decimal"
                    value={form.sizeMb}
                    onChange={(e) => setForm({ ...form, sizeMb: e.target.value })}
                  />
                </div>
              </div>
              <label className={label} htmlFor="backup-location">
                Where it lives (words only — no passwords or links)
              </label>
              <input
                id="backup-location" className={input} value={form.locationNote}
                onChange={(e) => setForm({ ...form, locationNote: e.target.value })}
                placeholder="e.g. Encrypted drive at home + private cloud folder"
              />
              <label className={label} htmlFor="backup-notes">Notes</label>
              <input
                id="backup-notes" className={input} value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                placeholder="e.g. Includes storage buckets; restore tested in ivibez-test"
              />
              <button
                type="button" className={`${btnPrimary} mt-4`}
                disabled={busy} onClick={recordBackup}
              >
                {busy ? "Recording…" : "Record backup"}
              </button>
            </div>

            {data?.backups.length ? (
              <ul className="mt-4 divide-y divide-slate-100 text-sm">
                {data.backups.map((b) => (
                  <li key={b.id} className="py-2">
                    <p className="flex flex-wrap items-center gap-2">
                      <strong className="text-[#0a1f44]">{b.backup_type}</strong>
                      <Badge text={b.status} />
                      <span className="text-slate-500">
                        {fmt(b.performed_at)}
                        {fmtSize(b.size_bytes)}
                        {b.next_due_at ? ` · next due ${fmt(b.next_due_at)}` : ""}
                      </span>
                    </p>
                    {(b.location_note || b.notes) && (
                      <p className="text-slate-500">
                        {[b.location_note, b.notes].filter(Boolean).join(" · ")}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <Empty text="No backups recorded yet." />
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
