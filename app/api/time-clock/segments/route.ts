/* eslint-disable @typescript-eslint/no-explicit-any -- Part C tables are
   not in generated Database types until the parent migration lands. */
// GET   /api/time-clock/segments — scoped segment list.
//       admin: own org (platform: ?orgId= or all); manager: assigned
//       contracts only; employee: own only. No dollar values exist here.
// PATCH /api/time-clock/segments — admin correction / void, audited.
//       { segmentId, clockInAt?, clockOutAt?, note?, void?, reason }
//       Reason is required. Original times are preserved on first
//       correction. Linked draft timesheets are rebuilt; if the
//       timesheet was already submitted the correction is refused
//       (409) until it is rejected/reopened in the approval flow.
import { NextRequest, NextResponse } from "next/server";
import { secureRoute, RouteError } from "@/lib/security/secure-route";
import { isUuid } from "@/lib/security/validate";
import { createServiceClient } from "@/lib/supabase/service";
import { actorFrom, requireStaff, requireAdmin, canAccessOrg } from "@/lib/server/actor";
import {
  feedSegmentToTimesheet, clearSegmentTimesheets,
} from "@/lib/time-clock/core";
import { logAudit } from "@/lib/audit/log-audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SEGMENT_COLUMNS =
  "id,org_id,employee_id,profile_id,contract_id,assignment_id," +
  "clock_in_at,clock_out_at,status,source," +
  "clock_in_geofence_status,clock_in_distance_m,clock_in_warning_acknowledged," +
  "clock_out_geofence_status,clock_out_distance_m,clock_out_warning_acknowledged," +
  "note,corrected_by,corrected_at,correction_reason," +
  "original_clock_in_at,original_clock_out_at,created_at,updated_at";

async function decorate(svc: any, segments: any[]) {
  if (!segments.length) return segments;
  const employeeIds = [...new Set(segments.map((s) => s.employee_id))];
  const contractIds = [...new Set(segments.map((s) => s.contract_id))];
  const [{ data: employees }, { data: contracts }] = await Promise.all([
    svc.from("employees").select("id,full_name").in("id", employeeIds),
    svc.from("contracts").select("id,title,contract_number").in("id", contractIds),
  ]);
  const empName = new Map((employees ?? []).map((e: any) => [e.id, e.full_name]));
  const contractLabel = new Map(
    (contracts ?? []).map((c: any) => [c.id, c.title || c.contract_number || "Contract"])
  );
  return segments.map((s) => ({
    ...s,
    employee_name: empName.get(s.employee_id) ?? "Employee",
    contract_label: contractLabel.get(s.contract_id) ?? "Contract",
    hours:
      s.clock_out_at && s.status !== "void"
        ? Math.round(
            ((new Date(s.clock_out_at).getTime() -
              new Date(s.clock_in_at).getTime()) / 3600000) * 100
          ) / 100
        : null,
  }));
}

export async function GET(req: NextRequest) {
  return secureRoute(
    req,
    { requireCaptcha: false, requireOrg: false, requiredRoles: [] },
    async (ctx) => {
      const actor = actorFrom(ctx);
      requireStaff(actor);
      const svc: any = createServiceClient();
      const url = new URL(req.url);
      const limit = Math.min(
        Math.max(parseInt(url.searchParams.get("limit") ?? "100", 10) || 100, 1),
        500
      );
      let query = svc
        .from("time_clock_segments")
        .select(SEGMENT_COLUMNS)
        .order("clock_in_at", { ascending: false })
        .limit(limit);

      if (actor.isAdmin) {
        const requestedOrg = url.searchParams.get("orgId");
        if (!actor.isPlatformAdmin) query = query.eq("org_id", actor.orgId);
        else if (requestedOrg && isUuid(requestedOrg)) {
          query = query.eq("org_id", requestedOrg);
        }
      } else if (actor.isManagerOnly) {
        // Assigned contracts only (contracts.owner_id = manager), plus
        // the manager's own segments as an employee.
        const { data: owned } = await svc
          .from("contracts")
          .select("id")
          .eq("owner_id", actor.userId);
        const ids = (owned ?? []).map((c: any) => c.id);
        query = ids.length
          ? query.or(
              `contract_id.in.(${ids.join(",")}),profile_id.eq.${actor.userId}`
            )
          : query.eq("profile_id", actor.userId);
      } else {
        query = query.eq("profile_id", actor.userId);
      }

      const status = url.searchParams.get("status");
      if (status && ["open", "closed", "corrected", "void"].includes(status)) {
        query = query.eq("status", status);
      }
      const { data, error } = await query;
      if (error) throw new RouteError(error.message, 400);
      return NextResponse.json({
        ok: true,
        segments: await decorate(svc, data ?? []),
      });
    }
  );
}

