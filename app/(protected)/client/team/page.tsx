"use client";

// Client team: invite teammates into the client's OWN company with
// scoped roles (team_lead / team_member / billing / viewer — never a
// staff or platform role). Only the company principal or a team lead
// manages the roster. Before migration 0039 the page explains the
// pending update instead of erroring; a solo client is pointed at
// creating the optional company first.

import { useState } from "react";
import Link from "next/link";
import { input, Badge, Empty, Field, fmtDate } from "@/app/components/backoffice/shared";
import {
  Hero, Kpi, Notice, ClientSectionNav, ClientPageShell, useClientPortal,
  CLIENT_TEAM_ROLES, teamRoleLabel, inviteClientTeamMember,
  updateClientTeamMember, acceptClientTeamInvite, pageWrap, panel, panelTitle,
  btnGreenLg, btnOutline, type ClientTeamMember, type ClientTeamRole,
} from "@/app/components/backoffice/client-system";

export default function ClientTeamPage() {
  const { profile, scope, loading, isContractor, reloadScope } = useClientPortal();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [teamRole, setTeamRole] = useState<ClientTeamRole>("team_member");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const company = scope?.company ?? null;
  const members = scope?.members ?? [];
  const canManage = scope?.canManageCompany ?? false;
  const pending = members.filter((m) =>
    ["invited", "pending"].includes(m.status.toLowerCase()) || !m.profile_id);
  const active = members.filter((m) => !pending.includes(m));

  async function invite(e: React.FormEvent) {
    e.preventDefault();
    if (!profile || !company || busy) return;
    const cleanEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError("Enter a valid email address for your teammate.");
      return;
    }
    if (profile.email && cleanEmail === profile.email.toLowerCase()) {
      setError("That is your own email — you are already on the team.");
      return;
    }
    setBusy(true); setError(""); setNotice("");
    const result = await inviteClientTeamMember(profile, company, {
      name, email: cleanEmail, teamRole,
    }, scope?.membersTable);
    setBusy(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    setNotice(result.emailed
      ? `Invitation sent to ${cleanEmail} as ${teamRoleLabel(teamRole)}.`
      : `${cleanEmail} added as ${teamRoleLabel(teamRole)}. They join the ` +
        "company when they sign in with that email — let them know to " +
        "create their client account.");
    setName(""); setEmail(""); setTeamRole("team_member");
    await reloadScope();
  }

  async function changeRole(member: ClientTeamMember, role: ClientTeamRole) {
    setError(""); setNotice("");
    const result = await updateClientTeamMember(member, { teamRole: role }, scope?.membersTable);
    if (result.error) setError(result.error);
    else {
      setNotice(`${member.name || member.email} is now ${teamRoleLabel(role)}.`);
      await reloadScope();
    }
  }

  async function remove(member: ClientTeamMember) {
    setError(""); setNotice("");
    const result = await updateClientTeamMember(member, { remove: true }, scope?.membersTable);
    if (result.error) setError(result.error);
    else {
      setNotice(`${member.name || member.email} removed from the company team.`);
      await reloadScope();
    }
  }

  async function accept(invite: ClientTeamMember) {
    setBusy(true); setError(""); setNotice("");
    const result = await acceptClientTeamInvite(invite);
    setBusy(false);
    if (result.error) setError(result.error);
    else {
      setNotice(`Welcome to the team — you joined as ${teamRoleLabel(invite.team_role)}.`);
      await reloadScope();
    }
  }

  const memberRow = (m: ClientTeamMember, isPending: boolean) => {
    const isMe = m.profile_id === profile?.id ||
      (profile?.email && m.email === profile.email.toLowerCase());
    return (
      <li key={m.id} className="flex flex-wrap items-center gap-3 py-3">
        <span className="min-w-0 flex-1">
          <span className="block break-words text-sm font-semibold text-[#0a1f44]">
            {m.name || m.email || "Team member"}{isMe ? " (you)" : ""}
          </span>
          <span className="block break-words text-xs text-slate-500">
            {[m.name ? m.email : null,
              isPending ? "invitation pending" : "active",
              m.created_at ? `since ${fmtDate(m.created_at)}` : null]
              .filter(Boolean).join(" · ")}
          </span>
        </span>
        <Badge text={teamRoleLabel(m.team_role)} />
        {canManage && !isMe && m.team_role !== "principal" && (
          <span className="flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor={`role-${m.id}`}>
              Role for {m.name || m.email}
            </label>
            <select id={`role-${m.id}`} className={`${input} min-h-11 w-auto`}
              value={CLIENT_TEAM_ROLES.some((r) => r.value === m.team_role)
                ? m.team_role : "member"}
              onChange={(e) => void changeRole(m, e.target.value as ClientTeamRole)}>
              {CLIENT_TEAM_ROLES.map((r) => (
                <option key={r.value} value={r.value}>{r.label}</option>
              ))}
            </select>
            <button type="button" onClick={() => void remove(m)}
              className="inline-flex min-h-11 items-center rounded-xl border border-red-300 bg-white px-3.5 py-2 text-sm font-semibold text-red-700 transition hover:bg-red-50 focus-visible:outline-2 focus-visible:outline-red-600"
              aria-label={`Remove ${m.name || m.email} from the team`}>
              Remove
            </button>
          </span>
        )}
      </li>
    );
  };

  return (
    <ClientPageShell loading={loading} isContractor={isContractor} profile={profile}>
      <div className={pageWrap}>
        <Hero eyebrow="Client portal" title="My team"
          sub={company
            ? `${company.name} teammates and their scoped roles. You are ${teamRoleLabel(scope?.myTeamRole)}.`
            : "Invite teammates to share your requests, contracts and billing — with scoped roles, never staff access."} />
        <ClientSectionNav />
        {error && <Notice kind="error">{error}</Notice>}
        {notice && <Notice kind="success">{notice}</Notice>}

        {(scope?.pendingInvites.length ?? 0) > 0 && (
          <section className={panel} aria-labelledby="my-invites">
            <h2 id="my-invites" className={panelTitle}>Invitation for you</h2>
            <ul className="mt-2 divide-y divide-slate-100">
              {scope!.pendingInvites.map((invite) => (
                <li key={invite.id} className="flex flex-wrap items-center gap-3 py-3">
                  <span className="min-w-0 flex-1 text-sm text-slate-600">
                    You were invited to join a client company as{" "}
                    <strong className="text-[#0a1f44]">
                      {teamRoleLabel(invite.team_role)}
                    </strong>
                    {invite.created_at ? ` on ${fmtDate(invite.created_at)}` : ""}.
                    Accepting links your account to that company&apos;s
                    shared requests, contracts and billing.
                  </span>
                  <button type="button" disabled={busy}
                    onClick={() => void accept(invite)}
                    className={btnGreenLg}>
                    {busy ? "Joining…" : "Accept invitation"}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {!scope?.companyAvailable ? (
          <section className={panel} aria-labelledby="team-pending">
            <h2 id="team-pending" className={panelTitle}>Team invites coming with the next update</h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              The shared company workspace is not enabled in this database
              yet (update 0039 pending). Your portal works fully as a solo
              account meanwhile — no organization required. Once the
              update runs, create your company and invite your team here.
            </p>
            <Link href="/client/company" className={`${btnOutline} mt-4`}>
              Company page
            </Link>
          </section>
        ) : !company ? (
          <section className={panel} aria-labelledby="team-no-company">
            <h2 id="team-no-company" className={panelTitle}>Create your company first</h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              A company is optional — but teammates join a company, so
              create yours first (it takes a minute), then invite them
              here with scoped roles.
            </p>
            <Link href="/client/company" className={`${btnGreenLg} mt-4`}>
              Create company
            </Link>
          </section>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-4 xl:grid-cols-4" aria-label="Team summary">
              <Kpi label="Team members" value={members.length} />
              <Kpi label="Active" value={active.length} tone="green" />
              <Kpi label="Invitations pending" value={pending.length}
                tone={pending.length ? "amber" : "green"} />
              <Kpi label="Your role" value={teamRoleLabel(scope?.myTeamRole)} />
            </div>

            <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_400px]">
              <div className="min-w-0 space-y-6">
                <section className={panel} aria-labelledby="team-roster">
                  <h2 id="team-roster" className={panelTitle}>
                    {company.name} team
                  </h2>
                  {members.length === 0
                    ? <Empty text="No team members yet. Invite your first teammate." />
                    : <>
                        {active.length > 0 && (
                          <ul className="mt-2 divide-y divide-slate-100">
                            {active.map((m) => memberRow(m, false))}
                          </ul>
                        )}
                        {pending.length > 0 && (
                          <>
                            <h3 className="mt-5 text-sm font-bold text-[#0a1f44]">
                              Invitations pending
                            </h3>
                            <ul className="divide-y divide-slate-100">
                              {pending.map((m) => memberRow(m, true))}
                            </ul>
                          </>
                        )}
                      </>}
                  {!canManage && (
                    <p className="mt-4 text-sm text-slate-500">
                      Only the company principal or a team lead can invite,
                      re-role or remove teammates.
                    </p>
                  )}
                </section>

                <section className={panel} aria-labelledby="team-roles">
                  <h2 id="team-roles" className={panelTitle}>Scoped roles</h2>
                  <ul className="mt-3 divide-y divide-slate-100">
                    {CLIENT_TEAM_ROLES.map((r) => (
                      <li key={r.value} className="py-3">
                        <span className="text-sm font-semibold text-[#0a1f44]">{r.label}</span>
                        <span className="block text-sm text-slate-600">{r.detail}</span>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-3 text-xs text-slate-500">
                    Team roles only ever open this company&apos;s records in
                    the client portal — never iVIbeZ staff areas, internal
                    amounts, or another company&apos;s data.
                  </p>
                </section>
              </div>

              {canManage ? (
                <form className={panel} onSubmit={invite} aria-labelledby="invite-heading">
                  <h2 id="invite-heading" className={panelTitle}>Invite a teammate</h2>
                  <Field label="Name (optional)">
                    <input className={`${input} min-h-11`} autoComplete="name"
                      value={name} onChange={(e) => setName(e.target.value)} />
                  </Field>
                  <Field label="Email" required>
                    <input type="email" className={`${input} min-h-11`}
                      autoComplete="email" value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="teammate@yourcompany.com" />
                  </Field>
                  <Field label="Team role"
                    hint={CLIENT_TEAM_ROLES.find((r) => r.value === teamRole)?.detail}>
                    <select className={`${input} min-h-11`} value={teamRole}
                      onChange={(e) => setTeamRole(e.target.value as ClientTeamRole)}>
                      {CLIENT_TEAM_ROLES.map((r) => (
                        <option key={r.value} value={r.value}>{r.label}</option>
                      ))}
                    </select>
                  </Field>
                  <button className={`${btnGreenLg} mt-5 w-full`}
                    type="submit" disabled={busy}>
                    {busy ? "Inviting…" : "Invite teammate"}
                  </button>
                </form>
              ) : (
                <section className={panel} aria-labelledby="team-help">
                  <h2 id="team-help" className={panelTitle}>Need a teammate added?</h2>
                  <p className="mt-2 text-sm text-slate-600">
                    Ask your company principal or a team lead to send the
                    invitation from this page.
                  </p>
                  <Link href="/client/company" className={`${btnOutline} mt-4`}>
                    Company profile
                  </Link>
                </section>
              )}
            </div>
          </>
        )}
      </div>
    </ClientPageShell>
  );
}
