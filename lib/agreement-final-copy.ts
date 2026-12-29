/* eslint-disable @typescript-eslint/no-explicit-any -- 0022 columns are not in the generated Database types yet. */
// Server-only: file the final fully-signed agreement PDF into the
// contractor portal. Uploads the branded PDF (prime signature +
// contractor countersignature) to the private contractor-documents
// bucket and inserts an approved contractor_documents row
// (doc_type 'agreement', agreement_id set) so the copy shows in the
// contractor portal Documents list with preview/download, and in
// admin document tracking. Idempotent: one final copy per agreement
// (unique index in 0022); re-filing returns the existing copy.
import { agreementPdfAttachment } from "@/lib/agreement-attachment";
import { CONTRACTOR_DOC_BUCKET } from "@/lib/contractor-documents";
import type { AgreementPdfInput } from "@/lib/agreement-pdf";

export function agreementPdfInputFor(
  agreement: any,
  contractor: any,
  overrides: Partial<AgreementPdfInput> = {}
): AgreementPdfInput {
  return {
    title: agreement.title,
    body: agreement.body,
    status: agreement.status,
    sentAt: agreement.sent_at,
    signerName: agreement.signer_name,
    signerEmail: agreement.signer_email,
    signedAt: agreement.signed_at,
    signedIp: agreement.signed_ip,
    primeSignerName: agreement.prime_signer_name,
    primeSignerTitle: agreement.prime_signer_title,
    primeSignedAt: agreement.prime_signed_at,
    contractor: {
      companyName: contractor?.company_name,
      contactName: contractor?.contact_name,
      email: contractor?.email,
      phone: contractor?.phone,
      trade: contractor?.trade,
    },
    ...overrides,
  };
}

export interface FinalCopyResult {
  documentId: string;
  storagePath: string;
  filedAt: string;
  alreadyFiled: boolean;
}

export async function fileFinalAgreementCopy(
  svc: any,
  agreement: any,
  contractor: any
): Promise<FinalCopyResult> {
  // Already filed? Return the existing copy (and heal the agreement
  // row's final_* pointers if they were lost).
  const { data: existing } = await svc
    .from("contractor_documents")
    .select("id,storage_path,created_at")
    .eq("agreement_id", agreement.id)
    .maybeSingle();
  if (existing?.id) {
    const filedAt = agreement.final_filed_at ?? existing.created_at ?? new Date().toISOString();
    if (agreement.final_document_id !== existing.id) {
      await svc
        .from("contractor_agreements")
        .update({
          final_document_id: existing.id,
          final_storage_path: existing.storage_path,
          final_filed_at: filedAt,
          updated_at: new Date().toISOString(),
        })
        .eq("id", agreement.id);
    }
    return {
      documentId: existing.id,
      storagePath: existing.storage_path,
      filedAt,
      alreadyFiled: true,
    };
  }

  const attachment = await agreementPdfAttachment(
    agreementPdfInputFor(agreement, contractor, { status: "signed" })
  );
  if (!attachment) throw new Error("Could not generate the signed agreement PDF.");

  const orgSegment = contractor?.org_id ?? agreement.org_id ?? "no-org";
  const storagePath =
    `${orgSegment}/${agreement.contractor_id}/agreement-${agreement.id}-signed.pdf`;
  const { error: upErr } = await svc.storage
    .from(CONTRACTOR_DOC_BUCKET)
    .upload(storagePath, attachment.content, {
      contentType: "application/pdf",
      upsert: true, // deterministic path: a retry overwrites its own copy
    });
  if (upErr) throw new Error(`Final copy upload failed: ${upErr.message}`);

  const filedAt = new Date().toISOString();
  const { data: doc, error: insErr } = await svc
    .from("contractor_documents")
    .insert({
      org_id: contractor?.org_id ?? agreement.org_id,
      contractor_id: agreement.contractor_id,
      agreement_id: agreement.id,
      doc_type: "agreement",
      title: `${agreement.title} — fully signed${
        contractor?.company_name ? ` (${contractor.company_name})` : ""
      }`.slice(0, 300),
      storage_path: storagePath,
      file_name: attachment.filename,
      mime_type: "application/pdf",
      size_bytes: attachment.content.length,
      status: "received",
      // System-filed executed copy: no admin review step. The 0021
      // guard only forces pending for signed-in non-admins; this runs
      // service-role after both signatures are recorded.
      review_status: "approved",
      reviewed_by: agreement.prime_signed_by ?? null,
      reviewed_at: filedAt,
      review_note: "Final fully-signed copy auto-filed on countersignature.",
      uploaded_by: agreement.prime_signed_by ?? null,
      created_by: agreement.prime_signed_by ?? null,
    })
    .select("id,storage_path,created_at")
    .single();
  if (insErr) {
    // Unique-index race: another request filed it first.
    const { data: raced } = await svc
      .from("contractor_documents")
      .select("id,storage_path,created_at")
      .eq("agreement_id", agreement.id)
      .maybeSingle();
    if (raced?.id) {
      return {
        documentId: raced.id,
        storagePath: raced.storage_path,
        filedAt: raced.created_at ?? filedAt,
        alreadyFiled: true,
      };
    }
    throw new Error(`Final copy record failed: ${insErr.message}`);
  }

  const { error: linkErr } = await svc
    .from("contractor_agreements")
    .update({
      final_document_id: doc.id,
      final_storage_path: storagePath,
      final_filed_at: filedAt,
      updated_at: filedAt,
    })
    .eq("id", agreement.id);
  if (linkErr) throw new Error(`Final copy link failed: ${linkErr.message}`);

  return { documentId: doc.id, storagePath, filedAt, alreadyFiled: false };
}
