"use client";

// Admin review of public contractor applications (contractor_applications,
// migration 0006). Approve = create/reuse the contractors row + create/reuse
// a pending vendor invitation, then mark approved. The invitation email is
// NOT sent by this direct insert (the /api/invitations/create route needs
// reCAPTCHA) — resend it from the Invitations page; the success notice
// says so. Steps are idempotent so a failed final update can be retried.
// On approve, service_area/website are also copied into the 0028
// contractor columns when present (fallback: notes only, as before).

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  supabase, useProfile, input, Field, Badge, Empty,
} from "@/app/components/backoffice/shared";
import {
  Hero, Kpi, Notice, btnGreenLg, btnOutline, chip,
  fmtDate, pageWrap, panel, panelTitle,
} from "@/app/components/backoffice/contractor-system";
import {
  generateInvitationTokenClient,
  hashInvitationTokenClient,
  isMissingTokenHashColumnClient,
} from "@/lib/invitations/token-client";

type Application = {
  id: string; org_id: string | null; profile_id: string | null;
  company_name: string; contact_name: string | null; email: string;
  phone: string | null; trade: string | null; service_area: string | null;
  license_info: string | null; insurance_info: string | null;
  experience: string | null; website: string | null;
  status: string; reviewed_by: string | null; reviewed_at: string | null;
  notes: string | null; created_at: string | null;
};

const escLike = (v: string) => v.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
const FILTERS = ["pending", "approved", "rejected", "all"] as const;
const isColumnError = (m: string) => /column|schema cache|does not exist/i.test(m);

