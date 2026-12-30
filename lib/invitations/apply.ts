// lib/invitations/apply.ts — server-only shared invitation application.
//
// Used by POST /api/invitations/accept (raw token in the invite link) and
// POST /api/invitations/repair-pending (no token: an authenticated session
// whose email matches a still-pending invitation is the proof — this
// repairs accounts created after the invite link's token was dropped
// during signup, which previously left the invitation pending forever and
// a vendor with no contractor record).
//
// M7 security is preserved for both paths: expiry is required (a null
// expires_at is expired, not eternal), the signed-in email must match the
// invited email, and the invitation is CLAIMED first with an atomic
// conditional update (accepted_at set, both token columns cleared, only
// while unaccepted/unrevoked/unexpired) so two concurrent applies cannot
// both run. If attaching the profile or creating/linking the contractor
// record then fails, the claim and any profile change are rolled back
// (restoring the exact stored token values) so the invite can be retried.
//
// Accepting never downgrades or moves an existing member: a profile
// already attached to an org is rejected unless it is the same org and
// either the invited role outranks the current one (upgrade) or it is the
// exact same role (idempotent repair — e.g. profile already vendor in the
// org but the contractor record was never created and the invitation is
// still pending: the record is created/linked and the invite marked
// accepted, with no role/org change). An owner is therefore never
// downgraded or moved by an invitation.
//
// Vendor invites also create/link the contractors row the contractor
// portal looks up by profile_id (previously accept only set
// profiles.org_id/role, so invited contractors landed on "No contractor
// record linked to this login yet").
//
// Contractor TEAM invites (0036, invitations.contractor_id set) are the
// exception: the invitee joins the inviting contractor's company as a
// team member (contractor_team_members row, profile role "vendor",
// same org) and NO new contractors row is created — they are not a
// separate contractor company. They land on /vendor/team. A login that
// is already a contractor principal, or an active team member of a
// different company, cannot accept a team invite.
//
// Client TEAM invites (0039, invitations.client_company_id set) mirror
// that: the invitee joins the inviting client company with the scoped
// client_team_role (client_company_members row, profile role "client",
// org_id unchanged — a client needs no organization and no org
// membership is created). Guards mirror accept_client_company_
// invitation(): staff/contractor-linked logins and active members of
// another client company cannot accept; they land on /client/team.
import { createUserClient } from "@/lib/supabase/user";
import { logAudit } from "@/lib/audit/log-audit";
import {
  isMissingTokenHashColumn,
  lookupInvitationByToken,
} from "./token";

const ACCEPTABLE_ROLES = ["admin", "manager", "member", "client", "auditor", "viewer", "vendor"];

const ROLE_RANK: Record<string, number> = {
  owner: 100,
  admin: 80,
  manager: 60,
  member: 40,
  auditor: 30,
  viewer: 20,
  client: 10,
  vendor: 10,
};

export type InvitationRow = {
  id: string;
  email: string;
  role: string | null;
  org_id: string | null;
  expires_at: string | null;
  accepted_at: string | null;
  revoked_at: string | null;
  invitee_name?: string | null;
  created_at?: string | null;
  // 0036 contractor team invite: company being joined + scoped team
  // role. Null/absent on ordinary org invitations (and pre-0036).
  contractor_id?: string | null;
  contractor_team_role?: string | null;
  // 0039 client team invite: client company being joined + scoped
  // team role. org_id may be NULL for these (company org, staff
  // scoping only). Null/absent on ordinary invitations (pre-0039).
  client_company_id?: string | null;
  client_team_role?: string | null;
  invited_by?: string | null;
  // Exact stored token values, selected only so a failed apply can roll
  // the claim back faithfully. Never returned to clients or logged.
  token?: string | null;
  token_hash?: string | null;
};

export type ApplyInvitationResult =
  | {
      ok: true;
      role: string;
      landing: string;
      contractorId: string | null;
      alreadyAttached: boolean;
    }
  | {
      ok: false;
      status: number;
      error: string;
      code:
        | "revoked"
        | "already_accepted"
        | "expired"
        | "email_mismatch"
        | "profile_missing"
        | "already_member"
        | "server";
    };

export function landingForRole(role: string): string {
  if (role === "vendor") return "/contractor";
  if (role === "client") return "/client";
  return "/dashboard";
}

