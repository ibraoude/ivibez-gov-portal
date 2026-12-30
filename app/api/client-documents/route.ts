// POST /api/client-documents — share a document with a client.
// client_documents had readers (signed link, claim, client portal)
// but NO creation path, so document links were unreachable. Creates
// the row linked to contract/request/proposal/invoice + CRM + client,
// then emails a signed /access link (logged, related) and notifies
// the client in-app when they have an account.
// GET ?contractId= — documents for a contract (staff).
import { NextRequest, NextResponse } from "next/server";
import { authenticateInvoiceCaller } from "@/lib/invoices/access";
import { issueAccessLink } from "@/lib/access-links/token";
import { documentSharedEmail } from "@/lib/email/templates";
import { sendRenderedEmail } from "@/lib/email/send";
import { createNotifications, profileIdForEmail } from "@/lib/notifications/create";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { syncContractAttachmentDocuments } from "@/lib/contracts/contract-documents";
import { capString, isEmail, isUuid } from "@/lib/security/validate";
import { emailIsContractor, profileIsContractor } from "@/lib/contractors/isolation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function staff(req: NextRequest) {
  const auth = await authenticateInvoiceCaller(req);
  if ("error" in auth) return auth;
  const a = auth.access;
  if (!a.isPlatformAdmin && !a.isOrgAdmin && !a.isManager) {
    return { error: NextResponse.json(
      { error: "Only an owner, admin or manager can share documents" }, { status: 403 }) };
  }
  return auth;
}

export async function GET(req: NextRequest) {
  const auth = await staff(req);
  if ("error" in auth) return auth.error;
  const a = auth.access;
  const contractId = req.nextUrl.searchParams.get("contractId") ?? "";
  if (!isUuid(contractId)) {
    return NextResponse.json({ error: "contractId required" }, { status: 400 });
  }
  const { data: contract } = await a.svc.from("contracts")
    .select("id,org_id,owner_id").eq("id", contractId).maybeSingle();
  if (!contract || (!a.isPlatformAdmin && contract.org_id !== a.organizationId)
      || (a.isManager && !a.isPlatformAdmin && !a.isOrgAdmin
          && contract.owner_id !== a.user.id)) {
    return NextResponse.json({ error: "Contract not found" }, { status: 404 });
  }
  // Heal attachment rows: any file in the contracts bucket for this
  // contract without a client_documents row gets one, hidden (0031).
  await syncContractAttachmentDocuments(a.svc, contractId, contract.org_id);
  let { data, error } = await a.svc.from("client_documents")
    .select("id,title,doc_type,file_url,client_email,created_at,client_visible,storage_bucket,storage_path")
    .eq("contract_id", contractId)
    .order("created_at", { ascending: false }).limit(100);
  if (error) {
    // Pre-0031 columns absent.
    ({ data, error } = await a.svc.from("client_documents")
      .select("id,title,doc_type,file_url,client_email,created_at")
      .eq("contract_id", contractId)
      .order("created_at", { ascending: false }).limit(100));
  }
  if (error) return NextResponse.json({ documents: [] });
  return NextResponse.json({ documents: data ?? [] });
}

