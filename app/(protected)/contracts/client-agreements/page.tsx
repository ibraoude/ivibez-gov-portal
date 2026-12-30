"use client";

// Client Agreements (MSA/SOW e-sign): template text editor (content
// only — branding/formatting locked in the PDF), send form where the
// admin signs for iVIbeZ FIRST, and tracking (sent/signed/declined,
// resend/revoke, final-copy filing). Data via /api/client-agreements,
// which enforces the visibility matrix server-side: admin all in org,
// manager assigned only, employee/contractor none. Full-width.

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  supabase, useProfile, input, label, btnPrimary, btnGreen, btnGhost,
  card, PageHeader, Badge, Empty, ErrorNote, fmtDate,
} from "@/app/components/backoffice/shared";
import {
  CLIENT_AGREEMENT_KINDS,
  CLIENT_AGREEMENT_VARIABLES,
  clientAgreementKindLabel,
  fillClientAgreementVariables,
  type ClientAgreementKind,
  type ClientAgreementRow,
} from "@/lib/client-agreements/content";
import { ClientAgreementPreviewModal } from "@/app/components/backoffice/client-agreement-preview-modal";
import type { ClientAgreementPdfInput } from "@/lib/client-agreements/pdf";

interface Template {
  id: string | null;
  doc_kind: string;
  title: string;
  body: string;
  version: number;
  prime_signer_name: string | null;
  prime_signer_title: string | null;
  isSample: boolean;
}
interface ContractOption {
  id: string;
  title: string | null;
  contract_number: string | null;
  status: string | null;
}
interface CrmOption {
  id: string;
  name: string;
  company: string | null;
  email: string | null;
}

async function authHeaders(): Promise<Record<string, string>> {
  const { data: { session } } = await supabase.auth.getSession();
  return session?.access_token
    ? { Authorization: `Bearer ${session.access_token}` }
    : {};
}

