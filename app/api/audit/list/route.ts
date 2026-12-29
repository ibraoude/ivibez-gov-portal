
// app/api/audit/list/route.ts

import { NextResponse } from "next/server";
import { NextRequest } from "next/server";
import { secureRoute } from "@/lib/security/secure-route";
import { isUuid, isEmail, escapeFilterValue } from "@/lib/security/validate";

export const runtime = "nodejs";

// Core handler shared by GET and POST
async function handle(req: NextRequest) {
  return secureRoute(
    req,
    {
      requireCaptcha: false,     // internal admin tool — no captcha
      requireOrg: false,         // platform-level
      requiredRoles: [],         // gated below (platform or org audit roles)
      logCaptcha: false,
    },
    async ({ supabase, isPlatformAdmin, profile }) => {
      // Nav promises Audit Logs to owner/admin/auditor, but this route
      // was platform-admin only (and audit_logs RLS was manager-wide).
      // Now: platform admin sees all; owner/admin/auditor see only
      // their own org (query scoped below + RLS in migration 0030).
      const orgAuditRole =
        profile?.org_id &&
        ["owner", "admin", "auditor"].includes(profile?.role ?? "");
      if (!isPlatformAdmin && !orgAuditRole) {
        return NextResponse.json(
          { error: "Audit log access required" },
          { status: 403 }
        );
      }

      // --- Parse query params (works for GET; also for POST we read from URL) ---
      const url = new URL(req.url);
      const limit = Math.min(
        Math.max(parseInt(url.searchParams.get("limit") ?? "100", 10) || 100, 1),
        1000
      );
      const offset = Math.max(parseInt(url.searchParams.get("offset") ?? "0", 10) || 0, 0);
      const actor = (url.searchParams.get("actor") || "").trim();        // user_id or email in metadata
      const action = (url.searchParams.get("action") || "").trim();
      const entityType = (url.searchParams.get("entity_type") || "").trim();

      // --- Build query ---
      let query = supabase
        .from("audit_logs")
        .select("*", { count: "exact" })
        .order("created_at", { ascending: false });
      if (!isPlatformAdmin) query = query.eq("org_id", profile.org_id as string);

      if (actor) {
        // Never interpolate raw input into a PostgREST or() filter string.
        if (isUuid(actor)) query = query.eq("user_id", actor);
        else if (isEmail(actor)) query = query.eq("metadata->>requester_email", actor.toLowerCase());
        else return NextResponse.json({ error: "Invalid actor filter" }, { status: 400 });
      }
      if (action) query = query.ilike("action", `%${escapeFilterValue(action.slice(0, 100))}%`);
      if (entityType) query = query.ilike("entity_type", `%${escapeFilterValue(entityType.slice(0, 100))}%`);

      query = query.range(offset, offset + limit - 1);

      const { data, error, count } = await query;
      if (error) {
        return NextResponse.json({ error: "Request failed" }, { status: 400 });
      }

      // 0034: auditor sees actions, not dollars — strip amount-bearing
      // keys from metadata/old/new data (admins keep full rows).
      const redact = (v: unknown): unknown => {
        if (Array.isArray(v)) return v.map(redact);
        if (v && typeof v === "object") {
          return Object.fromEntries(
            Object.entries(v as Record<string, unknown>)
              .filter(([k]) => !/amount|price|total|budget|cost|payout|profit|value_cents|balance/i.test(k))
              .map(([k, val]) => [k, redact(val)])
          );
        }
        return v;
      };
      const logs = (!isPlatformAdmin && profile?.role === "auditor")
        ? (data ?? []).map((row: Record<string, unknown>) => ({
            ...row,
            metadata: redact(row.metadata),
            old_data: redact(row.old_data),
            new_data: redact(row.new_data),
          }))
        : (data ?? []);
      return NextResponse.json({
        ok: true,
        total: count ?? 0,
        limit,
        offset,
        logs,
      });
    }
  );
}

// Prefer GET for listing
export async function GET(req: NextRequest) {
  return handle(req);
}

// Keep POST for backward compatibility (delegates to GET logic)
export async function POST(req: NextRequest) {
  return handle(req);
}
