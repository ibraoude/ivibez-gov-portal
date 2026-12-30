// lib/contractor-team/team.ts — server-only contractor team invites.
//
// Org model (verified against 0001/0015/0016/0030 + lib/invitations):
//   * organizations = the iVIbeZ org. profiles.org_id + profiles.role
//     attach a login to it; role "vendor" is the contractor login.
//   * A contractor COMPANY is a public.contractors row (org_id = the
//     iVIbeZ org), linked to exactly one login via the unique
//     contractors.profile_id — that login is the company's principal.
//     There is no per-contractor organization row, and a plain vendor
//     invitation creates a NEW contractors row (a separate company).
//   * So a team invite is an invitations row with contractor_id set
//     (0036): org_id is still the contractor's org, role is forced to
//     "vendor", and on accept NO new contractors row is created — the
//     invitee gets a contractor_team_members row linking their login
//     to the inviting company and lands in the contractor portal as
//     that company's team member.
//
// Authorization lives here + in the routes, never in the client:
//   * inviter must be role "vendor" AND the principal of a contractor
//     record (contractors.profile_id = auth user). Team members can
//     view their own company's roster but cannot invite/resend/revoke.
//   * org_id and contractor_id are derived from the inviter's own
//     contractor record; anything the client sends for them is ignored.
//   * team_role allowlist only: "team_member" | "team_lead". Both map
//     to profile role "vendor" — never admin/owner/manager/member/
//     client/auditor/viewer/platform. "team_lead" is a label inside
//     the company; it grants no extra platform rights (only the
//     principal manages invites).
// Writes go through the service-role client AFTER these checks
// (invitations write RLS stays owner/admin-only); migration 0036 adds
// the matching RLS reads + a guard trigger so even a buggy writer
// cannot create a cross-org or escalated team invite.
import { createServiceClient } from "@/lib/supabase/service";
import { RouteError } from "@/lib/security/secure-route";
import { isEmail } from "@/lib/security/validate";
import { logAudit } from "@/lib/audit/log-audit";
import { teamInviteEmail } from "@/lib/email/templates";
import { sendRenderedEmail } from "@/lib/email/send";
import {
  generateInvitationToken,
  insertInvitationWithHashedToken,
  updateInvitationToken,
} from "@/lib/invitations/token";

export const TEAM_ROLES = ["team_member", "team_lead"] as const;
export type TeamRole = (typeof TEAM_ROLES)[number];

export const TEAM_ROLE_LABELS: Record<TeamRole, string> = {
  team_member: "Team member",
  team_lead: "Team lead",
};

/** Active members + pending invites cap per contractor company. */
export const MAX_TEAM_SIZE = 50;

const INVITE_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Svc = any;

export type ContractorPrincipal = {
  contractorId: string;
  orgId: string;
  companyName: string;
  contactName: string | null;
  email: string | null;
};

export type TeamContext = {
  contractor: ContractorPrincipal;
  /** True when the caller is the company's principal login. */
  isPrincipal: boolean;
  /** Caller's own team role when they are a team member, else null. */
  myTeamRole: TeamRole | null;
};

function isMissingColumn(error: unknown, column: string): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { code?: string; message?: string; details?: string };
  const text = `${e.message ?? ""} ${e.details ?? ""}`;
  return (e.code === "PGRST204" || e.code === "42703" || e.code === "42P01") &&
    text.includes(column);
}

/** 0036 not run yet in this database — fail clearly, never half-work. */
function migrationPending(): RouteError {
  return new RouteError(
    "Contractor team invites are not enabled yet (database update 0035 pending). Ask iVIbeZ admin.",
    503
  );
}

