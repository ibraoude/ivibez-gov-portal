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

import { stripeKeyMode } from "@/lib/stripe-key-mode";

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

/* eslint-disable @typescript-eslint/no-explicit-any -- Part C health tables
   are not in generated Database types until the parent migration lands. */
// ============================================================================
// System health checks (Part C) — server-only. This module is also
// imported in the browser (captureError above), so everything below
// guards on `window` and dynamic-imports the service-role client;
// no server secret or Supabase service code ships to the client.
//
// Status model: ok | warning | failing. Only `failing` (database
// unreachable, service config missing) is an outage; `warning` covers
// unconfigured optional integrations (Stripe/email/push), stale cron
// runs and stale/missing manual backups — visible on the admin System
// Health page and in the deduped alert email, never a public 503.
// ============================================================================

export type HealthStatus = "ok" | "info" | "warning" | "failing";

export interface HealthCheck {
  key: string;
  label: string;
  status: HealthStatus;
  detail: string;
  /** Exact next step for the admin; omitted when nothing to do. */
  action?: string;
  /** Optional integrations report info, never block overall green. */
  optional?: boolean;
  /** ISO timestamp of the thing checked (last cron run, last backup…). */
  at?: string | null;
}

export interface SystemHealth {
  status: HealthStatus;
  checkedAt: string;
  environment: string;
  /** Raw runtime markers (presence/labels only, never secret values). */
  vercelEnv: string | null;
  nodeEnv: string | null;
  isVercel: boolean;
  checks: HealthCheck[];
  /** Sorted non-ok check keys — the alert dedupe signature. */
  failureSignature: string;
}

/**
 * Where this process is actually running. On Vercel, VERCEL_ENV is
 * "production" | "preview" | "development" (vercel dev) and NODE_ENV is
 * "production" for deployed builds. A bare "development" label with no
 * VERCEL_ENV means a local `next dev` process — Vercel dashboard env
 * vars (Production/Preview) do NOT reach it; only .env.local does.
 */
export function runtimeEnvironment(): {
  label: string;
  vercelEnv: string | null;
  nodeEnv: string | null;
  isVercel: boolean;
} {
  const vercelEnv = process.env.VERCEL_ENV?.trim() || null;
  const nodeEnv = process.env.NODE_ENV?.trim() || null;
  if (vercelEnv) {
    return { label: vercelEnv === "production" ? "Production (Vercel)" : vercelEnv === "preview" ? "Preview (Vercel)" : `Vercel ${vercelEnv}`, vercelEnv, nodeEnv, isVercel: true };
  }
  if (nodeEnv === "development") {
    return {
      label: "local development (localhost)",
      vercelEnv,
      nodeEnv,
      isVercel: false,
    };
  }
  return { label: nodeEnv || "development", vercelEnv, nodeEnv, isVercel: false };
}

const DAY_MS = 24 * 60 * 60 * 1000;

function worst(checks: HealthCheck[]): HealthStatus {
  if (checks.some((c) => c.status === "failing")) return "failing";
  if (checks.some((c) => c.status === "warning")) return "warning";
  return "ok";
}

async function serviceClient(): Promise<any | null> {
  if (typeof window !== "undefined") return null;
  try {
    const { createServiceClient } = await import("@/lib/supabase/service");
    return createServiceClient();
  } catch {
    return null;
  }
}

/**
 * Run all system-health checks. Never throws; a check that cannot run
 * reports warning/failing with the reason instead of breaking callers
 * (health endpoint, cron alert, admin page).
 */
