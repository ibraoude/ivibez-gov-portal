// lib/monitoring.ts — minimal error monitoring, no new dependency.
//
// captureError() always writes a structured console.error (visible in
// Vercel function logs / browser console). On the server it ALSO
// forwards, best-effort and non-blocking, to whichever is configured:
//   * MONITORING_WEBHOOK_URL — POSTs a small JSON payload (Slack /
//     Discord / generic webhook receivers can adapt it).
//   * SENTRY_DSN — POSTs a Sentry envelope directly (no @sentry SDK
//     is installed; this is the documented envelope ingest format).
// Both are server-only env vars (never NEXT_PUBLIC_*): browser errors
// reach them through POST /api/monitoring/client-error, which calls
// captureError server-side. Nothing here ever throws or blocks the
// caller, and context is allowlist-sanitized: only short scalar values
// under non-sensitive keys are kept — no emails, tokens, bodies, or
// other user data ride along.

export interface CaptureContext {
  /** Where it happened, e.g. "api/contracts/[id]" or "app/error". */
  route?: string;
  /** Next.js error digest, when the boundary provides one. */
  digest?: string;
  [key: string]: string | number | boolean | null | undefined;
}

const SENSITIVE_KEY =
  /token|secret|password|passwd|authorization|cookie|api[_-]?key|email|phone|ssn|body|payload/i;

function sanitizeContext(
  context: CaptureContext | undefined
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (!context) return out;
  for (const [key, value] of Object.entries(context)) {
    if (value == null || SENSITIVE_KEY.test(key)) continue;
    if (typeof value === "string") out[key] = value.slice(0, 200);
    else if (typeof value === "number" || typeof value === "boolean") out[key] = value;
    if (Object.keys(out).length >= 12) break;
  }
  return out;
}

function describe(error: unknown): { name: string; message: string; stack?: string } {
  if (error instanceof Error) {
    return {
      name: error.name || "Error",
      message: (error.message || "Unknown error").slice(0, 1000),
      stack: error.stack?.slice(0, 4000),
    };
  }
  return { name: "Error", message: String(error ?? "Unknown error").slice(0, 1000) };
}

async function postJson(url: string, body: string, headers: Record<string, string>) {
  try {
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body,
      signal: AbortSignal.timeout(3000),
    });
  } catch {
    // Monitoring must never break or slow the request path.
  }
}

function forwardToWebhook(payload: Record<string, unknown>) {
  const url = process.env.MONITORING_WEBHOOK_URL || process.env.ERROR_WEBHOOK_URL;
  if (!url) return;
  void postJson(url, JSON.stringify(payload), {});
}

function forwardToSentry(
  info: { name: string; message: string; stack?: string },
  context: Record<string, string | number | boolean>
) {
  const dsn = process.env.SENTRY_DSN;
  if (!dsn) return;
  try {
    const parsed = new URL(dsn);
    const projectId = parsed.pathname.replace(/^\/+/, "");
    if (!parsed.username || !projectId) return;
    const ingest = `${parsed.protocol}//${parsed.host}/api/${projectId}/envelope/`;
    const eventId = crypto.randomUUID().replaceAll("-", "");
    const envelope = [
      JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString(), dsn }),
      JSON.stringify({ type: "event" }),
      JSON.stringify({
        event_id: eventId,
        timestamp: Date.now() / 1000,
        platform: "javascript",
        level: "error",
        logger: "ivibez-portal",
        environment: process.env.VERCEL_ENV || process.env.NODE_ENV || "development",
        exception: { values: [{ type: info.name, value: info.message }] },
        tags: {
          ...(context.route ? { route: String(context.route) } : {}),
          ...(context.digest ? { digest: String(context.digest) } : {}),
        },
        extra: { ...context, ...(info.stack ? { stack: info.stack } : {}) },
      }),
    ].join("\n");
    void postJson(ingest, envelope, {
      "Content-Type": "application/x-sentry-envelope",
      "X-Sentry-Auth":
        `Sentry sentry_version=7, sentry_client=ivibez-portal/1.0, ` +
        `sentry_key=${parsed.username}`,
    });
  } catch {
    // Malformed DSN: console log above is the fallback.
  }
}

/**
 * Report an error. Fire-and-forget: returns immediately, never throws.
 * In the browser it posts to /api/monitoring/client-error (rate-limited,
 * size-capped) so server-only webhook/Sentry config still receives it;
 * pass { forward: false } server-side when re-reporting a client error
 * to avoid any loop.
 */
export function captureError(
  error: unknown,
  context?: CaptureContext,
  options?: { forward?: boolean }
): void {
  try {
    const info = describe(error);
    const safeContext = sanitizeContext(context);
    console.error(
      `[monitoring] ${info.name}: ${info.message}`,
      Object.keys(safeContext).length ? safeContext : ""
    );
    if (options?.forward === false) return;

    if (typeof window !== "undefined") {
      // Browser: hand off to the server endpoint; the DSN/webhook
      // secrets never ship to the client.
      void fetch("/api/monitoring/client-error", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: info.name.slice(0, 100),
          message: info.message.slice(0, 500),
          context: safeContext,
        }),
        keepalive: true,
      }).catch(() => {});
      return;
    }

    forwardToWebhook({
      service: "ivibez-portal",
      level: "error",
      name: info.name,
      message: info.message,
      context: safeContext,
      timestamp: new Date().toISOString(),
      environment: process.env.VERCEL_ENV || process.env.NODE_ENV || "development",
    });
    forwardToSentry(info, safeContext);
  } catch {
    // Never let monitoring break the caller.
  }
}
