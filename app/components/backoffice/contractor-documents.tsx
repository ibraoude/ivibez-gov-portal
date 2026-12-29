"use client";

// Contractor documents panel (migration 0021): upload button for
// W-9 / insurance / license / agreement / certs into private storage,
// preview + download via short-lived signed URLs, expiry tracking, and
// admin approve/reject with a note. Used in three places:
//   * contractor portal (own documents, isAdmin=false)
//   * admin Contractors page + contractor profile (isAdmin=true)
// Uploads/reviews go through /api/contractor-documents so the file, the
// metadata row and the notification emails (Email Log) stay in step.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  supabase, input, btnPrimary, btnGreen, btnGhost, Field,
  Badge, Empty, ErrorNote, fmtDate,
} from "@/app/components/backoffice/shared";
import {
  CONTRACTOR_DOC_ACCEPT,
  CONTRACTOR_DOC_MAX_BYTES,
  CONTRACTOR_DOC_TYPES,
  CONTRACTOR_DOCUMENT_COLUMNS,
  IRS_W9_INFO_URL,
  IRS_W9_URL,
  contractorDocTypeLabel,
  docExpiryState,
  formatBytes,
  type ContractorDocumentRow,
} from "@/lib/contractor-documents";

export interface ContractorDocOwner {
  id: string;
  company_name: string;
  email?: string | null;
  w9_on_file?: boolean;
  agreement_signed?: boolean;
  insurance_expiry?: string | null;
  license_expiry?: string | null;
}

function ExpiryLabel({ date }: { date: string | null }) {
  const state = docExpiryState(date);
  if (state === "none") return <span className="text-slate-500">no expiry</span>;
  return (
    <span className={state === "ok" ? "text-slate-500" : "font-semibold text-red-700"}>
      exp. {fmtDate(date)}
      {state === "expired" ? " (expired)" : state === "soon" ? " (within 30 days)" : ""}
    </span>
  );
}

