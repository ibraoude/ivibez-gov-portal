"use client";

// Public countersign page for the emailed /client-agreement/<token>
// link: read the full MSA/SOW (already signed by iVIbeZ), type full
// legal name + agree checkbox to countersign, or decline with a note.
// No login. The server records name/title/date/IP. Full-width layout.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ClientAgreementPreviewModal } from "@/app/components/backoffice/client-agreement-preview-modal";

interface AgreementView {
  id: string;
  title: string;
  body: string;
  docKind: string;
  status: string;
  clientCompany: string | null;
  clientContact: string | null;
  clientEmail: string | null;
  clientPhone: string | null;
  contractTitle: string | null;
  contractNumber: string | null;
  signerName: string | null;
  signerTitle: string | null;
  signedAt: string | null;
  primeSignerName: string | null;
  primeSignerTitle: string | null;
  primeSignedAt: string | null;
  finalFiledAt: string | null;
  tokenExpiresAt: string | null;
}

export function ClientAgreementSignClient({ token }: { token: string }) {
  const [agreement, setAgreement] = useState<AgreementView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [signerName, setSignerName] = useState("");
  const [signerTitle, setSignerTitle] = useState("");
  const [agree, setAgree] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [declineNote, setDeclineNote] = useState("");
  const [showPreview, setShowPreview] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/client-agreements/sign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, action: "view" }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok)
        throw new Error(
          json?.error ?? "This signing link is invalid or has expired."
        );
      setAgreement(json.agreement);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "This signing link is invalid or has expired."
      );
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    load();
  }, [load]);

  async function submit(action: "sign" | "decline") {
    if (busy) return;
    if (action === "sign") {
      if (signerName.trim().split(/\s+/).length < 2) {
        setError("Type your full legal name (first and last) to sign.");
        return;
      }
      if (!agree) {
        setError("Check the agreement box to confirm you accept the terms.");
        return;
      }
    }
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/client-agreements/sign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          action,
          signerName: signerName.trim(),
          signerTitle: signerTitle.trim() || undefined,
          agree,
          note: declineNote.trim() || undefined,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok)
        throw new Error(json?.error ?? "Something went wrong. Please try again.");
      if (action === "sign") {
        setNotice(
          "Agreement countersigned — thank you. The final fully-signed copy is saved " +
            "to your client documents, and a confirmation email with the PDF attached " +
            "is on its way."
        );
        setAgreement((a) =>
          a
            ? {
                ...a,
                status: "signed",
                signerName: json.signerName,
                signedAt: json.signedAt,
              }
            : a
        );
      } else {
        setNotice(
          "You declined the agreement. iVIbeZ Solutions has been notified and will follow up."
        );
        setAgreement((a) => (a ? { ...a, status: "declined" } : a));
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Something went wrong. Please try again."
      );
    } finally {
      setBusy(false);
    }
  }

  const input =
    "mt-1 block w-full rounded border border-slate-300 px-3 py-2 text-base focus:border-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-200";

  return (
    <main className="min-h-screen w-full bg-slate-50 p-4 sm:p-6">
      <p className="mb-4">
        <Link
          href="/"
          className="inline-flex min-h-11 items-center font-semibold text-emerald-700 underline"
        >
          iVIbeZ Solutions
        </Link>
      </p>
      <div className="w-full rounded-lg border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
        <h1 className="text-xl font-bold text-[#0a1f44]">
          {agreement ? agreement.title : "Client agreement"}
        </h1>
        {agreement?.clientCompany && (
          <p className="mt-1 text-sm text-slate-500">
            For: {agreement.clientCompany}
            {agreement.contractTitle
              ? ` · ${agreement.contractTitle}`
              : ""}
          </p>
        )}

        {loading && (
          <p className="mt-4 text-sm text-slate-500">Loading your agreement…</p>
        )}
        {error && (
          <p
            role="alert"
            className="mt-4 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
          >
            {error}
          </p>
        )}
        {notice && (
          <p
            role="status"
            className="mt-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
          >
            {notice}
          </p>
        )}

        {agreement && (
          <>
            {agreement.primeSignerName && (
              <p className="mt-3 rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
                Signed by <strong>{agreement.primeSignerName}</strong>
                {agreement.primeSignerTitle
                  ? `, ${agreement.primeSignerTitle},`
                  : ""}{" "}
                for iVIbeZ Solutions LLC
                {agreement.primeSignedAt
                  ? ` on ${new Date(agreement.primeSignedAt).toLocaleString("en-US")}`
                  : ""}
                {agreement.status === "sent"
                  ? ". Please review and countersign below."
                  : "."}
              </p>
            )}
            {agreement.status === "signed" && (
              <p className="mt-3 text-sm text-slate-600">
                Countersigned by <strong>{agreement.signerName}</strong>
                {agreement.signedAt
                  ? ` on ${new Date(agreement.signedAt).toLocaleString("en-US")}`
                  : ""}
                . The final fully-signed copy is on file in your client
                documents.
              </p>
            )}
            <button
              type="button"
              onClick={() => setShowPreview(true)}
              className="mt-3 min-h-11 rounded border border-slate-300 px-4 py-2 text-sm font-semibold text-[#0a1f44] hover:bg-slate-50"
            >
              {agreement.status === "signed"
                ? "Preview fully signed PDF"
                : "Preview PDF (signed by iVIbeZ)"}
            </button>
            <pre className="mt-4 max-h-[60vh] overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-4 font-sans text-sm leading-relaxed text-slate-800">
              {agreement.body}
            </pre>

            {agreement.status === "sent" && !notice && (
              <div className="mt-5 border-t pt-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="signer-name"
                      className="block text-sm font-semibold text-[#0a1f44]"
                    >
                      Type your full legal name to countersign *
                    </label>
                    <input
                      id="signer-name"
                      className={input}
                      autoComplete="name"
                      placeholder="First and last name"
                      value={signerName}
                      onChange={(e) => setSignerName(e.target.value)}
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="signer-title"
                      className="block text-sm font-semibold text-[#0a1f44]"
                    >
                      Your title (optional)
                    </label>
                    <input
                      id="signer-title"
                      className={input}
                      autoComplete="organization-title"
                      placeholder="e.g. Owner, Facilities Manager"
                      value={signerTitle}
                      onChange={(e) => setSignerTitle(e.target.value)}
                    />
                  </div>
                </div>
                <label className="mt-3 flex min-h-11 items-start gap-2 text-sm text-slate-700">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={agree}
                    onChange={(e) => setAgree(e.target.checked)}
                  />
                  <span>
                    I agree to the terms above and confirm I am authorized to
                    sign for the client named above. My typed name, the
                    date/time and my IP address will be recorded as my
                    electronic signature.
                  </span>
                </label>
                <div className="mt-4 flex flex-wrap gap-3">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => submit("sign")}
                    className="min-h-11 rounded bg-emerald-700 px-5 py-2 font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
                  >
                    {busy ? "Countersigning…" : "Countersign agreement"}
                  </button>
                  {!declining && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setDeclining(true)}
                      className="min-h-11 rounded border border-slate-300 px-5 py-2 font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Decline
                    </button>
                  )}
                </div>
                {declining && (
                  <div className="mt-4 rounded border border-slate-200 p-3">
                    <label
                      htmlFor="decline-note"
                      className="block text-sm font-semibold text-[#0a1f44]"
                    >
                      Reason (optional)
                    </label>
                    <textarea
                      id="decline-note"
                      className={input}
                      rows={3}
                      value={declineNote}
                      placeholder="Tell us what needs to change"
                      onChange={(e) => setDeclineNote(e.target.value)}
                    />
                    <div className="mt-3 flex flex-wrap gap-3">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => submit("decline")}
                        className="min-h-11 rounded bg-red-700 px-5 py-2 font-semibold text-white hover:bg-red-800 disabled:opacity-60"
                      >
                        {busy ? "Sending…" : "Confirm decline"}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setDeclining(false)}
                        className="min-h-11 rounded border border-slate-300 px-5 py-2 font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        Back
                      </button>
                    </div>
                  </div>
                )}
                <p className="mt-4 text-xs text-slate-500">
                  Questions? Contact iVIbeZ Solutions at{" "}
                  <a
                    className="font-semibold text-emerald-700 underline"
                    href="mailto:Contact@ivibezsolutions.com"
                  >
                    Contact@ivibezsolutions.com
                  </a>{" "}
                  or 302-468-7119.
                </p>
              </div>
            )}
          </>
        )}
      </div>
      {showPreview && agreement && (
        <ClientAgreementPreviewModal
          input={{
            title: agreement.title,
            body: agreement.body,
            docKind: agreement.docKind,
            client: {
              companyName: agreement.clientCompany,
              contactName: agreement.clientContact,
              email: agreement.clientEmail,
              phone: agreement.clientPhone,
              contractTitle: agreement.contractTitle,
              contractNumber: agreement.contractNumber,
            },
            status: agreement.status,
            signerName: agreement.signerName,
            signerTitle: agreement.signerTitle,
            signedAt: agreement.signedAt,
            primeSignerName: agreement.primeSignerName,
            primeSignerTitle: agreement.primeSignerTitle,
            primeSignedAt: agreement.primeSignedAt,
          }}
          onClose={() => setShowPreview(false)}
        />
      )}
    </main>
  );
}