function ClientAgreementsInner() {
  const { profile, loading: profileLoading } = useProfile();
  const searchParams = useSearchParams();
  const highlightId = searchParams.get("agreementId");
  const isAdmin = Boolean(profile?.isAdmin);
  const isManagerOnly = Boolean(profile?.isManagerOnly);

  const [templates, setTemplates] = useState<Template[]>([]);
  const [agreements, setAgreements] = useState<ClientAgreementRow[]>([]);
  const [contracts, setContracts] = useState<ContractOption[]>([]);
  const [crmContacts, setCrmContacts] = useState<CrmOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<ClientAgreementPdfInput | null>(null);

  const [kind, setKind] = useState<ClientAgreementKind>("msa");
  const [tplTitle, setTplTitle] = useState("");
  const [tplBody, setTplBody] = useState("");
  const [contractId, setContractId] = useState("");
  const [crmContactId, setCrmContactId] = useState("");
  const [email, setEmail] = useState("");
  const [company, setCompany] = useState("");
  const [contact, setContact] = useState("");
  const [primeName, setPrimeName] = useState("");
  const [primeTitle, setPrimeTitle] = useState("");
  const [primeAgree, setPrimeAgree] = useState(false);
  const [statusFilter, setStatusFilter] = useState("all");

  const template = useMemo(
    () => templates.find((t) => t.doc_kind === kind) ?? null,
    [templates, kind]
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/client-agreements", {
        headers: await authHeaders(),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error ?? "Could not load client agreements");
      setTemplates(json.templates ?? []);
      setAgreements(json.agreements ?? []);
      if (json.suggestedPrimeSigner?.name)
        setPrimeName((v) => v || json.suggestedPrimeSigner.name);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load client agreements");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!profileLoading && profile) load();
  }, [profileLoading, profile, load]);

  useEffect(() => {
    if (template) {
      setTplTitle(template.title);
      setTplBody(template.body);
      if (template.prime_signer_name)
        setPrimeName((v) => v || template.prime_signer_name || "");
      if (template.prime_signer_title)
        setPrimeTitle((v) => v || template.prime_signer_title || "");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, templates.length]);

  useEffect(() => {
    if (!isAdmin) return;
    (async () => {
      const [c, crm] = await Promise.all([
        supabase
          .from("contracts_visible")
          .select("id,title,contract_number,status")
          .order("created_at", { ascending: false })
          .limit(200),
        supabase
          .from("crm_contacts")
          .select("id,name,company,email")
          .order("name")
          .limit(200),
      ]);
      setContracts((c.data as ContractOption[]) ?? []);
      setCrmContacts((crm.data as CrmOption[]) ?? []);
    })();
  }, [isAdmin]);

  async function call(method: string, body: unknown) {
    const res = await fetch("/api/client-agreements", {
      method,
      headers: { "Content-Type": "application/json", ...(await authHeaders()) },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) throw new Error(json?.error ?? "Request failed");
    return json;
  }

  async function saveTemplate() {
    setBusy(true); setError(""); setNotice("");
    try {
      await call("PUT", {
        docKind: kind, title: tplTitle, body: tplBody,
        primeSignerName: primeName || undefined,
        primeSignerTitle: primeTitle || undefined,
      });
      setNotice(`${clientAgreementKindLabel(kind)} template saved. Agreements already sent keep their snapshot.`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the template");
    } finally { setBusy(false); }
  }

  function previewTemplate() {
    setPreview({
      title: tplTitle || clientAgreementKindLabel(kind),
      body: fillClientAgreementVariables(tplBody, {
        companyName: company || "[Client company]",
        contactName: contact || "[Client contact]",
        email: email || "[Client email]",
      }),
      docKind: kind,
      client: {
        companyName: company || null,
        contactName: contact || null,
        email: email || null,
      },
      status: "draft",
      primeSignerName: primeName || null,
      primeSignerTitle: primeTitle || null,
    });
  }

  async function send() {
    setBusy(true); setError(""); setNotice("");
    try {
      const json = await call("POST", {
        docKind: kind,
        contractId: contractId || undefined,
        crmContactId: crmContactId || undefined,
        email: email.trim() || undefined,
        company: company.trim() || undefined,
        contact: contact.trim() || undefined,
        primeSignerName: primeName.trim(),
        primeSignerTitle: primeTitle.trim() || undefined,
        primeAgree,
      });
      setNotice(
        json.emailStatus === "sent"
          ? "Signed by iVIbeZ and emailed to the client for countersignature."
          : `Agreement created and signed by iVIbeZ, but the email status is "${json.emailStatus}" — check the Email Log, then resend.`
      );
      setPrimeAgree(false);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send the agreement");
    } finally { setBusy(false); }
  }

  async function act(id: string, action: "resend" | "revoke" | "file_final") {
    setBusy(true); setError(""); setNotice("");
    try {
      const json = await call("PATCH", { id, action });
      setNotice(
        action === "resend"
          ? `New signing link emailed (status: ${json.emailStatus}). The old link no longer works.`
          : action === "revoke"
            ? "Signing link revoked."
            : "Final signed copy filed in client documents."
      );
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update the agreement");
    } finally { setBusy(false); }
  }

  function previewAgreement(a: ClientAgreementRow) {
    setPreview({
      title: a.title,
      body: a.body,
      docKind: a.doc_kind,
      client: {
        companyName: a.client_company,
        contactName: a.client_contact,
        email: a.client_email,
        phone: a.client_phone,
        contractTitle: a.contract_title,
        contractNumber: a.contract_number,
      },
      status: a.status,
      signerName: a.signer_name,
      signerTitle: a.signer_title,
      signerEmail: a.signer_email,
      signedAt: a.signed_at,
      primeSignerName: a.prime_signer_name,
      primeSignerTitle: a.prime_signer_title,
      primeSignedAt: a.prime_signed_at,
      sentAt: a.sent_at,
    });
  }

  if (profileLoading || loading)
    return <p className="p-8 text-slate-500">Loading client agreements…</p>;
  if (!profile)
    return <div className="w-full min-w-0"><Empty text="Sign in to manage client agreements." /></div>;
  if (!isAdmin && !isManagerOnly)
    return (
      <div className="w-full min-w-0">
        <PageHeader title="Client agreements" />
        <Empty text="Client MSA/SOW agreements are visible to owners, admins, and the assigned manager only." />
      </div>
    );

  const shown = agreements.filter(
    (a) => statusFilter === "all" || a.status === statusFilter
  );
  const field = `${input} min-h-11`;

  return (
    <div className="w-full min-w-0">
      <PageHeader
        title="Client agreements (MSA / SOW)"
        sub="You sign for iVIbeZ first, then the client countersigns from a secure link — no account needed. The final signed PDF is filed in the client's documents."
      />
      <ErrorNote error={error} />
      {notice && (
        <p role="status" className="mb-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </p>
      )}

      {isAdmin && (
        <div className="grid items-start gap-6 xl:grid-cols-2">
          <section className={card} aria-labelledby="tpl-heading">
            <h2 id="tpl-heading" className="font-bold text-[#0a1f44]">
              Agreement template — text only
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              Branding and formatting are locked in the PDF. Edit the words
              here; variables like {"{{client_company}}"} are prefilled from
              the client/contract when you send.
              {template?.isSample
                ? " Showing the built-in sample until you save your version."
                : ` Saved version ${template?.version ?? ""}.`}
            </p>
            <div className="mt-3 flex flex-wrap gap-2" role="tablist" aria-label="Agreement type">
              {CLIENT_AGREEMENT_KINDS.map((k) => (
                <button
                  key={k.value}
                  type="button"
                  role="tab"
                  aria-selected={kind === k.value}
                  onClick={() => setKind(k.value)}
                  className={`min-h-11 rounded px-4 py-2 text-sm font-semibold ${
                    kind === k.value
                      ? "bg-[#0a1f44] text-white"
                      : "border border-slate-300 bg-white text-[#0a1f44] hover:bg-slate-50"
                  }`}
                >
                  {k.label}
                </button>
              ))}
            </div>
            <label className={label} htmlFor="tpl-title">Title</label>
            <input id="tpl-title" className={field} value={tplTitle}
              onChange={(e) => setTplTitle(e.target.value)} />
            <label className={label} htmlFor="tpl-body">Agreement text</label>
            <textarea id="tpl-body" className={`${input} min-h-64 font-mono text-xs`}
              value={tplBody} onChange={(e) => setTplBody(e.target.value)} />
            <p className="mt-2 text-xs text-slate-500">
              Variables: {CLIENT_AGREEMENT_VARIABLES.map((v) => v.token).join("  ")}
            </p>
            <div className="mt-4 flex flex-wrap gap-3">
              <button type="button" className={`${btnPrimary} min-h-11`}
                disabled={busy} onClick={saveTemplate}>
                Save template
              </button>
              <button type="button" className={`${btnGhost} min-h-11`}
                onClick={previewTemplate}>
                Preview branded PDF
              </button>
            </div>
          </section>

          <section className={card} aria-labelledby="send-heading">
            <h2 id="send-heading" className="font-bold text-[#0a1f44]">
              Send for countersignature
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              Pick a contract or CRM client to prefill company/contact/email,
              or enter the client directly.
            </p>
            <label className={label} htmlFor="send-contract">Contract (optional)</label>
            <select id="send-contract" className={field} value={contractId}
              onChange={(e) => setContractId(e.target.value)}>
              <option value="">No contract — client only</option>
              {contracts.map((c) => (
                <option key={c.id} value={c.id}>
                  {[c.contract_number, c.title, c.status].filter(Boolean).join(" · ")}
                </option>
              ))}
            </select>
            <label className={label} htmlFor="send-crm">CRM client (optional)</label>
            <select id="send-crm" className={field} value={crmContactId}
              onChange={(e) => {
                setCrmContactId(e.target.value);
                const crm = crmContacts.find((x) => x.id === e.target.value);
                if (crm) {
                  if (crm.email) setEmail(crm.email);
                  if (crm.company) setCompany(crm.company);
                  if (crm.name) setContact(crm.name);
                }
              }}>
              <option value="">Select a CRM client…</option>
              {crmContacts.map((c) => (
                <option key={c.id} value={c.id}>
                  {[c.company, c.name, c.email].filter(Boolean).join(" · ")}
                </option>
              ))}
            </select>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className={label} htmlFor="send-company">Client company</label>
                <input id="send-company" className={field} value={company}
                  onChange={(e) => setCompany(e.target.value)} />
              </div>
              <div>
                <label className={label} htmlFor="send-contact">Client contact</label>
                <input id="send-contact" className={field} value={contact}
                  onChange={(e) => setContact(e.target.value)} />
              </div>
            </div>
            <label className={label} htmlFor="send-email">Client email *</label>
            <input id="send-email" type="email" className={field} value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Prefilled from the contract/CRM client when available" />

            <div className="mt-5 rounded border border-emerald-200 bg-emerald-50 p-4">
              <h3 className="text-sm font-bold text-[#0a1f44]">
                Sign for iVIbeZ first *
              </h3>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className={label} htmlFor="prime-name">Your full legal name</label>
                  <input id="prime-name" className={field} value={primeName}
                    autoComplete="name"
                    onChange={(e) => setPrimeName(e.target.value)} />
                </div>
                <div>
                  <label className={label} htmlFor="prime-title">Your title</label>
                  <input id="prime-title" className={field} value={primeTitle}
                    placeholder="e.g. Owner"
                    onChange={(e) => setPrimeTitle(e.target.value)} />
                </div>
              </div>
              <label className="mt-3 flex min-h-11 items-start gap-2 text-sm text-slate-700">
                <input type="checkbox" className="mt-1" checked={primeAgree}
                  onChange={(e) => setPrimeAgree(e.target.checked)} />
                <span>
                  I sign this {clientAgreementKindLabel(kind)} for iVIbeZ
                  Solutions LLC. The client receives it with my signature on
                  it and countersigns from their secure link.
                </span>
              </label>
            </div>
            <button type="button" className={`${btnGreen} mt-4 min-h-11`}
              disabled={busy} onClick={send}>
              {busy ? "Signing & sending…" : "Sign & send to client"}
            </button>
          </section>
        </div>
      )}

      <section className={`${card} mt-6`} aria-labelledby="tracking-heading">
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="tracking-heading" className="mr-auto font-bold text-[#0a1f44]">
            Tracking{isManagerOnly ? " (assigned to you)" : ""}
          </h2>
          <label htmlFor="status-filter" className="sr-only">Filter by status</label>
          <select id="status-filter" className={`${input} min-h-11 w-auto`}
            value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="all">All statuses</option>
            {["sent", "signed", "declined", "revoked", "draft"].map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        </div>
        {shown.length === 0 ? (
          <Empty text="No client agreements yet. Send the first MSA or SOW above." />
        ) : (
          <ul className="mt-4 space-y-3">
            {shown.map((a) => (
              <li
                key={a.id}
                className={`rounded border p-4 ${
                  highlightId === a.id
                    ? "border-emerald-600 bg-emerald-50"
                    : "border-slate-200"
                }`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-[#0a1f44]">{a.title}</span>
                  <Badge text={a.status} />
                  <span className="text-xs uppercase tracking-wide text-slate-500">
                    {a.doc_kind}
                  </span>
                  {a.contract_id && (
                    <Link href={`/contracts/${a.contract_id}`}
                      className="text-sm font-semibold text-emerald-700 underline">
                      Open contract
                    </Link>
                  )}
                </div>
                <p className="mt-1 text-sm text-slate-600">
                  {[a.client_company, a.client_contact, a.recipient_email,
                    a.contract_title].filter(Boolean).join(" · ")}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  {[
                    a.prime_signer_name
                      ? `Signed by iVIbeZ: ${a.prime_signer_name}${a.prime_signed_at ? ` ${fmtDate(a.prime_signed_at)}` : ""}`
                      : null,
                    a.sent_at ? `Sent ${fmtDate(a.sent_at)}` : null,
                    a.signed_at
                      ? `Countersigned by ${a.signer_name ?? "client"} ${fmtDate(a.signed_at)}`
                      : null,
                    a.final_filed_at
                      ? `Final copy filed ${fmtDate(a.final_filed_at)}`
                      : a.status === "signed"
                        ? "Final copy not filed yet"
                        : null,
                    a.decline_note ? `Decline note: ${a.decline_note}` : null,
                  ].filter(Boolean).join(" · ")}
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" className={`${btnGhost} min-h-11`}
                    onClick={() => previewAgreement(a)}>
                    Preview PDF
                  </button>
                  {a.status === "sent" && (
                    <>
                      <button type="button" className={`${btnGhost} min-h-11`}
                        disabled={busy} onClick={() => act(a.id, "resend")}>
                        Resend link
                      </button>
                      <button type="button" className={`${btnGhost} min-h-11`}
                        disabled={busy} onClick={() => act(a.id, "revoke")}>
                        Revoke
                      </button>
                    </>
                  )}
                  {a.status === "signed" && !a.final_filed_at && (
                    <button type="button" className={`${btnGreen} min-h-11`}
                      disabled={busy} onClick={() => act(a.id, "file_final")}>
                      File final copy
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {preview && (
        <ClientAgreementPreviewModal
          input={preview}
          onClose={() => setPreview(null)}
        />
      )}
    </div>
  );
}

export default function ClientAgreementsPage() {
  return (
    <Suspense fallback={<p className="p-8 text-slate-500">Loading…</p>}>
      <ClientAgreementsInner />
    </Suspense>
  );
}