export function ContractorDocumentsPanel({
  contractor,
  isAdmin,
  onChanged,
}: {
  contractor: ContractorDocOwner;
  isAdmin: boolean;
  onChanged?: () => void;
}) {
  const [docs, setDocs] = useState<ContractorDocumentRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ doc_type: "w9", title: "", expiry_date: "" });
  const [file, setFile] = useState<File | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<{ doc: ContractorDocumentRow; url: string } | null>(null);
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    const { data, error: err } = await supabase
      .from("contractor_documents")
      .select(CONTRACTOR_DOCUMENT_COLUMNS)
      .eq("contractor_id", contractor.id)
      .order("created_at", { ascending: false });
    if (err) {
      setError(
        /review_status|storage_path|schema cache/i.test(err.message)
          ? "Document uploads are not set up yet — run migration 0021_contractor_documents.sql in this Supabase project (ivibez-test first), then reload."
          : err.message
      );
    } else {
      setDocs((data ?? []) as unknown as ContractorDocumentRow[]);
      setError("");
    }
    setLoaded(true);
  }, [contractor.id]);

  useEffect(() => { load(); }, [load]);

  const needsExpiry = form.doc_type === "insurance" || form.doc_type === "license";

  async function upload(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!file) { setError("Choose a file first — tap “Choose file”, then Upload."); return; }
    if (file.size > CONTRACTOR_DOC_MAX_BYTES) {
      setError("That file is larger than 10 MB. Compress it or upload a smaller scan.");
      return;
    }
    if (needsExpiry && !form.expiry_date) {
      setError("Enter the expiry date shown on the document so renewal can be tracked.");
      return;
    }
    setBusy(true); setError(""); setNotice("");
    try {
      const fd = new FormData();
      fd.set("file", file);
      fd.set("contractorId", contractor.id);
      fd.set("docType", form.doc_type);
      if (form.title.trim()) fd.set("title", form.title.trim());
      if (form.expiry_date) fd.set("expiryDate", form.expiry_date);
      const res = await fetch("/api/contractor-documents", { method: "POST", body: fd });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? "Upload failed");
      setNotice(
        isAdmin
          ? `${contractorDocTypeLabel(form.doc_type)} uploaded and approved. The contractor was emailed a confirmation.`
          : `${contractorDocTypeLabel(form.doc_type)} uploaded — pending review. We emailed you a confirmation and will email again when it is approved.`
      );
      setFile(null);
      if (fileRef.current) fileRef.current.value = "";
      setForm({ doc_type: form.doc_type, title: "", expiry_date: "" });
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setBusy(false);
    }
  }

  async function openDoc(doc: ContractorDocumentRow, mode: "preview" | "download") {
    setError("");
    try {
      const res = await fetch(
        `/api/contractor-documents?id=${encodeURIComponent(doc.id)}&mode=${mode}`
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.url) throw new Error(json?.error ?? "Could not open the file");
      if (mode === "download") {
        window.open(json.url, "_blank", "noopener,noreferrer");
      } else {
        setPreview({ doc, url: json.url });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open the file");
    }
  }

  async function review(doc: ContractorDocumentRow, action: "approve" | "reject") {
    if (busy) return;
    const note = (reviewNotes[doc.id] ?? "").trim();
    if (action === "reject" && !note) {
      setError("Add a short reason next to the document before rejecting, so the contractor knows what to fix.");
      return;
    }
    setBusy(true); setError(""); setNotice("");
    try {
      const res = await fetch("/api/contractor-documents", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: doc.id, action, note: note || undefined }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? "Review failed");
      setNotice(
        `Document ${action === "approve" ? "approved" : "rejected"}.` +
          (json?.contractorEmailStatus
            ? ` Contractor email: ${json.contractorEmailStatus} (see Email Log).`
            : " No contractor email on file to notify.")
      );
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Review failed");
    } finally {
      setBusy(false);
    }
  }

  async function remove(doc: ContractorDocumentRow) {
    if (busy) return;
    if (!window.confirm(`Delete "${doc.title}"? The file will be removed.`)) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const res = await fetch(`/api/contractor-documents?id=${encodeURIComponent(doc.id)}`, {
        method: "DELETE",
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? "Delete failed");
      setNotice("Document deleted.");
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed");
    } finally {
      setBusy(false);
    }
  }

  const pending = docs.filter((d) => d.review_status === "pending").length;

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-bold text-[#0a1f44]">Uploaded Documents</h3>
        {pending > 0 && (
          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">
            {pending} pending review
          </span>
        )}
      </div>
      <p className="mt-1 text-sm text-slate-500">
        Every document uploaded in the portal is listed here with its
        status — Preview or Download any file.
      </p>
      <p className="mt-1 text-sm text-slate-500">
        W-9 {contractor.w9_on_file ? "on file ✓" : "not on file ✗"} · Agreement{" "}
        {contractor.agreement_signed ? "signed ✓" : "not signed ✗"} · Insurance exp.{" "}
        {fmtDate(contractor.insurance_expiry ?? null)} · License exp.{" "}
        {fmtDate(contractor.license_expiry ?? null)}
      </p>
      <ErrorNote error={error} />
      {notice && (
        <p role="status" className="mb-3 rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {notice}
        </p>
      )}

      {!isAdmin && (
        <div className="mb-4 rounded border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
          <p className="font-semibold text-[#0a1f44]">What to upload</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            <li>
              <strong>W-9:</strong> download the blank IRS form, fill it in and sign it
              yourself, then upload the completed copy here.{" "}
              <a className="font-semibold text-emerald-700 underline" href={IRS_W9_URL}
                target="_blank" rel="noopener noreferrer">
                Blank IRS Form W-9 (PDF)
              </a>{" "}
              ·{" "}
              <a className="font-semibold text-emerald-700 underline" href={IRS_W9_INFO_URL}
                target="_blank" rel="noopener noreferrer">
                IRS W-9 instructions
              </a>
            </li>
            <li><strong>Insurance:</strong> your certificate of insurance (COI) — enter its expiry date.</li>
            <li><strong>License:</strong> any license required for your trade — enter its expiry date.</li>
            <li>
              <strong>Agreement:</strong> iVIbeZ emails you a secure signing link (no login
              needed), or sign it below in this portal. You do not need to draft it.
            </li>
          </ul>
          <p className="mt-2 text-xs text-slate-500">
            Files are stored privately. Only you and iVIbeZ admin can open them.
          </p>
        </div>
      )}

      {!loaded ? (
        <p className="py-3 text-sm text-slate-500">Loading documents…</p>
      ) : docs.length === 0 ? (
        <Empty text={isAdmin
          ? "No uploaded documents yet. Upload on the contractor's behalf below, or ask them to upload from their portal."
          : "No uploaded documents yet. Add your W-9, insurance and license below."} />
      ) : (
        <ul className="mt-3 space-y-3 text-sm">
          {docs.map((d) => (
            <li key={d.id} className="rounded border border-slate-200 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 break-words font-semibold text-[#0a1f44]">
                  {contractorDocTypeLabel(d.doc_type)}: {d.title}
                </span>
                <Badge text={d.review_status} />
                <span className="ml-auto text-xs"><ExpiryLabel date={d.expiry_date} /></span>
              </div>
              <p className="mt-1 text-xs text-slate-500">
                {[d.file_name, formatBytes(d.size_bytes),
                  d.created_at ? `uploaded ${fmtDate(d.created_at)}` : null,
                  d.reviewed_at ? `reviewed ${fmtDate(d.reviewed_at)}` : null]
                  .filter(Boolean).join(" · ")}
              </p>
              {d.review_status === "rejected" && d.review_note && (
                <p className="mt-1 rounded bg-red-50 px-2 py-1 text-xs text-red-800">
                  Rejected: {d.review_note}
                </p>
              )}
              {d.review_status === "approved" && d.review_note && (
                <p className="mt-1 text-xs text-slate-500">Admin note: {d.review_note}</p>
              )}
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {(d.storage_path || d.file_url) && (
                  <>
                    <button type="button" className={`${btnGhost} min-h-11`}
                      onClick={() => openDoc(d, "preview")}>
                      Preview
                    </button>
                    <button type="button" className={`${btnGhost} min-h-11`}
                      onClick={() => openDoc(d, "download")}>
                      Download
                    </button>
                  </>
                )}
                {(isAdmin || d.review_status === "pending") && (
                  <button type="button" className={`${btnGhost} min-h-11`} disabled={busy}
                    onClick={() => remove(d)}>
                    Delete
                  </button>
                )}
              </div>
              {isAdmin && d.review_status !== "approved" && (
                <div className="mt-2 flex flex-wrap items-end gap-2">
                  <div className="min-w-48 flex-1">
                    <label htmlFor={`review-note-${d.id}`}
                      className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">
                      Review note {d.review_status === "pending" ? "(required to reject)" : ""}
                    </label>
                    <input id={`review-note-${d.id}`} className={input}
                      placeholder="e.g. W-9 unsigned — please sign and re-upload"
                      value={reviewNotes[d.id] ?? ""}
                      onChange={(e) => setReviewNotes({ ...reviewNotes, [d.id]: e.target.value })} />
                  </div>
                  <button type="button" className={`${btnGreen} min-h-11`} disabled={busy}
                    onClick={() => review(d, "approve")}>
                    Approve
                  </button>
                  {d.review_status === "pending" && (
                    <button type="button" className={`${btnGhost} min-h-11`} disabled={busy}
                      onClick={() => review(d, "reject")}>
                      Reject
                    </button>
                  )}
                </div>
              )}
              {isAdmin && d.review_status === "approved" && (
                <div className="mt-2">
                  <button type="button" className={`${btnGhost} min-h-11`} disabled={busy}
                    onClick={() => review(d, "reject")}>
                    Revoke approval
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={upload} className="mt-4 border-t pt-2">
        <p className="text-sm font-semibold text-[#0a1f44]">
          {isAdmin ? "Upload a document for this contractor" : "Upload a document"}
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Document type">
            <select className={input} value={form.doc_type}
              onChange={(e) => setForm({ ...form, doc_type: e.target.value })}>
              {CONTRACTOR_DOC_TYPES.map((t) => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </select>
          </Field>
          <Field label={needsExpiry ? "Expiry date (required)" : "Expiry date (if any)"}>
            <input type="date" className={input} value={form.expiry_date}
              onChange={(e) => setForm({ ...form, expiry_date: e.target.value })} />
          </Field>
        </div>
        <Field label="Title (optional)" hint="Defaults to the document type + file name.">
          <input className={input} maxLength={300} value={form.title}
            placeholder={form.doc_type === "w9" ? "Signed W-9" : ""}
            onChange={(e) => setForm({ ...form, title: e.target.value })} />
        </Field>
        <Field label="File" required
          hint="PDF, JPG, PNG, WEBP or Word — max 10 MB. A clear phone photo of the signed page works.">
          <input ref={fileRef} type="file" className={input} accept={CONTRACTOR_DOC_ACCEPT}
            onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </Field>
        {file && (
          <p className="mt-1 text-xs text-slate-500">
            Selected: {file.name} ({formatBytes(file.size)})
          </p>
        )}
        <button className={`${btnPrimary} mt-4 min-h-11`} type="submit" disabled={busy}>
          {busy ? "Uploading…" : "Upload document"}
        </button>
        {isAdmin && (
          <p className="mt-2 text-xs text-slate-500">
            Admin uploads are approved immediately and the contractor gets a
            confirmation email. Contractor self-uploads arrive as pending review.
          </p>
        )}
      </form>

      {preview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3"
          role="dialog" aria-modal="true"
          aria-label={`Preview ${preview.doc.title}`}
          onClick={() => setPreview(null)}>
          <div className="flex max-h-[92vh] w-full max-w-4xl flex-col rounded-lg bg-white shadow-xl"
            onClick={(e) => e.stopPropagation()}>
            <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
              <span className="min-w-0 break-words font-semibold text-[#0a1f44]">
                {contractorDocTypeLabel(preview.doc.doc_type)}: {preview.doc.title}
              </span>
              <span className="ml-auto flex gap-2">
                <button type="button" className={`${btnGhost} min-h-11`}
                  onClick={() => openDoc(preview.doc, "download")}>
                  Download
                </button>
                <button type="button" className={`${btnPrimary} min-h-11`} autoFocus
                  onClick={() => setPreview(null)}>
                  Close
                </button>
              </span>
            </div>
            <div className="min-h-0 flex-1 overflow-auto bg-slate-100">
              {preview.doc.mime_type?.startsWith("image/") ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={preview.url} alt={`Preview of ${preview.doc.title}`}
                  className="mx-auto max-h-[80vh] w-auto object-contain" />
              ) : preview.doc.mime_type === "application/pdf" || !preview.doc.mime_type ? (
                <iframe src={preview.url} title={`Preview of ${preview.doc.title}`}
                  className="h-[80vh] w-full" />
              ) : (
                <p className="p-6 text-sm text-slate-600">
                  This file type cannot be previewed in the browser.{" "}
                  <button type="button" className="font-semibold text-emerald-700 underline"
                    onClick={() => openDoc(preview.doc, "download")}>
                    Download it instead
                  </button>
                  .
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
