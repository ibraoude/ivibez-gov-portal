// lib/contractor-documents.ts — shared (browser-safe) constants for
// contractor document uploads + the subcontractor agreement e-sign flow
// (migration 0021). No secrets, no server imports.

export const CONTRACTOR_DOC_BUCKET = "contractor-documents";
export const CONTRACTOR_DOC_MAX_BYTES = 10 * 1024 * 1024; // 10 MB
export const CONTRACTOR_DOC_ACCEPT =
  ".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,application/pdf,image/jpeg,image/png,image/webp";

export const CONTRACTOR_DOC_TYPES = [
  { value: "w9", label: "W-9 (tax form)" },
  { value: "insurance", label: "Insurance certificate" },
  { value: "license", label: "License" },
  { value: "agreement", label: "Signed agreement" },
  { value: "cert", label: "Certification" },
  { value: "other", label: "Other document" },
] as const;

export type ContractorDocType = (typeof CONTRACTOR_DOC_TYPES)[number]["value"];

export function contractorDocTypeLabel(value: string | null | undefined): string {
  return (
    CONTRACTOR_DOC_TYPES.find((t) => t.value === value)?.label ??
    (value ? value.replaceAll("_", " ") : "Document")
  );
}

/** Official blank IRS Form W-9 (fillable PDF) — contractors fill + sign
 *  it themselves, then upload the completed copy here. iVIbeZ never
 *  fills in a contractor's TIN for them. */
export const IRS_W9_URL = "https://www.irs.gov/pub/irs-pdf/fw9.pdf";
export const IRS_W9_INFO_URL = "https://www.irs.gov/forms-pubs/about-form-w-9";

