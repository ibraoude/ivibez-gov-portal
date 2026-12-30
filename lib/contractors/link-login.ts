/* eslint-disable @typescript-eslint/no-explicit-any -- service-role writes, same pattern as claim route. */
// Link a contractor record to its portal login by verified email.
// Root cause of "Portal login: Not linked yet" while the contractor was
// logged in: the portal found the record by email fallback but nothing
// ever wrote contractors.profile_id. This repair runs on login (claim
// route), on contractor-portal load, and from the admin Link button.
import { escapeFilterValue } from "@/lib/security/validate";

/** Ensure profile row exists; attach org / vendor role without downgrading staff. */
export async function ensureContractorProfile(
  svc: any,
  userId: string,
  email: string,
  orgId: string | null
): Promise<void> {
  const { data: profile } = await svc
    .from("profiles").select("id, org_id, role, email").eq("id", userId).maybeSingle();
  if (!profile) {
    await svc.from("profiles").insert({
      id: userId, email, role: "vendor", org_id: orgId,
    });
    return;
  }
  const patch: Record<string, unknown> = {};
  // A profile already attached to a DIFFERENT org is never moved, and
  // its role is not flipped to vendor for another org's contractor
  // record (the record link itself still works by profile_id).
  if (profile.org_id && orgId && profile.org_id !== orgId) return;
  if (!profile.org_id && orgId) patch.org_id = orgId;
  if (!profile.email) patch.email = email;
  // Never downgrade owner/admin/manager/member, and never flip an
  // explicit client login to vendor (client isolation: one login,
  // one hat — converting a client silently strips their portal).
  // Only a plain viewer/role-less signup becomes vendor.
  if (!profile.role || profile.role === "viewer") patch.role = "vendor";
  if (Object.keys(patch).length) {
    await svc.from("profiles").update(patch).eq("id", userId);
  }
}

/**
 * Link the earliest unclaimed contractor record matching this verified
 * email to the user. Returns 1 if linked/already linked, else 0.
 * Already-linked records are never moved; profile_id is unique, so a
 * user already linked to another contractor record is left alone.
 */
export async function linkContractorByEmail(
  svc: any,
  userId: string,
  emailRaw: string
): Promise<number> {
  const email = emailRaw.trim().toLowerCase();
  if (!email) return 0;
  try {
    // Client/staff isolation: an explicit client, staff or auditor
    // login never gains a contractor roster link by email, even if
    // a roster row carries their address. Owner/admin already have
    // admin access to every contractor record; manager/member would
    // gain contractor-document "own" access through the link.
    const { data: prof } = await svc
      .from("profiles").select("role").eq("id", userId).maybeSingle();
    if (prof && ["client", "owner", "admin", "super_admin", "manager", "member", "auditor"]
      .includes(prof.role ?? "")) {
      return 0;
    }
    const { data: already } = await svc
      .from("contractors").select("id, org_id").eq("profile_id", userId).maybeSingle();
    if (already) {
      await ensureContractorProfile(svc, userId, email, already.org_id ?? null);
      return 1;
    }
    const { data: match } = await svc
      .from("contractors").select("id, org_id")
      .ilike("email", escapeFilterValue(email))
      .is("profile_id", null)
      .order("created_at", { ascending: true })
      .limit(1).maybeSingle();
    if (!match) return 0;
    const { data: linked, error } = await svc
      .from("contractors")
      .update({ profile_id: userId, updated_at: new Date().toISOString() })
      .eq("id", match.id).is("profile_id", null)
      .select("id, org_id").maybeSingle();
    if (error || !linked) return 0;
    await ensureContractorProfile(svc, userId, email, linked.org_id ?? null);
    return 1;
  } catch (e) {
    console.warn("[contractors/link] skipped:", (e as Error).message);
    return 0;
  }
}
