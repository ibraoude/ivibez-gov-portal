"use client";

// Team member profile detail: photo, role, organization, contact, linked
// employee/contractor records, and recent activity.
// Visibility (0016): owner/admin, or the person themselves, ONLY —
// manager/member opening someone else's detail get an access message and
// nothing is queried for them (the team list shows directory names/roles
// only). Home-address fields are deliberately not shown. Activity comes
// from audit_logs, which RLS limits to org managers/platform admin — it
// is only queried and shown for managers, and only action/table/time,
// never old/new row data.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  supabase, useProfile, btnGhost, card,
  PageHeader, Badge, Empty, ErrorNote, fmtDate,
} from "@/app/components/backoffice/shared";
import { Avatar } from "@/app/components/backoffice/profile-photo";
import { displayName } from "@/lib/display-name";

type Member = {
  id: string; full_name: string | null; first_name: string | null;
  last_name: string | null; email: string | null; phone: string | null;
  company: string | null; role: string | null; org_id: string | null;
  created_at: string | null;
};
type Activity = {
  id: string; action: string; table_name: string; created_at: string;
};
type Linked = { id: string; label: string; href: string };

export default function TeamMemberProfilePage() {
  const params = useParams() as { id: string };
  const memberId = params.id;
  const { profile, loading } = useProfile();
  const [member, setMember] = useState<Member | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const [orgName, setOrgName] = useState<string | null>(null);
  const [linked, setLinked] = useState<Linked[]>([]);
  const [activity, setActivity] = useState<Activity[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [denied, setDenied] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!profile || !memberId) return;
    // Self/admin only — do not query another person's profile/PII at all.
    if (!profile.isAdmin && memberId !== profile.id) {
      setDenied(true);
      setMember(null);
      setLoaded(true);
      return;
    }
    setDenied(false);
    const { data: row, error: err } = await supabase
      .from("profiles")
      .select("id, full_name, first_name, last_name, email, phone, company, role, org_id, created_at")
      .eq("id", memberId)
      .maybeSingle();
    if (err) {
      setError(err.message);
      setLoaded(true);
      return;
    }
    if (!row) {
      setMember(null);
      setLoaded(true);
      return;
    }
    setMember(row as Member);
    setError("");

    // Photo via the directory view (avatar_url; no extra PII).
    const { data: p } = await supabase
      .from("profiles_directory").select("avatar_url").eq("id", row.id).maybeSingle();
    setPhoto((p as { avatar_url?: string | null } | null)?.avatar_url ?? null);

    if (row.org_id) {
      const { data: org } = await supabase
        .from("organizations").select("name").eq("id", row.org_id).maybeSingle();
      setOrgName((org as { name?: string } | null)?.name ?? null);
    } else {
      setOrgName(null);
    }

    // Linked employee / contractor records, if any (RLS-gated).
    const [emp, con] = await Promise.all([
      supabase.from("employees").select("id, full_name, employment_type")
        .eq("profile_id", row.id).maybeSingle(),
      supabase.from("contractors").select("id, company_name")
        .eq("profile_id", row.id).maybeSingle(),
    ]);
    const links: Linked[] = [];
    if (emp.data) {
      links.push({
        id: `emp-${emp.data.id}`,
        label: `Employee record (${emp.data.employment_type})`,
        href: `/employees/${emp.data.id}`,
      });
    }
    if (con.data) {
      links.push({
        id: `con-${con.data.id}`,
        label: `Contractor record (${con.data.company_name})`,
        href: `/contractors/${con.data.id}`,
      });
    }
    setLinked(links);

    // Activity: managers only (audit_logs RLS enforces the same).
    if (profile.isAdmin) { // audit metadata can carry org-wide PII/dollars
      const { data: logs } = await supabase
        .from("audit_logs")
        .select("id, action, table_name, created_at")
        .eq("user_id", row.id)
        .order("created_at", { ascending: false })
        .limit(50);
      setActivity((logs as Activity[] | null) ?? []);
    } else {
      setActivity([]);
    }
    setLoaded(true);
  }, [profile, memberId]);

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

  if (!member) {
    return (
      <div className="w-full min-w-0">
        <PageHeader title="Team member profile" />
        <ErrorNote error={error} />
        <div className={card}>
          <p className="text-sm text-slate-600">
            {denied
              ? "Team member profiles are available to owner/admin accounts, or to the person themselves. Names and roles are on the team list."
              : "This team member was not found, or you do not have access to their profile."}
          </p>
          <Link href="/team" className={`${btnGhost} mt-4 inline-flex min-h-11 items-center`}>
            ← Back to team
          </Link>
        </div>
      </div>
    );
  }

  const name = displayName(member, "Team member");
  const isSelf = profile?.id === member.id;

  return (
    <div className="w-full min-w-0">
      <p className="mb-4">
        <Link href="/team" className="inline-flex min-h-11 items-center font-semibold text-emerald-700 underline">
          ← Back to team
        </Link>
      </p>
      <PageHeader title={name} sub={orgName ?? undefined} />
      <ErrorNote error={error} />

      <div className={`${card} mb-6`}>
        <div className="flex flex-wrap items-start gap-5">
          <Avatar name={name} photo={photo} sizeClass="h-24 w-24 text-3xl" />
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-2 text-sm">
              {member.role && <Badge text={member.role} />}
              {isSelf && <span className="text-xs text-slate-500">(you)</span>}
            </p>
            <dl className="mt-4 grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">Role</dt>
                <dd className="mt-0.5 capitalize text-slate-800">{member.role ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">Organization</dt>
                <dd className="mt-0.5 text-slate-800">{orgName ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">Email</dt>
                <dd className="mt-0.5 break-all text-slate-800">
                  {member.email ? (
                    <a href={`mailto:${member.email}`} className="font-semibold text-emerald-700 underline">
                      {member.email}
                    </a>
                  ) : "—"}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">Phone</dt>
                <dd className="mt-0.5 text-slate-800">
                  {member.phone ? (
                    <a href={`tel:${member.phone}`} className="font-semibold text-emerald-700 underline">
                      {member.phone}
                    </a>
                  ) : "—"}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">Company</dt>
                <dd className="mt-0.5 text-slate-800">{member.company ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">Member since</dt>
                <dd className="mt-0.5 text-slate-800">{fmtDate(member.created_at)}</dd>
              </div>
            </dl>
            {linked.length > 0 && (
              <p className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                {linked.map((l) => (
                  <Link
                    key={l.id}
                    href={l.href}
                    className="inline-flex min-h-11 items-center font-semibold text-emerald-700 underline"
                  >
                    {l.label} →
                  </Link>
                ))}
              </p>
            )}
            {isSelf && (
              <p className="mt-2 text-sm">
                <Link
                  href="/settings/profile"
                  className="inline-flex min-h-11 items-center font-semibold text-emerald-700 underline"
                >
                  Edit my profile and photo →
                </Link>
              </p>
            )}
          </div>
        </div>
      </div>

      {profile?.isAdmin && (
        <section
          aria-labelledby="member-activity"
          tabIndex={0}
          className={`${card} overflow-x-auto p-0`}
        >
          <h2 id="member-activity" className="px-5 pt-5 font-bold text-[#0a1f44]">
            Recent activity
          </h2>
          <p className="px-5 pt-1 text-sm text-slate-500">
            Manager-only audit trail: what changed and when, without record
            contents.
          </p>
          {activity.length === 0 ? (
            <Empty text="No recorded activity for this member." />
          ) : (
            <table className="mt-3 w-full text-left text-sm">
              <caption className="sr-only">Recent activity for {name}</caption>
              <thead>
                <tr className="border-b bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <th scope="col" className="px-4 py-3">When</th>
                  <th scope="col" className="px-4 py-3">Action</th>
                  <th scope="col" className="px-4 py-3">Area</th>
                </tr>
              </thead>
              <tbody>
                {activity.map((a) => (
                  <tr key={a.id} className="border-b">
                    <td className="px-4 py-3">
                      {new Date(a.created_at).toLocaleString()}
                    </td>
                    <td className="px-4 py-3 capitalize">{a.action.replaceAll("_", " ")}</td>
                    <td className="px-4 py-3 capitalize">
                      {a.table_name.replaceAll("_", " ")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
    </div>
  );
}
