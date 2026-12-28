// app/(public)/login/LoginForm.tsx
"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { createClient } from "@/lib/supabase/client";

export default function LoginForm({
  inviteToken,
  defaultReturnTo,
}: {
  inviteToken?: string;
  defaultReturnTo: string;
}) {
  const router = useRouter();
  const supabase = createClient();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [resetting, setResetting] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [needsConfirmation, setNeedsConfirmation] = useState(false);
  const [resending, setResending] = useState(false);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setNotice(null);
    setNeedsConfirmation(false);

    const normalized = email.trim().toLowerCase();

    const { error } = await supabase.auth.signInWithPassword({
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

    let landing = defaultReturnTo;
    if (!inviteToken && (defaultReturnTo === "/dashboard" || !defaultReturnTo)) {
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle();
        if (profile?.role === "client") landing = "/client";
        else if (profile?.role === "vendor") landing = "/contractor";
      }
    }
    const nextUrl = inviteToken
      ? `/invite/accept?token=${encodeURIComponent(inviteToken)}`
      : landing;

    router.replace(nextUrl);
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
    const { error } = await supabase.auth.resend({
      type: "signup",
      email: normalized,
      options: { emailRedirectTo: `${window.location.origin}/auth/callback` },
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

    const { error } = await supabase.auth.resetPasswordForEmail(normalized, {
      redirectTo: `${window.location.origin}/auth/reset`,
    });

    if (error) setError(error.message);
    else setNotice("Check your email for the password reset link.");

    setResetting(false);
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-100 px-4 py-10 text-gray-900">
      <a href="#main-content" className="skip-link">Skip to main content</a>
      <main id="main-content" tabIndex={-1} className="w-full max-w-[420px]">
      <div className="bg-white w-full p-8 sm:p-12 rounded-2xl shadow-xl">

        <div className="flex justify-center mb-6">
          <Link href="/" aria-label="iVIbeZ Solutions — Back to website" className="flex items-center gap-3">
            <Image src="/logo.png" alt="" width={64} height={64} className="h-16 w-16 object-contain" priority />
            <span className="flex items-baseline">
              <span className="text-5xl font-black text-green-700 tracking-tight">iVibeZ</span>
              <span className="ml-3 text-2xl font-bold text-blue-700 tracking-tight">Solutions</span>
            </span>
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
            href="/signup"
            className="text-blue-600 font-semibold hover:underline"
          >
            Sign up
          </Link>
        </p>
        <p className="text-center text-sm text-gray-600 mt-3">
          Need help? Call <a href="tel:+13024687119" className="font-semibold text-blue-700 underline">302-468-7119</a>{" "}
          or email <a href="mailto:Contact@ivibezsolutions.com" className="font-semibold text-blue-700 underline">Contact@ivibezsolutions.com</a>
        </p>

      </div>
      </main>
    </div>
  );
}