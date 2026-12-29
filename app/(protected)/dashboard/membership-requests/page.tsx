"use client";

import * as React from "react";
import { createClient } from "@/lib/supabase/client";
import ProtectedPage from "@/components/auth/ProtectedPage";

// Membership Requests admin page.
//
// Data comes from /api/membership-requests (server-side, service role,
// explicitly scoped) — NOT a direct browser query under RLS. The old
// direct query silently hid pending requests whenever the viewer's
// profile org/role didn't match the requested org (duplicate orgs,
// missing platform-admin row), and errored entirely before migration
// 0009 added the notify_* columns it selected.

type MembershipRequest = {
  id: string;
  user_id: string;
  org_id: string;
  org_name: string;
  requested_at: string;
  notify_status?: string | null;
  notified_at?: string | null;
  notify_recipients?: string | null;
  requester: { name: string; email: string | null; phone: string | null };
};

export default function MembershipRequestsPage() {
  return (
    <ProtectedPage permission="manageMembers">
      <MembershipRequestsPageContent />
    </ProtectedPage>
  );
}

function MembershipRequestsPageContent() {
  const supabase = createClient();
  const [loading, setLoading] = React.useState(true);
  const [requests, setRequests] = React.useState<MembershipRequest[]>([]);
  const [scope, setScope] = React.useState<string | null>(null);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);

  const authHeaders = React.useCallback(async () => {
    const { data: { session } } = await supabase.auth.getSession();
    return {
      "Content-Type": "application/json",
      ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
    };
  }, [supabase]);

  const loadRequests = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/membership-requests", { headers: await authHeaders() });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setError(body?.error ?? `Failed to load requests (HTTP ${res.status})`);
        setRequests([]);
      } else {
        setRequests(body?.requests ?? []);
        setScope(body?.scope ?? null);
      }
    } catch {
      setError("Network error loading membership requests. Refresh and try again.");
    }
    setLoading(false);
  }, [authHeaders]);

  React.useEffect(() => {
    loadRequests();
  }, [loadRequests]);

  async function decide(request: MembershipRequest, action: "approve" | "reject") {
    setBusyId(request.id);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/membership-requests", {
        method: "POST",
        headers: await authHeaders(),
        body: JSON.stringify({ id: request.id, action }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setError(body?.error ?? `Failed to ${action} (HTTP ${res.status})`);
      } else {
        setNotice(
          action === "approve"
            ? `${request.requester.name} approved and attached to ${request.org_name}.` +
              (body?.emailStatus ? ` Approval email: ${body.emailStatus}.` : "")
            : `${request.requester.name}'s request declined.`
        );
        await loadRequests();
      }
    } catch {
      setError(`Network error trying to ${action}. Refresh and try again.`);
    }
    setBusyId(null);
  }

  return (
    <div className="w-full min-w-0 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight text-[#0a1f44]">Membership Requests</h1>
        <button
          onClick={loadRequests}
          disabled={loading}
          className="min-h-[44px] border border-gray-500 px-4 py-2 rounded disabled:opacity-60"
        >
          {loading ? "Loading…" : "Refresh"}
        </button>
      </div>

      {scope && (
        <p className="text-sm text-gray-600 dark:text-gray-300">
          {scope === "platform_admin_all_organizations"
            ? "Platform admin view: pending requests for all organizations."
            : "Organization manager view: pending requests for your organization."}
        </p>
      )}

      {error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-700">
          {notice}
        </div>
      )}

      {loading ? (
        <div>Loading membership requests…</div>
      ) : requests.length === 0 && !error ? (
        <div className="text-gray-500">
          No pending requests. New “Request to Join” submissions appear here —
          use Refresh after someone submits one.
        </div>
      ) : (
        <div className="space-y-4">
          {requests.map((r) => (
            <div
              key={r.id}
              className="flex flex-wrap items-center justify-between gap-3 border rounded-lg p-4"
            >
              <div className="min-w-0">
                <div className="font-medium">{r.requester.name}</div>
                <div className="text-sm text-gray-600 dark:text-gray-300">
                  {r.requester.email ?? "No email on profile"}
                  {r.requester.phone ? ` · ${r.requester.phone}` : ""}
                </div>
                <div className="text-sm">
                  Wants to join: <span className="font-medium">{r.org_name}</span>
                  {r.requested_at ? ` · ${new Date(r.requested_at).toLocaleString()}` : ""}
                </div>
                <div className="text-xs text-gray-500">
                  Owner email: {r.notify_status ?? "not sent yet"}
                  {r.notify_recipients ? ` → ${r.notify_recipients}` : ""}
                  {r.notified_at ? ` · ${new Date(r.notified_at).toLocaleString()}` : ""}
                </div>
              </div>
              <div className="flex gap-2">
                <button
                  disabled={busyId === r.id}
                  onClick={() => decide(r, "approve")}
                  className="min-h-[44px] bg-green-700 text-white px-4 py-2 rounded disabled:opacity-60"
                >
                  {busyId === r.id ? "Working…" : "Approve"}
                </button>
                <button
                  disabled={busyId === r.id}
                  onClick={() => decide(r, "reject")}
                  className="min-h-[44px] border border-gray-500 px-4 py-2 rounded disabled:opacity-60"
                >
                  Reject
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
