/* eslint-disable @typescript-eslint/no-explicit-any -- Part B tables are not in generated Database types yet. */
// app/api/insurance/[id]/route.ts — update/delete one company
// insurance/bonding policy (Part B). ADMIN-ONLY; org-scoped (platform
// admin any org). DELETE also removes the certificate file from the
// private bucket.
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
import { INSURANCE_BUCKET, INSURANCE_COLUMNS } from "@/lib/insurance/insurance";
import { loadPolicy } from "@/lib/insurance/load";
import { validatePolicyBody } from "@/lib/insurance/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    if (!UUID_RE.test(id)) return notFound("Policy not found");
    const auth = await authenticatePartB(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    if (!isAdmin(a)) return forbidden("Insurance and bonding records are owner/admin only.");
    const loaded = await loadPolicy(a, id);
    if ("error" in loaded) return loaded.error;

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") return badRequest("JSON body required");
    const validated = validatePolicyBody(body, true);
    if ("error" in validated) return badRequest(validated.error);
    if (!Object.keys(validated.values).length) return badRequest("Nothing to update");

    // Cross-field date check against the stored row.
    const effective = validated.values.effective_date ?? loaded.policy.effective_date;
    const expiry = validated.values.expiry_date ?? loaded.policy.expiry_date;
    if (effective && expiry && expiry < effective) {
      return badRequest("expiryDate is before effectiveDate");
    }

    const { data, error } = await a.svc
      .from("company_insurance_policies")
      .update(validated.values)
      .eq("id", id)
      .select(INSURANCE_COLUMNS)
      .single();
    if (error) {
      return NextResponse.json({ error: partBTableError(error.message) }, { status: 500 });
    }
    return NextResponse.json({ policy: data });
  } catch (e) {
    console.error("[insurance] PATCH:", (e as Error).message);
    return NextResponse.json({ error: "Failed to update policy" }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    if (!UUID_RE.test(id)) return notFound("Policy not found");
    const auth = await authenticatePartB(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    if (!isAdmin(a)) return forbidden("Insurance and bonding records are owner/admin only.");
    const loaded = await loadPolicy(a, id);
    if ("error" in loaded) return loaded.error;

    if (loaded.policy.certificate_path) {
      await a.svc.storage.from(INSURANCE_BUCKET).remove([loaded.policy.certificate_path]);
    }
    const { error } = await a.svc
      .from("company_insurance_policies").delete().eq("id", id);
    if (error) {
      return NextResponse.json({ error: partBTableError(error.message) }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("[insurance] DELETE:", (e as Error).message);
    return NextResponse.json({ error: "Failed to delete policy" }, { status: 500 });
  }
}
