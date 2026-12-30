/* eslint-disable @typescript-eslint/no-explicit-any -- Part C tables are
   not in generated Database types until the parent migration lands. */
// GET  /api/time-clock — own clock state: feature flag, assigned
//      contracts (label/radius only, never site coordinates), open
//      segment, recent own segments. Employee sees own only, no dollars.
// POST /api/time-clock — { action: "clock_in", contractId, location?,
//      acknowledgeWarning?, note? } | { action: "clock_out", location?,
//      acknowledgeWarning?, note? }
// Feature-flagged OFF by default: until an admin enables it for the org,
// GET reports enabled:false and POST returns 403. Geofence warn mode
// returns 409 { code:"geofence_warning", distanceM, radiusM } so the UI
// can ask the employee to confirm; resubmitting with
// acknowledgeWarning:true records the acknowledgement. Enforce mode
// (admin opt-in) hard-blocks with 403. The DB guard trigger re-checks
// flag, assignment and geofence on every write.
import { NextRequest, NextResponse } from "next/server";
import { secureRoute, RouteError } from "@/lib/security/secure-route";
import { isUuid } from "@/lib/security/validate";
import { createServiceClient } from "@/lib/supabase/service";
import { actorFrom, requireStaff } from "@/lib/server/actor";
import {
  getSettings, parseGeoPoint, geofenceVerdict, feedSegmentToTimesheet,
  etDateOf,
} from "@/lib/time-clock/core";
import { logAudit } from "@/lib/audit/log-audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function ownEmployee(svc: any, profileId: string) {
  const { data } = await svc
    .from("employees")
    .select("id,org_id,full_name,status")
    .eq("profile_id", profileId)
    .maybeSingle();
  return data ?? null;
}

function contractLabel(c: any): string {
  return c?.title || c?.contract_number || "Contract";
}

export async function GET(req: NextRequest) {
  return secureRoute(
    req,
    { requireCaptcha: false, requireOrg: false, requiredRoles: [] },
    async (ctx) => {
      const actor = actorFrom(ctx);
      requireStaff(actor);
      const svc: any = createServiceClient();
      const employee = await ownEmployee(svc, actor.userId);
      const orgId = employee?.org_id ?? actor.orgId;
      if (!orgId) {
        return NextResponse.json({
          enabled: false, employee: null, contracts: [],
          openSegment: null, recentSegments: [],
          reason: "No organization on your profile.",
        });
      }
      const settings = await getSettings(svc, orgId);

      // Assigned contracts (crew assignments) + contracts the user owns
      // (manager/admin self-performing). Client/contractor never reach
      // here (requireStaff), and no dollar columns are selected.
      let contracts: any[] = [];
      if (employee) {
        const today = etDateOf(new Date());
        const { data: assignments } = await svc
          .from("contract_employee_assignments")
          .select("id,contract_id,role_on_contract,status,start_date,end_date")
          .eq("employee_id", employee.id)
          .in("status", ["assigned", "active"]);
        const current = (assignments ?? []).filter(
          (a: any) =>
            (!a.start_date || a.start_date <= today) &&
            (!a.end_date || a.end_date >= today)
        );
        const ids = [...new Set(current.map((a: any) => a.contract_id))];
        const { data: owned } = await svc
          .from("contracts")
          .select("id,title,contract_number,status,org_id,owner_id")
          .eq("owner_id", actor.userId)
          .eq("org_id", orgId);
        const { data: assignedContracts } = ids.length
          ? await svc
              .from("contracts")
              .select("id,title,contract_number,status,org_id,owner_id")
              .in("id", ids)
          : { data: [] };
        const byId = new Map<string, any>();
        for (const c of [...(assignedContracts ?? []), ...(owned ?? [])]) {
          byId.set(c.id, {
            ...c,
            assignmentId:
              current.find((a: any) => a.contract_id === c.id)?.id ?? null,
          });
        }
        contracts = [...byId.values()];
      }

      // Geofence presence/label/radius only — coordinates stay server-side.
      if (contracts.length) {
        const { data: fences } = await svc
          .from("contract_site_geofences")
          .select("contract_id,site_label,radius_m,geofence_enabled")
          .in("contract_id", contracts.map((c) => c.id));
        const fenceByContract = new Map<string, any>(
          (fences ?? []).map((f: any) => [f.contract_id, f])
        );
        contracts = contracts.map((c) => {
          const f = fenceByContract.get(c.id);
          return {
            id: c.id,
            label: contractLabel(c),
            contractNumber: c.contract_number ?? null,
            status: c.status ?? null,
            assignmentId: c.assignmentId,
            geofence: f?.geofence_enabled
              ? { siteLabel: f.site_label ?? null, radiusM: f.radius_m }
              : null,
          };
        });
      }

      let openSegment = null;
      let recentSegments: any[] = [];
      if (employee) {
        const { data: segments } = await svc
          .from("time_clock_segments")
          .select(
            "id,contract_id,clock_in_at,clock_out_at,status," +
            "clock_in_geofence_status,clock_out_geofence_status,note"
          )
          .eq("employee_id", employee.id)
          .order("clock_in_at", { ascending: false })
          .limit(20);
        recentSegments = segments ?? [];
        openSegment =
          recentSegments.find((s: any) => s.status === "open") ?? null;
      }

      return NextResponse.json({
        enabled: settings.clock_enabled,
        geofenceMode: settings.geofence_mode,
        requireLocation: settings.require_location,
        employee: employee
          ? { id: employee.id, fullName: employee.full_name, status: employee.status }
          : null,
        contracts,
        openSegment,
        recentSegments,
      });
    }
  );
}

