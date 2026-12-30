/* eslint-disable @typescript-eslint/no-explicit-any -- Part B tables are not in generated Database types yet. */
// app/api/insurance/route.ts — company insurance/bonding tracker
// (Part B). ADMIN-ONLY (platform / org owner-admin): policy numbers,
// limits, premiums and certificates are never exposed to managers,
// employees, clients or contractors.
//
//   GET  policies for the caller's org (platform admin: ?orgId= or
//        their own org; no org = all orgs for platform only).
//   POST create a policy. Certificate upload is separate:
//        POST /api/insurance/[id]/certificate.
import { NextRequest, NextResponse } from "next/server";
import { UUID_RE } from "@/lib/invoices/access";
import {
  authenticatePartB,
  badRequest,
  forbidden,
  isAdmin,
  partBTableError,
} from "@/lib/billing/api-access";
import { INSURANCE_COLUMNS } from "@/lib/insurance/insurance";
import { validatePolicyBody } from "@/lib/insurance/validate";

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
      .order("expiry_date", { ascending: true, nullsFirst: false })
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
    return NextResponse.json({ policies: data ?? [] });
  } catch (e) {
    console.error("[insurance] GET:", (e as Error).message);
    return NextResponse.json({ error: "Failed to load insurance policies" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticatePartB(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    if (!isAdmin(a)) {
      return forbidden("Insurance and bonding records are owner/admin only.");
    }
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") return badRequest("JSON body required");

    let orgId = a.organizationId;
    if (body.orgId) {
      if (!UUID_RE.test(String(body.orgId))) return badRequest("orgId must be a UUID");
      if (a.isPlatformAdmin) orgId = String(body.orgId);
      else if (String(body.orgId) !== a.organizationId) {
        return forbidden("You can only add policies for your own organization.");
      }
    }
    if (!orgId) return badRequest("No organization on your account; a platform admin must pass orgId");

    const validated = validatePolicyBody(body, false);
    if ("error" in validated) return badRequest(validated.error);

    const { data, error } = await a.svc
      .from("company_insurance_policies")
      .insert({ ...validated.values, org_id: orgId, created_by: a.user.id })
      .select(INSURANCE_COLUMNS)
      .single();
    if (error) {
      console.error("[insurance] POST:", error.message);
      return NextResponse.json({ error: partBTableError(error.message) }, { status: 500 });
    }
    return NextResponse.json({ policy: data }, { status: 201 });
  } catch (e) {
    console.error("[insurance] POST error:", (e as Error).message);
    return NextResponse.json({ error: "Failed to create policy" }, { status: 500 });
  }
}
