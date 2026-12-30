"use client";

// Client portal section: own MSA/SOW agreements (countersign in-portal,
// signed-link parity) + open review requests (star rating in-portal) +
// own submitted reviews. Data via /api/client-agreements and
// /api/client-reviews, which scope to the signed-in client's own rows
// server-side. Contractor logins never render this (client page
// redirects them; APIs also refuse contractors).

import { useCallback, useEffect, useState } from "react";
import {
  supabase, input, Badge, Empty, fmtDate,
} from "@/app/components/backoffice/shared";
import {
  panel, panelTitle, btnGreenLg, btnOutline,
} from "@/app/components/backoffice/contractor-system";
const card = panel;
const btnGreen = btnGreenLg;
const btnGhost = btnOutline;
import {
  StarRatingDisplay,
  StarRatingInput,
} from "@/app/components/backoffice/star-rating";
import { ClientAgreementPreviewModal } from "@/app/components/backoffice/client-agreement-preview-modal";
import type { ClientAgreementRow } from "@/lib/client-agreements/content";
import type {
  ClientReviewRequestRow,
  ClientReviewRow,
} from "@/lib/client-reviews/content";
import type { ClientAgreementPdfInput } from "@/lib/client-agreements/pdf";

async function authHeaders(): Promise<Record<string, string>> {
  const { data: { session } } = await supabase.auth.getSession();
  return session?.access_token
    ? { Authorization: `Bearer ${session.access_token}` }
    : {};
}

