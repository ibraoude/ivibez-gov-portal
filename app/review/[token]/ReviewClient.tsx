"use client";

// Public review page for the emailed /review/<token> link: star
// rating + optional comment + optional public-display consent.
// No login. Same form for every client. Full-width layout.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { StarRatingInput } from "@/app/components/backoffice/star-rating";

interface RequestView {
  id: string;
  status: string;
  clientCompany: string | null;
  clientContact: string | null;
  contractTitle: string | null;
  tokenExpiresAt: string | null;
}

export function ReviewClient({ token }: { token: string }) {
  const [request, setRequest] = useState<RequestView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState("");
  const [publicConsent, setPublicConsent] = useState(false);
  const [displayName, setDisplayName] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/client-reviews/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, action: "view" }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok)
        throw new Error(
          json?.error ?? "This review link is invalid or has expired."
        );
      setRequest(json.request);
      setDisplayName(
        json.request?.clientCompany ?? json.request?.clientContact ?? ""
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "This review link is invalid or has expired."
      );
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    load();
  }, [load]);

  async function submit() {
    if (busy) return;
    if (!rating) {
      setError("Choose a star rating from 1 to 5.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/client-reviews/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          action: "submit",
          rating,
          comment: comment.trim() || undefined,
          publicConsent,
          displayName: displayName.trim() || undefined,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok)
        throw new Error(json?.error ?? "Something went wrong. Please try again.");
      setNotice(
        "Thank you — your feedback has been submitted. We read every review and use it to improve."
      );
      setRequest((r) => (r ? { ...r, status: "submitted" } : r));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Something went wrong. Please try again."
      );
    } finally {
      setBusy(false);
    }
  }

  const input =
    "mt-1 block w-full rounded border border-slate-300 px-3 py-2 text-base focus:border-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-200";

  return (
    <main className="min-h-screen w-full bg-slate-50 p-4 sm:p-6">
      <p className="mb-4">
        <Link
          href="/"
          className="inline-flex min-h-11 items-center font-semibold text-emerald-700 underline"
        >
          iVIbeZ Solutions
        </Link>
      </p>
      <div className="w-full rounded-lg border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
        <h1 className="text-xl font-bold text-[#0a1f44]">How did we do?</h1>
        {request?.contractTitle && (
          <p className="mt-1 text-sm text-slate-500">
            About: {request.contractTitle}
          </p>
        )}
        <p className="mt-2 text-sm text-slate-600">
          Thank you for working with iVIbeZ Solutions. A star rating and a
          short comment help us improve — honest feedback of any kind is
          welcome.
        </p>

        {loading && (
          <p className="mt-4 text-sm text-slate-500">Loading…</p>
        )}
        {error && (
          <p
            role="alert"
            className="mt-4 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
          >
            {error}
          </p>
        )}
        {notice && (
          <p
            role="status"
            className="mt-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
          >
            {notice}
          </p>
        )}

        {request && request.status === "submitted" && !notice && (
          <p className="mt-4 text-sm text-slate-600">
            Thank you — your review has already been submitted.
          </p>
        )}

        {request && request.status === "sent" && !notice && (
          <div className="mt-5">
            <p className="block text-sm font-semibold text-[#0a1f44]">
              Your rating *
            </p>
            <div className="mt-2">
              <StarRatingInput value={rating} onChange={setRating} />
            </div>
            <label
              htmlFor="review-comment"
              className="mt-4 block text-sm font-semibold text-[#0a1f44]"
            >
              Comment (optional)
            </label>
            <textarea
              id="review-comment"
              className={input}
              rows={4}
              maxLength={2000}
              placeholder="What went well? What could we do better?"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
            <label className="mt-4 flex min-h-11 items-start gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                className="mt-1"
                checked={publicConsent}
                onChange={(e) => setPublicConsent(e.target.checked)}
              />
              <span>
                You may show this review publicly (rating, comment, and the
                display name below) after iVIbeZ approves it. Leave this
                unchecked to keep your feedback internal.
              </span>
            </label>
            {publicConsent && (
              <div className="mt-2">
                <label
                  htmlFor="display-name"
                  className="block text-sm font-semibold text-[#0a1f44]"
                >
                  Display name
                </label>
                <input
                  id="display-name"
                  className={input}
                  maxLength={120}
                  placeholder="Company or your name"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                />
              </div>
            )}
            <div className="mt-5 flex flex-wrap gap-3">
              <button
                type="button"
                disabled={busy}
                onClick={submit}
                className="min-h-11 rounded bg-emerald-700 px-5 py-2 font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
              >
                {busy ? "Submitting…" : "Submit review"}
              </button>
            </div>
            <p className="mt-4 text-xs text-slate-500">
              Questions or a concern we should fix first? Contact iVIbeZ
              Solutions at{" "}
              <a
                className="font-semibold text-emerald-700 underline"
                href="mailto:Contact@ivibezsolutions.com"
              >
                Contact@ivibezsolutions.com
              </a>{" "}
              or 302-468-7119.
            </p>
          </div>
        )}
      </div>
    </main>
  );
}
