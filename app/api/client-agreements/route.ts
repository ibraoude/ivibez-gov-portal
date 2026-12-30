/* eslint-disable @typescript-eslint/no-explicit-any -- client_agreements
   tables are not in the generated Database types yet. */
// app/api/client-agreements — client MSA/SOW e-sign (admin tracking).
//
//   GET    ?contractId=|?crmContactId=|?status=  -> { templates,
//          agreements } scoped by the visibility matrix (admin all in
//          org, manager assigned only, client own only, employee and
//          contractor none). Templates are admin-only (null otherwise);
//          sample MSA/SOW returned with isSample until the org saves.
//   PUT    { docKind, title, body, primeSignerName?, primeSignerTitle? }
//          -> save the org's editable template text (admin only;
//          formatting/branding stays locked in the PDF generator).
//   POST   { docKind, contractId?|crmContactId?, email?, company?,
//            contact?, primeSignerName, primeSignerTitle?,
//            primeAgree: true } -> admin signs for iVIbeZ FIRST, then
//            snapshot + signed-link email to the client (no login,
//            prime-signed PDF attached, Email Log tracked).
//   PATCH  { id, action: "resend"|"revoke"|"file_final" } -> resend
//          rotates the token (old link dies); revoke kills it;
//          file_final re-files the signed PDF into client documents.
import { NextRequest, NextResponse } from "next/server";
import { authenticateInvoiceCaller } from "@/lib/invoices/access";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { capString, isEmail, isUuid } from "@/lib/security/validate";
import { emailIsContractor } from "@/lib/contractors/isolation";
import {
  CLIENT_AGREEMENT_COLUMNS,
  CLIENT_AGREEMENT_KINDS,
  SAMPLE_CLIENT_AGREEMENTS,
  fillClientAgreementVariables,
  type ClientAgreementKind,
} from "@/lib/client-agreements/content";
import {
  canViewClientRow,
  clientAgreementMigrationHint,
  clientIp,
  fileFinalClientAgreementCopy,
  issueAndEmailClientAgreement,
  loadClientAgreement,
  loadClientContext,
  requireClientAdmin,
} from "@/lib/client-agreements/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function parseKind(v: unknown): ClientAgreementKind | null {
  return CLIENT_AGREEMENT_KINDS.some((k) => k.value === v)
    ? (v as ClientAgreementKind)
    : null;
}

