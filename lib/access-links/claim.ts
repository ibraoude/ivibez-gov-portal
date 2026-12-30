/* eslint-disable @typescript-eslint/no-explicit-any -- service-role writes of untyped tables. */
// lib/access-links/claim.ts — same-email claim parity, shared by
// POST /api/access/claim, the auth callback, and invite acceptance:
// a verified-email account claims records created for that email
// before signup, so signed-link recipients who later register see
// everything in their portal. Idempotent; already-claimed rows never
// move; each table best-effort (pre-0029 columns count 0).
//
// CONTRACTOR ISOLATION (0037): a contractor login (roster row linked
// or matching the email, or an active contractor team membership)
// claims ONLY its contractor application + roster link. It never
// claims client records (invoices/requests/contracts/proposals/
// client documents), inbox messages, CRM contacts or public-form
// rows — claiming inbox/CRM by email was exactly how a contractor
// ended up able to read admin messages. Staff/auditor accounts are
// likewise limited to employee/application identity linking. A plain
// vendor-role signup with NO contractor identity is the ambiguous
// default-signup case: it may still claim client records and be
// promoted to client below (a real contractor always has a roster
// row, team row or vendor invitation creating one first).
//
// CLIENT ISOLATION (mirror): an explicit client login (role
// 'client', no contractor identity) claims ONLY client records —
// never employees, contractor_applications or a contractors roster
// link, even when those rows carry the same email. Claiming them
// was how a client login could surface in the contractor portal /
// employee records. Staff/auditor likewise never link a contractor
// roster by email (manager/member would gain contractor-document
// "own" access); only a plain vendor/viewer signup or an existing
// contractor identity links the roster.
import { escapeFilterValue } from "@/lib/security/validate";
import { linkContractorByEmail } from "@/lib/contractors/link-login";
import { createNotifications } from "@/lib/notifications/create";

interface ClaimSpec {
  key: string;
  table: string;
  emailColumn: string;
  unclaimedColumn: string;
  patch: (userId: string) => Record<string, string>;
}

const CLAIMS: ClaimSpec[] = [
  { key: "invoices", table: "invoices", emailColumn: "billing_email",
    unclaimedColumn: "client_profile_id",
    patch: (userId) => ({ client_profile_id: userId }) },
  { key: "service_requests", table: "service_requests", emailColumn: "requester_email",
    unclaimedColumn: "client_id",
    patch: (userId) => ({ client_id: userId, user_id: userId }) },
  { key: "contracts", table: "contracts", emailColumn: "client_email",
    unclaimedColumn: "client_id",
    patch: (userId) => ({ client_id: userId }) },
  { key: "proposals", table: "proposals", emailColumn: "client_email",
    unclaimedColumn: "client_profile_id",
    patch: (userId) => ({ client_profile_id: userId }) },
  { key: "client_documents", table: "client_documents", emailColumn: "client_email",
    unclaimedColumn: "client_id",
    patch: (userId) => ({ client_id: userId }) },
  // 0029: the CRM contact, employee roster row, contractor
  // application and inbox history for this email link to the login too.
  { key: "crm_contacts", table: "crm_contacts", emailColumn: "email",
    unclaimedColumn: "profile_id",
    patch: (userId) => ({ profile_id: userId }) },
  { key: "employees", table: "employees", emailColumn: "email",
    unclaimedColumn: "profile_id",
    patch: (userId) => ({ profile_id: userId }) },
  { key: "contractor_applications", table: "contractor_applications", emailColumn: "email",
    unclaimedColumn: "profile_id",
    patch: (userId) => ({ profile_id: userId }) },
  { key: "inbox_messages", table: "inbox_messages", emailColumn: "email",
    unclaimedColumn: "profile_id",
    patch: (userId) => ({ profile_id: userId }) },
  // 0031: public-form primary rows claim the same way. Linking only —
  // RLS on these tables is NOT widened to the claimant (seller_leads
  // carries internal valuation fields); the client sees the submission
  // through their claimed inbox message / CRM contact.
  { key: "seller_leads", table: "seller_leads", emailColumn: "email",
    unclaimedColumn: "profile_id",
    patch: (userId) => ({ profile_id: userId }) },
  { key: "contact_submissions", table: "contact_submissions", emailColumn: "email",
    unclaimedColumn: "profile_id",
    patch: (userId) => ({ profile_id: userId }) },
  { key: "gov_submissions", table: "gov_submissions", emailColumn: "email",
    unclaimedColumn: "profile_id",
    patch: (userId) => ({ profile_id: userId }) },
  { key: "realestate_submissions", table: "realestate_submissions", emailColumn: "email",
    unclaimedColumn: "profile_id",
    patch: (userId) => ({ profile_id: userId }) },
];

