
'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import ProtectedPage from "@/components/auth/ProtectedPage";
import {
  Loader2,
  Filter,
  Search,
  Plus,
  Send,
  XCircle,
  RefreshCcw,
  Download,
} from 'lucide-react';
import { getPermissions } from '@/lib/permissions/roles';
import { useDialog } from '@/app/components/backoffice/shared';

type Role = 'owner' | 'admin' | 'manager' | 'auditor' | 'client' | 'member' | 'viewer';
type AllowedRole = Extract<Role, 'owner' | 'admin' | 'manager' | 'auditor' | 'client' | 'member' | 'viewer'>;

type Invitation = {
  id: string;
  org_id: string;
  email: string;
  role: string;
  invited_by: string;
  created_at: string;
  expires_at?: string | null;
  accepted_at?: string | null;
  revoked_at?: string | null;
  inviter?: { email?: string } | null; // display label: inviter name from profiles_directory
  org_name?: string | null; // mapped from organizations
};

type Organization = { id: string; name: string };

type InviteStatus = 'pending' | 'accepted' | 'revoked' | 'expired';

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

/* -------------------- date utils (null-safe) -------------------- */
function toDateSafe(v: string | number | Date | null | undefined): Date | null {
  if (v == null) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}
function formatDateSafe(
  v: string | number | Date | null | undefined,
  options: Intl.DateTimeFormatOptions = {}
): string {
  const d = toDateSafe(v);
  return d ? d.toLocaleString(undefined, options) : '—';
}

/* -------------------- parse helper (robust) -------------------- */
async function parseJsonOrText(res: Response) {
  const ct = res.headers.get('content-type') || '';
  const text = await res.text(); // always read once
  if (ct.includes('application/json')) {
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      return { nonJson: true, body: text };
    }
  }
  return { nonJson: true, body: text };
}

/* -------------------- status compute -------------------- */
function computeStatus(inv: Invitation): InviteStatus {
  if (inv.revoked_at) return 'revoked';
  if (inv.accepted_at) return 'accepted';
  const exp = toDateSafe(inv.expires_at);
  if (!exp || exp.getTime() <= Date.now()) return 'expired'; // null expiry = expired
  return 'pending';
}

/* -------------------- tag styles -------------------- */
const statusStyles: Record<InviteStatus, string> = {
  pending:
    'bg-amber-50 text-amber-700 ring-1 ring-inset ring-amber-200 dark:bg-amber-400/10 dark:text-amber-300 dark:ring-amber-400/20',
  accepted:
    'bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-200 dark:bg-emerald-400/10 dark:text-emerald-300 dark:ring-emerald-400/20',
  revoked:
    'bg-rose-50 text-rose-700 ring-1 ring-inset ring-rose-200 dark:bg-rose-400/10 dark:text-rose-300 dark:ring-rose-400/20',
  expired:
    'bg-gray-100 text-gray-700 ring-1 ring-inset ring-gray-200 dark:bg-white/5 dark:text-gray-300 dark:ring-white/10',
};

