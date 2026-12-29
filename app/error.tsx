"use client";

// app/error.tsx — route error boundary (everything under the root
// layout). Branded + accessible: focus moves to the heading, the
// message never shows raw error text (it can contain internals), and
// the digest is shown so support can match it to server logs.
// The error is reported via lib/monitoring.ts captureError.

import { useEffect, useRef } from "react";
import Image from "next/image";
import Link from "next/link";
import { captureError } from "@/lib/monitoring";

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    captureError(error, { route: "app/error", digest: error.digest });
    headingRef.current?.focus();
  }, [error]);

  return (
    <main className="flex min-h-screen items-center justify-center bg-gray-50 px-4 py-10 text-gray-900">
      <div className="w-full max-w-md rounded-2xl bg-white p-8 text-center shadow-xl sm:p-10">
        <Link
          href="/"
          aria-label="iVIbeZ Solutions — Back to website"
          className="mb-6 flex items-center justify-center gap-3 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-700 focus-visible:ring-offset-2"
        >
          <Image src="/logo.png" alt="" width={56} height={56} className="h-14 w-14 object-contain" priority />
          <span className="flex items-baseline">
            <span className="text-4xl font-black tracking-tight text-green-700">iVibeZ</span>
            <span className="ml-2 text-xl font-bold tracking-tight text-emerald-700">Solutions</span>
          </span>
        </Link>
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="text-2xl font-semibold outline-none"
        >
          Something went wrong
        </h1>
        <p className="mt-3 text-sm text-gray-600">
          This page hit an unexpected problem. Your work is saved — try
          again, or come back in a few minutes. If it keeps happening,
          contact{" "}
          <a className="font-semibold text-green-800 underline" href="mailto:Contact@ivibezsolutions.com">
            Contact@ivibezsolutions.com
          </a>{" "}
          or call{" "}
          <a className="font-semibold text-green-800 underline" href="tel:+13024687119">
            302-468-7119
          </a>
          .
        </p>
        {error.digest && (
          <p className="mt-3 text-xs text-gray-500">
            Reference: <span className="font-mono">{error.digest}</span>
          </p>
        )}
        <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:justify-center">
          <button
            type="button"
            onClick={reset}
            className="min-h-11 rounded-xl bg-green-700 px-5 py-3 font-semibold text-white transition hover:bg-green-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-700 focus-visible:ring-offset-2"
          >
            Try again
          </button>
          <Link
            href="/"
            className="inline-flex min-h-11 items-center justify-center rounded-xl border border-gray-500 px-5 py-3 font-semibold transition hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-700 focus-visible:ring-offset-2"
          >
            Go to homepage
          </Link>
        </div>
      </div>
    </main>
  );
}