/** Escape LIKE/ILIKE wildcards so an email matches literally. */
function escLike(v: string): string {
  return v.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

function isMissingColumn(error: unknown, column: string): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { code?: string; message?: string; details?: string };
  const text = `${e.message ?? ""} ${e.details ?? ""}`;
  return (e.code === "PGRST204" || e.code === "42703") && text.includes(column);
}

/**
 * True when an error means invitations.invitee_name does not exist yet
 * (migration 0012 not run in this project).
 */
export function isMissingInviteeNameColumn(error: unknown): boolean {
  return isMissingColumn(error, "invitee_name");
}

const INVITATION_COLUMNS =
  "id, email, role, org_id, expires_at, accepted_at, revoked_at, created_at, invited_by";
// Optional columns by migration: invitee_name (0012), contractor_id +
// contractor_team_role (0036). Dropped one at a time on missing-column
// errors so accept keeps working before those migrations run.
const INVITATION_OPTIONAL_COLUMNS = [
  "invitee_name",
  "contractor_id",
  "contractor_team_role",
  "client_company_id",
  "client_team_role",
];

/**
 * Find an invitation by raw token (hash first, legacy plaintext second —
 * see token.ts), selecting optional columns when they exist and
 * retrying without each missing one (pre-0012 / pre-0036).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function lookupInvitationForAccept(supabase: any, token: string) {
  const optional = [...INVITATION_OPTIONAL_COLUMNS];
  for (let attempt = 0; attempt <= INVITATION_OPTIONAL_COLUMNS.length; attempt++) {
    const columns = [INVITATION_COLUMNS, ...optional].join(", ");
    const result = await lookupInvitationByToken(supabase, token, columns);
    if (!result.error) {
      return {
        ...result,
        data: result.data
          ? {
              invitee_name: null,
              contractor_id: null,
              contractor_team_role: null,
              client_company_id: null,
              client_team_role: null,
              ...result.data,
            }
          : null,
      };
    }
    const missing = optional.find((col) => isMissingColumn(result.error, col));
    if (!missing) return result;
    optional.splice(optional.indexOf(missing), 1);
  }
  return { data: null, error: new Error("invitation lookup failed"), matchedBy: null };
}

/**
 * Most recent still-pending invitation for an email (case-insensitive):
 * unaccepted, unrevoked, expires_at in the future (null expiry never
 * matches, so it stays expired). Token columns are selected only for
 * claim rollback. Tolerates missing invitee_name (pre-0012) and
 * token_hash (pre-0015) columns by dropping them and retrying.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function findPendingInvitationByEmail(supabase: any, email: string) {
  const optional = [...INVITATION_OPTIONAL_COLUMNS, "token_hash"];
  // Fixed bound: `optional` shrinks as missing columns are dropped, so
  // bounding on its live length would give up before the final retry
  // when several columns are missing.
  for (let attempt = 0; attempt <= INVITATION_OPTIONAL_COLUMNS.length + 1; attempt++) {
    const columns = [
      INVITATION_COLUMNS,
      ...optional,
      "token",
    ].join(", ");
    const { data, error } = await supabase
      .from("invitations")
      .select(columns)
      .ilike("email", escLike(email.trim()))
      .is("accepted_at", null)
      .is("revoked_at", null)
      .gt("expires_at", new Date().toISOString())
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!error) {
      return {
        data: data
          ? {
              invitee_name: null,
              contractor_id: null,
              contractor_team_role: null,
              client_company_id: null,
              client_team_role: null,
              token_hash: null,
              ...data,
            }
          : null,
        error: null,
      };
    }
    const missing = optional.find((col) => isMissingColumn(error, col));
    if (!missing) return { data: null, error };
    optional.splice(optional.indexOf(missing), 1);
  }
  return { data: null, error: new Error("invitation lookup failed") };
}

/**
 * Resolve the Bearer access token to the signed-in user. Returns
 * missingToken=true when no Bearer header was sent at all so routes can
 * keep their distinct "sign in" vs "invalid session" messages.
 */
export async function authenticateBearerUser(
  req: Request
): Promise<
  | { user: { id: string; email: string }; missingToken: false }
  | { user: null; missingToken: boolean }
> {
  const authHeader = req.headers.get("authorization") || "";
  const accessToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
  if (!accessToken) return { user: null, missingToken: true };
  const userClient = createUserClient(accessToken);
  const { data: userData, error: userErr } = await userClient.auth.getUser();
  if (userErr || !userData?.user?.email) return { user: null, missingToken: false };
  return {
    user: { id: userData.user.id, email: userData.user.email },
    missingToken: false,
  };
}

