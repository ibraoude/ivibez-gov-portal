"use client";

// Contractor portal — one bid opportunity: scope/location/deadline,
// the company's own bid (submit / edit / withdraw before the
// deadline), private attachments, and the award outcome. No other
// contractor, bid, client amount or internal pricing is ever sent
// to this page (see /api/contractor-bids whitelist DTOs).
import { use, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import ProtectedPage from "@/components/auth/ProtectedPage";
import { input, label, money } from "@/app/components/backoffice/shared";
import {
  Hero, Notice, btnGreenLg, btnNavy, btnOutline, fmtDate,
  pageWrap, panel, panelTitle,
} from "@/app/components/backoffice/contractor-system";
import { getRecaptchaToken } from "@/lib/security/recaptcha-client";
import {
  BidStatusPill, apiJson, deadlineHint, fmtDeadline, formatBytes,
  prettyStatus, type BidAttachment, type Opportunity,
} from "../_shared";

const ACCEPT = ".pdf,.doc,.docx,.xls,.xlsx,.csv,.jpg,.jpeg,.png,.webp";

interface DetailData {
  company: { name: string };
  opportunity: Opportunity;
  attachments: BidAttachment[];
}

export default function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return (
    <ProtectedPage permission="viewContracts">
      <BidDetail id={id} />
    </ProtectedPage>
  );
}

async function captcha(action: string): Promise<string> {
  try {
    return await getRecaptchaToken(action);
  } catch {
    throw new Error(
      "Security verification could not load on this site. Refresh and try again; if it keeps happening, the reCAPTCHA key/domain needs fixing."
    );
  }
}

