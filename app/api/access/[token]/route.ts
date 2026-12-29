/* eslint-disable @typescript-eslint/no-explicit-any -- service-role reads of untyped tables, same pattern as app/api/invoices/public/[id]. */
// app/api/access/[token]/route.ts — signed-link client access
// (migration 0020). No account needed: the hashed-token + expiry check
// in lib/access-links/token.ts is the auth. Rate-limited per IP.
//
// GET  -> { resourceType, recipientEmail, expiresAt, resource,
//           documents, invoices } with client-safe fields only: no
//           contract final_amount, no proposal estimated/awarded value
//           or notes, no internal form_data keys (budget, phone, ...),
//           document file_url only when http(s), draft/void invoices
//           hidden. Contract links also carry `progress` (migration
//           0025): client-visible updates (latest 50, photos as 1-hour
//           signed URLs), client-visible milestones, and approved
//           scope changes (title + price/time impact + decided date
//           only — never the contract amount).
// POST { action, message?, note? }:
//   request_update    (service_request) append to
//                     form_data.client_updates (capped at 50) + best-
//                     effort inbox_messages row for the dashboard.
//   request_cancel    (service_request) pending -> cancelled only,
//                     atomic; 409 once it has moved past pending.
//   contract_approve / contract_decline
//                     set client_approval_status/at/note + best-effort
//                     contract_activity row (client_approved /
//                     client_declined).
//   proposal_approve / proposal_decline
//                     set client_approval_status/at/note.
//   -> { ok, resourceType, recipientEmail, expiresAt, resource }
//
// Invalid token / missing resource: 404. Expired or revoked: 410.
// Both use one generic message — the response never oracles which
// part failed, and the raw token is never logged or echoed.
import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { checkRateLimit } from "@/lib/security/rate-limit";
import {
  resolveAccessLink,
  type AccessLinkRow,
  type AccessResourceType,
} from "@/lib/access-links/token";
import { notifyOrgAdmins } from "@/lib/notifications/create";
import { sendRenderedEmail, ADMIN_EMAIL } from "@/lib/email/send";
import { clientActionAdminEmail } from "@/lib/email/templates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Row = Record<string, any>;

const INVALID = "This link is invalid. Please use the most recent email from us, or contact us for a new link.";
const GONE = "This link has expired or been revoked. Please contact us for a new link.";
const MAX_MESSAGE = 2000;
const MAX_NOTE = 1000;
const MAX_CLIENT_UPDATES = 50;

const TABLES: Record<AccessResourceType, string> = {
  service_request: "service_requests",
  contract: "contracts",
  proposal: "proposals",
  client_document: "client_documents",
  quote: "client_quotes",
};

// Selected columns are exactly the client-safe summary fields (+ org_id
// for scoping, never returned). `fallback` drops the 0020 approval
// columns so reads still work before the migration runs.
const COLUMNS: Record<AccessResourceType, { full: string; fallback: string }> = {
  service_request: {
    full: "id,org_id,tracking_id,title,description,status,created_at,updated_at,form_data,requester_email",
    fallback: "id,org_id,tracking_id,title,description,status,created_at,updated_at,form_data,requester_email",
  },
  contract: {
    full: "id,org_id,title,contract_number,status,description,contract_description,period_start,period_end,progress_percentage,client_approval_status,client_approved_at",
    fallback: "id,org_id,title,contract_number,status,description,contract_description,period_start,period_end,progress_percentage",
  },
  proposal: {
    full: "id,org_id,title,agency,solicitation_number,status,due_at,client_approval_status,client_approved_at",
    fallback: "id,org_id,title,agency,solicitation_number,status,due_at",
  },
  client_document: {
    full: "id,org_id,title,doc_type,file_url,created_at,contract_id,proposal_id,service_request_id,invoice_id,crm_contact_id,client_id,client_email,client_visible,storage_bucket,storage_path",
    fallback: "id,org_id,title,doc_type,file_url,created_at,contract_id",
  },
  // Quote (0032): client-safe price fields only — never costs/profit.
  quote: {
    full: "id,org_id,quote_number,title,scope,amount,status,valid_until,client_name",
    fallback: "id,org_id,quote_number,title,scope,amount,status,valid_until,client_name",
  },
};