function escLike(v: string): string {
  return v.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

export function service(): Svc {
  return createServiceClient() as Svc;
}

/**
 * Resolve the caller's contractor company. Principal first
 * (contractors.profile_id = user), else an active team membership.
 * Throws 403 when the caller is not a vendor login linked to a
 * contractor company — staff/client/platform accounts manage people
 * through the admin invitations flow, not here.
 */
export async function resolveTeamContext(
  svc: Svc,
  user: { id: string },
  profile: { role: string | null; org_id: string | null }
): Promise<TeamContext> {
  if (profile.role !== "vendor") {
    throw new RouteError(
      "Only a contractor (vendor) login can use contractor team invites.",
      403
    );
  }
  const { data: own, error } = await svc
    .from("contractors")
    .select("id, org_id, company_name, contact_name, email, status")
    .eq("profile_id", user.id)
    .limit(1)
    .maybeSingle();
  if (error) throw new RouteError("Server error", 500);
  if (own) {
    if (!own.org_id) {
      throw new RouteError(
        "Your contractor record is not attached to an organization yet. Ask iVIbeZ admin to finish linking it.",
        403
      );
    }
    if (profile.org_id && profile.org_id !== own.org_id) {
      throw new RouteError("Your login and contractor record are in different organizations.", 403);
    }
    return {
      contractor: {
        contractorId: own.id,
        orgId: own.org_id,
        companyName: own.company_name,
        contactName: own.contact_name ?? null,
        email: own.email ?? null,
      },
      isPrincipal: true,
      myTeamRole: null,
    };
  }

  const { data: membership, error: memErr } = await svc
    .from("contractor_team_members")
    .select("contractor_id, org_id, team_role, status")
    .eq("profile_id", user.id)
    .eq("status", "active")
    .limit(1)
    .maybeSingle();
  if (memErr) {
    if (isMissingColumn(memErr, "contractor_team_members")) throw migrationPending();
    throw new RouteError("Server error", 500);
  }
  if (!membership) {
    throw new RouteError(
      "No contractor record is linked to this login yet, so there is no company team to manage. Open the Contractor Portal first, or ask iVIbeZ admin to link your record.",
      403
    );
  }
  const { data: company, error: compErr } = await svc
    .from("contractors")
    .select("id, org_id, company_name, contact_name, email")
    .eq("id", membership.contractor_id)
    .maybeSingle();
  if (compErr || !company?.org_id) throw new RouteError("Server error", 500);
  return {
    contractor: {
      contractorId: company.id,
      orgId: company.org_id,
      companyName: company.company_name,
      contactName: company.contact_name ?? null,
      email: company.email ?? null,
    },
    isPrincipal: false,
    myTeamRole: (TEAM_ROLES as readonly string[]).includes(membership.team_role)
      ? (membership.team_role as TeamRole)
      : "team_member",
  };
}

function requirePrincipal(ctx: TeamContext): void {
  if (!ctx.isPrincipal) {
    throw new RouteError(
      "Only the contractor company's main login can invite or manage team members.",
      403
    );
  }
}

function displayName(p: {
  full_name?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  email?: string | null;
} | null): string | null {
  if (!p) return null;
  return (
    p.full_name?.trim() ||
    [p.first_name, p.last_name].filter(Boolean).join(" ").trim() ||
    p.email ||
    null
  );
}

export type TeamMemberView = {
  id: string;
  profileId: string | null;
  name: string | null;
  email: string | null;
  teamRole: TeamRole | "principal";
  status: string;
  joinedAt: string | null;
  isYou: boolean;
};

export type TeamInviteView = {
  id: string;
  email: string;
  inviteeName: string | null;
  teamRole: TeamRole;
  status: "pending" | "expired" | "accepted" | "revoked";
  createdAt: string | null;
  expiresAt: string | null;
  lastEmailStatus: string | null;
  resendCount: number;
};

/**
 * Roster + invites for the caller's OWN company only. Members are the
 * principal plus active contractor_team_members rows for that one
 * contractor_id — never other contractors, staff, or clients. Pending
 * invites (which carry email addresses) are principal-only.
 */
export async function listTeam(
  svc: Svc,
  ctx: TeamContext,
  user: { id: string }
): Promise<{ members: TeamMemberView[]; invites: TeamInviteView[] }> {
  const { contractor } = ctx;
  const [principalRow, teamRows] = await Promise.all([
    svc
      .from("contractors")
      .select("profile_id, contact_name, email")
      .eq("id", contractor.contractorId)
      .maybeSingle(),
    svc
      .from("contractor_team_members")
      .select("id, profile_id, email, team_role, status, joined_at, created_at")
      .eq("contractor_id", contractor.contractorId)
      .eq("status", "active")
      .order("created_at", { ascending: true }),
  ]);
  if (teamRows.error) {
    if (isMissingColumn(teamRows.error, "contractor_team_members")) throw migrationPending();
    throw new RouteError("Server error", 500);
  }

  const profileIds = [
    principalRow.data?.profile_id,
    ...(teamRows.data ?? []).map((r: Svc) => r.profile_id),
  ].filter(Boolean) as string[];
  const profilesById = new Map<string, Svc>();
  if (profileIds.length) {
    const { data: profs } = await svc
      .from("profiles")
      .select("id, full_name, first_name, last_name, email")
      .in("id", profileIds);
    for (const p of profs ?? []) profilesById.set(p.id, p);
  }

  const members: TeamMemberView[] = [];
  const principalProfileId = principalRow.data?.profile_id ?? null;
  members.push({
    id: `principal:${contractor.contractorId}`,
    profileId: principalProfileId,
    name:
      displayName(principalProfileId ? profilesById.get(principalProfileId) : null) ||
      contractor.contactName ||
      contractor.companyName,
    email:
      (principalProfileId ? profilesById.get(principalProfileId)?.email : null) ||
      contractor.email,
    teamRole: "principal",
    status: "active",
    joinedAt: null,
    isYou: principalProfileId === user.id,
  });
  for (const r of teamRows.data ?? []) {
    members.push({
      id: r.id,
      profileId: r.profile_id ?? null,
      name: displayName(r.profile_id ? profilesById.get(r.profile_id) : null),
      email: r.email ?? (r.profile_id ? profilesById.get(r.profile_id)?.email ?? null : null),
      teamRole: (TEAM_ROLES as readonly string[]).includes(r.team_role)
        ? r.team_role
        : "team_member",
      status: r.status,
      joinedAt: r.joined_at ?? r.created_at ?? null,
      isYou: r.profile_id === user.id,
    });
  }

  let invites: TeamInviteView[] = [];
  if (ctx.isPrincipal) {
    const { data, error } = await svc
      .from("invitations")
      .select(
        "id, email, invitee_name, contractor_team_role, created_at, expires_at, accepted_at, revoked_at, last_email_status, resend_count"
      )
      .eq("contractor_id", contractor.contractorId)
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) {
      if (isMissingColumn(error, "contractor_id")) throw migrationPending();
      throw new RouteError("Server error", 500);
    }
    const now = Date.now();
    invites = (data ?? []).map((r: Svc) => ({
      id: r.id,
      email: r.email,
      inviteeName: r.invitee_name ?? null,
      teamRole: (TEAM_ROLES as readonly string[]).includes(r.contractor_team_role)
        ? r.contractor_team_role
        : "team_member",
      status: r.revoked_at
        ? "revoked"
        : r.accepted_at
          ? "accepted"
          : !r.expires_at || new Date(r.expires_at).getTime() <= now
            ? "expired"
            : "pending",
      createdAt: r.created_at ?? null,
      expiresAt: r.expires_at ?? null,
      lastEmailStatus: r.last_email_status ?? null,
      resendCount: r.resend_count ?? 0,
    }));
  }
  return { members, invites };
}

