// lib/client-agreements/content.ts — browser-safe constants for the
// client MSA/SOW e-sign flow. Template TEXT is editable by an admin
// (client_agreement_templates); branding/formatting is locked in
// lib/client-agreements/pdf.ts. {{variables}} are prefilled from the
// client/company/contract record when an agreement is sent; the sent
// body is a snapshot, so later template edits never rewrite history.

export type ClientAgreementKind = "msa" | "sow";

export const CLIENT_AGREEMENT_KINDS: {
  value: ClientAgreementKind;
  label: string;
}[] = [
  { value: "msa", label: "Master Services Agreement (MSA)" },
  { value: "sow", label: "Statement of Work (SOW)" },
];

export function clientAgreementKindLabel(
  kind: string | null | undefined
): string {
  return (
    CLIENT_AGREEMENT_KINDS.find((k) => k.value === kind)?.label ??
    "Client agreement"
  );
}

export interface ClientAgreementParty {
  companyName?: string | null;
  contactName?: string | null;
  email?: string | null;
  phone?: string | null;
  contractTitle?: string | null;
  contractNumber?: string | null;
}

export const CLIENT_AGREEMENT_VARIABLES = [
  { token: "{{client_company}}", label: "Client company" },
  { token: "{{client_contact}}", label: "Client contact name" },
  { token: "{{client_email}}", label: "Client email" },
  { token: "{{client_phone}}", label: "Client phone" },
  { token: "{{contract_title}}", label: "Contract / engagement title" },
  { token: "{{contract_number}}", label: "Contract number" },
  { token: "{{today}}", label: "Today's date" },
] as const;

export function fillClientAgreementVariables(
  body: string,
  c: ClientAgreementParty
): string {
  const map: Record<string, string> = {
    client_company: c.companyName?.trim() || "[Client company]",
    client_contact: c.contactName?.trim() || "[Client contact]",
    client_email: c.email?.trim() || "[Client email]",
    client_phone: c.phone?.trim() || "[Client phone]",
    contract_title: c.contractTitle?.trim() || "[Contract / engagement]",
    contract_number: c.contractNumber?.trim() || "[Contract number]",
    today: new Date().toLocaleDateString("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
    }),
  };
  return body.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (m, k: string) =>
    map[k.toLowerCase()] ?? m
  );
}

export interface ClientAgreementRow {
  id: string;
  org_id: string | null;
  contract_id: string | null;
  crm_contact_id: string | null;
  client_profile_id: string | null;
  template_id: string | null;
  doc_kind: ClientAgreementKind | string;
  title: string;
  body: string;
  client_company: string | null;
  client_contact: string | null;
  client_email: string | null;
  client_phone: string | null;
  contract_title: string | null;
  contract_number: string | null;
  status: "draft" | "sent" | "signed" | "declined" | "revoked" | string;
  assigned_to: string | null;
  prime_signer_name: string | null;
  prime_signer_title: string | null;
  prime_signer_email: string | null;
  prime_signed_by: string | null;
  prime_signed_at: string | null;
  recipient_email: string | null;
  sent_by: string | null;
  sent_at: string | null;
  signer_name: string | null;
  signer_title: string | null;
  signer_email: string | null;
  signed_at: string | null;
  decline_note: string | null;
  token_expires_at: string | null;
  final_document_id: string | null;
  final_filed_at: string | null;
  created_at: string | null;
  updated_at: string | null;
}

/** Explicit columns — token_hash / IPs are never sent to a browser. */
export const CLIENT_AGREEMENT_COLUMNS =
  "id,org_id,contract_id,crm_contact_id,client_profile_id,template_id," +
  "doc_kind,title,body,client_company,client_contact,client_email," +
  "client_phone,contract_title,contract_number,status,assigned_to," +
  "prime_signer_name,prime_signer_title,prime_signer_email,prime_signed_by," +
  "prime_signed_at,recipient_email,sent_by,sent_at,signer_name,signer_title," +
  "signer_email,signed_at,decline_note,token_expires_at,final_document_id," +
  "final_filed_at,created_at,updated_at";

/**
 * Built-in sample templates. Starting drafts shown in the admin center
 * until the org saves its own edited version. Placeholders in
 * [brackets] are for admin to complete. Templates, not legal advice —
 * have counsel review before relying on them for an engagement. No
 * certifications, past performance, or pricing are claimed here.
 */
export const SAMPLE_CLIENT_AGREEMENTS: Record<
  ClientAgreementKind,
  { title: string; body: string }
