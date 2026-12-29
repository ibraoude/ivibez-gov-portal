"use client";

// Admin review of public contractor applications (contractor_applications,
// migration 0006). Approve = create/reuse the contractors row + create/reuse
// a pending vendor invitation, then mark approved. The invitation email is
// NOT sent by this direct insert (the /api/invitations/create route needs
// reCAPTCHA) — resend it from the Invitations page; the success notice
// says so. Steps are idempotent so a failed final update can be retried.

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  supabase, useProfile, input, btnGreen, btnGhost, card, Field,
  PageHeader, Stat, Badge, Empty, fmtDate,
} from "@/app/components/backoffice/shared";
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

  useEffect(() => { if (profile?.isManager) load(); }, [profile, load]);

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
      if (!contractorId) {
        const noteLines = [
          app.service_area ? `Service area: ${app.service_area}` : null,
          app.license_info ? `License: ${app.license_info}` : null,
          app.insurance_info ? `Insurance: ${app.insurance_info}` : null,
          app.experience ? `Experience: ${app.experience}` : null,
          app.website ? `Website: ${app.website}` : null,
        ].filter(Boolean).join("\n");
        const { data: created, error: cErr } = await supabase.from("contractors").insert({
          org_id: orgId, profile_id: app.profile_id,
          company_name: app.company_name, contact_name: app.contact_name,
          email: app.email, phone: app.phone, trade: app.trade,
          status: "onboarding", notes: noteLines || null, created_by: profile.id,
        }).select("id").single();
        if (cErr || !created) throw new Error(cErr?.message ?? "Could not create contractor record.");
        contractorId = created.id;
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

  if (loading) return <p className="p-8 text-slate-500">Loading…</p>;
  if (!profile) return <div className="mx-auto max-w-3xl p-6"><Empty text="Sign in to review contractor applications." /></div>;
  if (!profile.isManager) {
    return (
      <div className="mx-auto max-w-3xl p-6">
        <PageHeader title="Contractor applications" />
        <Empty text="Only owners, admins and managers can review contractor applications." />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-7xl p-4 sm:p-6">
      <PageHeader title="Contractor applications"
        sub="Review public applications from /contractor-apply. Approving creates the contractor record and a vendor invitation." />
      {error && <p role="alert" className="mb-4 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      {notice && (
        <p role="status" className="mb-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice} <Link href="/invitations" className="font-semibold underline">Open Invitations</Link>
          {" · "}<Link href="/contractors" className="font-semibold underline">Open Contractors</Link>
        </p>
      )}

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Pending" value={apps.filter((a) => a.status === "pending").length} accent />
        <Stat label="Approved" value={apps.filter((a) => a.status === "approved").length} />
        <Stat label="Rejected" value={apps.filter((a) => a.status === "rejected").length} />
        <Stat label="Total" value={apps.length} />
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <label htmlFor="apps-search" className="sr-only">Search applications</label>
        <input id="apps-search" type="search" className={`${input} min-w-0 flex-1 sm:max-w-xs`}
          placeholder="Search company, contact, email, trade…"
          value={search} onChange={(e) => setSearch(e.target.value)} />
        <div className="flex flex-wrap gap-1" role="group" aria-label="Filter by status">
          {FILTERS.map((f) => (
            <button key={f} type="button" aria-pressed={filter === f}
              onClick={() => setFilter(f)}
              className={`rounded px-3 py-1.5 text-sm font-medium capitalize ${
                filter === f ? "bg-[#0a1f44] text-white" : "border border-slate-500 bg-white text-slate-700 hover:bg-slate-50"}`}>
              {f}
            </button>
          ))}
        </div>
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[1fr_380px]">
        <div className="min-w-0 space-y-3">
          {shown.length === 0
            ? <div className={card}><Empty text={
                apps.length ? "No applications match this filter/search."
                  : "No contractor applications yet. Share the public form at /contractor-apply."} /></div>
            : shown.map((a) => (
                <article key={a.id} className={`${card} ${selected?.id === a.id ? "ring-2 ring-emerald-600" : ""}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button"
                      className="min-h-6 text-left font-semibold text-[#0a1f44] hover:underline"
                      aria-label={`Open application from ${a.company_name}`}
                      aria-current={selected?.id === a.id ? "true" : undefined}
                      onClick={() => { setSelected(a); setNotes(a.notes ?? ""); }}>
                      {a.company_name}
                    </button>
                    <Badge text={a.status} />
                    <span className="ml-auto text-xs text-slate-500">{fmtDate(a.created_at)}</span>
                  </div>
                  <p className="mt-1 text-sm text-slate-600">
                    {[a.contact_name, a.email, a.phone, a.trade, a.service_area]
                      .filter(Boolean).join(" · ")}
                  </p>
                </article>
              ))}
        </div>

        <div className={card}>
          {!selected ? (
            <Empty text="Select an application to review it, add notes, and approve or reject." />
          ) : (
            <>
              <h2 className="text-lg font-bold text-[#0a1f44]">{selected.company_name}</h2>
              <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-slate-500">
                <Badge text={selected.status} />
                <span>Applied {fmtDate(selected.created_at)}</span>
                {selected.reviewed_at && <span>· Reviewed {fmtDate(selected.reviewed_at)}</span>}
              </p>
              <dl className="mt-4 space-y-3 text-sm">
                {([
                  ["Contact", selected.contact_name], ["Email", selected.email],
                  ["Phone", selected.phone], ["Trade / services", selected.trade],
                  ["Service area", selected.service_area],
                  ["License / certifications", selected.license_info],
                  ["Insurance", selected.insurance_info],
                  ["Experience", selected.experience],
                ] as [string, string | null][]).map(([k, v]) => v && (
                  <div key={k}>
                    <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">{k}</dt>
                    <dd className="whitespace-pre-wrap break-words text-slate-700">{v}</dd>
                  </div>
                ))}
                {selected.website && /^https?:\/\//i.test(selected.website) && (
                  <div>
                    <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">Website</dt>
                    <dd><a className="break-all text-emerald-700 underline" href={selected.website}
                      target="_blank" rel="noopener noreferrer">{selected.website}</a></dd>
                  </div>
                )}
              </dl>
              <Field label="Review notes" hint="Internal only — stored on the application.">
                <textarea className={input} rows={3} value={notes}
                  onChange={(e) => setNotes(e.target.value)} />
              </Field>
              {selected.status === "pending" ? (
                <div className="mt-5 flex flex-wrap gap-2">
                  <button className={btnGreen} disabled={busyId === selected.id}
                    onClick={() => approve(selected)}>
                    {busyId === selected.id ? "Working…" : "Approve + invite"}
                  </button>
                  <button className="rounded border border-red-300 bg-white px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
                    disabled={busyId === selected.id} onClick={() => reject(selected)}>
                    Reject
                  </button>
                  <button className={btnGhost} onClick={() => setSelected(null)}>Close</button>
                </div>
              ) : (
                <button className={`${btnGhost} mt-5`} onClick={() => setSelected(null)}>Close</button>
              )}
              <p className="mt-3 text-xs text-slate-500">
                Approve creates the contractor record (onboarding) and a vendor
                invitation; send the invitation email from the Invitations page.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