function BidDetail({ id }: { id: string }) {
  const [data, setData] = useState<DetailData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [queuedFiles, setQueuedFiles] = useState<File[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [price, setPrice] = useState("");
  const [timeline, setTimeline] = useState("");
  const [proposal, setProposal] = useState("");
  const [inclusions, setInclusions] = useState("");
  const [exclusions, setExclusions] = useState("");

  const applyData = useCallback((d: DetailData) => {
    setData(d);
    const bid = d.opportunity.myBid;
    if (bid && bid.status !== "withdrawn") {
      setPrice(bid.price != null ? String(bid.price) : "");
      setTimeline(bid.timeline ?? "");
      setProposal(bid.proposal ?? "");
      setInclusions(bid.inclusions ?? "");
      setExclusions(bid.exclusions ?? "");
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      applyData(await apiJson<DetailData>(`/api/contractor-bids/${id}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load this opportunity.");
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [id, applyData]);

  useEffect(() => { void load(); }, [load]);

  const o = data?.opportunity ?? null;
  const bid = o?.myBid ?? null;
  const hasActiveBid = !!bid && bid.status !== "withdrawn";

  async function uploadOne(file: File) {
    const form = new FormData();
    form.set("file", file);
    form.set("opportunityId", id);
    form.set("captchaToken", await captcha("contractor_bid_attachment"));
    await apiJson("/api/contractor-bids/attachments", {
      method: "POST",
      body: form,
    });
  }

  async function onFilesChosen(files: FileList | null) {
    if (!files?.length) return;
    const chosen = Array.from(files);
    if (fileInputRef.current) fileInputRef.current.value = "";
    setError("");
    setNotice("");
    if (!hasActiveBid) {
      // No bid yet: hold files and upload them right after submit.
      setQueuedFiles((prev) => [...prev, ...chosen].slice(0, 10));
      return;
    }
    setBusy("upload");
    try {
      for (const f of chosen) await uploadOne(f);
      setNotice(
        chosen.length === 1
          ? `Attached ${chosen[0].name} to your bid.`
          : `Attached ${chosen.length} files to your bid.`
      );
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed.");
    } finally {
      setBusy("");
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!o) return;
    const priceNum = Number(price.replace(/[$,]/g, ""));
    if (!Number.isFinite(priceNum) || priceNum <= 0) {
      setError("Enter your bid price (a number above $0).");
      return;
    }
    if (!timeline.trim()) {
      setError("Add your proposed timeline — start availability and how long the work takes.");
      return;
    }
    if (!proposal.trim()) {
      setError("Add a short proposal: how you will do the work, crew and equipment.");
      return;
    }
    setBusy("submit");
    setError("");
    setNotice("");
    try {
      const payload = {
        price: priceNum,
        timeline: timeline.trim(),
        proposal: proposal.trim(),
        inclusions: inclusions.trim() || null,
        exclusions: exclusions.trim() || null,
      };
      let result: { opportunity: Opportunity; attachments?: BidAttachment[] };
      if (hasActiveBid) {
        result = await apiJson(`/api/contractor-bids/${id}`, {
          method: "PATCH",
          body: JSON.stringify({
            ...payload,
            action: "edit",
            captchaToken: await captcha("contractor_bid_update"),
          }),
        });
      } else {
        result = await apiJson("/api/contractor-bids", {
          method: "POST",
          body: JSON.stringify({
            ...payload,
            opportunityId: id,
            captchaToken: await captcha("contractor_bid_submit"),
          }),
        });
      }
      // Upload any files queued before the bid existed.
      const failed: string[] = [];
      for (const f of queuedFiles) {
        try {
          await uploadOne(f);
        } catch {
          failed.push(f.name);
        }
      }
      setQueuedFiles([]);
      setNotice(
        hasActiveBid
          ? "Your bid changes are saved. iVIbeZ has been notified."
          : "Your bid is submitted. iVIbeZ has been notified — you can edit or withdraw it until the deadline."
      );
      if (failed.length) {
        setError(
          `Your bid is saved, but these files did not upload: ${failed.join(", ")}. Add them again below.`
        );
      }
      void result;
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save your bid.");
    } finally {
      setBusy("");
    }
  }

  async function withdraw() {
    setBusy("withdraw");
    setError("");
    setNotice("");
    try {
      await apiJson(`/api/contractor-bids/${id}`, {
        method: "PATCH",
        body: JSON.stringify({
          action: "withdraw",
          captchaToken: await captcha("contractor_bid_update"),
        }),
      });
      setConfirmWithdraw(false);
      setPrice("");
      setTimeline("");
      setProposal("");
      setInclusions("");
      setExclusions("");
      setNotice(
        "Your bid is withdrawn and iVIbeZ has been notified. You can submit a new bid before the deadline."
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not withdraw your bid.");
    } finally {
      setBusy("");
    }
  }

  async function openAttachment(att: BidAttachment, mode: "preview" | "download") {
    setError("");
    try {
      const res = await apiJson<{ url: string }>(
        `/api/contractor-bids/attachments?id=${att.id}&mode=${mode}`
      );
      window.open(res.url, "_blank", "noopener,noreferrer");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open the file.");
    }
  }

  async function deleteAttachment(att: BidAttachment) {
    setBusy(`delete-${att.id}`);
    setError("");
    try {
      await apiJson(`/api/contractor-bids/attachments?id=${att.id}`, {
        method: "DELETE",
        body: JSON.stringify({
          captchaToken: await captcha("contractor_bid_attachment_delete"),
        }),
      });
      setConfirmDeleteId(null);
      setNotice(`Removed ${att.fileName} from your bid.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete the file.");
    } finally {
      setBusy("");
    }
  }

  if (loading) {
    return (
      <div className={pageWrap}>
        <section className={panel}>
          <p className="text-sm text-slate-500" role="status">Loading opportunity…</p>
        </section>
      </div>
    );
  }

  if (!o) {
    return (
      <div className={pageWrap}>
        <Hero eyebrow="Contractor portal" title="Bid opportunity"
          sub="This opportunity is not available to your company, or it no longer exists." />
        {error && <Notice kind="error">{error}</Notice>}
        <section className={panel}>
          <Link href="/vendor/bids" className={btnNavy}>Back to Bid Opportunities</Link>
        </section>
      </div>
    );
  }

  const oppDocs = (data?.attachments ?? []).filter((a) => a.kind === "opportunity");
  const myFiles = (data?.attachments ?? []).filter((a) => a.kind === "yours");

  return (
    <div className={pageWrap}>
      <Hero
        eyebrow={o.invited ? "Invited bid opportunity" : "Open-network bid opportunity"}
        title={o.title}
        sub={[o.reference, o.category, o.location].filter(Boolean).join(" · ") || undefined}
        actions={
          <>
            <BidStatusPill o={o} />
            <Link href="/vendor/bids" className={btnOutline}>All opportunities</Link>
          </>
        }
      />

      {error && <Notice kind="error">{error}</Notice>}
      {notice && <Notice kind="success">{notice}</Notice>}

      {bid?.awarded && (
        <div role="status" className="rounded-3xl border border-emerald-300 bg-emerald-50 p-5 sm:p-6">
          <h2 className="text-lg font-bold text-emerald-900">
            Congratulations — this work is awarded to your company
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-emerald-900">
            Your winning bid was {money(bid.price)}
            {bid.awardedAt ? ` (decided ${fmtDate(bid.awardedAt)})` : ""}.
            {bid.decisionNote ? ` Note from iVIbeZ: ${bid.decisionNote}` : ""}
            {" "}iVIbeZ will set up your contract and next steps — watch{" "}
            <Link href="/vendor/contracts" className="font-semibold underline">My Contracts</Link>{" "}
            and your notifications.
          </p>
        </div>
      )}
      {bid?.notSelected && (
        <div role="status" className="rounded-3xl border border-slate-300 bg-slate-50 p-5 sm:p-6">
          <h2 className="text-lg font-bold text-[#0a1f44]">Decision: not selected this time</h2>
          <p className="mt-1 text-sm leading-relaxed text-slate-600">
            Thank you for bidding{bid.price != null ? ` (${money(bid.price)})` : ""}.
            {bid.decisionNote ? ` Note from iVIbeZ: ${bid.decisionNote}` : ""}
            {" "}Your company stays in the contractor network for future opportunities.
          </p>
        </div>
      )}
      {o.invitationMessage && (
        <div role="status" className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          <strong>Message from iVIbeZ with your invitation:</strong>{" "}
          <span className="whitespace-pre-wrap break-words">{o.invitationMessage}</span>
        </div>
      )}
      {!o.canBid && !bid?.awarded && !bid?.notSelected && (
        <Notice kind="info">
          {o.deadlinePassed
            ? "The bid deadline has passed. Your bid (if submitted) is with iVIbeZ — the outcome will appear here and in your notifications."
            : o.invitationStatus === "declined"
              ? "Your company declined this invitation, so bidding is closed for you on this opportunity. Contact iVIbeZ if that was a mistake."
              : !o.contractorActive
                ? "Your contractor account is not active yet, so you cannot bid. Finish onboarding (documents/agreement) or contact iVIbeZ admin."
                : "This opportunity is not accepting bids right now."}
        </Notice>
      )}

      <div className="grid gap-4 xl:grid-cols-3">
        <section className={`${panel} xl:col-span-2`} aria-labelledby="scope-heading">
          <h2 id="scope-heading" className={panelTitle}>Scope of work</h2>
          {o.scope ? (
            <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-700">
              {o.scope}
            </p>
          ) : (
            <p className="mt-3 text-sm text-slate-500">
              No written scope was attached — check the opportunity documents
              below, or contact iVIbeZ before bidding.
            </p>
          )}
          {o.requirements && (
            <>
              <h3 className="mt-5 text-sm font-bold text-[#0a1f44]">Requirements</h3>
              <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-700">
                {o.requirements}
              </p>
            </>
          )}
          {o.instructions && (
            <>
              <h3 className="mt-5 text-sm font-bold text-[#0a1f44]">Bid instructions</h3>
              <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-700">
                {o.instructions}
              </p>
            </>
          )}

          {oppDocs.length > 0 && (
            <>
              <h3 className="mt-5 text-sm font-bold text-[#0a1f44]">Opportunity documents</h3>
              <ul className="mt-2 divide-y divide-slate-100">
                {oppDocs.map((att) => (
                  <li key={att.id} className="flex flex-wrap items-center gap-2 py-2.5">
                    <span className="min-w-0 flex-1 break-words text-sm font-medium text-slate-700">
                      {att.fileName}
                      {att.sizeBytes != null && (
                        <span className="text-slate-500"> · {formatBytes(att.sizeBytes)}</span>
                      )}
                    </span>
                    <button type="button" className={btnOutline}
                      onClick={() => void openAttachment(att, "preview")}>
                      Preview
                    </button>
                    <button type="button" className={btnOutline}
                      onClick={() => void openAttachment(att, "download")}>
                      Download
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        <section className={panel} aria-labelledby="facts-heading">
          <h2 id="facts-heading" className={panelTitle}>Key facts</h2>
          <dl className="mt-3 space-y-3 text-sm">
            <div>
              <dt className="text-xs font-bold uppercase tracking-wide text-slate-500">Bid deadline</dt>
              <dd className="mt-0.5 font-semibold text-[#0a1f44]">{fmtDeadline(o.deadline)}</dd>
              {deadlineHint(o) && (
                <dd className={`text-xs font-medium ${o.deadlinePassed ? "text-slate-500" : "text-[#15803d]"}`}>
                  {deadlineHint(o)}
                </dd>
              )}
            </div>
            {o.location && (
              <div>
                <dt className="text-xs font-bold uppercase tracking-wide text-slate-500">Location</dt>
                <dd className="mt-0.5 break-words text-slate-700">{o.location}</dd>
              </div>
            )}
            {o.category && (
              <div>
                <dt className="text-xs font-bold uppercase tracking-wide text-slate-500">Trade / category</dt>
                <dd className="mt-0.5 break-words text-slate-700">{o.category}</dd>
              </div>
            )}
            {(o.startDate || o.endDate || o.schedule) && (
              <div>
                <dt className="text-xs font-bold uppercase tracking-wide text-slate-500">Work schedule</dt>
                <dd className="mt-0.5 break-words text-slate-700">
                  {[
                    o.startDate ? `Starts ${fmtDate(o.startDate)}` : null,
                    o.endDate ? `ends ${fmtDate(o.endDate)}` : null,
                    o.schedule,
                  ].filter(Boolean).join(" · ")}
                </dd>
              </div>
            )}
            <div>
              <dt className="text-xs font-bold uppercase tracking-wide text-slate-500">Your access</dt>
              <dd className="mt-0.5 text-slate-700">
                {o.invited
                  ? `Invited${o.invitationStatus ? ` (${prettyStatus(o.invitationStatus)})` : ""}`
                  : "Open to contractor network"}
              </dd>
            </div>
            {bid && (
              <div className="rounded-xl bg-slate-50 p-3">
                <dt className="text-xs font-bold uppercase tracking-wide text-slate-500">
                  Your company&apos;s bid
                </dt>
                <dd className="mt-1 text-base font-bold text-[#0a1f44]">
                  {bid.status === "withdrawn" ? "Withdrawn" : money(bid.price)}
                </dd>
                <dd className="text-xs text-slate-500">
                  Status: {prettyStatus(bid.status)}
                  {bid.submittedAt ? ` · submitted ${fmtDate(bid.submittedAt)}` : ""}
                  {bid.updatedAt && bid.updatedAt !== bid.submittedAt
                    ? ` · updated ${fmtDate(bid.updatedAt)}`
                    : ""}
                </dd>
              </div>
            )}
          </dl>
          <p className="mt-4 text-xs leading-relaxed text-slate-500">
            Bids are sealed: your price and proposal are visible only to
            iVIbeZ. You never see other contractors or their bids.
          </p>
        </section>
      </div>

      {o.canBid && (
        <section className={panel} aria-labelledby="bid-form-heading">
          <h2 id="bid-form-heading" className={panelTitle}>
            {hasActiveBid
              ? "Edit your bid"
              : bid?.status === "withdrawn"
                ? "Submit a new bid"
                : "Submit your bid"}
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            One bid per company. You can edit or withdraw it until{" "}
            {fmtDeadline(o.deadline)}. Submitting notifies iVIbeZ admin
            {o.invited ? " and the assigned manager" : ""}.
          </p>

          <form onSubmit={submit} className="mt-2" noValidate={false}>
            <div className="grid gap-4 md:grid-cols-2">
              <div>
                <label htmlFor="bid-price" className={label}>Your total price (USD) *</label>
                <input
                  id="bid-price"
                  className={`${input} min-h-11`}
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="e.g. 4500"
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                  required
                  aria-describedby="bid-price-hint"
                />
                <p id="bid-price-hint" className="mt-1 text-xs text-slate-500">
                  Total for the full scope unless your exclusions say otherwise.
                </p>
              </div>
              <div>
                <label htmlFor="bid-timeline" className={label}>Proposed timeline *</label>
                <input
                  id="bid-timeline"
                  className={`${input} min-h-11`}
                  placeholder="e.g. Can start Mon Jun 9, done in 3 days"
                  value={timeline}
                  onChange={(e) => setTimeline(e.target.value)}
                  maxLength={1000}
                  required
                />
              </div>
            </div>

            <label htmlFor="bid-proposal" className={label}>Proposal *</label>
            <textarea
              id="bid-proposal"
              className={`${input} min-h-28`}
              rows={5}
              placeholder="How you will do the work: approach, crew size, equipment, relevant experience…"
              value={proposal}
              onChange={(e) => setProposal(e.target.value)}
              maxLength={8000}
              required
            />

            <div className="grid gap-4 md:grid-cols-2">
              <div>
                <label htmlFor="bid-inclusions" className={label}>Inclusions</label>
                <textarea
                  id="bid-inclusions"
                  className={`${input} min-h-24`}
                  rows={4}
                  placeholder="What your price includes (labor, materials, disposal, equipment…)"
                  value={inclusions}
                  onChange={(e) => setInclusions(e.target.value)}
                  maxLength={4000}
                />
              </div>
              <div>
                <label htmlFor="bid-exclusions" className={label}>Exclusions / assumptions</label>
                <textarea
                  id="bid-exclusions"
                  className={`${input} min-h-24`}
                  rows={4}
                  placeholder="What is NOT included, or assumptions your price depends on…"
                  value={exclusions}
                  onChange={(e) => setExclusions(e.target.value)}
                  maxLength={4000}
                />
              </div>
            </div>

            <div className="mt-5 flex flex-wrap items-center gap-2">
              <button type="submit" className={btnGreenLg} disabled={busy !== ""}>
                {busy === "submit"
                  ? "Saving…"
                  : hasActiveBid
                    ? "Save bid changes"
                    : "Submit bid"}
              </button>
              {hasActiveBid && !confirmWithdraw && (
                <button
                  type="button"
                  className={btnOutline}
                  disabled={busy !== ""}
                  onClick={() => setConfirmWithdraw(true)}
                >
                  Withdraw bid
                </button>
              )}
            </div>
          </form>

          {confirmWithdraw && (
            <div
              role="alertdialog"
              aria-labelledby="withdraw-heading"
              aria-describedby="withdraw-desc"
              className="mt-4 rounded-2xl border border-amber-300 bg-amber-50 p-4"
            >
              <h3 id="withdraw-heading" className="text-sm font-bold text-amber-900">
                Withdraw your bid?
              </h3>
              <p id="withdraw-desc" className="mt-1 text-sm text-amber-900">
                iVIbeZ will be notified and your bid will not be considered.
                You can submit a new bid before the deadline.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  className="inline-flex min-h-11 items-center justify-center rounded-xl bg-red-700 px-4 py-2 text-sm font-semibold text-white transition hover:bg-red-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0a1f44] disabled:opacity-50"
                  disabled={busy !== ""}
                  onClick={() => void withdraw()}
                >
                  {busy === "withdraw" ? "Withdrawing…" : "Yes, withdraw my bid"}
                </button>
                <button
                  type="button"
                  className={btnOutline}
                  disabled={busy !== ""}
                  onClick={() => setConfirmWithdraw(false)}
                >
                  Keep my bid
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {(o.canBid || myFiles.length > 0) && (
        <section className={panel} aria-labelledby="attachments-heading">
          <h2 id="attachments-heading" className={panelTitle}>Your bid attachments</h2>
          <p className="mt-1 text-sm text-slate-500">
            Private files only iVIbeZ can open (PDF, DOC/DOCX, XLS/XLSX, CSV,
            JPG, PNG, WEBP — up to 10 MB each, 10 files).
            {!hasActiveBid && o.canBid
              ? " Files you choose now upload automatically when you submit your bid."
              : ""}
          </p>

          {myFiles.length > 0 && (
            <ul className="mt-3 divide-y divide-slate-100">
              {myFiles.map((att) => (
                <li key={att.id} className="flex flex-wrap items-center gap-2 py-2.5">
                  <span className="min-w-0 flex-1 break-words text-sm font-medium text-slate-700">
                    {att.fileName}
                    {att.sizeBytes != null && (
                      <span className="text-slate-500"> · {formatBytes(att.sizeBytes)}</span>
                    )}
                  </span>
                  <button type="button" className={btnOutline}
                    onClick={() => void openAttachment(att, "preview")}>
                    Preview
                  </button>
                  <button type="button" className={btnOutline}
                    onClick={() => void openAttachment(att, "download")}>
                    Download
                  </button>
                  {att.canDelete && confirmDeleteId !== att.id && (
                    <button type="button" className={btnOutline}
                      onClick={() => setConfirmDeleteId(att.id)}>
                      Delete
                    </button>
                  )}
                  {att.canDelete && confirmDeleteId === att.id && (
                    <>
                      <span className="text-sm font-medium text-red-800">Delete this file?</span>
                      <button
                        type="button"
                        className="inline-flex min-h-11 items-center justify-center rounded-xl bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800 focus-visible:outline-2 focus-visible:outline-[#0a1f44] disabled:opacity-50"
                        disabled={busy !== ""}
                        onClick={() => void deleteAttachment(att)}
                      >
                        {busy === `delete-${att.id}` ? "Deleting…" : "Yes, delete"}
                      </button>
                      <button type="button" className={btnOutline}
                        onClick={() => setConfirmDeleteId(null)}>
                        Keep
                      </button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}

          {queuedFiles.length > 0 && (
            <ul className="mt-3 divide-y divide-slate-100" aria-label="Files ready to upload on submit">
              {queuedFiles.map((f, i) => (
                <li key={`${f.name}-${i}`} className="flex flex-wrap items-center gap-2 py-2.5">
                  <span className="min-w-0 flex-1 break-words text-sm font-medium text-slate-700">
                    {f.name}
                    <span className="text-slate-500"> · {formatBytes(f.size)} · uploads on submit</span>
                  </span>
                  <button
                    type="button"
                    className={btnOutline}
                    onClick={() => setQueuedFiles((prev) => prev.filter((_, j) => j !== i))}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}

          {o.canBid && (
            <div className="mt-4">
              <label htmlFor="bid-files" className={label}>
                Add files to your bid
              </label>
              <input
                ref={fileInputRef}
                id="bid-files"
                type="file"
                multiple
                accept={ACCEPT}
                disabled={busy !== ""}
                onChange={(e) => void onFilesChosen(e.target.files)}
                className="block min-h-11 w-full rounded-xl border border-slate-400 bg-white px-3 py-2 text-sm text-slate-700 file:mr-3 file:min-h-9 file:rounded-lg file:border-0 file:bg-[#0a1f44] file:px-3 file:py-1.5 file:text-sm file:font-semibold file:text-white focus-visible:outline-2 focus-visible:outline-emerald-700"
              />
              {busy === "upload" && (
                <p className="mt-1 text-xs text-slate-500" role="status">Uploading…</p>
              )}
            </div>
          )}
        </section>
      )}

      {!o.canBid && hasActiveBid && !bid?.awarded && !bid?.notSelected && (
        <section className={panel} aria-labelledby="your-bid-heading">
          <h2 id="your-bid-heading" className={panelTitle}>Your submitted bid</h2>
          <dl className="mt-3 grid gap-4 text-sm md:grid-cols-2">
            <div>
              <dt className="text-xs font-bold uppercase tracking-wide text-slate-500">Price</dt>
              <dd className="mt-0.5 text-lg font-bold text-[#0a1f44]">{money(bid?.price)}</dd>
            </div>
            {bid?.timeline && (
              <div>
                <dt className="text-xs font-bold uppercase tracking-wide text-slate-500">Timeline</dt>
                <dd className="mt-0.5 break-words text-slate-700">{bid.timeline}</dd>
              </div>
            )}
            {bid?.proposal && (
              <div className="md:col-span-2">
                <dt className="text-xs font-bold uppercase tracking-wide text-slate-500">Proposal</dt>
                <dd className="mt-0.5 whitespace-pre-wrap break-words text-slate-700">{bid.proposal}</dd>
              </div>
            )}
            {bid?.inclusions && (
              <div>
                <dt className="text-xs font-bold uppercase tracking-wide text-slate-500">Inclusions</dt>
                <dd className="mt-0.5 whitespace-pre-wrap break-words text-slate-700">{bid.inclusions}</dd>
              </div>
            )}
            {bid?.exclusions && (
              <div>
                <dt className="text-xs font-bold uppercase tracking-wide text-slate-500">Exclusions</dt>
                <dd className="mt-0.5 whitespace-pre-wrap break-words text-slate-700">{bid.exclusions}</dd>
              </div>
            )}
          </dl>
        </section>
      )}
    </div>
  );
}
