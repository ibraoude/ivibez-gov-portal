"use client";

// Subcontractor agreement UI (migration 0021):
//   * ContractorAgreementAdmin — admin center: editable sample template
//     (built-in sample until saved), sign-first panel (admin signs for
//     iVIbeZ before anything is emailed), send/resend/revoke
//     countersign links, history with prime + contractor signatures
//     and the final-copy filing status. Email status shown after
//     every send; full records in Email Log.
//   * ContractorAgreementPortal — contractor portal: agreements sent to
//     them, read + e-sign inline (typed legal name + date/IP recorded),
//     signed copies stay viewable.

import { useCallback, useEffect, useState } from "react";
import {
  supabase, input, btnPrimary, btnGreen, btnGhost, Field,
  Badge, Empty, ErrorNote, fmtDate,
} from "@/app/components/backoffice/shared";
import {
  CONTRACTOR_AGREEMENT_COLUMNS,
  type ContractorAgreementRow,
} from "@/lib/contractor-documents";
import { AGREEMENT_VARIABLES, type AgreementPdfInput } from "@/lib/agreement-pdf";
import { AgreementPreviewModal } from "@/app/components/backoffice/agreement-preview-modal";

interface TemplateState {
  id: string | null;
  title: string;
  body: string;
  version: number;
  prime_signer_name?: string | null;
  prime_signer_title?: string | null;
  isSample: boolean;
}

/** Open the filed final-copy PDF (private bucket, signed URL). */
async function openFinalCopy(documentId: string, mode: "preview" | "download") {
  const res = await fetch(
    `/api/contractor-documents?id=${encodeURIComponent(documentId)}&mode=${mode}`
  );
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.url) {
    throw new Error(json?.error ?? "Could not open the final signed copy");
  }
  window.open(json.url, "_blank", "noopener,noreferrer");
}

function agreementPreviewInput(
  a: ContractorAgreementRow,
  contractor: { company_name?: string | null; contact_name?: string | null; email?: string | null; phone?: string | null; trade?: string | null }
): AgreementPdfInput {
  return {
    title: a.title, body: a.body, status: a.status,
    contractor: {
      companyName: contractor.company_name, contactName: contractor.contact_name,
      email: contractor.email, phone: contractor.phone, trade: contractor.trade,
    },
    signerName: a.signer_name, signerEmail: a.signer_email,
    signedAt: a.signed_at, signedIp: a.signed_ip, sentAt: a.sent_at,
    primeSignerName: a.prime_signer_name,
    primeSignerTitle: a.prime_signer_title,
    primeSignedAt: a.prime_signed_at,
  };
}