function isMissingColumnError(error: any): boolean {
  if (!error) return false;
  const text = `${error.message ?? ""} ${error.details ?? ""}`;
  return (
    error.code === "PGRST204" ||
    error.code === "42703" ||
    /column .* does not exist|schema cache/i.test(text)
  );
}

/** http(s) URLs only — anything else (javascript:, data:, paths) -> null. */
function safeHttpUrl(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!/^https?:\/\//i.test(s)) return null;
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:" ? s : null;
  } catch {
    return null;
  }
}

function sanitizeClientUpdates(v: unknown): { at: string; message: string }[] {
  if (!Array.isArray(v)) return [];
  const out: { at: string; message: string }[] = [];
  for (const item of v) {
    if (!item || typeof item !== "object") continue;
    const at = typeof (item as Row).at === "string" ? (item as Row).at : null;
    const message =
      typeof (item as Row).message === "string"
        ? (item as Row).message.trim().slice(0, MAX_MESSAGE)
        : "";
    if (at && message) out.push({ at, message });
  }
  return out.slice(-MAX_CLIENT_UPDATES);
}

/** Only the client-facing form_data keys; budget/phone/source stay internal. */
function filterFormData(v: unknown): Row {
  const fd: Row = v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {};
  const out: Row = {};
  for (const key of ["service", "location", "timeline", "company", "name"]) {
    const val = fd[key];
    if (typeof val === "string" && val.trim()) out[key] = val.trim().slice(0, 500);
    else if (typeof val === "number" && Number.isFinite(val)) out[key] = val;
  }
  out.client_updates = sanitizeClientUpdates(fd.client_updates);
  return out;
}

function summarize(type: AccessResourceType, row: Row): Row {
  switch (type) {
    case "service_request":
      return {
        id: row.id,
        tracking_id: row.tracking_id ?? null,
        title: row.title ?? null,
        description: row.description ?? null,
        status: row.status ?? null,
        created_at: row.created_at ?? null,
        updated_at: row.updated_at ?? null,
        form_data: filterFormData(row.form_data),
        requester_email: row.requester_email ?? null,
      };
    case "contract":
      return {
        id: row.id,
        title: row.title ?? null,
        contract_number: row.contract_number ?? null,
        status: row.status ?? null,
        description: row.description ?? null,
        contract_description: row.contract_description ?? null,
        period_start: row.period_start ?? null,
        period_end: row.period_end ?? null,
        progress_percentage: row.progress_percentage ?? null,
        client_approval_status: row.client_approval_status ?? null,
        client_approved_at: row.client_approved_at ?? null,
      };
    case "proposal":
      return {
        id: row.id,
        title: row.title ?? null,
        agency: row.agency ?? null,
        solicitation_number: row.solicitation_number ?? null,
        status: row.status ?? null,
        due_at: row.due_at ?? null,
        client_approval_status: row.client_approval_status ?? null,
        client_approved_at: row.client_approved_at ?? null,
      };
    case "client_document":
      return {
        id: row.id,
        title: row.title ?? null,
        doc_type: row.doc_type ?? null,
        file_url: safeHttpUrl(row.file_url),
        created_at: row.created_at ?? null,
        contract_id: row.contract_id ?? null,
      };
    case "quote":
      return {
        id: row.id,
        quote_number: row.quote_number ?? null,
        title: row.title ?? null,
        scope: row.scope ?? null,
        amount: row.amount ?? null,
        status: row.status ?? null,
        valid_until: row.valid_until ?? null,
        client_name: row.client_name ?? null,
      };
  }
}

/**
 * Load the linked resource, scoped: by id, and when both the link and
 * the resource carry an org_id they must agree (a null org on either
 * side — e.g. a public request not yet assigned — does not block).
 */
