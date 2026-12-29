/* eslint-disable @typescript-eslint/no-explicit-any -- client_documents
   0031 columns (client_visible/storage_*) are not in the generated
   Database types yet, same pattern as lib/email/notify.ts. */
// lib/contracts/contract-documents.ts — server-only bridge between
// contract attachments (files in the private `contracts` storage
// bucket, path <org>/<contract>/<ts>_<name>) and client_documents
// rows, so an attachment can be shown to the contract's client under
// admin control instead of living only in storage.
//
// Visibility rule (0031): every auto-created row starts
// client_visible = FALSE (safe default — an internal signed contract
// / award / PO must never reach the client just because it was
// uploaded). It becomes visible only when an owner/admin marks it:
// the upload checkbox on the contract form, or the per-attachment
// toggle on the contract page (PATCH /api/client-documents/[id]).
// Readers enforce the flag in RLS (client branches), the signed-link
// loader, and the download route — hiding a document revokes all
// three, including previously emailed signed links.
//
// Best-effort throughout: a registration failure (e.g. 0031 not run
// yet) never fails the upload/save that triggered it, and NO legacy
// row is written without the visibility columns — pre-0031 RLS would
// show such a row to the client. The migration backfills existing
// storage objects, and syncContractAttachmentDocuments (called when
// staff list a contract's documents) registers anything still missing.
import { createServiceClient } from "@/lib/supabase/service";

export const CONTRACT_ATTACHMENTS_BUCKET = "contracts";

export type ContractAttachmentUpload = { path: string; name: string };

/** "<ts>_<original>" storage name -> original file name for display. */
export function attachmentDisplayName(pathOrName: string): string {
  const base = pathOrName.split("/").pop() ?? pathOrName;
  return base.replace(/^\d+_/, "") || base;
}

type ContractClientFields = {
  org_id: string | null;
  client_id: string | null;
  client_email: string | null;
  crm_contact_id: string | null;
};

/** Contract row fields a document row inherits (0029 CRM link too). */
export async function loadContractClientFields(
  svc: any,
  contractId: string
): Promise<ContractClientFields | null> {
  let { data, error } = await svc
    .from("contracts")
    .select("id,org_id,client_id,client_email,crm_contact_id,source_crm_contact_id")
    .eq("id", contractId)
    .maybeSingle();
  if (error) {
    // Pre-0029 crm_contact_id (or pre-0020 client_email) absent.
    ({ data, error } = await svc
      .from("contracts")
      .select("id,org_id,client_id,source_crm_contact_id")
      .eq("id", contractId)
      .maybeSingle());
  }
  if (error || !data) return null;
  return {
    org_id: data.org_id ?? null,
    client_id: data.client_id ?? null,
    client_email: data.client_email ?? null,
    crm_contact_id: data.crm_contact_id ?? data.source_crm_contact_id ?? null,
  };
}

/**
 * Register uploaded contract attachments as client_documents rows.
 * Idempotent by (storage_bucket, storage_path): an existing row is
 * left untouched, so re-registering/syncing can never flip a
 * visibility decision an admin already made. `clientVisible` is only
 * honoured for rows created by this call (the admin marked them at
 * upload time); callers must pass false for non-admin uploaders.
 * Returns how many rows were newly created.
 */
export async function registerContractAttachments(input: {
  contractId: string;
  uploads: ContractAttachmentUpload[];
  clientVisible: boolean;
  createdBy: string | null;
  svc?: any;
}): Promise<number> {
  const uploads = input.uploads.filter((u) => u.path);
  if (!uploads.length) return 0;
  try {
    const svc = input.svc ?? createServiceClient();
    const contract = await loadContractClientFields(svc, input.contractId);
    if (!contract) return 0;
    const rows = uploads.map((u) => ({
      org_id: contract.org_id,
      client_id: contract.client_id,
      client_email: contract.client_email,
      crm_contact_id: contract.crm_contact_id,
      contract_id: input.contractId,
      title: (u.name || attachmentDisplayName(u.path)).slice(0, 300),
      file_url: null, // private bucket: signed URL minted at read time
      doc_type: "contract attachment",
      created_by: input.createdBy,
      client_visible: input.clientVisible === true,
      storage_bucket: CONTRACT_ATTACHMENTS_BUCKET,
      storage_path: u.path,
    }));
    const { data, error } = await svc
      .from("client_documents")
      .upsert(rows, {
        onConflict: "storage_bucket,storage_path",
        ignoreDuplicates: true,
      })
      .select("id");
    if (error) {
      // Most likely 0031 not run yet — the file is safely in storage
      // and the migration/sync will register it (hidden) later.
      console.error("[contract-documents] register failed:", error.message);
      return 0;
    }
    return data?.length ?? 0;
  } catch (e) {
    console.error(
      "[contract-documents] register unavailable:",
      e instanceof Error ? e.message : e
    );
    return 0;
  }
}

/**
 * Register any storage objects under <org>/<contract>/ that have no
 * client_documents row yet (uploads from before 0031, or a failed
 * registration). Always hidden. Called from the staff document list
 * so opening a contract heals its attachment rows.
 */
export async function syncContractAttachmentDocuments(
  svc: any,
  contractId: string,
  orgId: string | null
): Promise<void> {
  if (!orgId) return;
  try {
    const prefix = `${orgId}/${contractId}`;
    const { data: objects, error } = await svc.storage
      .from(CONTRACT_ATTACHMENTS_BUCKET)
      .list(prefix, { limit: 100 });
    if (error || !objects?.length) return;
    const uploads = objects
      .filter((f: any) => f.name && f.id) // folders have no id
      .map((f: any) => ({
        path: `${prefix}/${f.name}`,
        name: attachmentDisplayName(f.name),
      }));
    await registerContractAttachments({
      contractId,
      uploads,
      clientVisible: false,
      createdBy: null,
      svc,
    });
  } catch (e) {
    console.error(
      "[contract-documents] sync failed:",
      e instanceof Error ? e.message : e
    );
  }
}
