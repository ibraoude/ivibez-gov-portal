// GET /api/bid-opportunities/prefill?source_type=contract|service_request|proposal&source_id=<uuid>
// Contractor-safe publish-from prefill (no client identity/price/notes).
import { NextRequest, NextResponse } from "next/server";
import { authorizeBidStaff, jsonError, loadSourcePrefill } from "../_lib";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authorizeBidStaff(req);
  if ("error" in auth) return auth.error;
  const sourceType = req.nextUrl.searchParams.get("source_type") ?? "";
  const sourceId = req.nextUrl.searchParams.get("source_id") ?? "";
  if (!sourceType || !sourceId) return jsonError("source_type and source_id are required");
  const { prefill, error } = await loadSourcePrefill(auth.access, sourceType, sourceId);
  if (error || !prefill) return error ?? jsonError("Source not found", 404);
  return NextResponse.json({ prefill });
}
