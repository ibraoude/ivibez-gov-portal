import { NextRequest, NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { verifyRecaptchaV3 } from "@/lib/security/recaptcha";
import { rateLimiter, redis, getClientIp } from "@/lib/security/rate-limit";
import { captureError } from "@/lib/monitoring";
import { createClient as createCookieClient } from "@/lib/supabase/server";

/** Throw this for user-facing errors; any other throw becomes a generic 500. */
export class RouteError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

export type SecureRouteOptions = {
  expectedAction?: string;
  minScore?: number;
  requireCaptcha?: boolean;
  requireOrg?: boolean;
  requiredRoles?: string[];
  logCaptcha?: boolean;

  // new
  enableRateLimit?: boolean;
  enableReplayProtection?: boolean;
};

type ProfileLite = Pick<
  Database["public"]["Tables"]["profiles"]["Row"],
  "org_id" | "role"
>;

export type SecureRouteContext = {
  user: any;
  profile: ProfileLite;
  supabase: SupabaseClient<Database>;
  body: any;
  formData?: FormData;
  captcha?: Awaited<ReturnType<typeof verifyRecaptchaV3>>;
  isPlatformAdmin: boolean;
};

function parseAuthHeader(req: Request) {
  const raw =
    req.headers.get("authorization") ||
    req.headers.get("Authorization") ||
    "";
  return raw.startsWith("Bearer ") ? raw.slice(7) : null;
}

function firstNonEmpty(...vals: (string | null | undefined)[]) {
  for (const v of vals) {
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}


async function parseBody(req: Request): Promise<{
  body: any;
  formData?: FormData;
  contentType: string;
}> {
  const contentType = (req.headers.get("content-type") || "").toLowerCase();
  const declared = Number(req.headers.get("content-length") || 0);
  const cap = contentType.includes("multipart/form-data") ? 25_000_000 : 1_000_000;
  if (declared > cap) throw new RouteError("Request body too large", 413);

  if (contentType.includes("application/json")) {
    try {
      const b = await req.json();
      return { body: b ?? {}, contentType };
    } catch {
      return { body: {}, contentType };
    }
  }

  if (
    contentType.includes("multipart/form-data") ||
    contentType.includes("application/x-www-form-urlencoded")
  ) {
    const fd = await req.formData();
    const obj: Record<string, any> = {};
    for (const [k, v] of fd.entries()) {
      if (typeof v === "string") obj[k] = v;
    }
    return { body: obj, formData: fd, contentType };
  }

  try {
    const b = await req.json();
    return { body: b ?? {}, contentType };
  } catch {
    return { body: {}, contentType };
  }
}

export async function secureRoute(
  req: NextRequest,
  options: SecureRouteOptions,
  handler: (ctx: SecureRouteContext) => Promise<any>
) {
  try {
    const {
      expectedAction,
      minScore = Number(process.env.RECAPTCHA_MIN_SCORE ?? "0.5"),
      requireCaptcha = true,
      requireOrg = true,
      requiredRoles = [],
      logCaptcha = false,
      enableRateLimit = true,
      enableReplayProtection = false,
    } = options;

    const { body, formData, contentType } = await parseBody(req);

    // 1) Rate limit (before captcha/auth so abuse is shed cheaply)
    if (enableRateLimit) {
      const ip = getClientIp(req);
      const method = req.method.toUpperCase();
      const pathname = new URL(req.url).pathname;

      const { success } = await rateLimiter.limit(`${method}:${pathname}:${ip}`);

      if (!success) {
        return NextResponse.json(
          { error: "Too many requests. Please try again later." },
          { status: 429 }
        );
      }
    }


    // 2) Captcha
    let captchaResult: Awaited<ReturnType<typeof verifyRecaptchaV3>> | undefined;

    if (requireCaptcha) {
      const url = new URL(req.url);

      const captchaToken = firstNonEmpty(
        body?.captchaToken,
        body?.recaptchaToken,
        req.headers.get("x-recaptcha-token"),
        url.searchParams.get("captchaToken"),
        url.searchParams.get("recaptchaToken"),
        (formData?.get("captchaToken") as string) || undefined,
        (formData?.get("recaptchaToken") as string) || undefined
      );

      if (!captchaToken) {
        return NextResponse.json(
          { error: "Missing reCAPTCHA token" },
          { status: 400 }
        );
      }

      const remoteip = getClientIp(req);

      captchaResult = await verifyRecaptchaV3({
        token: captchaToken,
        expectedAction,
        remoteip,
      });

      const scoreOk =
        typeof captchaResult.score === "number"
          ? captchaResult.score >= minScore
          : false;

      const actionOk = expectedAction
        ? captchaResult.action === expectedAction
        : true;

      const allOk = captchaResult.success === true && scoreOk && actionOk;

      if (!allOk) {
        return NextResponse.json({ error: "reCAPTCHA failed" }, { status: 403 });
      }
    }

    // 3) Replay protection
    if (
      enableReplayProtection &&
      ["POST", "PUT", "PATCH", "DELETE"].includes(req.method.toUpperCase())
    ) {
      const requestId = req.headers.get("x-request-id");

      if (!requestId) {
        return NextResponse.json(
          { error: "Missing x-request-id header" },
          { status: 400 }
        );
      }

      const replayKey = `replay:${requestId}`;
      const existing = await redis.get(replayKey);

      if (existing) {
        return NextResponse.json(
          { error: "Duplicate request detected" },
          { status: 409 }
        );
      }

      await redis.set(replayKey, "1", { ex: 60 });
    }

    // 4) Auth: Bearer token first; if missing/expired, fall back to the
    // SSR cookie session (proxy refreshes it every request). The browser
    // client can hand back a stale access_token from getSession() while
    // the cookie session is still valid — that mismatch caused
    // "Invalid session" on Create Contract for a logged-in user.
    const accessToken = parseAuthHeader(req);
    let supabase: SupabaseClient<Database> | null = null;
    let user: any = null;
    if (accessToken) {
      const bearerClient = createClient<Database>(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
        { global: { headers: { Authorization: `Bearer ${accessToken}`, apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY! } } }
      );
      const { data, error } = await bearerClient.auth.getUser();
      if (!error && data?.user) { supabase = bearerClient; user = data.user; }
    }
    if (!user) {
      try {
        const cookieClient = (await createCookieClient()) as unknown as SupabaseClient<Database>;
        const { data, error } = await cookieClient.auth.getUser();
        if (!error && data?.user) { supabase = cookieClient; user = data.user; }
      } catch { /* no cookie session */ }
    }
    if (!user || !supabase) {
      return NextResponse.json(
        { error: "Your session expired. Sign in again — your entries are saved.", code: "session_expired" },
        { status: 401 }
      );
    }

    // 7) Profile
    const { data: profile, error: profileErr } = await supabase
      .from("profiles")
      .select("org_id, role")
      .eq("id", user.id)
      .single();

    if (profileErr || !profile) {
      return NextResponse.json({ error: "Profile not found" }, { status: 403 });
    }

    // 8) Platform admin: any of the three admin tables, matching DB
    // is_platform_admin() (was admin_users only, so a platform admin
    // registered in platform_admins/app_admins failed org-create,
    // audit-list and every requiredRoles bypass here while RLS let
    // them through). admin_users has no PK: limit(1) first.
    const adminChecks = await Promise.all([
      supabase.from("admin_users").select("user_id").eq("user_id", user.id).limit(1).maybeSingle(),
      supabase.from("platform_admins").select("user_id").eq("user_id", user.id).maybeSingle(),
      supabase.from("app_admins").select("user_id").eq("user_id", user.id).maybeSingle(),
    ]);
    const isPlatformAdmin = adminChecks.some((r) => r.data);

    // 9) Org / role checks
    if (requireOrg && !isPlatformAdmin && !profile.org_id) {
      return NextResponse.json(
        { error: "User not attached to organization" },
        { status: 403 }
      );
    }

    if (
      requiredRoles.length > 0 &&
      !isPlatformAdmin &&
      !requiredRoles.includes(profile.role ?? "")
    ) {
      return NextResponse.json(
        { error: "Insufficient role privileges" },
        { status: 403 }
      );
    }

    // 10) Optional captcha audit
    if (logCaptcha && captchaResult) {
      try {
        const recordId =
          (globalThis.crypto?.randomUUID?.() as string | undefined) || user.id;

        await supabase.from("audit_logs").insert({
          record_id: recordId,
          table_name: "routes",
          org_id: profile.org_id ?? null,
          user_id: user.id,
          action: "captcha_verified",
          entity_type: "route",
          entity_id: null,
          metadata: {
            expected_action: expectedAction,
            captcha_action: captchaResult.action,
            score: captchaResult.score,
            hostname: captchaResult.hostname,
            error_codes: captchaResult.errorCodes,
            content_type: contentType,
            is_platform_admin: isPlatformAdmin,
          },
        });
      } catch {
        // non-blocking
      }
    }

    // 11) Business handler
    const result = await handler({
      user,
      profile,
      supabase,
      body,
      formData,
      captcha: captchaResult,
      isPlatformAdmin,
    });

    if (result instanceof Response) return result;
    return NextResponse.json(result ?? { ok: true });
  } catch (e: any) {
    if (e instanceof RouteError) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    captureError(e, { route: "secureRoute", method: req.method });
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}