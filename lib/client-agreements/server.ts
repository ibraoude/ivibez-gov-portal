/* eslint-disable @typescript-eslint/no-explicit-any -- client_agreements
   tables are not in the generated Database types yet. */
// lib/client-agreements/server.ts — server-only helpers for the client
// MSA/SOW e-sign flow: visibility matrix, client-context prefill,
// signed-link issue/email, and filing the final signed PDF into
// client documents. Token handling reuses the lib/access-links pattern
// (32 random bytes, SHA-256 hash at rest, expiry, rotation on resend);
// the hash lives on the agreement row like contractor_agreements, so
// client links never resolve through /access/<token>.
import { NextResponse } from "next/server";
import type { InvoiceAccess } from "@/lib/invoices/access";
import {
  accessTokenTtlDays,
  generateAccessToken,
  hashAccessToken,
} from "@/lib/access-links/token";
import { siteBaseUrl } from "@/lib/email/templates";
import { sendRenderedEmail } from "@/lib/email/send";
import { emailIsContractor } from "@/lib/contractors/isolation";
import { createNotifications, profileIdForEmail } from "@/lib/notifications/create";
import { CONTRACT_ATTACHMENTS_BUCKET } from "@/lib/contracts/contract-documents";
import {
  CLIENT_AGREEMENT_COLUMNS,
  clientAgreementKindLabel,
} from "./content";
import { clientAgreementSentEmail } from "./email";
import {
  clientAgreementPdfFilename,
  createClientAgreementPdf,
  type ClientAgreementPdfInput,
} from "./pdf";

export function clientAgreementMigrationHint(message: string): string {
  const m = message.toLowerCase();
  if (
    (m.includes("client_agreement") || m.includes("client_review")) &&
    (m.includes("does not exist") ||
      m.includes("schema cache") ||
      m.includes("could not find"))
  ) {
    return "Client agreements/reviews are not set up yet — run the Part A migration (client_agreement_templates, client_agreements, client_review_requests, client_reviews) in this Supabase project (ivibez-test first, then production), then retry.";
  }
  return message;
}

export function clientIp(req: { headers: Headers }): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim().slice(0, 64);
  return (req.headers.get("x-real-ip") ?? "unknown").slice(0, 64);
}

/**
 * Visibility matrix (mirrors RLS): platform/org admin all in org,
 * manager assigned only, client own only, employee none, contractor
 * none ever.
 */
export function canViewClientRow(a: InvoiceAccess, row: any): boolean {
  if (a.isContractor) return false;
  if (a.isPlatformAdmin) return true;
  if (a.isOrgAdmin && row.org_id && row.org_id === a.organizationId)
    return true;
  if (
    a.isManager &&
    row.org_id === a.organizationId &&
    row.assigned_to === a.user.id
  )
    return true;
  return isOwnClientRow(a, row);
}

export function isOwnClientRow(a: InvoiceAccess, row: any): boolean {
  if (a.isContractor) return false;
  if (
    ["member", "vendor", "contractor", "manager", "auditor"].includes(
      a.role ?? "client"
    )
  )
    return false;
  if (row.client_profile_id && row.client_profile_id === a.user.id)
    return true;
  const email = (a.profile?.email ?? a.user.email ?? "")
    .trim()
    .toLowerCase();
  if (!email) return false;
  return [row.recipient_email, row.client_email].some(
    (e) => typeof e === "string" && e.trim().toLowerCase() === email
  );
}

/** Admin-only actions: template edit, prime-sign + send, public approval. */
export function requireClientAdmin(a: InvoiceAccess): NextResponse | null {
  if (a.isContractor || (!a.isPlatformAdmin && !a.isOrgAdmin)) {
    return NextResponse.json(
      { error: "Only an owner or admin can do this" },
      { status: 403 }
    );
  }
  return null;
}

export interface ClientContext {
  orgId: string | null;
  contractId: string | null;
  crmContactId: string | null;
  clientProfileId: string | null;
  company: string | null;
  contact: string | null;
  email: string | null;
  phone: string | null;
  contractTitle: string | null;
  contractNumber: string | null;
  assignedTo: string | null;
}

/**
 * Prefill client/company/contract from a contract and/or CRM contact.
 * Returns null when a named record does not exist or is outside the
 * caller's org/assignment (callers answer 404, never leak existence).
 */