export async function POST(req: NextRequest) {
  return secureRoute(
    req,
    { requireCaptcha: false, requireOrg: false, requiredRoles: [] },
    async (ctx) => {
      const actor = actorFrom(ctx);
      requireStaff(actor);
      const body = ctx.body ?? {};
      const action = body.action;
      if (action !== "clock_in" && action !== "clock_out") {
        throw new RouteError("action must be clock_in or clock_out", 400);
      }
      const svc: any = createServiceClient();
      const employee = await ownEmployee(svc, actor.userId);
      if (!employee) {
        throw new RouteError(
          "No employee profile is linked to your login. Ask an admin to add you as an employee first.",
          403
        );
      }
      if (employee.status !== "active") {
        throw new RouteError("Your employee profile is not active.", 403);
      }
      const orgId = employee.org_id ?? actor.orgId;
      if (!orgId) throw new RouteError("No organization on your employee profile.", 403);
      const settings = await getSettings(svc, orgId);
      if (!settings.clock_enabled) {
        throw new RouteError(
          "Time tracking is not enabled for your organization yet. An admin must turn it on in Settings.",
          403
        );
      }
      const point = parseGeoPoint(body.location);
      const acknowledge = body.acknowledgeWarning === true;
      const note =
        typeof body.note === "string" && body.note.trim()
          ? body.note.trim().slice(0, 500)
          : null;

      async function verdictFor(contractId: string) {
        const { data: fence } = await svc
          .from("contract_site_geofences")
          .select("latitude,longitude,radius_m,geofence_enabled,site_label")
          .eq("contract_id", contractId)
          .maybeSingle();
        const activeFence = fence?.geofence_enabled ? fence : null;
        return { fence: activeFence, verdict: geofenceVerdict(settings, activeFence, point) };
      }

      function enforceGeofence(
        verdict: ReturnType<typeof geofenceVerdict>,
        fence: any,
        verb: string
      ) {
        if (settings.require_location && fence && !point) {
          throw new RouteError(
            `Location is required to ${verb} on this contract. Allow location access and try again.`,
            403
          );
        }
        if (verdict.status === "out") {
          if (settings.geofence_mode === "enforce") {
            throw new RouteError(
              `You appear to be ${verdict.distanceM}m from the job site ` +
                `(allowed radius ${fence.radius_m}m). ${verb === "clock in" ? "Clock-in" : "Clock-out"} ` +
                "is blocked by your admin's geofence setting.",
              403
            );
          }
          if (!acknowledge) {
            // 409 + code: UI confirms with the employee, then resubmits.
            const err = new RouteError(
              `You appear to be ${verdict.distanceM}m from the job site ` +
                `(radius ${fence.radius_m}m). Confirm to ${verb} anyway — ` +
                "the warning will be recorded for your manager.",
              409
            );
            (err as any).code = "geofence_warning";
            (err as any).distanceM = verdict.distanceM;
            (err as any).radiusM = fence.radius_m;
            throw err;
          }
        }
      }

      try {
        if (action === "clock_in") {
          const contractId = body.contractId;
          if (!isUuid(contractId)) throw new RouteError("Choose a contract.", 400);

          const { data: open } = await svc
            .from("time_clock_segments")
            .select("id,contract_id,clock_in_at")
            .eq("employee_id", employee.id)
            .eq("status", "open")
            .maybeSingle();
          if (open) {
            throw new RouteError(
              "You are already clocked in. Clock out before clocking in again.",
              409
            );
          }

          const { data: contract } = await svc
            .from("contracts")
            .select("id,title,contract_number,org_id,owner_id")
            .eq("id", contractId)
            .maybeSingle();
          if (!contract || contract.org_id !== orgId) {
            throw new RouteError("Contract not found in your organization.", 404);
          }
          const today = etDateOf(new Date());
          const { data: assignment } = await svc
            .from("contract_employee_assignments")
            .select("id,status,start_date,end_date")
            .eq("contract_id", contractId)
            .eq("employee_id", employee.id)
            .in("status", ["assigned", "active"])
            .maybeSingle();
          const assignmentCurrent =
            assignment &&
            (!assignment.start_date || assignment.start_date <= today) &&
            (!assignment.end_date || assignment.end_date >= today);
          if (!assignmentCurrent && contract.owner_id !== actor.userId) {
            throw new RouteError("You are not assigned to this contract.", 403);
          }

          const { fence, verdict } = await verdictFor(contractId);
          enforceGeofence(verdict, fence, "clock in");

          const { data: segment, error } = await svc
            .from("time_clock_segments")
            .insert({
              org_id: orgId,
              employee_id: employee.id,
              profile_id: actor.userId,
              contract_id: contractId,
              assignment_id: assignmentCurrent ? assignment.id : null,
              clock_in_at: new Date().toISOString(),
              status: "open",
              source: "clock",
              clock_in_latitude: point?.latitude ?? null,
              clock_in_longitude: point?.longitude ?? null,
              clock_in_accuracy_m: point?.accuracyM ?? null,
              clock_in_warning_acknowledged:
                verdict.status === "out" && acknowledge,
              note,
            })
            .select("*")
            .single();
          if (error) throw new RouteError(error.message, 400);
          await logAudit({
            supabase: svc, org_id: orgId, user_id: actor.userId,
            action: "time_clock_in", entity_type: "time_clock_segment",
            entity_id: segment.id,
            metadata: {
              contract_id: contractId,
              geofence_status: segment.clock_in_geofence_status,
              distance_m: segment.clock_in_distance_m,
              warning_acknowledged: segment.clock_in_warning_acknowledged,
            },
          });
          return NextResponse.json({ ok: true, segment });
        }

        // clock_out
        const { data: open } = await svc
          .from("time_clock_segments")
          .select("*")
          .eq("employee_id", employee.id)
          .eq("status", "open")
          .maybeSingle();
        if (!open) throw new RouteError("You are not clocked in.", 409);

        const { fence, verdict } = await verdictFor(open.contract_id);
        enforceGeofence(verdict, fence, "clock out");

        const clockOutAt = new Date().toISOString();
        const { data: segment, error } = await svc
          .from("time_clock_segments")
          .update({
            clock_out_at: clockOutAt,
            status: "closed",
            clock_out_latitude: point?.latitude ?? null,
            clock_out_longitude: point?.longitude ?? null,
            clock_out_accuracy_m: point?.accuracyM ?? null,
            clock_out_warning_acknowledged:
              verdict.status === "out" && acknowledge,
            note: note ?? open.note,
          })
          .eq("id", open.id)
          .eq("status", "open")
          .select("*")
          .single();
        if (error) throw new RouteError(error.message, 400);

        const { data: contract } = await svc
          .from("contracts")
          .select("title,contract_number")
          .eq("id", open.contract_id)
          .maybeSingle();
        // Draft timesheet row(s) — Saturday submit/Tuesday approval and
        // no-self-approval remain the existing timesheet flow.
        const timesheetIds = await feedSegmentToTimesheet(
          svc, segment, contractLabel(contract)
        );
        await logAudit({
          supabase: svc, org_id: orgId, user_id: actor.userId,
          action: "time_clock_out", entity_type: "time_clock_segment",
          entity_id: segment.id,
          metadata: {
            contract_id: open.contract_id,
            geofence_status: segment.clock_out_geofence_status,
            distance_m: segment.clock_out_distance_m,
            warning_acknowledged: segment.clock_out_warning_acknowledged,
            timesheet_ids: timesheetIds,
          },
        });
        return NextResponse.json({ ok: true, segment, timesheetIds });
      } catch (e: any) {
        if (e instanceof RouteError && (e as any).code === "geofence_warning") {
          return NextResponse.json(
            {
              error: e.message,
              code: "geofence_warning",
              distanceM: (e as any).distanceM,
              radiusM: (e as any).radiusM,
            },
            { status: 409 }
          );
        }
        throw e;
      }
    }
  );
}
