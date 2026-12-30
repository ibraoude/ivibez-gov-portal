"use client";

// Settings -> Document Retention (Part C, admin only). Policies per
// document type; Scan only QUEUES items past their retention age —
// nothing is ever auto-archived or auto-deleted. Each queue item needs
// an explicit admin action, legal hold blocks execution, and every
// step is audit-logged. Audit-log export (CSV/JSON, date range) lives
// here too.
import { useCallback, useEffect, useState } from "react";
import {
  useProfile, input, label, btnPrimary, btnGreen, btnGhost, card,
  PageHeader, Badge, Empty, ErrorNote, fmtDate,
} from "@/app/components/backoffice/shared";

type Source = {
  table: string; label: string; knownDocTypes: string[]; hasFile: boolean;
};
type Policy = {
  id: string; source_table: string; doc_type: string;
  retention_days: number; action: string; enabled: boolean;
  legal_hold: boolean; legal_hold_reason: string | null; notes: string | null;
};
type QueueItem = {
  id: string; source_table: string; source_id: string;
  doc_type: string | null; title: string | null;
  document_created_at: string | null; action: string; status: string;
  legal_hold: boolean; legal_hold_reason: string | null;
  archive_path: string | null; error: string | null; created_at: string;
};

const years = (days: number) =>
  days % 365 === 0 ? `${days / 365} yr` : `${days} days`;

