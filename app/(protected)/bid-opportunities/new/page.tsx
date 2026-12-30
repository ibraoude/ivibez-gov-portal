/* eslint-disable @typescript-eslint/no-explicit-any -- bid API JSON shapes; see _shared types. */
"use client";

export const dynamic = "force-dynamic";

// /bid-opportunities/new — create draft or publish open.
// Publish-from entry points link here with
// ?source_type=contract|service_request|proposal&source_id=<uuid>;
// the API prefills contractor-safe scope/location/dates (never client
// identity, client price, or internal proposal notes).
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import {
  BidStaffGate, ContractorPicker, EligibleContractor, ErrorNote, PageTitle,
  bidApi, btnGhost, btnGreen, btnPrimary, cardCls, defaultDeadlineInput,
  inputCls, labelCls,
} from "../_shared";

function NewContent() {
  const router = useRouter();
  const params = useSearchParams();
  const sourceType = params.get("source_type");
  const sourceId = params.get("source_id");

  const [title, setTitle] = useState("");
  const [scope, setScope] = useState("");
  const [trade, setTrade] = useState("");
  const [location, setLocation] = useState("");
  const [internalNotes, setInternalNotes] = useState("");
  const [deadline, setDeadline] = useState(defaultDeadlineInput());
  const [workStart, setWorkStart] = useState("");
  const [workEnd, setWorkEnd] = useState("");
  const [target, setTarget] = useState("");
  const [visibility, setVisibility] = useState<"invite_only" | "open_network">("invite_only");
  const [contractors, setContractors] = useState<EligibleContractor[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [sourceNote, setSourceNote] = useState<string | null>(null);
  const [sourceLabel, setSourceLabel] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<"draft" | "publish" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [contractorData, prefillData] = await Promise.all([
          bidApi("/api/bid-opportunities/contractors").catch(() => ({ contractors: [] })),
          sourceType && sourceId
            ? bidApi(
                `/api/bid-opportunities/prefill?source_type=${encodeURIComponent(sourceType)}&source_id=${encodeURIComponent(sourceId)}`
              )
            : Promise.resolve(null),
        ]);
        if (cancelled) return;
        setContractors(contractorData.contractors ?? []);
        const p = prefillData?.prefill;
        if (p) {
          setTitle(p.title ?? "");
          setScope(p.scope ?? "");
          setTrade(p.trade ?? "");
          setLocation(p.location ?? "");
          setWorkStart(p.work_start_date ?? "");
          setWorkEnd(p.work_end_date ?? "");
          setSourceNote(p.note ?? null);
          setSourceLabel(p.source_label ?? null);
        }
      } catch (e: any) {
        if (!cancelled) setError(e.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [sourceType, sourceId]);

  async function submit(publish: boolean) {
    setError(null);
    if (!title.trim()) return setError("Title is required.");
    if (!scope.trim()) return setError("Scope is required — contractors bid on what you write here.");
    if (publish && !deadline) return setError("Set a bid deadline before publishing.");
    if (publish && visibility === "invite_only" && selected.size === 0) {
      return setError(
        "Select at least one contractor to invite, choose “Open network”, or save as draft."
      );
    }
    setSaving(publish ? "publish" : "draft");
    try {
      const data = await bidApi("/api/bid-opportunities", {
        method: "POST",
        body: {
          title, scope, trade, location, internal_notes: internalNotes,
          bid_deadline_at: deadline ? new Date(deadline).toISOString() : null,
          work_start_date: workStart || null,
          work_end_date: workEnd || null,
          target_payout_amount: target === "" ? null : Number(target),
          visibility,
          publish,
          contractor_ids: [...selected],
          source_type: sourceType,
          source_id: sourceId,
        },
      });
      router.push(`/bid-opportunities/${data.opportunity.id}`);
    } catch (e: any) {
      setError(e.message);
      setSaving(null);
    }
  }

  return (
    <div className="w-full min-w-0">
      <PageTitle
        title="New bid opportunity"
        sub="Draft it first, or publish and invite active contractors right away. Contractors see the title, scope, location, dates and deadline — never the client, client price, or your target payout."
      />
      <ErrorNote error={error} />
      {sourceLabel && (
        <p role="status" className="mb-4 rounded-lg border border-sky-300 bg-sky-50 px-4 py-3 text-sm text-sky-900">
          Prefilled from {sourceLabel}. {sourceNote}
        </p>
      )}
      {loading ? (
        <p className="text-sm text-slate-600">Loading…</p>
      ) : (
        <form
          className={`${cardCls} space-y-5`}
          onSubmit={(e) => { e.preventDefault(); submit(true); }}
        >
          <div>
            <label htmlFor="bid-title" className={labelCls}>Title *</label>
            <input id="bid-title" required value={title} onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Weekly janitorial — office building, Glen Burnie" className={inputCls} />
          </div>
          <div>
            <label htmlFor="bid-scope" className={labelCls}>Scope of work (contractor-facing) *</label>
            <textarea id="bid-scope" required rows={7} value={scope}
              onChange={(e) => setScope(e.target.value)}
              placeholder="What must be done, frequency, square footage, supplies/equipment, access rules, quality standard… Remove any client-identifying detail."
              className={inputCls} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="bid-location" className={labelCls}>Location</label>
              <input id="bid-location" value={location} onChange={(e) => setLocation(e.target.value)}
                placeholder="City, state (exact address only if safe to share)" className={inputCls} />
            </div>
            <div>
              <label htmlFor="bid-trade" className={labelCls}>Trade / service</label>
              <input id="bid-trade" value={trade} onChange={(e) => setTrade(e.target.value)}
                placeholder="e.g. Janitorial, junk removal, landscaping" className={inputCls} />
            </div>
            <div>
              <label htmlFor="bid-deadline" className={labelCls}>Bid deadline *</label>
              <input id="bid-deadline" type="datetime-local" required value={deadline}
                onChange={(e) => setDeadline(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label htmlFor="bid-target" className={labelCls}>
                Target payout $ (internal only — contractors never see this)
              </label>
              <input id="bid-target" type="number" min="0" step="0.01" inputMode="decimal"
                value={target} onChange={(e) => setTarget(e.target.value)}
                placeholder="Optional" className={inputCls} />
            </div>
            <div>
              <label htmlFor="bid-work-start" className={labelCls}>Work start date</label>
              <input id="bid-work-start" type="date" value={workStart}
                onChange={(e) => setWorkStart(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label htmlFor="bid-work-end" className={labelCls}>Work end date</label>
              <input id="bid-work-end" type="date" value={workEnd}
                onChange={(e) => setWorkEnd(e.target.value)} className={inputCls} />
            </div>
          </div>
          <div>
            <label htmlFor="bid-internal-notes" className={labelCls}>
              Internal notes (never shown to contractors)
            </label>
            <textarea id="bid-internal-notes" rows={3} value={internalNotes}
              onChange={(e) => setInternalNotes(e.target.value)}
              placeholder="Internal only. Put bid requirements (crew size, insurance, start date) in the scope above — contractors see the scope."
              className={inputCls} />
          </div>

          <fieldset>
            <legend className="text-sm font-semibold text-slate-800">Who can bid?</legend>
            <div className="mt-2 grid gap-3 sm:grid-cols-2">
              {(
                [
                  ["invite_only", "Invite only", "Only the active contractors you select below are invited."],
                  ["open_network", "Open network", "Every eligible active contractor is invited and can bid."],
                ] as const
              ).map(([value, label, hint]) => (
                <label
                  key={value}
                  className={`flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border p-3 ${
                    visibility === value
                      ? "border-emerald-700 bg-emerald-50"
                      : "border-slate-300 bg-white"
                  }`}
                >
                  <input
                    type="radio" name="bid-visibility" value={value}
                    checked={visibility === value}
                    onChange={() => setVisibility(value)}
                    className="mt-1 h-5 w-5 accent-emerald-700"
                  />
                  <span>
                    <span className="block text-sm font-semibold text-[#0a1f44]">{label}</span>
                    <span className="block text-xs text-slate-600">{hint}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          {visibility === "invite_only" && (
            <ContractorPicker
              contractors={contractors}
              selected={selected}
              legend="Invite these active contractors when publishing"
              onToggle={(id, checked) =>
                setSelected((prev) => {
                  const next = new Set(prev);
                  if (checked) next.add(id); else next.delete(id);
                  return next;
                })
              }
            />
          )}
          {visibility === "open_network" && (
            <p className="rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
              Publishing will invite all {contractors.length} eligible active
              contractor{contractors.length === 1 ? "" : "s"} by notification and email.
            </p>
          )}

          <div className="flex flex-wrap gap-3 border-t border-slate-200 pt-5">
            <button type="submit" disabled={saving !== null} className={btnGreen}>
              {saving === "publish" ? "Publishing…" : "Publish & invite"}
            </button>
            <button type="button" disabled={saving !== null}
              onClick={() => submit(false)} className={btnPrimary}>
              {saving === "draft" ? "Saving…" : "Save draft"}
            </button>
            <Link href="/bid-opportunities" className={btnGhost}>Cancel</Link>
          </div>
        </form>
      )}
    </div>
  );
}

export default function NewBidOpportunityPage() {
  return (
    <BidStaffGate>
      <Suspense fallback={<p className="text-sm text-slate-600">Loading…</p>}>
        <NewContent />
      </Suspense>
    </BidStaffGate>
  );
}