/** Normalize the requested team role; anything outside the allowlist 400s. */
export function parseTeamRole(body: Svc): TeamRole {
  const raw = String(body?.team_role ?? body?.role ?? "team_member").trim().toLowerCase();
  if (raw === "team_member" || raw === "vendor" || raw === "member") return "team_member";
  if (raw === "team_lead") return "team_lead";
  throw new RouteError(
    "Invalid team role. Contractor team invites can only grant Team member or Team lead.",
    400
  );
}

async function sendTeamInviteEmail(args: {
  svc: Svc;
  inviteId: string;
  email: string;
  inviteeName: string | null;
  teamRole: TeamRole;
  contractor: ContractorPrincipal;
  inviterId: string;
  inviterName: string | null;
  token: string;
  template: "contractor_team_invite" | "contractor_team_invite_resend";
}): Promise<string> {
  const appUrl = (
    process.env.NEXT_PUBLIC_APP_URL ||
    process.env.NEXT_PUBLIC_SITE_URL ||
    "https://www.ivibezsolutions.com"
  ).replace(/\/+$/, "");
  const inviteUrl = `${appUrl}/invite/accept?token=${args.token}`;
  // Recorded in Email Log (email_logs, 0011) by sendRenderedEmail;
  // the invite token is scrubbed from the stored copy.
  return sendRenderedEmail({
    to: args.email,
    email: teamInviteEmail({
      inviteUrl,
      role: TEAM_ROLE_LABELS[args.teamRole].toLowerCase(),
      kind: "contractor",
      expiresDays: 7,
      orgName: args.contractor.companyName,
      inviterName: args.inviterName,
      inviteeName: args.inviteeName,
    }),
    template: args.template,
    organizationId: args.contractor.orgId,
    sentBy: args.inviterId,
    relatedType: "invitation",
    relatedId: args.inviteId,
    redactValues: [args.token, inviteUrl],
  });
}

async function inviterDisplayName(svc: Svc, userId: string): Promise<string | null> {
  const { data } = await svc
    .from("profiles")
    .select("full_name, first_name, last_name, email")
    .eq("id", userId)
    .maybeSingle();
  return displayName(data);
}

/**
 * Create a team invite into the principal's own company. org_id,
 * contractor_id and profile role ("vendor") are forced server-side;
 * client-supplied org/contractor/role values cannot widen the invite.
 */
