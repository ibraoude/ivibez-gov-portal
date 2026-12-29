"use client";

// In-app invoice preview: PDF rendered in an iframe from a blob URL —
// no download needed. Print + optional Download. HTML detail stays on
// the page behind (InvoiceView); this modal is the document view.

import { useEffect, useRef, useState } from "react";
import {
  type Invoice, createInvoicePdfBlob, downloadInvoicePdf, invoiceLabel,
} from "@/lib/invoices/invoice";
import { btnGhost, btnGreen } from "@/app/components/backoffice/shared";

export function InvoicePreviewModal({
  invoice,
  onClose,
}: {
  invoice: Invoice;
  onClose: () => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    let objectUrl: string | null = null;
    let cancelled = false;
    createInvoicePdfBlob(invoice)
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => { if (!cancelled) setError("The invoice preview could not be generated. Try Download PDF instead."); });
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      cancelled = true;
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoice.id, invoice.updated_at]);

  function print() {
    // Print the PDF frame when the browser allows it; else open print dialog
    // on the blob in a new tab (still no download).
    try {
      frameRef.current?.contentWindow?.focus();
      frameRef.current?.contentWindow?.print();
    } catch {
      if (url) window.open(url, "_blank", "noopener");
    }
  }

  async function download() {
    if (busy) return;
    setBusy(true);
    try { await downloadInvoicePdf(invoice); }
    catch { setError("The PDF could not be generated. Please try again."); }
    finally { setBusy(false); }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-stretch justify-center bg-slate-950/70 p-0 sm:items-center sm:p-4"
      role="presentation"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Invoice ${invoiceLabel(invoice)} preview`}
        className="flex h-full w-full max-w-4xl flex-col overflow-hidden bg-white shadow-xl sm:h-[92vh] sm:rounded-xl dark:bg-slate-900"
      >
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-700">
          <h2 className="mr-auto text-base font-bold text-[#0a1f44] dark:text-slate-100">
            Invoice {invoiceLabel(invoice)}
          </h2>
          <button type="button" className={btnGhost} onClick={print} disabled={!url}>
            Print
          </button>
          <button type="button" className={btnGhost} onClick={download} disabled={busy}>
            {busy ? "Preparing…" : "Download PDF"}
          </button>
          <button
            type="button"
            ref={closeRef}
            className={btnGreen}
            onClick={onClose}
            aria-label="Close invoice preview"
          >
            Close
          </button>
        </div>

        {error ? (
          <p role="alert" className="m-4 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}
          </p>
        ) : url ? (
          <iframe
            ref={frameRef}
            src={url}
            title={`Invoice ${invoiceLabel(invoice)} PDF preview`}
            className="min-h-0 w-full flex-1 bg-slate-100"
          />
        ) : (
          <p role="status" className="flex flex-1 items-center justify-center text-sm text-slate-500">
            Preparing preview…
          </p>
        )}
        <p className="border-t border-slate-200 px-4 py-2 text-xs text-slate-500 dark:border-slate-700">
          Preview only — nothing was downloaded. Use Print or Download PDF if you need a copy.
        </p>
      </div>
    </div>
  );
}
