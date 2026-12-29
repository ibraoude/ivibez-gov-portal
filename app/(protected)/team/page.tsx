"use client";

// Team: org members + pending invitations.
// Visibility (0016): owner/admin see the full list (incl. email) and can
// invite/revoke. Manager/member get a directory-only list from
// profiles_directory — names, roles, avatars; no email/phone/address, no
// member count, and only their own profile is linked (detail is
// self/admin-only). Invitations (which carry email addresses) are queried
// for admin only. RLS enforces the same server-side.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  supabase, useProfile, input, label, btnPrimary, btnGhost, card,
  PageHeader, Badge, Empty, ErrorNote, fmtDate,
} from "@/app/components/backoffice/shared";
import { Avatar } from "@/app/components/backoffice/profile-photo";
import { displayName, hasRealName } from "@/lib/display-name";
import {
  generateInvitationTokenClient,
  hashInvitationTokenClient,
  isMissingTokenHashColumnClient,
} from "@/lib/invitations/token-client";

type Member = {
  id: string; full_name: string | null; first_name: string | null;
  last_name: string | null; email: string | null; role: string | null;
  avatar_url?: string | null;
};
type Invite = {
  id: string; email: string; role: string;
  created_at: string | null; expires_at: string | null;
  accepted_at: string | null; revoked_at: string | null;
};

const INVITE_ROLES = ["member", "manager", "client", "vendor"] as const;

function inviteStatus(r: Invite) {
  if (r.revoked_at) return "revoked";
  if (r.accepted_at) return "accepted";
  if (!r.expires_at || new Date(r.expires_at).getTime() <= Date.now()) return "expired";
  return "pending";
}

