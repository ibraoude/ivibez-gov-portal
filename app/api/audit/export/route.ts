/* eslint-disable @typescript-eslint/no-explicit-any -- audit_logs rows are
   handled generically (metadata/old_data/new_data jsonb). */
// GET /api/audit/export?format=csv|json&from=YYYY-MM-DD&to=YYYY-MM-DD
//     [&action=&entity_type=]
// Audit-log export for retention/compliance. Access mirrors
// /api/audit/list: platform admin (all orgs), owner/admin (own org),
// auditor (own org, dollar-bearing keys redacted). Everyone else: 403.
// Date range is inclusive, ET-agnostic ISO dates; default last 90 days,
// max span 366 days, max 10,000 rows (truncation is reported in JSON
// and in a CSV comment header row is NOT used — instead the filename
// and X-Export-Truncated header carry it). The export itself is
// audit-logged.
import { NextRequest, NextResponse } from "next/server";
import { secureRoute, RouteError } from "@/lib/security/secure-route";
import { escapeFilterValue } from "@/lib/security/validate";
import { createServiceClient } from "@/lib/supabase/service";
import { actorFrom } from "@/lib/server/actor";
import { logAudit } from "@/lib/audit/log-audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_ROWS = 10000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function redactDollars(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(redactDollars);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .filter(([k]) => !/amount|price|total|budget|cost|payout|profit|value_cents|balance/i.test(k))
        .map(([k, val]) => [k, redactDollars(val)])
    );
  }
  return v;
}

function csvCell(v: unknown): string {
  const s =
    v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  // Neutralize spreadsheet formula injection, then quote.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replaceAll('"', '""')}"`;
}

export async function GET(req: NextRequest) {
  return secureRoute(
    req,
    { requireCaptcha: false, requireOrg: false, requiredRoles: [] },
    async (ctx) => {
      const actor = actorFrom(ctx);
      const isAuditor = actor.role === "auditor" && Boolean(actor.orgId);
      if (!actor.isAdmin && !isAuditor) {
        throw new RouteError("Audit log access required", 403);
      }
      const url = new URL(req.url);
      const format = url.searchParams.get("format") === "json" ? "json" : "csv";
      const today = new Date().toISOString().slice(0, 10);
      const defaultFrom = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);
      const from = url.searchParams.get("from") || defaultFrom;
      const to = url.searchParams.get("to") || today;
      if (!DATE_RE.test(from) || !DATE_RE.test(to) || from > to) {
        throw new RouteError("from/to must be YYYY-MM-DD with from <= to.", 400);
      }
      const spanDays =
        (Date.parse(to) - Date.parse(from)) / (24 * 60 * 60 * 1000);
      if (spanDays > 366) {
        throw new RouteError("Date range cannot exceed 366 days. Export in chunks.", 400);
      }
      const action = (url.searchParams.get("action") || "").trim().slice(0, 100);
      const entityType = (url.searchParams.get("entity_type") || "").trim().slice(0, 100);

      const svc: any = createServiceClient();
      let query = svc
        .from("audit_logs")
        .select(
          "id,created_at,org_id,user_id,action,entity_type,entity_id,table_name,record_id,metadata,old_data,new_data"
        )
        .gte("created_at", `${from}T00:00:00.000Z`)
        .lte("created_at", `${to}T23:59:59.999Z`)
        .order("created_at", { ascending: true })
        .limit(MAX_ROWS + 1);
      if (!actor.isPlatformAdmin) query = query.eq("org_id", actor.orgId);
      if (action) query = query.ilike("action", `%${escapeFilterValue(action)}%`);
      if (entityType) {
        query = query.ilike("entity_type", `%${escapeFilterValue(entityType)}%`);
      }
      const { data, error } = await query;
      if (error) throw new RouteError(error.message, 400);

      const truncated = (data?.length ?? 0) > MAX_ROWS;
      let rows = (data ?? []).slice(0, MAX_ROWS);
      if (isAuditor && !actor.isPlatformAdmin) {
        rows = rows.map((r: any) => ({
          ...r,
          metadata: redactDollars(r.metadata),
          old_data: redactDollars(r.old_data),
          new_data: redactDollars(r.new_data),
        }));
      }

      await logAudit({
        supabase: svc,
        org_id: actor.isPlatformAdmin ? null : actor.orgId,
        user_id: actor.userId,
        action: "audit_log_exported",
        entity_type: "audit_logs",
        entity_id: null,
        metadata: { format, from, to, rows: rows.length, truncated, action, entity_type: entityType },
      });

      const filename = `ivibez-audit-log-${from}-to-${to}.${format}`;
      if (format === "json") {
        return new NextResponse(
          JSON.stringify(
            { exportedAt: new Date().toISOString(), from, to, truncated, rows },
            null,
            2
          ),
          {
            headers: {
              "Content-Type": "application/json",
              "Content-Disposition": `attachment; filename="${filename}"`,
              "X-Export-Truncated": String(truncated),
              "Cache-Control": "no-store",
            },
          }
        );
      }
      const columns = [
        "id", "created_at", "org_id", "user_id", "action", "entity_type",
        "entity_id", "table_name", "record_id", "metadata", "old_data", "new_data",
      ];
      const csv = [
        columns.join(","),
        ...rows.map((r: any) => columns.map((c) => csvCell(r[c])).join(",")),
      ].join("\r\n");
      return new NextResponse(csv, {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="${filename}"`,
          "X-Export-Truncated": String(truncated),
          "Cache-Control": "no-store",
        },
      });
    }
  );
}