export async function createTeamInvite(
  svc: Svc,
  ctx: TeamContext,
  user: { id: string; email?: string | null },
  body: Svc
): Promise<{ invitationId: string; emailStatus: string; teamRole: TeamRole }> {
  requirePrincipal(ctx);
  const { contractor } = ctx;
  const email = String(body?.email || "").trim().toLowerCase();
  const inviteeName = String(body?.name || "").trim().slice(0, 120) || null;
  const teamRole = parseTeamRole(body);
  if (!email || !isEmail(email)) throw new RouteError("Enter a valid email address.", 400);
  if (user.email && email === user.email.trim().toLowerCase()) {
    throw new RouteError("That is your own email — you are already on this team.", 409);
  }

  // Already on this team / already a contractor principal / already in
  // the org with another role: accepting could never attach cleanly
  // (apply.ts no-downgrade/no-move guard), so refuse up front.
  const [{ data: existingMember }, { data: existingProfile }] = await Promise.all([
    svc
      .from("contractor_team_members")
      .select("id, contractor_id, status")
      .ilike("email", escLike(email))
      .eq("status", "active")
      .limit(1)
      .maybeSingle(),
    svc
      .from("profiles")
      .select("id, org_id, role")
      .ilike("email", escLike(email))
      .limit(1)
      .maybeSingle(),
  ]);
  if (existingMember?.contractor_id === contractor.contractorId) {
    throw new RouteError("This person is already on your team.", 409);
  }
  if (existingMember) {
    throw new RouteError("This person is already on another contractor's team.", 409);
  }
  if (existingProfile?.org_id) {
    const { data: asPrincipal } = await svc
      .from("contractors")
      .select("id")
      .eq("profile_id", existingProfile.id)
      .limit(1)
      .maybeSingle();
    if (asPrincipal) {
      throw new RouteError(
        "This person already has their own contractor company login and cannot join your team.",
        409
      );
    }
    throw new RouteError(
      existingProfile.org_id === contractor.orgId
        ? "This person already belongs to this organization with another role. Ask iVIbeZ admin if their access needs to change."
        : "This person already belongs to another organization.",
      409
    );
  }

  // One live invite per email in the org: a pending admin invite for a
  // different role must not race this team invite.
  const { data: pending, error: pendingErr } = await svc
    .from("invitations")
    .select("id, contractor_id")
    .eq("org_id", contractor.orgId)
    .ilike("email", escLike(email))
    .is("accepted_at", null)
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .limit(1)
    .maybeSingle();
  if (pendingErr) {
    if (isMissingColumn(pendingErr, "contractor_id")) throw migrationPending();
    throw new RouteError("Server error", 500);
  }
  if (pending) {
    throw new RouteError(
      pending.contractor_id === contractor.contractorId
        ? "A pending invitation already exists for this email. Use Resend on your team page."
        : "A pending invitation already exists for this email. Ask iVIbeZ admin about it.",
      409
    );
  }

  const [{ count: memberCount }, { count: pendingCount }] = await Promise.all([
    svc
      .from("contractor_team_members")
      .select("id", { count: "exact", head: true })
      .eq("contractor_id", contractor.contractorId)
      .eq("status", "active"),
    svc
      .from("invitations")
      .select("id", { count: "exact", head: true })
      .eq("contractor_id", contractor.contractorId)
      .is("accepted_at", null)
      .is("revoked_at", null)
      .gt("expires_at", new Date().toISOString()),
  ]);
  if ((memberCount ?? 0) + (pendingCount ?? 0) >= MAX_TEAM_SIZE) {
    throw new RouteError(`Team limit reached (${MAX_TEAM_SIZE}). Ask iVIbeZ admin.`, 409);
  }

  const token = generateInvitationToken();
  const { data: invite, error } = await insertInvitationWithHashedToken(
    svc,
    {
      org_id: contractor.orgId,
      contractor_id: contractor.contractorId,
      contractor_team_role: teamRole,
      email,
      invitee_name: inviteeName,
      role: "vendor",
      invited_by: user.id,
      expires_at: new Date(Date.now() + INVITE_EXPIRY_MS).toISOString(),
    },
    token
  );
  if (error) {
    if (isMissingColumn(error, "contractor_id")) throw migrationPending();
    console.error("[contractor-team] invite insert failed:", error.message);
    throw new RouteError("Could not create the invitation.", 500);
  }

  const emailStatus = await sendTeamInviteEmail({
    svc,
    inviteId: invite.id,
    email,
    inviteeName,
    teamRole,
    contractor,
    inviterId: user.id,
    inviterName: await inviterDisplayName(svc, user.id),
    token,
    template: "contractor_team_invite",
  });
  await svc.from("invitations").update({ last_email_status: emailStatus }).eq("id", invite.id);
  await logAudit({
    supabase: svc,
    org_id: contractor.orgId,
    user_id: user.id,
    action: "contractor_team_invite_created",
    entity_type: "invitation",
    entity_id: invite.id,
    metadata: {
      email,
      invitee_name: inviteeName,
      contractor_id: contractor.contractorId,
      team_role: teamRole,
      email_status: emailStatus,
    },
  });
  return { invitationId: invite.id, emailStatus, teamRole };
}

