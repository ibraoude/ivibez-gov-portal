/* eslint-disable @typescript-eslint/no-explicit-any -- retention tables are
   not in generated Database types until the parent migration lands. */
// lib/retention/sources.ts — allowlisted document sources for retention
// policies. The API only ever scans/archives/deletes through this map;
// a policy row naming any other table is rejected. Execution semantics:
//   archive: copy storage object to the private document-archive bucket,
//            remove the original, clear the source row's storage pointer
//            (row itself stays, so history/links survive).
//   delete:  remove the storage object (if any) and delete the source row.
//   review:  queue-only; an admin must change the action to execute.
// Nothing here runs automatically: scan queues, admin approves, legal
// hold blocks, every execution is audit-logged by the route.

export interface RetentionSource {
  table: string;
  label: string;
  /** Column holding the document type, or null (single-type source). */
  docTypeColumn: string | null;
  titleColumns: string[];
  /** Fixed bucket, or null to read `storageBucketColumn` / no file. */
  storageBucket: string | null;
  storageBucketColumn: string | null;
  storagePathColumn: string | null;
  /** Columns cleared on archive (storage pointers). */
  clearOnArchive: string[];
  /** Extra select columns needed to describe a queue item. */
  select: string;
  /** Doc types offered in the UI for this source ('*' = all). */
  knownDocTypes: string[];
}

export const RETENTION_SOURCES: Record<string, RetentionSource> = {
  contractor_documents: {
    table: "contractor_documents",
    label: "Contractor documents",
    docTypeColumn: "doc_type",
    titleColumns: ["title", "file_name"],
    storageBucket: "contractor-documents",
    storageBucketColumn: null,
    storagePathColumn: "storage_path",
    clearOnArchive: ["storage_path", "file_url"],
    select: "id,org_id,doc_type,title,file_name,storage_path,created_at",
    knownDocTypes: ["w9", "agreement", "insurance", "license", "cert", "other"],
  },
  client_documents: {
    table: "client_documents",
    label: "Client / contract documents",
    docTypeColumn: "doc_type",
    titleColumns: ["title"],
    storageBucket: null,
    storageBucketColumn: "storage_bucket",
    storagePathColumn: "storage_path",
    clearOnArchive: ["storage_path", "file_url"],
    select: "id,org_id,doc_type,title,storage_bucket,storage_path,created_at",
    knownDocTypes: ["contract", "proposal", "invoice", "report", "other"],
  },
  proposal_files: {
    table: "proposal_files",
    label: "Proposal files",
    docTypeColumn: null,
    titleColumns: ["file_name"],
    storageBucket: "proposal-files",
    storageBucketColumn: null,
    storagePathColumn: "storage_path",
    clearOnArchive: ["storage_path"],
    select: "id,org_id,file_name,storage_path,created_at",
    knownDocTypes: ["proposal_file"],
  },
  contractor_agreements: {
    table: "contractor_agreements",
    label: "Contractor agreements (signed records)",
    docTypeColumn: null,
    titleColumns: ["title"],
    storageBucket: null,
    storageBucketColumn: null,
    storagePathColumn: null,
    clearOnArchive: [],
    select: "id,org_id,title,status,created_at",
    knownDocTypes: ["agreement"],
  },
  email_logs: {
    table: "email_logs",
    label: "Email log",
    docTypeColumn: "template",
    titleColumns: ["subject"],
    storageBucket: null,
    storageBucketColumn: null,
    storagePathColumn: null,
    clearOnArchive: [],
    select: "id,organization_id,template,subject,created_at",
    knownDocTypes: ["*"],
  },
  audit_logs: {
    table: "audit_logs",
    label: "Audit log",
    docTypeColumn: "entity_type",
    titleColumns: ["action"],
    storageBucket: null,
    storageBucketColumn: null,
    storagePathColumn: null,
    clearOnArchive: [],
    select: "id,org_id,entity_type,action,created_at",
    knownDocTypes: ["*"],
  },
};

export function isRetentionSource(table: string): boolean {
  return Object.prototype.hasOwnProperty.call(RETENTION_SOURCES, table);
}

/** Org column differs for email_logs (organization_id). */
export function orgColumn(source: RetentionSource): string {
  return source.table === "email_logs" ? "organization_id" : "org_id";
}

export function sourceTitle(source: RetentionSource, row: any): string {
  for (const col of source.titleColumns) {
    if (row?.[col]) return String(row[col]).slice(0, 300);
  }
  return `${source.label} ${String(row?.id ?? "").slice(0, 8)}`;
}

export function sourceDocType(source: RetentionSource, row: any): string {
  if (source.docTypeColumn && row?.[source.docTypeColumn]) {
    return String(row[source.docTypeColumn]).slice(0, 100);
  }
  return source.knownDocTypes[0] ?? "*";
}

export function sourceStorage(
  source: RetentionSource,
  row: any
): { bucket: string; path: string } | null {
  if (!source.storagePathColumn) return null;
  const path = row?.[source.storagePathColumn];
  if (!path) return null;
  const bucket =
    source.storageBucket ??
    (source.storageBucketColumn ? row?.[source.storageBucketColumn] : null) ??
    "contracts";
  return { bucket: String(bucket), path: String(path) };
}

/**
 * Recommended starting policies (UI "add defaults"). Guidance only, not
 * legal advice: signed/tax/financial records keep long, operational
 * files medium, email/audit logs bounded. All queue for review first
 * except the email log; nothing auto-executes either way.
 */
export const RECOMMENDED_POLICIES: {
  source_table: string;
  doc_type: string;
  retention_days: number;
  action: "review" | "archive" | "delete";
  notes: string;
}[] = [
  { source_table: "contractor_documents", doc_type: "w9", retention_days: 2555, action: "review", notes: "Tax record — keep 7 years, review before any disposal." },
  { source_table: "contractor_documents", doc_type: "agreement", retention_days: 2555, action: "review", notes: "Signed agreement — keep 7 years." },
  { source_table: "contractor_documents", doc_type: "insurance", retention_days: 1095, action: "archive", notes: "Expired certificates — archive after 3 years." },
  { source_table: "contractor_documents", doc_type: "license", retention_days: 1095, action: "archive", notes: "Expired licenses — archive after 3 years." },
  { source_table: "contractor_agreements", doc_type: "agreement", retention_days: 2555, action: "review", notes: "Signed subcontractor agreements — keep 7 years." },
  { source_table: "client_documents", doc_type: "*", retention_days: 2555, action: "review", notes: "Client/contract documents — review after 7 years." },
  { source_table: "proposal_files", doc_type: "proposal_file", retention_days: 1825, action: "archive", notes: "Submitted proposal files — archive after 5 years." },
  { source_table: "email_logs", doc_type: "*", retention_days: 730, action: "delete", notes: "Email bodies hold personal data — delete after 2 years." },
  { source_table: "audit_logs", doc_type: "*", retention_days: 2555, action: "review", notes: "Audit trail — export before any disposal; review after 7 years." },
];