export async function PATCH(req: NextRequest) {
  return secureRoute(
    req,
    { requireCaptcha: false, requireOrg: false, requiredRoles: [] },
    async (ctx) => {
      const actor = actorFrom(ctx);
      requireAdmin(actor);
      const body = ctx.body ?? {};
      const segmentId = body.segmentId;
      const reason =
        typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : "";
      if (!isUuid(segmentId)) throw new RouteError("segmentId is required.", 400);
      if (!reason) {
        throw new RouteError("A correction reason is required (it is audit-logged).", 400);
      }
      const svc: any = createServiceClient();
      const { data: segment } = await svc
        .from("time_clock_segments")
        .select("*")
        .eq("id", segmentId)
        .maybeSingle();
      if (!segment) throw new RouteError("Segment not found.", 404);
      if (!canAccessOrg(actor, segment.org_id)) {
        throw new RouteError("Segment not found.", 404);
      }

      const isVoid = body.void === true;
      const clockInAt = body.clockInAt
        ? new Date(body.clockInAt).toISOString()
        : segment.clock_in_at;
      const clockOutAt =
        body.clockOutAt === null
          ? null
          : body.clockOutAt
            ? new Date(body.clockOutAt).toISOString()
            : segment.clock_out_at;
      if (Number.isNaN(Date.parse(clockInAt))) {
        throw new RouteError("Invalid clock-in time.", 400);
      }
      if (!isVoid && clockOutAt && Date.parse(clockOutAt) <= Date.parse(clockInAt)) {
        throw new RouteError("Clock-out must be after clock-in.", 400);
      }
      if (!isVoid && clockOutAt &&
          Date.parse(clockOutAt) - Date.parse(clockInAt) > 24 * 3600000) {
        throw new RouteError("A segment cannot exceed 24 hours. Split or void it.", 400);
      }

      // Refuses (409) if linked timesheets already left draft/rejected.
      await clearSegmentTimesheets(svc, segment.id);

      const patch: any = {
        clock_in_at: clockInAt,
        clock_out_at: isVoid ? segment.clock_out_at : clockOutAt,
        status: isVoid ? "void" : clockOutAt ? "corrected" : "open",
        source: "admin_correction",
        corrected_by: actor.userId,
        corrected_at: new Date().toISOString(),
        correction_reason: reason,
        original_clock_in_at:
          segment.original_clock_in_at ?? segment.clock_in_at,
        original_clock_out_at:
          segment.original_clock_out_at ?? segment.clock_out_at,
      };
      if (typeof body.note === "string") {
        patch.note = body.note.trim().slice(0, 500) || null;
      }
      const { data: updated, error } = await svc
        .from("time_clock_segments")
        .update(patch)
        .eq("id", segment.id)
        .select("*")
        .single();
      if (error) throw new RouteError(error.message, 400);

      let timesheetIds: string[] = [];
      if (!isVoid && updated.clock_out_at) {
        const { data: contract } = await svc
          .from("contracts")
          .select("title,contract_number")
          .eq("id", updated.contract_id)
          .maybeSingle();
        timesheetIds = await feedSegmentToTimesheet(
          svc,
          updated,
          contract?.title || contract?.contract_number || "Contract"
        );
      }
      await logAudit({
        supabase: svc, org_id: segment.org_id, user_id: actor.userId,
        action: isVoid ? "time_segment_voided" : "time_segment_corrected",
        entity_type: "time_clock_segment", entity_id: segment.id,
        metadata: {
          reason,
          employee_id: segment.employee_id,
          contract_id: segment.contract_id,
          before: {
            clock_in_at: segment.clock_in_at,
            clock_out_at: segment.clock_out_at,
            status: segment.status,
          },
          after: {
            clock_in_at: updated.clock_in_at,
            clock_out_at: updated.clock_out_at,
            status: updated.status,
          },
          timesheet_ids: timesheetIds,
        },
      });
      return NextResponse.json({ ok: true, segment: updated, timesheetIds });
    }
  );
}
