"use client";

// Signed-link landing page (no login required), shared by every record
// type we email a secure link for: service requests, contracts, proposals,
// and client documents.
//
// Data:  GET  /api/access/<token>
//        -> { resourceType, recipientEmail, expiresAt, resource,
//             documents: [...], invoices: [...] }
//             Contract links also carry progress: { updates (client-
//             visible, with signed photo URLs), milestones, approved
//             scopeChanges } — rendered as the Progress section.
// Actions: POST /api/access/<token> { action, message?, note? }
//        -> request_update | request_cancel | contract_approve |
//           contract_decline | proposal_approve | proposal_decline
//
// The token is the credential — it is only ever sent to that one API route,
// never logged. Styling follows the public invoice page (Tailwind classes
// that globals.css remaps for dark mode; navy #0a1f44, green #15803d).

import { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";

type ResourceType =
  | "service_request"
  | "contract"
  | "proposal"
  | "client_document";

type AccessDocument = {
  id?: string;
  title?: string | null;
  doc_type?: string | null;
  file_url?: string | null;
  created_at?: string | null;
};

type AccessInvoice = {
  id?: string;
  invoice_number?: string | null;
  status?: string | null;
  balance_due_cents?: number | null;
  total_cents?: number | null;
  due_date?: string | null;
};

type ProgressPhoto = {
  id?: string;
  url?: string | null;
  caption?: string | null;
  created_at?: string | null;
};

type ProgressUpdate = {
  id?: string;
  summary?: string | null;
  percent_complete?: number | null;
  issues?: string | null;
  next_steps?: string | null;
  update_date?: string | null;
  created_at?: string | null;
  photos?: ProgressPhoto[];
};

type ProgressMilestone = {
  id?: string;
  title?: string | null;
  description?: string | null;
  due_date?: string | null;
  status?: string | null;
  sort_order?: number | null;
  completed_at?: string | null;
};

type ProgressScopeChange = {
  id?: string;
  title?: string | null;
  price_impact?: number | null;
  time_impact_days?: number | null;
  decided_at?: string | null;
};

type ContractProgress = {
  updates?: ProgressUpdate[];
  milestones?: ProgressMilestone[];
  scopeChanges?: ProgressScopeChange[];
};

type AccessPayload = {
  resourceType: ResourceType;
  recipientEmail?: string | null;
  expiresAt?: string | null;
  resource: Record<string, unknown>;
  documents?: AccessDocument[];
  invoices?: AccessInvoice[];
  progress?: ContractProgress;
};

type Action =
  | "request_update"
  | "request_cancel"
  | "contract_approve"
  | "contract_decline"
  | "proposal_approve"
  | "proposal_decline"
  | "message";

const RESOURCE_TYPES: ResourceType[] = [
  "service_request",
  "contract",
  "proposal",
  "client_document",
];

const TYPE_LABEL: Record<ResourceType, string> = {
  service_request: "Service request",
  contract: "Contract",
  proposal: "Proposal",
  client_document: "Document",
};

const TYPE_TITLE: Record<ResourceType, string> = {
  service_request: "Your service request",
  contract: "Your contract",
  proposal: "Your proposal",
  client_document: "Your document",
};

const SUCCESS_MESSAGE: Record<Action, string> = {
  request_update: "Your update was sent. We'll be in touch soon.",
  request_cancel: "Your request has been cancelled.",
  contract_approve: "Thank you — you approved this contract.",
  contract_decline: "You declined this contract. We'll be in touch.",
  proposal_approve: "Thank you — you approved this proposal.",
  proposal_decline: "You declined this proposal. We'll be in touch.",
  message: "Thank you — your message was sent to our team.",
};

/* ------------------------------------------------------------------ */
/* Small value helpers (resource shape varies by type)                 */
/* ------------------------------------------------------------------ */

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function firstStr(
  resource: Record<string, unknown>,
  keys: string[],
): string | null {
  for (const key of keys) {
    const value = str(resource[key]);
    if (value) return value;
  }
  return null;
}

function humanize(value: string): string {
  const text = value.replace(/[_-]+/g, " ").trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

function formatDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

function formatMoney(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(cents / 100);
}

function normalizeStatus(value: string | null): string {
  return (value ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
}

function statusBadgeClass(status: string): string {
  if (
    /approved|accepted|signed|completed|complete|paid|active|awarded/.test(
      status,
    )
  ) {
    return "border-green-200 bg-green-100 text-green-800";
  }
  if (/declined|rejected|cancelled|canceled|void|overdue|expired/.test(status)) {
    return "border-red-200 bg-red-100 text-red-800";
  }
  if (
    /pending|submitted|in_review|under_review|sent|awaiting|new|open|in_progress|partial/.test(
      status,
    )
  ) {
    return "border-amber-200 bg-amber-100 text-amber-800";
  }
  return "border-slate-200 bg-slate-100 text-slate-700";
}

function StatusBadge({ status }: { status: string | null }) {
  if (!status) return null;
  return (
    <span
      className={`inline-flex items-center rounded-full border px-3 py-1 text-sm font-semibold ${statusBadgeClass(
        normalizeStatus(status),
      )}`}
    >
      {humanize(status)}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Shared button / link styles (44px targets, visible focus)           */
/* ------------------------------------------------------------------ */

const focusRing =
  "focus-visible:ring-2 focus-visible:ring-[#15803d] focus-visible:ring-offset-2";
const primaryBtn = `inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[#15803d] px-5 py-3 text-base font-semibold text-white transition-colors hover:bg-[#166534] disabled:cursor-not-allowed disabled:opacity-60 ${focusRing}`;
const secondaryBtn = `inline-flex min-h-[44px] items-center justify-center rounded-xl border border-slate-300 bg-white px-5 py-3 text-base font-semibold text-slate-800 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60 ${focusRing}`;
const dangerBtn = `inline-flex min-h-[44px] items-center justify-center rounded-xl border border-red-300 bg-white px-5 py-3 text-base font-semibold text-red-700 transition-colors hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-60 ${focusRing}`;
const textLink = `inline-flex min-h-[44px] items-center font-semibold text-emerald-700 underline underline-offset-2 ${focusRing} rounded`;
const textareaClass =
  "w-full rounded-xl border border-slate-400 bg-white px-4 py-3 text-base text-slate-900 placeholder:text-slate-500 focus:border-[#15803d] focus:ring-2 focus:ring-[#15803d]/30";
const cardClass =
  "rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6";

function Header() {
  return (
    <header className="bg-[#0a1f44]">
      <div className="flex w-full items-center gap-3 px-4 py-4 sm:px-6">
        <span className="flex h-12 w-12 flex-none items-center justify-center rounded-xl bg-white p-1">
          <Image
            src="/logo.png"
            alt="iVIbeZ Solutions LLC logo"
            width={500}
            height={500}
            className="h-full w-full object-contain"
            priority
          />
        </span>
        <p className="min-w-0">
          <span className="block text-lg font-bold leading-tight text-white">
            iVIbeZ Solutions LLC
          </span>
          <span className="block text-sm text-white/80">
            Secure link — no account needed
          </span>
        </p>
      </div>
    </header>
  );
}

function ContactLine() {
  return (
    <p className="text-base text-slate-600">
      Need help? Call{" "}
      <a href="tel:+13024687119" className={textLink}>
        302-468-7119
      </a>{" "}
      or email{" "}
      <a href="mailto:Contact@ivibezsolutions.com" className={textLink}>
        Contact@ivibezsolutions.com
      </a>
      .
    </p>
  );
}

/* ------------------------------------------------------------------ */
/* Main client component                                               */
/* ------------------------------------------------------------------ */

export function AccessClient({ token }: { token: string }) {
  const [payload, setPayload] = useState<AccessPayload | null>(null);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [loadError, setLoadError] = useState<{
    status: number;
    message: string | null;
  }>({ status: 0, message: null });

  const [message, setMessage] = useState("");
  const [note, setNote] = useState("");
  const [busyAction, setBusyAction] = useState<Action | null>(null);
  const [feedback, setFeedback] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [payingInvoiceId, setPayingInvoiceId] = useState<string | null>(null);

  const feedbackRef = useRef<HTMLDivElement>(null);
  const confirmCancelRef = useRef<HTMLButtonElement>(null);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);

  const apiUrl = `/api/access/${encodeURIComponent(token)}`;

  const load = useCallback(
    async (silent = false): Promise<boolean> => {
      if (!silent) setLoadState("loading");
      try {
        const res = await fetch(apiUrl, {
          headers: { Accept: "application/json" },
          cache: "no-store",
        });
        const data = (await res.json().catch(() => null)) as
          | (Partial<AccessPayload> & { error?: unknown; message?: unknown })
          | null;
        if (
          !res.ok ||
          !data ||
          !RESOURCE_TYPES.includes(data.resourceType as ResourceType) ||
          !data.resource ||
          typeof data.resource !== "object"
        ) {
          if (!silent) {
            setLoadError({
              status: res.status,
              message: str(data?.error) ?? str(data?.message),
            });
            setLoadState("error");
          }
          return false;
        }
        setPayload({
          resourceType: data.resourceType as ResourceType,
          recipientEmail: data.recipientEmail ?? null,
          expiresAt: data.expiresAt ?? null,
          resource: data.resource,
          documents: Array.isArray(data.documents) ? data.documents : [],
          invoices: Array.isArray(data.invoices) ? data.invoices : [],
          progress:
            data.progress && typeof data.progress === "object"
              ? data.progress
              : undefined,
        });
        setLoadState("ready");
        return true;
      } catch {
        if (!silent) {
          setLoadError({ status: 0, message: null });
          setLoadState("error");
        }
        return false;
      }
    },
    [apiUrl],
  );

  useEffect(() => {
    void load();
  }, [load]);

  // Move focus into the cancel confirmation when it opens.
  useEffect(() => {
    if (confirmingCancel) confirmCancelRef.current?.focus();
  }, [confirmingCancel]);

  async function postAction(
    action: Action,
    body: { message?: string; note?: string } = {},
  ) {
    if (busyAction) return;
    setBusyAction(action);
    setFeedback(null);
    try {
      const res = await fetch(apiUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ action, ...body }),
      });
      const data = (await res.json().catch(() => null)) as {
        error?: unknown;
        message?: unknown;
        resource?: unknown;
      } | null;
      if (!res.ok) {
        throw new Error(
          str(data?.error) ??
            str(data?.message) ??
            "That didn't go through. Please try again, or contact us for help.",
        );
      }

      // Reflect the new state right away, then re-sync from the server.
      setPayload((prev) => {
        if (!prev) return prev;
        const serverResource =
          data?.resource && typeof data.resource === "object"
            ? (data.resource as Record<string, unknown>)
            : null;
        const optimisticStatus =
          action === "request_cancel"
            ? "cancelled"
            : action.endsWith("_approve")
              ? "approved"
              : action.endsWith("_decline")
                ? "declined"
                : null;
        return {
          ...prev,
          resource: {
            ...prev.resource,
            ...(serverResource ?? {}),
            ...(optimisticStatus && !serverResource?.status
              ? { status: optimisticStatus }
              : {}),
          },
        };
      });
      if (action === "request_update" || action === "message") setMessage("");
      if (action.endsWith("_approve") || action.endsWith("_decline")) {
        setNote("");
      }
      setConfirmingCancel(false);
      setFeedback({
        kind: "success",
        text: str(data?.message) ?? SUCCESS_MESSAGE[action],
      });
      void load(true);
    } catch (error) {
      setFeedback({
        kind: "error",
        text:
          error instanceof Error
            ? error.message
            : "That didn't go through. Please try again, or contact us for help.",
      });
    } finally {
      setBusyAction(null);
      // Buttons may disappear after an action (approve/cancel), so land
      // keyboard and screen-reader users on the result message.
      requestAnimationFrame(() => feedbackRef.current?.focus());
    }
  }

  async function payInvoice(invoiceId: string) {
    if (payingInvoiceId) return;
    setPayingInvoiceId(invoiceId);
    setFeedback(null);
    try {
      const res = await fetch(`/api/invoices/${encodeURIComponent(invoiceId)}/checkout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accessToken: token }),
      });
      const data = (await res.json().catch(() => null)) as { url?: unknown; error?: unknown } | null;
      if (!res.ok || typeof data?.url !== "string") {
        throw new Error(str(data?.error) ?? "Could not start payment. Please use the link in your invoice email.");
      }
      window.location.href = data.url;
    } catch (error) {
      setFeedback({ kind: "error", text: error instanceof Error ? error.message : "Could not start payment." });
      setPayingInvoiceId(null);
    }
  }

  /* ------------------------------ Shell ------------------------------ */

  return (
    <div className="min-h-screen">
      <Header />
      <main className="w-full px-4 py-6 sm:px-6 sm:py-10">
        {/* Live regions stay mounted so announcements are reliable. */}
        <div
          ref={feedbackRef}
          tabIndex={-1}
          aria-live="polite"
          className="outline-none"
        >
          {feedback?.kind === "success" && (
            <p className="mb-4 rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-base font-medium text-green-800">
              {feedback.text}
            </p>
          )}
        </div>
        <div aria-live="assertive">
          {feedback?.kind === "error" && (
            <p className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-base font-medium text-red-800">
              {feedback.text}
            </p>
          )}
        </div>

        {loadState === "loading" && (
          <div className={cardClass} role="status" aria-live="polite">
            <p className="flex items-center gap-3 text-base text-slate-600">
              <span
                aria-hidden="true"
                className="h-6 w-6 flex-none animate-spin rounded-full border-[3px] border-slate-300 border-t-[#15803d]"
              />
              Loading your secure link…
            </p>
          </div>
        )}

        {loadState === "error" && (
          <section className={cardClass} aria-labelledby="access-error-title">
            <h1
              id="access-error-title"
              className="text-2xl font-bold text-[#0a1f44]"
            >
              {loadError.status === 410 ||
              /expired/i.test(loadError.message ?? "")
                ? "This link has expired"
                : loadError.status === 404 ||
                    loadError.status === 400 ||
                    loadError.status === 401 ||
                    loadError.status === 403
                  ? "This link isn't valid"
                  : "We couldn't load this link"}
            </h1>
            <p className="mt-3 text-base text-slate-600">
              {loadError.message ??
                (loadError.status === 0
                  ? "Something went wrong reaching our server. Check your connection and try again."
                  : "The link may have expired or been replaced. Check the most recent email from us for a fresh link, or contact us and we'll send a new one.")}
            </p>
            <div className="mt-5">
              <ContactLine />
            </div>
            <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
              {loadError.status !== 404 && loadError.status !== 410 && (
                <button
                  type="button"
                  className={primaryBtn}
                  onClick={() => void load()}
                >
                  Try again
                </button>
              )}
              <Link href="/login" className={secondaryBtn}>
                Log in instead
              </Link>
            </div>
          </section>
        )}

        {loadState === "ready" && payload && (
          <AccessDetails
            payload={payload}
            message={message}
            setMessage={setMessage}
            note={note}
            setNote={setNote}
            busyAction={busyAction}
            postAction={postAction}
            confirmingCancel={confirmingCancel}
            setConfirmingCancel={setConfirmingCancel}
            confirmCancelRef={confirmCancelRef}
            cancelButtonRef={cancelButtonRef}
            payingInvoiceId={payingInvoiceId}
            onPayInvoice={payInvoice}
          />
        )}
      </main>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Contract progress (signed link, migration 0025)                     */
/* ------------------------------------------------------------------ */

function formatSignedMoney(dollars: number): string {
  const formatted = formatMoney(Math.round(Math.abs(dollars) * 100));
  return dollars > 0 ? `+${formatted}` : dollars < 0 ? `-${formatted}` : formatted;
}

function formatSignedDays(days: number): string {
  if (days === 0) return "No schedule change";
  const sign = days > 0 ? "+" : "";
  return `${sign}${days} day${Math.abs(days) === 1 ? "" : "s"}`;
}

function ProgressSection({
  progress,
  progressPercentage,
}: {
  progress: ContractProgress;
  progressPercentage: number | null;
}) {
  const updates = Array.isArray(progress.updates) ? progress.updates : [];
  const milestones = Array.isArray(progress.milestones)
    ? progress.milestones
    : [];
  const scopeChanges = Array.isArray(progress.scopeChanges)
    ? progress.scopeChanges
    : [];
  const pct =
    progressPercentage === null
      ? null
      : Math.min(100, Math.max(0, Math.round(progressPercentage)));

  return (
    <section
      className={`${cardClass} mt-4`}
      aria-labelledby="progress-title"
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id="progress-title" className="text-xl font-bold text-[#0a1f44]">
          Progress
        </h2>
        {pct !== null && (
          <span className="text-base font-semibold text-green-700">
            {pct}% complete
          </span>
        )}
      </div>

      {pct !== null && (
        <div
          className="mt-3 h-3 overflow-hidden rounded-full bg-slate-100"
          role="progressbar"
          aria-label="Contract progress"
          aria-valuenow={pct}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className="h-full rounded-full bg-[#15803d]"
            style={{ width: `${pct}%` }}
          />
        </div>
      )}

      {updates.length === 0 &&
        milestones.length === 0 &&
        scopeChanges.length === 0 && (
          <p className="mt-3 text-base text-slate-600">
            No progress updates have been shared yet. Check back soon — new
            updates will appear here.
          </p>
        )}

      {updates.length > 0 && (
        <>
          <h3 className="mt-6 text-base font-bold text-[#0a1f44]">
            Updates
          </h3>
          <ul className="mt-2 divide-y divide-slate-200">
            {updates.map((update, index) => {
              const date = formatDate(update.update_date ?? update.created_at);
              const updatePct = num(update.percent_complete);
              const photos = (Array.isArray(update.photos)
                ? update.photos
                : []
              ).filter((photo) => str(photo.url));
              return (
                <li key={update.id ?? `update-${index}`} className="py-4">
                  <div className="flex flex-wrap items-center gap-3">
                    {date && (
                      <p className="text-base font-semibold text-slate-800">
                        {date}
                      </p>
                    )}
                    {updatePct !== null && (
                      <span className="inline-flex items-center rounded-full border border-green-200 bg-green-100 px-3 py-1 text-sm font-semibold text-green-800">
                        {Math.min(100, Math.max(0, Math.round(updatePct)))}%
                        complete
                      </span>
                    )}
                  </div>
                  {str(update.summary) && (
                    <p className="mt-2 whitespace-pre-wrap text-base text-slate-700">
                      {update.summary}
                    </p>
                  )}
                  {str(update.issues) && (
                    <p className="mt-2 text-base text-slate-600">
                      <strong className="text-slate-800">Issues: </strong>
                      {update.issues}
                    </p>
                  )}
                  {str(update.next_steps) && (
                    <p className="mt-2 text-base text-slate-600">
                      <strong className="text-slate-800">Next steps: </strong>
                      {update.next_steps}
                    </p>
                  )}
                  {photos.length > 0 && (
                    <ul className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
                      {photos.map((photo, photoIndex) => (
                        <li key={photo.id ?? `photo-${photoIndex}`}>
                          <a
                            href={photo.url as string}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={`block rounded-xl ${focusRing}`}
                            aria-label={`View progress photo${str(photo.caption) ? `: ${photo.caption}` : ""} (opens in a new tab)`}
                          >
                            {/* Signed storage URL — plain img, host varies. */}
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={photo.url as string}
                              alt={str(photo.caption) ?? "Contract progress photo"}
                              loading="lazy"
                              className="aspect-[4/3] w-full rounded-xl border border-slate-200 object-cover"
                            />
                          </a>
                          {str(photo.caption) && (
                            <p className="mt-1 text-sm text-slate-500">
                              {photo.caption}
                            </p>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}

      {milestones.length > 0 && (
        <>
          <h3 className="mt-6 text-base font-bold text-[#0a1f44]">
            Milestones
          </h3>
          <ul className="mt-2 space-y-2">
            {milestones.map((milestone, index) => {
              const statusNorm = normalizeStatus(str(milestone.status));
              const done =
                statusNorm === "done" ||
                statusNorm === "completed" ||
                statusNorm === "complete" ||
                Boolean(str(milestone.completed_at));
              const due = formatDate(milestone.due_date);
              const completed = formatDate(milestone.completed_at);
              return (
                <li
                  key={milestone.id ?? `milestone-${index}`}
                  className="flex items-start gap-3 rounded-xl border border-slate-200 p-3"
                >
                  <span
                    aria-hidden="true"
                    className={`mt-0.5 flex h-6 w-6 flex-none items-center justify-center rounded-md border text-sm font-bold ${
                      done
                        ? "border-[#15803d] bg-[#15803d] text-white"
                        : "border-slate-400 bg-white text-transparent"
                    }`}
                  >
                    ✓
                  </span>
                  <div className="min-w-0 flex-1">
                    <p
                      className={`break-words text-base font-semibold ${
                        done ? "text-slate-500 line-through" : "text-slate-800"
                      }`}
                    >
                      {str(milestone.title) ?? `Milestone ${index + 1}`}
                      <span className="sr-only">
                        {done ? " (completed)" : " (not completed)"}
                      </span>
                    </p>
                    {str(milestone.description) && (
                      <p className="mt-0.5 text-base text-slate-600">
                        {milestone.description}
                      </p>
                    )}
                    <p className="mt-0.5 text-sm text-slate-500">
                      {[
                        str(milestone.status)
                          ? humanize(milestone.status as string)
                          : null,
                        due ? `Due ${due}` : null,
                        completed ? `Completed ${completed}` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {scopeChanges.length > 0 && (
        <>
          <h3 className="mt-6 text-base font-bold text-[#0a1f44]">
            Approved changes
          </h3>
          <ul className="mt-2 divide-y divide-slate-200">
            {scopeChanges.map((change, index) => {
              const price = num(change.price_impact);
              const days = num(change.time_impact_days);
              const decided = formatDate(change.decided_at);
              return (
                <li key={change.id ?? `scope-${index}`} className="py-3">
                  <p className="break-words text-base font-semibold text-slate-800">
                    {str(change.title) ?? `Approved change ${index + 1}`}
                  </p>
                  <p className="mt-0.5 text-base text-slate-600">
                    {[
                      price !== null
                        ? `Price impact ${formatSignedMoney(price)}`
                        : null,
                      days !== null
                        ? `Schedule impact ${formatSignedDays(days)}`
                        : null,
                      decided ? `Approved ${decided}` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Record details + actions                                            */
/* ------------------------------------------------------------------ */

function AccessDetails({
  payload,
  message,
  setMessage,
  note,
  setNote,
  busyAction,
  postAction,
  confirmingCancel,
  setConfirmingCancel,
  confirmCancelRef,
  cancelButtonRef,
  onPayInvoice,
  payingInvoiceId,
}: {
  payload: AccessPayload;
  onPayInvoice: (invoiceId: string) => Promise<void>;
  payingInvoiceId: string | null;
  message: string;
  setMessage: (value: string) => void;
  note: string;
  setNote: (value: string) => void;
  busyAction: Action | null;
  postAction: (
    action: Action,
    body?: { message?: string; note?: string },
  ) => Promise<void>;
  confirmingCancel: boolean;
  setConfirmingCancel: (value: boolean) => void;
  confirmCancelRef: React.RefObject<HTMLButtonElement | null>;
  cancelButtonRef: React.RefObject<HTMLButtonElement | null>;
}) {
  const { resourceType, recipientEmail, expiresAt, resource } = payload;
  const documents = payload.documents ?? [];
  const invoices = payload.invoices ?? [];

  const status = firstStr(resource, ["status", "admin_status"]);
  const statusNorm = normalizeStatus(status);
  const resourceTitle = firstStr(resource, ["title", "name"]);
  const description = firstStr(resource, [
    "description",
    "contract_description",
    "scope_of_work",
    "scope",
    "details",
  ]);
  const reference = firstStr(resource, [
    "tracking_id",
    "contract_number",
    "proposal_number",
    "reference_number",
    "reference",
  ]);

  // Whitelisted detail rows only — never dump unknown/internal fields.
  const amountCents =
    num(resource.total_cents) ?? num(resource.amount_cents);
  // Never final_amount: the contract amount is not client-link data.
  const amountDollars =
    amountCents === null
      ? (num(resource.amount) ??
        num(resource.total_amount) ??
        num(resource.value) ??
        num(resource.price))
      : null;
  const periodStart = formatDate(
    firstStr(resource, ["period_start", "start_date"]),
  );
  const periodEnd = formatDate(firstStr(resource, ["period_end", "end_date"]));
  const detailRows: Array<[string, string]> = [];
  const addRow = (label: string, value: string | null) => {
    if (value) detailRows.push([label, value]);
  };
  addRow("Reference", reference);
  addRow(
    "Service",
    (() => {
      const service = firstStr(resource, [
        "service_type",
        "category",
        "gov_type",
      ]);
      return service ? humanize(service) : null;
    })(),
  );
  addRow(
    "Location",
    firstStr(resource, ["location", "service_address", "address"]),
  );
  if (resourceType === "client_document") {
    const docType = firstStr(resource, ["doc_type", "document_type"]);
    addRow("Document type", docType ? humanize(docType) : null);
  }
  if (amountCents !== null) addRow("Amount", formatMoney(amountCents));
  else if (amountDollars !== null) {
    addRow("Amount", formatMoney(Math.round(amountDollars * 100)));
  }
  addRow(
    "Period",
    periodStart && periodEnd
      ? `${periodStart} – ${periodEnd}`
      : (periodStart ??
        periodEnd ??
        firstStr(resource, ["period_of_performance"])),
  );
  addRow("Submitted", formatDate(firstStr(resource, ["created_at"])));
  addRow("Last updated", formatDate(firstStr(resource, ["updated_at"])));
  addRow("Due date", formatDate(firstStr(resource, ["due_date"])));
  addRow(
    "Valid until",
    formatDate(
      firstStr(resource, ["valid_until", "expiry_date", "expires_at"]),
    ),
  );
  addRow("Link expires", formatDate(expiresAt));

  const isCancelled = /cancelled|canceled/.test(statusNorm);
  const decided: "approved" | "declined" | null =
    /approved|accepted|signed/.test(statusNorm) ||
    firstStr(resource, [
      "approved_at",
      "client_approved_at",
      "accepted_at",
      "owner_approved_at",
    ])
      ? "approved"
      : /declined|rejected/.test(statusNorm) ||
          firstStr(resource, ["declined_at", "client_declined_at"])
        ? "declined"
        : null;
  const decidedDate = formatDate(
    decided === "approved"
      ? firstStr(resource, [
          "approved_at",
          "client_approved_at",
          "accepted_at",
          "owner_approved_at",
        ])
      : decided === "declined"
        ? firstStr(resource, ["declined_at", "client_declined_at"])
        : null,
  );

  const documentFileUrl =
    firstStr(resource, ["file_url", "document_url", "url"]) ??
    documents.find((doc) => str(doc.file_url))?.file_url ??
    null;

  const busy = busyAction !== null;

  return (
    <>
      {/* Title, status, details */}
      <section className={cardClass} aria-labelledby="access-title">
        <p className="text-sm font-semibold uppercase tracking-wide text-slate-500">
          {TYPE_LABEL[resourceType]}
          {reference ? ` · ${reference}` : ""}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1
            id="access-title"
            className="text-2xl font-bold text-[#0a1f44] sm:text-3xl"
          >
            {TYPE_TITLE[resourceType]}
          </h1>
          <StatusBadge status={status} />
        </div>
        {resourceTitle && (
          <p className="mt-2 text-lg font-semibold text-slate-800">
            {resourceTitle}
          </p>
        )}
        {description && (
          <p className="mt-3 whitespace-pre-wrap text-base text-slate-600">
            {description}
          </p>
        )}
        {detailRows.length > 0 && (
          <dl className="mt-5 grid grid-cols-1 gap-x-6 gap-y-3 border-t border-slate-200 pt-5 sm:grid-cols-2">
            {detailRows.map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="text-sm font-semibold text-slate-500">
                  {label}
                </dt>
                <dd className="mt-0.5 break-words text-base text-slate-800">
                  {value}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </section>

      {/* Contract progress (client-visible updates/milestones/changes) */}
      {payload.progress && (
        <ProgressSection
          progress={payload.progress}
          progressPercentage={num(resource.progress_percentage)}
        />
      )}

      {/* Client document: primary view action */}
      {resourceType === "client_document" && (
        <section className={`${cardClass} mt-4`} aria-label="Document">
          {documentFileUrl ? (
            <a
              href={documentFileUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={`${primaryBtn} w-full sm:w-auto`}
              aria-label={`View document${resourceTitle ? ` ${resourceTitle}` : ""} (opens in a new tab)`}
            >
              View document
            </a>
          ) : (
            <>
              <p className="text-base text-slate-600">
                This document isn&apos;t available to open from this link
                right now.
              </p>
              <div className="mt-3">
                <ContactLine />
              </div>
            </>
          )}
        </section>
      )}

      {/* Service request actions */}
      {resourceType === "service_request" && (
        <section
          className={`${cardClass} mt-4`}
          aria-labelledby="request-actions-title"
        >
          <h2
            id="request-actions-title"
            className="text-xl font-bold text-[#0a1f44]"
          >
            {isCancelled ? "This request was cancelled" : "Send us an update"}
          </h2>
          {isCancelled ? (
            <p className="mt-2 text-base text-slate-600">
              No further action is needed. If you still need service, contact
              us or submit a new request.
            </p>
          ) : (
            <>
              <form
                className="mt-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  const trimmed = message.trim();
                  if (trimmed) {
                    void postAction("request_update", { message: trimmed });
                  }
                }}
              >
                <label
                  htmlFor="access-message"
                  className="block text-base font-semibold text-slate-800"
                >
                  Message
                </label>
                <p
                  id="access-message-hint"
                  className="mt-1 text-sm text-slate-500"
                >
                  Tell us what changed, add details, or ask a question about
                  this request.
                </p>
                <textarea
                  id="access-message"
                  aria-describedby="access-message-hint"
                  className={`${textareaClass} mt-2`}
                  rows={4}
                  maxLength={4000}
                  value={message}
                  onChange={(event) => setMessage(event.target.value)}
                  placeholder="Write your update…"
                  disabled={busy}
                />
                <button
                  type="submit"
                  className={`${primaryBtn} mt-3 w-full sm:w-auto`}
                  disabled={busy || !message.trim()}
                >
                  {busyAction === "request_update"
                    ? "Sending…"
                    : "Send update"}
                </button>
              </form>

              {statusNorm === "pending" && (
                <div className="mt-6 border-t border-slate-200 pt-5">
                  {!confirmingCancel ? (
                    <button
                      ref={cancelButtonRef}
                      type="button"
                      className={`${dangerBtn} w-full sm:w-auto`}
                      disabled={busy}
                      onClick={() => setConfirmingCancel(true)}
                    >
                      Cancel request
                    </button>
                  ) : (
                    <div
                      role="group"
                      aria-labelledby="cancel-confirm-title"
                      className="rounded-xl border border-red-200 bg-red-50 p-4"
                      onKeyDown={(event) => {
                        if (event.key === "Escape") {
                          setConfirmingCancel(false);
                          cancelButtonRef.current?.focus();
                        }
                      }}
                    >
                      <p
                        id="cancel-confirm-title"
                        className="text-base font-semibold text-red-800"
                      >
                        Cancel this request?
                      </p>
                      <p className="mt-1 text-base text-red-800">
                        We&apos;ll stop working on it. You can always submit a
                        new request later.
                      </p>
                      <div className="mt-4 flex flex-col gap-3 sm:flex-row">
                        <button
                          ref={confirmCancelRef}
                          type="button"
                          className={`${dangerBtn} w-full sm:w-auto`}
                          disabled={busy}
                          onClick={() => void postAction("request_cancel")}
                        >
                          {busyAction === "request_cancel"
                            ? "Cancelling…"
                            : "Yes, cancel request"}
                        </button>
                        <button
                          type="button"
                          className={`${secondaryBtn} w-full sm:w-auto`}
                          disabled={busy}
                          onClick={() => {
                            setConfirmingCancel(false);
                            cancelButtonRef.current?.focus();
                          }}
                        >
                          Keep request
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </section>
      )}

      {/* Contract / proposal decision */}
      {(resourceType === "contract" || resourceType === "proposal") && (
        <section
          className={`${cardClass} mt-4`}
          aria-labelledby="decision-title"
        >
          <h2
            id="decision-title"
            className="text-xl font-bold text-[#0a1f44]"
          >
            Your decision
          </h2>
          {decided ? (
            <p
              className={`mt-3 rounded-xl border px-4 py-3 text-base font-medium ${
                decided === "approved"
                  ? "border-green-200 bg-green-50 text-green-800"
                  : "border-red-200 bg-red-50 text-red-800"
              }`}
            >
              You {decided} this {TYPE_LABEL[resourceType].toLowerCase()}
              {decidedDate ? ` on ${decidedDate}` : ""}. No further action is
              needed — contact us if anything changes.
            </p>
          ) : (
            <>
              <p className="mt-2 text-base text-slate-600">
                Review the details and documents on this page, then approve or
                decline. You can add an optional note with your response.
              </p>
              <label
                htmlFor="access-note"
                className="mt-4 block text-base font-semibold text-slate-800"
              >
                Note <span className="font-normal text-slate-500">(optional)</span>
              </label>
              <textarea
                id="access-note"
                className={`${textareaClass} mt-2`}
                rows={3}
                maxLength={4000}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="Anything you'd like us to know…"
                disabled={busy}
              />
              <div className="mt-4 flex flex-col gap-3 sm:flex-row">
                <button
                  type="button"
                  className={`${primaryBtn} w-full sm:w-auto`}
                  disabled={busy}
                  onClick={() =>
                    void postAction(
                      resourceType === "contract"
                        ? "contract_approve"
                        : "proposal_approve",
                      { note: note.trim() || undefined },
                    )
                  }
                >
                  {busyAction?.endsWith("_approve")
                    ? "Approving…"
                    : `Approve ${TYPE_LABEL[resourceType].toLowerCase()}`}
                </button>
                <button
                  type="button"
                  className={`${dangerBtn} w-full sm:w-auto`}
                  disabled={busy}
                  onClick={() =>
                    void postAction(
                      resourceType === "contract"
                        ? "contract_decline"
                        : "proposal_decline",
                      { note: note.trim() || undefined },
                    )
                  }
                >
                  {busyAction?.endsWith("_decline")
                    ? "Declining…"
                    : `Decline ${TYPE_LABEL[resourceType].toLowerCase()}`}
                </button>
              </div>
            </>
          )}
        </section>
      )}

      {/* Documents */}
      {documents.length > 0 && (
        <section
          className={`${cardClass} mt-4`}
          aria-labelledby="documents-title"
        >
          <h2
            id="documents-title"
            className="text-xl font-bold text-[#0a1f44]"
          >
            Documents
          </h2>
          <ul className="mt-3 divide-y divide-slate-200">
            {documents.map((doc, index) => {
              const title = str(doc.title) ?? `Document ${index + 1}`;
              const meta = [
                doc.doc_type ? humanize(doc.doc_type) : null,
                formatDate(doc.created_at),
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <li
                  key={doc.id ?? `${title}-${index}`}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div className="min-w-0">
                    <p className="break-words text-base font-semibold text-slate-800">
                      {title}
                    </p>
                    {meta && (
                      <p className="mt-0.5 text-sm text-slate-500">{meta}</p>
                    )}
                  </div>
                  {str(doc.file_url) ? (
                    <a
                      href={doc.file_url as string}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={`${secondaryBtn} flex-none`}
                      aria-label={`View ${title} (opens in a new tab)`}
                    >
                      View
                    </a>
                  ) : (
                    <span className="text-sm text-slate-500">
                      Link unavailable
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* Invoices (pay through the invoice email link / account) */}
      {invoices.length > 0 && (
        <section
          className={`${cardClass} mt-4`}
          aria-labelledby="invoices-title"
        >
          <h2
            id="invoices-title"
            className="text-xl font-bold text-[#0a1f44]"
          >
            Invoices
          </h2>
          <ul className="mt-3 divide-y divide-slate-200">
            {invoices.map((invoice, index) => {
              const balance = num(invoice.balance_due_cents);
              const total = num(invoice.total_cents);
              const due = formatDate(invoice.due_date);
              return (
                <li
                  key={invoice.id ?? `invoice-${index}`}
                  className="py-3"
                >
                  <div className="flex flex-wrap items-center gap-3">
                    <p className="text-base font-semibold text-slate-800">
                      {str(invoice.invoice_number) ?? "Invoice"}
                    </p>
                    <StatusBadge status={str(invoice.status)} />
                  </div>
                  <p className="mt-1 text-base text-slate-600">
                    {total !== null && <>Total {formatMoney(total)}</>}
                    {total !== null && balance !== null && " · "}
                    {balance !== null && (
                      <>
                        Balance due{" "}
                        <strong className="text-slate-800">
                          {formatMoney(balance)}
                        </strong>
                      </>
                    )}
                    {due && <> · Due {due}</>}
                  </p>
                  {invoice.id && balance !== null && balance > 0 &&
                    !/paid|void/.test(normalizeStatus(str(invoice.status))) && (
                    <button type="button" className={`${primaryBtn} mt-3 w-full sm:w-auto`}
                      disabled={payingInvoiceId !== null}
                      onClick={() => void onPayInvoice(invoice.id as string)}>
                      {payingInvoiceId === invoice.id ? "Opening secure payment…" : `Pay ${formatMoney(balance)}`}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="mt-3 text-base text-slate-600">
            Pay securely from this page, use the payment link in your invoice
            email, or{" "}
            <Link href="/login" className={textLink}>
              log in to your account
            </Link>
            . Questions about a balance? Contact us and reference the invoice
            number.
          </p>
        </section>
      )}

      {/* Message staff about any record (parity with service requests) */}
      {resourceType !== "service_request" && (
        <section className={`${cardClass} mt-4`} aria-labelledby="access-message-title">
          <h2 id="access-message-title" className="text-xl font-bold text-[#0a1f44]">
            Message our team
          </h2>
          <form className="mt-4" onSubmit={(event) => {
            event.preventDefault();
            const trimmed = message.trim();
            if (trimmed) void postAction("message", { message: trimmed });
          }}>
            <label htmlFor="access-generic-message" className="block text-base font-semibold text-slate-800">
              Message
            </label>
            <textarea id="access-generic-message" className={`${textareaClass} mt-2`}
              rows={4} maxLength={2000} value={message}
              onChange={(event) => setMessage(event.target.value)}
              placeholder="Ask a question or send an update about this record…"
              disabled={busy} />
            <button type="submit" className={`${primaryBtn} mt-3 w-full sm:w-auto`}
              disabled={busy || !message.trim()}>
              {busyAction === "message" ? "Sending…" : "Send message"}
            </button>
          </form>
        </section>
      )}

      {/* Footer: account claim note */}
      <footer className="mt-6 rounded-2xl border border-slate-200 bg-slate-50 p-5 sm:p-6">
        <p className="text-base text-slate-600">
          No account needed.{" "}
          {recipientEmail ? (
            <>
              If you sign up with{" "}
              <strong className="break-all text-slate-800">
                {recipientEmail}
              </strong>
              , these records will appear in your account.
            </>
          ) : (
            <>
              If you sign up with the email this link was sent to, these
              records will appear in your account.
            </>
          )}
        </p>
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
          <Link href="/signup" className={`${secondaryBtn} w-full sm:w-auto`}>
            Create account
          </Link>
          <Link href="/login" className={`${secondaryBtn} w-full sm:w-auto`}>
            Log in
          </Link>
        </div>
        <div className="mt-4">
          <ContactLine />
        </div>
      </footer>
    </>
  );
}
