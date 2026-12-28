import type { NextConfig } from "next";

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
  // NOTE: no Content-Security-Policy yet — it needs an allowlist for
  // Supabase, reCAPTCHA, Google Maps and Turnstile and must be tested in
  // report-only mode first. See SECURITY-AUDIT.md.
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
    ];
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
