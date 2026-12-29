// POST /api/monitoring/client-error — receives browser error reports
// from lib/monitoring.ts captureError() (error boundaries) and forwards
// them server-side to the configured webhook / Sentry DSN, which stay
// server-only. Unauthenticated by design (public pages can error), so
// it is rate-limited, size-capped, stores nothing, and echoes nothing.
import { NextRequest, NextResponse } from "next/server";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { captureError } from "@/lib/monitoring";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  if (!(await checkRateLimit(req, "POST:/api/monitoring/client-error", 20))) {
    return new NextResponse(null, { status: 429 });
  }
  const body = await req.json().catch(() => null);
  const name = typeof body?.name === "string" ? body.name.slice(0, 100) : "Error";
  const message =
    typeof body?.message === "string" ? body.message.slice(0, 500) : "Client error";
  const rawContext =
    body?.context && typeof body.context === "object" ? body.context : {};
  // captureError re-sanitizes context (sensitive keys dropped).
  captureError(Object.assign(new Error(message), { name }), {
    route: typeof rawContext.route === "string" ? rawContext.route : "client",
    digest: typeof rawContext.digest === "string" ? rawContext.digest : undefined,
    source: "browser",
  });
  return new NextResponse(null, { status: 204 });
}