export async function loadClientContext(
  a: InvoiceAccess,
  input: { contractId?: string | null; crmContactId?: string | null }
): Promise<ClientContext | null> {
  const ctx: ClientContext = {
    orgId: a.organizationId,
    contractId: null,
    crmContactId: null,
    clientProfileId: null,
    company: null,
    contact: null,
    email: null,
    phone: null,
    contractTitle: null,
    contractNumber: null,
    assignedTo: null,
  };
  if (input.contractId) {
    let { data: contract, error } = await a.svc
      .from("contracts")
      .select(
        "id,org_id,title,contract_number,tracking_id,client_id,client_email," +
          "crm_contact_id,source_crm_contact_id,owner_id,entity_name,status"
      )
      .eq("id", input.contractId)
      .maybeSingle();
    if (error) {
      ({ data: contract, error } = await a.svc
        .from("contracts")
        .select("id,org_id,title,contract_number,tracking_id,client_id,owner_id,status")
        .eq("id", input.contractId)
        .maybeSingle());
    }
    if (error || !contract) return null;
    if (!a.isPlatformAdmin && contract.org_id !== a.organizationId)
      return null;
    if (
      a.isManager &&
      !a.isPlatformAdmin &&
      !a.isOrgAdmin &&
      contract.owner_id !== a.user.id
    )
      return null;
    ctx.orgId = contract.org_id ?? ctx.orgId;
    ctx.contractId = contract.id;
    ctx.contractTitle = contract.title ?? null;
    ctx.contractNumber =
      contract.contract_number ?? contract.tracking_id ?? null;
    ctx.clientProfileId = contract.client_id ?? null;
    ctx.email = contract.client_email ?? null;
    ctx.company = contract.entity_name ?? null;
    ctx.assignedTo = contract.owner_id ?? null;
    ctx.crmContactId =
      contract.crm_contact_id ?? contract.source_crm_contact_id ?? null;
  }
  const crmId = input.crmContactId ?? ctx.crmContactId;
  if (crmId) {
    const { data: crm, error } = await a.svc
      .from("crm_contacts")
      .select("id,org_id,name,company,email,phone,owner_id")
      .eq("id", crmId)
      .maybeSingle();
    if (error || !crm) {
      if (input.crmContactId) return null; // explicitly named, not found
    } else {
      if (!a.isPlatformAdmin && crm.org_id !== a.organizationId) {
        if (input.crmContactId) return null;
      } else {
        ctx.crmContactId = crm.id;
        ctx.orgId = ctx.orgId ?? crm.org_id;
        ctx.company = ctx.company ?? crm.company ?? null;
        ctx.contact = crm.name ?? null;
        ctx.email = ctx.email ?? crm.email ?? null;
        ctx.phone = crm.phone ?? null;
        ctx.assignedTo = ctx.assignedTo ?? crm.owner_id ?? null;
      }
    }
  }
  if (!ctx.clientProfileId && ctx.email) {
    ctx.clientProfileId = await profileIdForEmail(a.svc, ctx.email);
  }
  if (ctx.clientProfileId && (!ctx.contact || !ctx.email)) {
    const { data: profile } = await a.svc
      .from("profiles")
      .select("full_name,email,phone,company")
      .eq("id", ctx.clientProfileId)
      .maybeSingle();
    if (profile) {
      ctx.contact = ctx.contact ?? profile.full_name ?? null;
      ctx.email = ctx.email ?? profile.email ?? null;
      ctx.phone = ctx.phone ?? profile.phone ?? null;
      ctx.company = ctx.company ?? profile.company ?? null;
    }
  }
  return ctx;
}

export function clientAgreementPdfInputFor(
  agreement: any,
  overrides: Partial<ClientAgreementPdfInput> = {}
): ClientAgreementPdfInput {
  return {
    title: agreement.title,
    body: agreement.body,
    docKind: agreement.doc_kind,
    status: agreement.status,
    sentAt: agreement.sent_at,
    signerName: agreement.signer_name,
    signerTitle: agreement.signer_title,
    signerEmail: agreement.signer_email,
    signedAt: agreement.signed_at,
    signedIp: agreement.signed_ip,
    primeSignerName: agreement.prime_signer_name,
    primeSignerTitle: agreement.prime_signer_title,
    primeSignedAt: agreement.prime_signed_at,
    client: {
      companyName: agreement.client_company,
      contactName: agreement.client_contact,
      email: agreement.client_email ?? agreement.recipient_email,
      phone: agreement.client_phone,
      contractTitle: agreement.contract_title,
      contractNumber: agreement.contract_number,
    },
    ...overrides,
  };
}

