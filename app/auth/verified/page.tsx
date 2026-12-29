"use client";

// Dedicated email-verification landing page.
//
// Why this exists: verification links used to redirect to
// /login?verified=1, and when that URL was not in the Supabase
// redirect allowlist Supabase silently fell back to the Site URL —
// the homepage — so users never saw a confirmation. All signup /
// resend links now land here, and this page handles every shape
// Supabase can send back:
//   * #access_token=…&refresh_token=…&type=signup   (implicit flow)
//   * ?code=…                                        (PKCE flow)
//   * ?token_hash=…&type=signup|email|magiclink      (OTP hash flow)
//   * ?error=…&error_code=otp_expired&…  (expired / already-used link)
//   * no params at all (already verified, or opened directly)

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import ThemeToggle from "@/components/ThemeToggle";
import { notifyStatusEmail } from "@/lib/email/notify-client";
import { safeRelativePath } from "@/lib/security/safe-redirect";

type Status = "checking" | "success" | "expired" | "unknown";

function safeReturnTo(value: string | null): string | null {
  return safeRelativePath(value);
}

export default function EmailVerifiedPage() {
  const [status, setStatus] = useState<Status>("checking");
  const [verifiedEmail, setVerifiedEmail] = useState<string | null>(null);
  const [returnTo, setReturnTo] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [resending, setResending] = useState(false);
  const [resendNotice, setResendNotice] = useState<string | null>(null);
  const [resendError, setResendError] = useState<string | null>(null);
  // Role landing after verification: contractor -> /contractor,
  // client -> /client, staff -> /dashboard. Null until known.
  const [portalHref, setPortalHref] = useState<string | null>(null);
  const [portalLabel, setPortalLabel] = useState("Go to Login");
  const ran = useRef(false);

  useEffect(() => {
    if (ran.current) return;
    ran.current = true;

    const supabase = createClient();
    const query = new URLSearchParams(window.location.search);
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const param = (name: string) => query.get(name) ?? hash.get(name);

    const next = safeReturnTo(param("returnTo") ?? param("next"));
    setReturnTo(next);

    // Strip tokens/errors from the address bar so they are not kept in
    // browser history or copied by accident. Keep returnTo only.
    const cleanUrl =
      window.location.pathname +
      (next ? `?returnTo=${encodeURIComponent(next)}` : "");
    window.history.replaceState(null, "", cleanUrl);

    async function run() {
      // Expired / already-used / invalid link: Supabase sends the
      // error back instead of a session. Show the resend form.
      const errorCode = param("error_code") ?? param("error");
      if (errorCode) {
        setStatus("expired");
        return;
      }

      // Welcome email only when this visit actually verified the
      // address (a credential was presented), never on a plain revisit.
      // The server also dedupes welcome per address, forever.
      const hadCredential = Boolean(
        param("token_hash") || param("code") || hash.get("access_token")
      );
      try {
        const tokenHash = param("token_hash");
        const type = param("type");
        const code = param("code");
        const accessToken = hash.get("access_token");
        const refreshToken = hash.get("refresh_token");

        if (tokenHash && type) {
          const { error } = await supabase.auth.verifyOtp({
            token_hash: tokenHash,
            // Supabase sends signup | email | magiclink | recovery here.
            type: type as "signup" | "email" | "magiclink" | "recovery",
          });
          if (error) {
            setStatus("expired");
            return;
          }
        } else if (code) {
          const { error } =
            await supabase.auth.exchangeCodeForSession(code);
          if (error) {
            setStatus("expired");
            return;
          }
        } else if (accessToken && refreshToken) {
          const { error } = await supabase.auth.setSession({
            access_token: accessToken,
            refresh_token: refreshToken,
          });
          if (error) {
            setStatus("expired");
            return;
          }
        }
        // No token params: either the browser client already consumed
        // the hash session, the email was verified earlier, or the
        // page was opened directly. The session check below decides.
      } catch {
        setStatus("expired");
        return;
      }

      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (user && (user.email_confirmed_at || user.confirmed_at)) {
        if (hadCredential) notifyStatusEmail("welcome");
        setVerifiedEmail(user.email ?? null);
        if (user.email) setEmail(user.email);

        // Complete any pending invitation for this email right now
        // (contractor/client/employee) and claim signed-link records,
        // so the button below lands in the correct portal with the
        // record attached — no token needs to survive in the URL.
        let landing: string | null = null;
        let role: string | null = null;
        try {
          const { data: { session } } = await supabase.auth.getSession();
          const accessToken = session?.access_token;
          if (accessToken) {
            const headers = {
              "Content-Type": "application/json",
              Authorization: `Bearer ${accessToken}`,
            };
            try {
              await fetch("/api/access/claim", { method: "POST", headers, body: "{}" });
            } catch { /* best-effort */ }
            try {
              const res = await fetch("/api/invitations/repair-pending", {
                method: "POST", headers, body: "{}",
              });
              if (res.ok) {
                const result = await res.json().catch(() => null);
                if (result?.repaired) {
                  landing = safeReturnTo(result.landing ?? null);
                  role = typeof result.role === "string" ? result.role : null;
                  try { window.localStorage.removeItem("ivibez_invite_token"); } catch { /* ignore */ }
                }
              }
            } catch { /* best-effort — login retries the repair */ }
          }
        } catch { /* best-effort */ }

        if (!role) {
          const { data: profile } = await supabase
            .from("profiles").select("role").eq("id", user.id).maybeSingle();
          role = typeof profile?.role === "string" ? profile.role : null;
        }
        // An explicit non-invite returnTo (old links) still wins;
        // invite-accept returnTo is superseded by the repair above.
        const explicit = next && !next.startsWith("/invite/accept") ? next : null;
        const href =
          explicit ?? landing ??
          (role === "client" ? "/client"
            : role === "vendor" || role === "contractor" ? "/contractor"
            : "/dashboard");
        setPortalHref(href);
        setPortalLabel(
          href === "/contractor" ? "Go to Contractor Portal"
            : href === "/client" ? "Go to Client Portal"
            : "Continue to your account"
        );
        setStatus("success");
      } else if (user) {
        // Signed in but email still unconfirmed — offer a resend.
        if (user.email) setEmail(user.email);
        setStatus("expired");
      } else {
        setStatus("unknown");
      }
    }

    void run();
  }, []);

  async function handleResend(e: React.FormEvent) {
    e.preventDefault();
    const normalized = email.trim().toLowerCase();
    if (!normalized) {
      setResendError("Enter your email so we can resend the verification link.");
      return;
    }
    setResending(true);
    setResendError(null);
    setResendNotice(null);

    // Logged path first (Email Log); Supabase-direct only as fallback.
    try {
      const res = await fetch("/api/auth/email", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "resend_verification", email: normalized }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data && !data.fallback) {
        setResending(false);
        setResendNotice("Verification email sent. Check your inbox (and spam folder) and click the new link.");
        return;
      }
    } catch { /* fall through */ }
    const supabase = createClient();
    const { error } = await supabase.auth.resend({
      type: "signup",
      email: normalized,
      options: {
        // Bare URL only — query strings break Supabase's redirect
        // allowlist match and dump the user on the homepage.
        emailRedirectTo: `${window.location.origin}/auth/verified`,
      },
    });
    setResending(false);

    if (error) {
      setResendError(
        /rate|too many|seconds/i.test(error.message)
          ? "Too many requests. Wait a minute, then try again."
          : "We could not resend the verification email. Check the address and try again."
      );
    } else {
      setResendNotice(
        "Verification email sent. Check your inbox (and spam folder) and click the new link."
      );
    }
  }

  const loginHref =
    "/login?verified=1" +
    (returnTo ? `&returnTo=${encodeURIComponent(returnTo)}` : "");

  return (
    <div className="min-h-screen flex flex-col bg-gray-100 text-gray-900 dark:bg-[#0b1220] dark:text-[#e6edf7]">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>
      <header className="flex w-full items-center justify-end px-4 pt-4 sm:px-6">
        <ThemeToggle />
      </header>
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto flex w-full max-w-[420px] flex-1 items-center px-4 py-10"
      >
        <div className="bg-white w-full p-8 sm:p-12 rounded-2xl shadow-xl dark:bg-[#111c30]">
          <div className="flex justify-center mb-6">
            <Link
              href="/"
              aria-label="iVIbeZ Solutions — Back to website"
              className="flex flex-wrap items-baseline justify-center"
            >
              <span className="text-4xl font-black sm:text-5xl text-green-700 tracking-tight dark:text-green-400">
                iVibeZ
              </span>
              <span className="ml-3 text-2xl font-bold text-emerald-700 tracking-tight dark:text-emerald-300">
                Solutions
              </span>
            </Link>
          </div>

          {status === "checking" && (
            <div role="status" className="text-center">
              <h1 className="text-2xl font-semibold mb-3">
                Verifying your email…
              </h1>
              <p className="text-sm text-gray-600 dark:text-slate-300">
                One moment while we confirm your account.
              </p>
            </div>
          )}

          {status === "success" && (
            <div role="status" className="text-center">
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="mx-auto mb-4 h-14 w-14 text-green-700 dark:text-green-400"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
              >
                <circle cx="12" cy="12" r="10" />
                <path
                  d="m8 12.5 2.7 2.7L16 9.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <h1 className="text-2xl font-semibold mb-3">
                Email verified
              </h1>
              <p className="text-sm text-gray-600 dark:text-slate-300 mb-6">
                {verifiedEmail
                  ? `${verifiedEmail} is confirmed. `
                  : "Your email address is confirmed. "}
                Your iVIbeZ Solutions account is ready.
              </p>
              <Link
                href={portalHref ?? loginHref}
                className="flex min-h-[44px] w-full items-center justify-center rounded-lg bg-green-700 px-4 py-3 font-semibold text-white hover:bg-green-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-700 focus-visible:ring-offset-2 dark:bg-green-600 dark:hover:bg-green-500"
              >
                {portalLabel}
              </Link>
            </div>
          )}

          {(status === "expired" || status === "unknown") && (
            <div>
              <div role="alert" className="text-center">
                <h1 className="text-2xl font-semibold mb-3">
                  {status === "expired"
                    ? "This verification link has expired"
                    : "Email verification"}
                </h1>
                <p className="text-sm text-gray-600 dark:text-slate-300 mb-6">
                  {status === "expired"
                    ? "The link may have expired or already been used. Enter your email and we will send a new verification link."
                    : "If you already verified your email, log in below. If not, enter your email and we will send a new verification link."}
                </p>
              </div>

              <form onSubmit={handleResend} className="space-y-4">
                <div>
                  <label
                    htmlFor="resend-email"
                    className="mb-1.5 block text-sm font-semibold"
                  >
                    Email <span aria-hidden="true">*</span>
                    <span className="sr-only">(required)</span>
                  </label>
                  <input
                    id="resend-email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="min-h-[44px] w-full rounded-lg border border-gray-300 px-3 py-2.5 dark:border-slate-600 dark:bg-[#0b1220]"
                    placeholder="you@example.com"
                  />
                </div>

                {resendError && (
                  <p role="alert" className="text-sm font-medium text-red-700 dark:text-red-400">
                    {resendError}
                  </p>
                )}
                {resendNotice && (
                  <p role="status" className="text-sm font-medium text-green-800 dark:text-green-400">
                    {resendNotice}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={resending}
                  className="flex min-h-[44px] w-full items-center justify-center rounded-lg bg-green-700 px-4 py-3 font-semibold text-white hover:bg-green-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-700 focus-visible:ring-offset-2 disabled:opacity-60 dark:bg-green-600 dark:hover:bg-green-500"
                >
                  {resending ? "Sending…" : "Resend verification email"}
                </button>
              </form>

              <Link
                href={loginHref}
                className="mt-4 flex min-h-[44px] w-full items-center justify-center rounded-lg border border-gray-300 px-4 py-3 font-semibold hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-700 focus-visible:ring-offset-2 dark:border-slate-600 dark:hover:bg-[#0b1220]"
              >
                Go to Login
              </Link>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
