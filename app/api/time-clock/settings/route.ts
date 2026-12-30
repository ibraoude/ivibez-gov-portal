/* eslint-disable @typescript-eslint/no-explicit-any -- Part C tables are
   not in generated Database types until the parent migration lands. */
// GET /api/time-clock/settings — staff read own org flag; admin also
//     gets the full row. No row = disabled (feature ships dark).
// PUT /api/time-clock/settings — admin only: enable/disable clock
//     in/out, geofence mode (off|warn|enforce), require location.
//     Audit-logged. Platform admin may target ?orgId=/body.orgId.
import { NextRequest, NextResponse } from "next/server";
import { secureRoute, RouteError } from "@/lib/security/secure-route";
import { isUuid } from "@/lib/security/validate";
import { createServiceClient } from "@/lib/supabase/service";
import { actorFrom, requireStaff, requireAdmin, scopedOrgId } from "@/lib/server/actor";
import { getSettings } from "@/lib/time-clock/core";
import { logAudit } from "@/lib/audit/log-audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return secureRoute(
    req,
    { requireCaptcha: false, requireOrg: false, requiredRoles: [] },
    async (ctx) => {
      const actor = actorFrom(ctx);
      requireStaff(actor);
      const url = new URL(req.url);
      const requested = url.searchParams.get("orgId");
      const orgId = scopedOrgId(
        actor,
        requested && isUuid(requested) ? requested : null
      );
      if (!orgId) throw new RouteError("No organization specified.", 400);
      const svc: any = createServiceClient();
      const settings = await getSettings(svc, orgId);
      return NextResponse.json({ ok: true, settings });
    }
  );
}

export async function PUT(req: NextRequest) {
  return secureRoute(
    req,
    { requireCaptcha: false, requireOrg: false, requiredRoles: [] },
    async (ctx) => {
      const actor = actorFrom(ctx);
      requireAdmin(actor);
      const body = ctx.body ?? {};
      const orgId = scopedOrgId(
        actor,
        isUuid(body.orgId) ? body.orgId : null
      );
      if (!orgId) throw new RouteError("No organization specified.", 400);
      const mode = body.geofenceMode;
      if (mode !== undefined && !["off", "warn", "enforce"].includes(mode)) {
        throw new RouteError("geofenceMode must be off, warn or enforce.", 400);
      }
      const svc: any = createServiceClient();
      const before = await getSettings(svc, orgId);
      const row = {
        org_id: orgId,
        clock_enabled:
          typeof body.clockEnabled === "boolean"
            ? body.clockEnabled
            : before.clock_enabled,
        geofence_mode: mode ?? before.geofence_mode,
        require_location:
          typeof body.requireLocation === "boolean"
            ? body.requireLocation
            : before.require_location,
        updated_by: actor.userId,
        updated_at: new Date().toISOString(),
      };
      const { data, error } = await svc
        .from("time_tracking_settings")
        .upsert(row, { onConflict: "org_id" })
        .select("*")
        .single();
      if (error) throw new RouteError(error.message, 400);
      await logAudit({
        supabase: svc, org_id: orgId, user_id: actor.userId,
        action: "time_tracking_settings_updated",
        entity_type: "time_tracking_settings", entity_id: orgId,
        metadata: { before, after: data },
      });
      return NextResponse.json({ ok: true, settings: data });
    }
  );
}