export default function TeamPage() {
  const router = useRouter();
  const { profile, loading } = useProfile();
  const [openInviteId, setOpenInviteId] = useState<string | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<(typeof INVITE_ROLES)[number]>("member");
  const [inviting, setInviting] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [lastLink, setLastLink] = useState("");
  const [loaded, setLoaded] = useState(false);

  const canManage = Boolean(profile?.isAdmin); // owner/admin/platform only (0015 M8)

  const load = useCallback(async () => {
    if (!profile?.org_id) { setLoaded(true); return; }
    if (profile.isAdmin) {
      const { data, error: err } = await supabase
        .from("profiles")
        .select("id,full_name,first_name,last_name,email,role")
        .eq("org_id", profile.org_id)
        .order("full_name", { ascending: true });
      if (err) setError(err.message);
      else {
        const rows = (data ?? []) as Member[];
        const { data: profs } = await supabase
          .from("profiles_directory")
          .select("id, avatar_url")
          .eq("org_id", profile.org_id);
        const photos: Record<string, string | null> = {};
        (profs ?? []).forEach((p: { id: string; avatar_url: string | null }) => {
          photos[p.id] = p.avatar_url;
        });
        setMembers(rows.map((m) => ({ ...m, avatar_url: photos[m.id] ?? null })));
      }
    }
    // Non-admins get no roster at all: nav is owner/admin only, and
    // employees must not see other people's PII or the headcount,
    // clients/vendors only their own records. (profiles_directory
    // itself is staff-scoped in migration 0030.)

    if (profile.isAdmin) {
      const { data: inv, error: invErr } = await supabase
        .from("invitations")
        .select("id,email,role,created_at,expires_at,accepted_at,revoked_at")
        .eq("org_id", profile.org_id)
        .order("created_at", { ascending: false })
        .limit(100);
      if (invErr) setError(invErr.message);
      else setInvites(inv ?? []);
    }
    setLoaded(true);
  }, [profile]);

  useEffect(() => {
    if (profile) load();
  }, [profile, load]);

  async function invite(e: React.FormEvent) {
    e.preventDefault();
    if (!profile?.org_id || !canManage) return;
    const normalized = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
      setError("Enter a valid email address.");
      return;
    }
    setInviting(true);
    setError("");
    setNotice("");
    setLastLink("");
    // M7: store only sha256(token) in token_hash (token = null); the
    // raw token lives solely in the accept link shown below. Pre-0015
    // projects (no token_hash column) fall back to plaintext token.
    const token = generateInvitationTokenClient();
    const baseRow = {
      org_id: profile.org_id,
      email: normalized,
      role,
      invited_by: profile.id,
      expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    };
    const selectCols = "id,email,role,created_at,expires_at,accepted_at,revoked_at";
    let { data, error: err } = await supabase
      .from("invitations")
      .insert({ ...baseRow, token: null, token_hash: await hashInvitationTokenClient(token) } as never)
      .select(selectCols)
      .single();
    if (err && isMissingTokenHashColumnClient(err)) {
      ({ data, error: err } = await supabase
        .from("invitations")
        .insert({ ...baseRow, token })
        .select(selectCols)
        .single());
    }
    setInviting(false);
    if (err) {
      setError(err.message);
      return;
    }
    setInvites((prev) => [data as Invite, ...prev]);
    setEmail("");
    setNotice(`Invitation created for ${normalized} (${role}). No email is sent automatically — share the accept link below.`);
    if (data) {
      setLastLink(`${window.location.origin}/invite/accept?token=${token}`);
    }
  }

  async function revoke(inv: Invite) {
    setRevokingId(inv.id);
    setError("");
    // Clear both token columns so the link dies with the revocation
    // (pre-0015 fallback without token_hash).
    let { error: err } = await supabase
      .from("invitations")
      .update({ revoked_at: new Date().toISOString(), token: null, token_hash: null } as never)
      .eq("id", inv.id);
    if (err && isMissingTokenHashColumnClient(err)) {
      ({ error: err } = await supabase
        .from("invitations")
        .update({ revoked_at: new Date().toISOString(), token: null })
        .eq("id", inv.id));
    }
    setRevokingId(null);
    if (err) { setError(err.message); return; }
    setInvites((prev) =>
      prev.map((x) => (x.id === inv.id ? { ...x, revoked_at: new Date().toISOString() } : x))
    );
  }

  if (loading || !loaded) return <p className="p-8 text-slate-500">Loading…</p>;

  if (profile && !canManage) {
    return (
      <div className="w-full min-w-0">
        <PageHeader title="Team" />
        <div className={card}>
          <p className="text-sm text-slate-600">
            The team roster is owner/admin only. Your own profile is under My Profile.
          </p>
        </div>
      </div>
    );
  }

  if (!profile?.org_id) {
    return (
      <div className="w-full min-w-0">
        <PageHeader title="Team" />
        <div className={card}>
          <p className="text-sm text-slate-600">
            Your account is not attached to an organization yet, so there is no
            team to show. Join an organization first, then come back here.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full min-w-0">
      <PageHeader
        title="Team"
        sub="People in your organization. Select a person to open their profile; invite people and manage pending invitations below."
      />
      {canManage && (
        <p className="mb-6 flex flex-wrap gap-2">
          <Link href="/dashboard/members" className={`${btnGhost} inline-flex min-h-11 items-center`}>
            Roles &amp; member removal
          </Link>
          <Link href="/settings/users" className={`${btnGhost} inline-flex min-h-11 items-center`}>
            Edit user profiles
          </Link>
          <Link href="/invitations" className={`${btnGhost} inline-flex min-h-11 items-center`}>
            Invitation management (resend / export)
          </Link>
        </p>
      )}
      <ErrorNote error={error} />
      {notice && (
        <p role="status" className="mb-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </p>
      )}
      {lastLink && (
        <p className="mb-4 break-all rounded border border-slate-200 bg-white px-4 py-3 text-sm">
          Accept link:{" "}
          <a href={lastLink} className="font-medium text-emerald-700 underline">{lastLink}</a>
        </p>
      )}

      {canManage && (
        <form onSubmit={invite} className={`${card} mb-6`}>
          <h2 className="text-lg font-bold text-[#0a1f44]">Invite a team member</h2>
          <div className="grid gap-4 sm:grid-cols-[1fr_180px_auto] sm:items-end">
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
              <label htmlFor="team-invite-role" className={label}>Role</label>
              <select
                id="team-invite-role" name="role" className={input} value={role}
                onChange={(e) => setRole(e.target.value as (typeof INVITE_ROLES)[number])}
              >
                {INVITE_ROLES.map((r) => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </select>
            </div>
            <button type="submit" disabled={inviting} className={`${btnPrimary} min-h-11`}>
              {inviting ? "Inviting…" : "Send invitation"}
            </button>
          </div>
        </form>
      )}

      <section aria-labelledby="team-members" className={`${card} mb-6 p-0`}>
        <h2 id="team-members" className="px-5 pt-5 text-lg font-bold text-[#0a1f44]">
          Members{canManage ? ` (${members.length})` : ""}
        </h2>
        {members.length === 0 ? (
          <Empty text="No members found in your organization." />
        ) : (
          <ul className="mt-3 divide-y">
            {members.map((m) => {
              // Detail pages are self/admin-only; other people's names are
              // plain text for manager/member.
              const canOpen = canManage || m.id === profile.id;
              const identity = (
                <>
                  <Avatar name={displayName(m)} photo={m.avatar_url} />
                  <span className={`font-semibold text-[#0a1f44] ${canOpen ? "underline" : ""}`}>
                    {displayName(m, "Unnamed member")}
                  </span>
                </>
              );
              return (
                <li key={m.id}
                  onClick={canOpen ? () => router.push(`/team/${m.id}`) : undefined}
                  className={`flex flex-wrap items-center gap-3 px-5 py-4 ${canOpen ? "cursor-pointer hover:bg-emerald-50/50" : ""}`}>
                  {canOpen ? (
                    <Link
                      href={`/team/${m.id}`}
                      className="flex min-h-11 items-center gap-3"
                      aria-label={`Open profile for ${displayName(m, "team member")}`}
                    >
                      {identity}
                    </Link>
                  ) : (
                    <span className="flex min-h-11 items-center gap-3">{identity}</span>
                  )}
                  {m.role && <Badge text={m.role} />}
                  {m.id === profile.id && <span className="text-xs text-slate-500">(you)</span>}
                  {canManage && hasRealName(m) && m.email && (
                    <span className="ml-auto truncate text-sm text-slate-500">{m.email}</span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {canManage && (
        <section aria-labelledby="team-invites" className={`${card} p-0`}>
          <h2 id="team-invites" className="px-5 pt-5 text-lg font-bold text-[#0a1f44]">
            Invitations
          </h2>
          {invites.length === 0 ? (
            <Empty text="No invitations yet." />
          ) : (
            <ul className="mt-3 divide-y">
              {invites.map((inv) => {
                const status = inviteStatus(inv);
                const open = openInviteId === inv.id;
                return (
                  <li key={inv.id}>
                    <div
                      onClick={() => setOpenInviteId(open ? null : inv.id)}
                      className={`flex cursor-pointer flex-wrap items-center gap-2 px-5 py-4 hover:bg-emerald-50/50 ${open ? "bg-emerald-50" : ""}`}
                    >
                      <button type="button"
                        onClick={(e) => { e.stopPropagation(); setOpenInviteId(open ? null : inv.id); }}
                        aria-expanded={open}
                        aria-label={`Open invitation for ${inv.email}`}
                        className="min-h-6 text-left font-semibold text-[#0a1f44] hover:underline">
                        {inv.email}
                      </button>
                      <Badge text={inv.role} />
                      <Badge text={status} />
                      <span className="text-xs text-slate-500">
                        {fmtDate(inv.created_at)}
                        {inv.expires_at ? ` · expires ${fmtDate(inv.expires_at)}` : ""}
                      </span>
                    </div>
                    {open && (
                      <div className="border-t border-slate-100 bg-slate-50 px-5 py-3">
                        <p className="text-sm text-slate-600">
                          Invitation for {inv.email} as {inv.role} — {status}
                          {inv.expires_at ? `, expires ${fmtDate(inv.expires_at)}` : ""}.
                          Resend and export are in Invitation management.
                        </p>
                        {status === "pending" && (
                          <p className="mt-2">
                            <button
                              type="button"
                              onClick={() => revoke(inv)}
                              disabled={revokingId === inv.id}
                              className={`${btnGhost} min-h-11`}
                            >
                              {revokingId === inv.id ? "Revoking…" : "Revoke invitation"}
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
