/* eslint-disable @typescript-eslint/no-explicit-any -- Part C tables are
   not in generated Database types until the parent migration lands. */
// GET/POST /api/cron/health-check — Vercel Cron (add to vercel.json:
// { "path": "/api/cron/health-check", "schedule": "0 13 * * *" }).
// Same fail-closed CRON_SECRET bearer auth as invoice-reminders.
// Runs the system-health checks, records the cron run, and emails an
// alert on failure — deduped via health_alert_state: a new/changed
// failure signature alerts immediately, an unchanged one re-alerts at
// most every 24h, and recovery sends one "back to OK" email.
// Recipient: HEALTH_ALERT_EMAIL, else CONTACT_NOTIFY_EMAIL / admin
// inbox. Alert email goes through sendRenderedEmail (Email Log).
import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import { createServiceClient } from "@/lib/supabase/service";
import {
  runSystemHealthChecks, recordCronRunStart, recordCronRunFinish,
  type SystemHealth,
} from "@/lib/monitoring";
import { sendRenderedEmail, ADMIN_EMAIL } from "@/lib/email/send";
import { escapeHtml } from "@/lib/email/templates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const CHECK_KEY = "system";
const REALERT_MS = 24 * 60 * 60 * 1000;

function authorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const header = req.headers.get("authorization") ?? "";
  const presented = header.startsWith("Bearer ") ? header.slice(7) : "";
  const a = Buffer.from(presented);
  const b = Buffer.from(secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function alertEmail(health: SystemHealth, recovered: boolean) {
  const bad = health.checks.filter((c) => c.status === "warning" || c.status === "failing");
  const subject = recovered
    ? `[iVIbeZ] System health recovered (${health.environment})`
    : `[iVIbeZ] System health ${health.status}: ${bad.map((c) => c.label).join(", ")}`;
  const lines = recovered
    ? ["All system-health checks are passing again."]
    : bad.map((c) => `- ${c.label} (${c.status}): ${c.detail}`);
  const text = [
    subject,
    "",
    `Checked: ${health.checkedAt}`,
    `Environment: ${health.environment}`,
    "",
    ...lines,
    "",
    "Details: sign in and open Settings -> System Health.",
  ].join("\n");
  const html =
    `<div style="font-family:Arial,sans-serif;color:#0a1f44">` +
    `<h2 style="color:#0a1f44">${escapeHtml(subject)}</h2>` +
    `<p>Checked ${escapeHtml(health.checkedAt)} · ${escapeHtml(health.environment)}</p>` +
    `<ul>${lines.map((l) => `<li>${escapeHtml(l.replace(/^- /, ""))}</li>`).join("")}</ul>` +
    `<p>Details: sign in and open <strong>Settings → System Health</strong>.</p></div>`;
  return { subject, html, text };
}

async function run(req: NextRequest) {
  if (!process.env.CRON_SECRET) {
    return NextResponse.json(
      { error: "CRON_SECRET is not set in this environment — cron endpoint disabled" },
      { status: 503 }
    );
  }
  if (!authorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  let svc: any;
  try {
    svc = createServiceClient();
  } catch {
    return NextResponse.json({ error: "Server configuration missing" }, { status: 500 });
  }

  const runId = await recordCronRunStart(svc, "health-check");
  try {
    const health = await runSystemHealthChecks();
    const { data: prev } = await svc
      .from("health_alert_state")
      .select("*")
      .eq("check_key", CHECK_KEY)
      .maybeSingle();

    const recipient = process.env.HEALTH_ALERT_EMAIL || ADMIN_EMAIL;
    let alerted = false;
    let recovered = false;
    const now = new Date();
    if (health.status !== "ok") {
      const signatureChanged =
        prev?.failure_signature !== health.failureSignature;
      const lastAlerted = prev?.last_alerted_at
        ? new Date(prev.last_alerted_at).getTime()
        : 0;
      if (signatureChanged || now.getTime() - lastAlerted >= REALERT_MS) {
        const status = await sendRenderedEmail({
          to: recipient,
          email: alertEmail(health, false),
          template: "system_health_alert",
        });
        alerted = status === "sent";
      }
    } else if (prev?.status === "failing") {
      const status = await sendRenderedEmail({
        to: recipient,
        email: alertEmail(health, true),
        template: "system_health_recovered",
      });
      recovered = status === "sent";
    }

    await svc.from("health_alert_state").upsert(
      {
        check_key: CHECK_KEY,
        status: health.status === "ok" ? "ok" : "failing",
        failure_signature:
          health.status === "ok" ? null : health.failureSignature,
        last_checked_at: now.toISOString(),
        last_alerted_at: alerted
          ? now.toISOString()
          : (prev?.last_alerted_at ?? null),
        last_recovered_at:
          health.status === "ok" && prev?.status === "failing"
            ? now.toISOString()
            : (prev?.last_recovered_at ?? null),
        details: {
          status: health.status,
          checks: health.checks.map((c) => ({
            key: c.key, status: c.status, detail: c.detail,
          })),
        },
        updated_at: now.toISOString(),
      },
      { onConflict: "check_key" }
    );

    await recordCronRunFinish(svc, runId, "success", {
      status: health.status,
      failureSignature: health.failureSignature,
      alerted,
      recovered,
    });
    return NextResponse.json({
      ok: true,
      status: health.status,
      failureSignature: health.failureSignature,
      alerted,
      recovered,
      checks: health.checks,
    });
  } catch (e: any) {
    await recordCronRunFinish(svc, runId, "failed", {}, e?.message);
    console.error("[cron health-check]", e?.message);
    return NextResponse.json({ error: "Health check failed" }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  return run(req);
}

export async function POST(req: NextRequest) {
  return run(req);
}
