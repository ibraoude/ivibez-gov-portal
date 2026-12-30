// client_documents 0031 columns are not in the generated Database
// types yet; the service client is untyped via authenticateInvoiceCaller.
// GET /api/client-documents/[id]/download — open a client document.
// Contract attachments live in the private `contracts` bucket, so a
// client cannot sign a URL themselves; this route authorizes the
// signed-in caller server-side and redirects to a 1-hour signed URL
// (or the stored http(s) file_url for deliberately shared docs).
// Authorized: platform admin, org owner/admin/manager of the owning
// org (same staff scope as the 0029 RLS select policy), or the
// client the document belongs to (client_id / client_email match)
// ONLY while client_visible is true (0031). Everyone else gets the
// same 404 as a missing document. Contractor logins are never the
// "client" here (0037 isolation), even on a document shared to
// their email.
import { NextRequest, NextResponse } from "next/server";
import { authenticateInvoiceCaller } from "@/lib/invoices/access";
import { isUuid } from "@/lib/security/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function notFound() {
  return NextResponse.json({ error: "Document not found" }, { status: 404 });
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateInvoiceCaller(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    const { id } = await context.params;
    if (!isUuid(id)) return notFound();

    let { data: doc, error } = await a.svc
      .from("client_documents")
      .select("id,org_id,contract_id,client_id,client_email,file_url,client_visible,storage_bucket,storage_path,created_by")
      .eq("id", id)
      .maybeSingle();
    if (error) {
      // Pre-0031: only deliberately shared http(s) documents exist.
      ({ data: doc, error } = await a.svc
        .from("client_documents")
        .select("id,org_id,client_id,client_email,file_url")
        .eq("id", id)
        .maybeSingle());
    }
    if (error || !doc) return notFound();

    let managerAssigned = false;
    if (a.isManager && doc.org_id === a.organizationId) {
      if (doc.created_by === a.user.id) managerAssigned = true;
      else if (doc.contract_id) {
        const { data: c } = await a.svc.from("contracts")
          .select("owner_id").eq("id", doc.contract_id).maybeSingle();
        managerAssigned = c?.owner_id === a.user.id;
      }
    }
    const isStaff =
      a.isPlatformAdmin ||
      (a.isOrgAdmin && doc.org_id === a.organizationId) ||
      managerAssigned;
    const callerEmail = (a.profile?.email ?? a.user.email ?? "")
      .trim()
      .toLowerCase();
    // Own-client access only for client-like roles — an employee/
    // manager/auditor recorded as the document's client must not
    // gain it through the dual-identity clause (mirrors invoices).
    const isClient =
      !a.isContractor &&
      !["member", "vendor", "contractor", "manager", "auditor"].includes(a.role ?? "client") &&
      doc.client_visible === true &&
      (doc.client_id === a.user.id ||
        (Boolean(callerEmail) &&
          typeof doc.client_email === "string" &&
          doc.client_email.trim().toLowerCase() === callerEmail));
    if (!isStaff && !isClient) return notFound();

    // A storage-backed document must belong to a contract this
    // client is actually on — a row alone (however it was created)
    // must never become a signed URL into someone else's files.
    if (!isStaff && doc.storage_path) {
      if (!doc.contract_id) return notFound();
      const { data: contract } = await a.svc
        .from("contracts")
        .select("id,client_id,client_email")
        .eq("id", doc.contract_id)
        .maybeSingle();
      const onContract =
        contract &&
        (contract.client_id === a.user.id ||
          (Boolean(callerEmail) &&
            typeof contract.client_email === "string" &&
            contract.client_email.trim().toLowerCase() === callerEmail));
      if (!onContract) return notFound();
    }

    if (doc.storage_path) {
      const { data: signed, error: signErr } = await a.svc.storage
        .from(doc.storage_bucket || "contracts")
        .createSignedUrl(doc.storage_path, 3600);
      if (signErr || !signed?.signedUrl) return notFound();
      return NextResponse.redirect(signed.signedUrl, 302);
    }
    if (typeof doc.file_url === "string" && /^https?:\/\//i.test(doc.file_url)) {
      return NextResponse.redirect(doc.file_url, 302);
    }
    return notFound();
  } catch (e) {
    console.error("[client-documents] download error:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Failed to open document" }, { status: 500 });
  }
}