export async function runSystemHealthChecks(): Promise<SystemHealth> {
  const checks: HealthCheck[] = [];
  const svc = await serviceClient();

  // --- Database -------------------------------------------------------
  let dbOk = false;
  if (!svc) {
    checks.push({
      key: "database", label: "Database (Supabase)", status: "failing",
      detail: "SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not configured on the server.",
    });
  } else {
    try {
      const { error } = await svc.from("profiles").select("id").limit(1);
      dbOk = !error;
      checks.push({
        key: "database", label: "Database (Supabase)",
        status: error ? "failing" : "ok",
        detail: error
          ? `Query failed: ${error.message}`
          : "Service-role query succeeded.",
      });
    } catch (e) {
      checks.push({
        key: "database", label: "Database (Supabase)", status: "failing",
        detail: `Query threw: ${(e as Error).message}`,
      });
    }
  }

  // --- Part C tables present (migration applied?) ----------------------
  if (svc && dbOk) {
    const tables = [
      "time_tracking_settings", "time_clock_segments",
      "document_retention_policies", "push_subscriptions",
      "cron_runs", "backup_records",
    ];
    const missing: string[] = [];
    for (const t of tables) {
      const { error } = await svc.from(t).select("*").limit(1);
      if (error) missing.push(t);
    }
    checks.push({
      key: "part_c_tables", label: "Part C tables (time/retention/push/health)",
      status: missing.length ? "warning" : "ok",
      detail: missing.length
        ? `Missing or unreadable: ${missing.join(", ")}. Run the Part C migration in this environment.`
        : "All Part C tables readable.",
    });
  }

  // --- Email (Resend) ---------------------------------------------------
  if (!process.env.RESEND_API_KEY) {
    checks.push({
      key: "email", label: "Email (Resend)", status: "warning",
      detail: "RESEND_API_KEY is not set — email is recorded as not_configured, not sent.",
    });
  } else if (svc && dbOk) {
    const since = new Date(Date.now() - DAY_MS).toISOString();
    const { data: recent } = await svc
      .from("email_logs")
      .select("status,created_at")
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(200);
    const rows = recent ?? [];
    const failed = rows.filter((r: any) => r.status === "failed").length;
    checks.push({
      key: "email", label: "Email (Resend)",
      status: failed > 0 && failed === rows.length ? "warning" : "ok",
      detail: rows.length
        ? `${rows.length} email attempt(s) in 24h, ${failed} failed.`
        : "Configured; no email attempts in the last 24h.",
      at: rows[0]?.created_at ?? null,
    });
  } else {
    checks.push({
      key: "email", label: "Email (Resend)", status: "ok",
      detail: "RESEND_API_KEY is set (log check skipped — database unavailable).",
    });
  }

  // --- Stripe -----------------------------------------------------------
  // Mode from the shared prefix helper: sk_live_/rk_live_ = live,
  // sk_test_/rk_test_ = test (restricted rk_ keys are what the Stripe
  // Dashboard now creates; checking sk_live alone misread rk_live as
  // a test key in Production).
  const stripeSecret = process.env.STRIPE_SECRET_KEY?.trim();
  if (!stripeSecret) {
    checks.push({
      key: "stripe", label: "Stripe", status: "warning",
      detail: "STRIPE_SECRET_KEY is not set — invoice checkout returns 503.",
    });
  } else {
    try {
      const res = await fetch("https://api.stripe.com/v1/balance", {
        headers: { Authorization: `Bearer ${stripeSecret}` },
        signal: AbortSignal.timeout(5000),
      });
      const mode = stripeKeyMode(); // "live" | "test" | "unknown"
      const vercelEnv = runtimeEnvironment().vercelEnv;
      const envMismatch =
        (vercelEnv === "production" && mode === "test") ||
        (vercelEnv === "preview" && mode === "live");
      const unknownPrefix = mode === "unknown";
      checks.push({
        key: "stripe", label: "Stripe",
        status: res.ok && !envMismatch && !unknownPrefix ? "ok" : "warning",
        detail: !res.ok
          ? `Stripe API returned ${res.status} — check the key for this environment.`
          : unknownPrefix
            ? "API reachable, but STRIPE_SECRET_KEY has an unrecognized prefix (expected sk_live_/rk_live_ or sk_test_/rk_test_)."
            : envMismatch
              ? `API reachable, but this is a ${mode} key in ${runtimeEnvironment().label}.`
              : `API reachable (${mode} key).`,
        ...(unknownPrefix
          ? { action: "Replace STRIPE_SECRET_KEY with a Stripe secret/restricted key (sk_… or rk_…) for this environment, then redeploy." }
          : envMismatch
            ? { action: mode === "live" ? "Use Stripe test keys in Preview." : "Use Stripe live keys in Production, then redeploy." }
            : {}),
      });
    } catch {
      checks.push({
        key: "stripe", label: "Stripe", status: "warning",
        detail: "Stripe API unreachable from the server (network/timeout).",
      });
    }
  }
  if (stripeSecret && !process.env.STRIPE_WEBHOOK_SECRET?.trim()) {
    checks.push({
      key: "stripe_webhook", label: "Stripe webhook secret", status: "warning",
      detail: "STRIPE_WEBHOOK_SECRET is not set — payment webhooks cannot be verified.",
    });
  }

  // --- Push (VAPID) -------------------------------------------------------
  const vapidSubject = process.env.VAPID_SUBJECT?.trim() || "";
  const pushConfigured = Boolean(
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() &&
    process.env.VAPID_PRIVATE_KEY?.trim() &&
    (/^mailto:.+@.+/.test(vapidSubject) || vapidSubject.startsWith("https://"))
  );
  checks.push({
    key: "push", label: "Web push (VAPID) — optional",
    status: pushConfigured ? "ok" : "info",
    optional: true,
    detail: pushConfigured
      ? "VAPID keys configured."
      : "Not set up. Phone/browser push is off; in-app notifications and email still work. This does not block green.",
    ...(pushConfigured ? {} : { action: "Optional: add NEXT_PUBLIC_VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT (mailto:Contact@ivibezsolutions.com) in Vercel Production + Preview, then redeploy." }),
  });

  // --- Cron secret (presence in THIS process only) ------------------------
  // Server env is read at request time (not baked in like NEXT_PUBLIC_*),
  // but each deployment/local process has its own copy: setting the var
  // in Vercel Production/Preview does nothing for a localhost dev server,
  // and a deployed build only sees new values after a redeploy.
  const runtime = runtimeEnvironment();
  const cronSecretSet = Boolean(process.env.CRON_SECRET?.trim());
  checks.push({
    key: "cron_secret", label: "Cron secret (CRON_SECRET)",
    status: cronSecretSet ? "ok" : "warning",
    detail: cronSecretSet
      ? `Set in this ${runtime.label} process — cron endpoints accept the Vercel Cron bearer.`
      : runtime.isVercel
        ? `Not set for Vercel ${runtime.vercelEnv}. Add CRON_SECRET for this ` +
          "environment in Vercel → Settings → Environment Variables, then redeploy."
        : "Not set in this local dev process. Vercel Production/Preview values " +
          "do not reach localhost — add CRON_SECRET to .env.local and restart " +
          "`npm run dev`, or open the deployed site to check the Vercel value.",
  });

  // --- Cron last runs -----------------------------------------------------
  const cronJobs: { name: string; label: string; staleAfterMs: number; scheduleUtc: string }[] = [
    { name: "health-check", label: "Cron: health check + alerts", staleAfterMs: 36 * 60 * 60 * 1000, scheduleUtc: "12:30 UTC daily (7:30 AM ET winter / 8:30 AM ET summer)" },
    { name: "invoice-reminders", label: "Cron: invoice reminders", staleAfterMs: 36 * 60 * 60 * 1000, scheduleUtc: "14:00 UTC daily (9:00 AM ET winter / 10:00 AM ET summer)" },
  ];
  for (const job of cronJobs) {
    if (!svc || !dbOk) {
      checks.push({
        key: `cron_${job.name}`, label: job.label, status: "warning",
        detail: "Cannot read cron_runs (database unavailable).",
      });
      continue;
    }
    const { data: last } = await svc
      .from("cron_runs")
      .select("status,started_at,finished_at,error")
      .eq("job_name", job.name)
      .order("started_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!last) {
      checks.push({
        key: `cron_${job.name}`, label: job.label, status: "warning",
        detail: `No recorded run yet. Scheduled ${job.scheduleUtc}. If that time has not passed since this deployment, this is expected — re-check after it.`,
        action: `Wait until after ${job.scheduleUtc}, then Re-check. If still missing, open Vercel → Project → Settings → Cron Jobs and confirm ${job.name} is listed/enabled on Production.`,
      });
    } else {
      const age = Date.now() - new Date(last.started_at).getTime();
      checks.push({
        key: `cron_${job.name}`, label: job.label,
        status: last.status === "failed" || age > job.staleAfterMs ? "warning" : "ok",
        detail:
          `Last run ${last.status} at ${last.started_at}` +
          (last.error ? ` — ${String(last.error).slice(0, 200)}` : "") +
          (age > job.staleAfterMs ? " (stale)" : ""),
        at: last.started_at,
      });
    }
  }

  // --- Backups --------------------------------------------------------------
  if (!svc || !dbOk) {
    checks.push({
      key: "backup", label: "Backups", status: "warning",
      detail: "Cannot read backup_records (database unavailable).",
    });
  } else {
    const { data: last } = await svc
      .from("backup_records")
      .select("backup_type,status,performed_at,next_due_at")
      .eq("status", "completed")
      .order("performed_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!last) {
      checks.push({
        key: "backup", label: "Backups", status: "warning",
        detail:
          "No completed backup recorded. Supabase free plan has no automated " +
          "backups or point-in-time recovery — take a manual export/pg_dump " +
          "and record it on the System Health page.",
        action: "Take a pg_dump/manual export (steps on this page), store it encrypted off-site, then use Record a backup below. Or upgrade Supabase to Pro and record the managed backup. Re-check after recording.",
      });
    } else {
      const ageDays = (Date.now() - new Date(last.performed_at).getTime()) / DAY_MS;
      const overdue =
        ageDays > 7 ||
        (last.next_due_at && new Date(last.next_due_at).getTime() < Date.now());
      checks.push({
        key: "backup", label: "Backups",
        status: overdue ? "warning" : "ok",
        detail:
          `Last completed ${last.backup_type} backup ${last.performed_at} ` +
          `(${Math.floor(ageDays)}d ago)${overdue ? " — overdue, take a new one." : "."}`,
        at: last.performed_at,
      });
    }
  }

  // --- Error monitoring forwarding ------------------------------------------
  const monitoringUrl = process.env.MONITORING_WEBHOOK_URL?.trim() || process.env.SENTRY_DSN?.trim() || "";
  let monitoringValid = false;
  try { monitoringValid = Boolean(monitoringUrl && new URL(monitoringUrl).protocol === "https:"); } catch { monitoringValid = false; }
  checks.push({
    key: "error_monitoring", label: "Error monitoring forwarding — optional",
    status: monitoringValid ? "ok" : "info",
    optional: true,
    detail: monitoringValid
      ? "Webhook/Sentry forwarding configured."
      : "Not set up. Errors still reach Vercel logs and the daily health alert email. This does not block green.",
    ...(monitoringValid ? {} : { action: "Optional: add MONITORING_WEBHOOK_URL or SENTRY_DSN in Vercel Production + Preview, then redeploy." }),
  });

  const status = worst(checks);
  return {
    status,
    checkedAt: new Date().toISOString(),
    environment: runtime.label,
    vercelEnv: runtime.vercelEnv,
    nodeEnv: runtime.nodeEnv,
    isVercel: runtime.isVercel,
    checks,
    failureSignature: checks
      .filter((c) => c.status === "warning" || c.status === "failing")
      .map((c) => c.key)
      .sort()
      .join(","),
  };
}

/**
 * Record a cron execution in cron_runs (best-effort; a missing table
 * pre-migration must never fail the cron job itself). Returns the row
 * id so the caller can finish it, or null.
 */
export async function recordCronRunStart(
  svc: any,
  jobName: string
): Promise<string | null> {
  try {
    const { data } = await svc
      .from("cron_runs")
      .insert({ job_name: jobName, status: "running" })
      .select("id")
      .single();
    return data?.id ?? null;
  } catch {
    return null;
  }
}

export async function recordCronRunFinish(
  svc: any,
  runId: string | null,
  status: "success" | "failed",
  details: Record<string, unknown> = {},
  error?: string | null
): Promise<void> {
  if (!runId) return;
  try {
    await svc
      .from("cron_runs")
      .update({
        status,
        finished_at: new Date().toISOString(),
        details,
        error: error ? error.slice(0, 500) : null,
      })
      .eq("id", runId);
  } catch {
    // Best-effort only.
  }
}
