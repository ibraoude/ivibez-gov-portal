"use client";

// Opened service request. The list rows are clickable and carry no side
// buttons; every action lives here: assign (admin), exact budget +
// Create contract (owner/admin/manager), Edit & Resubmit (submitter
// only, locked after award — same rule as /requests/edit/[id]).
// Visibility (0016): reads/writes go through service_requests_visible —
// admin all, manager/member only assigned/submitted rows, budget_amount
// and form_data masked for members. Linked contracts come from
// contracts_visible, so amounts follow the same rule.

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { useProfile } from "@/app/components/backoffice/shared";
import QuoteProfitPanel from "@/app/components/quotes/QuoteProfitPanel";

const supabase = createClient();

type RequestRow = {
  id: string;
  tracking_id: string | null;
  title: string | null;
  description: string | null;
  status: string | null;
  admin_status: string | null;
  gov_type: string | null;
  gov_entity_type: string | null;
  gov_entity_name: string | null;
  solicitation_number: string | null;
  requester_email: string | null;
  submitted_by: string | null;
  assigned_to: string | null;
  awarded: boolean | null;
  budget_amount: number | null;
  form_data: { budget?: string } | null;
  created_at: string | null;
  updated_at: string | null;
};

type LinkedContract = {
  id: string;
  contract_number: string | null;
  title: string | null;
  status: string | null;
  final_amount: number | null;
};

type Person = {
  id: string;
  full_name: string | null;
  first_name: string | null;
  last_name: string | null;
};

function personLabel(p: Person) {
  return (
    [p.first_name, p.last_name].filter(Boolean).join(" ") ||
    p.full_name ||
    "Team member"
  );
}

function money(n: number | null) {
  if (n == null) return "—";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(n);
}

function statusClasses(s: string | null) {
  if (s === "pending") return "bg-yellow-100 text-yellow-800";
  if (s === "completed") return "bg-green-100 text-green-800";
  if (s === "active") return "bg-emerald-100 text-emerald-800";
  return "bg-gray-100 text-gray-800";
}

