"use client";
// Branded client MSA/SOW PDF preview modal — iframe blob,
// Print/Download/Close. Same pattern as agreement-preview-modal.tsx;
// branding/formatting locked, only template text is editable.
import { useEffect, useRef, useState } from "react";
import {
  clientAgreementPdfFilename,
  createClientAgreementPdfBlob,
  type ClientAgreementPdfInput,
} from "@/lib/client-agreements/pdf";
import { btnGhost, btnGreen } from "@/app/components/backoffice/shared";

export function ClientAgreementPreviewModal({
  input,
  onClose,
}: {
  input: ClientAgreementPdfInput;
  onClose: () => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState("");
  const closeRef = useRef<HTMLButtonElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const key = JSON.stringify(input);

  useEffect(() => {
    let objectUrl: string | null = null;
    let cancelled = false;
    createClientAgreementPdfBlob(JSON.parse(key) as ClientAgreementPdfInput)
      .then((blob) => {
        if (!cancelled) {
          objectUrl = URL.createObjectURL(blob);
          setUrl(objectUrl);
        }
      })
      .catch(() => {
        if (!cancelled)
          setError("The PDF preview could not be generated.");
      });
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      cancelled = true;
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  function print() {
    try {
      frameRef.current?.contentWindow?.focus();
      frameRef.current?.contentWindow?.print();
    } catch {
      if (url) window.open(url, "_blank", "noopener");
    }
  }
  function download() {
    if (!url) return;
    const a = document.createElement("a");
    a.href = url;
    a.download = clientAgreementPdfFilename(
      input.client.companyName,
      input.docKind,
      input.status === "signed"
    );
    a.click();
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-stretch justify-center bg-slate-950/70 sm:items-center sm:p-4"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Client agreement PDF preview"
        className="flex h-full w-full max-w-4xl flex-col overflow-hidden bg-white shadow-xl sm:h-[92vh] sm:rounded-xl dark:bg-slate-900"
      >
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-700">
          <h2 className="mr-auto text-base font-bold text-[#0a1f44] dark:text-slate-100">
            {input.title} — PDF preview
          </h2>
          <button
            type="button"
            className={`${btnGhost} min-h-11`}
            onClick={print}
            disabled={!url}
          >
            Print
          </button>
          <button
            type="button"
            className={`${btnGhost} min-h-11`}
            onClick={download}
            disabled={!url}
          >
            Download PDF
          </button>
          <button
            type="button"
            ref={closeRef}
            className={`${btnGreen} min-h-11`}
            onClick={onClose}
            aria-label="Close agreement preview"
          >
            Close
          </button>
        </div>
        {error ? (
          <p
            role="alert"
            className="m-4 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
          >
            {error}
          </p>
        ) : url ? (
          <iframe
            ref={frameRef}
            src={url}
            title="Client agreement PDF preview"
            className="min-h-0 w-full flex-1 bg-slate-100"
          />
        ) : (
          <p
            role="status"
            className="flex flex-1 items-center justify-center text-sm text-slate-500"
          >
            Preparing preview…
          </p>
        )}
        <p className="border-t border-slate-200 px-4 py-2 text-xs text-slate-500 dark:border-slate-700">
          Branding and formatting are locked — only the agreement text is
          editable.
        </p>
      </div>
    </div>
  );
}
