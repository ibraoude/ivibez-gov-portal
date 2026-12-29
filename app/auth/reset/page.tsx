"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import Link from "next/link";
import ThemeToggle from "@/components/ThemeToggle";

export default function ResetPasswordPage() {
  const supabase = createClient();
  const router = useRouter();

  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const confirmRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function handleUpdate(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setNotice(null);

    // ✅ confirm password check
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      setSubmitting(false);
      confirmRef.current?.focus();
      return;
    }

    const { error } = await supabase.auth.updateUser({ password });

    if (error) {
      setError(error.message);
      setSubmitting(false);
      return;
    }

    setNotice("Password updated. Redirecting to login…");
    setTimeout(() => router.replace("/login"), 1200);
  }

  return (
    <div className="min-h-screen flex flex-col bg-gray-100 text-gray-900 dark:bg-[#0b1220] dark:text-[#e6edf7]">
      <a href="#main-content" className="skip-link">Skip to main content</a>
      <header className="flex w-full items-center justify-end px-4 pt-4 sm:px-6">
        <ThemeToggle />
      </header>
      <main id="main-content" tabIndex={-1} className="mx-auto flex w-full max-w-[420px] flex-1 items-center px-4 py-10">
      <form
        onSubmit={handleUpdate}
        className="bg-white w-full p-8 sm:p-12 rounded-2xl shadow-xl space-y-4 dark:bg-[#111c30]"
      >
        {/* Big iVibeZ Solutions logo only (no mini wordmark image) */}
        <div className="flex justify-center">
          <Link href="/" aria-label="iVIbeZ Solutions — Back to website" className="flex flex-wrap items-baseline justify-center">
            <span className="text-4xl font-black sm:text-5xl tracking-tight text-green-700 dark:text-green-400">iVibeZ</span>
            <span className="ml-3 text-2xl font-bold tracking-tight text-emerald-700 dark:text-emerald-300">Solutions</span>
          </Link>
        </div>

        <h1 className="text-2xl font-semibold text-center">
          Set a new password
        </h1>

        <div>
          <label htmlFor="reset-password" className="mb-1.5 block text-sm font-semibold">
            New password <span aria-hidden="true">*</span><span className="sr-only">(required)</span>
          </label>
          <input
            id="reset-password"
            name="password"
            type="password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full p-3 border border-gray-500 rounded-lg"
            autoComplete="new-password"
            aria-describedby="reset-password-hint"
          />
          <p id="reset-password-hint" className="mt-1 text-sm text-gray-600">Use at least 8 characters.</p>
        </div>

        <div>
          <label htmlFor="reset-confirm" className="mb-1.5 block text-sm font-semibold">
            Confirm password <span aria-hidden="true">*</span><span className="sr-only">(required)</span>
          </label>
          <input
            id="reset-confirm"
            name="confirm_password"
            ref={confirmRef}
            type="password"
            required
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            className="w-full p-3 border border-gray-500 rounded-lg"
            autoComplete="new-password"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "reset-error" : undefined}
          />
        </div>

        {error && <p id="reset-error" role="alert" className="text-sm text-red-700">{error}</p>}
        {notice && <p role="status" className="text-sm text-emerald-700">{notice}</p>}

        <button
          type="submit"
          disabled={submitting}
          className="w-full bg-[#0a1f44] hover:bg-[#12306b] text-white py-3 rounded-xl font-semibold transition disabled:opacity-50"
        >
          {submitting ? "Updating…" : "Update password"}
        </button>
        <p className="text-center text-sm text-gray-600">
          Need help? Call <a href="tel:+13024687119" className="font-semibold text-emerald-700 underline">302-468-7119</a>{" "}
          or email <a href="mailto:Contact@ivibezsolutions.com" className="font-semibold text-emerald-700 underline">Contact@ivibezsolutions.com</a>
        </p>
      </form>
      </main>
    </div>
  );
}