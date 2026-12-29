// app/api/email-log/route.ts — Email Log list (admin only).
// GET ?q=&status=&template=&from=YYYY-MM-DD&to=YYYY-MM-DD&page=&pageSize=
// Platform admins see all rows; org owner/admins see only their
// organization's rows. Bodies are NOT returned here (detail route).
import { NextRequest, NextResponse } from "next/server";
import {
  authorizeEmailLog,
  emailLogTableError,
} from "@/lib/email/log-access";
import { isEmailConfigured } from "@/lib/email/send";
import { escapeFilterValue } from "@/lib/security/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATUSES = ["sent", "failed", "not_configured"];

function parseDate(value: string | null): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? null : value;
}

export async function GET(req: NextRequest) {
  try {
    const auth = await authorizeEmailLog(req);
    if ("error" in auth) return auth.error;
    const { svc, isPlatformAdmin, organizationId } = auth.access;

    const params = req.nextUrl.searchParams;
    const q = (params.get("q") ?? "").trim().slice(0, 200);
    const status = params.get("status") ?? "";
    const template = (params.get("template") ?? "").trim().slice(0, 120);
    const from = parseDate(params.get("from"));
    const to = parseDate(params.get("to"));
    const page = Math.max(1, Number(params.get("page")) || 1);
    const pageSize = Math.min(
      50,
      Math.max(5, Number(params.get("pageSize")) || 25)
    );

    const buildQuery = (cols: string) => {
      let query = svc.from("email_logs").select(cols, { count: "exact" })
        .order("created_at", { ascending: false });
      if (!isPlatformAdmin) query = query.eq("organization_id", organizationId);
      if (STATUSES.includes(status)) query = query.eq("status", status);
      if (template) query = query.eq("template", template);
      if (from) query = query.gte("created_at", `${from}T00:00:00.000Z`);
      if (to) {
        const next = new Date(`${to}T00:00:00.000Z`);
        next.setUTCDate(next.getUTCDate() + 1);
        query = query.lt("created_at", next.toISOString());
      }
      if (q) {
        const safe = escapeFilterValue(q.replace(/[,()*]/g, " ").trim());
        if (safe) query = query.or(`recipient.ilike.%${safe}%,subject.ilike.%${safe}%`);
      }
      return query;
    };
    let query = buildQuery(
      "id,recipient,subject,template,status,provider_message_id,error,reply_to,sent_by,sent_by_email,organization_id,created_at,related_type,related_id,crm_contact_id"
    );

    const start = (page - 1) * pageSize;
    let { data, error, count } = await query.range(start, start + pageSize - 1);
    if (error) {
      // Pre-0029: related_* columns absent.
      ({ data, error, count } = await buildQuery(
        "id,recipient,subject,template,status,provider_message_id,error,reply_to,sent_by,sent_by_email,organization_id,created_at"
      ).range(start, start + pageSize - 1));
    }
    if (error) {
      console.error("[email-log] list:", error.message);
      return NextResponse.json(
        { error: emailLogTableError(error.message) },
        { status: 500 }
      );
    }

    // Distinct templates in scope, for the filter dropdown.
    let templateQuery = svc
      .from("email_logs")
      .select("template")
      .order("created_at", { ascending: false })
      .limit(1000);
    if (!isPlatformAdmin) {
      templateQuery = templateQuery.eq("organization_id", organizationId);
    }
    const { data: templateRows } = await templateQuery;
    const templates = [
      ...new Set((templateRows ?? []).map((r: any) => r.template).filter(Boolean)),
    ].sort();

    return NextResponse.json({
      rows: data ?? [],
      total: count ?? 0,
      page,
      pageSize,
      templates,
      emailConfigured: isEmailConfigured(),
      scope: isPlatformAdmin ? "platform_admin_all" : "organization_admin",
    });
  } catch (e: any) {
    console.error("[email-log] GET error:", e?.message ?? e);
    return NextResponse.json(
      { error: "Failed to load the Email Log" },
      { status: 500 }
    );
  }
}