async function loadResource(svc: any, link: AccessLinkRow): Promise<Row | null> {
  const table = TABLES[link.resource_type];
  const cols = COLUMNS[link.resource_type];
  let { data, error } = await svc
    .from(table)
    .select(cols.full)
    .eq("id", link.resource_id)
    .maybeSingle();
  if (error && cols.fallback !== cols.full && isMissingColumnError(error)) {
    ({ data, error } = await svc
      .from(table)
      .select(cols.fallback)
      .eq("id", link.resource_id)
      .maybeSingle());
  }
  if (error || !data) return null;
  if (link.org_id && data.org_id && data.org_id !== link.org_id) return null;
  // 0031: an admin hiding a document revokes its signed link too
  // (undefined pre-migration = deliberately shared, still shown).
  if (link.resource_type === "client_document" && data.client_visible === false) {
    return null;
  }
  return data as Row;
}

function documentSummary(row: Row, signedUrl?: string | null): Row {
  return {
    id: row.id,
    title: row.title ?? null,
    doc_type: row.doc_type ?? null,
    created_at: row.created_at ?? null,
    file_url: signedUrl ?? safeHttpUrl(row.file_url),
  };
}

/**
 * Summaries for client_documents rows, minting a 1-hour signed URL
 * for private-bucket attachments (0031 storage_path; file_url stays
 * null for those). Hidden rows must already be filtered by caller.
 */
async function documentSummaries(svc: any, rows: Row[]): Promise<Row[]> {
  const out: Row[] = [];
  for (const d of rows) {
    let signed: string | null = null;
    if (d.storage_path) {
      try {
        const { data } = await svc.storage
          .from(d.storage_bucket || "contracts")
          .createSignedUrl(d.storage_path, 3600);
        signed = data?.signedUrl ?? null;
      } catch { /* name-only row */ }
    }
    out.push(documentSummary(d, signed));
  }
  return out;
}

/**
 * Client-visible documents matching one FK (0031): only
 * client_visible rows; pre-migration retry without the flag/columns
 * (then only deliberately shared documents exist).
 */
async function loadVisibleDocuments(
  svc: any,
  fk: string,
  value: string | string[]
): Promise<Row[]> {
  const run = (cols: string, visibleOnly: boolean) => {
    let q = svc.from("client_documents").select(cols);
    q = Array.isArray(value) ? q.in(fk, value) : q.eq(fk, value);
    if (visibleOnly) q = q.eq("client_visible", true);
    return q.order("created_at", { ascending: false }).limit(100);
  };
  let { data, error } = await run(
    "id,org_id,title,doc_type,created_at,file_url,storage_bucket,storage_path",
    true
  );
  if (error && isMissingColumnError(error)) {
    ({ data, error } = await run(
      "id,org_id,title,doc_type,created_at,file_url",
      false
    ));
  }
  if (error || !data) return [];
  return data as Row[];
}

/**
 * Documents for the resource: a contract's client_documents; for a
 * service request, documents of contracts created from it
 * (service_request_id / source_request_id); a client_document link
 * lists itself. Proposals have none. Best-effort: [] on any error.
 */
