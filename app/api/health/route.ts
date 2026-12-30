// GET /api/health — liveness probe for uptime monitors.
// Default response is unchanged: dependency-free and secret-free, it
// only proves the app process is serving requests.
// GET /api/health?deep=1 — full system-health checks (DB/email/Stripe/
// push/cron/backup). Config details are operationally sensitive, so
// deep mode requires the CRON_SECRET bearer (same secret Vercel Cron
// sends) and returns 503 only on `failing` (outage), not `warning`
// (unconfigured optional integration / stale backup) — an uptime
// monitor pointed here should page on real outages, not config gaps.
// The admin UI for the same checks is Settings -> System Health.
import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import { runSystemHealthChecks } from "@/lib/monitoring";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const header = req.headers.get("authorization") ?? "";
  const presented = header.startsWith("Bearer ") ? header.slice(7) : "";
  const a = Buffer.from(presented);
  const b = Buffer.from(secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function GET(req: NextRequest) {
  const deep = new URL(req.url).searchParams.get("deep") === "1";
  if (!deep) {
    return NextResponse.json(
      {
        status: "ok",
        service: "ivibez-portal",
        timestamp: new Date().toISOString(),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  }
  if (!authorized(req)) {
    return NextResponse.json(
      { error: "Deep health check requires the CRON_SECRET bearer token." },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }
  const health = await runSystemHealthChecks();
  return NextResponse.json(
    { service: "ivibez-portal", ...health },
    {
      status: health.status === "failing" ? 503 : 200,
      headers: { "Cache-Control": "no-store" },
    }
  );
}
