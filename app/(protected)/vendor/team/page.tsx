"use client";

// Contractor portal — My Team. The contractor company's principal
// login invites team members into THEIR OWN company only (server
// derives org + contractor from the login; see
// lib/contractor-team/team.ts). Team members see their own company's
// roster read-only. Nobody here can see other contractors, staff, or
// clients, and invites can only grant Team member / Team lead (both
// contractor-portal "vendor" access — never admin/manager/client).

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import ProtectedPage from "@/components/auth/ProtectedPage";
import { supabase, input, label, Badge, Empty, fmtDate } from "@/app/components/backoffice/shared";
import {
  Hero, Notice, pageWrap, panel, panelTitle, btnGreenLg, btnOutline,
} from "@/app/components/backoffice/contractor-system";
import { getRecaptchaToken } from "@/lib/security/recaptcha-client";

type Member = {
  id: string;
  name: string | null;
  email: string | null;
  teamRole: "principal" | "team_member" | "team_lead";
  status: string;
  joinedAt: string | null;
  isYou: boolean;
};
type Invite = {
  id: string;
  email: string;
  inviteeName: string | null;
  teamRole: "team_member" | "team_lead";
  status: "pending" | "expired" | "accepted" | "revoked";
  createdAt: string | null;
  expiresAt: string | null;
  lastEmailStatus: string | null;
  resendCount: number;
};
type TeamData = {
  company: { id: string; name: string };
  isPrincipal: boolean;
  myTeamRole: string | null;
  members: Member[];
  invites: Invite[];
};

const ROLE_LABEL: Record<Member["teamRole"], string> = {
  principal: "Company owner login",
  team_member: "Team member",
  team_lead: "Team lead",
};

