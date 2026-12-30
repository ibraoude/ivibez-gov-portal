// lib/server/actor.ts — shared actor/role helpers for Part C API routes.
// Routes authenticate via secureRoute (cookie or bearer), then do their
// own authorization here before touching the service-role client (which
// bypasses RLS). Visibility model, same everywhere in Part C:
//   owner/admin (+ platform admin): all of their org
//   manager: assigned contracts only (contracts.owner_id = manager)
//   employee (member): own rows only, never dollar values
//   client / vendor (contractor) / auditor / viewer: no system,
//   retention, health or time-tracking access (auditor keeps audit
//   export, redacted, mirroring /api/audit/list).
import { RouteError, type SecureRouteContext } from "@/lib/security/secure-route";

export interface Actor {
  userId: string;
  email: string | null;
  orgId: string | null;
  role: string | null;
  isPlatformAdmin: boolean;
  /** owner/admin of their org, or platform admin. */
  isAdmin: boolean;
  isManagerOnly: boolean;
  /** owner/admin/manager/member — may use time tracking / push. */
  isStaff: boolean;
}

export function actorFrom(ctx: SecureRouteContext): Actor {
  const role = ctx.isPlatformAdmin ? "owner" : (ctx.profile?.role ?? null);
  return {
    userId: ctx.user.id,
    email: ctx.user.email ?? null,
    orgId: ctx.profile?.org_id ?? null,
    role,
    isPlatformAdmin: ctx.isPlatformAdmin,
    isAdmin: ctx.isPlatformAdmin || role === "owner" || role === "admin",
    isManagerOnly: role === "manager",
    isStaff: ["owner", "admin", "manager", "member"].includes(role ?? ""),
  };
}

/** Owner/admin (or platform) only — retention, system health, settings. */
export function requireAdmin(actor: Actor): void {
  if (!actor.isAdmin) {
    throw new RouteError("Admin access required", 403);
  }
}

/** Staff only — client/contractor/auditor/viewer get nothing. */
export function requireStaff(actor: Actor): void {
  if (!actor.isStaff) {
    throw new RouteError("Staff access required", 403);
  }
}

/**
 * Org scope for admin routes: platform admins may pass an explicit orgId
 * (or null = all/platform-level where the route allows it); org admins
 * are pinned to their own org whatever they pass.
 */
export function scopedOrgId(
  actor: Actor,
  requested: string | null | undefined
): string | null {
  if (actor.isPlatformAdmin) return requested ?? actor.orgId ?? null;
  if (!actor.orgId) throw new RouteError("User not attached to organization", 403);
  return actor.orgId;
}

/** True when the actor may see/act on a row belonging to `orgId`. */
export function canAccessOrg(actor: Actor, orgId: string | null | undefined): boolean {
  if (actor.isPlatformAdmin) return true;
  return Boolean(orgId) && orgId === actor.orgId;
}