export function ClientPortalAgreementsReviews({
  section = "both",
  showEmpty = false,
}: {
  /** Dashboard shows both; /client/agreements and /client/reviews
   *  each show only their half, with an empty state. */
  section?: "both" | "agreements" | "reviews";
  showEmpty?: boolean;
} = {}) {
  const [agreements, setAgreements] = useState<ClientAgreementRow[]>([]);
  const [requests, setRequests] = useState<ClientReviewRequestRow[]>([]);
  const [reviews, setReviews] = useState<ClientReviewRow[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<ClientAgreementPdfInput | null>(null);
  const [openSign, setOpenSign] = useState<string | null>(null);
  const [signerName, setSignerName] = useState("");
  const [signerTitle, setSignerTitle] = useState("");
  const [agree, setAgree] = useState(false);
  const [ratings, setRatings] = useState<Record<string, number>>({});
  const [comments, setComments] = useState<Record<string, string>>({});
  const [consents, setConsents] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    try {
      const headers = await authHeaders();
      const [aRes, rRes] = await Promise.all([
        fetch("/api/client-agreements", { headers }),
        fetch("/api/client-reviews", { headers }),
      ]);
      const aJson = await aRes.json().catch(() => null);
      const rJson = await rRes.json().catch(() => null);
      if (aRes.ok) setAgreements(aJson.agreements ?? []);
      if (rRes.ok) {
        setRequests(rJson.requests ?? []);
        setReviews(rJson.reviews ?? []);
      }
    } catch {
      /* section stays empty; portal itself still works */
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function sign(a: ClientAgreementRow) {
    if (signerName.trim().split(/\s+/).length < 2) {
      setError("Type your full legal name (first and last) to sign.");
      return;
    }
    if (!agree) {
      setError("Check the agreement box to confirm you accept the terms.");
      return;
    }
    setBusy(true); setError(""); setNotice("");
    try {
      const res = await fetch("/api/client-agreements/sign", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(await authHeaders()),
        },
        body: JSON.stringify({
          agreementId: a.id,
          action: "sign",
          signerName: signerName.trim(),
          signerTitle: signerTitle.trim() || undefined,
          agree,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? "Could not sign");
      setNotice(
        "Agreement countersigned — thank you. The final signed copy is in your documents below."
      );
      setOpenSign(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not sign");
    } finally { setBusy(false); }
  }

  async function submitReview(r: ClientReviewRequestRow) {
    const rating = ratings[r.id] ?? 0;
    if (!rating) {
      setError("Choose a star rating from 1 to 5.");
      return;
    }
    setBusy(true); setError(""); setNotice("");
    try {
      const res = await fetch("/api/client-reviews/submit", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(await authHeaders()),
        },
        body: JSON.stringify({
          requestId: r.id,
          action: "submit",
          rating,
          comment: (comments[r.id] ?? "").trim() || undefined,
          publicConsent: consents[r.id] === true,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? "Could not submit review");
      setNotice("Thank you — your feedback has been submitted.");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not submit review");
    } finally { setBusy(false); }
  }

  const openRequests = requests.filter((r) => r.status === "sent");
  const showAgreements = section !== "reviews";
  const showReviews = section !== "agreements";
  if (!showEmpty &&
      (!showAgreements || !agreements.length) &&
      (!showReviews || (!openRequests.length && !reviews.length)))
    return null;

  const field = `${input} min-h-11`;

  return (
    <>
      {error && (
        <p role="alert" className="rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </p>
      )}

      {(showAgreements && (agreements.length > 0 || showEmpty)) && (
        <section className={card} aria-labelledby="client-agreements">
          <h2 id="client-agreements" className={panelTitle}>
            My agreements
          </h2>
          {agreements.length === 0 && (
            <Empty text="No agreements yet. When iVIbeZ sends you an MSA or statement of work to countersign, it will appear here and by email." />
          )}
          <ul className="mt-4 grid gap-4 xl:grid-cols-2">
            {agreements.map((a) => (
              <li key={a.id} className="min-w-0 rounded-2xl border border-slate-200 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-[#0a1f44]">{a.title}</span>
                  <Badge text={a.status} />
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  {[
                    a.contract_title,
                    a.prime_signer_name
                      ? `Signed by iVIbeZ: ${a.prime_signer_name}`
                      : null,
                    a.signed_at ? `Countersigned ${fmtDate(a.signed_at)}` : null,
                    a.final_filed_at
                      ? "Final copy in your documents"
                      : null,
                  ].filter(Boolean).join(" · ")}
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    className={`${btnGhost} min-h-11`}
                    onClick={() =>
                      setPreview({
                        title: a.title,
                        body: a.body,
                        docKind: a.doc_kind,
                        client: {
                          companyName: a.client_company,
                          contactName: a.client_contact,
                          email: a.client_email,
                          phone: a.client_phone,
                          contractTitle: a.contract_title,
                          contractNumber: a.contract_number,
                        },
                        status: a.status,
                        signerName: a.signer_name,
                        signerTitle: a.signer_title,
                        signedAt: a.signed_at,
                        primeSignerName: a.prime_signer_name,
                        primeSignerTitle: a.prime_signer_title,
                        primeSignedAt: a.prime_signed_at,
                        sentAt: a.sent_at,
                      })
                    }
                  >
                    Preview PDF
                  </button>
                  {a.status === "sent" && openSign !== a.id && (
                    <button
                      type="button"
                      className={`${btnGreen} min-h-11`}
                      onClick={() => setOpenSign(a.id)}
                    >
                      Countersign
                    </button>
                  )}
                </div>
                {a.status === "sent" && openSign === a.id && (
                  <div className="mt-4 border-t pt-4">
                    <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-3 font-sans text-sm leading-relaxed text-slate-800">
                      {a.body}
                    </pre>
                    <div className="mt-3 grid gap-3 sm:grid-cols-2">
                      <div>
                        <label htmlFor={`sign-name-${a.id}`}
                          className="block text-sm font-semibold text-[#0a1f44]">
                          Type your full legal name *
                        </label>
                        <input id={`sign-name-${a.id}`} className={field}
                          autoComplete="name" value={signerName}
                          onChange={(e) => setSignerName(e.target.value)} />
                      </div>
                      <div>
                        <label htmlFor={`sign-title-${a.id}`}
                          className="block text-sm font-semibold text-[#0a1f44]">
                          Your title (optional)
                        </label>
                        <input id={`sign-title-${a.id}`} className={field}
                          value={signerTitle}
                          onChange={(e) => setSignerTitle(e.target.value)} />
                      </div>
                    </div>
                    <label className="mt-3 flex min-h-11 items-start gap-2 text-sm text-slate-700">
                      <input type="checkbox" className="mt-1" checked={agree}
                        onChange={(e) => setAgree(e.target.checked)} />
                      <span>
                        I agree to the terms above and confirm I am authorized
                        to sign for the client named above.
                      </span>
                    </label>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button type="button" className={`${btnGreen} min-h-11`}
                        disabled={busy} onClick={() => sign(a)}>
                        {busy ? "Countersigning…" : "Countersign agreement"}
                      </button>
                      <button type="button" className={`${btnGhost} min-h-11`}
                        disabled={busy} onClick={() => setOpenSign(null)}>
                        Back
                      </button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {(showReviews && (openRequests.length > 0 || reviews.length > 0 || showEmpty)) && (
        <section className={card} aria-labelledby="client-reviews">
          <h2 id="client-reviews" className={panelTitle}>
            How did we do?
          </h2>
          {openRequests.length === 0 && reviews.length === 0 && (
            <Empty text="No review requests right now." />
          )}
          <ul className="mt-4 grid gap-4 xl:grid-cols-2">
            {openRequests.map((r) => (
              <li key={r.id} className="min-w-0 rounded-2xl border border-slate-200 p-4">
                <p className="text-sm text-slate-600">
                  {r.contract_title
                    ? `About: ${r.contract_title}. `
                    : ""}
                  A star rating and a short comment help us improve.
                </p>
                <div className="mt-3">
                  <StarRatingInput
                    value={ratings[r.id] ?? 0}
                    onChange={(v) =>
                      setRatings((s) => ({ ...s, [r.id]: v }))
                    }
                  />
                </div>
                <label htmlFor={`review-comment-${r.id}`}
                  className="mt-3 block text-sm font-semibold text-[#0a1f44]">
                  Comment (optional)
                </label>
                <textarea id={`review-comment-${r.id}`} className={field}
                  rows={3} maxLength={2000}
                  value={comments[r.id] ?? ""}
                  onChange={(e) =>
                    setComments((s) => ({ ...s, [r.id]: e.target.value }))
                  } />
                <label className="mt-3 flex min-h-11 items-start gap-2 text-sm text-slate-700">
                  <input type="checkbox" className="mt-1"
                    checked={consents[r.id] === true}
                    onChange={(e) =>
                      setConsents((s) => ({ ...s, [r.id]: e.target.checked }))
                    } />
                  <span>
                    You may show this review publicly after iVIbeZ approves
                    it. Leave unchecked to keep it internal.
                  </span>
                </label>
                <button type="button" className={`${btnGreen} mt-3 min-h-11`}
                  disabled={busy} onClick={() => submitReview(r)}>
                  {busy ? "Submitting…" : "Submit review"}
                </button>
              </li>
            ))}
          </ul>
          {reviews.length > 0 && (
            <div className="mt-4 border-t pt-4">
              <h3 className="text-sm font-bold text-[#0a1f44]">
                Your submitted reviews
              </h3>
              <ul className="mt-2 space-y-2">
                {reviews.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
                    <StarRatingDisplay rating={r.rating} />
                    <span>{r.contract_title ?? "iVIbeZ service"}</span>
                    {r.comment && <span>— “{r.comment}”</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {preview && (
        <ClientAgreementPreviewModal
          input={preview}
          onClose={() => setPreview(null)}
        />
      )}
    </>
  );
}
