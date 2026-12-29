import Image from "next/image";
import Link from "next/link";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound() {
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
        <h1 className="text-2xl font-semibold">Page not found</h1>
        <p className="mt-3 text-sm text-gray-600">
          The page you are looking for does not exist or may have moved.
        </p>
        <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:justify-center">
          <Link
            href="/"
            className="inline-flex min-h-11 items-center justify-center rounded-xl bg-green-700 px-5 py-3 font-semibold text-white transition hover:bg-green-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-700 focus-visible:ring-offset-2"
          >
            Go to homepage
          </Link>
          <Link
            href="/login"
            className="inline-flex min-h-11 items-center justify-center rounded-xl border border-gray-500 px-5 py-3 font-semibold transition hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-700 focus-visible:ring-offset-2"
          >
            Log in
          </Link>
        </div>
      </div>
    </main>
  );
}
