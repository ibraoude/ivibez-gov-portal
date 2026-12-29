'use client';

// Invite People for the Organization page: sends the invitation email
// directly from the app (Resend via /api/invitations/create) — no
// Outlook/mailto. Owner/admin (or platform admin) only; the API
// enforces the same rule server-side.

import { useCallback, useEffect, useState } from 'react';
import { RefreshCcw, Send, UserPlus, X, XCircle } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { getRecaptchaToken } from '@/lib/security/recaptcha-client';
import { useDialog } from '@/app/components/backoffice/shared';

export type InviteOrgOption = { id: string; name: string | null };

type InviteRow = {
  id: string;
  email: string;
  invitee_name: string | null;
  role: string;
  invited_by: string | null;
  inviter_name: string | null;
  created_at: string | null;
  expires_at: string | null;
  accepted_at: string | null;
  revoked_at: string | null;
  resend_count: number;
  last_resent_at: string | null;
  last_email_status: string | null;
};

type InviteStatus = 'pending' | 'accepted' | 'expired' | 'revoked';

function inviteStatus(inv: InviteRow): InviteStatus {
  if (inv.revoked_at) return 'revoked';
  if (inv.accepted_at) return 'accepted';
  if (!inv.expires_at || new Date(inv.expires_at).getTime() <= Date.now()) return 'expired'; // null expiry = expired
  return 'pending';
}

const STATUS_STYLES: Record<InviteStatus, string> = {
  pending: 'bg-amber-50 text-amber-700 ring-amber-200',
  accepted: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  expired: 'bg-gray-100 text-gray-700 ring-gray-200',
  revoked: 'bg-rose-50 text-rose-700 ring-rose-200',
};

const ROLE_OPTIONS = [
  { value: 'member', label: 'Member (team)' },
  { value: 'manager', label: 'Manager' },
  { value: 'admin', label: 'Admin (owner invites only)' },
  { value: 'client', label: 'Client' },
  { value: 'vendor', label: 'Contractor / vendor' },
] as const;

function formatDate(v: string | null) {
  if (!v) return '—';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString();
}

async function parseJsonOrText(res: Response) {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { error: text };
  }
}

