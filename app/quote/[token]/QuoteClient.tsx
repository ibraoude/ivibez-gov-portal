"use client";

// Signed-link quote page (no login required): the client reviews the
// quote amount/scope and approves or declines, with an optional note.
//
// Data:    GET  /api/quote/<token> -> { quote, expiresAt } with ONLY
//          client-safe fields (number, title, scope, amount,
//          valid_until, status, client_name) — no contractor cost,
//          contract amount or profit ever reaches this page.
// Actions: POST /api/quote/<token> { action: "approve"|"decline", note? }
//
// The token is the credential — it is only ever sent to that one API
// route, never logged. Branding: navy #0a1f44 / green #15803d (white
// text on the green = WCAG AA), 44px touch targets, aria-live status.

import { useCallback, useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { QuotePreviewModal } from "@/app/components/quotes/QuotePreviewModal";

type Quote = {
  quote_number?: string | null;
  title?: string | null;
  scope?: string | null;
  amount?: number | null;
  valid_until?: string | null;
  status?: string | null;
  client_name?: string | null;
};

const money = (v: number | null | undefined) =>
  v == null || !Number.isFinite(Number(v))
    ? "—"
    : Number(v).toLocaleString("en-US", { style: "currency", currency: "USD" });

const dateLabel = (v: string | null | undefined) => {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime())
    ? null
    : d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
};

const STATUS_LABEL: Record<string, string> = {
  draft: "Draft",
  sent: "Awaiting your decision",
  approved: "Approved",
  declined: "Declined",
  expired: "Expired",
  converted: "Approved",
};

