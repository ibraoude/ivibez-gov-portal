/* eslint-disable @typescript-eslint/no-explicit-any -- bid API JSON shapes; see _shared types. */
"use client";

export const dynamic = "force-dynamic";

// /bid-opportunities/[id] — opened opportunity: every action lives here
// (edit, publish, invite, compare bids, shortlist/reject, award,
// close/cancel). Admin all; manager assigned only; employee no access.
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import {
  BidStaffGate, ContractorBid, ContractorPicker, EligibleContractor,
  ErrorNote, Invitation, NoticeNote, Opportunity, PageTitle, StatusBadge,
  bidApi, btnDanger, btnGhost, btnGreen, btnPrimary, cardCls, fmtDate,
  fmtDateTime, inputCls, labelCls, money, toLocalInput,
} from "../_shared";

type Detail = {
  opportunity: Opportunity;
  bids: ContractorBid[];
  invitations: Invitation[];
  opportunity_attachments: { id: string; file_name: string; size_bytes: number | null }[];
  eligible_contractors: EligibleContractor[];
  managers: { id: string; name: string; role: string }[];
  email_log: {
    id: string; recipient: string; subject: string; template: string;
    status: string; created_at: string;
  }[];
  viewer: { is_admin: boolean; is_manager_only: boolean; user_id: string };
};