export default function OrgInvitePeople({
  orgId,
  orgName,
  orgOptions,
  canInvite,
}: {
  orgId: string;
  orgName: string | null;
  /** All orgs the viewer may pick from (platform admin); omit/single = fixed org. */
  orgOptions?: InviteOrgOption[];
  canInvite: boolean;
}) {
  const supabase = createClient();
  const [pending, setPending] = useState<InviteRow[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const modalRef = useDialog(modalOpen, () => setModalOpen(false));
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<string>('member');
  const [targetOrgId, setTargetOrgId] = useState(orgId);
  const [sending, setSending] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => setTargetOrgId(orgId), [orgId]);

  const loadPending = useCallback(async () => {
    if (!canInvite) return;
    setLoadingList(true);
    setListError(null);
    // Tracking columns exist after migration 0012; fall back without
    // them so the list still works before the migration is run.
    const full =
      'id, email, invitee_name, role, invited_by, created_at, expires_at, accepted_at, revoked_at, resend_count, last_resent_at, last_email_status';
    const basic =
      'id, email, role, invited_by, created_at, expires_at, accepted_at, revoked_at';
    let { data, error } = await supabase
      .from('invitations')
      .select(full)
      .eq('org_id', orgId)
      .order('created_at', { ascending: false })
      .limit(50);
    if (error) {
      const retry = await supabase
        .from('invitations')
        .select(basic)
        .eq('org_id', orgId)
        .order('created_at', { ascending: false })
        .limit(50);
      data = (retry.data ?? []).map((r: any) => ({
        ...r,
        invitee_name: null,
        resend_count: 0,
        last_resent_at: null,
        last_email_status: null,
      }));
      error = retry.error;
    }
    if (error) {
      setLoadingList(false);
      setListError(error.message);
      setPending([]);
      return;
    }
    const rows = (data ?? []) as InviteRow[];
    // Invited-by display names (full name, never email prefix).
    const inviterIds = [...new Set(rows.map((r) => r.invited_by).filter(Boolean))] as string[];
    let nameById: Record<string, string> = {};
    if (inviterIds.length) {
      const { data: profs } = await supabase
        .from('profiles')
        .select('id, full_name, first_name, last_name, email')
        .in('id', inviterIds);
      nameById = Object.fromEntries(
        (profs ?? []).map((pr: any) => [
          pr.id,
          pr.full_name ||
            [pr.first_name, pr.last_name].filter(Boolean).join(' ') ||
            pr.email ||
            '—',
        ])
      );
    }
    setLoadingList(false);
    setPending(rows.map((r) => ({ ...r, inviter_name: r.invited_by ? nameById[r.invited_by] ?? null : null })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId, canInvite]);

  useEffect(() => {
    void loadPending();
  }, [loadPending]);

  async function authHeaders() {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    return {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
  }

  async function sendInvite(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    const cleanEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setFormError('Enter a valid email address.');
      return;
    }
    setSending(true);
    try {
      let captchaToken: string | undefined;
      try {
        captchaToken = await getRecaptchaToken('invite_create');
      } catch {
        setFormError(
          'Security verification could not load on this site. Refresh and try again; if it keeps happening, the reCAPTCHA key/domain needs fixing.'
        );
        return;
      }
      const res = await fetch('/api/invitations/create', {
        method: 'POST',
        headers: await authHeaders(),
        body: JSON.stringify({
          name: name.trim() || undefined,
          email: cleanEmail,
          role,
          org_id: targetOrgId,
          captchaToken,
        }),
      });
      const payload: any = await parseJsonOrText(res);
      if (!res.ok) {
        setFormError(payload?.error || `Invite failed (${res.status}).`);
        return;
      }
      setModalOpen(false);
      setName('');
      setEmail('');
      setRole('member');
      setNotice({
        type: payload?.email_status === 'sent' ? 'success' : 'error',
        text:
          payload?.email_status === 'sent'
            ? `Invitation email sent to ${cleanEmail} from the app.`
            : `Invitation created for ${cleanEmail}, but the email was not sent (${payload?.email_status ?? 'unknown'}). Check Resend / Email Log, then use Resend below.`,
      });
      await loadPending();
    } catch {
      setFormError('Network error sending the invitation. Try again.');
    } finally {
      setSending(false);
    }
  }

  async function resend(id: string, inviteEmail: string) {
    setBusyId(id);
    setNotice(null);
    try {
      const res = await fetch(`/api/invitations/${id}/resend`, {
        method: 'POST',
        headers: await authHeaders(),
      });
      const payload: any = await parseJsonOrText(res);
      if (!res.ok) {
        setNotice({ type: 'error', text: payload?.error || `Resend failed (${res.status}).` });
        return;
      }
      setNotice({
        type: payload?.email_status === 'sent' ? 'success' : 'error',
        text:
          payload?.email_status === 'sent'
            ? `Invitation re-sent to ${inviteEmail}.`
            : `Invite link refreshed, but the email was not sent (${payload?.email_status ?? 'unknown'}). Check Resend / Email Log.`,
      });
      await loadPending();
    } finally {
      setBusyId(null);
    }
  }

  async function revoke(id: string, inviteEmail: string) {
    if (!window.confirm(`Revoke the pending invitation for ${inviteEmail}? The link will stop working.`)) return;
    setBusyId(id);
    setNotice(null);
    try {
      const res = await fetch(`/api/invitations/${id}/revoke`, {
        method: 'POST',
        headers: await authHeaders(),
      });
      const payload: any = await parseJsonOrText(res);
      if (!res.ok) {
        setNotice({ type: 'error', text: payload?.error || `Revoke failed (${res.status}).` });
        return;
      }
      setNotice({ type: 'success', text: `Invitation for ${inviteEmail} revoked.` });
      await loadPending();
    } finally {
      setBusyId(null);
    }
  }

  if (!canInvite) {
    return (
      <p className="text-sm text-gray-500">
        Only the organization owner or an admin can invite people.
      </p>
    );
  }

  const showOrgPicker = (orgOptions?.length ?? 0) > 1;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => {
            setFormError(null);
            setModalOpen(true);
          }}
          className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white shadow hover:bg-emerald-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
        >
          <UserPlus className="h-4 w-4" aria-hidden="true" /> Invite People
        </button>
        <span className="text-sm text-gray-500">
          The invitation email is sent directly from the app — no Outlook needed.
        </span>
      </div>

      {notice && (
        <div
          role={notice.type === 'error' ? 'alert' : 'status'}
          className={`rounded-lg border p-3 text-sm ${
            notice.type === 'success'
              ? 'border-green-200 bg-green-50 text-green-800'
              : 'border-red-200 bg-red-50 text-red-800'
          }`}
        >
          {notice.text}
        </div>
      )}

      <div>
        <h3 className="text-sm font-semibold text-gray-800">
          Invitations{orgName ? ` — ${orgName}` : ''}
        </h3>
        {loadingList ? (
          <p className="mt-2 text-sm text-gray-500">Loading invitations…</p>
        ) : listError ? (
          <p role="alert" className="mt-2 text-sm text-red-700">
            Could not load invitations: {listError}
          </p>
        ) : pending.length === 0 ? (
          <p className="mt-2 text-sm text-gray-500">No invitations yet.</p>
        ) : (
          <ul className="mt-2 divide-y divide-gray-100 rounded-xl border">
            {pending.map((inv) => {
              const status = inviteStatus(inv);
              const actionable = status === 'pending' || status === 'expired';
              return (
                <li key={inv.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-gray-900">
                      {inv.invitee_name ? `${inv.invitee_name} · ` : ''}
                      {inv.email}
                    </div>
                    <div className="text-xs text-gray-500">
                      Role: {inv.role} · Invited by {inv.inviter_name ?? '—'} ·{' '}
                      {formatDate(inv.created_at)}
                      {status === 'accepted' && <> · Accepted {formatDate(inv.accepted_at)}</>}
                      {status === 'revoked' && <> · Revoked {formatDate(inv.revoked_at)}</>}
                      {status === 'pending' && <> · Expires {formatDate(inv.expires_at)}</>}
                      {status === 'expired' && <> · Expired {formatDate(inv.expires_at)} — resend to renew</>}
                      {(inv.resend_count ?? 0) > 0 && (
                        <> · Resent {inv.resend_count}× (last {formatDate(inv.last_resent_at)})</>
                      )}
                      {inv.last_email_status && <> · Email: {inv.last_email_status}</>}
                    </div>
                  </div>
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-medium capitalize ring-1 ring-inset ${STATUS_STYLES[status]}`}
                  >
                    {status}
                  </span>
                  {actionable && (
                    <>
                      <button
                        type="button"
                        disabled={busyId === inv.id}
                        onClick={() => resend(inv.id, inv.email)}
                        className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-gray-500 px-3 py-1.5 text-sm shadow-sm hover:bg-gray-50 disabled:opacity-60"
                        aria-label={`Resend invitation to ${inv.email}`}
                      >
                        <RefreshCcw className="h-4 w-4" aria-hidden="true" /> Resend
                      </button>
                      <button
                        type="button"
                        disabled={busyId === inv.id}
                        onClick={() => revoke(inv.id, inv.email)}
                        className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-gray-500 px-3 py-1.5 text-sm text-red-700 shadow-sm hover:bg-red-50 disabled:opacity-60"
                        aria-label={`Revoke invitation for ${inv.email}`}
                      >
                        <XCircle className="h-4 w-4" aria-hidden="true" /> Revoke
                      </button>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4">
          <div
            ref={modalRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="invite-people-title"
            tabIndex={-1}
            className="max-h-[92dvh] w-full overflow-y-auto rounded-t-2xl bg-white p-6 shadow-xl sm:max-w-md sm:rounded-2xl"
          >
            <div className="flex items-start justify-between gap-4">
              <h2 id="invite-people-title" className="text-lg font-semibold">
                Invite People
              </h2>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-gray-500 shadow-sm hover:bg-gray-50"
                aria-label="Close invite dialog"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
            <p className="mt-1 text-sm text-gray-500">
              We email them an invitation link from the app. It expires in 7 days.
            </p>

            <form onSubmit={sendInvite} className="mt-4 space-y-4">
              <label className="block">
                <span className="mb-1 block text-sm font-medium text-gray-700">Name</span>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g., Jane Smith"
                  autoComplete="name"
                  maxLength={120}
                  className="min-h-11 w-full rounded-lg border border-gray-500 px-3 py-2 shadow-sm focus:ring-2 focus:ring-emerald-700"
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-sm font-medium text-gray-700">Email *</span>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  autoComplete="email"
                  className="min-h-11 w-full rounded-lg border border-gray-500 px-3 py-2 shadow-sm focus:ring-2 focus:ring-emerald-700"
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-sm font-medium text-gray-700">Role *</span>
                <select
                  value={role}
                  onChange={(e) => setRole(e.target.value)}
                  className="min-h-11 w-full rounded-lg border border-gray-500 bg-white px-3 py-2 shadow-sm focus:ring-2 focus:ring-emerald-700"
                >
                  {ROLE_OPTIONS.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </label>
              {showOrgPicker ? (
                <label className="block">
                  <span className="mb-1 block text-sm font-medium text-gray-700">Organization *</span>
                  <select
                    value={targetOrgId}
                    onChange={(e) => setTargetOrgId(e.target.value)}
                    className="min-h-11 w-full rounded-lg border border-gray-500 bg-white px-3 py-2 shadow-sm focus:ring-2 focus:ring-emerald-700"
                  >
                    {orgOptions!.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name ?? o.id}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <p className="text-sm text-gray-600">
                  Organization: <strong>{orgName ?? '—'}</strong>
                </p>
              )}

              {formError && (
                <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
                  {formError}
                </div>
              )}

              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="submit"
                  disabled={sending}
                  className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white shadow hover:bg-emerald-800 disabled:opacity-60"
                >
                  <Send className="h-4 w-4" aria-hidden="true" />
                  {sending ? 'Sending…' : 'Send invitation'}
                </button>
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="min-h-11 rounded-lg border border-gray-500 px-4 py-2 text-sm shadow-sm hover:bg-gray-50"
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