type ProfileRow = {
  id: string;
  org_id: string | null;
  role: string | null;
  full_name: string | null;
  first_name: string | null;
  last_name: string | null;
  company: string | null;
  phone: string | null;
  email: string | null;
};

function clean(v: unknown): string | null {
  const s = typeof v === "string" ? v.trim() : "";
  return s ? s : null;
}

/**
 * Create or link the contractors record for a vendor invitee:
 *   1. a record already linked by profile_id wins as-is (its org_id is
 *      filled in only when null — a record belonging to another org is
 *      never moved);
 *   2. else an unlinked-by-login record in the same org with a matching
 *      email (case-insensitive) is linked to this profile;
 *   3. else a new onboarding record is inserted.
 * Returns the contractor id, or an error the caller must roll back on.
 */
async function ensureContractorRecord(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  inv: InvitationRow,
  profile: ProfileRow,
  user: { id: string; email: string }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<{ id: string; error: null } | { id: null; error: any }> {
  const byProfile = await supabase
    .from("contractors")
    .select("id, org_id, profile_id")
    .eq("profile_id", user.id)
    .limit(1)
    .maybeSingle();
  if (byProfile.error) return { id: null, error: byProfile.error };
  if (byProfile.data) {
    if (!byProfile.data.org_id) {
      const { error } = await supabase
        .from("contractors")
        .update({ org_id: inv.org_id, updated_at: new Date().toISOString() })
        .eq("id", byProfile.data.id)
        .is("org_id", null);
      if (error) return { id: null, error };
    }
    return { id: byProfile.data.id, error: null };
  }

  const byEmail = await supabase
    .from("contractors")
    .select("id, org_id, profile_id")
    .eq("org_id", inv.org_id)
    .ilike("email", escLike(user.email.trim()))
    .is("profile_id", null) // never steal a record linked to another login
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (byEmail.error) return { id: null, error: byEmail.error };
  if (byEmail.data) {
    const { data: linked, error } = await supabase
      .from("contractors")
      .update({ profile_id: user.id, updated_at: new Date().toISOString() })
      .eq("id", byEmail.data.id)
      .is("profile_id", null)
      .select("id")
      .maybeSingle();
    if (error) return { id: null, error };
    if (!linked) {
      return { id: null, error: new Error("contractor record not found to link") };
    }
    return { id: linked.id, error: null };
  }

  const fullName =
    clean(profile.full_name) ||
    clean([profile.first_name, profile.last_name].filter(Boolean).join(" "));
  const inviteeName = clean(inv.invitee_name);
  const emailPrefix = clean(user.email.split("@")[0]);
  const { data: inserted, error } = await supabase
    .from("contractors")
    .insert({
      org_id: inv.org_id,
      profile_id: user.id,
      company_name:
        clean(profile.company) || inviteeName || fullName || emailPrefix || user.email,
      contact_name: fullName || inviteeName,
      email: user.email,
      phone: clean(profile.phone),
      status: "onboarding",
    })
    .select("id")
    .single();
  if (!error && inserted) return { id: inserted.id, error: null };

  // Unique profile_id race: a concurrent apply created the record first.
  if (error?.code === "23505") {
    const retry = await supabase
      .from("contractors")
      .select("id")
      .eq("profile_id", user.id)
      .limit(1)
      .maybeSingle();
    if (!retry.error && retry.data) return { id: retry.data.id, error: null };
  }
  return { id: null, error: error ?? new Error("contractor insert failed") };
}

const TEAM_ROLES = ["team_member", "team_lead"];

/**
 * Link a contractor-team invitee to the inviting company (0036).
 * Deliberately creates NO contractors row: the invitee is a team
 * member of that company, not a separate contractor company, and
 * contractors.profile_id stays unique to the company's principal.
 * Pre-claim guards in applyInvitation already rejected principals and
 * members of other companies; this re-checks under the claim and is
 * idempotent for a repair re-apply (same company, already active).
 */
async function ensureTeamMembership(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  inv: InvitationRow,
  user: { id: string; email: string }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<{ id: string; error: null } | { id: null; error: any }> {
  const teamRole = TEAM_ROLES.includes(inv.contractor_team_role ?? "")
    ? inv.contractor_team_role!
    : "team_member";

  const existing = await supabase
    .from("contractor_team_members")
    .select("id, contractor_id, status")
    .eq("profile_id", user.id)
    .eq("status", "active")
    .limit(1)
    .maybeSingle();
  if (existing.error) return { id: null, error: existing.error };
  if (existing.data) {
    if (existing.data.contractor_id === inv.contractor_id) {
      return { id: existing.data.id, error: null };
    }
    return {
      id: null,
      error: new Error("already an active team member of another contractor"),
    };
  }

  // A removed membership for this company/email is revived rather than
  // duplicated (partial unique index on active rows only).
  const removed = await supabase
    .from("contractor_team_members")
    .select("id")
    .eq("contractor_id", inv.contractor_id)
    .ilike("email", escLike(user.email.trim()))
    .eq("status", "removed")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (removed.error) return { id: null, error: removed.error };
  if (removed.data) {
    const { data: revived, error } = await supabase
      .from("contractor_team_members")
      .update({
        profile_id: user.id,
        org_id: inv.org_id,
        team_role: teamRole,
        status: "active",
        invited_by: inv.invited_by ?? null,
        invitation_id: inv.id,
        joined_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("id", removed.data.id)
      .eq("status", "removed")
      .select("id")
      .maybeSingle();
    if (error) return { id: null, error };
    if (revived) return { id: revived.id, error: null };
    // Lost a race — fall through to insert / unique handling below.
  }

  const { data: inserted, error } = await supabase
    .from("contractor_team_members")
    .insert({
      org_id: inv.org_id,
      contractor_id: inv.contractor_id,
      profile_id: user.id,
      email: user.email,
      team_role: teamRole,
      status: "active",
      invited_by: inv.invited_by ?? null,
      invitation_id: inv.id,
      joined_at: new Date().toISOString(),
    })
    .select("id")
    .single();
  if (!error && inserted) return { id: inserted.id, error: null };
  if (error?.code === "23505") {
    const retry = await supabase
      .from("contractor_team_members")
      .select("id, contractor_id")
      .eq("profile_id", user.id)
      .eq("status", "active")
      .limit(1)
      .maybeSingle();
    if (!retry.error && retry.data?.contractor_id === inv.contractor_id) {
      return { id: retry.data.id, error: null };
    }
  }
  return { id: null, error: error ?? new Error("team membership insert failed") };
}

const CLIENT_TEAM_ROLES = ["team_lead", "team_member", "billing", "viewer"];

/**
 * Activate a client-team invitee's membership (0039), mirroring
 * accept_client_company_invitation(): the pending member row created
 * by invite_client_team_member() (matched by invitation id, else by
 * email in that company) becomes active with this login; a missing
 * row is inserted. An already-active row for this company keeps its
 * role (idempotent repair). Profile role/org are handled by the
 * caller (role -> "client", org unchanged).
 */
async function ensureClientTeamMembership(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  inv: InvitationRow,
  user: { id: string; email: string }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<{ id: string; error: null } | { id: null; error: any }> {
  const teamRole = CLIENT_TEAM_ROLES.includes(inv.client_team_role ?? "")
    ? inv.client_team_role!
    : "team_member";
  const now = new Date().toISOString();

  const memberCols = "id, status, team_role, joined_at";
  const [byInvite, byEmail] = await Promise.all([
    supabase
      .from("client_company_members")
      .select(memberCols)
      .eq("client_company_id", inv.client_company_id)
      .eq("invitation_id", inv.id)
      .in("status", ["invited", "active"])
      .limit(5),
    supabase
      .from("client_company_members")
      .select(memberCols)
      .eq("client_company_id", inv.client_company_id)
      .ilike("email", escLike(user.email.trim()))
      .in("status", ["invited", "active"])
      .limit(5),
  ]);
  const rowsErr = byInvite.error || byEmail.error;
  if (rowsErr) return { id: null, error: rowsErr };
  const rows = [...(byInvite.data ?? []), ...(byEmail.data ?? [])];
  const existing =
    rows.find((r: { status: string }) => r.status === "active") ??
    rows[0] ??
    null;

  if (existing) {
    const { data: updated, error } = await supabase
      .from("client_company_members")
      .update({
        profile_id: user.id,
        status: "active",
        team_role: existing.status === "active" ? existing.team_role : teamRole,
        invitation_id: inv.id,
        joined_at: existing.joined_at ?? now,
        updated_at: now,
      })
      .eq("id", existing.id)
      .select("id")
      .maybeSingle();
    if (error) return { id: null, error };
    if (updated) return { id: updated.id, error: null };
    return { id: null, error: new Error("client team membership not found to activate") };
  }

  const { data: inserted, error } = await supabase
    .from("client_company_members")
    .insert({
      client_company_id: inv.client_company_id,
      org_id: inv.org_id,
      profile_id: user.id,
      email: user.email.trim().toLowerCase(),
      display_name: clean(inv.invitee_name),
      team_role: teamRole,
      status: "active",
      invited_by: inv.invited_by ?? null,
      invitation_id: inv.id,
      joined_at: now,
    })
    .select("id")
    .single();
  if (!error && inserted) return { id: inserted.id, error: null };
  if (error?.code === "23505") {
    const retry = await supabase
      .from("client_company_members")
      .select("id")
      .eq("profile_id", user.id)
      .eq("status", "active")
      .limit(1)
      .maybeSingle();
    if (!retry.error && retry.data) return { id: retry.data.id, error: null };
  }
  return { id: null, error: error ?? new Error("client team membership insert failed") };
}

/**
 * Create or link the employees record for a staff invitee
 * (member/manager/admin), mirroring ensureContractorRecord for
 * vendors. Without this, an invited employee had a profile role but
 * no employee row: My Work/timesheets/expenses found nothing, and
 * self-creating the row is admin-only under RLS for member/manager.
 *   1. a record already linked by profile_id wins as-is;
 *   2. else an unlinked record in the same org with a matching email
 *      is linked (never a record linked to another login);
 *   3. else a new 1099 record is inserted, role mapped from the
 *      profile role (member -> employee).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function ensureEmployeeRecord(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  inv: InvitationRow,
  profile: ProfileRow,
  user: { id: string; email: string },
  role: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<{ id: string; error: null } | { id: null; error: any }> {
  const byProfile = await supabase
    .from("employees").select("id, org_id").eq("profile_id", user.id)
    .limit(1).maybeSingle();
  if (byProfile.error) return { id: null, error: byProfile.error };
  if (byProfile.data) return { id: byProfile.data.id, error: null };

  const byEmail = await supabase
    .from("employees").select("id")
    .eq("org_id", inv.org_id)
    .ilike("email", escLike(user.email.trim()))
    .is("profile_id", null)
    .order("created_at", { ascending: true })
    .limit(1).maybeSingle();
  if (byEmail.error) return { id: null, error: byEmail.error };
  if (byEmail.data) {
    const { data: linked, error } = await supabase
      .from("employees").update({ profile_id: user.id })
      .eq("id", byEmail.data.id).is("profile_id", null)
      .select("id").maybeSingle();
    if (error) return { id: null, error };
    if (!linked) return { id: null, error: new Error("employee record not found to link") };
    return { id: linked.id, error: null };
  }

  const fullName =
    clean(profile.full_name) ||
    clean([profile.first_name, profile.last_name].filter(Boolean).join(" ")) ||
    clean(inv.invitee_name) ||
    user.email;
  const { data: inserted, error } = await supabase
    .from("employees")
    .insert({
      org_id: inv.org_id,
      profile_id: user.id,
      full_name: fullName,
      email: user.email,
      phone: clean(profile.phone),
      employment_type: "1099",
      role: role === "manager" ? "manager" : role === "admin" ? "admin" : "employee",
    })
    .select("id").single();
  if (!error && inserted) return { id: inserted.id, error: null };
  if (error?.code === "23505") {
    const retry = await supabase
      .from("employees").select("id").eq("profile_id", user.id)
      .limit(1).maybeSingle();
    if (!retry.error && retry.data) return { id: retry.data.id, error: null };
  }
  return { id: null, error: error ?? new Error("employee insert failed") };
}

/**
 * Apply an invitation to the signed-in user: claim-first, attach the
 * profile to the org with the invited role, and for vendors
 * create/link the contractor record. `source` is only recorded in the
 * audit metadata ("token" for the invite link, "repair" for the
 * email-matched repair path); the guards are identical either way.
 */
export async function applyInvitation({
  supabase,
  invitation: inv,
  user,
  source,
}: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any;
  invitation: InvitationRow;
  user: { id: string; email: string };
  source: "token" | "repair";
}): Promise<ApplyInvitationResult> {
  const fail = (
    status: number,
    error: string,
    code: Extract<ApplyInvitationResult, { ok: false }>["code"]
  ): ApplyInvitationResult => ({ ok: false, status, error, code });

  if (inv.revoked_at) return fail(410, "Invitation was revoked", "revoked");
  if (inv.accepted_at) {
    return fail(409, "Invitation already accepted", "already_accepted");
  }
  if (!inv.expires_at || new Date(inv.expires_at) <= new Date()) {
    return fail(410, "Invitation expired", "expired");
  }
  if (inv.email.toLowerCase() !== user.email.toLowerCase()) {
    return fail(
      403,
      "This invitation was sent to a different email address",
      "email_mismatch"
    );
  }

  // Contractor team invite (0036): profile role is forced to "vendor"
  // no matter what the row says (the 0036 guard trigger also enforces
  // this at write time) — a team invite can never grant staff/client/
  // admin access.
  const isTeamInvite = Boolean(inv.contractor_id);
  // Client team invite (0039): profile role is forced to "client" no
  // matter what the row says (the 0039 guard trigger enforces the same
  // at write time) — it can never grant staff/contractor access.
  const isClientTeamInvite = Boolean(inv.client_company_id);
  const role = isTeamInvite
    ? "vendor"
    : isClientTeamInvite
      ? "client"
      : ACCEPTABLE_ROLES.includes(inv.role ?? "")
        ? inv.role!
        : "viewer";

  // No-downgrade / no-move guard, checked BEFORE claiming so a rejected
  // apply does not burn the invitation.
  const { data: profile, error: profileFetchErr } = await supabase
    .from("profiles")
    .select("id, org_id, role, full_name, first_name, last_name, company, phone, email")
    .eq("id", user.id)
    .maybeSingle();
  if (profileFetchErr) {
    console.error("[invitations/apply] profile lookup failed:", profileFetchErr.message);
    return fail(500, "Server error", "server");
  }
  if (!profile) {
    return fail(
      409,
      "Your account profile is not set up yet. Contact support before accepting this invitation.",
      "profile_missing"
    );
  }

  if (isTeamInvite) {
    // The company must still exist in the invitation's org, and the
    // invitee must not already be a contractor principal or an active
    // team member of a different company. Checked before claiming so
    // a rejected apply does not burn the invitation.
    const [company, asPrincipal, membership] = await Promise.all([
      supabase
        .from("contractors")
        .select("id, org_id")
        .eq("id", inv.contractor_id)
        .maybeSingle(),
      supabase
        .from("contractors")
        .select("id")
        .eq("profile_id", user.id)
        .limit(1)
        .maybeSingle(),
      supabase
        .from("contractor_team_members")
        .select("id, contractor_id")
        .eq("profile_id", user.id)
        .eq("status", "active")
        .limit(1)
        .maybeSingle(),
    ]);
    if (company.error || asPrincipal.error || membership.error) {
      console.error(
        "[invitations/apply] team invite guard lookup failed:",
        company.error?.message ?? asPrincipal.error?.message ?? membership.error?.message
      );
      return fail(500, "Server error", "server");
    }
    if (!company.data || company.data.org_id !== inv.org_id) {
      return fail(
        409,
        "This team invitation is no longer valid. Ask the contractor to send a new one.",
        "already_member"
      );
    }
    if (asPrincipal.data) {
      return fail(
        409,
        "You already have your own contractor company login, so you cannot join another contractor's team.",
        "already_member"
      );
    }
    if (membership.data && membership.data.contractor_id !== inv.contractor_id) {
      return fail(
        409,
        "You are already on another contractor's team.",
        "already_member"
      );
    }
  }

  if (isClientTeamInvite) {
    // Mirror accept_client_company_invitation() guards BEFORE claiming
    // so a rejected apply does not burn the invitation: company still
    // active, invitee is a client-side login (client/viewer/vendor,
    // never staff), not contractor-linked, not an active member of a
    // different client company, and profile org is NULL or the
    // company org (0039 member guard).
    if (!["client", "viewer", "vendor"].includes(String(profile.role ?? "viewer"))) {
      return fail(
        409,
        "This account cannot join a client team. Sign in with a client account, or ask iVIbeZ admin.",
        "already_member"
      );
    }
    const [company, asContractor, contractorTeam, clientTeam] = await Promise.all([
      supabase
        .from("client_companies")
        .select("id, org_id, status")
        .eq("id", inv.client_company_id)
        .maybeSingle(),
      supabase
        .from("contractors")
        .select("id")
        .eq("profile_id", user.id)
        .limit(1)
        .maybeSingle(),
      supabase
        .from("contractor_team_members")
        .select("id")
        .eq("profile_id", user.id)
        .eq("status", "active")
        .limit(1)
        .maybeSingle(),
      supabase
        .from("client_company_members")
        .select("id, client_company_id")
        .eq("profile_id", user.id)
        .eq("status", "active")
        .limit(1)
        .maybeSingle(),
    ]);
    const guardErr =
      company.error || asContractor.error || contractorTeam.error || clientTeam.error;
    if (guardErr) {
      console.error(
        "[invitations/apply] client team invite guard lookup failed:",
        guardErr.message
      );
      return fail(500, "Server error", "server");
    }
    if (!company.data || company.data.status !== "active") {
      return fail(
        409,
        "This team invitation is no longer valid. Ask the company to send a new one.",
        "already_member"
      );
    }
    if (asContractor.data || contractorTeam.data) {
      return fail(
        409,
        "A contractor login cannot join a client team.",
        "already_member"
      );
    }
    if (clientTeam.data && clientTeam.data.client_company_id !== inv.client_company_id) {
      return fail(
        409,
        "You already belong to a client company, so you cannot join another one.",
        "already_member"
      );
    }
    if (profile.org_id && profile.org_id !== company.data.org_id) {
      return fail(
        409,
        "This account is attached to a different organization and cannot join this client team. Ask iVIbeZ admin.",
        "already_member"
      );
    }
  }

  let alreadyAttached = false;
  if (isClientTeamInvite) {
    // No org attach for client team invites: only the role flips to
    // "client" (org_id stays exactly as it is, usually NULL).
    alreadyAttached = profile.role === "client";
  } else if (profile.org_id) {
    const existingRank = ROLE_RANK[String(profile.role ?? "")] ?? 0;
    const invitedRank = ROLE_RANK[role] ?? 0;
    const sameOrg = profile.org_id === inv.org_id;
    alreadyAttached = sameOrg && profile.role === role;
    const sameOrgUpgrade = sameOrg && invitedRank > existingRank;
    if (!alreadyAttached && !sameOrgUpgrade) {
      return fail(
        409,
        sameOrg
          ? "You are already a member of this organization with an equal or higher role."
          : "You already belong to another organization. An invitation cannot move or downgrade your account.",
        "already_member"
      );
    }
  }

  // Claim-first: atomically mark accepted and clear both token columns,
  // only while still unaccepted, unrevoked and unexpired. A concurrent
  // accept/repair/revoke/expiry makes this match 0 rows.
  const claimedAt = new Date().toISOString();
  const claim = async (fields: Record<string, unknown>) =>
    supabase
      .from("invitations")
      .update(fields as never)
      .eq("id", inv.id)
      .is("accepted_at", null)
      .is("revoked_at", null)
      .gt("expires_at", new Date().toISOString())
      .select("id")
      .maybeSingle();

  let { data: claimed, error: claimErr } = await claim({
    accepted_at: claimedAt,
    token: null,
    token_hash: null,
  });
  if (claimErr && isMissingTokenHashColumn(claimErr)) {
    // Pre-0015: no token_hash column to clear.
    ({ data: claimed, error: claimErr } = await claim({
      accepted_at: claimedAt,
      token: null,
    }));
  }
  if (claimErr) {
    console.error("[invitations/apply] claim failed:", claimErr.message);
    return fail(500, "Server error", "server");
  }
  if (!claimed) {
    return fail(409, "Invitation already accepted", "already_accepted");
  }

  // Roll the claim (and any profile change) back so the same invitation
  // can be retried. Guarded on our claim timestamp so a later state
  // change is never clobbered; restores the exact stored token values.
  let profileUpdated = false;
  const rollback = async () => {
    if (profileUpdated) {
      const { error: profileRollbackErr } = await supabase
        .from("profiles")
        .update({
          org_id: profile.org_id,
          role: profile.role,
          updated_at: new Date().toISOString(),
        })
        .eq("id", user.id);
      if (profileRollbackErr) {
        console.error(
          "[invitations/apply] profile rollback failed:",
          profileRollbackErr.message
        );
      }
    }
    const unclaim = async (fields: Record<string, unknown>) =>
      supabase
        .from("invitations")
        .update(fields as never)
        .eq("id", inv.id)
        .eq("accepted_at", claimedAt);
    let { error: rollbackErr } = await unclaim({
      accepted_at: null,
      token: inv.token ?? null,
      token_hash: inv.token_hash ?? null,
      expires_at: inv.expires_at,
    });
    if (rollbackErr && isMissingTokenHashColumn(rollbackErr)) {
      ({ error: rollbackErr } = await unclaim({
        accepted_at: null,
        token: inv.token ?? null,
        expires_at: inv.expires_at,
      }));
    }
    if (rollbackErr) {
      console.error("[invitations/apply] claim rollback failed:", rollbackErr.message);
    }
  };

  if (!alreadyAttached) {
    const { data: updatedProfile, error: profileErr } = await supabase
      .from("profiles")
      .update({
        // Client team invite: role only — never attach to an org.
        ...(isClientTeamInvite ? {} : { org_id: inv.org_id }),
        role,
        updated_at: new Date().toISOString(),
      })
      .eq("id", user.id)
      .select("id")
      .maybeSingle();
    if (profileErr || !updatedProfile) {
      console.error(
        "[invitations/apply] profile update failed:",
        profileErr?.message ?? "profile row not found"
      );
      await rollback();
      return fail(500, "Server error", "server");
    }
    profileUpdated = true;
  }

  let contractorId: string | null = null;
  if (["member", "manager", "admin"].includes(role)) {
    const ensuredEmp = await ensureEmployeeRecord(supabase, inv, profile, user, role);
    if (ensuredEmp.error || !ensuredEmp.id) {
      console.error(
        "[invitations/apply] employee record failed:",
        ensuredEmp.error?.message ?? "unknown error"
      );
      await rollback();
      return fail(500, "Server error", "server");
    }
  }
  if (role === "vendor" && isTeamInvite) {
    // Team member of the inviting company — no separate contractors
    // row. contractorId reported/audited is the parent company.
    const ensuredTeam = await ensureTeamMembership(supabase, inv, user);
    if (ensuredTeam.error || !ensuredTeam.id) {
      console.error(
        "[invitations/apply] team membership failed:",
        ensuredTeam.error?.message ?? "unknown error"
      );
      await rollback();
      return fail(500, "Server error", "server");
    }
    contractorId = inv.contractor_id ?? null;
  } else if (role === "vendor") {
    const ensured = await ensureContractorRecord(supabase, inv, profile, user);
    if (ensured.error || !ensured.id) {
      console.error(
        "[invitations/apply] contractor record failed:",
        ensured.error?.message ?? "unknown error"
      );
      await rollback();
      return fail(500, "Server error", "server");
    }
    contractorId = ensured.id;
  }

  if (isClientTeamInvite) {
    const ensuredClientTeam = await ensureClientTeamMembership(supabase, inv, user);
    if (ensuredClientTeam.error || !ensuredClientTeam.id) {
      console.error(
        "[invitations/apply] client team membership failed:",
        ensuredClientTeam.error?.message ?? "unknown error"
      );
      await rollback();
      return fail(500, "Server error", "server");
    }
  }

  await logAudit({
    supabase,
    org_id: inv.org_id,
    user_id: user.id,
    action: "invite_accepted",
    entity_type: "invitation",
    entity_id: inv.id,
    metadata: {
      role,
      source,
      already_attached: alreadyAttached,
      contractor_id: contractorId,
      ...(isTeamInvite
        ? { contractor_team_role: inv.contractor_team_role ?? "team_member" }
        : {}),
      ...(isClientTeamInvite
        ? {
            client_company_id: inv.client_company_id,
            client_team_role: inv.client_team_role ?? "team_member",
          }
        : {}),
    },
  });

  return {
    ok: true,
    role,
    // Team members land on their company's team page inside the
    // contractor portal (their login has no contractors row of its
    // own for /contractor to resolve — see 0036 header).
    landing: isTeamInvite
      ? "/vendor/team"
      : isClientTeamInvite
        ? "/client/team"
        : landingForRole(role),
    contractorId,
    alreadyAttached,
  };
}