function DetailContent() {
  const params = useParams<{ id: string }>();
  const id = params.id;
  const [data, setData] = useState<Detail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // Edit form
  const [form, setForm] = useState({
    title: "", scope: "", trade: "", location: "", internal_notes: "",
    bid_deadline_at: "", work_start_date: "", work_end_date: "",
    target_payout_amount: "", visibility: "invite_only", assigned_to: "",
  });
  // Invite panel
  const [inviteSelected, setInviteSelected] = useState<Set<string>>(new Set());
  const [inviteMessage, setInviteMessage] = useState("");
  // Award confirm
  const [awardBidId, setAwardBidId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const detail = await bidApi<Detail>(`/api/bid-opportunities/${id}`);
    setData(detail);
    const o = detail.opportunity;
    setForm({
      title: o.title ?? "", scope: o.scope ?? "", trade: o.trade ?? "",
      location: o.location ?? "", internal_notes: o.internal_notes ?? "",
      bid_deadline_at: toLocalInput(o.bid_deadline_at),
      work_start_date: o.work_start_date?.slice(0, 10) ?? "",
      work_end_date: o.work_end_date?.slice(0, 10) ?? "",
      target_payout_amount: o.target_payout_amount != null ? String(o.target_payout_amount) : "",
      visibility: o.visibility ?? "invite_only",
      assigned_to: o.assigned_to ?? "",
    });
    return detail;
  }, [id]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try { await load(); }
      catch (e: any) { if (!cancelled) setError(e.message); }
      finally { if (!cancelled) setLoading(false); }
    })();
    return () => { cancelled = true; };
  }, [load]);

  async function run(key: string, fn: () => Promise<string>) {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      const message = await fn();
      await load();
      setNotice(message);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  }

  if (loading) return <p className="text-sm text-slate-600">Loading opportunity…</p>;
  if (!data) {
    return (
      <div className="w-full min-w-0">
        <PageTitle title="Bid opportunity" />
        <ErrorNote error={error ?? "Not found."} />
        <Link href="/bid-opportunities" className={btnGhost}>← All bid opportunities</Link>
      </div>
    );
  }

  const opp = data.opportunity;
  const editable = opp.status === "draft" || opp.status === "open";
  const invitedIds = new Set(
    data.invitations.map((i) => i.contractor_id).filter(Boolean) as string[]
  );
  const liveBids = data.bids.filter((b) => ["submitted", "shortlisted"].includes(b.status));
  const lowest = liveBids.reduce<number | null>((min, b) => {
    const p = Number(b.price_amount);
    return Number.isFinite(p) && (min === null || p < min) ? p : min;
  }, null);
  const awardBid = data.bids.find((b) => b.id === awardBidId) ?? null;
  const sourceHref =
    opp.contract_id ? { href: `/contracts/${opp.contract_id}`, label: "Open contract" }
    : opp.service_request_id ? { href: `/requests/${opp.service_request_id}`, label: "Open service request" }
    : opp.proposal_id ? { href: "/proposals", label: "Open proposals" }
    : null;

  const saveEdit = () =>
    run("save", async () => {
      await bidApi(`/api/bid-opportunities/${id}`, {
        method: "PATCH",
        body: {
          title: form.title, scope: form.scope, trade: form.trade,
          location: form.location, internal_notes: form.internal_notes,
          bid_deadline_at: form.bid_deadline_at
            ? new Date(form.bid_deadline_at).toISOString() : null,
          work_start_date: form.work_start_date || null,
          work_end_date: form.work_end_date || null,
          target_payout_amount:
            form.target_payout_amount === "" ? null : Number(form.target_payout_amount),
          visibility: form.visibility,
          ...(data.viewer.is_admin ? { assigned_to: form.assigned_to || null } : {}),
        },
      });
      return "Changes saved.";
    });

  const transition = (action: "publish" | "close" | "cancel" | "reopen") => {
    if (action === "cancel" && !window.confirm(
      "Cancel this bid opportunity? Invited contractors and bidders will be notified and no award will be made."
    )) return;
    if (action === "close" && !window.confirm(
      "Close bidding? Contractors can no longer bid; you can still award from the bids received."
    )) return;
    run(action, async () => {
      const res = await bidApi(`/api/bid-opportunities/${id}`, {
        method: "PATCH",
        body: {
          action,
          contractor_ids: [...inviteSelected],
          invite_message: inviteMessage || undefined,
        },
      });
      if (action === "publish") {
        const inv = res.invite;
        return inv
          ? `Published. Invited ${inv.invited} contractor(s) (${inv.emailed} emailed${inv.emailFailures ? `, ${inv.emailFailures} email failure(s) — see Email Log` : ""}).`
          : "Published. Invite contractors below.";
      }
      return `Opportunity ${action === "reopen" ? "reopened" : `${action}d`}.`;
    });
  };

  const invite = (openNetwork: boolean, resend = false) =>
    run(openNetwork ? "invite-all" : "invite", async () => {
      const res = await bidApi(`/api/bid-opportunities/${id}/invite`, {
        method: "POST",
        body: {
          // Resend goes to everyone already invited (picker disables them).
          contractor_ids: resend ? [...invitedIds] : [...inviteSelected],
          open_network: openNetwork,
          resend,
          message: inviteMessage || undefined,
        },
      });
      setInviteSelected(new Set());
      const inv = res.invite;
      return `Invited ${inv.invited} contractor(s); ${inv.alreadyInvited} already invited; ${inv.emailed} emailed${inv.emailFailures ? `, ${inv.emailFailures} email failure(s) — see Email Log below` : ""}.`;
    });

  const decideBid = (bid: ContractorBid, action: "shortlist" | "reject" | "restore") =>
    run(`bid-${bid.id}`, async () => {
      await bidApi(`/api/bid-opportunities/${id}/bids/${bid.id}`, {
        method: "PATCH",
        body: { action },
      });
      return action === "restore"
        ? "Bid moved back to submitted."
        : `Bid ${action}ed.${action === "reject" ? " Rejection is final for this bid." : ""}`;
    });

  const award = () => {
    if (!awardBid) return;
    run("award", async () => {
      const res = await bidApi(`/api/bid-opportunities/${id}/award`, {
        method: "POST",
        body: { bid_id: awardBid.id },
      });
      setAwardBidId(null);
      return `Awarded at ${money(res.agreed_payout_amount)} agreed payout. Assignment created; winner and other bidders notified.`;
    });
  };

  const openAttachment = async (attachmentId: string) => {
    setError(null);
    try {
      const res = await bidApi(`/api/bid-opportunities/${id}/attachments/${attachmentId}`);
      window.open(res.url, "_blank", "noopener,noreferrer");
    } catch (e: any) {
      setError(e.message);
    }
  };

  return (
    <div className="w-full min-w-0 space-y-6">
      <div>
        <Link href="/bid-opportunities" className="text-sm font-semibold text-emerald-800 underline">
          ← All bid opportunities
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3 border-b-4 border-emerald-700 pb-4">
          <h1 className="min-w-0 flex-1 break-words text-2xl font-bold tracking-tight text-[#0a1f44] sm:text-3xl">
            {opp.title}
          </h1>
          <StatusBadge status={opp.status} />
          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
            {opp.visibility === "open_network" ? "Open network" : "Invite only"}
          </span>
        </div>
      </div>
      <ErrorNote error={error} />
      <NoticeNote notice={notice} />

      {/* Summary + lifecycle actions */}
      <section className={cardCls} aria-label="Opportunity summary and actions">
        <dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div><dt className="font-semibold text-slate-500">Bids due</dt><dd className="mt-0.5 font-semibold text-[#0a1f44]">{fmtDateTime(opp.bid_deadline_at)}</dd></div>
          <div><dt className="font-semibold text-slate-500">Location</dt><dd className="mt-0.5 break-words">{opp.location || "—"}</dd></div>
          <div><dt className="font-semibold text-slate-500">Work dates</dt><dd className="mt-0.5">{fmtDate(opp.work_start_date)} – {fmtDate(opp.work_end_date)}</dd></div>
          <div><dt className="font-semibold text-slate-500">Trade</dt><dd className="mt-0.5 break-words">{opp.trade || "—"}</dd></div>
          <div><dt className="font-semibold text-slate-500">Invited / bids</dt><dd className="mt-0.5">{data.invitations.length} invited · {data.bids.length} bid(s)</dd></div>
          <div><dt className="font-semibold text-slate-500">Lowest live bid</dt><dd className="mt-0.5 font-semibold text-[#0a1f44]">{money(lowest)}</dd></div>
          <div><dt className="font-semibold text-slate-500">Target payout (internal)</dt><dd className="mt-0.5">{money(opp.target_payout_amount)}</dd></div>
          <div>
            <dt className="font-semibold text-slate-500">Source</dt>
            <dd className="mt-0.5">
              {sourceHref ? (
                <Link href={sourceHref.href} className="font-semibold text-emerald-800 underline">{sourceHref.label}</Link>
              ) : "Manual"}
            </dd>
          </div>
        </dl>
        <div className="mt-5 flex flex-wrap gap-3 border-t border-slate-200 pt-5" aria-label="Opportunity actions">
          {opp.status === "draft" && (
            <button type="button" disabled={busy !== null} onClick={() => transition("publish")} className={btnGreen}>
              {busy === "publish" ? "Publishing…" : "Publish & invite selected below"}
            </button>
          )}
          {opp.status === "open" && (
            <button type="button" disabled={busy !== null} onClick={() => transition("close")} className={btnPrimary}>
              {busy === "close" ? "Closing…" : "Close bidding"}
            </button>
          )}
          {opp.status === "closed" && (
            <button type="button" disabled={busy !== null} onClick={() => transition("reopen")} className={btnGreen}>
              {busy === "reopen" ? "Reopening…" : "Reopen bidding"}
            </button>
          )}
          {opp.status !== "awarded" && opp.status !== "cancelled" && (
            <button type="button" disabled={busy !== null} onClick={() => transition("cancel")} className={btnDanger}>
              {busy === "cancel" ? "Cancelling…" : "Cancel opportunity"}
            </button>
          )}
          <Link href="/email-log" className={btnGhost}>Email Log</Link>
        </div>
        {opp.status === "awarded" && (
          <p className="mt-4 rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
            Awarded {fmtDateTime(opp.awarded_at)}. The winner&apos;s assignment and
            agreed payout are in their contractor portal and Contractor Payouts.
          </p>
        )}
      </section>

      {/* Compare bids */}
      <section className={cardCls} aria-label="Compare bids">
        <h2 className="text-lg font-bold text-[#0a1f44]">Compare bids ({data.bids.length})</h2>
        <p className="mt-1 text-sm text-slate-600">
          Shortlisted first, then lowest price. Awarding creates the contractor
          assignment at the agreed payout and notifies every bidder.
        </p>
        {data.bids.length === 0 ? (
          <p className="mt-4 text-sm text-slate-700">
            No bids yet.{opp.status === "draft" ? " Publish and invite contractors to start receiving bids." : ""}
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[880px] border-collapse text-left text-sm">
              <caption className="sr-only">Contractor bids for {opp.title}, with price, timeline, proposal and actions</caption>
              <thead>
                <tr className="border-b-2 border-[#0a1f44] text-xs uppercase tracking-wide text-slate-500">
                  <th scope="col" className="px-3 py-2">Contractor</th>
                  <th scope="col" className="px-3 py-2">Price</th>
                  <th scope="col" className="px-3 py-2">Timeline</th>
                  <th scope="col" className="px-3 py-2">Proposal</th>
                  <th scope="col" className="px-3 py-2">Status</th>
                  <th scope="col" className="px-3 py-2">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {data.bids.map((bid) => {
                  const c = bid.contractor;
                  const canDecide =
                    ["submitted", "shortlisted", "rejected"].includes(bid.status) &&
                    opp.status !== "awarded" && opp.status !== "cancelled";
                  const canAward =
                    ["submitted", "shortlisted"].includes(bid.status) &&
                    (opp.status === "open" || opp.status === "closed");
                  return (
                    <tr key={bid.id} className={bid.status === "awarded" ? "bg-emerald-50" : undefined}>
                      <td className="px-3 py-3 align-top">
                        <span className="block break-words font-semibold text-[#0a1f44]">
                          {c?.company_name || c?.contact_name || "Contractor"}
                        </span>
                        <span className="block break-words text-xs text-slate-600">
                          {[c?.contact_name, c?.trade, c?.service_area, c?.email, c?.phone]
                            .filter(Boolean).join(" · ")}
                        </span>
                        <span className="mt-1 block text-xs text-slate-600">
                          W-9 {c?.w9_on_file ? "✓" : "✗"} · Agreement {c?.agreement_signed ? "✓" : "✗"}
                          {c?.insurance_expiry ? ` · Insurance to ${fmtDate(c.insurance_expiry)}` : ""}
                        </span>
                        <span className="block text-xs text-slate-500">
                          Submitted {fmtDateTime(bid.submitted_at)}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 align-top">
                        <span className="text-base font-bold text-[#0a1f44]">{money(bid.price_amount)}</span>
                        {opp.target_payout_amount != null && bid.price_amount != null && (
                          <span className="block text-xs text-slate-600">
                            {Number(bid.price_amount) <= Number(opp.target_payout_amount)
                              ? "At/under target"
                              : `${money(Number(bid.price_amount) - Number(opp.target_payout_amount))} over target`}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-3 align-top">
                        <span className="block break-words">{bid.timeline_text || "—"}</span>
                        {bid.estimated_duration_days != null && (
                          <span className="block text-xs text-slate-600">{bid.estimated_duration_days} day(s)</span>
                        )}
                        {bid.available_start_date && (
                          <span className="block text-xs text-slate-600">Can start {fmtDate(bid.available_start_date)}</span>
                        )}
                      </td>
                      <td className="max-w-xs px-3 py-3 align-top">
                        <span className="block whitespace-pre-wrap break-words">{bid.proposal_text || "—"}</span>
                        {bid.inclusions && (
                          <span className="mt-1 block whitespace-pre-wrap break-words text-xs text-slate-600">
                            <strong>Includes:</strong> {bid.inclusions}
                          </span>
                        )}
                        {bid.exclusions && (
                          <span className="mt-1 block whitespace-pre-wrap break-words text-xs text-slate-600">
                            <strong>Excludes:</strong> {bid.exclusions}
                          </span>
                        )}
                        {bid.attachments.length > 0 && (
                          <ul className="mt-2 space-y-1">
                            {bid.attachments.map((a) => (
                              <li key={a.id}>
                                <button
                                  type="button"
                                  onClick={() => openAttachment(a.id)}
                                  className="min-h-11 break-all text-left text-sm font-semibold text-emerald-800 underline"
                                  aria-label={`Open attachment ${a.file_name}`}
                                >
                                  📎 {a.file_name}
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </td>
                      <td className="px-3 py-3 align-top"><StatusBadge status={bid.status} /></td>
                      <td className="px-3 py-3 align-top">
                        <div className="flex flex-col items-stretch gap-2">
                          {canAward && (
                            <button
                              type="button" disabled={busy !== null}
                              onClick={() => setAwardBidId(bid.id)}
                              className={btnGreen}
                              aria-label={`Award to ${c?.company_name || "this contractor"}`}
                            >
                              Award…
                            </button>
                          )}
                          {canDecide && bid.status !== "shortlisted" && (
                            <button type="button" disabled={busy !== null}
                              onClick={() => decideBid(bid, "shortlist")} className={btnGhost}>
                              Shortlist
                            </button>
                          )}
                          {canDecide && bid.status !== "rejected" && (
                            <button type="button" disabled={busy !== null}
                              onClick={() => decideBid(bid, "reject")} className={btnDanger}>
                              Reject
                            </button>
                          )}
                          {canDecide && bid.status === "shortlisted" && (
                            <button type="button" disabled={busy !== null}
                              onClick={() => decideBid(bid, "restore")} className={btnGhost}>
                              Un-shortlist
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {awardBid && (
          <div className="mt-5 rounded-xl border-2 border-emerald-700 bg-emerald-50 p-5" role="group" aria-label="Confirm award">
            <h3 className="text-base font-bold text-[#0a1f44]">
              Award to {awardBid.contractor?.company_name || awardBid.contractor?.contact_name || "this contractor"}?
            </h3>
            <p className="mt-1 text-sm text-slate-700">
              Agreed payout: <strong>{money(awardBid.price_amount)}</strong> (the
              bid price). This creates their assignment at that payout, links
              the contract if one is attached, rejects every other live bid,
              and notifies all bidders. It cannot be undone here.
            </p>
            <div className="mt-4 flex flex-wrap items-end gap-3">
              <button type="button" disabled={busy !== null} onClick={award} className={btnGreen}>
                {busy === "award" ? "Awarding…" : "Confirm award"}
              </button>
              <button type="button" disabled={busy !== null}
                onClick={() => setAwardBidId(null)} className={btnGhost}>
                Back
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Invite */}
      {(opp.status === "draft" || opp.status === "open") && (
        <section className={cardCls} aria-label="Invite contractors">
          <h2 className="text-lg font-bold text-[#0a1f44]">Invite contractors</h2>
          <p className="mt-1 text-sm text-slate-600">
            Only eligible <strong>active</strong> contractors are listed.
            {opp.status === "draft"
              ? " Select contractors here, then Publish above — or publish first and invite after."
              : " Invitations send a portal notification and email (logged in Email Log)."}
          </p>
          <div className="mt-4">
            <ContractorPicker
              contractors={data.eligible_contractors}
              selected={inviteSelected}
              disabledIds={invitedIds}
              legend="Active contractors"
              onToggle={(cid, checked) =>
                setInviteSelected((prev) => {
                  const next = new Set(prev);
                  if (checked) next.add(cid); else next.delete(cid);
                  return next;
                })
              }
            />
          </div>
          <div className="mt-4">
            <label htmlFor="invite-message" className={labelCls}>Invitation note (optional)</label>
            <textarea id="invite-message" rows={2} value={inviteMessage}
              onChange={(e) => setInviteMessage(e.target.value)}
              placeholder="Anything contractors should know before bidding…"
              className={inputCls} />
          </div>
          {opp.status === "open" && (
            <div className="mt-4 flex flex-wrap gap-3">
              <button type="button" disabled={busy !== null || inviteSelected.size === 0}
                onClick={() => invite(false)} className={btnGreen}>
                {busy === "invite" ? "Inviting…" : `Invite selected (${inviteSelected.size})`}
              </button>
              <button type="button" disabled={busy !== null}
                onClick={() => invite(true)} className={btnPrimary}>
                {busy === "invite-all" ? "Inviting…" : "Open to whole network"}
              </button>
              {data.invitations.length > 0 && (
                <button type="button" disabled={busy !== null}
                  onClick={() => invite(false, true)} className={btnGhost}>
                  Resend invitation email to all invited
                </button>
              )}
            </div>
          )}
        </section>
      )}

      {/* Invitations */}
      <section className={cardCls} aria-label="Invitations">
        <h2 className="text-lg font-bold text-[#0a1f44]">Invitations ({data.invitations.length})</h2>
        {data.invitations.length === 0 ? (
          <p className="mt-2 text-sm text-slate-700">No contractors invited yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-slate-200">
            {data.invitations.map((inv) => (
              <li key={inv.id} className="flex min-h-11 flex-wrap items-center gap-2 py-2 text-sm">
                <span className="min-w-0 flex-1 break-words font-semibold text-[#0a1f44]">
                  {inv.contractor?.company_name || inv.contractor?.contact_name || inv.contractor?.email || "Contractor"}
                </span>
                <span className="text-slate-600">Invited {fmtDateTime(inv.invited_at)}</span>
                <StatusBadge status={inv.status} />
              </li>
            ))}
          </ul>
        )}
        {data.opportunity_attachments.length > 0 && (
          <>
            <h3 className="mt-5 text-sm font-bold text-[#0a1f44]">Opportunity attachments</h3>
            <ul className="mt-2 space-y-1">
              {data.opportunity_attachments.map((a) => (
                <li key={a.id}>
                  <button type="button" onClick={() => openAttachment(a.id)}
                    className="min-h-11 break-all text-left text-sm font-semibold text-emerald-800 underline"
                    aria-label={`Open attachment ${a.file_name}`}>
                    📎 {a.file_name}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      {/* Edit */}
      {editable && (
        <section className={cardCls} aria-label="Edit opportunity">
          <h2 className="text-lg font-bold text-[#0a1f44]">Edit opportunity</h2>
          <p className="mt-1 text-sm text-slate-600">
            Contractors see title, scope, location, dates and deadline.
            Target payout, internal notes and assignment are internal.
          </p>
          <form className="mt-4 space-y-5" onSubmit={(e) => { e.preventDefault(); saveEdit(); }}>
            <div>
              <label htmlFor="edit-title" className={labelCls}>Title *</label>
              <input id="edit-title" required value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })} className={inputCls} />
            </div>
            <div>
              <label htmlFor="edit-scope" className={labelCls}>Scope of work (contractor-facing) *</label>
              <textarea id="edit-scope" required rows={7} value={form.scope}
                onChange={(e) => setForm({ ...form, scope: e.target.value })} className={inputCls} />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="edit-location" className={labelCls}>Location</label>
                <input id="edit-location" value={form.location}
                  onChange={(e) => setForm({ ...form, location: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label htmlFor="edit-trade" className={labelCls}>Trade / service</label>
                <input id="edit-trade" value={form.trade}
                  onChange={(e) => setForm({ ...form, trade: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label htmlFor="edit-deadline" className={labelCls}>Bid deadline</label>
                <input id="edit-deadline" type="datetime-local" value={form.bid_deadline_at}
                  onChange={(e) => setForm({ ...form, bid_deadline_at: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label htmlFor="edit-target" className={labelCls}>Target payout $ (internal only)</label>
                <input id="edit-target" type="number" min="0" step="0.01" inputMode="decimal"
                  value={form.target_payout_amount}
                  onChange={(e) => setForm({ ...form, target_payout_amount: e.target.value })}
                  className={inputCls} />
              </div>
              <div>
                <label htmlFor="edit-work-start" className={labelCls}>Work start date</label>
                <input id="edit-work-start" type="date" value={form.work_start_date}
                  onChange={(e) => setForm({ ...form, work_start_date: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label htmlFor="edit-work-end" className={labelCls}>Work end date</label>
                <input id="edit-work-end" type="date" value={form.work_end_date}
                  onChange={(e) => setForm({ ...form, work_end_date: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label htmlFor="edit-visibility" className={labelCls}>Who can bid?</label>
                <select id="edit-visibility" value={form.visibility}
                  onChange={(e) => setForm({ ...form, visibility: e.target.value })} className={inputCls}>
                  <option value="invite_only">Invite only</option>
                  <option value="open_network">Open network</option>
                </select>
              </div>
              {data.viewer.is_admin && (
                <div>
                  <label htmlFor="edit-assigned" className={labelCls}>Assigned manager</label>
                  <select id="edit-assigned" value={form.assigned_to}
                    onChange={(e) => setForm({ ...form, assigned_to: e.target.value })} className={inputCls}>
                    <option value="">Unassigned (admin only)</option>
                    {data.managers.map((m) => (
                      <option key={m.id} value={m.id}>{m.name} ({m.role})</option>
                    ))}
                  </select>
                </div>
              )}
            </div>
            <div>
              <label htmlFor="edit-internal-notes" className={labelCls}>
                Internal notes (never shown to contractors)
              </label>
              <textarea id="edit-internal-notes" rows={3} value={form.internal_notes}
                onChange={(e) => setForm({ ...form, internal_notes: e.target.value })} className={inputCls} />
            </div>
            <button type="submit" disabled={busy !== null} className={btnPrimary}>
              {busy === "save" ? "Saving…" : "Save changes"}
            </button>
          </form>
        </section>
      )}

      {/* Related email log */}
      <section className={cardCls} aria-label="Related emails">
        <h2 className="text-lg font-bold text-[#0a1f44]">Related emails ({data.email_log.length})</h2>
        <p className="mt-1 text-sm text-slate-600">
          Invitation, award and decision emails for this opportunity
          (Email Log related record: bid opportunity).
        </p>
        {data.email_log.length === 0 ? (
          <p className="mt-2 text-sm text-slate-700">No emails sent for this opportunity yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-slate-200">
            {data.email_log.map((row) => (
              <li key={row.id} className="flex min-h-11 flex-wrap items-center gap-2 py-2 text-sm">
                <span className="min-w-0 flex-1">
                  <span className="block break-words font-semibold text-[#0a1f44]">{row.subject}</span>
                  <span className="block break-all text-xs text-slate-600">
                    {row.recipient} · {row.template} · {fmtDateTime(row.created_at)}
                  </span>
                </span>
                <StatusBadge status={row.status} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export default function BidOpportunityDetailPage() {
  return (
    <BidStaffGate>
      <DetailContent />
    </BidStaffGate>
  );
}