export default function ContractorApplicationsPage() {
  const { profile, loading } = useProfile();
  const [apps, setApps] = useState<Application[]>([]);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("pending");
  const [selected, setSelected] = useState<Application | null>(null);
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error: err } = await supabase.from("contractor_applications")
      .select("*").order("created_at", { ascending: false }).limit(500);
    if (err) {
      setError(/does not exist|schema cache/i.test(err.message)
        ? `${err.message} — run supabase/migrations/0006 (contractor_applications) in this Supabase project first.`
        : err.message);
      return;
    }
    setError("");
    setApps(data ?? []);
  }, []);

  useEffect(() => { if (profile?.isAdmin) load(); }, [profile, load]); // unassigned queue: admin only

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return apps.filter((a) =>
      (filter === "all" || a.status === filter) &&
      (!q || [a.company_name, a.contact_name, a.email, a.phone, a.trade, a.service_area]
        .some((v) => v?.toLowerCase().includes(q))));
  }, [apps, search, filter]);

  async function audit(action: string, app: Application, metadata: Record<string, unknown>) {
    if (!profile) return;
    const { error: err } = await supabase.from("audit_logs").insert({
      record_id: app.id, table_name: "contractor_applications",
      org_id: app.org_id ?? profile.org_id, user_id: profile.id,
      action, entity_type: "contractor_application", entity_id: app.id,
      metadata,
    });
    if (err) console.error("[contractor-applications] audit failed", err.message);
  }

  async function approve(app: Application) {
    if (!profile?.isAdmin) { setError('Only an owner or admin can approve (approval creates an invitation). Ask an owner/admin to approve.'); return; }
    if (!profile || busyId) return;
    const orgId = app.org_id ?? profile.org_id;
    if (!orgId) { setError("Your account has no organization yet."); return; }
    setBusyId(app.id); setError(""); setNotice("");
    try {
      // 1) Contractor row: reuse one with the same email in this org.
      const { data: existing } = await supabase.from("contractors")
        .select("id").eq("org_id", orgId).ilike("email", escLike(app.email))
        .limit(1).maybeSingle();
      let contractorId: string | null = existing?.id ?? null;
      // 0028 columns (optional): copy service area / website when present.
      const extra: Record<string, unknown> = {};
      if (app.service_area) extra.service_area = app.service_area;
      if (app.website) extra.website = app.website;
      if (!contractorId) {
        const noteLines = [
          app.service_area ? `Service area: ${app.service_area}` : null,
          app.license_info ? `License: ${app.license_info}` : null,
          app.insurance_info ? `Insurance: ${app.insurance_info}` : null,
          app.experience ? `Experience: ${app.experience}` : null,
          app.website ? `Website: ${app.website}` : null,
        ].filter(Boolean).join("\n");
        // Application detail lines go to contractor_notes (unshared),
        // not contractors.notes: the contractor login can select its
        // own contractors row, so row notes are contractor-readable
        // (0031 migrates legacy row notes and nulls the columns).
        const baseRow = {
          org_id: orgId, profile_id: app.profile_id,
          company_name: app.company_name, contact_name: app.contact_name,
          email: app.email, phone: app.phone, trade: app.trade,
          status: "onboarding", created_by: profile.id,
        };
        let { data: created, error: cErr } = await supabase.from("contractors")
          .insert({ ...baseRow, ...extra }).select("id").single();
        if (cErr && Object.keys(extra).length && isColumnError(cErr.message)) {
          // 0028 not run yet — retry without the 0028 columns; the
          // detail lines still land via the note fallback below.
          ({ data: created, error: cErr } = await supabase.from("contractors")
            .insert(baseRow).select("id").single());
        }
        if (cErr || !created) throw new Error(cErr?.message ?? "Could not create contractor record.");
        contractorId = created.id;
        if (noteLines) {
          const { error: noteErr } = await supabase.from("contractor_notes").insert({
            org_id: orgId, contractor_id: contractorId,
            author_id: profile.id, body: noteLines,
            visible_to_contractor: false,
          });
          if (noteErr) {
            // Pre-0028: legacy row notes (source data also stays on
            // the contractor_applications row either way).
            const { error: legacyErr } = await supabase.from("contractors")
              .update({ notes: noteLines }).eq("id", contractorId);
            if (legacyErr)
              console.error("[contractor-applications] application note save failed", legacyErr.message);
          }
        }
      } else if (Object.keys(extra).length) {
        // Reused record: best-effort copy into 0028 columns; a missing
        // column (0028 not run) must not block approval.
        const { error: xErr } = await supabase.from("contractors")
          .update(extra).eq("id", contractorId);
        if (xErr && !isColumnError(xErr.message))
          console.error("[contractor-applications] 0028 copy failed", xErr.message);
      }

      // 2) Vendor invitation: reuse a live pending one for this email/org.
      const { data: invites } = await supabase.from("invitations")
        .select("id,expires_at,accepted_at,revoked_at")
        .eq("org_id", orgId).ilike("email", escLike(app.email)).eq("role", "vendor");
      // Null expiry counts as expired (never eternal), matching the
      // accept/preview routes.
      const live = (invites ?? []).find((i: { id: string; expires_at: string | null; accepted_at: string | null; revoked_at: string | null }) =>
        !i.accepted_at && !i.revoked_at &&
        !!i.expires_at && new Date(i.expires_at).getTime() > Date.now());
      let invitationId: string | null = live?.id ?? null;
      if (!invitationId) {
        // M7: generate the token here and store only its hash
        // (token = null) instead of relying on the DB default, which
        // stored an unknown plaintext token. The raw token is not
        // emailed from this page — Resend on the Invitations page
        // rotates it and sends the working link. Pre-0015 fallback
        // stores the plaintext token.
        const rawToken = generateInvitationTokenClient();
        const baseRow = {
          org_id: orgId, email: app.email.toLowerCase(), role: "vendor",
          invited_by: profile.id,
          expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        };
        let { data: invite, error: iErr } = await supabase.from("invitations").insert({
          ...baseRow, token: null,
          token_hash: await hashInvitationTokenClient(rawToken),
        } as never).select("id").single();
        if (iErr && isMissingTokenHashColumnClient(iErr)) {
          ({ data: invite, error: iErr } = await supabase.from("invitations").insert({
            ...baseRow, token: rawToken,
          }).select("id").single());
        }
        if (iErr || !invite) throw new Error(iErr?.message ?? "Could not create invitation.");
        invitationId = invite.id;
      }

      // 3) Mark approved (retry-safe: steps 1–2 reuse what already exists).
      const { error: uErr } = await supabase.from("contractor_applications").update({
        status: "approved", reviewed_by: profile.id,
        reviewed_at: new Date().toISOString(), notes: notes.trim() || app.notes,
      }).eq("id", app.id);
      if (uErr) throw new Error(uErr.message);

      await audit("contractor_application_approved", app,
        { contractor_id: contractorId, invitation_id: invitationId, email: app.email });
      setNotice(
        `${app.company_name} approved — contractor record ${existing ? "already existed" : "created"} ` +
        `and a vendor invitation ${live ? "was already pending" : "was created"}. ` +
        `Send/resend the invitation email from the Invitations page.`);
      setSelected(null); setNotes("");
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Approval failed.");
    } finally {
      setBusyId(null);
    }
  }

  async function reject(app: Application) {
    if (!profile || busyId) return;
    setBusyId(app.id); setError(""); setNotice("");
    const { error: err } = await supabase.from("contractor_applications").update({
      status: "rejected", reviewed_by: profile.id,
      reviewed_at: new Date().toISOString(), notes: notes.trim() || app.notes,
    }).eq("id", app.id);
    setBusyId(null);
    if (err) { setError(err.message); return; }
    await audit("contractor_application_rejected", app, { email: app.email });
    setNotice(`${app.company_name} rejected.`);
    setSelected(null); setNotes("");
    load();
  }

  if (loading)
    return <div className={pageWrap}><section className={panel}>
      <p className="text-sm text-slate-500" role="status">Loading applications…</p>
    </section></div>;
  if (!profile)
    return <div className={pageWrap}><section className={panel}>
      <Empty text="Sign in to review contractor applications." />
    </section></div>;
  if (!profile.isAdmin) {
    return (
      <div className={pageWrap}>
        <Hero eyebrow="Contractors" title="Contractor applications" />
        <section className={panel}>
          <Empty text="Only owners and admins can review contractor applications (unassigned queue)." />
        </section>
      </div>
    );
  }

  const counts = {
    pending: apps.filter((a) => a.status === "pending").length,
    approved: apps.filter((a) => a.status === "approved").length,
    rejected: apps.filter((a) => a.status === "rejected").length,
  };

  return (
    <div className={pageWrap}>
      <Hero eyebrow="Contractors" title="Contractor applications"
        sub="Review public applications from /contractor-apply. Approving creates the contractor record (onboarding) and a vendor invitation — send the invitation email from the Invitations page."
        actions={<>
          <Link href="/contractors" className={btnOutline}>Contractors</Link>
          <Link href="/invitations" className={btnOutline}>Invitations</Link>
          <button type="button" onClick={load} className={btnOutline}>Refresh</button>
        </>} />

      {error && <Notice kind="error">{error}</Notice>}
      {notice && (
        <Notice kind="success">
          {notice}{" "}
          <Link href="/invitations" className="font-semibold underline">Open Invitations</Link>
          {" · "}
          <Link href="/contractors" className="font-semibold underline">Open Contractors</Link>
        </Notice>
      )}

      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4" aria-label="Application summary">
        <Kpi label="Pending" value={counts.pending} tone={counts.pending ? "amber" : "green"}
          hint={counts.pending ? "Waiting for review" : "Queue is clear"} />
        <Kpi label="Approved" value={counts.approved} tone="green" />
        <Kpi label="Rejected" value={counts.rejected} tone={counts.rejected ? "red" : "navy"} />
        <Kpi label="Total" value={apps.length} />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="apps-search" className="sr-only">Search applications</label>
        <input id="apps-search" type="search" className={`${input} min-h-11 min-w-0 flex-1 sm:max-w-sm`}
          placeholder="Search company, contact, email, trade…"
          value={search} onChange={(e) => setSearch(e.target.value)} />
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by status">
          {FILTERS.map((f) => (
            <button key={f} type="button" aria-pressed={filter === f}
              onClick={() => setFilter(f)}
              className={`${chip} capitalize ${filter === f
                ? "border-[#0a1f44] bg-[#0a1f44] text-white"
                : "border-slate-400 bg-white text-slate-700 hover:border-[#0a1f44]"}`}>
              {f}{f !== "all" ? ` (${counts[f]})` : ` (${apps.length})`}
            </button>
          ))}
        </div>
      </div>

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,480px)]">
        <div className="min-w-0 space-y-3">
          {shown.length === 0
            ? <section className={panel}><Empty text={
                apps.length ? "No applications match this filter/search."
                  : "No contractor applications yet. Share the public form at /contractor-apply."} /></section>
            : shown.map((a) => (
                <article key={a.id}
                  className={`${panel} !p-4 sm:!p-5 ${selected?.id === a.id ? "ring-2 ring-[#15803d]" : ""}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button"
                      className="inline-flex min-h-11 min-w-0 flex-1 items-center rounded text-left font-bold text-[#0a1f44] hover:underline focus-visible:outline-2 focus-visible:outline-emerald-700"
                      aria-label={`Open application from ${a.company_name}`}
                      aria-current={selected?.id === a.id ? "true" : undefined}
                      onClick={() => { setSelected(a); setNotes(a.notes ?? ""); }}>
                      <span className="break-words">{a.company_name}</span>
                    </button>
                    <Badge text={a.status} />
                    <span className="text-xs text-slate-500">{fmtDate(a.created_at)}</span>
                  </div>
                  <p className="break-words text-sm text-slate-600">
                    {[a.contact_name, a.email, a.phone, a.trade, a.service_area]
                      .filter(Boolean).join(" · ")}
                  </p>
                  {(a.license_info || a.insurance_info || a.experience) && (
                    <p className="mt-1 line-clamp-2 break-words text-xs text-slate-500">
                      {[a.experience, a.license_info, a.insurance_info].filter(Boolean).join(" · ")}
                    </p>
                  )}
                </article>
              ))}
        </div>

        <section className={`${panel} xl:sticky xl:top-6`} aria-labelledby="application-detail">
          {!selected ? (
            <>
              <h2 id="application-detail" className={panelTitle}>Application detail</h2>
              <Empty text="Select an application to review it, add notes, and approve or reject." />
            </>
          ) : (
            <>
              <h2 id="application-detail" className="break-words text-lg font-bold text-[#0a1f44]">
                {selected.company_name}
              </h2>
              <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-slate-500">
                <Badge text={selected.status} />
                <span>Applied {fmtDate(selected.created_at)}</span>
                {selected.reviewed_at && <span>· Reviewed {fmtDate(selected.reviewed_at)}</span>}
              </p>
              <dl className="mt-4 grid gap-x-5 gap-y-3 text-sm sm:grid-cols-2">
                {([
                  ["Contact", selected.contact_name], ["Email", selected.email],
                  ["Phone", selected.phone], ["Trade / services", selected.trade],
                  ["Service area", selected.service_area],
                  ["License / certifications", selected.license_info],
                  ["Insurance", selected.insurance_info],
                  ["Experience", selected.experience],
                ] as [string, string | null][]).map(([k, v]) => (
                  <div key={k} className="min-w-0">
                    <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">{k}</dt>
                    <dd className="whitespace-pre-wrap break-words text-slate-700">{v || "—"}</dd>
                  </div>
                ))}
                <div className="min-w-0">
                  <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">Website</dt>
                  <dd className="break-all text-slate-700">
                    {selected.website && /^https?:\/\//i.test(selected.website)
                      ? <a className="text-[#15803d] underline" href={selected.website}
                          target="_blank" rel="noopener noreferrer">{selected.website}</a>
                      : (selected.website || "—")}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">Portal account</dt>
                  <dd className="text-slate-700">{selected.profile_id ? "Applied while signed in" : "No account yet — invitation creates access"}</dd>
                </div>
              </dl>
              <Field label="Review notes" hint="Internal only — stored on the application.">
                <textarea className={input} rows={3} value={notes}
                  onChange={(e) => setNotes(e.target.value)} />
              </Field>
              {selected.status === "pending" ? (
                <div className="mt-5 flex flex-wrap gap-2">
                  <button type="button" className={btnGreenLg}
                    disabled={busyId === selected.id || !profile.isAdmin}
                    aria-describedby={!profile.isAdmin ? "approve-admin-only" : undefined}
                    onClick={() => approve(selected)}>
                    {busyId === selected.id ? "Working…" : "Approve + invite"}
                  </button>
                  <button type="button"
                    className="inline-flex min-h-11 items-center justify-center rounded-xl border border-red-300 bg-white px-4 py-2 text-sm font-semibold text-red-700 transition hover:bg-red-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-700 disabled:opacity-50"
                    disabled={busyId === selected.id} onClick={() => reject(selected)}>
                    Reject
                  </button>
                  <button type="button" className={btnOutline} onClick={() => setSelected(null)}>Close</button>
                </div>
              ) : (
                <button type="button" className={`${btnOutline} mt-5`} onClick={() => setSelected(null)}>Close</button>
              )}
              {!profile.isAdmin && selected.status === "pending" && (
                <p id="approve-admin-only" className="mt-3 text-xs text-slate-500">
                  Approve is owner/admin only. A manager can still reject or leave notes.
                </p>
              )}
              <p className="mt-3 text-xs text-slate-500">
                Approve creates the contractor record (onboarding) and a vendor
                invitation; send the invitation email from the Invitations page.
              </p>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
