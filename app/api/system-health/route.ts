/* eslint-disable @typescript-eslint/no-explicit-any -- Part C tables are
   not in generated Database types until the parent migration lands. */
// System health — ADMIN ONLY. Client/contractor/employee/manager: 403.
// GET  /api/system-health — live checks (DB/email/Stripe/push/cron/
//      backup/monitoring) + recent cron runs + backup records +
//      alert state. Check details never include secret values.
// POST { action:"record_backup", backupType, status?, performedAt?,
//        sizeBytes?, locationNote?, notes?, nextDueAt? }
//      Manual backup log entry (Supabase free plan = no automated
//      backups; this record is how the health check knows one exists).
//      locationNote is words only — never credentials or signed URLs.
import { NextRequest, NextResponse } from "next/server";
import { secureRoute, RouteError } from "@/lib/security/secure-route";
import { isUuid } from "@/lib/security/validate";
import { createServiceClient } from "@/lib/supabase/service";
import { actorFrom, requireAdmin, scopedOrgId } from "@/lib/server/actor";
import { runSystemHealthChecks } from "@/lib/monitoring";
import { logAudit } from "@/lib/audit/log-audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BACKUP_TYPES = [
  "manual_export", "pg_dump", "supabase_managed", "storage_export", "other",
];

export async function GET(req: NextRequest) {
  return secureRoute(
    req,
    { requireCaptcha: false, requireOrg: false, requiredRoles: [] },
    async (ctx) => {
      const actor = actorFrom(ctx);
      requireAdmin(actor);
      const svc: any = createServiceClient();
      const health = await runSystemHealthChecks();
      const [{ data: cronRuns }, { data: backups }, { data: alertState }] =
        await Promise.all([
          svc
            .from("cron_runs")
            .select("id,job_name,status,started_at,finished_at,details,error")
            .order("started_at", { ascending: false })
            .limit(30),
          svc
            .from("backup_records")
            .select("*")
            .order("performed_at", { ascending: false })
            .limit(30),
          svc.from("health_alert_state").select("*").limit(10),
        ]);
      const visibleBackups = (backups ?? []).filter(
        (b: any) =>
          actor.isPlatformAdmin || !b.org_id || b.org_id === actor.orgId
      );
      return NextResponse.json(
        {
          ok: true,
          health,
          cronRuns: cronRuns ?? [],
          backups: visibleBackups,
          alertState: alertState ?? [],
          config: {
            // Presence only — never values. Trimmed so a whitespace-only
            // paste counts as not set (it would never match the bearer
            // Vercel Cron sends).
            cronSecretSet: Boolean(process.env.CRON_SECRET?.trim()),
            healthAlertEmailSet: Boolean(process.env.HEALTH_ALERT_EMAIL?.trim()),
            // Which process answered — a localhost dev server cannot see
            // Vercel Production/Preview env vars, only .env.local.
            runtime: {
              environment: health.environment,
              vercelEnv: health.vercelEnv,
              nodeEnv: health.nodeEnv,
              isVercel: health.isVercel,
              host: req.headers.get("host"),
            },
            supabasePlanNote:
              "Supabase free plan: no automated backups / point-in-time " +
              "recovery. Record manual exports below; consider Pro ($25/mo) " +
              "for daily backups + PITR.",
          },
        },
        {
          // Live check: never let a browser/proxy cache make Re-check
          // look stale after an env change + redeploy.
          headers: { "Cache-Control": "no-store, max-age=0" },
        }
      );
    }
  );
}

export async function POST(req: NextRequest) {
  return secureRoute(
    req,
    { requireCaptcha: false, requireOrg: false, requiredRoles: [] },
    async (ctx) => {
      const actor = actorFrom(ctx);
      requireAdmin(actor);
      const body = ctx.body ?? {};
      if (body.action !== "record_backup") {
        throw new RouteError("Unknown action.", 400);
      }
      if (!BACKUP_TYPES.includes(body.backupType)) {
        throw new RouteError("Invalid backup type.", 400);
      }
      const status = body.status ?? "completed";
      if (!["completed", "failed", "in_progress"].includes(status)) {
        throw new RouteError("Invalid backup status.", 400);
      }
      const performedAt = body.performedAt
        ? new Date(body.performedAt)
        : new Date();
      if (Number.isNaN(performedAt.getTime()) || performedAt.getTime() > Date.now() + 3600000) {
        throw new RouteError("performedAt must be a valid past date/time.", 400);
      }
      const locationNote =
        typeof body.locationNote === "string"
          ? body.locationNote.trim().slice(0, 500) || null
          : null;
      if (locationNote && /(postgres:\/\/|postgresql:\/\/|sbp_|(sk|rk)_(live|test)_|whsec_|service_role|password)/i.test(locationNote)) {
        throw new RouteError(
          "Do not store credentials or connection strings in the location note — describe the place in words only.",
          400
        );
      }
      const orgId = scopedOrgId(actor, isUuid(body.orgId) ? body.orgId : null);
      const svc: any = createServiceClient();
      const { data, error } = await svc
        .from("backup_records")
        .insert({
          org_id: orgId,
          backup_type: body.backupType,
          status,
          performed_at: performedAt.toISOString(),
          performed_by: actor.userId,
          size_bytes:
            Number.isFinite(Number(body.sizeBytes)) && Number(body.sizeBytes) >= 0
              ? Math.round(Number(body.sizeBytes))
              : null,
          location_note: locationNote,
          notes:
            typeof body.notes === "string"
              ? body.notes.trim().slice(0, 1000) || null
              : null,
          next_due_at: body.nextDueAt
            ? new Date(body.nextDueAt).toISOString()
            : new Date(performedAt.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        })
        .select("*")
        .single();
      if (error) throw new RouteError(error.message, 400);
      await logAudit({
        supabase: svc, org_id: orgId, user_id: actor.userId,
        action: "backup_recorded",
        entity_type: "backup_record", entity_id: data.id,
        metadata: {
          backup_type: data.backup_type, status: data.status,
          performed_at: data.performed_at,
        },
      });
      return NextResponse.json({ ok: true, backup: data });
    }
  );
}