> = {
  msa: {
    title: "Master Services Agreement",
    body: `MASTER SERVICES AGREEMENT

This Master Services Agreement ("Agreement") is between iVIbeZ Solutions LLC ("iVIbeZ", "Provider") and {{client_company}} ("Client"), contact {{client_contact}} ({{client_email}}). It is signed by iVIbeZ Solutions LLC before it is sent to Client and takes effect on the date Client countersigns below (the "Effective Date"). Individual engagements under this Agreement are described in statements of work, quotes, or contract records that reference this Agreement (each, an "Engagement").

1. SERVICES
Provider will perform the services described in each Engagement, which may include facility, janitorial, waste, paper-supply, property, logistics, professional, or related support services at the locations stated in the Engagement. Provider will perform in a professional and workmanlike manner, follow site rules and safety requirements communicated by Client, and promptly notify Client of any issue that may affect performance, safety, or schedule.

2. CLIENT RESPONSIBILITIES
Client will provide timely access to the site and to the information, approvals, and points of contact Provider reasonably needs to perform. Client will notify Provider of site hazards, restricted areas, security or badging requirements, and schedule changes as early as practicable.

3. FEES AND PAYMENT
Fees, invoicing, and payment terms for each Engagement are stated in that Engagement or in Provider's invoice for it. Unless an Engagement states otherwise, undisputed amounts are due within thirty (30) days after the invoice date. Client will notify Provider of any disputed amount in writing within [15] days after the invoice date; undisputed amounts remain due on schedule.

4. CHANGES
Changes to scope, schedule, or fees must be agreed in writing (email from both parties' authorized contacts is sufficient) before the changed work is performed, except for urgent work needed to protect people or property, which Provider may perform and document promptly.

5. CONFIDENTIALITY
Each party will keep the other party's non-public information confidential and use it only to perform or receive the services. This section does not apply to information that is public through no fault of the receiving party, was already known to it, or must be disclosed by law.

6. INSURANCE AND COMPLIANCE
Each party will comply with applicable federal, state, and local laws in performing under this Agreement. Provider will maintain the insurance, if any, stated in the applicable Engagement and will provide certificates on request. Nothing in this Agreement represents that Provider holds a certification, license, or bond beyond what its current documents actually show.

7. LIMITATION OF LIABILITY
To the fullest extent permitted by law, neither party is liable for indirect, incidental, or consequential damages arising under this Agreement, and each party's total liability under an Engagement is limited to the amounts paid or payable for that Engagement, except for amounts arising from a party's gross negligence or willful misconduct.

8. TERM AND TERMINATION
This Agreement begins on the Effective Date and continues until terminated. Either party may terminate this Agreement for convenience on [30] days' written notice, and either party may terminate immediately for material breach that is not cured within [10] days after written notice. Termination does not affect payment obligations for services performed before termination, and Sections 5 and 7 survive termination.

9. GENERAL
This Agreement is governed by the laws of the State of Maryland. It is the entire agreement between the parties regarding its subject matter and may be amended only in writing. If any provision is held unenforceable, the remaining provisions continue in effect. Notices may be sent by email to the addresses the parties use for Engagements. Electronic signatures, including a typed name submitted through Provider's secure signing link or client portal, are binding to the same extent as a handwritten signature.

By typing my full legal name and selecting "Countersign agreement," I agree to the terms above and confirm I am authorized to sign for the Client named above.`,
  },
  sow: {
    title: "Statement of Work",
    body: `STATEMENT OF WORK

This Statement of Work ("SOW") is between iVIbeZ Solutions LLC ("iVIbeZ", "Provider") and {{client_company}} ("Client"), contact {{client_contact}} ({{client_email}}), for the engagement "{{contract_title}}" (contract {{contract_number}}). It is signed by iVIbeZ Solutions LLC before it is sent to Client and takes effect on the date Client countersigns below. If the parties have a Master Services Agreement, this SOW is issued under it; if a term here conflicts with that agreement, this SOW controls for this engagement.

1. SCOPE OF WORK
Provider will perform the following services: [describe services, locations, frequency, and any exclusions]. Work not described here is out of scope until agreed in writing under Section 5.

2. SCHEDULE AND SITE ACCESS
Work is scheduled for [start date / recurring schedule] at [site address or location]. Client will provide site access, parking or loading arrangements, and a point of contact for day-to-day coordination, and will notify Provider of closures, hazards, or restricted areas as early as practicable.

3. DELIVERABLES AND ACCEPTANCE
Provider will provide [deliverables, reports, or completion confirmations]. Client will notify Provider of any material non-conformance within [5] business days after delivery or completion; Provider will correct confirmed non-conformances within a reasonable time.

4. FEES AND PAYMENT
Fees for this SOW are [amount / rate and what it covers, e.g. labor, supplies, disposal]. Unless stated otherwise here, Provider invoices [on completion / monthly] and undisputed amounts are due within thirty (30) days after the invoice date. [State any deposit, pass-through, or expense terms, or delete this sentence.]

5. CHANGES
Changes to scope, schedule, or fees must be agreed in writing (email from both parties' authorized contacts is sufficient) before the changed work is performed, except for urgent work needed to protect people or property, which Provider may perform and document promptly.

6. TERM AND TERMINATION
This SOW begins on the effective date above and ends on [end date / completion of the work], unless terminated earlier under the parties' Master Services Agreement or, if none, by either party on [14] days' written notice. Client will pay for services performed through the termination date.

7. GENERAL
This SOW is governed by the laws of the State of Maryland. It may be amended only in writing. If any provision is held unenforceable, the remaining provisions continue in effect. Notices may be sent by email to the addresses the parties use for this engagement. Electronic signatures, including a typed name submitted through Provider's secure signing link or client portal, are binding to the same extent as a handwritten signature.

By typing my full legal name and selecting "Countersign agreement," I agree to the terms above and confirm I am authorized to sign for the Client named above.`,
  },
};
