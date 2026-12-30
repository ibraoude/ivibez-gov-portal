// GET /api/bid-opportunities/contractors — eligible (active) contractors
// in the viewer's org, for the invite picker on the create form.
// Minimal fields + compliance warnings; no payout/pay data.
import { NextRequest, NextResponse } from "next/server";
import {
  authorizeBidStaff, contractorSummary, eligibleContractors, jsonError,
} from "../_lib";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authorizeBidStaff(req);
  if ("error" in auth) return auth.error;
  const access = auth.access;
  if (!access.organizationId && !access.isPlatformAdmin) {
    return jsonError("No organization attached to your account", 403);
  }
  const contractors = await eligibleContractors(access.svc, access.organizationId);
  return NextResponse.json({ contractors: contractors.map(contractorSummary) });
}