export interface ContractorDocumentRow {
  id: string;
  org_id: string | null;
  contractor_id: string;
  doc_type: string;
  title: string;
  expiry_date: string | null;
  file_url: string | null;
  storage_path: string | null;
  file_name: string | null;
  mime_type: string | null;
  size_bytes: number | null;
  status: string;
  review_status: "pending" | "approved" | "rejected" | string;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  uploaded_by: string | null;
  /** Set on the auto-filed final signed agreement copy (0022). */
  agreement_id: string | null;
  created_by: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export const CONTRACTOR_DOCUMENT_COLUMNS =
  "id,org_id,contractor_id,doc_type,title,expiry_date,file_url,storage_path," +
  "file_name,mime_type,size_bytes,status,review_status,reviewed_by,reviewed_at," +
  "review_note,uploaded_by,agreement_id,created_by,created_at,updated_at";

export interface ContractorAgreementRow {
  id: string;
  org_id: string | null;
  contractor_id: string;
  template_id: string | null;
  title: string;
  body: string;
  status: "sent" | "signed" | "declined" | "revoked" | string;
  recipient_email: string | null;
  sent_by: string | null;
  sent_at: string | null;
  signer_name: string | null;
  signer_email: string | null;
  signed_at: string | null;
  signed_ip: string | null;
  decline_note: string | null;
  /** Prime (iVIbeZ) signature — stamped before the agreement is sent. */
  prime_signer_name: string | null;
  prime_signer_title: string | null;
  prime_signer_email: string | null;
  prime_signed_by: string | null;
  prime_signed_at: string | null;
  prime_signed_ip: string | null;
  /** Final fully-signed PDF filed in the contractor portal. */
  final_document_id: string | null;
  final_storage_path: string | null;
  final_filed_at: string | null;
  token_expires_at: string | null;
  created_at: string | null;
  updated_at: string | null;
}

/** Explicit columns — token_hash is deliberately never sent to a browser. */
export const CONTRACTOR_AGREEMENT_COLUMNS =
  "id,org_id,contractor_id,template_id,title,body,status,recipient_email," +
  "sent_by,sent_at,signer_name,signer_email,signed_at,signed_ip,decline_note," +
  "prime_signer_name,prime_signer_title,prime_signer_email,prime_signed_by," +
  "prime_signed_at,prime_signed_ip,final_document_id,final_storage_path," +
  "final_filed_at,token_expires_at,created_at,updated_at";

/** Expiry state for badges: expired / within 30 days / ok / none. */
export function docExpiryState(
  date: string | null | undefined
): "expired" | "soon" | "ok" | "none" {
  if (!date) return "none";
  const t = new Date(`${date.slice(0, 10)}T12:00:00`).getTime();
  if (Number.isNaN(t)) return "none";
  if (t < Date.now()) return "expired";
  if (t < Date.now() + 30 * 864e5) return "soon";
  return "ok";
}

export function formatBytes(n: number | null | undefined): string {
  if (n == null || Number.isNaN(n)) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Built-in sample subcontractor agreement. This is the starting draft
 * shown in the admin center until the org saves its own edited version
 * (contractor_agreement_templates). Placeholders in [brackets] are for
 * admin to complete. It is a template, not legal advice — have counsel
 * review before relying on it for a specific engagement.
 */
export const SAMPLE_AGREEMENT_TITLE = "Subcontractor Agreement";
export const SAMPLE_AGREEMENT_BODY = `SUBCONTRACTOR AGREEMENT

This Subcontractor Agreement ("Agreement") is between iVIbeZ Solutions LLC ("iVIbeZ", "Prime Contractor") and {{contractor_company}} ("Subcontractor"), contact {{contractor_contact}} ({{contractor_email}}), signed by iVIbeZ Solutions LLC before it is sent to Subcontractor, and effective on the date Subcontractor countersigns below.

1. SERVICES
Subcontractor will perform the services described in each written work order, assignment, or task order issued by iVIbeZ (each, an "Assignment"), which may include facility, janitorial, waste, property, logistics, or related support services at the locations stated in the Assignment. Subcontractor will perform in a professional and workmanlike manner, follow site rules and safety requirements, and complete each Assignment on schedule. Subcontractor will promptly notify iVIbeZ of any issue that may affect performance, safety, or the client.

2. INDEPENDENT CONTRACTOR
Subcontractor is an independent contractor, not an employee, partner, or agent of iVIbeZ. Subcontractor controls the manner and means of performing the work, is responsible for its own taxes, insurance, licenses, tools, and personnel, and may perform services for others except where doing so conflicts with an Assignment or Section 7. Nothing in this Agreement creates an employment relationship.

3. COMPENSATION AND INVOICING
iVIbeZ will pay the amount stated in each Assignment. Subcontractor will submit any required invoice, completion confirmation, and supporting records promptly after completing an Assignment. Unless an Assignment states otherwise, undisputed amounts are paid within thirty (30) days after iVIbeZ receives a correct invoice and confirmation of satisfactory completion. Subcontractor is responsible for all taxes on amounts paid under this Agreement. iVIbeZ may withhold payment for incomplete or unsatisfactory work until corrected.

4. REQUIRED DOCUMENTS
Before starting work, and upon renewal or request, Subcontractor will provide: (a) a completed and signed IRS Form W-9; (b) a certificate of insurance showing the coverage required by iVIbeZ or the Assignment, which may include commercial general liability and, where applicable, workers' compensation and commercial auto coverage; and (c) copies of any licenses or certifications required for the work. Subcontractor will keep required insurance and licenses in force while performing services and will notify iVIbeZ immediately of any lapse, cancellation, or material change.

5. COMPLIANCE AND SAFETY
Subcontractor will comply with all applicable federal, state, and local laws and regulations, client site rules, and safety requirements, including OSHA requirements applicable to its work. Where an Assignment supports a government contract, Subcontractor will comply with the flow-down requirements identified in the Assignment. Subcontractor will not represent that it is certified, licensed, insured, or bonded beyond what its current documents actually show.

6. PERSONNEL AND SUBCONTRACTING
Subcontractor is responsible for its employees, helpers, and any approved lower-tier subcontractors, and for ensuring they are qualified and, where required, background-checked or badged for site access. Subcontractor will not assign this Agreement or subcontract an Assignment, in whole or in part, without iVIbeZ's prior written consent.

7. CONFIDENTIALITY AND CLIENT RELATIONSHIP
Subcontractor will keep confidential all non-public information received from iVIbeZ or its clients, including client identities, site access information, pricing, and contract terms, and will use it only to perform Assignments. During the term of this Agreement and for [12] months after the last Assignment, Subcontractor will not solicit or accept work directly from a client or site introduced by iVIbeZ for services of the kind Subcontractor performed under an Assignment, except with iVIbeZ's prior written consent.

8. INDEMNIFICATION
To the fullest extent permitted by law, Subcontractor will indemnify and hold harmless iVIbeZ and its clients from claims, damages, and expenses arising from Subcontractor's negligence, willful misconduct, breach of this Agreement, or failure to comply with applicable law in performing the services.

9. TERM AND TERMINATION
This Agreement begins on the effective date and continues until terminated. Either party may terminate this Agreement for convenience on [14] days' written notice, and iVIbeZ may terminate immediately for cause, including material breach, loss of required insurance or license, or client direction. Termination does not affect payment obligations for satisfactory work completed before termination, or Sections 7 and 8, which survive.

10. GENERAL
This Agreement is governed by the laws of the State of Maryland. It is the entire agreement between the parties regarding subcontracted services and may be amended only in writing. If any provision is held unenforceable, the remaining provisions continue in effect. Notices may be sent by email to the addresses the parties use for Assignments. Electronic signatures, including a typed name submitted through iVIbeZ's contractor portal or secure signing link, are binding to the same extent as a handwritten signature.

By typing my full legal name and selecting "Sign agreement," I agree to the terms above and confirm I am authorized to sign for the Subcontractor named in my contractor record.`;
