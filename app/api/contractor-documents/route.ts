/* eslint-disable @typescript-eslint/no-explicit-any -- contractor_documents 0021 columns are not in the generated Database types yet. */
// app/api/contractor-documents — contractor document uploads + review
// (migration 0021). Files live in the PRIVATE 'contractor-documents'
// bucket; this route is the only upload/preview path so auth, the
// metadata row and the notification emails stay in step. RLS enforces
// the same matrix for direct queries: platform/org owner-admin, or the
// contractor's own login. Managers/employees/clients: no file access
// (a W-9 carries a TIN).
//
//   POST   multipart { file, contractorId, docType, title?, expiryDate? }
//          -> upload + row (pending) + emails (admin alert + contractor
//             confirmation, both in Email Log)
//   GET    ?id=<docId>&mode=preview|download -> { url } 10-minute
//          signed URL (legacy link-only rows return their file_url)
//   PATCH  { id, action: "approve"|"reject", note?, expiryDate? }
//          admin only -> review + decision email to contractor
//   DELETE ?id=<docId>  admin, or contractor deleting own pending doc
import { NextRequest, NextResponse } from "next/server";
import { authenticateInvoiceCaller, type InvoiceAccess } from "@/lib/invoices/access";
import {
  CONTRACTOR_DOC_BUCKET,
  CONTRACTOR_DOC_MAX_BYTES,
  CONTRACTOR_DOC_TYPES,
  CONTRACTOR_DOCUMENT_COLUMNS,
  contractorDocTypeLabel,
} from "@/lib/contractor-documents";
import {
  contractorDocumentDecisionEmail,
  contractorDocumentReceivedEmail,
  contractorDocumentUploadedAdminEmail,
} from "@/lib/email/templates";
import { ADMIN_EMAIL, sendRenderedEmail } from "@/lib/email/send";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { capString, isUuid, safeFileName } from "@/lib/security/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MIME_BY_EXT: Record<string, string> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

function migrationHint(message: string): string {
  const m = message.toLowerCase();
  if (
    (m.includes("contractor_documents") || m.includes("contractor-documents") ||
      m.includes("review_status") || m.includes("storage_path")) &&
    (m.includes("does not exist") || m.includes("schema cache") ||
      m.includes("could not find") || m.includes("bucket not found"))
  ) {
    return "Contractor documents are not set up yet — run supabase/migrations/0021_contractor_documents.sql in this Supabase project (ivibez-test first, then production), then retry.";
  }
  return message;
}

async function loadContractor(svc: any, id: string) {
  const { data, error } = await svc
    .from("contractors")
    .select("id,org_id,profile_id,company_name,contact_name,email")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(migrationHint(error.message));
  return data ?? null;
}

/** Admin of the contractor's org (or platform), or the contractor login. */
function accessLevel(a: InvoiceAccess, contractor: any): "admin" | "own" | null {
  if (a.isPlatformAdmin) return "admin";
  if (a.isOrgAdmin && contractor.org_id && contractor.org_id === a.organizationId)
    return "admin";
  // Client/staff isolation: "own" is a vendor/contractor login only.
  // A client/member/manager login linked to the roster row by a
  // legacy claim does not gain contractor documents (W-9/TIN).
  if (contractor.profile_id && contractor.profile_id === a.user.id &&
      ["vendor", "contractor"].includes(a.role ?? "")) return "own";
  return null;
}

async function loadDocWithContractor(svc: any, id: string) {
  const { data: doc, error } = await svc
    .from("contractor_documents")
    .select(CONTRACTOR_DOCUMENT_COLUMNS)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(migrationHint(error.message));
  if (!doc) return null;
  const contractor = await loadContractor(svc, doc.contractor_id);
  if (!contractor) return null;
  return { doc, contractor };
}

