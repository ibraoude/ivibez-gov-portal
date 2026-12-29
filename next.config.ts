import type { NextConfig } from "next";

/**
 * Content-Security-Policy, REPORT-ONLY for now: browsers log violations
 * to /api/csp-report but block nothing, so this cannot break the site.
 *
 * Allowlist (browser-side origins only; Resend/RentCast/Google server
 * keys are server-to-server and need no entry):
 *  - Supabase: REST/Auth/Storage/Realtime for the configured project
 *    (derived from NEXT_PUBLIC_SUPABASE_URL, plus *.supabase.co so
 *    Preview/test projects work without a config change).
 *  - Google reCAPTCHA v3: www.google.com script + frame, www.gstatic.com.
 *  - Google Maps/Places autocomplete: maps.googleapis.com script/connect,
 *    maps.gstatic.com tiles/images.
 *  - Google Fonts: fonts.googleapis.com CSS, fonts.gstatic.com files
 *    (public-site.css @import; next/font self-hosts Geist).
 *  - Vercel Analytics/Speed Insights if enabled in the dashboard:
 *    va.vercel-scripts.com, vitals.vercel-insights.com.
 * 'unsafe-inline' script/style is required by Next.js inline bootstrap
 * and inline style attributes until a nonce setup lands.
 *
 * ENFORCE STEP (after ~1-2 weeks of clean reports in Vercel logs,
 * searching "[csp-report]"): add a per-request nonce in proxy.ts,
 * drop 'unsafe-inline' from script-src, then rename the header below
 * to "Content-Security-Policy". Do it on Preview first and click
 * through login, signup, seller lookup, maps autocomplete, document
 * preview and email preview before promoting.
 */
const supabaseOrigin = (() => {
  try {
    return process.env.NEXT_PUBLIC_SUPABASE_URL
      ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).origin
      : null;
  } catch {
    return null;
  }
})();
const supabaseWs = supabaseOrigin?.replace(/^https:/, "wss:");
const isDev = process.env.NODE_ENV === "development";

const contentSecurityPolicyReportOnly = [
  "default-src 'self'",
  [
    "script-src 'self' 'unsafe-inline'",
    isDev ? "'unsafe-eval'" : "",
    "https://www.google.com https://www.gstatic.com",
    "https://maps.googleapis.com https://va.vercel-scripts.com",
  ].filter(Boolean).join(" "),
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "img-src 'self' data: blob: https://*.supabase.co https://maps.googleapis.com https://maps.gstatic.com https://www.gstatic.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  [
    "connect-src 'self'",
    supabaseOrigin ?? "",
    supabaseWs ?? "",
    "https://*.supabase.co wss://*.supabase.co",
    "https://www.google.com https://maps.googleapis.com",
    "https://va.vercel-scripts.com https://vitals.vercel-insights.com",
    isDev ? "ws://localhost:* http://localhost:*" : "",
  ].filter(Boolean).join(" "),
  // reCAPTCHA challenge frame + blob:/signed-URL document previews.
  "frame-src 'self' blob: data: https://www.google.com https://*.supabase.co",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
  "report-uri /api/csp-report",
  "report-to csp-endpoint",
].join("; ");

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  },
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
  {
    key: "Content-Security-Policy-Report-Only",
    value: contentSecurityPolicyReportOnly,
  },
  {
    // Modern reporting endpoint for the CSP above (report-uri in the
    // policy covers older browsers). Reports land in /api/csp-report.
    key: "Reporting-Endpoints",
    value: 'csp-endpoint="/api/csp-report"',
  },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  typescript: {
    // TODO(security): remove once `tsc --noEmit` is clean; this currently
    // lets type errors (incl. in auth code) ship. See SECURITY-AUDIT.md.
    ignoreBuildErrors: true,
  },
  async redirects() {
    return [
      { source: "/home", destination: "/", permanent: true },
      { source: "/new-page-1", destination: "/seller-lead-sheet", permanent: true },
      // Canonical/duplicate consolidation (Task A public/SEO; headers untouched):
      { source: "/contact-us", destination: "/contact", permanent: true },
      { source: "/gov-home", destination: "/government-contracting", permanent: true },
      { source: "/facility-services", destination: "/facility-solutions", permanent: true },
      // Non-SAM NAICS pages removed; send legacy URLs to the NAICS index:
      { source: "/naics-236220", destination: "/government-contracting", permanent: true },
      { source: "/naics-531390", destination: "/government-contracting", permanent: true },
      { source: "/naics-561730", destination: "/government-contracting", permanent: true },
      { source: "/naics-562119", destination: "/government-contracting", permanent: true },
      { source: "/naics-562999", destination: "/government-contracting", permanent: true },
    ];
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
