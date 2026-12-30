/* eslint-disable @typescript-eslint/no-explicit-any -- Part B columns are not in generated Database types yet. */
// app/api/compliance/route.ts — contractor compliance expiry list
// (Part B): W-9 / agreement / insurance / license / certification.
//
//   GET  admin: every contractor in the org (platform: all orgs, or
//        ?orgId=). Contractor login: ONLY their own items.
//        Manager: ONLY contractors on contracts assigned to them
//        (contracts.owner_id = manager), reduced fields (no email,
//        no document ids — 0021 W-9 PII precedent).
//        Employee/client/auditor/viewer: 403.
//   PUT  admin only: set/clear tracked expiry dates on a contractor
//        record { contractorId, w9ExpiryDate?, agreementExpiryDate?,
//        insuranceExpiry?, licenseExpiry? } (null clears). Approved
//        document expiry dates still take priority in the list.
import { NextRequest, NextResponse } from "next/server";
import { UUID_RE } from "@/lib/invoices/access";
import {
  authenticatePartB,
  badRequest,
  forbidden,
  isAdmin,
  notFound,
  partBTableError,
} from "@/lib/billing/api-access";
import { collectComplianceItems } from "@/lib/compliance/reminders";
import { DATE_RE } from "@/lib/billing/recurring";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticatePartB(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;

    if (isAdmin(a)) {
      const orgParam = req.nextUrl.searchParams.get("orgId");
      const orgId = a.isPlatformAdmin
        ? (orgParam && UUID_RE.test(orgParam) ? orgParam : a.organizationId)
        : a.organizationId;
      const items = await collectComplianceItems(a.svc, { orgId });
      return NextResponse.json({ scope: "admin", items });
    }

    if (a.isContractor) {
      // Own roster row(s) only: profile link or login-email match.
      const email = (a.profile?.email ?? a.user.email ?? "").toLowerCase();
      const [{ data: byProfile }, { data: byEmail }] = await Promise.all([
        a.svc.from("contractors").select("id").eq("profile_id", a.user.id).limit(10),
        email
          ? a.svc.from("contractors").select("id")
              .ilike("email", email.replaceAll("%", "\\%").replaceAll("_", "\\_"))
              .limit(10)
          : Promise.resolve({ data: [] }),
      ]);
      const ids = [...new Set([...(byProfile ?? []), ...(byEmail ?? [])].map((r: any) => r.id))];
      const items = await collectComplianceItems(a.svc, { contractorIds: ids });
      // Own view: no other contractors, no internal ids beyond own.
      return NextResponse.json({
        scope: "own",
        items: items.map(({ document_id, profile_id, ...rest }: any) => rest),
      });
    }

    if (a.isManager && a.organizationId) {
      // Contractors on contracts assigned to this manager.
      const { data: contracts } = await a.svc
        .from("contracts")
        .select("contractor_id,vendor_id")
        .eq("org_id", a.organizationId)
        .eq("owner_id", a.user.id)
        .limit(500);
      const contractorIds = new Set<string>();
      const vendorProfileIds: string[] = [];
      for (const c of contracts ?? []) {
        if (c.contractor_id) contractorIds.add(c.contractor_id);
        if (c.vendor_id) vendorProfileIds.push(c.vendor_id);
      }
      if (vendorProfileIds.length) {
        const { data: roster } = await a.svc
          .from("contractors").select("id")
          .eq("org_id", a.organizationId)
          .in("profile_id", vendorProfileIds);
        for (const r of roster ?? []) contractorIds.add(r.id);
      }
      const items = await collectComplianceItems(a.svc, {
        orgId: a.organizationId,
        contractorIds: [...contractorIds],
      });
      return NextResponse.json({
        scope: "assigned",
        items: items.map(
          ({ email, document_id, profile_id, contact_name, ...rest }: any) => rest
        ),
      });
    }

    return forbidden("Compliance is available to owner/admins, assigned managers, and contractors (own record).");
  } catch (e) {
    console.error("[compliance] GET:", (e as Error).message);
    return NextResponse.json(
      { error: partBTableError((e as Error).message) }, { status: 500 }
    );
  }
}

const DATE_FIELDS: Record<string, string> = {
  w9ExpiryDate: "w9_expiry_date",
  agreementExpiryDate: "agreement_expiry_date",
  insuranceExpiry: "insurance_expiry",
  licenseExpiry: "license_expiry",
};

export async function PUT(req: NextRequest) {
  try {
    const auth = await authenticatePartB(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    if (!isAdmin(a)) {
      return forbidden("Only an owner/admin can set compliance expiry dates.");
    }
    const body = await req.json().catch(() => null);
    const contractorId = String(body?.contractorId ?? "");
    if (!UUID_RE.test(contractorId)) return badRequest("contractorId must be a UUID");

    const { data: contractor } = await a.svc
      .from("contractors").select("id,org_id,company_name")
      .eq("id", contractorId).maybeSingle();
    if (!contractor) return notFound("Contractor not found");
    if (!a.isPlatformAdmin && contractor.org_id !== a.organizationId) {
      return notFound("Contractor not found");
    }

    const update: Record<string, string | null> = {};
    for (const [field, column] of Object.entries(DATE_FIELDS)) {
      if (!(field in (body ?? {}))) continue;
      const value = body[field];
      if (value == null || value === "") update[column] = null;
      else if (typeof value === "string" && DATE_RE.test(value)) update[column] = value;
      else return badRequest(`${field} must be YYYY-MM-DD or null`);
    }
    if (!Object.keys(update).length) {
      return badRequest("Pass at least one expiry date field to update");
    }

    const { error } = await a.svc
      .from("contractors").update(update).eq("id", contractorId);
    if (error) {
      return NextResponse.json({ error: partBTableError(error.message) }, { status: 500 });
    }
    const items = await collectComplianceItems(a.svc, {
      contractorIds: [contractorId],
    });
    return NextResponse.json({ ok: true, items });
  } catch (e) {
    console.error("[compliance] PUT:", (e as Error).message);
    return NextResponse.json({ error: "Failed to update expiry dates" }, { status: 500 });
  }
}