export function QuoteClient({ token }: { token: string }) {
  const [quote, setQuote] = useState<Quote | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState<"approve" | "decline" | null>(null);
  const [actionError, setActionError] = useState("");
  const [doneMessage, setDoneMessage] = useState("");
  const [preview, setPreview] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const res = await fetch(`/api/quote/${encodeURIComponent(token)}`, {
        headers: { Accept: "application/json" },
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.quote) {
        setLoadError(
          body?.error ||
            "This link is invalid. Please use the most recent email from us, or contact us for a new link."
        );
        return;
      }
      setQuote(body.quote as Quote);
    } catch {
      setLoadError("We could not load your quote. Please check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => { load(); }, [load]);

  async function decide(action: "approve" | "decline") {
    if (submitting) return;
    setSubmitting(action);
    setActionError("");
    try {
      const res = await fetch(`/api/quote/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ action, note: note.trim() || undefined }),
      });
      const body = await res.json().catch(() => null);
      if (body?.quote) setQuote(body.quote as Quote);
      if (!res.ok) {
        setActionError(body?.error || "Could not save your decision. Please try again or contact us.");
        return;
      }
      const status = body?.quote?.status as string | undefined;
      setDoneMessage(
        body?.alreadyDecided
          ? `This quote was already ${status === "declined" ? "declined" : "approved"} — no change was made.`
          : action === "approve"
            ? "Thank you — your quote is approved. Our team will follow up with next steps."
            : "Thank you for letting us know. If anything changes, reply to our email or call us."
      );
    } catch {
      setActionError("Could not save your decision. Please check your connection and try again.");
    } finally {
      setSubmitting(null);
    }
  }

  const status = quote?.status ?? null;
  const decided = status === "approved" || status === "declined" || status === "converted";
  const expired = status === "expired";
  const open = status === "sent" && !doneMessage;
  const validUntil = dateLabel(quote?.valid_until);

  return (
    <main className="mx-auto w-full max-w-2xl px-4 py-8 sm:py-12">
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="px-6 pt-6 sm:px-8">
          <Image src="/logo.png" alt="iVIbeZ Solutions LLC" width={220} height={64}
            className="h-auto w-[220px] max-w-full" priority />
        </div>
        <div className="mt-4 bg-[#0a1f44] px-6 py-3 sm:px-8">
          <p className="text-sm font-bold tracking-wide text-white">
            Property. Projects. Professional Services.
          </p>
        </div>

        <div className="px-6 py-6 sm:px-8 sm:py-8">
          <h1 className="text-2xl font-bold text-[#0a1f44]">Your quote</h1>

          {loading ? (
            <p className="mt-4 text-slate-600" role="status">Loading your quote…</p>
          ) : loadError ? (
            <div className="mt-4">
              <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-amber-900">
                {loadError}
              </p>
              <button type="button" onClick={load}
                className="mt-4 inline-flex min-h-[44px] items-center rounded-lg border border-slate-400 px-4 py-2 font-semibold text-[#0a1f44] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#15803d]">
                Try again
              </button>
            </div>
          ) : quote ? (
            <>
              {quote.client_name && (
                <p className="mt-3 text-slate-700">Hello {quote.client_name.split(/\s+/)[0]},</p>
              )}
              <p className="mt-2 text-slate-700">
                {decided
                  ? "Here is the quote you responded to."
                  : expired
                    ? "This quote has expired — contact us and we will send an updated one."
                    : "Please review your quote below, then approve or decline. No account is needed."}
              </p>

              <dl className="mt-6 space-y-3 rounded-xl border border-slate-200 bg-slate-50 px-5 py-4">
                {quote.quote_number && (
                  <div className="flex flex-wrap justify-between gap-2">
                    <dt className="text-sm text-slate-600">Quote</dt>
                    <dd className="font-semibold text-[#0a1f44]">{quote.quote_number}</dd>
                  </div>
                )}
                {quote.title && (
                  <div className="flex flex-wrap justify-between gap-2">
                    <dt className="text-sm text-slate-600">Service</dt>
                    <dd className="font-semibold text-[#0a1f44]">{quote.title}</dd>
                  </div>
                )}
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <dt className="text-sm text-slate-600">Quote amount</dt>
                  <dd className="text-3xl font-bold text-[#0a1f44]">{money(quote.amount)}</dd>
                </div>
                {validUntil && (
                  <div className="flex flex-wrap justify-between gap-2">
                    <dt className="text-sm text-slate-600">Valid until</dt>
                    <dd className="font-semibold text-[#0a1f44]">{validUntil}</dd>
                  </div>
                )}
                <div className="flex flex-wrap justify-between gap-2">
                  <dt className="text-sm text-slate-600">Status</dt>
                  <dd>
                    <span className={`inline-block rounded-full px-3 py-1 text-sm font-semibold ${
                      status === "approved" || status === "converted"
                        ? "bg-[#15803d] text-white"
                        : status === "declined" || expired
                          ? "bg-slate-700 text-white"
                          : "bg-[#0a1f44] text-white"
                    }`}>
                      {STATUS_LABEL[status ?? ""] ?? status ?? "—"}
                    </span>
                  </dd>
                </div>
              </dl>

              <button type="button" onClick={() => setPreview(true)}
                className="mt-6 inline-flex min-h-[44px] items-center justify-center rounded-lg bg-[#15803d] px-6 py-3 font-semibold text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#15803d] focus-visible:ring-offset-2">
                Preview quote PDF
              </button>

              {quote.scope && (
                <section aria-label="Scope of work" className="mt-6">
                  <h2 className="font-bold text-[#0a1f44]">Scope</h2>
                  <p className="mt-2 whitespace-pre-wrap break-words text-slate-700">{quote.scope}</p>
                </section>
              )}

              <div aria-live="polite">
                {doneMessage && (
                  <p role="status" className="mt-6 rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-3 text-emerald-900">
                    {doneMessage}
                  </p>
                )}
                {decided && !doneMessage && (
                  <p role="status" className="mt-6 rounded-lg border border-slate-300 bg-slate-50 px-4 py-3 text-slate-800">
                    {status === "declined"
                      ? "You declined this quote. If anything changes, reply to our email or call us."
                      : "You approved this quote. Our team will follow up with next steps."}
                  </p>
                )}
                {expired && (
                  <p role="status" className="mt-6 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-amber-900">
                    This quote{validUntil ? ` was valid until ${validUntil}` : " has expired"} and can no
                    longer be approved online. Contact us for an updated quote.
                  </p>
                )}
              </div>

              {open && (
                <div className="mt-6">
                  <label htmlFor="quote-note" className="block text-sm font-semibold text-[#0a1f44]">
                    Note (optional)
                  </label>
                  <textarea id="quote-note" rows={3} maxLength={1000} value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="Anything we should know with your decision?"
                    className="mt-1 w-full rounded-lg border border-slate-400 px-3 py-2 text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#15803d]" />
                  {actionError && (
                    <p role="alert" className="mt-3 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-red-900">
                      {actionError}
                    </p>
                  )}
                  <div className="mt-4 flex flex-col gap-3 sm:flex-row">
                    <button type="button" onClick={() => decide("approve")} disabled={submitting !== null}
                      className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-lg bg-[#15803d] px-6 py-3 font-semibold text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0a1f44] focus-visible:ring-offset-2 disabled:opacity-60">
                      {submitting === "approve" ? "Approving…" : "Approve quote"}
                    </button>
                    <button type="button" onClick={() => decide("decline")} disabled={submitting !== null}
                      className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-lg border-[1.5px] border-[#15803d] bg-white px-6 py-3 font-semibold text-[#15803d] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#15803d] focus-visible:ring-offset-2 disabled:opacity-60">
                      {submitting === "decline" ? "Declining…" : "Decline"}
                    </button>
                  </div>
                </div>
              )}

              <p className="mt-6 text-sm text-slate-600">
                Want this in your account?{" "}
                <Link href="/signup" className="font-semibold text-[#15803d] underline">
                  Create an account
                </Link>{" "}
                with the email this quote was sent to and it will appear in your client portal.
              </p>
            </>
          ) : null}
        </div>

        <footer className="border-t border-slate-200 px-6 py-4 text-sm text-slate-600 sm:px-8">
          iVIbeZ Solutions LLC · Maryland · Delaware · Virginia · Washington, D.C. · Pennsylvania · New Jersey
          <br />
          <a href="tel:+13024687119" className="font-semibold text-[#0a1f44] underline">302-468-7119</a>
          {" · "}
          <a href="mailto:Contact@ivibezsolutions.com" className="font-semibold text-[#0a1f44] underline">
            Contact@ivibezsolutions.com
          </a>
        </footer>
      </div>
      {preview && quote && (
        <QuotePreviewModal
          quote={{
            quoteNumber: quote.quote_number, clientName: quote.client_name,
            title: quote.title, scope: quote.scope, amount: quote.amount,
            status: quote.status, validUntil: quote.valid_until,
          }}
          onClose={() => setPreview(false)}
        />
      )}
    </main>
  );
}