export async function POST(req: NextRequest) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/contractor-documents", 30))) {
      return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    }
    const auth = await authenticateInvoiceCaller(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;

    const form = await req.formData().catch(() => null);
    const file = form?.get("file");
    const contractorId = String(form?.get("contractorId") ?? "");
    const docType = String(form?.get("docType") ?? "other");
    const title = capString(form?.get("title"), 300);
    const expiryRaw = String(form?.get("expiryDate") ?? "");
    const expiryDate = /^\d{4}-\d{2}-\d{2}$/.test(expiryRaw) ? expiryRaw : null;

    if (!(file instanceof File) || file.size <= 0) {
      return NextResponse.json({ error: "Choose a file to upload." }, { status: 400 });
    }
    if (file.size > CONTRACTOR_DOC_MAX_BYTES) {
      return NextResponse.json(
        { error: "File is larger than 10 MB. Compress it or upload a smaller scan." },
        { status: 400 }
      );
    }
    if (!isUuid(contractorId)) {
      return NextResponse.json({ error: "contractorId is required" }, { status: 400 });
    }
    if (!CONTRACTOR_DOC_TYPES.some((t) => t.value === docType)) {
      return NextResponse.json({ error: "Unknown document type" }, { status: 400 });
    }
    const ext = safeFileName(file.name).split(".").pop()?.toLowerCase() ?? "";
    const mime = MIME_BY_EXT[ext];
    if (!mime) {
      return NextResponse.json(
        { error: "Upload a PDF, JPG, PNG, WEBP, DOC or DOCX file." },
        { status: 400 }
      );
    }
    if ((docType === "insurance" || docType === "license") && !expiryDate) {
      return NextResponse.json(
        { error: "Enter the expiry date shown on the document so we can track renewal." },
        { status: 400 }
      );
    }

    const contractor = await loadContractor(a.svc, contractorId);
    if (!contractor) {
      return NextResponse.json({ error: "Contractor not found" }, { status: 404 });
    }
    const level = accessLevel(a, contractor);
    if (!level) {
      return NextResponse.json(
        { error: "You do not have access to this contractor's documents" },
        { status: 403 }
      );
    }

    const orgSegment = contractor.org_id ?? "no-org";
    const storagePath =
      `${orgSegment}/${contractor.id}/${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${safeFileName(file.name)}`;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const { error: upErr } = await a.svc.storage
      .from(CONTRACTOR_DOC_BUCKET)
      .upload(storagePath, bytes, { contentType: mime, upsert: false });
    if (upErr) {
      return NextResponse.json({ error: migrationHint(upErr.message) }, { status: 500 });
    }

    const docTitle =
      title || `${contractorDocTypeLabel(docType)} — ${file.name}`.slice(0, 300);
    // Admin uploads on a contractor's behalf are pre-reviewed by the act
    // of uploading; contractor self-uploads always start pending (the
    // 0021 guard trigger enforces this for direct writes too).
    const { data: doc, error: insErr } = await a.svc
      .from("contractor_documents")
      .insert({
        org_id: contractor.org_id,
        contractor_id: contractor.id,
        doc_type: docType,
        title: docTitle,
        expiry_date: expiryDate,
        storage_path: storagePath,
        file_name: file.name.slice(0, 300),
        mime_type: mime,
        size_bytes: file.size,
        status: "received",
        review_status: level === "admin" ? "approved" : "pending",
        reviewed_by: level === "admin" ? a.user.id : null,
        reviewed_at: level === "admin" ? new Date().toISOString() : null,
        uploaded_by: a.user.id,
        created_by: a.user.id,
      })
      .select(CONTRACTOR_DOCUMENT_COLUMNS)
      .single();
    if (insErr) {
      await a.svc.storage.from(CONTRACTOR_DOC_BUCKET).remove([storagePath]);
      return NextResponse.json({ error: migrationHint(insErr.message) }, { status: 500 });
    }

    // Notification emails — tracked in Email Log, never contain the file.
    const label = contractorDocTypeLabel(docType);
    let adminEmailStatus: string | null = null;
    let contractorEmailStatus: string | null = null;
    if (level === "own") {
      adminEmailStatus = await sendRenderedEmail({
        to: ADMIN_EMAIL,
        email: contractorDocumentUploadedAdminEmail({
          contractorName: contractor.company_name,
          docTypeLabel: label,
          title: docTitle,
          expiryDate,
          contractorId: contractor.id,
        }),
        template: "contractor_document_uploaded_admin",
        organizationId: contractor.org_id,
        relatedType: "contractor", relatedId: contractor.id,
        recipientProfileId: contractor.profile_id ?? null,
        sentBy: a.user.id,
        sentByEmail: a.user.email ?? null,
      });
    }
    if (contractor.email) {
      contractorEmailStatus = await sendRenderedEmail({
        to: contractor.email,
        email:
          level === "admin"
            ? contractorDocumentDecisionEmail({
                name: contractor.contact_name,
                docTypeLabel: label,
                title: docTitle,
                decision: "approved",
                expiryDate,
              })
            : contractorDocumentReceivedEmail({
                name: contractor.contact_name,
                docTypeLabel: label,
                title: docTitle,
              }),
        template:
          level === "admin"
            ? "contractor_document_decision"
            : "contractor_document_received",
        organizationId: contractor.org_id,
        relatedType: "contractor", relatedId: contractor.id,
        recipientProfileId: contractor.profile_id ?? null,
        sentBy: a.user.id,
        sentByEmail: a.user.email ?? null,
      });
    }

    return NextResponse.json({
      ok: true,
      document: doc,
      adminEmailStatus,
      contractorEmailStatus,
    });
  } catch (e) {
    console.error("[contractor-documents] POST:", e instanceof Error ? e.message : e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Upload failed" },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateInvoiceCaller(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    const id = req.nextUrl.searchParams.get("id") ?? "";
    const mode = req.nextUrl.searchParams.get("mode") === "download" ? "download" : "preview";
    if (!isUuid(id)) {
      return NextResponse.json({ error: "id is required" }, { status: 400 });
    }
    const found = await loadDocWithContractor(a.svc, id);
    if (!found || !accessLevel(a, found.contractor)) {
      return NextResponse.json({ error: "Document not found" }, { status: 404 });
    }
    const { doc } = found;
    if (!doc.storage_path) {
      // Legacy link-only row.
      if (doc.file_url && /^https?:\/\//i.test(doc.file_url)) {
        return NextResponse.json({ ok: true, url: doc.file_url, legacy: true });
      }
      return NextResponse.json(
        { error: "This record has no file attached. Upload the document to preview it here." },
        { status: 404 }
      );
    }
    const { data, error } = await a.svc.storage
      .from(CONTRACTOR_DOC_BUCKET)
      .createSignedUrl(doc.storage_path, 600, {
        download: mode === "download" ? (doc.file_name ?? undefined) : undefined,
      });
    if (error || !data?.signedUrl) {
      return NextResponse.json(
        { error: migrationHint(error?.message ?? "Could not open the file") },
        { status: 500 }
      );
    }
    return NextResponse.json({ ok: true, url: data.signedUrl, mimeType: doc.mime_type });
  } catch (e) {
    console.error("[contractor-documents] GET:", e instanceof Error ? e.message : e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Could not open the file" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  try {
    if (!(await checkRateLimit(req, "PATCH:/api/contractor-documents", 60))) {
      return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    }
    const auth = await authenticateInvoiceCaller(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    const body = await req.json().catch(() => null);
    const id = typeof body?.id === "string" ? body.id : "";
    const action = body?.action;
    const note = capString(body?.note, 1000);
    const expiryRaw = typeof body?.expiryDate === "string" ? body.expiryDate : "";
    const expiryDate = /^\d{4}-\d{2}-\d{2}$/.test(expiryRaw) ? expiryRaw : null;
    if (!isUuid(id) || !["approve", "reject"].includes(action)) {
      return NextResponse.json(
        { error: "id and action (approve or reject) are required" },
        { status: 400 }
      );
    }
    if (action === "reject" && !note) {
      return NextResponse.json(
        { error: "Add a short reason so the contractor knows what to fix." },
        { status: 400 }
      );
    }
    const found = await loadDocWithContractor(a.svc, id);
    if (!found) {
      return NextResponse.json({ error: "Document not found" }, { status: 404 });
    }
    if (accessLevel(a, found.contractor) !== "admin") {
      return NextResponse.json(
        { error: "Only an owner or admin can review contractor documents" },
        { status: 403 }
      );
    }
    const decision = action === "approve" ? "approved" : "rejected";
    const patch: Record<string, unknown> = {
      review_status: decision,
      reviewed_by: a.user.id,
      reviewed_at: new Date().toISOString(),
      review_note: note,
      updated_at: new Date().toISOString(),
    };
    if (expiryDate) patch.expiry_date = expiryDate;
    const { data: doc, error } = await a.svc
      .from("contractor_documents")
      .update(patch)
      .eq("id", id)
      .select(CONTRACTOR_DOCUMENT_COLUMNS)
      .single();
    if (error) {
      return NextResponse.json({ error: migrationHint(error.message) }, { status: 500 });
    }

    let contractorEmailStatus: string | null = null;
    if (found.contractor.email) {
      contractorEmailStatus = await sendRenderedEmail({
        to: found.contractor.email,
        email: contractorDocumentDecisionEmail({
          name: found.contractor.contact_name,
          docTypeLabel: contractorDocTypeLabel(doc.doc_type),
          title: doc.title,
          decision,
          note,
          expiryDate: doc.expiry_date,
        }),
        template: "contractor_document_decision",
        organizationId: found.contractor.org_id,
        relatedType: "contractor", relatedId: found.contractor.id,
        recipientProfileId: found.contractor.profile_id ?? null,
        sentBy: a.user.id,
        sentByEmail: a.user.email ?? null,
      });
    }
    return NextResponse.json({ ok: true, document: doc, contractorEmailStatus });
  } catch (e) {
    console.error("[contractor-documents] PATCH:", e instanceof Error ? e.message : e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Review failed" },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const auth = await authenticateInvoiceCaller(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    const id = req.nextUrl.searchParams.get("id") ?? "";
    if (!isUuid(id)) {
      return NextResponse.json({ error: "id is required" }, { status: 400 });
    }
    const found = await loadDocWithContractor(a.svc, id);
    if (!found) {
      return NextResponse.json({ error: "Document not found" }, { status: 404 });
    }
    const level = accessLevel(a, found.contractor);
    if (!level || (level === "own" && found.doc.review_status !== "pending")) {
      return NextResponse.json(
        { error: "Only an admin can delete a reviewed document" },
        { status: 403 }
      );
    }
    const { error } = await a.svc.from("contractor_documents").delete().eq("id", id);
    if (error) {
      return NextResponse.json({ error: migrationHint(error.message) }, { status: 500 });
    }
    if (found.doc.storage_path) {
      await a.svc.storage.from(CONTRACTOR_DOC_BUCKET).remove([found.doc.storage_path]);
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("[contractor-documents] DELETE:", e instanceof Error ? e.message : e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Delete failed" },
      { status: 500 }
    );
  }
}
