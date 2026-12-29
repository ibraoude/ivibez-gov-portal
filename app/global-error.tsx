"use client";

// app/global-error.tsx — last-resort boundary for errors in the root
// layout itself. It replaces the whole document, so it must render
// its own <html>/<body> and cannot rely on globals.css / Tailwind:
// everything is inline styles. Same rules as app/error.tsx: branded,
// focus to the heading, no raw error text, digest shown for support,
// reported via lib/monitoring.ts captureError.

import { useEffect, useRef } from "react";
import { captureError } from "@/lib/monitoring";

const NAVY = "#0a1f44";
const GREEN = "#15803d"; // white text on this = 4.6:1 (WCAG AA)

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    captureError(error, { route: "app/global-error", digest: error.digest });
    headingRef.current?.focus();
  }, [error]);

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#f2f4f7",
          color: "#1a1a1a",
          fontFamily: "Arial, Helvetica, sans-serif",
          padding: "24px 16px",
          boxSizing: "border-box",
        }}
      >
        <main
          style={{
            width: "100%",
            maxWidth: 448,
            background: "#ffffff",
            borderRadius: 16,
            boxShadow: "0 20px 40px rgba(10,31,68,0.15)",
            padding: "40px 32px",
            textAlign: "center",
            boxSizing: "border-box",
          }}
        >
          {/* Plain <img>: next/image needs the app shell that just failed. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/logo.png"
            alt="iVIbeZ Solutions LLC"
            width={180}
            style={{ maxWidth: 180, width: "100%", height: "auto", margin: "0 auto 16px", display: "block" }}
          />
          <h1
            ref={headingRef}
            tabIndex={-1}
            style={{ margin: "0 0 12px", fontSize: 24, lineHeight: 1.3, color: NAVY, outline: "none" }}
          >
            Something went wrong
          </h1>
          <p style={{ margin: "0 0 8px", fontSize: 14, lineHeight: 1.6, color: "#374151" }}>
            This page hit an unexpected problem. Try again, or come back
            in a few minutes. If it keeps happening, contact{" "}
            <a href="mailto:Contact@ivibezsolutions.com" style={{ color: "#166534", fontWeight: 600 }}>
              Contact@ivibezsolutions.com
            </a>{" "}
            or call{" "}
            <a href="tel:+13024687119" style={{ color: "#166534", fontWeight: 600 }}>
              302-468-7119
            </a>
            .
          </p>
          {error.digest && (
            <p style={{ margin: "8px 0 0", fontSize: 12, color: "#6b7280" }}>
              Reference: <span style={{ fontFamily: "monospace" }}>{error.digest}</span>
            </p>
          )}
          <div
            style={{
              marginTop: 24,
              display: "flex",
              flexWrap: "wrap",
              gap: 12,
              justifyContent: "center",
            }}
          >
            <button
              type="button"
              onClick={reset}
              style={{
                minHeight: 44,
                background: GREEN,
                color: "#ffffff",
                border: "none",
                borderRadius: 12,
                padding: "12px 20px",
                fontSize: 15,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Try again
            </button>
            {/* Plain <a>: full reload, next/link needs the failed shell. */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a
              href="/"
              style={{
                minHeight: 44,
                display: "inline-flex",
                alignItems: "center",
                background: "#ffffff",
                color: "#1a1a1a",
                border: "1px solid #6b7280",
                borderRadius: 12,
                padding: "12px 20px",
                fontSize: 15,
                fontWeight: 600,
                textDecoration: "none",
                boxSizing: "border-box",
              }}
            >
              Go to homepage
            </a>
          </div>
        </main>
      </body>
    </html>
  );
}
