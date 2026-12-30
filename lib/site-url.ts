// lib/site-url.ts — single source for the public base URL used in
// emails, invites, auth redirects and Stripe return/webhook URLs.
//
// Why: a referral email generated on 2026-12-30 carried
// http://localhost:3000 links because NEXT_PUBLIC_SITE_URL pointed at
// localhost in that environment. Local dev should keep localhost, but
// a deployed build must NEVER send localhost links to a real person —
// if the env var is ever copied into Vercel Production/Preview as-is,
// every invite/referral/invoice link would be dead. So on Vercel (or
// any production NODE_ENV) a localhost candidate is skipped and the
// real domain is used instead.

export const PRODUCTION_SITE_URL = "https://www.ivibezsolutions.com";

function isLocalhostUrl(value: string): boolean {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".localhost");
  } catch {
    return false;
  }
}

function isDeployed(): boolean {
  return Boolean(process.env.VERCEL_ENV) || process.env.NODE_ENV === "production";
}

/**
 * Resolve the public base URL (no trailing slash).
 * Order: NEXT_PUBLIC_APP_URL, NEXT_PUBLIC_SITE_URL, then any extra
 * fallbacks the caller passes (e.g. request origin), then the
 * production domain. Localhost candidates are honoured only in local
 * development; deployed builds skip them.
 */
export function siteBaseUrl(...extraFallbacks: (string | null | undefined)[]): string {
  const candidates = [
    process.env.NEXT_PUBLIC_APP_URL,
    process.env.NEXT_PUBLIC_SITE_URL,
    ...extraFallbacks,
    PRODUCTION_SITE_URL,
  ];
  for (const candidate of candidates) {
    const value = candidate?.trim().replace(/\/+$/, "");
    if (!value) continue;
    if (isDeployed() && isLocalhostUrl(value)) continue;
    return value;
  }
  return PRODUCTION_SITE_URL;
}
