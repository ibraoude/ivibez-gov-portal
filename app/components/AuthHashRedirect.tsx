"use client";

// Safety net for Supabase auth links that fall back to the Site URL
// (homepage) when a redirect URL is missing from the project's
// allowlist: the session/error arrives in the URL hash on whatever
// page Supabase sent the user to. If that page is not already an
// auth page, forward the hash untouched to the right handler:
//   type=recovery            -> /auth/reset
//   signup/magiclink/invite/email, otp errors -> /auth/verified
// This makes a misconfigured allowlist degrade to a working
// confirmation page instead of a silent homepage landing.

import { useEffect } from "react";

export default function AuthHashRedirect() {
  useEffect(() => {
    const { pathname, hash, search } = window.location;
    if (pathname.startsWith("/auth/")) return;

    const hashParams = new URLSearchParams(hash.replace(/^#/, ""));
    const queryParams = new URLSearchParams(search);
    const type = hashParams.get("type") ?? queryParams.get("type");
    const errorCode =
      hashParams.get("error_code") ?? queryParams.get("error_code");
    const hasAuthHash =
      hashParams.has("access_token") ||
      hashParams.has("refresh_token") ||
      errorCode === "otp_expired" ||
      (hashParams.has("error") && Boolean(type));
    if (!hasAuthHash) return;

    const destination = type === "recovery" ? "/auth/reset" : "/auth/verified";
    window.location.replace(destination + hash);
  }, []);

  return null;
}
