// GET /api/health — liveness probe for uptime monitors.
// Deliberately dependency-free (no DB/auth/env reads) and secret-free:
// it only proves the app process is serving requests.
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
  return NextResponse.json(
    {
      status: "ok",
      service: "ivibez-portal",
      timestamp: new Date().toISOString(),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
