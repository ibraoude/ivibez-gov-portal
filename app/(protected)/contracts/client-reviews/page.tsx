"use client";

// Client Reviews: satisfaction requests + submitted reviews. Every
// client is asked the same way after contract completion / invoice
// paid (automatic cron scan + manual ask here). Public display needs
// client consent AND admin approval; nothing is invented. Visibility:
// admin all in org, manager assigned only, employee/contractor none
// (enforced in /api/client-reviews + RLS). Full-width.

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  supabase, useProfile, input, label, btnGreen, btnGhost,
  card, PageHeader, Stat, Badge, Empty, ErrorNote, fmtDate,
} from "@/app/components/backoffice/shared";
import { StarRatingDisplay } from "@/app/components/backoffice/star-rating";
import type {
  ClientReviewRequestRow,
  ClientReviewRow,
} from "@/lib/client-reviews/content";

interface ContractOption {
  id: string;
  title: string | null;
  contract_number: string | null;
  status: string | null;
}

async function authHeaders(): Promise<Record<string, string>> {
  const { data: { session } } = await supabase.auth.getSession();
  return session?.access_token
    ? { Authorization: `Bearer ${session.access_token}` }
    : {};
}

function ClientReviewsInner() {
  const { profile, loading: profileLoading } = useProfile();
  const searchParams = useSearchParams();
  const highlightId = searchParams.get("reviewId");
  const isAdmin = Boolean(profile?.isAdmin);
  const isManagerOnly = Boolean(profile?.isManagerOnly);

  const [requests, setRequests] = useState<ClientReviewRequestRow[]>([]);
  const [reviews, setReviews] = useState<ClientReviewRow[]>([]);
  const [contracts, setContracts] = useState<ContractOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [contractId, setContractId] = useState("");
  const [email, setEmail] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/client-reviews", {
        headers: await authHeaders(),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? "Could not load reviews");
      setRequests(json.requests ?? []);
      setReviews(json.reviews ?? []);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load reviews");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!profileLoading && profile) load();
  }, [profileLoading, profile, load]);

  useEffect(() => {
    if (!isAdmin && !isManagerOnly) return;
    (async () => {
      const { data } = await supabase
        .from("contracts_visible")
        .select("id,title,contract_number,status")
        .order("created_at", { ascending: false })
        .limit(200);
      setContracts((data as ContractOption[]) ?? []);
    })();
  }, [isAdmin, isManagerOnly]);

  async function call(method: string, body: unknown) {
    const res = await fetch("/api/client-reviews", {
      method,
      headers: { "Content-Type": "application/json", ...(await authHeaders()) },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) throw new Error(json?.error ?? "Request failed");
    return json;
  }

  async function requestReview() {
    if (!contractId) {
      setError("Pick a contract first.");
      return;
    }
    setBusy(true); setError(""); setNotice("");
    try {
      const json = await call("POST", {
        contractId,
        email: email.trim() || undefined,
      });
      setNotice(
        json.alreadyRequested
          ? "This client was already asked for this contract — no duplicate sent. Use Remind on the open request if needed."
          : json.emailStatus === "sent"
            ? "Review request emailed to the client."
            : `Review request created, but the email status is "${json.emailStatus}" — check the Email Log, then remind.`
      );
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not request a review");
    } finally { setBusy(false); }
  }

  async function act(body: Record<string, unknown>, done: string) {
    setBusy(true); setError(""); setNotice("");
    try {
      await call("PATCH", body);
      setNotice(done);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update");
    } finally { setBusy(false); }
  }

  const stats = useMemo(() => {
    const avg = reviews.length
      ? (reviews.reduce((s, r) => s + r.rating, 0) / reviews.length).toFixed(1)
      : "—";
    return {
      open: requests.filter((r) => r.status === "sent").length,
      submitted: reviews.length,
      avg,
      publicCount: reviews.filter((r) => r.public_approved).length,
    };
  }, [requests, reviews]);

  if (profileLoading || loading)
    return <p className="p-8 text-slate-500">Loading client reviews…</p>;
  if (!profile)
    return <div className="w-full min-w-0"><Empty text="Sign in to manage client reviews." /></div>;
  if (!isAdmin && !isManagerOnly)
    return (
      <div className="w-full min-w-0">
        <PageHeader title="Client reviews" />
        <Empty text="Client reviews are visible to owners, admins, and the assigned manager only." />
      </div>
    );

  const field = `${input} min-h-11`;

  return (
    <div className="w-full min-w-0">
      <PageHeader
        title="Client reviews"
        sub="Every client is asked the same way after contract completion or a paid invoice. Reviews show publicly only with client consent and your approval."
      />
      <ErrorNote error={error} />
      {notice && (
        <p role="status" className="mb-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </p>
      )}

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Open requests" value={stats.open} accent />
        <Stat label="Reviews received" value={stats.submitted} />
        <Stat label="Average rating" value={stats.avg} />
        <Stat label="Shown publicly" value={stats.publicCount} />
      </div>

      <section className={card} aria-labelledby="ask-heading">
        <h2 id="ask-heading" className="font-bold text-[#0a1f44]">
          Ask a client for a review
        </h2>
        <p className="mt-1 text-sm text-slate-500">
          Automatic asks run daily for completed contracts and paid
          invoices. Use this for an older job or a specific contract — one
          ask per contract, never a duplicate.
        </p>
        <div className="grid items-end gap-3 lg:grid-cols-[1fr_320px_auto]">
          <div>
            <label className={label} htmlFor="ask-contract">Contract</label>
            <select id="ask-contract" className={field} value={contractId}
              onChange={(e) => setContractId(e.target.value)}>
              <option value="">Select a contract…</option>
              {contracts.map((c) => (
                <option key={c.id} value={c.id}>
                  {[c.contract_number, c.title, c.status].filter(Boolean).join(" · ")}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={label} htmlFor="ask-email">
              Client email (only if not on the record)
            </label>
            <input id="ask-email" type="email" className={field} value={email}
              onChange={(e) => setEmail(e.target.value)} />
          </div>
          <button type="button" className={`${btnGreen} min-h-11`}
            disabled={busy} onClick={requestReview}>
            {busy ? "Sending…" : "Request review"}
          </button>
        </div>
      </section>

      <section className={`${card} mt-6`} aria-labelledby="reviews-heading">
        <h2 id="reviews-heading" className="font-bold text-[#0a1f44]">
          Submitted reviews{isManagerOnly ? " (assigned to you)" : ""}
        </h2>
        {reviews.length === 0 ? (
          <Empty text="No reviews yet. They appear here as clients respond — reviews are never added by hand." />
        ) : (
          <ul className="mt-4 space-y-3">
            {reviews.map((r) => (
              <li
                key={r.id}
                className={`rounded border p-4 ${
                  highlightId === r.id
                    ? "border-emerald-600 bg-emerald-50"
                    : "border-slate-200"
                }`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <StarRatingDisplay rating={r.rating} />
                  <span className="font-semibold text-[#0a1f44]">
                    {r.client_company ?? r.client_contact ?? "Client"}
                  </span>
                  {r.public_approved ? (
                    <Badge text="public" />
                  ) : r.public_consent ? (
                    <Badge text="pending approval" />
                  ) : (
                    <Badge text="internal only" />
                  )}
                  {r.contract_id && (
                    <Link href={`/contracts/${r.contract_id}`}
                      className="text-sm font-semibold text-emerald-700 underline">
                      Open contract
                    </Link>
                  )}
                </div>
                {r.comment && (
                  <p className="mt-2 text-sm text-slate-700">“{r.comment}”</p>
                )}
                <p className="mt-1 text-xs text-slate-500">
                  {[
                    r.contract_title,
                    r.client_email,
                    r.created_at ? fmtDate(r.created_at) : null,
                    `via ${r.submitted_via.replaceAll("_", " ")}`,
                    r.public_consent
                      ? `Public consent: yes${r.display_name ? ` (shows as ${r.display_name})` : ""}`
                      : "Public consent: no",
                  ].filter(Boolean).join(" · ")}
                </p>
                {isAdmin && r.public_consent && !r.public_approved && (
                  <button type="button" className={`${btnGreen} mt-3 min-h-11`}
                    disabled={busy}
                    onClick={() =>
                      act(
                        { reviewId: r.id, action: "approve_public" },
                        "Review approved — it now shows on the public reviews page."
                      )
                    }>
                    Approve for public display
                  </button>
                )}
                {isAdmin && r.public_approved && (
                  <button type="button" className={`${btnGhost} mt-3 min-h-11`}
                    disabled={busy}
                    onClick={() =>
                      act(
                        { reviewId: r.id, action: "unapprove_public" },
                        "Review removed from public display."
                      )
                    }>
                    Remove from public display
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={`${card} mt-6`} aria-labelledby="requests-heading">
        <h2 id="requests-heading" className="font-bold text-[#0a1f44]">
          Review requests
        </h2>
        {requests.length === 0 ? (
          <Empty text="No review requests yet." />
        ) : (
          <ul className="mt-4 space-y-3">
            {requests.map((r) => (
              <li key={r.id} className="rounded border border-slate-200 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-[#0a1f44]">
                    {r.client_company ?? r.client_contact ?? "Client"}
                  </span>
                  <Badge text={r.status} />
                  <span className="text-xs text-slate-500">
                    {r.trigger_source.replaceAll("_", " ")}
                  </span>
                  {r.contract_id && (
                    <Link href={`/contracts/${r.contract_id}`}
                      className="text-sm font-semibold text-emerald-700 underline">
                      Open contract
                    </Link>
                  )}
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  {[
                    r.contract_title,
                    r.recipient_email,
                    r.requested_at ? `Asked ${fmtDate(r.requested_at)}` : null,
                    r.reminder_count
                      ? `${r.reminder_count} reminder${r.reminder_count === 1 ? "" : "s"}`
                      : null,
                    r.submitted_at
                      ? `Submitted ${fmtDate(r.submitted_at)}`
                      : null,
                  ].filter(Boolean).join(" · ")}
                </p>
                {r.status === "sent" && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" className={`${btnGhost} min-h-11`}
                      disabled={busy}
                      onClick={() =>
                        act(
                          { id: r.id, action: "remind" },
                          "Reminder emailed with a fresh link."
                        )
                      }>
                      Send reminder
                    </button>
                    <button type="button" className={`${btnGhost} min-h-11`}
                      disabled={busy}
                      onClick={() =>
                        act({ id: r.id, action: "revoke" }, "Review link revoked.")
                      }>
                      Revoke
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export default function ClientReviewsPage() {
  return (
    <Suspense fallback={<p className="p-8 text-slate-500">Loading…</p>}>
      <ClientReviewsInner />
    </Suspense>
  );
}