async function loadTemplates(svc: any, orgId: string | null) {
  const samples = CLIENT_AGREEMENT_KINDS.map(({ value }) => ({
    id: null,
    org_id: orgId,
    doc_kind: value,
    title: SAMPLE_CLIENT_AGREEMENTS[value].title,
    body: SAMPLE_CLIENT_AGREEMENTS[value].body,
    version: 0,
    prime_signer_name: null,
    prime_signer_title: null,
    isSample: true,
  }));
  if (!orgId) return samples;
  const { data, error } = await svc
    .from("client_agreement_templates")
    .select(
      "id,org_id,doc_kind,title,body,version,updated_at,prime_signer_name,prime_signer_title"
    )
    .eq("org_id", orgId);
  if (error) throw new Error(clientAgreementMigrationHint(error.message));
  return samples.map((s) => {
    const saved = (data ?? []).find((t: any) => t.doc_kind === s.doc_kind);
    return saved ? { ...saved, isSample: false } : s;
  });
}

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateInvoiceCaller(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    if (a.isContractor) {
      return NextResponse.json({ error: "Not available" }, { status: 403 });
    }
    const contractId = req.nextUrl.searchParams.get("contractId");
    const crmContactId = req.nextUrl.searchParams.get("crmContactId");
    const status = req.nextUrl.searchParams.get("status");

    let q = a.svc
      .from("client_agreements")
      .select(CLIENT_AGREEMENT_COLUMNS)
      .order("created_at", { ascending: false })
      .limit(200);
    if (!a.isPlatformAdmin) {
      if (a.isOrgAdmin || a.isManager) {
        q = q.eq("org_id", a.organizationId);
        if (a.isManager && !a.isOrgAdmin) q = q.eq("assigned_to", a.user.id);
      } else {
        // Client own only (employee/auditor/viewer get nothing: the
        // profile/email match below plus role check in canViewClientRow
        // filters them out; scope the query to their own rows anyway).
        const email = (a.profile?.email ?? a.user.email ?? "")
          .trim()
          .toLowerCase()
          .replaceAll("%", "\\%")
          .replaceAll("_", "\\_");
        q = email
          ? q.or(
              `client_profile_id.eq.${a.user.id},recipient_email.ilike.${email},client_email.ilike.${email}`
            )
          : q.eq("client_profile_id", a.user.id);
      }
    }
    if (contractId && isUuid(contractId)) q = q.eq("contract_id", contractId);
    if (crmContactId && isUuid(crmContactId))
      q = q.eq("crm_contact_id", crmContactId);
    if (status) q = q.eq("status", status.slice(0, 30));

    const { data, error } = await q;
    if (error) {
      return NextResponse.json(
        { error: clientAgreementMigrationHint(error.message) },
        { status: 500 }
      );
    }
    const agreements = (data ?? []).filter((row: any) =>
      canViewClientRow(a, row)
    );
    const isAdmin = a.isPlatformAdmin || a.isOrgAdmin;
    return NextResponse.json({
      ok: true,
      templates: isAdmin
        ? await loadTemplates(a.svc, a.organizationId)
        : null,
      suggestedPrimeSigner: isAdmin
        ? { name: a.profile?.full_name ?? "", title: "" }
        : null,
      agreements,
    });
  } catch (e) {
    console.error(
      "[client-agreements] GET:",
      e instanceof Error ? e.message : e
    );
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Could not load agreements" },
      { status: 500 }
    );
  }
}