export default function InvitationManagementPage() {
  return (
    <ProtectedPage permission="inviteUsers">
      <InvitationManagementPageContent />
    </ProtectedPage>
  );
}
function InvitationManagementPageContent() {
  const supabase = createClient();
  const router = useRouter();

  // role
  const [role, setRole] = useState<Role | null>(null);
  const permissions = getPermissions(role);
  const canAdmin = permissions?.inviteUsers;

  // data + paging
  const [rows, setRows] = useState<Invitation[]>([]);
  const [total, setTotal] = useState<number>(0);
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(10);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  // filters
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'' | InviteStatus>('');

  // ui state
  const [loading, setLoading] = useState(true);
  const [loadingList, setLoadingList] = useState(false);
  const [creating, setCreating] = useState(false);
  const [resendingId, setResendingId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  // create modal
  const [modalOpen, setModalOpen] = useState(false);
  const modalRef = useDialog(modalOpen, () => setModalOpen(false));
  const [newEmail, setNewEmail] = useState('');
  const [newRole, setNewRole] = useState<AllowedRole>('viewer');
  const [targetOrg, setTargetOrg] = useState<string>(''); // selected organization id
  // Organization typeahead: start typing to filter, or open the dropdown.
  // Platform admins see every organization; everyone else sees their own
  // (the create API enforces the same rule server-side).
  const [orgs, setOrgs] = useState<Organization[]>([]);
  const [ownOrgId, setOwnOrgId] = useState<string>('');
  const [orgQuery, setOrgQuery] = useState('');
  const [orgListOpen, setOrgListOpen] = useState(false);
  const [orgHighlight, setOrgHighlight] = useState(0);
  const orgInputRef = useRef<HTMLInputElement>(null);
  const selectedOrg = orgs.find((o) => o.id === targetOrg) ?? null;
  const orgMatches = useMemo(() => {
    const q = orgQuery.trim().toLowerCase();
    const list = q ? orgs.filter((o) => o.name.toLowerCase().includes(q)) : orgs;
    return list.slice(0, 50);
  }, [orgs, orgQuery]);

  function pickOrg(org: Organization) {
    setTargetOrg(org.id);
    setOrgQuery(org.name);
    setOrgListOpen(false);
  }

  useEffect(() => {
    const init = async () => {
      try {
        const { data: authData } = await supabase.auth.getUser();

        if (!authData?.user) {
          router.replace('/login');
          return;
        }

        const { data: p } = await supabase
          .from('profiles')
          .select('role, org_id')
          .eq('id', authData.user.id)
          .single();

        setRole((p?.role ?? 'viewer') as Role);
        if (p?.org_id) setOwnOrgId(p.org_id);

        const [{ data: platformAdmin }, { data: appAdmin }, { data: adminUser }, { data: orgRows }] =
          await Promise.all([
            supabase.from('platform_admins').select('user_id')
              .eq('user_id', authData.user.id).maybeSingle(),
            supabase.from('app_admins').select('user_id')
              .eq('user_id', authData.user.id).maybeSingle(),
            supabase.from('admin_users').select('user_id')
              .eq('user_id', authData.user.id).limit(1).maybeSingle(),
            supabase.from('organizations').select('id, name').order('name'),
          ]);
        const isPlatformAdmin = Boolean(platformAdmin || appAdmin || adminUser);
        const visibleOrgs = ((orgRows ?? []) as Organization[]).filter(
          (o) => isPlatformAdmin || o.id === p?.org_id
        );
        setOrgs(visibleOrgs);
        // Preselect the inviter's own organization so its name shows.
        const own = visibleOrgs.find((o) => o.id === p?.org_id);
        if (own) { setTargetOrg(own.id); setOrgQuery(own.name); }
        await fetchInvitations(true, 1);
      } finally {
        setLoading(false);
      }
    };

    void init();
  }, [router]);

  async function fetchInvitations(reset = false, newPage?: number) {
    setLoadingList(true);
    try {
      const currentPage = reset ? 1 : newPage ?? page;
      const from = (currentPage - 1) * pageSize;
      const to = from + pageSize - 1;

      let query = supabase
        .from('invitations')
        .select('id, org_id, email, role, invited_by, created_at, expires_at, accepted_at, revoked_at', {
          count: 'exact',
        })
        .order('created_at', { ascending: false })
        .range(from, to);

      // filter by status
      if (statusFilter) {
        if (statusFilter === 'pending') {
          query = query.is('accepted_at', null).is('revoked_at', null);
        } else if (statusFilter === 'accepted') {
          query = query.not('accepted_at', 'is', null);
        } else if (statusFilter === 'revoked') {
          query = query.not('revoked_at', 'is', null);
        } else if (statusFilter === 'expired') {
          // We can only compute expired client-side unless you add a generated column;
          // leave as general fetch; we’ll compute status below
        }
      }

      // search by email
      if (search.trim()) {
        const term = search.trim().replace(/[\\%_]/g, '\\$&');
        query = query.ilike('email', `%${term}%`);
      }

      const { data, error, count } = await query.returns<Invitation[]>();

      if (error) {
        console.error('invitations fetch error:', error.message);
        setRows([]);
        setTotal(0);
      } else {
        const list = (data ?? []) as Invitation[];

        // Map inviter names via profiles_directory (0016: base profiles
        // are self/admin-only, so a manager inviter's email lookup would
        // return nothing; names are the directory-safe label).
        const inviterIds = [...new Set(list.map((r) => r.invited_by).filter(Boolean))] as string[];
        let inviterEmailById: Record<string, string> = {};
        if (inviterIds.length) {
          const { data: profs } = await supabase
            .from('profiles_directory')
            .select('id, full_name, first_name, last_name')
            .in('id', inviterIds);
          inviterEmailById =
            Object.fromEntries((profs ?? []).map((p: any) => [
              p.id,
              [p.first_name, p.last_name].filter(Boolean).join(' ') || p.full_name || '',
            ])) ?? {};
        }

        const orgIds = [...new Set(list.map((r) => r.org_id).filter(Boolean))] as string[];
        let orgNameById: Record<string, string> = {};
        if (orgIds.length) {
          const { data: orgRows } = await supabase
            .from('organizations').select('id, name').in('id', orgIds);
          orgNameById =
            Object.fromEntries((orgRows ?? []).map((o: any) => [o.id, o.name])) ?? {};
        }

        const normalized = list.map((r) => ({
          ...r,
          inviter: r.invited_by ? { email: inviterEmailById[r.invited_by] } : null,
          org_name: r.org_id ? orgNameById[r.org_id] ?? null : null,
        }));

        // If filtering expired: compute and filter here
        const filtered =
          statusFilter === 'expired'
            ? normalized.filter((r) => computeStatus(r) === 'expired')
            : normalized;

        setRows(filtered);
        setTotal(statusFilter === 'expired' ? filtered.length : count ?? 0);
        if (reset) setPage(1);
      }
    } finally {
      setLoadingList(false);
    }
  }

  // Actions
  async function handleCreate() {
    if (!newEmail.trim()) return;
    if (!targetOrg) {
      alert('Choose an organization from the dropdown (start typing its name).');
      orgInputRef.current?.focus();
      return;
    }

    setCreating(true);

    try {
      const { data: session } = await supabase.auth.getSession();
      const authToken = session.session?.access_token;

      const siteKey = process.env.NEXT_PUBLIC_RECAPTCHA_SITE_KEY!;

      const grecaptcha = window.grecaptcha;

        if (!grecaptcha) {
          alert("reCAPTCHA script not loaded yet. Please refresh.");
          return;
        }

        const captchaToken = await new Promise<string>((resolve) => {
          grecaptcha.ready(async () => {
            const token = await grecaptcha.execute(siteKey, {
              action: "invite_create",
            });
            resolve(token);
          });
        });

      const res = await fetch("/api/invitations/create", {
        method: "POST",
        headers: {
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: newEmail.trim(),
          role: newRole,
          org_id: targetOrg || undefined,
          captchaToken,
        }),
      });

      const payload = await parseJsonOrText(res);

      if (!res.ok) {
        const msg =
          payload?.error ||
          payload?.body ||
          `Create failed (${res.status})`;
        alert(msg);
        return;
      }

      setModalOpen(false);
      setNewEmail("");
      setNewRole("viewer");
      const own = orgs.find((o) => o.id === ownOrgId);
      setTargetOrg(own?.id ?? "");
      setOrgQuery(own?.name ?? "");

      await fetchInvitations(true);

    } finally {
      setCreating(false);
    }
  }

  async function handleResend(id: string) {
    setResendingId(id);
    try {
      const { data: session } = await supabase.auth.getSession();
      const token = session.session?.access_token;

      const res = await fetch(`/api/invitations/${id}/resend`, {
        method: 'POST',
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      });

      const payload = await parseJsonOrText(res);
      if (!res.ok) {
        const msg = (payload as any)?.error || (payload as any)?.body || `Resend failed (${res.status})`;
        alert(msg);
        return;
      }
      await fetchInvitations(false);
    } finally {
      setResendingId(null);
    }
  }

  async function handleRevoke(id: string) {
    setRevokingId(id);
    try {
      const { data: session } = await supabase.auth.getSession();
      const token = session.session?.access_token;

      const res = await fetch(`/api/invitations/${id}/revoke`, {
        method: 'POST',
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      });

      const payload = await parseJsonOrText(res);
      if (!res.ok) {
        const msg = (payload as any)?.error || (payload as any)?.body || `Revoke failed (${res.status})`;
        alert(msg);
        return;
      }
      await fetchInvitations(false);
    } finally {
      setRevokingId(null);
    }
  }

  function exportCSV() {
    const headers = [
      'Email',
      'Organization',
      'Role',
      'Status',
      'Invited By',
      'Created',
      'Expires',
      'Accepted',
      'Revoked',
    ];
    const lines = rows.map((r) => [
      r.email,
      r.org_name ?? '',
      r.role,
      computeStatus(r),
      r.inviter?.email ?? '',
      formatDateSafe(r.created_at),
      formatDateSafe(r.expires_at),
      formatDateSafe(r.accepted_at),
      formatDateSafe(r.revoked_at),
    ]);
    const csv =
      headers.join(',') +
      '\n' +
      lines.map((row) => row.map(csvEscape).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `invitations_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // Derived
  const canResend = (r: Invitation) => {
    const s = computeStatus(r);
    return s === 'pending' || s === 'expired';
  };
  const canRevoke = (r: Invitation) => {
    const s = computeStatus(r);
    return s === 'pending' || s === 'expired';
  };

  /* -------------------- render -------------------- */
  return (
    <div className="w-full min-w-0">
      {/* Header */}
      <header className="border-b-2 border-[#0a1f44]">
        <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-3 pb-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-[#0a1f44]">Invitation Management</h1>
            <p className="text-xs text-gray-500">
              Create, resend, revoke invitations. RLS‑safe & org‑scoped.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => fetchInvitations(true, 1)}
              disabled={loadingList}
              className="inline-flex items-center gap-2 rounded-lg border bg-white px-3 py-2 text-sm hover:bg-gray-50 disabled:opacity-60"
            >
              <RefreshCcw className="h-4 w-4" />
              Refresh
            </button>
            <button
              onClick={exportCSV}
              className="inline-flex items-center gap-2 rounded-lg border bg-white px-3 py-2 text-sm hover:bg-gray-50"
            >
              <Download className="h-4 w-4" />
              Export CSV
            </button>
            {canAdmin && (
              <button
                onClick={() => setModalOpen(true)}
                className="inline-flex items-center gap-2 rounded-lg bg-[#0a1f44] px-3 py-2 text-sm font-medium text-white hover:bg-[#12306b]"
              >
                <Plus className="h-4 w-4" />
                New Invitation
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Filters */}
      <div className="w-full min-w-0 space-y-6 py-6">
        <section className="rounded-xl border bg-white p-4 shadow-sm">
          <div className="mb-3 flex items-center gap-2 text-sm font-medium text-gray-700">
            <Filter className="h-4 w-4" />
            Filters
          </div>
          <div className="grid gap-3 md:grid-cols-4">
            <div className="inline-flex h-9 items-center overflow-hidden rounded-lg border border-gray-200 bg-white px-3 text-sm">
              <Search className="mr-2 h-4 w-4 text-gray-500" />
              <input aria-label="Search by email"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by email…"
                className="w-full bg-transparent"
              />
            </div>
            <select aria-label="Status Filter"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as InviteStatus | '')}
              className="h-9 rounded-lg border border-gray-500 px-3 text-sm"
            >
              <option value="">All statuses</option>
              <option value="pending">Pending</option>
              <option value="accepted">Accepted</option>
              <option value="revoked">Revoked</option>
              <option value="expired">Expired</option>
            </select>
            <select aria-label="Page Size"
              value={pageSize}
              onChange={(e) => {
                const size = Number(e.target.value);
                setPageSize(size);
                setPage(1);
                void fetchInvitations(true, 1);
              }}
              className="h-9 rounded-lg border border-gray-500 px-3 text-sm"
            >
              {PAGE_SIZE_OPTIONS.map((n) => (
                <option key={n} value={n}>
                  {n} / page
                </option>
              ))}
            </select>
            <div className="flex items-center">
              <button
                onClick={() => fetchInvitations(true, 1)}
                className="h-9 w-full rounded-lg border border-gray-500 px-3 text-sm hover:bg-gray-50"
              >
                Apply
              </button>
            </div>
          </div>
        </section>

        {/* Table */}
        <section className="overflow-hidden rounded-xl border bg-white shadow-sm">
          <div tabIndex={0} role="region" aria-label="Scrollable table" className="overflow-x-auto">
            <table className="w-full text-sm"><caption className="sr-only">Invitations table</caption>
              <thead className="bg-gray-50 text-gray-600">
                <tr>
                  <th scope="col" className="px-4 py-3 text-left text-xs font-semibold uppercase">Email</th>
                  <th scope="col" className="px-4 py-3 text-left text-xs font-semibold uppercase">Organization</th>
                  <th scope="col" className="px-4 py-3 text-left text-xs font-semibold uppercase">Role</th>
                  <th scope="col" className="px-4 py-3 text-left text-xs font-semibold uppercase">Status</th>
                  <th scope="col" className="px-4 py-3 text-left text-xs font-semibold uppercase">Invited By</th>
                  <th scope="col" className="px-4 py-3 text-left text-xs font-semibold uppercase">Created</th>
                  <th scope="col" className="px-4 py-3 text-left text-xs font-semibold uppercase">Expires</th>
                  <th scope="col" className="px-4 py-3 text-right text-xs font-semibold uppercase">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {loading || loadingList ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-6 text-center text-gray-500">
                      <Loader2 className="mr-2 inline h-4 w-4 animate-spin" />
                      Loading...
                    </td>
                  </tr>
                ) : rows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-10 text-center text-gray-500">
                      No invitations found.
                    </td>
                  </tr>
                ) : (
                  rows.map((r) => {
                    const st = computeStatus(r);
                    return (
                      <tr key={r.id} className="bg-white">
                        <td className="px-4 py-3">{r.email}</td>
                        <td className="px-4 py-3">{r.org_name ?? '—'}</td>
                        <td className="px-4 py-3">{r.role}</td>
                        <td className="px-4 py-3">
                          <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${statusStyles[st]}`}>
                            {st}
                          </span>
                        </td>
                        <td className="px-4 py-3">{r.inviter?.email ?? '—'}</td>
                        <td className="px-4 py-3">{formatDateSafe(r.created_at)}</td>
                        <td className="px-4 py-3">{formatDateSafe(r.expires_at)}</td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-2">
                            <button
                              disabled={!canAdmin || !canResend(r) || resendingId === r.id}
                              onClick={() => handleResend(r.id)}
                              className="inline-flex items-center gap-1 rounded-md border border-gray-500 px-2 py-1 text-xs hover:bg-gray-50 disabled:opacity-50"
                            >
                              {resendingId === r.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Send className="h-3.5 w-3.5" />
                              )}
                              Resend
                            </button>
                            <button
                              disabled={!canAdmin || !canRevoke(r) || revokingId === r.id}
                              onClick={() => handleRevoke(r.id)}
                              className="inline-flex items-center gap-1 rounded-md border border-gray-500 px-2 py-1 text-xs hover:bg-gray-50 disabled:opacity-50"
                            >
                              {revokingId === r.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <XCircle className="h-3.5 w-3.5" />
                              )}
                              Revoke
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          <div className="flex items-center justify-between border-t px-4 py-3 text-sm">
            <span className="text-gray-600">
              {total
                ? `Showing ${(page - 1) * pageSize + 1}-${Math.min(page * pageSize, total)} of ${total}`
                : '—'}
            </span>
            <div className="flex items-center gap-1">
              <button
                onClick={() => {
                  const next = Math.max(1, page - 1);
                  setPage(next);
                  void fetchInvitations(false, next);
                }}
                                disabled={page <= 1}
                className="rounded-md border border-gray-500 px-2 py-1 hover:bg-gray-50 disabled:opacity-50"
              >
                Prev
              </button>
              <span className="px-2">{page} / {totalPages}</span>
              <button
                onClick={() => {
                  const next = Math.min(totalPages, page + 1);
                  setPage(next);
                  void fetchInvitations(false, next);
                }}
                disabled={page >= totalPages}
                className="rounded-md border border-gray-500 px-2 py-1 hover:bg-gray-50 disabled:opacity-50"
              >
                Next
              </button>
            </div>
          </div>
        </section>
      </div>

      {/* Create modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div ref={modalRef} role="dialog" aria-modal="true" aria-labelledby="create-invitation-title" tabIndex={-1}
            className="w-full max-w-md rounded-xl bg-white p-4 shadow-xl">
            <h3 id="create-invitation-title" className="mb-3 text-sm font-semibold">Create Invitation</h3>
            <div className="space-y-3">
              <div className="text-sm">
                <label htmlFor="email" className="mb-1 block text-gray-600">Email</label>
                <input id="email"
                  type="email"
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  className="w-full rounded-md border border-gray-500 px-3 py-2"
                  placeholder="user@example.com"
                />
              </div>
              <div className="text-sm">
                <label htmlFor="role" className="mb-1 block text-gray-600">Role</label>
                <select id="role"
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value as AllowedRole)}
                  className="w-full rounded-md border border-gray-500 px-3 py-2"
                >
                  {['viewer', 'member', 'manager', 'admin', 'owner', 'auditor', 'client'].map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </div>

              <div className="relative text-sm">
                <label htmlFor="invite-organization" className="mb-1 block text-gray-600">
                  Organization *
                </label>
                <input id="invite-organization"
                  ref={orgInputRef}
                  type="text"
                  role="combobox"
                  aria-expanded={orgListOpen}
                  aria-controls="invite-organization-list"
                  aria-activedescendant={
                    orgListOpen && orgMatches[orgHighlight]
                      ? `invite-org-${orgMatches[orgHighlight].id}`
                      : undefined
                  }
                  autoComplete="off"
                  value={orgQuery}
                  placeholder="Start typing an organization name…"
                  className="min-h-11 w-full rounded-md border border-gray-500 px-3 py-2"
                  onFocus={() => { setOrgListOpen(true); setOrgHighlight(0); }}
                  onChange={(e) => {
                    setOrgQuery(e.target.value);
                    setTargetOrg('');
                    setOrgListOpen(true);
                    setOrgHighlight(0);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                      e.preventDefault();
                      setOrgListOpen(true);
                      setOrgHighlight((h) =>
                        orgMatches.length === 0 ? 0
                        : e.key === 'ArrowDown'
                          ? Math.min(h + 1, orgMatches.length - 1)
                          : Math.max(h - 1, 0));
                    } else if (e.key === 'Enter' && orgListOpen && orgMatches[orgHighlight]) {
                      e.preventDefault();
                      pickOrg(orgMatches[orgHighlight]);
                    } else if (e.key === 'Escape') {
                      setOrgListOpen(false);
                    }
                  }}
                  onBlur={() => {
                    // Let option mousedown land first; then close and, if the
                    // typed text matches an org exactly, select it.
                    window.setTimeout(() => {
                      setOrgListOpen(false);
                      setOrgQuery((q) => {
                        const exact = orgs.find(
                          (o) => o.name.toLowerCase() === q.trim().toLowerCase());
                        if (exact) { setTargetOrg(exact.id); return exact.name; }
                        return selectedOrg ? selectedOrg.name : q;
                      });
                    }, 150);
                  }}
                />
                {orgListOpen && (
                  <ul id="invite-organization-list" role="listbox" aria-label="Organizations"
                    className="absolute z-10 mt-1 max-h-56 w-full overflow-auto rounded-md border border-gray-300 bg-white shadow-lg">
                    {orgMatches.length === 0 ? (
                      <li className="px-3 py-2 text-gray-500" role="option" aria-selected={false}>
                        No organization matches “{orgQuery}”.
                      </li>
                    ) : orgMatches.map((org, i) => (
                      <li key={org.id} id={`invite-org-${org.id}`} role="option"
                        aria-selected={org.id === targetOrg}
                        className={`flex min-h-11 cursor-pointer items-center px-3 py-2 ${
                          i === orgHighlight ? 'bg-emerald-50' : ''} ${
                          org.id === targetOrg ? 'font-semibold text-emerald-700' : ''}`}
                        onMouseEnter={() => setOrgHighlight(i)}
                        onMouseDown={(e) => { e.preventDefault(); pickOrg(org); }}>
                        {org.name}
                        {org.id === ownOrgId && (
                          <span className="ml-2 text-xs text-gray-500">(your organization)</span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                <p className="mt-1 text-xs text-gray-500" role="status">
                  {selectedOrg
                    ? <>Inviting to <strong>{selectedOrg.name}</strong>.</>
                    : 'Pick an organization from the list.'}
                </p>
              </div>
            </div>

            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                onClick={() => setModalOpen(false)}
                className="rounded-md border border-gray-500 px-3 py-2 text-sm hover:bg-gray-50"
              >
                Cancel
              </button>
              <button
                onClick={handleCreate}
                disabled={creating}
                className="inline-flex items-center gap-2 rounded-md bg-[#0a1f44] px-3 py-2 text-sm font-medium text-white hover:bg-[#12306b] disabled:opacity-60"
              >
                {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                Create
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* -------------------- tiny csv utils -------------------- */
function csvEscape(v: any) {
  const s = String(v ?? '');
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}
