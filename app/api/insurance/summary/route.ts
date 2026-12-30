/* eslint-disable @typescript-eslint/no-explicit-any -- Part B tables are not in generated Database types yet. */
// app/api/insurance/summary/route.ts — capability-statement-safe
// insurance/bonding summary (Part B). ADMIN-ONLY. Returns only type,
// carrier, limits and expiry of active unexpired policies exactly as
// entered (lib/insurance/insurance.ts capabilitySummary) — no policy
// numbers, no invented coverage, warnings for expired/excluded rows.
import { NextRequest, NextResponse } from "next/server";
import { UUID_RE } from "@/lib/invoices/access";
import {
  authenticatePartB,
  forbidden,
  isAdmin,
  partBTableError,
} from "@/lib/billing/api-access";
import { todayUtc } from "@/lib/billing/recurring";
import {
  INSURANCE_COLUMNS,
  capabilitySummary,
} from "@/lib/insurance/insurance";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticatePartB(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    if (!isAdmin(a)) {
      return forbidden("Insurance and bonding records are owner/admin only.");
    }
    const orgParam = req.nextUrl.searchParams.get("orgId");
    let query = a.svc
      .from("company_insurance_policies")
      .select(INSURANCE_COLUMNS)
      .order("policy_type", { ascending: true })
      .limit(200);
    if (a.isPlatformAdmin) {
      if (orgParam && UUID_RE.test(orgParam)) query = query.eq("org_id", orgParam);
      else if (a.organizationId) query = query.eq("org_id", a.organizationId);
    } else {
      query = query.eq("org_id", a.organizationId);
    }
    const { data, error } = await query;
    if (error) {
      return NextResponse.json({ error: partBTableError(error.message) }, { status: 500 });
    }
    const summary = capabilitySummary(data ?? [], todayUtc());
    return NextResponse.json({
      lines: summary.lines,
      text: summary.text,
      warnings: summary.warnings,
      includedPolicyIds: summary.includedPolicyIds,
      generatedAt: new Date().toISOString(),
    });
  } catch (e) {
    console.error("[insurance] summary:", (e as Error).message);
    return NextResponse.json({ error: "Failed to build insurance summary" }, { status: 500 });
  }
}
