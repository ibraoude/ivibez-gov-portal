"use client";

// Contractor profile detail: logo/photo, contact, onboarding checklist,
// documents + expiry, assignments and payouts. Read-only — editing,
// document/assignment entry and payout actions stay on /contractors
// (click a row there). RLS decides visibility: managers see org
// contractors; a contractor login sees only its own record.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  supabase, useProfile, btnGhost, card,
  PageHeader, Stat, Badge, Empty, ErrorNote, money, fmtDate,
} from "@/app/components/backoffice/shared";
import { ContractorDocumentsPanel } from "@/app/components/backoffice/contractor-documents";
import { ContractorAgreementAdmin } from "@/app/components/backoffice/contractor-agreement";
import { Avatar } from "@/app/components/backoffice/profile-photo";
import { displayName, hasRealName } from "@/lib/display-name";

type Contractor = {
  id: string; org_id: string | null; profile_id: string | null;
  company_name: string; contact_name: string | null; email: string | null;
  phone: string | null; trade: string | null; status: string;
  w9_on_file: boolean; agreement_signed: boolean;
  insurance_expiry: string | null; license_expiry: string | null;
  payout_method: string | null;
};
type Doc = {
  id: string; doc_type: string; title: string;
  expiry_date: string | null; file_url: string | null; status: string;
};
type Assignment = {
  id: string; title: string; client_name: string | null;
  location: string | null; start_date: string | null; end_date: string | null;
  amount: number | null; status: string; payout_status: string;
  payout_amount: number | null;
};

const DAY = 864e5;
const expiryState = (d: string | null): "expired" | "soon" | "ok" | "none" => {
  if (!d) return "none";
  const t = new Date(`${d.slice(0, 10)}T12:00:00`).getTime();
  if (t < Date.now()) return "expired";
  if (t < Date.now() + 30 * DAY) return "soon";
  return "ok";
};

function Expiry({ date }: { date: string | null }) {
  const state = expiryState(date);
  if (state === "none") return <span>—</span>;
  return (
    <span className={state === "ok" ? "" : "font-semibold text-red-700"}>
      {fmtDate(date)}
      {state === "expired" ? " (expired)" : state === "soon" ? " (expires within 30 days)" : ""}
    </span>
  );
}