async function claimTable(
  svc: any, spec: ClaimSpec, userId: string, email: string
): Promise<{ count: number; orgId: string | null }> {
  try {
    let query = svc
      .from(spec.table)
      .update(spec.patch(userId))
      .ilike(spec.emailColumn, escapeFilterValue(email))
      .is(spec.unclaimedColumn, null);
    if (spec.table === "service_requests") {
      // client_id null is not enough: never re-point a request that
      // already belongs to another login (patch overwrites user_id).
      query = query.or(`user_id.is.null,user_id.eq.${userId}`);
    }
    const { data, error } = await query.select("id, org_id");
    if (error) {
      console.warn(`[access/claim] ${spec.table} skipped:`, error.message);
      return { count: 0, orgId: null };
    }
    const rows = Array.isArray(data) ? data : [];
    return { count: rows.length, orgId: rows.find((r: any) => r.org_id)?.org_id ?? null };
  } catch (e) {
    console.warn(`[access/claim] ${spec.table} skipped:`, (e as Error).message);
    return { count: 0, orgId: null };
  }
}

/** Stamp signed links sent to this email as claimed by the account. */
async function claimAccessLinks(svc: any, userId: string, email: string): Promise<number> {
  try {
    const { data, error } = await svc
      .from("client_access_links")
      .update({ claimed_by: userId, claimed_at: new Date().toISOString() })
      .ilike("recipient_email", escapeFilterValue(email))
      .is("claimed_by", null)
      .select("id");
    if (error) return 0; // pre-0029
    return Array.isArray(data) ? data.length : 0;
  } catch {
    return 0;
  }
}

/**
 * Claim everything for a verified email. Caller must have proven the
 * address (email_confirmed_at). Returns per-table counts.
 */
