"use client";

import { useState } from "react";

/**
 * Rendered-email preview for the Email Log (adapted from SONED
 * components/EmailPreview.tsx). The HTML body is shown in a
 * sandboxed iframe (sandbox="" — no scripts, no same-origin, so
 * nothing in the email can execute or reach the admin session);
 * a toggle switches to the plain-text version. Stored bodies are
 * secret-scrubbed at log time (invite tokens show as ••••••••).
 */
export function EmailPreview({
  bodyHtml,
  bodyText,
}: {
  bodyHtml: string | null;
  bodyText: string | null;
}) {
  const [view, setView] = useState<"html" | "text">(
    bodyHtml ? "html" : "text"
  );

  if (!bodyHtml && !bodyText) {
    return (
      <p className="text-sm text-slate-600 dark:text-slate-400">
        No stored body for this email, so there is nothing to preview.
      </p>
    );
  }

  const tabClass = (active: boolean) =>
    `inline-flex min-h-11 items-center rounded-full px-4 py-2.5 text-sm font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 ${
      active
        ? "bg-[#0a1f44] text-white"
        : "bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
    }`;

  return (
    <div className="space-y-3">
      <div className="flex gap-2" role="tablist" aria-label="Email format">
        <button
          type="button"
          role="tab"
          aria-selected={view === "html"}
          disabled={!bodyHtml}
          onClick={() => setView("html")}
          className={`${tabClass(view === "html")} disabled:opacity-40`}
        >
          HTML
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === "text"}
          disabled={!bodyText}
          onClick={() => setView("text")}
          className={`${tabClass(view === "text")} disabled:opacity-40`}
        >
          Plain text
        </button>
      </div>
      {view === "html" && bodyHtml ? (
        <iframe
          title="Email preview"
          srcDoc={`<meta name="viewport" content="width=device-width,initial-scale=1"><style>img{max-width:100%;height:auto}table{max-width:100%}</style>${bodyHtml}`}
          sandbox=""
          className="h-[70dvh] w-full rounded-lg border border-slate-300 bg-white"
        />
      ) : (
        <pre className="max-h-[70dvh] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-slate-300 bg-slate-50 p-4 text-sm text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
          {bodyText}
        </pre>
      )}
    </div>
  );
}
