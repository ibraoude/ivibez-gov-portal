/* eslint-disable @typescript-eslint/no-explicit-any -- Part B tables are not in generated Database types yet. */
// lib/insurance/load.ts — server-only policy loader with org scoping,
// shared by the insurance API routes. Caller checks admin first.
import { NextResponse } from "next/server";
import {
  notFound,
  partBTableError,
  type InvoiceAccess,
} from "@/lib/billing/api-access";
import { INSURANCE_COLUMNS } from "./insurance";

export async function loadPolicy(
  a: InvoiceAccess,
  id: string
): Promise<{ policy: any } | { error: NextResponse }> {
  const { data, error } = await a.svc
    .from("company_insurance_policies")
    .select(INSURANCE_COLUMNS)
    .eq("id", id)
    .maybeSingle();
  if (error) {
    return {
      error: NextResponse.json(
        { error: partBTableError(error.message) }, { status: 500 }
      ),
    };
  }
  if (!data) return { error: notFound("Policy not found") };
  if (!a.isPlatformAdmin && data.org_id !== a.organizationId) {
    return { error: notFound("Policy not found") };
  }
  return { policy: data };
}