/** Branded PDF as an email attachment; null on failure (never blocks). */
export async function clientAgreementPdfAttachment(
  input: ClientAgreementPdfInput
): Promise<{ filename: string; content: Buffer } | null> {
  try {
    let logoDataUrl: string | null = null;
    try {
      const res = await fetch(`${siteBaseUrl()}/logo.png`);
      if (res.ok) {
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length < 2_000_000)
          logoDataUrl = `data:image/png;base64,${buf.toString("base64")}`;
      }
    } catch {
      /* text branding fallback */
    }
    const doc = createClientAgreementPdf({ ...input, logoDataUrl });
    return {
      filename: clientAgreementPdfFilename(
        input.client.companyName,
        input.docKind,
        input.status === "signed"
      ),
      content: Buffer.from(doc.output("arraybuffer")),
    };
  } catch (e) {
    console.error(
      "[client-agreement-pdf] attachment failed:",
      e instanceof Error ? e.message : e
    );
    return null;
  }
}

/**
 * Issue (rotate) the countersign token and email the client the signed
 * link + prime-signed PDF. Caller has already stamped the iVIbeZ
 * signature. Throws on contractor recipient / DB error.
 */
export async function issueAndEmailClientAgreement(
  a: InvoiceAccess,
  agreement: any
): Promise<{ emailStatus: string; expiresAt: string }> {
  const email = String(agreement.recipient_email ?? "")
    .trim()
    .toLowerCase();
  if (await emailIsContractor(a.svc, email)) {
    throw new Error(
      "That email belongs to a contractor. Client agreements are never sent to contractor logins."
    );
  }
  const rawToken = generateAccessToken();
  const expiresAt = new Date(
    Date.now() + accessTokenTtlDays() * 24 * 60 * 60 * 1000
  ).toISOString();
  const sentAt = new Date().toISOString();
  const { error } = await a.svc
    .from("client_agreements")
    .update({
      token_hash: hashAccessToken(rawToken),
      token_expires_at: expiresAt,
      recipient_email: email,
      status: "sent",
      sent_by: a.user.id,
      sent_at: sentAt,
      updated_at: sentAt,
    })
    .eq("id", agreement.id);
  if (error) throw new Error(clientAgreementMigrationHint(error.message));

  const signUrl = `${siteBaseUrl()}/client-agreement/${rawToken}`;
  const attachment = await clientAgreementPdfAttachment(
    clientAgreementPdfInputFor(agreement, { status: "sent", sentAt })
  );
  const emailStatus = await sendRenderedEmail({
    attachments: attachment ? [attachment] : undefined,
    to: email,
    email: clientAgreementSentEmail({
      name: agreement.client_contact,
      title: agreement.title,
      company: agreement.client_company,
      contractTitle: agreement.contract_title,
      signUrl,
      expiresAt,
      primeSignerName: agreement.prime_signer_name,
      primeSignedAt: agreement.prime_signed_at,
    }),
    template: "client_agreement_sent",
    organizationId: agreement.org_id,
    sentBy: a.user.id,
    sentByEmail: a.user.email ?? a.profile?.email ?? null,
    redactValues: [rawToken, signUrl],
    relatedType: "client_agreement",
    relatedId: agreement.id,
    crmContactId: agreement.crm_contact_id ?? null,
    recipientProfileId: agreement.client_profile_id ?? null,
  });
  if (agreement.client_profile_id) {
    await createNotifications(a.svc, {
      orgId: agreement.org_id,
      userIds: [agreement.client_profile_id],
      title: `Please countersign your ${agreement.title}`,
      body: `${clientAgreementKindLabel(agreement.doc_kind)} signed by iVIbeZ — open your client portal to countersign.`,
      link: "/client",
      type: "client_agreement_sent",
      relatedType: "client_agreement",
      relatedId: agreement.id,
      actorId: a.user.id,
      excludeUserId: a.user.id,
    });
  }
  return { emailStatus, expiresAt };
}

