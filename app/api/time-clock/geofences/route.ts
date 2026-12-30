/* eslint-disable @typescript-eslint/no-explicit-any -- Part C tables are
   not in generated Database types until the parent migration lands. */
// GET    /api/time-clock/geofences — admin: org contracts + geofence
//        config (incl. coordinates, admin-only surface); manager:
//        assigned contracts only. Employees never call this (the clock
//        route returns label/radius only).
// PUT    /api/time-clock/geofences — admin upsert one contract fence.
// DELETE /api/time-clock/geofences?contractId= — admin remove fence.
import { NextRequest, NextResponse } from "next/server";
import { secureRoute, RouteError } from "@/lib/security/secure-route";
import { isUuid } from "@/lib/security/validate";
import { createServiceClient } from "@/lib/supabase/service";
import { actorFrom, requireAdmin, canAccessOrg } from "@/lib/server/actor";
import { logAudit } from "@/lib/audit/log-audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return secureRoute(
    req,
    { requireCaptcha: false, requireOrg: false, requiredRoles: [] },
    async (ctx) => {
      const actor = actorFrom(ctx);
      if (!actor.isAdmin && !actor.isManagerOnly) {
        throw new RouteError("Admin or manager access required", 403);
      }
      const svc: any = createServiceClient();
      let query = svc
        .from("contracts")
        .select("id,title,contract_number,status,org_id,owner_id")
        .order("created_at", { ascending: false })
        .limit(200);
      if (actor.isManagerOnly) query = query.eq("owner_id", actor.userId);
      else if (!actor.isPlatformAdmin) query = query.eq("org_id", actor.orgId);
      const { data: contracts, error } = await query;
      if (error) throw new RouteError(error.message, 400);
      const ids = (contracts ?? []).map((c: any) => c.id);
      const { data: fences } = ids.length
        ? await svc
            .from("contract_site_geofences")
            .select("*")
            .in("contract_id", ids)
        : { data: [] };
      const byContract = new Map(
        (fences ?? []).map((f: any) => [f.contract_id, f])
      );
      return NextResponse.json({
        ok: true,
        contracts: (contracts ?? []).map((c: any) => ({
          id: c.id,
          orgId: c.org_id,
          label: c.title || c.contract_number || "Contract",
          contractNumber: c.contract_number ?? null,
          status: c.status ?? null,
          geofence: byContract.get(c.id) ?? null,
        })),
      });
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
      if (!isUuid(body.contractId)) throw new RouteError("contractId is required.", 400);
      const latitude = Number(body.latitude);
      const longitude = Number(body.longitude);
      const radiusM = Math.round(Number(body.radiusM ?? 200));
      if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
        throw new RouteError("Latitude must be between -90 and 90.", 400);
      }
      if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
        throw new RouteError("Longitude must be between -180 and 180.", 400);
      }
      if (!Number.isFinite(radiusM) || radiusM < 25 || radiusM > 5000) {
        throw new RouteError("Radius must be 25–5000 metres.", 400);
      }
      const svc: any = createServiceClient();
      const { data: contract } = await svc
        .from("contracts")
        .select("id,org_id")
        .eq("id", body.contractId)
        .maybeSingle();
      if (!contract || !canAccessOrg(actor, contract.org_id)) {
        throw new RouteError("Contract not found.", 404);
      }
      const row = {
        contract_id: contract.id,
        org_id: contract.org_id,
        site_label:
          typeof body.siteLabel === "string"
            ? body.siteLabel.trim().slice(0, 200) || null
            : null,
        latitude,
        longitude,
        radius_m: radiusM,
        geofence_enabled: body.geofenceEnabled !== false,
        updated_by: actor.userId,
        updated_at: new Date().toISOString(),
      };
      const { data, error } = await svc
        .from("contract_site_geofences")
        .upsert(row, { onConflict: "contract_id" })
        .select("*")
        .single();
      if (error) throw new RouteError(error.message, 400);
      await logAudit({
        supabase: svc, org_id: contract.org_id, user_id: actor.userId,
        action: "contract_geofence_updated",
        entity_type: "contract", entity_id: contract.id,
        metadata: {
          site_label: row.site_label, radius_m: radiusM,
          geofence_enabled: row.geofence_enabled,
          // Coordinates deliberately not audit-logged.
        },
      });
      return NextResponse.json({ ok: true, geofence: data });
    }
  );
}

export async function DELETE(req: NextRequest) {
  return secureRoute(
    req,
    { requireCaptcha: false, requireOrg: false, requiredRoles: [] },
    async (ctx) => {
      const actor = actorFrom(ctx);
      requireAdmin(actor);
      const contractId = new URL(req.url).searchParams.get("contractId");
      if (!isUuid(contractId)) throw new RouteError("contractId is required.", 400);
      const svc: any = createServiceClient();
      const { data: fence } = await svc
        .from("contract_site_geofences")
        .select("contract_id,org_id")
        .eq("contract_id", contractId)
        .maybeSingle();
      if (!fence || !canAccessOrg(actor, fence.org_id)) {
        throw new RouteError("Geofence not found.", 404);
      }
      const { error } = await svc
        .from("contract_site_geofences")
        .delete()
        .eq("contract_id", contractId);
      if (error) throw new RouteError(error.message, 400);
      await logAudit({
        supabase: svc, org_id: fence.org_id, user_id: actor.userId,
        action: "contract_geofence_removed",
        entity_type: "contract", entity_id: contractId,
        metadata: {},
      });
      return NextResponse.json({ ok: true });
    }
  );
}