/** Load an invite and prove it belongs to the principal's own company. */
async function loadOwnTeamInvite(svc: Svc, ctx: TeamContext, inviteId: string): Promise<Svc> {
  requirePrincipal(ctx);
  const { data: inv, error } = await svc
    .from("invitations")
    .select(
      "id, email, invitee_name, role, org_id, contractor_id, contractor_team_role, invited_by, expires_at, accepted_at, revoked_at, resend_count"
    )
    .eq("id", inviteId)
    .maybeSingle();
  if (error) {
    if (isMissingColumn(error, "contractor_id")) throw migrationPending();
    throw new RouteError("Server error", 500);
  }
  // Same 404 for missing and for another company's invite: no probing.
  if (!inv || inv.contractor_id !== ctx.contractor.contractorId) {
    throw new RouteError("Invitation not found", 404);
  }
  return inv;
}

export async function resendTeamInvite(
  svc: Svc,
  ctx: TeamContext,
  user: { id: string },
  inviteId: string
): Promise<{ emailStatus: string; resendCount: number }> {
  const inv = await loadOwnTeamInvite(svc, ctx, inviteId);
  if (inv.accepted_at || inv.revoked_at) {
    throw new RouteError("Invitation is no longer pending and cannot be resent.", 409);
  }
  const teamRole: TeamRole = (TEAM_ROLES as readonly string[]).includes(inv.contractor_team_role)
    ? inv.contractor_team_role
    : "team_member";
  // Rotate the token (old link dies) and renew expiry before emailing,
  // same as the admin resend route.
  const token = generateInvitationToken();
  const { error: rotateErr } = await updateInvitationToken(
    svc,
    inviteId,
    { expires_at: new Date(Date.now() + INVITE_EXPIRY_MS).toISOString() },
    token,
    { orgId: ctx.contractor.orgId }
  );
  if (rotateErr) throw new RouteError("Could not refresh the invitation link.", 500);

  const emailStatus = await sendTeamInviteEmail({
    svc,
    inviteId,
    email: inv.email,
    inviteeName: inv.invitee_name ?? null,
    teamRole,
    contractor: ctx.contractor,
    inviterId: user.id,
    inviterName: await inviterDisplayName(svc, user.id),
    token,
    template: "contractor_team_invite_resend",
  });
  const resendCount = (inv.resend_count ?? 0) + 1;
  await svc
    .from("invitations")
    .update({
      resend_count: resendCount,
      last_resent_at: new Date().toISOString(),
      last_email_status: emailStatus,
    })
    .eq("id", inviteId);
  await logAudit({
    supabase: svc,
    org_id: ctx.contractor.orgId,
    user_id: user.id,
    action: "contractor_team_invite_resent",
    entity_type: "invitation",
    entity_id: inviteId,
    metadata: {
      email: inv.email,
      contractor_id: ctx.contractor.contractorId,
      team_role: teamRole,
      resend_count: resendCount,
      email_status: emailStatus,
    },
  });
  return { emailStatus, resendCount };
}

export async function revokeTeamInvite(
  svc: Svc,
  ctx: TeamContext,
  user: { id: string },
  inviteId: string
): Promise<void> {
  const inv = await loadOwnTeamInvite(svc, ctx, inviteId);
  if (inv.accepted_at) {
    throw new RouteError("Cannot revoke an accepted invitation.", 409);
  }
  if (inv.revoked_at) return; // idempotent
  const { error } = await updateInvitationToken(
    svc,
    inviteId,
    { revoked_at: new Date().toISOString() },
    null,
    { orgId: ctx.contractor.orgId }
  );
  if (error) throw new RouteError("Could not revoke the invitation.", 500);
  await logAudit({
    supabase: svc,
    org_id: ctx.contractor.orgId,
    user_id: user.id,
    action: "contractor_team_invite_revoked",
    entity_type: "invitation",
    entity_id: inviteId,
    metadata: {
      email: inv.email,
      contractor_id: ctx.contractor.contractorId,
      team_role: inv.contractor_team_role ?? "team_member",
    },
  });
}
