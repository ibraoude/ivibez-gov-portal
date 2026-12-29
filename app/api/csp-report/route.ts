// app/api/csp-report/route.ts
// Receives Content-Security-Policy violation reports (report-uri /
// report-to in next.config.ts, currently Report-Only) and logs a
// one-line summary per report. Search Vercel logs for "[csp-report]"
// to see what would break before enforcing the policy.
//
// Public by necessity (browsers POST reports unauthenticated), so:
// strict rate limit, small body cap, only allowlisted fields logged,
// values truncated, and query strings stripped from URLs so tokens in
// a page URL never reach the logs. Always 204 — a report endpoint
// must never error back at the browser.

import { checkRateLimit } from "@/lib/security/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 16_384;

function clean(value: unknown, max = 300): string | null {
  if (typeof value !== "string" || !value) return null;
  // Strip query/fragment: page URLs can carry invite/reset tokens.
  const noQuery = value.split(/[?#]/)[0];
  return noQuery.slice(0, max);
}

function logReport(report: Record<string, unknown>) {
  console.warn(
    "[csp-report]",
    JSON.stringify({
      documentUri: clean(report["document-uri"] ?? report.documentURL),
      violatedDirective: clean(
        report["violated-directive"] ?? report.effectiveDirective,
        100
      ),
      blockedUri: clean(report["blocked-uri"] ?? report.blockedURL),
      disposition: clean(report.disposition, 20),
    })
  );
}

export async function POST(req: Request) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/csp-report", 30))) {
      return new Response(null, { status: 204 });
    }
    const declared = Number(req.headers.get("content-length") || 0);
    if (declared > MAX_BODY_BYTES) return new Response(null, { status: 204 });

    const text = (await req.text().catch(() => "")).slice(0, MAX_BODY_BYTES);
    if (!text) return new Response(null, { status: 204 });

    const parsed = JSON.parse(text);
    // Legacy report-uri shape: { "csp-report": { ... } }
    // Reporting API shape: [ { type: "csp-violation", body: { ... } } ]
    if (Array.isArray(parsed)) {
      for (const entry of parsed.slice(0, 10)) {
        if (entry?.body && typeof entry.body === "object") logReport(entry.body);
      }
    } else if (parsed?.["csp-report"]) {
      logReport(parsed["csp-report"]);
    }
  } catch {
    // Malformed report: drop it silently.
  }
  return new Response(null, { status: 204 });
}