export function ContractorAgreementAdmin({
  contractor,
  onChanged,
}: {
  contractor: { id: string; company_name: string; contact_name?: string | null; email?: string | null; phone?: string | null; trade?: string | null };
  onChanged?: () => void;
}) {
  const [template, setTemplate] = useState<TemplateState | null>(null);
  const [agreements, setAgreements] = useState<ContractorAgreementRow[]>([]);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ title: "", body: "" });
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<AgreementPdfInput | null>(null);
  const [primeName, setPrimeName] = useState("");
  const [primeTitle, setPrimeTitle] = useState("");
  const [primeAgree, setPrimeAgree] = useState(false);
  const party = {
    companyName: contractor.company_name, contactName: contractor.contact_name,
    email: contractor.email, phone: contractor.phone, trade: contractor.trade,
  };

  const load = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/contractor-agreements?contractorId=${encodeURIComponent(contractor.id)}`
      );
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? "Could not load the agreement");
      setTemplate(json.template);
      setAgreements(json.agreements ?? []);
      if (json.suggestedPrimeSigner) {
        setPrimeName((v) => v || json.suggestedPrimeSigner.name || "");
        setPrimeTitle((v) => v || json.suggestedPrimeSigner.title || "");
      }
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the agreement");
    }
  }, [contractor.id]);

  useEffect(() => { load(); }, [load]);

  async function saveTemplate(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const res = await fetch("/api/contractor-agreements", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...draft, primeSignerName: primeName, primeSignerTitle: primeTitle }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? "Could not save the template");
      setTemplate(json.template);
      setEditing(false);
      setNotice(
        `Agreement template saved (version ${json.template.version}). ` +
        "Agreements already sent keep the text they were sent with."
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the template");
    } finally {
      setBusy(false);
    }
  }

  const canPrimeSign =
    primeName.trim().split(/\s+/).filter(Boolean).length >= 2 && primeAgree;

  async function send() {
    if (busy) return;
    if (!canPrimeSign) {
      setError(
        "Sign for iVIbeZ first: type your full legal name and check the signature box, then send."
      );
      return;
    }
    setBusy(true); setError(""); setNotice("");
    try {
      const res = await fetch("/api/contractor-agreements", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contractorId: contractor.id,
          primeSignerName: primeName.trim(),
          primeSignerTitle: primeTitle.trim() || undefined,
          primeAgree: true,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? "Could not send the agreement");
      setPrimeAgree(false);
      setNotice(
        `Signed by you for iVIbeZ and sent to ${contractor.email} for countersignature. ` +
        `Email status: ${json.emailStatus} (tracked in Email Log). The countersign link ` +
        "expires in 30 days; the final fully-signed copy will be filed in their portal."
      );
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send the agreement");
    } finally {
      setBusy(false);
    }
  }

  async function act(agreement: ContractorAgreementRow, action: "resend" | "revoke" | "file_final") {
    if (busy) return;
    if (action === "revoke" &&
        !window.confirm("Revoke this signing link? The contractor will no longer be able to sign it."))
      return;
    setBusy(true); setError(""); setNotice("");
    try {
      const res = await fetch("/api/contractor-agreements", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: agreement.id,
          action,
          ...(action === "resend" && !agreement.prime_signed_at
            ? {
                primeSignerName: primeName.trim(),
                primeSignerTitle: primeTitle.trim() || undefined,
                primeAgree,
              }
            : {}),
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? "Could not update the agreement");
      setNotice(
        action === "resend"
          ? `New countersign link emailed (old link no longer works). Email status: ${json.emailStatus}.`
          : action === "file_final"
            ? "Final fully-signed copy filed in the contractor portal (Documents) and tracked here."
            : "Signing link revoked."
      );
      if (action === "resend") setPrimeAgree(false);
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update the agreement");
    } finally {
      setBusy(false);
    }
  }

  const signed = agreements.find((a) => a.status === "signed");

  return (
    <div>
      <h3 className="font-bold text-[#0a1f44]">Subcontractor agreement</h3>
      <p className="mt-1 text-sm text-slate-500">
        {signed
          ? `Fully signed: ${signed.prime_signer_name ?? "iVIbeZ"} signed for iVIbeZ` +
            `${signed.prime_signed_at ? ` on ${fmtDate(signed.prime_signed_at)}` : ""}, ` +
            `${signed.signer_name} countersigned on ${fmtDate(signed.signed_at)}.` +
            (signed.final_document_id
              ? " Final copy filed in the contractor portal."
              : " Final copy not filed yet — use File final copy below.")
          : "You sign first for iVIbeZ below, then the contractor countersigns from a secure email link. The final fully-signed copy is filed in their portal automatically."}
      </p>
      <ErrorNote error={error} />
      {notice && (
        <p role="status" className="mb-3 rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {notice}
        </p>
      )}

      {template && !editing && (
        <div className="mt-3 rounded border border-slate-200 p-3">
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-semibold text-[#0a1f44]">{template.title}</span>
            <span className="text-xs text-slate-500">
              {template.isSample
                ? "Built-in sample — edit and save to make it yours"
                : `Your saved template · version ${template.version}`}
            </span>
          </p>
          <details className="mt-2">
            <summary className="min-h-11 cursor-pointer content-center text-sm font-semibold text-emerald-700">
              Read the agreement text
            </summary>
            <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-3 font-sans text-sm text-slate-800">
              {template.body}
            </pre>
          </details>
          <div className="mt-3 rounded border border-emerald-200 bg-emerald-50 p-3">
            <p className="text-sm font-bold text-[#0a1f44]">
              Step 1 — Sign for iVIbeZ Solutions LLC
            </p>
            <p className="mt-1 text-xs text-slate-600">
              Your signature, name, title, date and IP are recorded on the
              agreement and shown in the PDF before it is emailed. The
              contractor then countersigns; the final fully-signed copy is
              uploaded to their portal and tracked here.
            </p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <Field label="Your full legal name" required>
                <input className={input} autoComplete="name" value={primeName}
                  placeholder="First and last name"
                  onChange={(e) => setPrimeName(e.target.value)} />
              </Field>
              <Field label="Your title">
                <input className={input} value={primeTitle}
                  placeholder="CEO / Owner"
                  onChange={(e) => setPrimeTitle(e.target.value)} />
              </Field>
            </div>
            <label className="mt-2 flex min-h-11 items-start gap-2 text-sm text-slate-700">
              <input type="checkbox" className="mt-1" checked={primeAgree}
                onChange={(e) => setPrimeAgree(e.target.checked)} />
              <span>
                I sign this agreement for iVIbeZ Solutions LLC (Prime
                Contractor). My typed name, title, the date/time and my IP
                address will be recorded as my electronic signature.
              </span>
            </label>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className={`${btnGreen} min-h-11`}
              disabled={busy || !canPrimeSign || !contractor.email}
              onClick={send}>
              {busy
                ? "Signing & sending…"
                : `Step 2 — Sign & send to ${contractor.company_name} for countersignature`}
            </button>
            <button type="button" className={`${btnGhost} min-h-11`} disabled={busy}
              onClick={() => setPreview({ title: template.title, body: template.body,
                contractor: party, status: "draft",
                primeSignerName: primeName.trim() || null,
                primeSignerTitle: primeTitle.trim() || null,
                primeSignedAt: primeName.trim() ? new Date().toISOString() : null })}>
              Preview PDF
            </button>
            <button type="button" className={`${btnGhost} min-h-11`} disabled={busy}
              onClick={() => {
                setDraft({ title: template.title, body: template.body });
                setEditing(true);
              }}>
              Edit content
            </button>
          </div>
          {!contractor.email && (
            <p className="mt-2 text-xs font-semibold text-red-700">
              Add the contractor&apos;s email address first — the signing link is emailed to them.
            </p>
          )}
          <p className="mt-2 text-xs text-slate-500">
            Sample template only — have your attorney review it before relying on it.
            Branding/formatting is locked in the PDF. Edit content only; company/contact are prefilled automatically.
          </p>
        </div>
      )}

      {editing && (
        <form onSubmit={saveTemplate} className="mt-3 rounded border border-slate-200 p-3">
          <Field label="Agreement title" required>
            <input className={input} maxLength={200} value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
          </Field>
          <p className="mb-2 rounded bg-slate-50 px-3 py-2 text-xs text-slate-600">
            Formatting is locked (logo, navy/green header, footer, page numbers,
            parties box, signature block). Edit the content only. Insert prefilled
            fields:{" "}
            {AGREEMENT_VARIABLES.map((v) => (
              <button key={v.token} type="button"
                className="mr-1 mt-1 rounded border border-slate-300 bg-white px-2 py-1 font-semibold text-[#0a1f44]"
                onClick={() => setDraft({ ...draft, body: `${draft.body} ${v.token}` })}>
                {v.label}
              </button>
            ))}
          </p>
          <Field label="Agreement text" required
            hint="This exact text is snapshotted into each agreement you send, with contractor company/contact prefilled. Editing later never changes agreements already sent or signed.">
            <textarea className={`${input} min-h-96 font-sans`} value={draft.body}
              onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
          </Field>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="submit" className={`${btnPrimary} min-h-11`} disabled={busy}>
              {busy ? "Saving…" : "Save template"}
            </button>
            <button type="button" className={`${btnGhost} min-h-11`} disabled={busy}
              onClick={() => setPreview({ title: draft.title, body: draft.body,
                contractor: party, status: "draft",
                primeSignerName: primeName.trim() || null,
                primeSignerTitle: primeTitle.trim() || null,
                primeSignedAt: primeName.trim() ? new Date().toISOString() : null })}>
              Preview PDF
            </button>
            <button type="button" className={`${btnGhost} min-h-11`} disabled={busy}
              onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {agreements.length > 0 && (
        <ul className="mt-4 space-y-3 text-sm">
          {agreements.map((a) => (
            <li key={a.id} className="rounded border border-slate-200 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-[#0a1f44]">{a.title}</span>
                <Badge text={a.status} />
                <span className="ml-auto text-xs text-slate-500">
                  sent {fmtDate(a.sent_at)}
                  {a.recipient_email ? ` to ${a.recipient_email}` : ""}
                </span>
              </div>
              {a.prime_signer_name ? (
                <p className="mt-1 text-xs text-slate-600">
                  Signed first by <strong>{a.prime_signer_name}</strong>
                  {a.prime_signer_title ? `, ${a.prime_signer_title}` : ""} for
                  iVIbeZ Solutions LLC
                  {a.prime_signed_at
                    ? ` on ${new Date(a.prime_signed_at).toLocaleString("en-US")}`
                    : ""}
                  {a.prime_signed_ip ? ` · IP ${a.prime_signed_ip}` : ""}
                </p>
              ) : (
                <p className="mt-1 text-xs font-semibold text-amber-700">
                  No iVIbeZ signature on this copy (sent before sign-first).
                  Sign in the panel above, then Resend to countersign the
                  prime-signed version.
                </p>
              )}
              {a.status === "signed" && (
                <p className="mt-1 text-xs text-slate-600">
                  Countersigned by <strong>{a.signer_name}</strong>
                  {a.signer_email ? ` (${a.signer_email})` : ""} on{" "}
                  {a.signed_at ? new Date(a.signed_at).toLocaleString("en-US") : "—"}
                  {a.signed_ip ? ` · IP ${a.signed_ip}` : ""}
                </p>
              )}
              {a.status === "signed" && (
                <p className="mt-1 text-xs text-slate-600">
                  {a.final_document_id
                    ? `Final fully-signed copy filed in contractor portal Documents${a.final_filed_at ? ` on ${fmtDate(a.final_filed_at)}` : ""}.`
                    : "Final copy not filed in the portal yet."}
                </p>
              )}
              {a.status === "declined" && a.decline_note && (
                <p className="mt-1 rounded bg-red-50 px-2 py-1 text-xs text-red-800">
                  Declined: {a.decline_note}
                </p>
              )}
              {a.status === "sent" && (
                <p className="mt-1 text-xs text-slate-500">
                  Awaiting countersignature — link expires {fmtDate(a.token_expires_at)}.
                </p>
              )}
              <details className="mt-2">
                <summary className="min-h-11 cursor-pointer content-center text-sm font-semibold text-emerald-700">
                  View agreement as sent
                </summary>
                <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-3 font-sans text-sm text-slate-800">
                  {a.body}
                </pre>
              </details>
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" className={`${btnGhost} min-h-11`} disabled={busy}
                  onClick={() => setPreview(agreementPreviewInput(a, contractor))}>
                  {a.status === "signed" ? "Preview fully signed PDF" : "Preview PDF"}
                </button>
                {a.final_document_id && (
                  <>
                    <button type="button" className={`${btnGhost} min-h-11`} disabled={busy}
                      onClick={() => openFinalCopy(a.final_document_id!, "preview")
                        .catch((e) => setError(e instanceof Error ? e.message : "Could not open the final copy"))}>
                      Open filed final copy
                    </button>
                    <button type="button" className={`${btnGhost} min-h-11`} disabled={busy}
                      onClick={() => openFinalCopy(a.final_document_id!, "download")
                        .catch((e) => setError(e instanceof Error ? e.message : "Could not download the final copy"))}>
                      Download final copy
                    </button>
                  </>
                )}
                {a.status === "signed" && !a.final_document_id && (
                  <button type="button" className={`${btnGreen} min-h-11`} disabled={busy}
                    onClick={() => act(a, "file_final")}>
                    File final copy to contractor portal
                  </button>
                )}
              </div>
              {(a.status === "sent" || a.status === "declined" || a.status === "revoked") && (
                <div className="mt-2 flex flex-wrap gap-2">
                  <button type="button" className={`${btnGhost} min-h-11`} disabled={busy}
                    onClick={() => act(a, "resend")}>
                    Resend countersign link
                  </button>
                  {a.status === "sent" && (
                    <button type="button" className={`${btnGhost} min-h-11`} disabled={busy}
                      onClick={() => act(a, "revoke")}>
                      Revoke link
                    </button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {preview && <AgreementPreviewModal input={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}

export function ContractorAgreementPortal({
  contractorId,
  agreementSigned,
  onChanged,
}: {
  contractorId: string;
  agreementSigned: boolean;
  onChanged?: () => void;
}) {
  const [agreements, setAgreements] = useState<ContractorAgreementRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [signerName, setSignerName] = useState("");
  const [agree, setAgree] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [preview, setPreview] = useState<AgreementPdfInput | null>(null);

  const load = useCallback(async () => {
    const { data, error: err } = await supabase
      .from("contractor_agreements")
      .select(CONTRACTOR_AGREEMENT_COLUMNS)
      .eq("contractor_id", contractorId)
      .order("created_at", { ascending: false });
    if (!err) setAgreements((data ?? []) as unknown as ContractorAgreementRow[]);
    setLoaded(true);
  }, [contractorId]);

  useEffect(() => { load(); }, [load]);

  const pending = agreements.find((a) => a.status === "sent");
  const signed = agreements.find((a) => a.status === "signed");

  async function sign(agreement: ContractorAgreementRow) {
    if (busy) return;
    if (signerName.trim().split(/\s+/).length < 2) {
      setError("Type your full legal name (first and last) to sign.");
      return;
    }
    if (!agree) {
      setError("Check the agreement box to confirm you accept the terms.");
      return;
    }
    setBusy(true); setError(""); setNotice("");
    try {
      const res = await fetch("/api/contractor-agreements/sign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agreementId: agreement.id,
          action: "sign",
          signerName: signerName.trim(),
          agree: true,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? "Signing failed");
      setNotice(
        "Agreement countersigned — thank you. The final fully-signed copy is " +
        "saved below and in your Documents, and a confirmation email with the PDF is on its way."
      );
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Signing failed");
    } finally {
      setBusy(false);
    }
  }

  if (!loaded) return null;
  if (agreements.length === 0 && !agreementSigned) {
    return (
      <div>
        <h3 className="font-bold text-[#0a1f44]">Subcontractor agreement</h3>
        <Empty text="No agreement sent yet. iVIbeZ will email you a secure signing link — you do not need to draft anything. It will also appear here." />
      </div>
    );
  }

  return (
    <div>
      <h3 className="font-bold text-[#0a1f44]">Subcontractor agreement</h3>
      <ErrorNote error={error} />
      {notice && (
        <p role="status" className="mb-3 rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {notice}
        </p>
      )}
      {signed && (
        <p className="mt-1 text-sm text-slate-600">
          Fully signed: <strong>{signed.prime_signer_name ?? "iVIbeZ Solutions LLC"}</strong>
          {signed.prime_signer_title ? `, ${signed.prime_signer_title},` : ""} signed for
          iVIbeZ{signed.prime_signed_at ? ` on ${fmtDate(signed.prime_signed_at)}` : ""};{" "}
          <strong>{signed.signer_name}</strong> countersigned on {fmtDate(signed.signed_at)}.{" "}
          <button type="button" className="font-semibold text-emerald-700 underline"
            onClick={() => setOpenId(openId === signed.id ? null : signed.id)}>
            {openId === signed.id ? "Hide" : "View signed agreement"}
          </button>{" "}
          <button type="button" className="font-semibold text-emerald-700 underline"
            onClick={() => setPreview(agreementPreviewInput(signed, { email: signed.signer_email }))}>
            Preview fully signed PDF
          </button>
          {signed.final_document_id ? (
            <>
              {" "}
              <button type="button" className="font-semibold text-emerald-700 underline"
                onClick={() => openFinalCopy(signed.final_document_id!, "preview")
                  .catch((e) => setError(e instanceof Error ? e.message : "Could not open the final copy"))}>
                Open filed final copy
              </button>{" "}
              <button type="button" className="font-semibold text-emerald-700 underline"
                onClick={() => openFinalCopy(signed.final_document_id!, "download")
                  .catch((e) => setError(e instanceof Error ? e.message : "Could not download the final copy"))}>
                Download final copy
              </button>
              <span className="block text-xs text-slate-500">
                Also saved in your Documents below
                {signed.final_filed_at ? ` (filed ${fmtDate(signed.final_filed_at)})` : ""}.
              </span>
            </>
          ) : (
            <span className="block text-xs text-slate-500">
              Your final copy is being filed to Documents — refresh shortly, or
              use the PDF attached to your confirmation email.
            </span>
          )}
        </p>
      )}
      {signed && openId === signed.id && (
        <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-3 font-sans text-sm text-slate-800">
          {signed.body}
        </pre>
      )}
      {pending && !signed && (
        <div className="mt-3 rounded border border-amber-200 bg-amber-50 p-3">
          <p className="text-sm font-semibold text-[#0a1f44]">
            Action needed: review and countersign your {pending.title}
          </p>
          {pending.prime_signer_name && (
            <p className="mt-1 text-sm text-slate-600">
              Already signed by <strong>{pending.prime_signer_name}</strong>
              {pending.prime_signer_title ? `, ${pending.prime_signer_title},` : ""} for
              iVIbeZ Solutions LLC
              {pending.prime_signed_at ? ` on ${fmtDate(pending.prime_signed_at)}` : ""}.
            </p>
          )}
          <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap rounded bg-white p-3 font-sans text-sm text-slate-800">
            {pending.body}
          </pre>
          <Field label="Type your full legal name to sign" required>
            <input className={input} autoComplete="name" value={signerName}
              placeholder="First and last name"
              onChange={(e) => setSignerName(e.target.value)} />
          </Field>
          <label className="mt-3 flex min-h-11 items-start gap-2 text-sm text-slate-700">
            <input type="checkbox" className="mt-1" checked={agree}
              onChange={(e) => setAgree(e.target.checked)} />
            <span>
              I agree to the terms above and confirm I am authorized to sign.
              My typed name, the date/time and my IP address will be recorded
              as my electronic signature.
            </span>
          </label>
          <button type="button" className={`${btnGhost} mt-3 mr-2 min-h-11`} disabled={busy}
            onClick={() => setPreview(agreementPreviewInput(pending, { email: pending.recipient_email }))}>
            Preview PDF
          </button>
          <button type="button" className={`${btnGreen} mt-3 min-h-11`} disabled={busy}
            onClick={() => sign(pending)}>
            {busy ? "Countersigning…" : "Countersign agreement"}
          </button>
        </div>
      )}
      {preview && <AgreementPreviewModal input={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}