export default function RequestDetailPage() {
  const params = useParams() as { id: string };
  const id = params?.id;
  const { profile, loading: profileLoading } = useProfile();

  const [request, setRequest] = useState<RequestRow | null>(null);
  const [contracts, setContracts] = useState<LinkedContract[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [budgetDraft, setBudgetDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      const [{ data, error: reqError }, { data: linked }] = await Promise.all([
        supabase
          .from("service_requests_visible")
          .select(
            "id,tracking_id,title,description,status,admin_status,gov_type,gov_entity_type,gov_entity_name,solicitation_number,requester_email,submitted_by,assigned_to,awarded,budget_amount,form_data,created_at,updated_at"
          )
          .eq("id", id)
          .maybeSingle(),
        supabase
          .from("contracts_visible")
          .select("id,contract_number,title,status,final_amount")
          .eq("service_request_id", id)
          .order("created_at", { ascending: false }),
      ]);
      if (cancelled) return;
      if (reqError || !data) {
        setNotFound(true);
        setLoading(false);
        return;
      }
      setRequest(data as RequestRow);
      setContracts((linked ?? []) as LinkedContract[]);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [id]);

  // Directory for the admin assign picker (names only, no email/phone).
  useEffect(() => {
    if (!profile?.isAdmin || profile.employeeView) return;
    let cancelled = false;
    (async () => {
      let q = supabase
        .from("profiles_directory")
        .select("id,full_name,first_name,last_name");
      if (profile.org_id) q = q.eq("org_id", profile.org_id);
      const { data } = await q.order("full_name");
      if (!cancelled) setPeople((data ?? []) as Person[]);
    })();
    return () => {
      cancelled = true;
    };
  }, [profile]);

  async function assignRequest(assignedTo: string) {
    if (!request) return;
    setError("");
    setNotice("");
    const { data: updated, error: err } = await supabase
      .from("service_requests_visible")
      .update({ assigned_to: assignedTo || null })
      .eq("id", request.id)
      .select("id");
    if (err || !updated?.length) {
      setError(
        `Could not assign request: ${err?.message ?? "not found or not yours to assign."}`
      );
      return;
    }
    setRequest((r) => (r ? { ...r, assigned_to: assignedTo || null } : r));
    setNotice("Assignment saved.");
  }

  async function saveBudget() {
    if (!request) return;
    const raw = (budgetDraft ?? "").trim();
    const value = raw === "" ? null : Number(raw);
    if (value != null && (isNaN(value) || value < 0)) {
      setError("Budget must be a number of 0 or more.");
      return;
    }
    setSaving(true);
    setError("");
    setNotice("");
    const { data: updated, error: err } = await supabase
      .from("service_requests_visible")
      .update({ budget_amount: value })
      .eq("id", request.id)
      .select("id");
    setSaving(false);
    if (err || !updated?.length) {
      setError(
        `Could not save budget: ${err?.message ?? "not found or not assigned to you."}`
      );
      return;
    }
    setRequest((r) => (r ? { ...r, budget_amount: value } : r));
    setBudgetDraft(null);
    setNotice("Budget saved.");
  }

  if (loading || profileLoading) return <div className="p-6">Loading…</div>;

  if (notFound || !request) {
    return (
      <div className="w-full min-w-0">
        <Link href="/requests" className="text-sm text-emerald-700 hover:underline">
          ← All service requests
        </Link>
        <p role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
          This service request was not found, or it is not assigned to you.
        </p>
      </div>
    );
  }

  const isAdmin = Boolean(profile?.isAdmin && !profile.employeeView);
  const canSeeValues = Boolean(profile?.canSeeValues);
  const canEdit =
    Boolean(profile && request.submitted_by === profile.id) && !request.awarded;
  const assignedName = request.assigned_to
    ? profile && request.assigned_to === profile.id
      ? `${profile.displayName} (you)`
      : people.find((p) => p.id === request.assigned_to)
        ? personLabel(people.find((p) => p.id === request.assigned_to)!)
        : "Team member"
    : "Unassigned";
  const entity = request.gov_entity_type
    ? `${request.gov_entity_type}${request.gov_entity_name ? " — " + request.gov_entity_name : ""}`
    : request.gov_type;

  return (
    <div className="w-full min-w-0 space-y-4 p-6">
      <Link href="/requests" className="text-sm text-emerald-700 hover:underline">
        ← All service requests
      </Link>

      <div className="rounded-xl border bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="break-words text-xl font-semibold text-gray-900">
              {request.title || "Service request"}
            </h1>
            <p className="mt-1 text-sm text-gray-500">
              Tracking ID:{" "}
              <span className="font-medium text-gray-800">
                {request.tracking_id || "—"}
              </span>
            </p>
          </div>
          <span
            className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium ${statusClasses(request.status)}`}
          >
            {request.status || "unknown"}
          </span>
        </div>

        <dl className="mt-5 grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs uppercase tracking-wide text-gray-500">Entity</dt>
            <dd className="mt-0.5 break-words text-gray-900">{entity || "—"}</dd>
          </div>
          {request.solicitation_number && (
            <div>
              <dt className="text-xs uppercase tracking-wide text-gray-500">Solicitation</dt>
              <dd className="mt-0.5 break-words text-gray-900">{request.solicitation_number}</dd>
            </div>
          )}
          <div>
            <dt className="text-xs uppercase tracking-wide text-gray-500">Assigned to</dt>
            <dd className="mt-0.5 text-gray-900">{assignedName}</dd>
          </div>
          {canSeeValues && (
            <div>
              <dt className="text-xs uppercase tracking-wide text-gray-500">Client budget</dt>
              <dd className="mt-0.5 text-gray-900">
                {request.budget_amount != null
                  ? money(request.budget_amount)
                  : request.form_data?.budget || "—"}
              </dd>
            </div>
          )}
          {canSeeValues && request.requester_email && (
            <div>
              <dt className="text-xs uppercase tracking-wide text-gray-500">Requester</dt>
              <dd className="mt-0.5 break-all text-gray-900">{request.requester_email}</dd>
            </div>
          )}
          <div>
            <dt className="text-xs uppercase tracking-wide text-gray-500">Created</dt>
            <dd className="mt-0.5 text-gray-900">
              {request.created_at
                ? new Date(request.created_at).toLocaleString()
                : "—"}
            </dd>
          </div>
          {request.awarded && (
            <div>
              <dt className="text-xs uppercase tracking-wide text-gray-500">Awarded</dt>
              <dd className="mt-0.5 text-gray-900">Yes — editing is locked</dd>
            </div>
          )}
        </dl>

        {request.description && (
          <div className="mt-5">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
              Description
            </h2>
            <p className="mt-1 whitespace-pre-wrap break-words text-sm text-gray-800">
              {request.description}
            </p>
          </div>
        )}
      </div>

      {/* Actions — inside the opened request, not on the list */}
      <section
        aria-label="Request actions"
        className="rounded-xl border bg-white p-6 shadow-sm"
      >
        <h2 className="text-base font-semibold text-gray-900">Actions</h2>
        {error && (
          <p role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
            {notice}
          </p>
        )}

        <div className="mt-4 flex flex-wrap items-end gap-3">
          {canEdit && (
            <Link
              href={`/requests/edit/${request.id}`}
              className="inline-flex min-h-[44px] items-center rounded-lg bg-[#0a1f44] px-4 py-2 text-sm font-medium text-white hover:bg-[#12306b] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
            >
              Edit &amp; Resubmit
            </Link>
          )}
          {canSeeValues && (
            <Link
              href={`/contracts/new?source_type=service_request&source_id=${request.id}`}
              className="inline-flex min-h-[44px] items-center rounded-lg bg-green-700 px-4 py-2 text-sm font-medium text-white hover:bg-green-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-700"
            >
              Create contract
            </Link>
          )}
          {canSeeValues && (
            <Link
              href={`/bid-opportunities/new?source_type=service_request&source_id=${request.id}`}
              className="inline-flex min-h-[44px] items-center rounded-lg border border-slate-500 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
            >
              Publish to contractors
            </Link>
          )}
          {!canEdit && !canSeeValues && !isAdmin && (
            <p className="text-sm text-gray-600">
              No actions available for your role on this request.
            </p>
          )}
        </div>

        {isAdmin && (
          <div className="mt-5">
            <label htmlFor="assign-request" className="text-sm font-medium text-gray-700">
              Assigned to
            </label>
            <select
              id="assign-request"
              className="mt-1 block min-h-[44px] w-full rounded-lg border border-gray-500 px-3 py-2 text-sm sm:w-72"
              value={request.assigned_to ?? ""}
              onChange={(e) => assignRequest(e.target.value)}
            >
              <option value="">Unassigned</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {profile && p.id === profile.id
                    ? `${personLabel(p)} (you)`
                    : personLabel(p)}
                </option>
              ))}
              {request.assigned_to &&
                !people.some((p) => p.id === request.assigned_to) && (
                  <option value={request.assigned_to}>{assignedName}</option>
                )}
            </select>
          </div>
        )}

        {canSeeValues && (
          <div className="mt-5">
            <label htmlFor="request-budget" className="text-sm font-medium text-gray-700">
              Exact client budget ($)
              {request.form_data?.budget && request.budget_amount == null
                ? ` — form said ${request.form_data.budget}`
                : ""}
            </label>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <input
                id="request-budget"
                type="number"
                min="0"
                step="0.01"
                inputMode="decimal"
                placeholder="Exact $"
                className="min-h-[44px] w-40 rounded-lg border border-gray-500 px-3 py-2 text-sm"
                value={budgetDraft ?? (request.budget_amount ?? "")}
                onChange={(e) => setBudgetDraft(e.target.value)}
              />
              <button
                type="button"
                onClick={saveBudget}
                disabled={saving}
                className="min-h-[44px] rounded-lg border border-gray-500 px-4 py-2 text-sm hover:bg-gray-100 disabled:opacity-50"
              >
                {saving ? "Saving…" : "Save budget"}
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Quote & profit — admin/manager only (canSeeValues is false for
          employees and in employee view); clients never reach this page. */}
      {canSeeValues && (
        <QuoteProfitPanel
          mode="request"
          requestId={request.id}
          clientEmail={request.requester_email}
          title={request.title}
          originalBudget={request.budget_amount}
          canManage={canSeeValues}
          isAdmin={isAdmin}
        />
      )}

      {contracts.length > 0 && (
        <section className="rounded-xl border bg-white shadow-sm">
          <h2 className="border-b px-6 py-4 text-base font-semibold text-gray-900">
            Linked contracts
          </h2>
          <ul className="divide-y">
            {contracts.map((c) => (
              <li key={c.id}>
                <Link
                  href={`/contracts/${c.id}`}
                  aria-label={`Open contract ${c.contract_number ?? ""} ${c.title ?? ""}`.trim()}
                  className="flex min-h-[44px] flex-wrap items-center justify-between gap-2 px-6 py-3 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-700"
                >
                  <span className="min-w-0">
                    <span className="block break-words font-medium text-gray-900">
                      {c.title || "Contract"}
                    </span>
                    <span className="block text-xs text-gray-500">
                      {c.contract_number || c.id}
                    </span>
                  </span>
                  <span className="flex items-center gap-3 text-sm text-gray-600">
                    {canSeeValues && <span>{money(c.final_amount)}</span>}
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusClasses(c.status)}`}
                    >
                      {c.status || "unknown"}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