async function loadDocuments(svc: any, link: AccessLinkRow, row: Row): Promise<Row[]> {
  try {
    if (link.resource_type === "client_document") {
      return documentSummaries(svc, [row]);
    }
    const docs: Row[] = [];
    // Proposal files (0014) belong on the proposal link too.
    if (link.resource_type === "proposal") {
      try {
        const { data: files } = await svc
          .from("proposal_files")
          .select("id,file_name,storage_path,created_at")
          .eq("proposal_id", row.id)
          .order("created_at", { ascending: false })
          .limit(100);
        for (const f of files ?? []) {
          let url: string | null = null;
          try {
            const { data: signed } = await svc.storage
              .from("proposal-files").createSignedUrl(f.storage_path, 3600);
            url = signed?.signedUrl ?? null;
          } catch { /* name-only row */ }
          docs.push({ id: f.id, title: f.file_name ?? "Proposal file",
            doc_type: "proposal file", created_at: f.created_at ?? null, file_url: url });
        }
      } catch { /* 0014 not run */ }
    }
    // client_documents linked directly (0029 FKs) or via contract.
    const directFk =
      link.resource_type === "contract" ? "contract_id"
      : link.resource_type === "service_request" ? "service_request_id"
      : link.resource_type === "proposal" ? "proposal_id" : null;
    if (directFk) {
      try {
        const data = await loadVisibleDocuments(svc, directFk, row.id);
        const inOrg = data.filter(
          (d) => !link.org_id || !d.org_id || d.org_id === link.org_id
        );
        docs.push(...(await documentSummaries(svc, inOrg)));
      } catch { /* pre-0029 FK */ }
    }
    let contractIds: string[] = [];
    if (link.resource_type === "contract") contractIds = [row.id];
    else if (link.resource_type === "service_request") {
      const { data } = await svc.from("contracts").select("id")
        .or(`service_request_id.eq.${row.id},source_request_id.eq.${row.id}`).limit(20);
      contractIds = (data ?? []).map((c: Row) => c.id);
    } else if (link.resource_type === "proposal") {
      const { data } = await svc.from("contracts").select("id")
        .eq("source_proposal_id", row.id).limit(20);
      contractIds = (data ?? []).map((c: Row) => c.id);
    }
    if (contractIds.length) {
      const data = await loadVisibleDocuments(svc, "contract_id", contractIds);
      const fresh = data.filter(
        (d) =>
          (!link.org_id || !d.org_id || d.org_id === link.org_id) &&
          !docs.some((x) => x.id === d.id)
      );
      docs.push(...(await documentSummaries(svc, fresh)));
    }
    return docs;
  } catch {
    return [];
  }
}

/**
 * Invoices linked to the resource (contract / service request /
 * proposal). Draft and void invoices are not client-facing and stay
 * hidden. Best-effort: [] on any error (e.g. 0017 not run).
 */
async function loadInvoices(svc: any, link: AccessLinkRow, row: Row): Promise<Row[]> {
  const fk =
    link.resource_type === "contract"
      ? "contract_id"
      : link.resource_type === "service_request"
        ? "service_request_id"
        : link.resource_type === "proposal"
          ? "proposal_id"
          : null;
  if (!fk) {
    // Document link: its own invoice, else its contract's invoices.
    try {
      const q = svc.from("invoices")
        .select("id,org_id,invoice_number,status,balance_due_cents,total_cents,due_date")
        .not("status", "in", "(draft,void)")
        .order("created_at", { ascending: false }).limit(50);
      const { data, error } = row.invoice_id
        ? await q.eq("id", row.invoice_id)
        : row.contract_id
          ? await q.eq("contract_id", row.contract_id)
          : { data: [], error: null };
      if (error || !data) return [];
      return data
        .filter((i: Row) => !link.org_id || !i.org_id || i.org_id === link.org_id)
        .map((i: Row) => ({
          id: i.id, invoice_number: i.invoice_number ?? null, status: i.status ?? null,
          balance_due_cents: i.balance_due_cents ?? null,
          total_cents: i.total_cents ?? null, due_date: i.due_date ?? null,
        }));
    } catch { return []; }
  }
  try {
    const { data, error } = await svc
      .from("invoices")
      .select("id,org_id,invoice_number,status,balance_due_cents,total_cents,due_date")
      .eq(fk, row.id)
      .not("status", "in", "(draft,void)")
      .order("created_at", { ascending: false })
      .limit(50);
    if (error || !data) return [];
    return data
      .filter((i: Row) => !link.org_id || !i.org_id || i.org_id === link.org_id)
      .map((i: Row) => ({
        id: i.id,
        invoice_number: i.invoice_number ?? null,
        status: i.status ?? null,
        balance_due_cents: i.balance_due_cents ?? null,
        total_cents: i.total_cents ?? null,
        due_date: i.due_date ?? null,
      }));
  } catch {
    return [];
  }
}

function progressNum(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() && Number.isFinite(Number(v))) {
    return Number(v);
  }
  return null;
}