export default function ContractorProfilePage() {
  const params = useParams() as { id: string };
  const contractorId = params.id;
  const { profile, loading } = useProfile();
  const [contractor, setContractor] = useState<Contractor | null>(null);
  const [logo, setLogo] = useState<string | null>(null);
  const [contactDisplayName, setContactDisplayName] = useState<string | null>(null);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkNotice, setLinkNotice] = useState("");

  const load = useCallback(async () => {
    if (!profile || !contractorId) return;
    const { data: row, error: err } = await supabase
      .from("contractors").select("*").eq("id", contractorId).maybeSingle();
    if (err) {
      setError(err.message);
      setLoaded(true);
      return;
    }
    if (!row) {
      setContractor(null);
      setLoaded(true);
      return;
    }
    setContractor(row as Contractor);
    setError("");

    // Logo: contractors.logo_url (migration 0008) if set, else the linked
    // login's profile photo. Both fetched separately so a pre-0008
    // database just shows the initials avatar.
    let logoUrl: string | null = null;
    const { data: logoRow } = await supabase
      .from("contractors").select("logo_url").eq("id", row.id).maybeSingle();
    logoUrl = (logoRow as { logo_url?: string | null } | null)?.logo_url ?? null;
    if (row.profile_id) {
      // Avatar + name via profiles_directory (other-user lookup; base
      // profiles are self/admin-only under 0016).
      const { data: nameRow } = await supabase.from("profiles_directory")
        .select("first_name, last_name, full_name, avatar_url")
        .eq("id", row.profile_id).maybeSingle();
      const p = nameRow;
      if (!logoUrl) {
        logoUrl = (p as { avatar_url?: string | null } | null)?.avatar_url ?? null;
      }
      setContactDisplayName(hasRealName(nameRow) ? displayName(nameRow) : null);
    } else {
      setContactDisplayName(null);
    }
    setLogo(logoUrl);

    const [d, a] = await Promise.all([
      supabase.from("contractor_documents").select("*")
        .eq("contractor_id", row.id)
        .order("expiry_date", { ascending: true, nullsFirst: false }),
      supabase.from("contractor_assignments").select("*")
        .eq("contractor_id", row.id)
        .order("created_at", { ascending: false }),
    ]);
    if (!d.error) setDocs(d.data ?? []);
    if (!a.error) setAssignments(a.data ?? []);
    setLoaded(true);
  }, [profile, contractorId]);

  async function linkPortalLogin() {
    if (!contractor || linkBusy) return;
    setLinkBusy(true); setLinkNotice(""); setError("");
    try {
      const res = await fetch("/api/contractors/link-login", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contractorId: contractor.id }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? "Could not link portal login");
      setLinkNotice(`Portal login linked${json?.email ? ` — ${json.email}` : ""}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not link portal login");
    } finally { setLinkBusy(false); }
  }

  useEffect(() => {
    if (!profile) return;
    let cancelled = false;
    (async () => {
      if (!cancelled) await load();
    })();
    return () => { cancelled = true; };
  }, [profile, load]);

  if (loading || (profile && !loaded)) {
    return <p className="p-8 text-slate-500">Loading…</p>;
  }

  if (!contractor) {
    return (
      <div className="mx-auto min-w-0 max-w-7xl">
        <PageHeader title="Contractor profile" />
        <ErrorNote error={error} />
        <div className={card}>
          <p className="text-sm text-slate-600">
            This contractor was not found, or you do not have access to
            their record.
          </p>
          <Link href="/contractors" className={`${btnGhost} mt-4 inline-flex min-h-11 items-center`}>
            ← Back to contractors
          </Link>
        </div>
      </div>
    );
  }

  const paidTotal = assignments
    .filter((a) => a.payout_status === "paid")
    .reduce((s, a) => s + Number(a.payout_amount ?? a.amount ?? 0), 0);
  const unpaidTotal = assignments
    .filter((a) => a.payout_status !== "paid" && a.status !== "cancelled")
    .reduce((s, a) => s + Number(a.payout_amount ?? a.amount ?? 0), 0);
  const expiringCount =
    [contractor.insurance_expiry, contractor.license_expiry]
      .filter((d) => ["expired", "soon"].includes(expiryState(d))).length +
    docs.filter((d) => ["expired", "soon"].includes(expiryState(d.expiry_date))).length;

  return (
    <div className="mx-auto min-w-0 max-w-7xl">
      <p className="mb-4">
        <Link href="/contractors" className="inline-flex min-h-11 items-center font-semibold text-emerald-700 underline">
          ← Back to contractors
        </Link>
      </p>
      <PageHeader
        title={contractor.company_name}
        sub={contractor.trade ?? undefined}
      />
      <ErrorNote error={error} />

      <div className={`${card} mb-6`}>
        <div className="flex flex-wrap items-start gap-5">
          <Avatar name={contractor.company_name} photo={logo} sizeClass="h-24 w-24 text-3xl" />
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-2 text-sm">
              <Badge text={contractor.status} />
              <span className="text-slate-600">
                W-9 {contractor.w9_on_file ? "on file ✓" : "missing ✗"} · Agreement{" "}
                {contractor.agreement_signed ? "signed ✓" : "not signed ✗"}
              </span>
            </p>
            <dl className="mt-4 grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">Contact</dt>
                <dd className="mt-0.5 text-slate-800">{contactDisplayName ?? displayName(contractor, "—")}</dd>
              </div>
              <div>
                <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">Email</dt>
                <dd className="mt-0.5 break-all text-slate-800">
                  {contractor.email ? (
                    <a href={`mailto:${contractor.email}`} className="font-semibold text-emerald-700 underline">
                      {contractor.email}
                    </a>
                  ) : "—"}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">Phone</dt>
                <dd className="mt-0.5 text-slate-800">
                  {contractor.phone ? (
                    <a href={`tel:${contractor.phone}`} className="font-semibold text-emerald-700 underline">
                      {contractor.phone}
                    </a>
                  ) : "—"}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">Trade / services</dt>
                <dd className="mt-0.5 text-slate-800">{contractor.trade ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">Insurance expiry</dt>
                <dd className="mt-0.5 text-slate-800"><Expiry date={contractor.insurance_expiry} /></dd>
              </div>
              <div>
                <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">License expiry</dt>
                <dd className="mt-0.5 text-slate-800"><Expiry date={contractor.license_expiry} /></dd>
              </div>
              <div>
                <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">Payout method</dt>
                <dd className="mt-0.5 text-slate-800">{contractor.payout_method ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">Portal login</dt>
                <dd className="mt-0.5 text-slate-800">
                  {contractor.profile_id ? (
                    <>Linked{contractor.email ? ` — ${contractor.email}` : ""} ✓</>
                  ) : (
                    <>
                      Not linked yet
                      {profile?.isAdmin && (
                        <button type="button" disabled={linkBusy}
                          onClick={linkPortalLogin}
                          className="ml-2 inline-flex min-h-11 items-center rounded bg-emerald-700 px-3 py-1 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-60">
                          {linkBusy ? "Linking…" : "Link portal login"}
                        </button>
                      )}
                      <span className="block text-xs text-slate-500">
                        Links the verified account with this email. It also
                        links automatically when the contractor signs in.
                      </span>
                    </>
                  )}
                  {linkNotice && (
                    <span role="status" className="block text-xs font-semibold text-emerald-700">
                      {linkNotice}
                    </span>
                  )}
                </dd>
              </div>
            </dl>
          </div>
        </div>
      </div>

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Assignments" value={assignments.length} accent />
        <Stat label="Uploaded documents" value={docs.length} />
        <Stat label="Expiring / expired" value={expiringCount} />
        <Stat label="Unpaid payouts" value={money(unpaidTotal)} />
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <section aria-labelledby="contractor-documents" className={card}>
          <h2 id="contractor-documents" className="sr-only">Uploaded Documents</h2>
          <ContractorDocumentsPanel contractor={contractor}
            isAdmin={Boolean(profile?.isAdmin)} onChanged={load} />
          {profile?.isAdmin && (
            <div className="mt-6 border-t pt-4">
              <ContractorAgreementAdmin contractor={contractor} onChanged={load} />
            </div>
          )}
        </section>

        <section
          aria-labelledby="contractor-assignments"
          tabIndex={0}
          className={`${card} overflow-x-auto p-0`}
        >
          <h2 id="contractor-assignments" className="px-5 pt-5 font-bold text-[#0a1f44]">
            Assignments &amp; payouts
          </h2>
          {assignments.length === 0 ? (
            <Empty text="No assignments yet." />
          ) : (
            <table className="mt-3 w-full text-left text-sm">
              <caption className="sr-only">
                Assignments and payouts for {contractor.company_name}
              </caption>
              <thead>
                <tr className="border-b bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <th scope="col" className="px-4 py-3">Assignment</th>
                  <th scope="col" className="px-4 py-3">Dates</th>
                  <th scope="col" className="px-4 py-3">Payout</th>
                  <th scope="col" className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody>
                {assignments.map((a) => (
                  <tr key={a.id} className="border-b">
                    <td className="px-4 py-3">
                      <span className="font-semibold text-[#0a1f44]">{a.title}</span>
                      <span className="block text-xs text-slate-500">
                        {[a.client_name, a.location].filter(Boolean).join(" · ")}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      {fmtDate(a.start_date)} – {fmtDate(a.end_date)}
                    </td>
                    <td className="px-4 py-3">
                      {money(a.payout_amount ?? a.amount)}
                      <span className="block"><Badge text={a.payout_status} /></span>
                    </td>
                    <td className="px-4 py-3"><Badge text={a.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="px-5 py-3 text-xs text-slate-500">
            Paid out so far: {money(paidTotal)}. Editing, new documents and
            payout actions stay on{" "}
            <Link href="/contractors" className="font-semibold text-emerald-700 underline">
              Contractors
            </Link>
            .
          </p>
        </section>
      </div>
    </div>
  );
}