export default function DocumentRetentionPage() {
  const { profile, loading } = useProfile();
  const [sources, setSources] = useState<Source[]>([]);
  const [policies, setPolicies] = useState<Policy[]>([]);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [form, setForm] = useState({
    sourceTable: "contractor_documents", docType: "*",
    retentionDays: "2555", retentionAction: "review", notes: "",
  });
  const [exportRange, setExportRange] = useState({
    from: new Date(Date.now() - 90 * 24 * 3600000).toISOString().slice(0, 10),
    to: new Date().toISOString().slice(0, 10),
  });

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/document-retention");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not load retention.");
      setSources(data.sources ?? []);
      setPolicies(data.policies ?? []);
      setQueue(data.queue ?? []);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => { if (profile?.isAdmin) load(); }, [profile, load]);

  async function call(body: Record<string, unknown>, busyKey: string) {
    setBusy(busyKey);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/document-retention", {
        method: body.action === "update_policy" || body.action === "queue"
          ? "PATCH"
          : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Request failed.");
      await load();
      return data;
    } catch (e) {
      setError((e as Error).message);
      return null;
    } finally {
      setBusy("");
    }
  }

  async function addPolicy() {
    const data = await call(
      {
        action: "create_policy",
        sourceTable: form.sourceTable,
        docType: form.docType,
        retentionDays: Number(form.retentionDays),
        retentionAction: form.retentionAction,
        notes: form.notes,
      },
      "policy"
    );
    if (data) setNotice("Policy added. Run a scan to queue matching documents.");
  }

  async function scan() {
    const data = await call({ action: "scan" }, "scan");
    if (data) {
      setNotice(
        `Scan complete: ${data.scanned} document(s) past retention, ` +
          `${data.queued} newly queued for review.` +
          (data.skippedPolicies?.length
            ? ` Skipped: ${data.skippedPolicies.join("; ")}`
            : "")
      );
    }
  }

  async function queueAction(item: QueueItem, queueAction: string) {
    if (queueAction === "archive" || queueAction === "delete") {
      const verb = queueAction === "archive" ? "Archive" : "Permanently delete";
      if (
        !window.confirm(
          `${verb} "${item.title ?? item.source_id}"?\n\n` +
            (queueAction === "archive"
              ? "The file moves to the private document-archive bucket and the original is removed."
              : "The file and its record are deleted. This cannot be undone.") +
            "\n\nThis action is written to the audit log."
        )
      ) {
        return;
      }
    }
    let legalHoldReason: string | undefined;
    if (queueAction === "hold") {
      legalHoldReason =
        window.prompt("Legal hold reason (e.g. pending claim, audit, investigation):") ??
        undefined;
      if (legalHoldReason === undefined) return;
    }
    const data = await call(
      {
        action: "queue",
        queueId: item.id,
        queueAction,
        confirm: queueAction === "archive" || queueAction === "delete",
        legalHoldReason,
      },
      `queue-${item.id}`
    );
    if (data) setNotice(`Queue item ${queueAction.replaceAll("_", " ")} done.`);
  }

  if (loading) return <p className="p-8 text-slate-500">Loading…</p>;
  if (!profile?.isAdmin) {
    return (
      <div className="w-full min-w-0">
        <PageHeader title="Document Retention" />
        <Empty text="Admin access required." />
      </div>
    );
  }

  const pending = queue.filter((q) => ["pending", "approved"].includes(q.status));

  return (
    <div className="w-full min-w-0">
      <PageHeader
        title="Document Retention"
        sub="Retention policies per document type, an archive/delete review queue with legal hold, and audit-log export. Nothing is ever deleted automatically."
      />
      <ErrorNote error={error} />
      {notice && (
        <p role="status" className="mb-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </p>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <section className={card} aria-label="Retention policies">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-bold text-[#0a1f44]">Policies</h2>
            <div className="flex gap-2">
              <button
                type="button" className={btnGhost} disabled={busy === "defaults"}
                onClick={async () => {
                  const data = await call(
                    { action: "add_recommended_defaults" }, "defaults"
                  );
                  if (data) {
                    setNotice(
                      `${data.created} recommended polic${data.created === 1 ? "y" : "ies"} added ` +
                        "(existing ones kept). Review them before scanning."
                    );
                  }
                }}
              >
                Add recommended defaults
              </button>
              <button
                type="button" className={btnGreen} disabled={busy === "scan"}
                onClick={scan}
              >
                {busy === "scan" ? "Scanning…" : "Scan now"}
              </button>
            </div>
          </div>

          {policies.length === 0 ? (
            <Empty text="No policies yet. Add the recommended defaults or create one below." />
          ) : (
            <ul className="mt-3 divide-y divide-slate-100">
              {policies.map((p) => (
                <li key={p.id} className="py-3 text-sm">
                  <p className="flex flex-wrap items-center gap-2">
                    <strong className="text-[#0a1f44]">
                      {sources.find((s) => s.table === p.source_table)?.label ??
                        p.source_table}
                    </strong>
                    <span className="text-slate-500">/ {p.doc_type}</span>
                    <Badge text={p.action} />
                    {!p.enabled && <Badge text="disabled" />}
                    {p.legal_hold && (
                      <span className="rounded bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-800">
                        Legal hold
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 text-slate-500">
                    Keep {years(p.retention_days)}, then {p.action}.
                    {p.notes ? ` ${p.notes}` : ""}
                    {p.legal_hold_reason ? ` Hold: ${p.legal_hold_reason}` : ""}
                  </p>
                  <p className="mt-1 flex flex-wrap gap-2">
                    <button
                      type="button" className={btnGhost}
                      onClick={() =>
                        call(
                          {
                            action: "update_policy", policyId: p.id,
                            enabled: !p.enabled,
                          },
                          `policy-${p.id}`
                        )
                      }
                    >
                      {p.enabled ? "Disable" : "Enable"}
                    </button>
                    <button
                      type="button" className={btnGhost}
                      onClick={() => {
                        const reason = p.legal_hold
                          ? undefined
                          : window.prompt("Legal hold reason:") ?? undefined;
                        if (!p.legal_hold && reason === undefined) return;
                        call(
                          {
                            action: "update_policy", policyId: p.id,
                            legalHold: !p.legal_hold,
                            legalHoldReason: p.legal_hold ? null : reason,
                          },
                          `policy-${p.id}`
                        );
                      }}
                    >
                      {p.legal_hold ? "Release hold" : "Legal hold"}
                    </button>
                    <button
                      type="button" className={btnGhost}
                      onClick={async () => {
                        if (!window.confirm("Delete this policy? Queued items stay.")) return;
                        setBusy(`policy-${p.id}`);
                        try {
                          const res = await fetch(
                            `/api/document-retention?policyId=${p.id}`,
                            { method: "DELETE" }
                          );
                          const data = await res.json().catch(() => ({}));
                          if (!res.ok) throw new Error(data.error || "Delete failed.");
                          await load();
                        } catch (e) {
                          setError((e as Error).message);
                        } finally {
                          setBusy("");
                        }
                      }}
                    >
                      Delete
                    </button>
                  </p>
                </li>
              ))}
            </ul>
          )}

          <div className="mt-5 rounded border border-slate-200 bg-slate-50 p-4">
            <h3 className="font-bold text-[#0a1f44]">New policy</h3>
            <label className={label} htmlFor="ret-source">Document source</label>
            <select
              id="ret-source" className={input} value={form.sourceTable}
              onChange={(e) => setForm({ ...form, sourceTable: e.target.value, docType: "*" })}
            >
              {sources.map((s) => (
                <option key={s.table} value={s.table}>{s.label}</option>
              ))}
            </select>
            <label className={label} htmlFor="ret-doctype">Document type</label>
            <input
              id="ret-doctype" className={input} value={form.docType}
              onChange={(e) => setForm({ ...form, docType: e.target.value })}
              placeholder="* for all types, or e.g. w9 / insurance"
              list="ret-doctypes"
            />
            <datalist id="ret-doctypes">
              {(sources.find((s) => s.table === form.sourceTable)?.knownDocTypes ?? [])
                .map((t) => <option key={t} value={t} />)}
              <option value="*" />
            </datalist>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={label} htmlFor="ret-days">Keep (days)</label>
                <input
                  id="ret-days" className={input} inputMode="numeric"
                  value={form.retentionDays}
                  onChange={(e) => setForm({ ...form, retentionDays: e.target.value })}
                />
              </div>
              <div>
                <label className={label} htmlFor="ret-action">Then</label>
                <select
                  id="ret-action" className={input} value={form.retentionAction}
                  onChange={(e) => setForm({ ...form, retentionAction: e.target.value })}
                >
                  <option value="review">Queue for review</option>
                  <option value="archive">Queue to archive</option>
                  <option value="delete">Queue to delete</option>
                </select>
              </div>
            </div>
            <label className={label} htmlFor="ret-notes">Notes</label>
            <input
              id="ret-notes" className={input} value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              placeholder="Why this retention period?"
            />
            <button
              type="button" className={`${btnPrimary} mt-4`}
              disabled={busy === "policy"} onClick={addPolicy}
            >
              Add policy
            </button>
            <p className="mt-3 text-xs text-slate-500">
              Guidance only, not legal advice: tax/signed records are
              commonly kept 7 years. Confirm periods with your accountant
              or counsel, and use legal hold whenever a claim, audit or
              investigation is possible.
            </p>
          </div>
        </section>

        <div className="space-y-6">
          <section className={card} aria-label="Audit log export">
            <h2 className="font-bold text-[#0a1f44]">Audit log export</h2>
            <p className="mt-1 text-sm text-slate-500">
              Download the audit trail for a date range (max 366 days,
              10,000 rows). The export itself is audit-logged.
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={label} htmlFor="export-from">From</label>
                <input
                  id="export-from" type="date" className={input}
                  value={exportRange.from}
                  onChange={(e) => setExportRange({ ...exportRange, from: e.target.value })}
                />
              </div>
              <div>
                <label className={label} htmlFor="export-to">To</label>
                <input
                  id="export-to" type="date" className={input}
                  value={exportRange.to}
                  onChange={(e) => setExportRange({ ...exportRange, to: e.target.value })}
                />
              </div>
            </div>
            <div className="mt-4 flex gap-3">
              <a
                className={btnPrimary}
                href={`/api/audit/export?format=csv&from=${exportRange.from}&to=${exportRange.to}`}
              >
                Download CSV
              </a>
              <a
                className={btnGhost}
                href={`/api/audit/export?format=json&from=${exportRange.from}&to=${exportRange.to}`}
              >
                Download JSON
              </a>
            </div>
          </section>

          <section className={card} aria-label="Retention queue">
            <h2 className="font-bold text-[#0a1f44]">
              Review queue{" "}
              <span className="text-sm font-normal text-slate-500">
                ({pending.length} awaiting action)
              </span>
            </h2>
            {queue.length === 0 ? (
              <Empty text="Queue is empty. Add policies, then Scan now." />
            ) : (
              <ul className="mt-3 divide-y divide-slate-100">
                {queue.map((item) => (
                  <li key={item.id} className="py-3 text-sm">
                    <p className="flex flex-wrap items-center gap-2">
                      <strong className="text-[#0a1f44]">
                        {item.title ?? item.source_id}
                      </strong>
                      <Badge text={item.status} />
                      <Badge text={item.action} />
                      {item.legal_hold && (
                        <span className="rounded bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-800">
                          Legal hold
                        </span>
                      )}
                    </p>
                    <p className="mt-0.5 text-slate-500">
                      {sources.find((s) => s.table === item.source_table)?.label ??
                        item.source_table}
                      {item.doc_type ? ` / ${item.doc_type}` : ""} · created{" "}
                      {fmtDate(item.document_created_at)}
                      {item.archive_path ? ` · archived to ${item.archive_path}` : ""}
                      {item.legal_hold_reason ? ` · hold: ${item.legal_hold_reason}` : ""}
                      {item.error ? ` · ${item.error}` : ""}
                    </p>
                    {["pending", "approved"].includes(item.status) && (
                      <p className="mt-2 flex flex-wrap gap-2">
                        {item.status === "pending" && !item.legal_hold && (
                          <button
                            type="button" className={btnGhost}
                            disabled={busy === `queue-${item.id}`}
                            onClick={() => queueAction(item, "approve")}
                          >
                            Approve
                          </button>
                        )}
                        {!item.legal_hold && (
                          <>
                            <button
                              type="button" className={btnGhost}
                              disabled={busy === `queue-${item.id}`}
                              onClick={() => queueAction(item, "archive")}
                            >
                              Archive
                            </button>
                            <button
                              type="button" className={btnGhost}
                              disabled={busy === `queue-${item.id}`}
                              onClick={() => queueAction(item, "delete")}
                            >
                              Delete
                            </button>
                            <button
                              type="button" className={btnGhost}
                              disabled={busy === `queue-${item.id}`}
                              onClick={() => queueAction(item, "skip")}
                            >
                              Skip (keep)
                            </button>
                          </>
                        )}
                        <button
                          type="button" className={btnGhost}
                          disabled={busy === `queue-${item.id}`}
                          onClick={() =>
                            queueAction(item, item.legal_hold ? "release_hold" : "hold")
                          }
                        >
                          {item.legal_hold ? "Release hold" : "Legal hold"}
                        </button>
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
