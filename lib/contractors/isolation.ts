/* eslint-disable @typescript-eslint/no-explicit-any -- contractors (0016) is not in the generated Database types yet, same pattern as lib/contractors/link-login.ts. */
// lib/contractors/isolation.ts — server-only contractor isolation
// (migration 0037 mirrors this in SQL as public.is_contractor_login()).
//
// Standing rule: a contractor sees ONLY their own contract,
// assignments, documents, payouts and progress (+ profile/team).
// Never other contractors/companies, admin inbox/messages, proposals,
// quotes, invoices, service requests or CRM — even when the same
// person/email also appears as a client on those records, and even
// when a contract they work on is linked to a request/message.
//
// Who counts as a contractor login:
//   * role 'vendor'/'contractor' (public signup mints 'vendor', and
//     invitation acceptance flips contractor invitees to 'vendor'), OR
//   * a contractors roster row linked to the login (profile_id), OR
//   * a contractors roster row whose email matches the login email
//     (covers a dual client/contractor whose role is still 'client'
//     and whose roster row was never linked), OR
//   * an active contractor_team_members row (0036) for the login /
//     email — a team member belongs to one contractor company and
//     gets the same isolation as its principal.
// Staff roles (owner/admin/manager/member) and platform admins are
// never contractor-isolated: their access stays governed by the
// admin-all / manager-assigned / employee-no-dollars rules, even if
// they also have a contractor roster row.

export const CONTRACTOR_ROLES = ["vendor", "contractor"];
export const STAFF_ROLES = ["owner", "admin", "super_admin", "manager", "member"];

export function isContractorRole(role: string | null | undefined): boolean {
  return CONTRACTOR_ROLES.includes(role ?? "");
}

export function isStaffRole(role: string | null | undefined): boolean {
  return STAFF_ROLES.includes(role ?? "");
}

function normEmail(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

/**
 * True when this email belongs to a contractor: a roster row carries
 * it, or a profile with that email has a contractor role / linked
 * roster row. Used to stop client signed links, quotes, invoices,
 * proposals and client documents being sent to a contractor address.
 * Best-effort: a lookup failure returns false (callers that must fail
 * closed check the signed-in caller with isContractorLogin instead).
 */
export async function emailIsContractor(
  svc: any,
  email: string | null | undefined
): Promise<boolean> {
  const e = normEmail(email);
  if (!e) return false;
  try {
    const { data: roster } = await svc
      .from("contractors")
      .select("id")
      .ilike("email", e)
      .limit(1);
    if (roster?.length) return true;
    const { data: team } = await svc
      .from("contractor_team_members")
      .select("id")
      .ilike("email", e)
      .eq("status", "active")
      .limit(1);
    if (team?.length) return true;
  } catch {
    /* contractors/team tables missing (pre-0016/0036): fall through */
  }
  try {
    const { data: profile } = await svc
      .from("profiles")
      .select("id,role")
      .ilike("email", e)
      .maybeSingle();
    if (!profile) return false;
    if (isStaffRole(profile.role)) return false;
    if (isContractorRole(profile.role)) return true;
    const { data: linked } = await svc
      .from("contractors")
      .select("id")
      .eq("profile_id", profile.id)
      .limit(1);
    return Boolean(linked?.length);
  } catch {
    return false;
  }
}

/**
 * True when the signed-in caller must be contractor-isolated.
 * `role`/`email` come from the caller's profile row when available.
 */
export async function isContractorLogin(
  svc: any,
  params: {
    userId: string;
    email?: string | null;
    role?: string | null;
    isPlatformAdmin?: boolean;
  }
): Promise<boolean> {
  if (params.isPlatformAdmin) return false;
  let role = params.role ?? null;
  let email = normEmail(params.email);
  if (role == null || !email) {
    try {
      const { data: profile } = await svc
        .from("profiles")
        .select("email,role")
        .eq("id", params.userId)
        .maybeSingle();
      if (profile) {
        role = role ?? profile.role ?? null;
        email = email || normEmail(profile.email);
      }
    } catch {
      /* fall through with what we have */
    }
  }
  if (isStaffRole(role)) return false;
  if (isContractorRole(role)) return true;
  try {
    const { data: linked } = await svc
      .from("contractors")
      .select("id")
      .eq("profile_id", params.userId)
      .limit(1);
    if (linked?.length) return true;
    const { data: team } = await svc
      .from("contractor_team_members")
      .select("id")
      .eq("profile_id", params.userId)
      .eq("status", "active")
      .limit(1);
    if (team?.length) return true;
  } catch {
    /* pre-0016/0036 */
  }
  if (email) {
    try {
      const { data: roster } = await svc
        .from("contractors")
        .select("id")
        .ilike("email", email)
        .limit(1);
      if (roster?.length) return true;
      const { data: team } = await svc
        .from("contractor_team_members")
        .select("id")
        .ilike("email", email)
        .eq("status", "active")
        .limit(1);
      if (team?.length) return true;
    } catch {
      /* pre-0016/0036 */
    }
  }
  return false;
}

/**
 * True when a profile id belongs to a contractor-isolated login
 * (used for notification recipients and client-side mail targets).
 */
export async function profileIsContractor(
  svc: any,
  profileId: string | null | undefined
): Promise<boolean> {
  if (!profileId) return false;
  try {
    const { data: profile } = await svc
      .from("profiles")
      .select("email,role")
      .eq("id", profileId)
      .maybeSingle();
    if (!profile) return false;
    return isContractorLogin(svc, {
      userId: profileId,
      email: profile.email,
      role: profile.role,
    });
  } catch {
    return false;
  }
}
