/* eslint-disable @typescript-eslint/no-explicit-any -- contractor_agreements 0021 tables are not in the generated Database types yet. */
// app/api/contractor-agreements — sample subcontractor agreement:
// template editing + sending for e-signature (migration 0021).
// Admin only (platform or org owner/admin).
//
//   GET    ?contractorId=<id> -> { template, agreements }  template is
//          the org's saved version, or the built-in sample (isSample)
//   PUT    { title, body }    -> save the org's editable template
//          (version increments; already-sent agreements keep snapshots)
//   POST   { contractorId, primeSignerName, primeSignerTitle?,
//            primeAgree: true } -> admin signs for iVIbeZ FIRST
//          (name/title/date/IP snapshotted on the agreement), then
//          create snapshot + hashed 30-day countersign token + email
//          the contractor a no-login /agreement/<token> link with the
//          prime-signed PDF attached (Email Log tracked, token
//          redacted from the stored copy). No prime signature, no send
//          (also enforced by the 0022 guard trigger).
//   PATCH  { id, action: "resend"|"revoke"|"file_final" } -> resend
//          rotates the token (old link dies) and re-emails; a legacy
//          agreement sent before 0022 must be prime-signed in the same
//          request (primeSignerName + primeAgree). revoke kills the
//          link. file_final (signed agreements) re-files the final
//          fully-signed PDF into the contractor portal if needed.
import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { authenticateInvoiceCaller, type InvoiceAccess } from "@/lib/invoices/access";
import {
  CONTRACTOR_AGREEMENT_COLUMNS,
  SAMPLE_AGREEMENT_BODY,
  SAMPLE_AGREEMENT_TITLE,
} from "@/lib/contractor-documents";
import { contractorAgreementSentEmail, siteBaseUrl } from "@/lib/email/templates";
import { sendRenderedEmail } from "@/lib/email/send";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { capString, isEmail, isUuid } from "@/lib/security/validate";
import { emailIsClient } from "@/lib/clients/isolation";
import { fillAgreementVariables } from "@/lib/agreement-pdf";
import { agreementPdfAttachment } from "@/lib/agreement-attachment";
import {
  agreementPdfInputFor,
  fileFinalAgreementCopy,
} from "@/lib/agreement-final-copy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function hashAgreementToken(token: string): string {
  return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

function migrationHint(message: string): string {
  const m = message.toLowerCase();
  if (
    (m.includes("contractor_agreement") || m.includes("prime_signer") ||
      m.includes("prime_signed") || m.includes("final_document") ||
      m.includes("agreement_id")) &&
    (m.includes("does not exist") || m.includes("schema cache") ||
      m.includes("could not find"))
  ) {
    return "Contractor agreements are not set up yet — run supabase/migrations/0021_contractor_documents.sql and 0022_agreement_admin_sign_first.sql in this Supabase project (ivibez-test first, then production), then retry.";
  }
  return message;
}

function requireAdmin(a: InvoiceAccess): NextResponse | null {
  if (a.isPlatformAdmin || a.isOrgAdmin) return null;
  return NextResponse.json(
    { error: "Only an owner or admin can manage contractor agreements" },
    { status: 403 }
  );
}

function clientIp(req: NextRequest): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim().slice(0, 64);
  return (req.headers.get("x-real-ip") ?? "unknown").slice(0, 64);
}

/** The admin's prime signature from a send/resend request. Signing
 *  first is mandatory: typed full legal name + explicit agreement. */
function parsePrimeSignature(
  body: any
): { name: string; title: string | null } | { error: string } {
  const name = capString(body?.primeSignerName, 200);
  if (!name || name.split(/\s+/).length < 2) {
    return {
      error:
        "Sign for iVIbeZ first: type your full legal name in the signature panel before sending.",
    };
  }
  if (body?.primeAgree !== true) {
    return {
      error:
        "Check the box confirming you sign this agreement for iVIbeZ Solutions LLC before sending.",
    };
  }
  return { name, title: capString(body?.primeSignerTitle, 100) || null };
}

async function loadContractor(svc: any, id: string) {
  const { data, error } = await svc
    .from("contractors")
    .select("id,org_id,profile_id,company_name,contact_name,email,phone,trade")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(migrationHint(error.message));
  return data ?? null;
}