export async function POST(req: NextRequest) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/client-documents", 30))) {
      return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    }
    const auth = await staff(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    const body = await req.json().catch(() => null);
    const title = capString(body?.title, 300);
    const fileUrl = capString(body?.fileUrl, 2000);
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    const contractId = typeof body?.contractId === "string" ? body.contractId : null;
    if (!title || !fileUrl || !/^https?:\/\//i.test(fileUrl) || !isEmail(email)) {
      return NextResponse.json(
        { error: "title, an http(s) fileUrl and a valid client email are required" },
        { status: 400 });
    }
    let orgId = a.organizationId;
    let crmContactId: string | null = null;
    let clientId: string | null = null;
    if (contractId) {
      if (!isUuid(contractId)) {
        return NextResponse.json({ error: "contractId must be a UUID" }, { status: 400 });
      }
      const { data: contract } = await a.svc.from("contracts")
        .select("id,org_id,client_id,source_crm_contact_id,owner_id,vendor_id")
        .eq("id", contractId).maybeSingle();
      if (!contract || (!a.isPlatformAdmin && contract.org_id !== a.organizationId)
          || (a.isManager && !a.isPlatformAdmin && !a.isOrgAdmin
              && contract.owner_id !== a.user.id)) {
        return NextResponse.json({ error: "Contract not found" }, { status: 404 });
      }
      orgId = contract.org_id;
      clientId = contract.client_id ?? null;
      crmContactId = contract.source_crm_contact_id ?? null;
      try {
        const { data } = await a.svc.from("contracts")
          .select("crm_contact_id").eq("id", contractId).maybeSingle();
        crmContactId = data?.crm_contact_id ?? crmContactId;
      } catch { /* pre-0029 */ }
    }
    if (!orgId) {
      return NextResponse.json({ error: "No organization on your account" }, { status: 400 });
    }
    // Contractor isolation (0037): client documents are never shared
    // to a contractor email/login.
    if (await emailIsContractor(a.svc, email)) {
      return NextResponse.json(
        { error: "That email belongs to a contractor. Client documents are not shared to contractor logins." },
        { status: 403 });
    }
    // 0034: never share a client link to the caller's own email.
    const callerEmail = (a.profile?.email ?? a.user.email ?? "").trim().toLowerCase();
    if (email === callerEmail) {
      return NextResponse.json(
        { error: "Documents are shared to the client, not to your own email" },
        { status: 403 });
    }
    if (!crmContactId) {
      const { data: crm } = await a.svc.from("crm_contacts").select("id")
        .eq("org_id", orgId).ilike("email", email).limit(1).maybeSingle();
      crmContactId = crm?.id ?? null;
    }
    clientId = clientId ?? await profileIdForEmail(a.svc, email);
    if (clientId && (await profileIsContractor(a.svc, clientId))) {
      return NextResponse.json(
        { error: "The client on this record is a contractor login. Client documents are not shared to contractor logins." },
        { status: 403 });
    }
    const row: Record<string, unknown> = {
      org_id: orgId, client_id: clientId, contract_id: contractId,
      title, file_url: fileUrl, doc_type: capString(body?.docType, 100) ?? "shared document",
      created_by: a.user.id, client_email: email, crm_contact_id: crmContactId,
      // A deliberate share is client-visible (0031); contract
      // attachments auto-create hidden instead.
      client_visible: true,
    };
    let { data: doc, error } = await a.svc.from("client_documents")
      .insert(row).select("id").single();
    if (error) {
      delete row.client_visible; // pre-0031
      ({ data: doc, error } = await a.svc.from("client_documents")
        .insert(row).select("id").single());
    }
    if (error) {
      delete row.crm_contact_id; // pre-0029
      ({ data: doc, error } = await a.svc.from("client_documents")
        .insert(row).select("id").single());
    }
    if (error || !doc) {
      console.error("[client-documents] insert:", error?.message);
      return NextResponse.json({ error: "Could not save the document" }, { status: 500 });
    }
    let emailStatus = "failed";
    try {
      const link = await issueAccessLink(a.svc, {
        orgId, resourceType: "client_document", resourceId: doc.id,
        email, createdBy: a.user.id,
      });
      const emailContent = documentSharedEmail({ name: capString(body?.name, 200), title, accessUrl: link.url });
      emailStatus = await sendRenderedEmail({
        to: email, email: emailContent, template: "document_shared",
        organizationId: orgId, sentBy: a.user.id,
        sentByEmail: a.user.email ?? a.profile?.email ?? null,
        redactValues: [link.rawToken, link.url],
        relatedType: "client_document", relatedId: doc.id,
        crmContactId, recipientProfileId: clientId,
      });
      if (clientId) {
        await createNotifications(a.svc, {
          orgId, userIds: [clientId], title: emailContent.subject,
          link: "/client", type: "document_shared",
          relatedType: "client_document", relatedId: doc.id,
          actorId: a.user.id, excludeUserId: a.user.id,
        });
      }
    } catch (e) {
      console.error("[client-documents] link/email:", e instanceof Error ? e.message : e);
    }
    return NextResponse.json({ ok: true, id: doc.id, emailStatus }, { status: 201 });
  } catch (e) {
    console.error("[client-documents] error:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Failed to share document" }, { status: 500 });
  }
}