export async function PUT(req: NextRequest) {
  try {
    const auth = await authenticateInvoiceCaller(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    const denied = requireClientAdmin(a);
    if (denied) return denied;
    const body = await req.json().catch(() => null);
    const docKind = parseKind(body?.docKind);
    if (!docKind) {
      return NextResponse.json(
        { error: "docKind must be msa or sow" },
        { status: 400 }
      );
    }
    const title =
      capString(body?.title, 200) || SAMPLE_CLIENT_AGREEMENTS[docKind].title;
    const text = typeof body?.body === "string" ? body.body.trim() : "";
    const orgId =
      typeof body?.orgId === "string" && isUuid(body.orgId) && a.isPlatformAdmin
        ? body.orgId
        : a.organizationId;
    if (!orgId) {
      return NextResponse.json(
        { error: "Your account has no organization yet." },
        { status: 400 }
      );
    }
    if (text.length < 200) {
      return NextResponse.json(
        { error: "The agreement text looks too short — paste the full text." },
        { status: 400 }
      );
    }
    if (text.length > 60000) {
      return NextResponse.json(
        { error: "Agreement text is too long." },
        { status: 400 }
      );
    }
    const templates = await loadTemplates(a.svc, orgId);
    const existing = templates.find((t) => t.doc_kind === docKind);
    const { data, error } = await a.svc
      .from("client_agreement_templates")
      .upsert(
        {
          org_id: orgId,
          doc_kind: docKind,
          title,
          body: text,
          version: (existing?.version ?? 0) + 1,
          prime_signer_name:
            capString(body?.primeSignerName, 200) ??
            existing?.prime_signer_name ??
            null,
          prime_signer_title:
            capString(body?.primeSignerTitle, 100) ??
            existing?.prime_signer_title ??
            null,
          updated_by: a.user.id,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "org_id,doc_kind" }
      )
      .select(
        "id,org_id,doc_kind,title,body,version,updated_at,prime_signer_name,prime_signer_title"
      )
      .single();
    if (error) {
      return NextResponse.json(
        { error: clientAgreementMigrationHint(error.message) },
        { status: 500 }
      );
    }
    return NextResponse.json({
      ok: true,
      template: { ...data, isSample: false },
    });
  } catch (e) {
    console.error(
      "[client-agreements] PUT:",
      e instanceof Error ? e.message : e
    );
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Could not save the template" },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/client-agreements", 30))) {
      return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    }
    const auth = await authenticateInvoiceCaller(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    const denied = requireClientAdmin(a);
    if (denied) return denied;
    const body = await req.json().catch(() => null);
    const docKind = parseKind(body?.docKind) ?? "msa";
    const contractId =
      typeof body?.contractId === "string" && isUuid(body.contractId)
        ? body.contractId
        : null;
    const crmContactId =
      typeof body?.crmContactId === "string" && isUuid(body.crmContactId)
        ? body.crmContactId
        : null;
    if (!contractId && !crmContactId && !isEmail(body?.email)) {
      return NextResponse.json(
        {
          error:
            "Pick a contract or CRM client, or enter the client's email address.",
        },
        { status: 400 }
      );
    }
    // Admin signs for iVIbeZ first — mandatory before any send.
    const primeName = capString(body?.primeSignerName, 200);
    if (!primeName || primeName.split(/\s+/).length < 2) {
      return NextResponse.json(
        {
          error:
            "Sign for iVIbeZ first: type your full legal name in the signature panel before sending.",
        },
        { status: 400 }
      );
    }
    if (body?.primeAgree !== true) {
      return NextResponse.json(
        {
          error:
            "Check the box confirming you sign this agreement for iVIbeZ Solutions LLC before sending.",
        },
        { status: 400 }
      );
    }

    const ctx = await loadClientContext(a, { contractId, crmContactId });
    if (!ctx) {
      return NextResponse.json(
        { error: "Contract or client not found" },
        { status: 404 }
      );
    }
    const email = (
      capString(body?.email, 254) ??
      ctx.email ??
      ""
    )
      .trim()
      .toLowerCase();
    if (!isEmail(email)) {
      return NextResponse.json(
        {
          error:
            "Add the client's email address first — the signing link is emailed to them.",
        },
        { status: 400 }
      );
    }
    const callerEmail = (a.profile?.email ?? a.user.email ?? "")
      .trim()
      .toLowerCase();
    if (email === callerEmail) {
      return NextResponse.json(
        { error: "Agreements are sent to the client, not to your own email" },
        { status: 403 }
      );
    }
    if (await emailIsContractor(a.svc, email)) {
      return NextResponse.json(
        {
          error:
            "That email belongs to a contractor. Client agreements are never sent to contractor logins.",
        },
        { status: 403 }
      );
    }
    const orgId = ctx.orgId ?? a.organizationId;
    if (!orgId) {
      return NextResponse.json(
        { error: "No organization on your account" },
        { status: 400 }
      );
    }
    const company = capString(body?.company, 200) ?? ctx.company;
    const contact = capString(body?.contact, 200) ?? ctx.contact;
    const templates = await loadTemplates(a.svc, orgId);
    const template = templates.find((t) => t.doc_kind === docKind);
    const primeSignedAt = new Date().toISOString();
    const { data: agreement, error } = await a.svc
      .from("client_agreements")
      .insert({
        org_id: orgId,
        contract_id: ctx.contractId,
        crm_contact_id: ctx.crmContactId,
        client_profile_id: ctx.clientProfileId,
        template_id: template?.id ?? null,
        doc_kind: docKind,
        title: template?.title ?? SAMPLE_CLIENT_AGREEMENTS[docKind].title,
        body: fillClientAgreementVariables(
          template?.body ?? SAMPLE_CLIENT_AGREEMENTS[docKind].body,
          {
            companyName: company,
            contactName: contact,
            email,
            phone: ctx.phone,
            contractTitle: ctx.contractTitle,
            contractNumber: ctx.contractNumber,
          }
        ),
        client_company: company,
        client_contact: contact,
        client_email: email,
        client_phone: ctx.phone,
        contract_title: ctx.contractTitle,
        contract_number: ctx.contractNumber,
        status: "draft",
        assigned_to: ctx.assignedTo,
        recipient_email: email,
        created_by: a.user.id,
        // iVIbeZ signature, stamped before the email goes out.
        prime_signer_name: primeName,
        prime_signer_title: capString(body?.primeSignerTitle, 100),
        prime_signer_email: a.user.email ?? a.profile?.email ?? null,
        prime_signed_by: a.user.id,
        prime_signed_at: primeSignedAt,
        prime_signed_ip: clientIp(req),
      })
      .select(CLIENT_AGREEMENT_COLUMNS)
      .single();
    if (error) {
      return NextResponse.json(
        { error: clientAgreementMigrationHint(error.message) },
        { status: 500 }
      );
    }
    const { emailStatus, expiresAt } = await issueAndEmailClientAgreement(
      a,
      agreement
    );
    return NextResponse.json({
      ok: true,
      agreement: { ...agreement, status: "sent" },
      emailStatus,
      expiresAt,
    });
  } catch (e) {
    console.error(
      "[client-agreements] POST:",
      e instanceof Error ? e.message : e
    );
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Could not send the agreement" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  try {
    if (!(await checkRateLimit(req, "PATCH:/api/client-agreements", 30))) {
      return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    }
    const auth = await authenticateInvoiceCaller(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    if (a.isContractor || (!a.isPlatformAdmin && !a.isOrgAdmin && !a.isManager)) {
      return NextResponse.json(
        { error: "Only an owner, admin or assigned manager can do this" },
        { status: 403 }
      );
    }
    const body = await req.json().catch(() => null);
    const id = typeof body?.id === "string" ? body.id : "";
    const action = body?.action;
    if (!isUuid(id) || !["resend", "revoke", "file_final"].includes(action)) {
      return NextResponse.json(
        { error: "id and action (resend, revoke or file_final) are required" },
        { status: 400 }
      );
    }
    const agreement = await loadClientAgreement(a.svc, id);
    if (!agreement || !canViewClientRow(a, agreement)) {
      return NextResponse.json(
        { error: "Agreement not found" },
        { status: 404 }
      );
    }
    if (action === "file_final") {
      if (agreement.status !== "signed") {
        return NextResponse.json(
          { error: "The final copy is filed once the client countersigns." },
          { status: 409 }
        );
      }
      const filed = await fileFinalClientAgreementCopy(a.svc, agreement);
      return NextResponse.json({ ok: true, status: "signed", finalCopy: filed });
    }
    if (agreement.status === "signed") {
      return NextResponse.json(
        {
          error:
            "This agreement is already signed and cannot be resent or revoked.",
        },
        { status: 409 }
      );
    }
    if (action === "revoke") {
      const { error } = await a.svc
        .from("client_agreements")
        .update({
          status: "revoked",
          token_hash: null,
          token_expires_at: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", id);
      if (error) {
        return NextResponse.json(
          { error: clientAgreementMigrationHint(error.message) },
          { status: 500 }
        );
      }
      return NextResponse.json({ ok: true, status: "revoked" });
    }
    // resend — the iVIbeZ signature is already on the snapshot.
    if (!agreement.prime_signed_at) {
      return NextResponse.json(
        {
          error:
            "This agreement has no iVIbeZ signature yet — send a new one so you sign first.",
        },
        { status: 409 }
      );
    }
    const { emailStatus, expiresAt } = await issueAndEmailClientAgreement(
      a,
      agreement
    );
    return NextResponse.json({
      ok: true,
      status: "sent",
      emailStatus,
      expiresAt,
    });
  } catch (e) {
    console.error(
      "[client-agreements] PATCH:",
      e instanceof Error ? e.message : e
    );
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Could not update the agreement" },
      { status: 500 }
    );
  }
}