function canAdminContractor(a: InvoiceAccess, contractor: any): boolean {
  return (
    a.isPlatformAdmin ||
    Boolean(a.isOrgAdmin && contractor.org_id && contractor.org_id === a.organizationId)
  );
}

async function loadTemplate(svc: any, orgId: string | null) {
  if (!orgId) return null;
  const { data, error } = await svc
    .from("contractor_agreement_templates")
    .select("id,org_id,title,body,version,updated_at,prime_signer_name,prime_signer_title")
    .eq("org_id", orgId)
    .maybeSingle();
  if (error) throw new Error(migrationHint(error.message));
  return data ?? null;
}

/** Client isolation: a subcontractor signing link is never sent to
 *  a client login address (mirror of client links vs contractors). */
async function clientRecipientError(a: InvoiceAccess, contractor: any): Promise<NextResponse | null> {
  if (contractor.email && await emailIsClient(a.svc, contractor.email)) {
    return NextResponse.json(
      { error: "That contractor email belongs to a client login. A client cannot also sign as a contractor — use a different email for the contractor record." },
      { status: 409 }
    );
  }
  return null;
}

async function issueAndEmail(
  a: InvoiceAccess,
  agreement: any,
  contractor: any
): Promise<{ emailStatus: string; expiresAt: string }> {
  const rawToken = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  const { error } = await a.svc
    .from("contractor_agreements")
    .update({
      token_hash: hashAgreementToken(rawToken),
      token_expires_at: expiresAt,
      recipient_email: contractor.email,
      status: "sent",
      sent_by: a.user.id,
      sent_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", agreement.id);
  if (error) throw new Error(migrationHint(error.message));

  const signUrl = `${siteBaseUrl()}/agreement/${rawToken}`;
  const attachment = await agreementPdfAttachment(
    agreementPdfInputFor(agreement, contractor, {
      status: "sent",
      sentAt: new Date().toISOString(),
    })
  );
  const emailStatus = await sendRenderedEmail({
    attachments: attachment ? [attachment] : undefined,
    to: contractor.email,
    email: contractorAgreementSentEmail({
      name: contractor.contact_name,
      title: agreement.title,
      signUrl,
      expiresAt,
      primeSignerName: agreement.prime_signer_name,
      primeSignedAt: agreement.prime_signed_at,
    }),
    template: "contractor_agreement_sent",
    organizationId: contractor.org_id,
        relatedType: "contractor", relatedId: contractor.id,
        recipientProfileId: contractor.profile_id ?? null,
    sentBy: a.user.id,
    sentByEmail: a.user.email ?? null,
    redactValues: [rawToken],
  });
  return { emailStatus, expiresAt };
}

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateInvoiceCaller(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    const denied = requireAdmin(a);
    if (denied) return denied;
    const contractorId = req.nextUrl.searchParams.get("contractorId") ?? "";
    if (!isUuid(contractorId)) {
      return NextResponse.json({ error: "contractorId is required" }, { status: 400 });
    }
    const contractor = await loadContractor(a.svc, contractorId);
    if (!contractor || !canAdminContractor(a, contractor)) {
      return NextResponse.json({ error: "Contractor not found" }, { status: 404 });
    }
    const [template, agreementsRes] = await Promise.all([
      loadTemplate(a.svc, contractor.org_id),
      a.svc
        .from("contractor_agreements")
        .select(CONTRACTOR_AGREEMENT_COLUMNS)
        .eq("contractor_id", contractor.id)
        .order("created_at", { ascending: false }),
    ]);
    if (agreementsRes.error) {
      return NextResponse.json(
        { error: migrationHint(agreementsRes.error.message) },
        { status: 500 }
      );
    }
    return NextResponse.json({
      ok: true,
      template: template
        ? { ...template, isSample: false }
        : {
            id: null,
            org_id: contractor.org_id,
            title: SAMPLE_AGREEMENT_TITLE,
            body: SAMPLE_AGREEMENT_BODY,
            version: 0,
            prime_signer_name: null,
            prime_signer_title: null,
            isSample: true,
          },
      suggestedPrimeSigner: {
        name:
          template?.prime_signer_name ?? a.profile?.full_name ?? "",
        title: template?.prime_signer_title ?? "",
      },
      agreements: agreementsRes.data ?? [],
    });
  } catch (e) {
    console.error("[contractor-agreements] GET:", e instanceof Error ? e.message : e);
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
    const denied = requireAdmin(a);
    if (denied) return denied;
    const body = await req.json().catch(() => null);
    const title = capString(body?.title, 200) || SAMPLE_AGREEMENT_TITLE;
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
        { error: "The agreement text looks too short — paste the full agreement." },
        { status: 400 }
      );
    }
    if (text.length > 60000) {
      return NextResponse.json({ error: "Agreement text is too long." }, { status: 400 });
    }
    const primeSignerName = capString(body?.primeSignerName, 200) || null;
    const primeSignerTitle = capString(body?.primeSignerTitle, 100) || null;
    const existing = await loadTemplate(a.svc, orgId);
    const { data, error } = await a.svc
      .from("contractor_agreement_templates")
      .upsert(
        {
          org_id: orgId,
          title,
          body: text,
          version: (existing?.version ?? 0) + 1,
          prime_signer_name: primeSignerName ?? existing?.prime_signer_name ?? null,
          prime_signer_title: primeSignerTitle ?? existing?.prime_signer_title ?? null,
          updated_by: a.user.id,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "org_id" }
      )
      .select("id,org_id,title,body,version,updated_at,prime_signer_name,prime_signer_title")
      .single();
    if (error) {
      return NextResponse.json({ error: migrationHint(error.message) }, { status: 500 });
    }
    return NextResponse.json({ ok: true, template: { ...data, isSample: false } });
  } catch (e) {
    console.error("[contractor-agreements] PUT:", e instanceof Error ? e.message : e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Could not save the template" },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/contractor-agreements", 30))) {
      return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    }
    const auth = await authenticateInvoiceCaller(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    const denied = requireAdmin(a);
    if (denied) return denied;
    const body = await req.json().catch(() => null);
    const contractorId = typeof body?.contractorId === "string" ? body.contractorId : "";
    if (!isUuid(contractorId)) {
      return NextResponse.json({ error: "contractorId is required" }, { status: 400 });
    }
    const contractor = await loadContractor(a.svc, contractorId);
    if (!contractor || !canAdminContractor(a, contractor)) {
      return NextResponse.json({ error: "Contractor not found" }, { status: 404 });
    }
    if (!contractor.email || !isEmail(contractor.email)) {
      return NextResponse.json(
        { error: "Add the contractor's email address first — the signing link is emailed to them." },
        { status: 400 }
      );
    }
    const clientErr = await clientRecipientError(a, contractor);
    if (clientErr) return clientErr;
    const prime = parsePrimeSignature(body);
    if ("error" in prime) {
      return NextResponse.json({ error: prime.error }, { status: 400 });
    }
    const primeSignedAt = new Date().toISOString();
    const template = await loadTemplate(a.svc, contractor.org_id);
    const { data: agreement, error } = await a.svc
      .from("contractor_agreements")
      .insert({
        org_id: contractor.org_id,
        contractor_id: contractor.id,
        template_id: template?.id ?? null,
        title: template?.title ?? SAMPLE_AGREEMENT_TITLE,
        body: fillAgreementVariables(template?.body ?? SAMPLE_AGREEMENT_BODY, {
          companyName: contractor.company_name, contactName: contractor.contact_name,
          email: contractor.email, phone: contractor.phone, trade: contractor.trade,
        }),
        status: "sent",
        recipient_email: contractor.email,
        sent_by: a.user.id,
        // Prime signature, stamped before the email goes out.
        prime_signer_name: prime.name,
        prime_signer_title: prime.title,
        prime_signer_email: a.user.email ?? null,
        prime_signed_by: a.user.id,
        prime_signed_at: primeSignedAt,
        prime_signed_ip: clientIp(req),
      })
      .select(CONTRACTOR_AGREEMENT_COLUMNS)
      .single();
    if (error) {
      return NextResponse.json({ error: migrationHint(error.message) }, { status: 500 });
    }
    const { emailStatus, expiresAt } = await issueAndEmail(a, agreement, contractor);
    return NextResponse.json({ ok: true, agreement, emailStatus, expiresAt });
  } catch (e) {
    console.error("[contractor-agreements] POST:", e instanceof Error ? e.message : e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Could not send the agreement" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  try {
    if (!(await checkRateLimit(req, "PATCH:/api/contractor-agreements", 30))) {
      return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    }
    const auth = await authenticateInvoiceCaller(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    const denied = requireAdmin(a);
    if (denied) return denied;
    const body = await req.json().catch(() => null);
    const id = typeof body?.id === "string" ? body.id : "";
    const action = body?.action;
    if (!isUuid(id) || !["resend", "revoke", "file_final"].includes(action)) {
      return NextResponse.json(
        { error: "id and action (resend, revoke or file_final) are required" },
        { status: 400 }
      );
    }
    const { data: agreement, error } = await a.svc
      .from("contractor_agreements")
      .select(CONTRACTOR_AGREEMENT_COLUMNS)
      .eq("id", id)
      .maybeSingle();
    if (error) {
      return NextResponse.json({ error: migrationHint(error.message) }, { status: 500 });
    }
    if (!agreement) {
      return NextResponse.json({ error: "Agreement not found" }, { status: 404 });
    }
    const contractor = await loadContractor(a.svc, agreement.contractor_id);
    if (!contractor || !canAdminContractor(a, contractor)) {
      return NextResponse.json({ error: "Agreement not found" }, { status: 404 });
    }
    if (action === "file_final") {
      if (agreement.status !== "signed") {
        return NextResponse.json(
          { error: "The final copy is filed once the contractor countersigns." },
          { status: 409 }
        );
      }
      try {
        const filed = await fileFinalAgreementCopy(a.svc, agreement, contractor);
        return NextResponse.json({ ok: true, status: "signed", finalCopy: filed });
      } catch (e) {
        return NextResponse.json(
          { error: e instanceof Error ? migrationHint(e.message) : "Could not file the final copy" },
          { status: 500 }
        );
      }
    }
    if (agreement.status === "signed") {
      return NextResponse.json(
        { error: "This agreement is already signed and cannot be resent or revoked." },
        { status: 409 }
      );
    }
    if (action === "revoke") {
      const { error: upErr } = await a.svc
        .from("contractor_agreements")
        .update({
          status: "revoked",
          token_hash: null,
          token_expires_at: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", id);
      if (upErr) {
        return NextResponse.json({ error: migrationHint(upErr.message) }, { status: 500 });
      }
      return NextResponse.json({ ok: true, status: "revoked" });
    }
    // resend — legacy agreements sent before prime-sign-first must be
    // signed for iVIbeZ in this same request before re-emailing.
    if (!agreement.prime_signed_at) {
      const clientErr = await clientRecipientError(a, contractor);
    if (clientErr) return clientErr;
    const prime = parsePrimeSignature(body);
      if ("error" in prime) {
        return NextResponse.json({ error: prime.error }, { status: 400 });
      }
      const primeSignedAt = new Date().toISOString();
      const { error: primeErr } = await a.svc
        .from("contractor_agreements")
        .update({
          prime_signer_name: prime.name,
          prime_signer_title: prime.title,
          prime_signer_email: a.user.email ?? null,
          prime_signed_by: a.user.id,
          prime_signed_at: primeSignedAt,
          prime_signed_ip: clientIp(req),
          updated_at: primeSignedAt,
        })
        .eq("id", id);
      if (primeErr) {
        return NextResponse.json({ error: migrationHint(primeErr.message) }, { status: 500 });
      }
      agreement.prime_signer_name = prime.name;
      agreement.prime_signer_title = prime.title;
      agreement.prime_signed_at = primeSignedAt;
    }
    if (!contractor.email || !isEmail(contractor.email)) {
      return NextResponse.json(
        { error: "Add the contractor's email address first." },
        { status: 400 }
      );
    }
    const clientErr = await clientRecipientError(a, contractor);
    if (clientErr) return clientErr;
    const { emailStatus, expiresAt } = await issueAndEmail(a, agreement, contractor);
    return NextResponse.json({ ok: true, status: "sent", emailStatus, expiresAt });
  } catch (e) {
    console.error("[contractor-agreements] PATCH:", e instanceof Error ? e.message : e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Could not update the agreement" },
      { status: 500 }
    );
  }
}