export interface FiledClientAgreement {
  documentId: string;
  storagePath: string;
  filedAt: string;
  alreadyFiled: boolean;
}

/**
 * File the final fully-signed PDF into client documents (private
 * `contracts` bucket + client_documents row, client_visible = true so
 * the client sees it in their portal/documents). Idempotent: one final
 * copy per agreement (unique index on client_agreement_id).
 */
export async function fileFinalClientAgreementCopy(
  svc: any,
  agreement: any
): Promise<FiledClientAgreement> {
  const { data: existing } = await svc
    .from("client_documents")
    .select("id,storage_path,created_at")
    .eq("client_agreement_id", agreement.id)
    .maybeSingle();
  if (existing?.id) {
    const filedAt =
      agreement.final_filed_at ??
      existing.created_at ??
      new Date().toISOString();
    if (agreement.final_document_id !== existing.id) {
      await svc
        .from("client_agreements")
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

  const attachment = await clientAgreementPdfAttachment(
    clientAgreementPdfInputFor(agreement, { status: "signed" })
  );
  if (!attachment)
    throw new Error("Could not generate the signed agreement PDF.");

  const orgSegment = agreement.org_id ?? "no-org";
  const contractSegment = agreement.contract_id ?? "client-agreements";
  const storagePath =
    `${orgSegment}/${contractSegment}/client-agreement-${agreement.id}-signed.pdf`;
  const { error: upErr } = await svc.storage
    .from(CONTRACT_ATTACHMENTS_BUCKET)
    .upload(storagePath, attachment.content, {
      contentType: "application/pdf",
      upsert: true, // deterministic path: a retry overwrites its own copy
    });
  if (upErr) throw new Error(`Final copy upload failed: ${upErr.message}`);

  const filedAt = new Date().toISOString();
  const row: Record<string, unknown> = {
    org_id: agreement.org_id,
    client_id: agreement.client_profile_id ?? null,
    client_email: agreement.recipient_email ?? agreement.client_email,
    crm_contact_id: agreement.crm_contact_id ?? null,
    contract_id: agreement.contract_id ?? null,
    client_agreement_id: agreement.id,
    title: `${agreement.title} — fully signed${
      agreement.client_company ? ` (${agreement.client_company})` : ""
    }`.slice(0, 300),
    file_url: null, // private bucket: signed URL minted at read time
    doc_type: "signed client agreement",
    created_by: agreement.prime_signed_by ?? null,
    client_visible: true,
    storage_bucket: CONTRACT_ATTACHMENTS_BUCKET,
    storage_path: storagePath,
  };
  const { data: doc, error: insErr } = await svc
    .from("client_documents")
    .insert(row)
    .select("id,storage_path,created_at")
    .single();
  if (insErr) {
    // Unique-index race: another request filed it first.
    const { data: raced } = await svc
      .from("client_documents")
      .select("id,storage_path,created_at")
      .eq("client_agreement_id", agreement.id)
      .maybeSingle();
    if (raced?.id) {
      return {
        documentId: raced.id,
        storagePath: raced.storage_path,
        filedAt: raced.created_at ?? filedAt,
        alreadyFiled: true,
      };
    }
    throw new Error(
      `Final copy record failed: ${clientAgreementMigrationHint(insErr.message)}`
    );
  }

  const { error: linkErr } = await svc
    .from("client_agreements")
    .update({
      final_document_id: doc.id,
      final_storage_path: storagePath,
      final_filed_at: filedAt,
      updated_at: filedAt,
    })
    .eq("id", agreement.id);
  if (linkErr) throw new Error(`Final copy link failed: ${linkErr.message}`);

  return {
    documentId: doc.id,
    storagePath,
    filedAt,
    alreadyFiled: false,
  };
}

export async function loadClientAgreement(
  svc: any,
  id: string
): Promise<any | null> {
  const { data, error } = await svc
    .from("client_agreements")
    .select(CLIENT_AGREEMENT_COLUMNS)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(clientAgreementMigrationHint(error.message));
  return data ?? null;
}