export async function claimRecordsForUser(
  svc: any,
  userId: string,
  rawEmail: string
): Promise<Record<string, number>> {
  const email = rawEmail.trim().toLowerCase();
  let role: string | null = null;
  let contractorIdentity = false;
  try {
    const [{ data: prof }, { data: roster }, { data: rosterByEmail }] =
      await Promise.all([
        svc.from("profiles").select("role").eq("id", userId).maybeSingle(),
        svc.from("contractors").select("id").eq("profile_id", userId).limit(1).maybeSingle(),
        svc.from("contractors").select("id")
          .ilike("email", escapeFilterValue(email)).limit(1).maybeSingle(),
      ]);
    role = prof?.role ?? null;
    contractorIdentity = Boolean(roster || rosterByEmail);
    if (!contractorIdentity) {
      try {
        const { data: team } = await svc.from("contractor_team_members")
          .select("id").eq("profile_id", userId).eq("status", "active")
          .limit(1).maybeSingle();
        contractorIdentity = Boolean(team);
        if (!contractorIdentity) {
          const { data: teamByEmail } = await svc.from("contractor_team_members")
            .select("id").ilike("email", escapeFilterValue(email))
            .eq("status", "active").limit(1).maybeSingle();
          contractorIdentity = Boolean(teamByEmail);
        }
      } catch { /* pre-0036 */ }
    }
  } catch { /* pre-migration: claim as before */ }
  const staffOrAuditor =
    ["owner", "admin", "super_admin", "manager", "member", "auditor"]
      .includes(role ?? "");
  const explicitClient = role === "client" && !contractorIdentity;
  // Contractor: application only. Staff: employee identity only
  // (auditor: nothing). Explicit client: client records only — no
  // employees / contractor_applications. Ambiguous vendor/viewer
  // signup: full claim, identity rows decide promotion below.
  const IDENTITY_KEYS = contractorIdentity
    ? ["contractor_applications"]
    : role === "auditor"
      ? []
      : ["employees"];
  const CLIENT_KEYS = [
    "invoices", "service_requests", "contracts", "proposals",
    "client_documents", "crm_contacts", "inbox_messages",
    "seller_leads", "contact_submissions", "gov_submissions",
    "realestate_submissions",
  ];
  const specs = contractorIdentity || staffOrAuditor
    ? CLAIMS.filter((spec) => IDENTITY_KEYS.includes(spec.key))
    : explicitClient
      ? CLAIMS.filter((spec) => CLIENT_KEYS.includes(spec.key))
      : CLAIMS;
  const results = await Promise.all(specs.map((spec) => claimTable(svc, spec, userId, email)));
  const claimed: Record<string, number> = {};
  CLAIMS.forEach((spec) => { claimed[spec.key] = 0; });
  specs.forEach((spec, i) => { claimed[spec.key] = results[i].count; });
  // Roster link: contractor identity or ambiguous signup only.
  // Never for an explicit client, staff or auditor login.
  claimed.contractors = explicitClient || staffOrAuditor
    ? 0
    : await linkContractorByEmail(svc, userId, email);

  // Close the loop for rows claimed above (or earlier) that never got
  // their CRM link — e.g. a form row saved before 0031, or a CRM
  // contact created after the submission. Only fills NULL links on
  // rows this login owns; best-effort per table (pre-0031 counts 0).
  try {
    if (contractorIdentity || staffOrAuditor) throw new Error("skip-crm-backlink");
    const { data: crm } = await svc
      .from("crm_contacts").select("id")
      .eq("profile_id", userId)
      .order("created_at", { ascending: true }).limit(1).maybeSingle();
    if (crm?.id) {
      const ownedByProfile = [
        "seller_leads", "contact_submissions", "gov_submissions",
        "realestate_submissions", "contractor_applications",
        "inbox_messages",
      ];
      await Promise.all([
        ...ownedByProfile.map((table) => svc.from(table)
          .update({ crm_contact_id: crm.id })
          .eq("profile_id", userId).is("crm_contact_id", null)
          .then(() => undefined, () => undefined)),
        svc.from("service_requests")
          .update({ crm_contact_id: crm.id })
          .eq("client_id", userId).is("crm_contact_id", null)
          .then(() => undefined, () => undefined),
      ]);
    }
  } catch (e) {
    if ((e as Error).message !== "skip-crm-backlink") {
      console.warn("[access/claim] CRM back-link skipped:", (e as Error).message);
    }
  }

  // Identity: public signup mints role "vendor" for everyone, so a
  // client claiming their records landed in the contractor portal
  // with no client nav. A plain vendor/viewer account that claimed
  // client records (and has no contractor/employee record) IS a
  // client: set role + org from the claimed rows. Staff and
  // contractor-linked accounts keep their role; own-id RLS
  // (migration 0030) + vendor-nav client links cover them.
  const clientClaimed =
    (claimed.invoices ?? 0) + (claimed.service_requests ?? 0) +
    (claimed.contracts ?? 0) + (claimed.proposals ?? 0) +
    (claimed.client_documents ?? 0) +
    // A seller / form submitter who registers is a client, not a
    // contractor (contractor_applications deliberately excluded).
    (claimed.seller_leads ?? 0) + (claimed.contact_submissions ?? 0) +
    (claimed.gov_submissions ?? 0) + (claimed.realestate_submissions ?? 0);
  if (!contractorIdentity && !staffOrAuditor &&
      clientClaimed > 0 && !claimed.contractors && !claimed.employees) {
    try {
      const { data: profile } = await svc
        .from("profiles").select("role, org_id").eq("id", userId).maybeSingle();
      if (profile && ["vendor", "viewer", null].includes(profile.role)) {
        const orgId = profile.org_id ?? results.find((r) => r.orgId)?.orgId ?? null;
        await svc.from("profiles")
          .update({ role: "client", ...(orgId ? { org_id: orgId } : {}) })
          .eq("id", userId);
      }
    } catch (e) {
      console.warn("[access/claim] client role promotion skipped:", (e as Error).message);
    }
  }
  // Client signed links are never claimed by a contractor/staff
  // login (0037): the link stays a client capability, and the
  // access-token route refuses contractor recipients outright.
  claimed.access_links = contractorIdentity || staffOrAuditor
    ? 0
    : await claimAccessLinks(svc, userId, email);
  const total = Object.values(claimed).reduce((a, b) => a + b, 0);
  if (total > 0) {
    // One in-app notification so the newly claimed records are
    // discoverable, instead of silently appearing in the portal.
    const { data: profile } = await svc
      .from("profiles").select("org_id,role").eq("id", userId).maybeSingle()
      .then((r: any) => r, () => ({ data: null }));
    await createNotifications(svc, contractorIdentity
      ? {
          orgId: profile?.org_id ?? null,
          userIds: [userId],
          title: "Your contractor account is linked",
          body: "Your contractor record was linked to this login. Your contracts, assignments, documents and payouts are in your contractor portal.",
          link: "/contractor",
          type: "contractor_records_claimed",
          relatedType: "contractor",
        }
      : {
          orgId: profile?.org_id ?? null,
          userIds: [userId],
          title: "Your records are now in your account",
          body: "Requests, contracts, proposals, invoices and documents shared with this email address were linked to your account.",
          link: profile?.role === "client" ? "/client" : "/notifications",
          type: "records_claimed",
        });
  }
  return claimed;
}