function progressStr(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/**
 * Contract progress for the signed link (migration 0025), client-safe
 * only: client_visible updates (latest 50) with their photos as 1-hour
 * signed URLs from the private contract-progress bucket, client_visible
 * milestones, and approved scope changes limited to title / price
 * impact / time impact / decided date. Internal update fields (author,
 * hours, crew) and the contract amount never leave the server.
 * Best-effort: each list is [] on any error (e.g. 0025 not run yet).
 */
async function loadContractProgress(
  svc: any,
  contractId: string
): Promise<{ updates: Row[]; milestones: Row[]; scopeChanges: Row[] }> {
  const empty = { updates: [], milestones: [], scopeChanges: [] };
  try {
    const [updatesRes, milestonesRes, scopeRes] = await Promise.all([
      svc
        .from("contract_progress_updates")
        .select("id,summary,percent_complete,issues,next_steps,update_date,created_at")
        .eq("contract_id", contractId)
        .eq("client_visible", true)
        .order("update_date", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(50),
      svc
        .from("contract_milestones")
        .select("id,title,description,due_date,status,sort_order,completed_at")
        .eq("contract_id", contractId)
        .eq("client_visible", true)
        .order("sort_order", { ascending: true })
        .order("due_date", { ascending: true })
        .limit(100),
      svc
        .from("contract_scope_changes")
        .select("id,title,price_impact,time_impact_days,decided_at")
        .eq("contract_id", contractId)
        .eq("status", "approved")
        .order("decided_at", { ascending: false })
        .limit(50),
    ]);

    const updateRows: Row[] =
      updatesRes.error || !updatesRes.data ? [] : updatesRes.data;
    const milestoneRows: Row[] =
      milestonesRes.error || !milestonesRes.data ? [] : milestonesRes.data;
    const scopeRows: Row[] = scopeRes.error || !scopeRes.data ? [] : scopeRes.data;

    // Photos for the visible updates only, signed for 1 hour.
    const photosByUpdate = new Map<string, Row[]>();
    if (updateRows.length > 0) {
      try {
        const { data: photoRows, error: photoError } = await svc
          .from("contract_progress_photos")
          .select("id,update_id,storage_path,caption,created_at")
          .eq("contract_id", contractId)
          .in("update_id", updateRows.map((u) => u.id))
          .order("created_at", { ascending: true })
          .limit(500);
        if (!photoError && photoRows?.length) {
          const paths = photoRows
            .map((p: Row) => progressStr(p.storage_path))
            .filter((p: string | null): p is string => Boolean(p));
          const signedByPath = new Map<string, string>();
          if (paths.length > 0) {
            const { data: signed } = await svc.storage
              .from("contract-progress")
              .createSignedUrls(paths, 3600);
            for (const entry of signed ?? []) {
              if (entry?.path && entry?.signedUrl) {
                signedByPath.set(entry.path, entry.signedUrl);
              }
            }
          }
          for (const photo of photoRows) {
            const url = signedByPath.get(photo.storage_path);
            if (!url || !photo.update_id) continue;
            const list = photosByUpdate.get(photo.update_id) ?? [];
            list.push({
              id: photo.id,
              url,
              caption: progressStr(photo.caption),
              created_at: photo.created_at ?? null,
            });
            photosByUpdate.set(photo.update_id, list);
          }
        }
      } catch {
        // Photos are best-effort; updates still render without them.
      }
    }

    return {
      updates: updateRows.map((u) => ({
        id: u.id,
        summary: progressStr(u.summary),
        percent_complete: progressNum(u.percent_complete),
        issues: progressStr(u.issues),
        next_steps: progressStr(u.next_steps),
        update_date: u.update_date ?? null,
        created_at: u.created_at ?? null,
        photos: photosByUpdate.get(u.id) ?? [],
      })),
      milestones: milestoneRows.map((m) => ({
        id: m.id,
        title: progressStr(m.title),
        description: progressStr(m.description),
        due_date: m.due_date ?? null,
        status: progressStr(m.status),
        sort_order: progressNum(m.sort_order),
        completed_at: m.completed_at ?? null,
      })),
      scopeChanges: scopeRows.map((s) => ({
        id: s.id,
        title: progressStr(s.title),
        price_impact: progressNum(s.price_impact),
        time_impact_days: progressNum(s.time_impact_days),
        decided_at: s.decided_at ?? null,
      })),
    };
  } catch {
    return empty;
  }
}

type Resolved =
  | { svc: any; link: AccessLinkRow; row: Row }
  | { response: NextResponse };

async function resolveRequest(token: string): Promise<Resolved> {
  let svc: any;
  try {
    svc = createServiceClient();
  } catch {
    return {
      response: NextResponse.json({ error: "Server configuration missing" }, { status: 500 }),
    };
  }
  const check = await resolveAccessLink(svc, token);
  if (!check.ok) {
    return check.reason === "invalid"
      ? { response: NextResponse.json({ error: INVALID }, { status: 404 }) }
      : { response: NextResponse.json({ error: GONE }, { status: 410 }) };
  }
  const row = await loadResource(svc, check.link);
  if (!row) {
    return { response: NextResponse.json({ error: INVALID }, { status: 404 }) };
  }
  return { svc, link: check.link, row };
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  try {
    if (!(await checkRateLimit(req, "GET:/api/access/[token]", 30))) {
      return NextResponse.json(
        { error: "Too many requests. Please try again later." },
        { status: 429 }
      );
    }
    const { token } = await params;
    const resolved = await resolveRequest(token);
    if ("response" in resolved) return resolved.response;
    const { svc, link, row } = resolved;

    const [documents, invoices, progress] = await Promise.all([
      loadDocuments(svc, link, row),
      loadInvoices(svc, link, row),
      link.resource_type === "contract"
        ? loadContractProgress(svc, row.id)
        : Promise.resolve(null),
    ]);

    const resource = summarize(link.resource_type, row);
    if (link.resource_type === "client_document" && !resource.file_url) {
      // Private-bucket attachment: reuse the signed URL from the
      // documents list (same row) instead of signing twice.
      resource.file_url = documents[0]?.file_url ?? null;
    }
    return NextResponse.json({
      resourceType: link.resource_type,
      recipientEmail: link.recipient_email,
      expiresAt: link.expires_at,
      resource,
      documents,
      invoices,
      ...(progress ? { progress } : {}),
    });
  } catch (e) {
    console.error("[access] read error:", (e as Error).message);
    return NextResponse.json({ error: "Failed to load this link" }, { status: 500 });
  }
}

/** Best-effort dashboard inbox row so staff see the client's message. */
async function insertInboxMessage(
  svc: any,
  link: AccessLinkRow,
  row: Row,
  subject: string,
  message: string
): Promise<void> {
  const fd = filterFormData(row.form_data);
  const base: Row = {
    org_id: link.org_id ?? row.org_id ?? null,
    name: typeof fd.name === "string" ? fd.name : "Client (signed link)",
    company: typeof fd.company === "string" ? fd.company : null,
    email: link.recipient_email,
    service: typeof fd.service === "string" ? fd.service : null,
    subject, message, source_page: "/access", status: "unread",
  };
  const fk = link.resource_type === "service_request" ? "service_request_id"
    : link.resource_type === "contract" ? "contract_id"
    : link.resource_type === "proposal" ? "proposal_id" : "client_document_id";
  try {
    const { error } = await svc.from("inbox_messages").insert({ ...base, [fk]: row.id });
    if (error) await svc.from("inbox_messages").insert(base); // pre-0029
  } catch {
    // Best-effort: the record itself is the record of truth.
  }
}

/** Staff side of a signed-link action: in-app notification + logged email. */
async function notifyStaffOfClientAction(
  svc: any, link: AccessLinkRow, row: Row,
  actionLabel: string, message: string | null
): Promise<void> {
  const recordLabel = row.tracking_id || row.contract_number || row.title || link.resource_type.replaceAll("_", " ");
  const dashboardPath =
    link.resource_type === "contract" ? `/contracts/${row.id}`
    : link.resource_type === "service_request" ? `/requests/${row.id}`
    : link.resource_type === "proposal" ? "/proposals" : "/inbox";
  const orgId = link.org_id ?? row.org_id ?? null;
  await notifyOrgAdmins(svc, {
    orgId,
    extraUserIds: [row.owner_id ?? null, row.assigned_to ?? null],
    title: `${actionLabel}: ${recordLabel}`,
    body: message ?? `From ${link.recipient_email} via secure client link.`,
    link: dashboardPath,
    type: "client_signed_link_action",
    relatedType: link.resource_type,
    relatedId: row.id,
  });
  await sendRenderedEmail({
    to: ADMIN_EMAIL,
    replyTo: link.recipient_email,
    email: clientActionAdminEmail({
      actionLabel, recordLabel, clientEmail: link.recipient_email,
      message, dashboardPath,
    }),
    template: "client_action_admin",
    organizationId: orgId,
    relatedType: link.resource_type,
    relatedId: row.id,
  });
}

async function appendClientUpdate(
  svc: any,
  row: Row,
  message: string
): Promise<{ error: any }> {
  const fd: Row =
    row.form_data && typeof row.form_data === "object" && !Array.isArray(row.form_data)
      ? { ...row.form_data }
      : {};
  const updates = sanitizeClientUpdates(fd.client_updates);
  updates.push({ at: new Date().toISOString(), message });
  fd.client_updates = updates.slice(-MAX_CLIENT_UPDATES);
  const { error } = await svc
    .from("service_requests")
    .update({ form_data: fd, updated_at: new Date().toISOString() })
    .eq("id", row.id);
  return { error };
}

function cleanField(v: unknown, max: number): string | null | "too_long" {
  if (v == null) return null;
  if (typeof v !== "string") return "too_long";
  const s = v.trim();
  if (s.length > max) return "too_long";
  return s || null;
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/access/[token]", 10))) {
      return NextResponse.json(
        { error: "Too many requests. Please try again later." },
        { status: 429 }
      );
    }
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid request." }, { status: 400 });
    }
    const action = typeof body.action === "string" ? body.action : "";
    const message = cleanField(body.message, MAX_MESSAGE);
    const note = cleanField(body.note, MAX_NOTE);
    if (message === "too_long" || note === "too_long") {
      return NextResponse.json(
        { error: `Message must be ${MAX_MESSAGE} characters or less and note ${MAX_NOTE} or less.` },
        { status: 400 }
      );
    }

    const { token } = await params;
    const resolved = await resolveRequest(token);
    if ("response" in resolved) return resolved.response;
    const { svc, link, row } = resolved;
    const type = link.resource_type;
    const unavailable = NextResponse.json(
      { error: "That action is not available for this link." },
      { status: 400 }
    );

    if (action === "request_update" || action === "request_cancel") {
      if (type !== "service_request") return unavailable;
      const label = row.tracking_id || row.title || "service request";

      if (action === "request_update") {
        if (!message) {
          return NextResponse.json({ error: "A message is required." }, { status: 400 });
        }
        const { error } = await appendClientUpdate(svc, row, message);
        if (error) {
          console.error("[access] request_update failed:", error.message);
          return NextResponse.json({ error: "Could not save your message." }, { status: 500 });
        }
        await insertInboxMessage(
          svc, link, row,
          `Update on request ${label}`,
          `${message}\n\nTracking: ${label}. Sent via signed client link.`
        );
        await notifyStaffOfClientAction(svc, link, row, "Client sent an update", message);
      } else {
        // Atomic: only a still-pending request can be cancelled online.
        const { data: cancelled, error } = await svc
          .from("service_requests")
          .update({ status: "cancelled", updated_at: new Date().toISOString() })
          .eq("id", row.id)
          .eq("status", "pending")
          .select("id");
        if (error) {
          console.error("[access] request_cancel failed:", error.message);
          return NextResponse.json({ error: "Could not cancel this request." }, { status: 500 });
        }
        if (!cancelled || cancelled.length === 0) {
          return NextResponse.json(
            { error: "This request can no longer be cancelled online. Please contact us." },
            { status: 409 }
          );
        }
        if (message) {
          await appendClientUpdate(svc, row, `Cancellation requested: ${message}`);
        }
        await insertInboxMessage(
          svc, link, row,
          `Cancellation: request ${label}`,
          `${message ? `${message}\n\n` : ""}The client cancelled this request via signed link.\nTracking: ${label}.`
        );
        await notifyStaffOfClientAction(svc, link, row, "Client cancelled their request", message);
      }
    } else if (
      action === "contract_approve" || action === "contract_decline" ||
      action === "proposal_approve" || action === "proposal_decline"
    ) {
      const isContract = action.startsWith("contract_");
      if ((isContract && type !== "contract") || (!isContract && type !== "proposal")) {
        return unavailable;
      }
      const approved = action.endsWith("_approve");
      const table = isContract ? "contracts" : "proposals";
      const now = new Date().toISOString();
      const { error } = await svc
        .from(table)
        .update({
          client_approval_status: approved ? "approved" : "declined",
          client_approved_at: now,
          client_approval_note: note,
          updated_at: now,
        })
        .eq("id", row.id);
      if (error) {
        if (isMissingColumnError(error)) {
          // Migration 0020 not run in this database yet.
          return NextResponse.json(
            { error: "Approvals are not available yet. Please contact us." },
            { status: 503 }
          );
        }
        console.error("[access] approval failed:", error.message);
        return NextResponse.json({ error: "Could not save your decision." }, { status: 500 });
      }
      if (isContract) {
        // Best-effort audit trail; contract_activity.activity_type is
        // free text (cf. payment_marked_paid, admin_approved).
        try {
          await svc.from("contract_activity").insert({
            contract_id: row.id,
            actor_id: null,
            actor_email: link.recipient_email,
            activity_type: approved ? "client_approved" : "client_declined",
            note,
            details: `Client ${approved ? "approved" : "declined"} via signed link.`,
            metadata: { source: "signed_link", recipient_email: link.recipient_email },
          });
        } catch {
          // The approval columns above are the record of truth.
        }
      }
      await insertInboxMessage(
        svc, link, row,
        `${isContract ? "Contract" : "Proposal"} ${approved ? "approved" : "declined"} by client`,
        `${note ? `${note}\n\n` : ""}The client ${approved ? "approved" : "declined"} this ${isContract ? "contract" : "proposal"} via signed link.`
      );
      await notifyStaffOfClientAction(
        svc, link, row,
        `Client ${approved ? "approved" : "declined"} the ${isContract ? "contract" : "proposal"}`,
        note
      );
    } else if (action === "message") {
      // Parity: a signed-link client can message staff about ANY
      // record, not only a service request.
      if (!message) {
        return NextResponse.json({ error: "A message is required." }, { status: 400 });
      }
      if (type === "service_request") {
        const { error } = await appendClientUpdate(svc, row, message);
        if (error) {
          return NextResponse.json({ error: "Could not save your message." }, { status: 500 });
        }
      }
      if (type === "contract") {
        try {
          await svc.from("contract_activity").insert({
            contract_id: row.id, actor_id: null,
            actor_email: link.recipient_email,
            activity_type: "client_message", note: message,
            details: "Client message via signed link.",
            metadata: { source: "signed_link", recipient_email: link.recipient_email },
          });
        } catch { /* inbox row below is the record */ }
      }
      await insertInboxMessage(
        svc, link, row,
        `Message about ${row.tracking_id || row.contract_number || row.title || type.replaceAll("_", " ")}`,
        `${message}\n\nSent via signed client link.`
      );
      await notifyStaffOfClientAction(svc, link, row, "Client sent a message", message);
    } else {
      return unavailable;
    }

    const fresh = (await loadResource(svc, link)) ?? row;
    return NextResponse.json({
      ok: true,
      resourceType: type,
      recipientEmail: link.recipient_email,
      expiresAt: link.expires_at,
      resource: summarize(type, fresh),
    });
  } catch (e) {
    console.error("[access] action error:", (e as Error).message);
    return NextResponse.json({ error: "Failed to process this action" }, { status: 500 });
  }
}
