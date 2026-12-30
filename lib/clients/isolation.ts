/* eslint-disable @typescript-eslint/no-explicit-any -- service-role reads of untyped tables, same pattern as lib/contractors/isolation. */
// lib/clients/isolation.ts — server-only client isolation, the mirror
// image of lib/contractors/isolation.ts (0037).
//
// Standing rule: a client sees ONLY their own (or their client
// company's, 0039) requests, quotes, contracts, invoices, documents,
// agreements, reviews and referrals. Never the admin Clients command
// center, CRM, inbox, proposals admin, contractor roster/documents/
// agreements/bids/payouts, employees/timesheets/expenses, reports or
// any other client's records — even when the same person/email also
// appears as a contractor or employee on those records.
//
// Who counts as a client login:
//   * role 'client' (invitation acceptance / claim promotion), OR
//   * an active client_company_members row (0039) for the login/email
//     whose profile is not staff/contractor.
// Staff roles (owner/admin/manager/member) and platform admins are
// never client-isolated. A contractor identity (roster/team, 0037)
// also wins over a stale 'client' role in ClientShell — the helpers
// here therefore report "client" only for a plain client identity,
// so contractor material is never sent to a client address and
// client material is never sent to a contractor address.
import { escapeFilterValue } from "@/lib/security/validate";
import { isStaffRole, isContractorRole } from "@/lib/contractors/isolation";

export function isClientRole(role: string | null | undefined): boolean {
  return role === "client";
}

function normEmail(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

/**
 * True when this email belongs to a client login: a profile with that
 * email has role 'client', or an active client_company_members row
 * (0039) carries it. Used to stop contractor agreements, bid invites
 * and contractor-team invites being sent to a client address.
 * Best-effort: a lookup failure returns false (callers that must fail
 * closed check the signed-in caller with isClientLogin instead).
 */
export async function emailIsClient(
  svc: any,
  email: string | null | undefined
): Promise<boolean> {
  const e = normEmail(email);
  if (!e) return false;
  try {
    const { data: profile } = await svc
      .from("profiles")
      .select("id,role")
      .ilike("email", escapeFilterValue(e))
      .maybeSingle();
    if (profile) {
      if (isStaffRole(profile.role) || isContractorRole(profile.role)) return false;
      if (isClientRole(profile.role)) return true;
    }
  } catch {
    /* fall through to team check */
  }
  try {
    const { data: team } = await svc
      .from("client_company_members")
      .select("id")
      .ilike("email", escapeFilterValue(e))
      .eq("status", "active")
      .limit(1);
    return Boolean(team?.length);
  } catch {
    return false; // pre-0039
  }
}

/**
 * True when the signed-in caller must be client-isolated.
 * `role`/`email` come from the caller's profile row when available.
 */
export async function isClientLogin(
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
  if (isStaffRole(role) || isContractorRole(role)) return false;
  if (isClientRole(role)) return true;
  try {
    const { data: team } = await svc
      .from("client_company_members")
      .select("id")
      .eq("profile_id", params.userId)
      .eq("status", "active")
      .limit(1);
    if (team?.length) return true;
    if (email) {
      const { data: byEmail } = await svc
        .from("client_company_members")
        .select("id")
        .ilike("email", escapeFilterValue(email))
        .eq("status", "active")
        .limit(1);
      if (byEmail?.length) return true;
    }
  } catch {
    /* pre-0039 */
  }
  return false;
}

/**
 * True when a profile id belongs to a client-isolated login (used
 * for notification recipients and contractor-side mail targets).
 */
export async function profileIsClient(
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
    return isClientLogin(svc, {
      userId: profileId,
      email: profile.email,
      role: profile.role,
    });
  } catch {
    return false;
  }
}
