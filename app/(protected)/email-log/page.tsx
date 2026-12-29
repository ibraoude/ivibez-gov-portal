"use client";

// Email Log (System -> Email Log): every sendRenderedEmail attempt —
// sent, failed, not_configured — with search/filters/pagination and a
// per-email preview. Data comes from /api/email-log, which verifies
// platform/org admin server-side and scopes rows (migration 0011).
// Auth emails (confirm signup, password reset) are sent directly by
// Supabase Auth, so they never appear here — noted on the page.

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  supabase, input, btnPrimary, btnGhost, card, PageHeader, Badge, Empty,
} from "@/app/components/backoffice/shared";
import { relatedHref as emailRelatedHref } from "@/lib/email/related-href";

type Row = {
  id: string;
  recipient: string;
  subject: string;
  template: string;
  status: "sent" | "failed" | "not_configured";
  provider_message_id: string | null;
  error: string | null;
  sent_by_email: string | null;
  created_at: string;
  related_type?: string | null;
  related_id?: string | null;
};

const relatedHref = (row: Row) => emailRelatedHref(row.related_type, row.related_id);

const PAGE_SIZE = 25;
const fieldClass = `${input} min-h-11`;
const labelClass =
  "mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300";

function fmtWhen(v: string) {
  return new Date(v).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

async function authHeaders(): Promise<Record<string, string>> {
  const { data: { session } } = await supabase.auth.getSession();
  return session?.access_token
    ? { Authorization: `Bearer ${session.access_token}` }
    : {};
}

export default function EmailLogPage() {
  const [rows, setRows] = useState<Row[]>([]);
  const [total, setTotal] = useState(0);
  const [templates, setTemplates] = useState<string[]>([]);
  const [emailConfigured, setEmailConfigured] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [template, setTemplate] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(1);
  // Applied filters (so typing does not refetch on every keystroke).
  const [applied, setApplied] = useState({ q: "", status: "", template: "", from: "", to: "" });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: String(PAGE_SIZE),
      });
      if (applied.q) params.set("q", applied.q);
      if (applied.status) params.set("status", applied.status);
      if (applied.template) params.set("template", applied.template);
      if (applied.from) params.set("from", applied.from);
      if (applied.to) params.set("to", applied.to);
      const res = await fetch(`/api/email-log?${params}`, {
        headers: await authHeaders(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error || `Failed to load the Email Log (${res.status})`);
        setRows([]);
        setTotal(0);
        return;
      }
      setError("");
      setRows(data.rows ?? []);
      setTotal(data.total ?? 0);
      setTemplates(data.templates ?? []);
      setEmailConfigured(data.emailConfigured !== false);
    } catch {
      setError("Failed to load the Email Log. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }, [applied, page]);

  useEffect(() => { load(); }, [load]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  function applyFilters(e: React.FormEvent) {
    e.preventDefault();
    setPage(1);
    setApplied({ q: q.trim(), status, template, from, to });
  }

  function clearFilters() {
    setQ(""); setStatus(""); setTemplate(""); setFrom(""); setTo("");
    setPage(1);
    setApplied({ q: "", status: "", template: "", from: "", to: "" });
  }

  return (
    <div className="w-full min-w-0">
      <PageHeader
        title="Email Log"
        sub="Every notification email the platform tried to send — sent, failed, or not configured. Open one to preview exactly what was sent."
      />

      {!emailConfigured && (
        <p role="alert" className="mb-4 rounded border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
          Email is not configured in this environment: attempts are logged as{" "}
          <strong>not configured</strong> and nothing is delivered. Set{" "}
          <code>RESEND_API_KEY</code> in Vercel for this environment (tick
          Preview and/or Production), then redeploy.
        </p>
      )}

      <p className="mb-4 rounded border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
        Sign-up confirmation, password-reset and resend-verification
        emails are sent by this app (links scrubbed) and appear here.
        Only if email is not configured does the browser fall back to
        Supabase Auth mail, which does not appear here.
      </p>

      <form onSubmit={applyFilters} className={`${card} mb-6`} aria-label="Filter emails">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label htmlFor="email-log-q" className={labelClass}>Search recipient or subject</label>
            <input
              id="email-log-q" type="search" value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="name@example.com or subject words"
              className={fieldClass}
            />
          </div>
          <div>
            <label htmlFor="email-log-status" className={labelClass}>Status</label>
            <select id="email-log-status" value={status} onChange={(e) => setStatus(e.target.value)} className={fieldClass}>
              <option value="">All statuses</option>
              <option value="sent">Sent</option>
              <option value="failed">Failed</option>
              <option value="not_configured">Not configured</option>
            </select>
          </div>
          <div>
            <label htmlFor="email-log-template" className={labelClass}>Template</label>
            <select id="email-log-template" value={template} onChange={(e) => setTemplate(e.target.value)} className={fieldClass}>
              <option value="">All templates</option>
              {templates.map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="email-log-from" className={labelClass}>From date</label>
            <input id="email-log-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={fieldClass} />
          </div>
          <div>
            <label htmlFor="email-log-to" className={labelClass}>To date</label>
            <input id="email-log-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} className={fieldClass} />
          </div>
          <div className="flex items-end gap-2">
            <button type="submit" className={`${btnPrimary} min-h-11 flex-1 sm:flex-none`}>Apply filters</button>
            <button type="button" onClick={clearFilters} className={`${btnGhost} min-h-11 flex-1 sm:flex-none`}>Clear</button>
          </div>
        </div>
      </form>

      {error ? (
        <p role="alert" className="mb-4 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-100">
          {error}
        </p>
      ) : loading ? (
        <p className="p-8 text-slate-600 dark:text-slate-300" role="status">Loading emails…</p>
      ) : rows.length === 0 ? (
        <div className={card}>
          <Empty text="No emails match. Notification attempts will appear here once the platform sends (or tries to send) email." />
        </div>
      ) : (
        <>
          {/* Mobile: cards (no sideways scroll) */}
          <ul className="space-y-3 md:hidden">
            {rows.map((row) => (
              <li key={row.id} className={card}>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge text={row.status} />
                  <span className="text-xs text-slate-500 dark:text-slate-400">{fmtWhen(row.created_at)}</span>
                </div>
                <p className="mt-2 break-words font-semibold text-[#0a1f44] dark:text-slate-100">{row.subject || "(no subject)"}</p>
                <p className="break-all text-sm text-slate-600 dark:text-slate-300">{row.recipient}</p>
                <p className="text-sm text-slate-500 dark:text-slate-400">{row.template}</p>
                {relatedHref(row) && (
                  <Link href={relatedHref(row)!} className="text-sm font-semibold text-emerald-800 underline dark:text-emerald-300">
                    Open {row.related_type?.replaceAll("_", " ")}
                  </Link>
                )}
                {row.error && <p className="mt-1 break-words text-sm text-red-700 dark:text-red-300">{row.error}</p>}
                <Link
                  href={`/email-log/${row.id}`}
                  aria-label={`Preview email to ${row.recipient}: ${row.subject}`}
                  className="mt-2 inline-flex min-h-11 items-center font-bold text-emerald-800 underline dark:text-emerald-300"
                >
                  Preview
                </Link>
              </li>
            ))}
          </ul>

          {/* Desktop: table in a labelled scroll region */}
          <div
            tabIndex={0} role="region" aria-label="Email log table"
            className="hidden overflow-x-auto rounded-lg border border-slate-200 bg-white shadow-sm md:block dark:border-slate-700 dark:bg-slate-900"
          >
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Email Log</caption>
              <thead className="bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                <tr>
                  <th scope="col" className="p-3">When</th>
                  <th scope="col" className="p-3">Recipient</th>
                  <th scope="col" className="p-3">Template</th>
                  <th scope="col" className="p-3">Subject</th>
                  <th scope="col" className="p-3">Status</th>
                  <th scope="col" className="p-3"><span className="sr-only">Preview</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} className="border-t border-slate-200 dark:border-slate-700">
                    <td className="whitespace-nowrap p-3 text-slate-600 dark:text-slate-300">{fmtWhen(row.created_at)}</td>
                    <td className="break-all p-3">{row.recipient}</td>
                    <td className="p-3 text-slate-600 dark:text-slate-300">{row.template}</td>
                    <td className="p-3">
                      {row.subject || "(no subject)"}
                      {relatedHref(row) && (
                        <Link href={relatedHref(row)!} className="block text-xs font-semibold text-emerald-800 underline dark:text-emerald-300">
                          Open {row.related_type?.replaceAll("_", " ")}
                        </Link>
                      )}
                      {row.error && (
                        <span className="block break-words text-xs text-red-700 dark:text-red-300">{row.error}</span>
                      )}
                    </td>
                    <td className="p-3"><Badge text={row.status} /></td>
                    <td className="p-3">
                      <Link
                        href={`/email-log/${row.id}`}
                        aria-label={`Preview email to ${row.recipient}: ${row.subject}`}
                        className="inline-flex min-h-11 items-center px-2 font-bold text-emerald-800 underline dark:text-emerald-300"
                      >
                        Preview
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <nav aria-label="Email log pages" className="mt-6 flex flex-wrap items-center justify-between gap-3">
            <button
              type="button" disabled={page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className={`${btnGhost} min-h-11`}
            >
              Previous
            </button>
            <span className="text-sm text-slate-600 dark:text-slate-300" role="status">
              Page {page} of {totalPages} · {total} {total === 1 ? "email" : "emails"}
            </span>
            <button
              type="button" disabled={page >= totalPages || loading}
              onClick={() => setPage((p) => p + 1)}
              className={`${btnGhost} min-h-11`}
            >
              Next
            </button>
          </nav>
        </>
      )}
    </div>
  );
}