async function authHeaders() {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  return {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

function TeamPageInner() {
  const [data, setData] = useState<TeamData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [teamRole, setTeamRole] = useState<"team_member" | "team_lead">("team_member");
  const [sending, setSending] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [openInviteId, setOpenInviteId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/contractor-team", { headers: await authHeaders() });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(payload?.error || `Could not load your team (${res.status}).`);
        setData(null);
        return;
      }
      setError("");
      setData(payload as TeamData);
    } catch {
      setError("Network error loading your team. Try again.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function invite(e: React.FormEvent) {
    e.preventDefault();
    const cleanEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError("Enter a valid email address.");
      return;
    }
    setSending(true);
    setError("");
    setNotice("");
    try {
      let captchaToken: string;
      try {
        captchaToken = await getRecaptchaToken("contractor_team_invite");
      } catch {
        setError(
          "Security verification could not load on this site. Refresh and try again; if it keeps happening, the reCAPTCHA key/domain needs fixing."
        );
        return;
      }
      const res = await fetch("/api/contractor-team", {
        method: "POST",
        headers: await authHeaders(),
        body: JSON.stringify({
          name: name.trim() || undefined,
          email: cleanEmail,
          team_role: teamRole,
          captchaToken,
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(payload?.error || `Invite failed (${res.status}).`);
        return;
      }
      setName("");
      setEmail("");
      setTeamRole("team_member");
      setNotice(
        payload?.email_status === "sent"
          ? `Invitation email sent to ${cleanEmail}. They join ${data?.company.name ?? "your company"} as ${ROLE_LABEL[teamRole].toLowerCase()} when they accept.`
          : `Invitation created for ${cleanEmail}, but the email was not sent (${payload?.email_status ?? "unknown"}). Use Resend below.`
      );
      await load();
    } catch {
      setError("Network error sending the invitation. Try again.");
    } finally {
      setSending(false);
    }
  }

  async function resend(inv: Invite) {
    setBusyId(inv.id);
    setError("");
    setNotice("");
    try {
      const res = await fetch(`/api/contractor-team/${inv.id}/resend`, {
        method: "POST",
        headers: await authHeaders(),
        body: JSON.stringify({}),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(payload?.error || `Resend failed (${res.status}).`);
        return;
      }
      setNotice(
        payload?.email_status === "sent"
          ? `Invitation re-sent to ${inv.email}. The previous link no longer works.`
          : `Invite link refreshed, but the email was not sent (${payload?.email_status ?? "unknown"}). Try Resend again.`
      );
      await load();
    } catch {
      setError("Network error re-sending the invitation. Try again.");
    } finally {
      setBusyId(null);
    }
  }

  async function revoke(inv: Invite) {
    if (!window.confirm(`Revoke the invitation for ${inv.email}? The link will stop working.`)) {
      return;
    }
    setBusyId(inv.id);
    setError("");
    setNotice("");
    try {
      const res = await fetch(`/api/contractor-team/${inv.id}/revoke`, {
        method: "POST",
        headers: await authHeaders(),
        body: JSON.stringify({}),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(payload?.error || `Revoke failed (${res.status}).`);
        return;
      }
      setNotice(`Invitation for ${inv.email} revoked.`);
      await load();
    } catch {
      setError("Network error revoking the invitation. Try again.");
    } finally {
      setBusyId(null);
    }
  }

  if (loading) {
    return (
      <div className={pageWrap}>
        <section className={panel}>
          <p className="text-sm text-slate-500" role="status">Loading your team…</p>
        </section>
      </div>
    );
  }

  if (!data) {
    return (
      <div className={pageWrap}>
        <Hero eyebrow="Contractor portal" title="My Team" />
        {error && <Notice kind="error">{error}</Notice>}
        <section className={panel} aria-labelledby="team-unavailable">
          <h2 id="team-unavailable" className={panelTitle}>Team unavailable</h2>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            Team invites are for a contractor company login. If you work with
            iVIbeZ as a contractor, open the Contractor Portal so your record
            can link to this login, then come back here.
          </p>
          <p className="mt-4 flex flex-wrap gap-2">
            <Link href="/contractor" className={btnGreenLg}>Open contractor portal</Link>
            <Link href="/settings/profile" className={btnOutline}>My Profile</Link>
          </p>
        </section>
      </div>
    );
  }

  const pendingInvites = data.invites.filter(
    (i) => i.status === "pending" || i.status === "expired"
  );
  const pastInvites = data.invites.filter(
    (i) => i.status === "accepted" || i.status === "revoked"
  );

  return (
    <div className={pageWrap}>
      <Hero
        eyebrow="Contractor portal"
        title="My Team"
        sub={`${data.company.name} — people who can sign in for your company. Team members get contractor-portal access for your company only.`}
        actions={
          <>
            <Link href="/contractor" className={btnOutline}>Contractor Portal</Link>
            <Link href="/vendor/contracts" className={btnOutline}>My Contracts</Link>
          </>
        }
      />
      {error && <Notice kind="error">{error}</Notice>}
      {notice && <Notice kind="success">{notice}</Notice>}

      {data.isPrincipal ? (
        <form onSubmit={invite} className={panel} aria-labelledby="invite-heading">
          <h2 id="invite-heading" className={panelTitle}>Invite a team member</h2>
          <p className="mt-1 text-sm text-slate-600">
            They join {data.company.name} only — not iVIbeZ staff, and not any
            other company. The invitation link expires in 7 days.
          </p>
          <div className="grid gap-4 sm:grid-cols-[1fr_1fr_180px_auto] sm:items-end">
            <div>
              <label htmlFor="team-invite-name" className={label}>Name (optional)</label>
              <input
                id="team-invite-name" name="name" type="text" autoComplete="name"
                className={input} value={name} onChange={(e) => setName(e.target.value)}
                placeholder="Their name"
              />
            </div>
            <div>
              <label htmlFor="team-invite-email" className={label}>Email</label>
              <input
                id="team-invite-email" name="email" type="email" required
                autoComplete="email" className={input} value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="person@example.com"
              />
            </div>
            <div>
              <label htmlFor="team-invite-role" className={label}>Team role</label>
              <select
                id="team-invite-role" name="team_role" className={input} value={teamRole}
                onChange={(e) => setTeamRole(e.target.value as typeof teamRole)}
              >
                <option value="team_member">Team member</option>
                <option value="team_lead">Team lead</option>
              </select>
            </div>
            <button type="submit" disabled={sending} className={btnGreenLg}>
              {sending ? "Sending…" : "Send invitation"}
            </button>
          </div>
        </form>
      ) : (
        <Notice kind="info">
          You are on {data.company.name}&rsquo;s team as{" "}
          {ROLE_LABEL[(data.myTeamRole as Member["teamRole"]) ?? "team_member"]?.toLowerCase() ??
            "team member"}
          . Only the company&rsquo;s main login can invite or manage team members.
        </Notice>
      )}

      <section className={panel} aria-labelledby="team-members-heading">
        <h2 id="team-members-heading" className={panelTitle}>
          Team members ({data.members.length})
        </h2>
        {data.members.length === 0 ? (
          <Empty text="No team members yet." />
        ) : (
          <ul className="mt-3 divide-y">
            {data.members.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-3 py-3">
                <span className="min-w-0">
                  <span className="block truncate font-semibold text-[#0a1f44]">
                    {m.name || m.email || "Team member"}
                    {m.isYou && <span className="ml-2 text-xs font-normal text-slate-500">(you)</span>}
                  </span>
                  {m.email && m.name && (
                    <span className="block truncate text-sm text-slate-500">{m.email}</span>
                  )}
                </span>
                <span className="ml-auto flex flex-wrap items-center gap-2">
                  <Badge text={ROLE_LABEL[m.teamRole]} />
                  {m.joinedAt && (
                    <span className="text-xs text-slate-500">joined {fmtDate(m.joinedAt)}</span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {data.isPrincipal && (
        <section className={panel} aria-labelledby="team-invites-heading">
          <h2 id="team-invites-heading" className={panelTitle}>Invitations</h2>
          {pendingInvites.length === 0 && pastInvites.length === 0 ? (
            <Empty text="No invitations yet. Invite your first team member above." />
          ) : (
            <ul className="mt-3 divide-y">
              {[...pendingInvites, ...pastInvites].map((inv) => {
                const open = openInviteId === inv.id;
                const actionable = inv.status === "pending" || inv.status === "expired";
                return (
                  <li key={inv.id}>
                    <div
                      onClick={() => setOpenInviteId(open ? null : inv.id)}
                      className={`flex cursor-pointer flex-wrap items-center gap-2 py-3 hover:bg-emerald-50/50 ${open ? "bg-emerald-50" : ""}`}
                    >
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpenInviteId(open ? null : inv.id);
                        }}
                        aria-expanded={open}
                        aria-label={`Open invitation for ${inv.email}`}
                        className="min-h-6 min-w-0 truncate text-left font-semibold text-[#0a1f44] hover:underline"
                      >
                        {inv.inviteeName ? `${inv.inviteeName} · ` : ""}{inv.email}
                      </button>
                      <Badge text={ROLE_LABEL[inv.teamRole]} />
                      <Badge text={inv.status} />
                      <span className="text-xs text-slate-500">
                        {fmtDate(inv.createdAt)}
                        {inv.expiresAt && actionable ? ` · expires ${fmtDate(inv.expiresAt)}` : ""}
                        {inv.resendCount > 0 ? ` · resent ${inv.resendCount}×` : ""}
                      </span>
                    </div>
                    {open && (
                      <div className="border-t border-slate-100 bg-slate-50 px-4 py-3">
                        <p className="text-sm text-slate-600">
                          Invitation for {inv.email} as {ROLE_LABEL[inv.teamRole].toLowerCase()} —{" "}
                          {inv.status}
                          {inv.lastEmailStatus ? ` · last email: ${inv.lastEmailStatus}` : ""}.
                        </p>
                        {actionable && (
                          <p className="mt-3 flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => resend(inv)}
                              disabled={busyId === inv.id}
                              className={btnOutline}
                            >
                              {busyId === inv.id ? "Working…" : "Resend invitation"}
                            </button>
                            <button
                              type="button"
                              onClick={() => revoke(inv)}
                              disabled={busyId === inv.id}
                              className={btnOutline}
                            >
                              Revoke invitation
                            </button>
                          </p>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

export default function VendorTeamPage() {
  return (
    <ProtectedPage permission="viewContracts">
      <TeamPageInner />
    </ProtectedPage>
  );
}
