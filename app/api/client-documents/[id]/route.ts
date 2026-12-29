// client_documents 0031 columns are not in the generated Database
// types yet; the service client is untyped via authenticateInvoiceCaller.
// PATCH /api/client-documents/[id] { clientVisible: boolean }
//   Admin control for a document's client visibility (0031): only a
//   platform admin or the org owner/admin may flip it (managers can
//   share documents, but exposing a contract attachment to the
//   client is an admin decision). Turning it on refreshes the
//   client_id/client_email/CRM link from the contract, so a client
//   assigned after upload still sees it in their portal. Turning it
//   off hides it everywhere: portal (RLS), signed links, download.
// DELETE /api/client-documents/[id]
//   Removes the document row only (staff: platform/org admin or
//   manager of the owning org). Used when a contract attachment file
//   is removed from storage so no orphan row stays client-visible.
import { NextRequest, NextResponse } from "next/server";
import { authenticateInvoiceCaller } from "@/lib/invoices/access";
import { isUuid } from "@/lib/security/validate";
import { loadContractClientFields } from "@/lib/contracts/contract-documents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function loadDoc(req: NextRequest, id: string) {
  const auth = await authenticateInvoiceCaller(req);
  if ("error" in auth) return auth;
  const a = auth.access;
  if (!isUuid(id)) {
    return { error: NextResponse.json({ error: "Invalid document id" }, { status: 400 }) };
  }
  const { data: doc, error } = await a.svc
    .from("client_documents")
    .select("id,org_id,contract_id,client_id,client_email,client_visible,storage_bucket,storage_path,title,created_by")
    .eq("id", id)
    .maybeSingle();
  if (error) {
    // Pre-0031: no visibility columns to toggle.
    return {
      error: NextResponse.json(
        { error: "Document visibility is not available yet — run migration 0031 in this Supabase project (ivibez-test first, then production)." },
        { status: 409 }
      ),
    };
  }
  if (!doc || (!a.isPlatformAdmin && doc.org_id !== a.organizationId)) {
    return { error: NextResponse.json({ error: "Document not found" }, { status: 404 }) };
  }
  return { access: a, doc };
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const loaded = await loadDoc(req, id);
    if ("error" in loaded) return loaded.error;
    const { access: a, doc } = loaded;
    if (!a.isPlatformAdmin && !a.isOrgAdmin) {
      return NextResponse.json(
        { error: "Only an owner or admin can change client visibility" },
        { status: 403 }
      );
    }
    const body = await req.json().catch(() => null);
    if (typeof body?.clientVisible !== "boolean") {
      return NextResponse.json(
        { error: "clientVisible (boolean) is required" },
        { status: 400 }
      );
    }
    const patch: Record<string, unknown> = {
      client_visible: body.clientVisible,
    };
    if (body.clientVisible && doc.contract_id) {
      // Refresh who the client is from the contract (may have been
      // assigned/changed after the attachment was uploaded).
      const contract = await loadContractClientFields(a.svc, doc.contract_id);
      if (contract) {
        if (contract.client_id) patch.client_id = contract.client_id;
        if (contract.client_email) patch.client_email = contract.client_email;
        if (contract.crm_contact_id) patch.crm_contact_id = contract.crm_contact_id;
      }
    }
    let { data: updated, error } = await a.svc
      .from("client_documents")
      .update(patch)
      .eq("id", id)
      .select("id,client_visible,storage_path")
      .maybeSingle();
    if (error && "crm_contact_id" in patch) {
      delete patch.crm_contact_id; // pre-0029
      ({ data: updated, error } = await a.svc
        .from("client_documents")
        .update(patch)
        .eq("id", id)
        .select("id,client_visible,storage_path")
        .maybeSingle());
    }
    if (error || !updated) {
      console.error("[client-documents] visibility update:", error?.message);
      return NextResponse.json(
        { error: "Could not update visibility" },
        { status: 500 }
      );
    }
    return NextResponse.json({
      ok: true,
      id: updated.id,
      clientVisible: updated.client_visible === true,
    });
  } catch (e) {
    console.error("[client-documents] PATCH error:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Failed to update document" }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const loaded = await loadDoc(req, id);
    if ("error" in loaded) return loaded.error;
    const { access: a, doc } = loaded;
    let managerAssigned = false;
    if (a.isManager && !a.isPlatformAdmin && !a.isOrgAdmin) {
      if (doc.created_by === a.user.id) managerAssigned = true;
      else if (doc.contract_id) {
        const { data: c } = await a.svc.from("contracts")
          .select("owner_id").eq("id", doc.contract_id).maybeSingle();
        managerAssigned = c?.owner_id === a.user.id;
      }
    }
    if (!a.isPlatformAdmin && !a.isOrgAdmin && !managerAssigned) {
      return NextResponse.json(
        { error: "Only an owner, admin or manager can remove documents" },
        { status: 403 }
      );
    }
    const { error } = await a.svc
      .from("client_documents")
      .delete()
      .eq("id", id);
    if (error) {
      console.error("[client-documents] delete:", error.message);
      return NextResponse.json({ error: "Could not remove document" }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("[client-documents] DELETE error:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Failed to remove document" }, { status: 500 });
  }
}
