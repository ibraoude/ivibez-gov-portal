// app/(public)/login/LoginForm.tsx
"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import ThemeToggle from "@/components/ThemeToggle";
import { safeRelativePath, safeRelativePathOr } from "@/lib/security/safe-redirect";

export default function LoginForm({
  inviteToken,
  defaultReturnTo,
  verified,
}: {
  inviteToken?: string;
  defaultReturnTo: string;
  verified?: boolean;
}) {
  const router = useRouter();
  const supabase = createClient();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [resetting, setResetting] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(
    verified ? "Email verified. Sign in to continue." : null
  );
  const [needsConfirmation, setNeedsConfirmation] = useState(false);
  const [resending, setResending] = useState(false);

  // Invitation token: from the URL prop, or recovered from the backup
  // copy SignupClient / AcceptInviteClient stashed in localStorage when
  // the verification round-trip dropped the query string.
  const storedInviteToken = useSyncExternalStore(
    () => () => {},
    () => {
      try {
        return window.localStorage.getItem("ivibez_invite_token")?.trim() || undefined;
      } catch {
        return undefined;
      }
    },
    () => undefined
  );
  useEffect(() => {
    if (!inviteToken) return;
    try {
      window.localStorage.setItem("ivibez_invite_token", inviteToken);
    } catch { /* storage unavailable — prop token still works */ }
  }, [inviteToken]);

  // A returnTo that is itself the accept page also carries the token.
  const returnToInviteToken = (() => {
    if (!defaultReturnTo?.startsWith("/invite/accept")) return undefined;
    const q = defaultReturnTo.split("?")[1];
    return q ? new URLSearchParams(q).get("token")?.trim() || undefined : undefined;
  })();
  const effectiveInviteToken = inviteToken || storedInviteToken || returnToInviteToken;
  const signupHref = effectiveInviteToken
    ? `/signup?inviteToken=${encodeURIComponent(effectiveInviteToken)}`
    : "/signup";

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setNotice(null);
    setNeedsConfirmation(false);

    const normalized = email.trim().toLowerCase();

    const { data: signInData, error } = await supabase.auth.signInWithPassword({
      email: normalized,
      password,
    });

    if (error) {
      setError(error.message);
      // Unconfirmed email: offer to resend the verification email.
      if (
        (error as { code?: string }).code === "email_not_confirmed" ||
        /not confirmed|confirm your email/i.test(error.message)
      ) {
        setNeedsConfirmation(true);
      }
      setSubmitting(false);
      return;
    }

    // 1) A known invitation token wins: finish accepting it before
    //    landing anywhere, or the profile never gets its org/role.
    //    Re-read localStorage here too, in case state has not caught up.
    let tokenNow = effectiveInviteToken;
    if (!tokenNow) {
      try { tokenNow = window.localStorage.getItem("ivibez_invite_token")?.trim() || undefined; }
      catch { /* ignore */ }
    }
    if (tokenNow) {
      // Claim pre-account records before the invite redirect — this
      // path used to skip claim until a second, token-less login.
      try {
        const accessToken = signInData?.session?.access_token;
        if (accessToken) {
          await fetch("/api/access/claim", {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
            body: JSON.stringify({}),
          });
        }
      } catch { /* best-effort */ }
      router.replace(`/invite/accept?token=${encodeURIComponent(tokenNow)}`);
      return;
    }
    if (defaultReturnTo?.startsWith("/invite/accept")) {
      router.replace(safeRelativePathOr(defaultReturnTo, "/dashboard"));
      return;
    }

    const safeLanding = (value: unknown): string | null =>
      safeRelativePath(value);
    const landingForRole = (role: unknown): string =>
      role === "client" ? "/client"
      : role === "vendor" || role === "contractor" ? "/contractor"
      : "/dashboard";

    // 2) No token in hand: the user may still have a pending invitation
    //    for this email (e.g. token lost during signup/verification).
    //    Ask the server to repair it; any failure falls through silently
    //    to the normal role landing below.
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const accessToken = session?.access_token ?? signInData?.session?.access_token;
      if (accessToken) {
        // Signed-link parity: claim any records shared to this email
        // via /access/<token> links (service requests, contracts,
        // proposals, documents) into the account. Best-effort, like
        // repair-pending below — never block login on it.
        try {
          await fetch("/api/access/claim", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${accessToken}`,
            },
            body: JSON.stringify({}),
          });
        } catch { /* claim is best-effort — never block login */ }
        const res = await fetch("/api/invitations/repair-pending", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({}),
        });
        if (res.ok) {
          const result = await res.json().catch(() => null);
          if (result?.repaired) {
            try { window.localStorage.removeItem("ivibez_invite_token"); } catch { /* ignore */ }
            router.replace(safeLanding(result.landing) ?? landingForRole(result.role));
            return;
          }
        }
      }
    } catch { /* repair is best-effort — never block login */ }

    // 3) Existing behaviour: client/vendor portal, else returnTo/dashboard.
    // Re-validate here even though the server page already did: the
    // prop must never be able to send the browser off-site.
    let landing = safeRelativePathOr(defaultReturnTo, "/dashboard");
    if (defaultReturnTo === "/dashboard" || !defaultReturnTo) {
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle();
        if (profile?.role === "client") landing = "/client";
        else if (profile?.role === "vendor") landing = "/contractor";
      }
    }

    router.replace(safeRelativePathOr(landing, "/dashboard"));
  }

  async function handleResendVerification() {
    const normalized = email.trim().toLowerCase();
    if (!normalized) {
      setError("Enter your email first so we can resend the verification link.");
      return;
    }
    setResending(true);
    setError(null);
    setNotice(null);
    // Logged path first (Email Log); Supabase-direct only as fallback.
    try {
      const res = await fetch("/api/auth/email", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "resend_verification", email: normalized }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data && !data.fallback) {
        setResending(false);
        setNeedsConfirmation(false);
        setNotice("Verification email sent. Check your inbox (and spam folder), then log in.");
        return;
      }
    } catch { /* fall through to Supabase-direct */ }
    const { error } = await supabase.auth.resend({
      type: "signup",
      email: normalized,
      options: {
        emailRedirectTo:
          `${window.location.origin}/auth/verified` +
          (effectiveInviteToken
            ? `?returnTo=${encodeURIComponent(`/invite/accept?token=${encodeURIComponent(effectiveInviteToken)}`)}`
            : ""),
      },
    });
    setResending(false);
    if (error) setError(error.message);
    else {
      setNeedsConfirmation(false);
      setNotice("Verification email sent. Check your inbox (and spam folder), then log in.");
    }
  }

  async function handleForgotPassword() {
    setError(null);
    setNotice(null);

    const normalized = email.trim().toLowerCase();
    if (!normalized) {
      setError("Enter your email first so we can send the reset link.");
      return;
    }

    setResetting(true);

    try {
      const res = await fetch("/api/auth/email", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "reset", email: normalized }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data && !data.fallback) {
        setNotice("Check your email for the password reset link.");
        setResetting(false);
        return;
      }
    } catch { /* fall through to Supabase-direct */ }
    const { error } = await supabase.auth.resetPasswordForEmail(normalized, {
      redirectTo: `${window.location.origin}/auth/reset`,
    });

    if (error) setError(error.message);
    else setNotice("Check your email for the password reset link.");

    setResetting(false);
  }

  return (
    <div className="min-h-screen flex flex-col bg-gray-100 text-gray-900 dark:bg-[#0b1220] dark:text-[#e6edf7]">
      <a href="#main-content" className="skip-link">Skip to main content</a>
      <header className="flex w-full items-center justify-end px-4 pt-4 sm:px-6">
        <ThemeToggle />
      </header>
      <main id="main-content" tabIndex={-1} className="mx-auto flex w-full max-w-[420px] flex-1 items-center px-4 py-10">
      <div className="bg-white w-full p-8 sm:p-12 rounded-2xl shadow-xl dark:bg-[#111c30]">
        <div className="flex justify-center mb-6">
          {/* Big iVibeZ Solutions logo only — the mini /logo.png wordmark
              duplicated this text at unreadable size, so it is removed. */}
          <Link href="/" aria-label="iVIbeZ Solutions — Back to website" className="flex flex-wrap items-baseline justify-center">
            <span className="text-4xl font-black sm:text-5xl text-green-700 tracking-tight dark:text-green-400">iVibeZ</span>
            <span className="ml-3 text-2xl font-bold text-emerald-700 tracking-tight dark:text-emerald-300">Solutions</span>
          </Link>
        </div>

        <h1 className="text-2xl font-semibold text-center mb-8">Login</h1>

        <form onSubmit={handleLogin}>
          <label htmlFor="login-email" className="mb-1.5 block text-sm font-semibold">
            Email <span aria-hidden="true">*</span><span className="sr-only">(required)</span>
          </label>
          <input
            id="login-email"
            name="email"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full p-3 border border-gray-500 mb-4 rounded-lg"
            placeholder="you@example.com"
            autoComplete="email"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "login-error" : undefined}
          />

          <label htmlFor="login-password" className="mb-1.5 block text-sm font-semibold">
            Password <span aria-hidden="true">*</span><span className="sr-only">(required)</span>
          </label>
          <input
            id="login-password"
            name="password"
            type="password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full p-3 border border-gray-500 mb-4 rounded-lg"
            autoComplete="current-password"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "login-error" : undefined}
          />

          {error && <div id="login-error" role="alert" className="mb-2 text-sm text-red-700">{error}</div>}
          {needsConfirmation && (
            <button
              type="button"
              onClick={handleResendVerification}
              disabled={resending}
              className="mb-3 w-full rounded-xl border border-green-700 py-3 font-semibold text-green-800 transition hover:bg-green-50 disabled:opacity-50"
            >
              {resending ? "Sending verification email..." : "Resend verification email"}
            </button>
          )}
          {notice && <div role="status" className="mb-2 text-sm text-emerald-700">{notice}</div>}

          <button
            type="submit"
            disabled={submitting}
            className="w-full bg-green-700 hover:bg-green-800 text-white py-3 rounded-xl font-semibold transition disabled:opacity-50"
          >
            {submitting ? "Logging in..." : "Login"}
          </button>

          <button
            type="button"
            onClick={handleForgotPassword}
            disabled={resetting}
            className="w-full mt-2 border border-gray-500 py-3 rounded-xl font-semibold hover:bg-gray-50 transition disabled:opacity-50"
          >
            {resetting ? "Sending reset link..." : "Forgot password?"}
          </button>
        </form>

        {/* ✅ Signup link */}
        <p className="text-center text-sm text-gray-600 mt-6">
          Don't have an account?{" "}
          <Link
            href={signupHref}
            className="text-emerald-700 font-semibold hover:underline"
          >
            Sign up
          </Link>
        </p>
        <p className="text-center text-sm text-gray-600 mt-3">
          Need help? Call <a href="tel:+13024687119" className="font-semibold text-emerald-700 underline">302-468-7119</a>{" "}
          or email <a href="mailto:Contact@ivibezsolutions.com" className="font-semibold text-emerald-700 underline">Contact@ivibezsolutions.com</a>
        </p>

      </div>
      </main>
    </div>
  );
}