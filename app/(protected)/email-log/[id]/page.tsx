"use client";

// One Email Log entry: metadata + sandboxed preview of the stored
// (secret-scrubbed) body + admin re-send with inline confirmation.
// Data/actions go through /api/email-log/[id] (+ /resend), which
// verify platform/org admin server-side and scope by organization.

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import {
  supabase, btnPrimary, btnGhost, card, PageHeader, Badge,
} from "@/app/components/backoffice/shared";
import { EmailPreview } from "@/components/EmailPreview";
import { relatedHref, relatedLabel } from "@/lib/email/related-href";

type Row = {
  id: string;
  recipient: string;
  subject: string;
  template: string;
  status: "sent" | "failed" | "not_configured";
  provider_message_id: string | null;
  error: string | null;
  body_html: string | null;
  body_text: string | null;
  reply_to: string | null;
  sent_by_email: string | null;
  organization_id: string | null;
  created_at: string;
  related_type?: string | null;
  related_id?: string | null;
};

async function authHeaders(): Promise<Record<string, string>> {
  const { data: { session } } = await supabase.auth.getSession();
  return session?.access_token
    ? { Authorization: `Bearer ${session.access_token}` }
    : {};
}

export default function EmailLogDetailPage() {
  const params = useParams<{ id: string }>();
  const id = params?.id;
  const [row, setRow] = useState<Row | null>(null);
  const [canResend, setCanResend] = useState(false);
  const [redacted, setRedacted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [resending, setResending] = useState(false);
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/email-log/${id}`, {
        headers: await authHeaders(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error || `Failed to load this email (${res.status})`);
        return;
      }
      setError("");
      setRow(data.row);
      setCanResend(Boolean(data.canResend));
      setRedacted(Boolean(data.redacted));
    } catch {
      setError("Failed to load this email. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => { load(); }, [load]);

  async function resend() {
    if (!id || resending) return;
    setResending(true);
    setNotice("");
    try {
      const res = await fetch(`/api/email-log/${id}/resend`, {
        method: "POST",
        headers: await authHeaders(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setNotice(data?.error || `Re-send failed (${res.status})`);
        return;
      }
      setNotice(
        data.status === "sent"
          ? `Re-sent to ${row?.recipient}. A new entry was added to the Email Log.`
          : data.status === "not_configured"
            ? "Email is not configured in this environment, so nothing was delivered. The attempt was added to the Email Log."
            : "Re-send failed. The attempt was added to the Email Log with the error."
      );
    } catch {
      setNotice("Re-send failed. Check your connection and try again.");
    } finally {
      setResending(false);
      setConfirming(false);
    }
  }

  if (loading) {
    return <p className="p-8 text-slate-600 dark:text-slate-300" role="status">Loading email…</p>;
  }

  return (
    <div className="w-full min-w-0">
      <Link
        href="/email-log"
        className="mb-4 inline-flex min-h-11 items-center font-semibold text-emerald-800 underline dark:text-emerald-300"
      >
        ← Back to Email Log
      </Link>
      <PageHeader title="Email Preview" sub={row?.subject || undefined} />

      {error ? (
        <p role="alert" className="rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-100">
          {error}
        </p>
      ) : row ? (
        <div className="space-y-6">
          <section className={card} aria-labelledby="email-details-heading">
            <h2 id="email-details-heading" className="mb-4 text-lg font-bold text-[#0a1f44] dark:text-slate-100">
              Details
            </h2>
            <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[160px_1fr]">
              <dt className="font-semibold text-slate-600 dark:text-slate-300">Recipient</dt>
              <dd className="break-all">{row.recipient}</dd>
              <dt className="font-semibold text-slate-600 dark:text-slate-300">Subject</dt>
              <dd className="break-words">{row.subject || "(no subject)"}</dd>
              <dt className="font-semibold text-slate-600 dark:text-slate-300">Template</dt>
              <dd>{row.template}</dd>
              <dt className="font-semibold text-slate-600 dark:text-slate-300">Status</dt>
              <dd><Badge text={row.status} /></dd>
              {row.related_type && row.related_id && (
                <>
                  <dt className="font-semibold text-slate-600 dark:text-slate-300">Related record</dt>
                  <dd>
                    {relatedHref(row.related_type, row.related_id) ? (
                      <Link
                        href={relatedHref(row.related_type, row.related_id)!}
                        className="font-semibold capitalize text-emerald-800 underline dark:text-emerald-300"
                      >
                        Open {relatedLabel(row.related_type)}
                      </Link>
                    ) : (
                      <span className="capitalize">{relatedLabel(row.related_type)}</span>
                    )}
                  </dd>
                </>
              )}
              <dt className="font-semibold text-slate-600 dark:text-slate-300">When</dt>
              <dd>{new Date(row.created_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" })}</dd>
              {row.reply_to && (
                <>
                  <dt className="font-semibold text-slate-600 dark:text-slate-300">Reply to</dt>
                  <dd className="break-all">{row.reply_to}</dd>
                </>
              )}
              {row.sent_by_email && (
                <>
                  <dt className="font-semibold text-slate-600 dark:text-slate-300">Sent by</dt>
                  <dd className="break-all">{row.sent_by_email}</dd>
                </>
              )}
              {row.provider_message_id && (
                <>
                  <dt className="font-semibold text-slate-600 dark:text-slate-300">Resend message ID</dt>
                  <dd className="break-all">{row.provider_message_id}</dd>
                </>
              )}
              {row.error && (
                <>
                  <dt className="font-semibold text-slate-600 dark:text-slate-300">Error</dt>
                  <dd className="break-words text-red-700 dark:text-red-300">{row.error}</dd>
                </>
              )}
            </dl>

            <div className="mt-6 border-t border-slate-200 pt-4 dark:border-slate-700">
              {notice && (
                <p role="status" className="mb-3 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-100">
                  {notice}
                </p>
              )}
              {redacted ? (
                <p className="text-sm text-slate-600 dark:text-slate-300">
                  This email contained a secret (for example an invite link)
                  that was scrubbed from the log, so the stored copy cannot
                  be re-sent. Use the original flow instead — for invites,
                  Invitations → Resend issues a fresh link.
                </p>
              ) : !canResend ? (
                <p className="text-sm text-slate-600 dark:text-slate-300">
                  No stored body for this email, so it cannot be re-sent.
                </p>
              ) : confirming ? (
                <div>
                  <p className="mb-3 text-sm text-slate-700 dark:text-slate-200">
                    Re-send this email to <strong>{row.recipient}</strong>?
                    A new entry will be added to the Email Log.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button" onClick={resend} disabled={resending}
                      className={`${btnPrimary} min-h-11`}
                    >
                      {resending ? "Re-sending…" : "Yes, re-send"}
                    </button>
                    <button
                      type="button" onClick={() => setConfirming(false)} disabled={resending}
                      className={`${btnGhost} min-h-11`}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button" onClick={() => setConfirming(true)}
                  className={`${btnPrimary} min-h-11`}
                >
                  Re-send to {row.recipient}
                </button>
              )}
            </div>
          </section>

          <section className={card} aria-labelledby="email-rendered-heading">
            <h2 id="email-rendered-heading" className="mb-4 text-lg font-bold text-[#0a1f44] dark:text-slate-100">
              Rendered email
            </h2>
            <EmailPreview bodyHtml={row.body_html} bodyText={row.body_text} />
          </section>
        </div>
      ) : null}
    </div>
  );
}
