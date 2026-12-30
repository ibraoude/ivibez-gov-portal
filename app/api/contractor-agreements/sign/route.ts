/* eslint-disable @typescript-eslint/no-explicit-any -- contractor_agreements 0021 table is not in the generated Database types yet. */
// app/api/contractor-agreements/sign — public e-sign endpoint for the
// emailed /agreement/<token> link (no account needed, same signed-link
// pattern as invoices/access links), plus the signed-in contractor
// portal path. The raw token is POSTed in the body, never a query
// string; only its SHA-256 hash is stored/compared.
//
//   POST { token, action: "view" }                 -> agreement to read
//   POST { token, action: "sign", signerName, agree: true }
//   POST { token, action: "decline", note? }
//   POST { agreementId, action: "sign"|"decline", ... }  (signed-in
//        contractor whose profile_id matches the contractor record)
//
// The agreement arrives already signed by iVIbeZ (prime, 0022); the
// contractor countersigns. Signing records typed legal name +
// timestamp + IP + user agent, flips contractors.agreement_signed
// (0021 trigger), kills the token, files the final fully-signed PDF
// into the contractor portal (contractor_documents, preview/download
// there and in admin), and emails the contractor a confirmation +
// admin an alert with the final PDF attached (Email Log tracked).
// A filing failure never undoes the signature — admin can re-file
// from the contractor record (PATCH action file_final).
import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { authenticateInvoiceCaller } from "@/lib/invoices/access";
import { CONTRACTOR_AGREEMENT_COLUMNS } from "@/lib/contractor-documents";
import {
  contractorAgreementDeclinedAdminEmail,
  contractorAgreementSignedAdminEmail,
  contractorAgreementSignedEmail,
} from "@/lib/email/templates";
import { ADMIN_EMAIL, sendRenderedEmail } from "@/lib/email/send";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { capString, isUuid } from "@/lib/security/validate";
import { emailIsClient } from "@/lib/clients/isolation";
import { agreementPdfAttachment } from "@/lib/agreement-attachment";
import {
  agreementPdfInputFor,
  fileFinalAgreementCopy,
} from "@/lib/agreement-final-copy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

function clientIp(req: NextRequest): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim().slice(0, 64);
  return (req.headers.get("x-real-ip") ?? "unknown").slice(0, 64);
}

const GENERIC_INVALID =
  "This signing link is invalid or has expired. Contact iVIbeZ Solutions and we will send you a new link.";

export async function POST(req: NextRequest) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/contractor-agreements/sign", 30))) {
      return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    }
    const body = await req.json().catch(() => null);
    const action = body?.action;
    if (!["view", "sign", "decline"].includes(action)) {
      return NextResponse.json({ error: "action is required" }, { status: 400 });
    }

    let svc: any;
    try {
      svc = createServiceClient();
    } catch {
      return NextResponse.json(
        { error: "Server configuration missing (SUPABASE_SERVICE_ROLE_KEY)" },
        { status: 500 }
      );
    }

    // Resolve the agreement: by emailed token, or by id for the
    // signed-in contractor portal.
    let agreement: any = null;
    const token = typeof body?.token === "string" ? body.token.trim() : "";
    const agreementId = typeof body?.agreementId === "string" ? body.agreementId : "";
    if (token) {
      if (!/^[a-f0-9]{64}$/i.test(token)) {
        return NextResponse.json({ error: GENERIC_INVALID }, { status: 404 });
      }
      const { data, error } = await svc
        .from("contractor_agreements")
        .select(`${CONTRACTOR_AGREEMENT_COLUMNS},token_hash`)
        .eq("token_hash", hashToken(token))
        .maybeSingle();
      if (error) {
        console.error("[agreement/sign] lookup:", error.message);
        return NextResponse.json(
          { error: "Agreements are not set up yet — migration 0021 may not be run." },
          { status: 500 }
        );
      }
      if (!data) return NextResponse.json({ error: GENERIC_INVALID }, { status: 404 });
      const expected = Buffer.from(String(data.token_hash ?? ""), "hex");
      const actual = Buffer.from(hashToken(token), "hex");
      if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
        return NextResponse.json({ error: GENERIC_INVALID }, { status: 404 });
      }
      agreement = data;
      if (
        agreement.status === "sent" &&
        agreement.token_expires_at &&
        new Date(agreement.token_expires_at).getTime() < Date.now()
      ) {
        return NextResponse.json({ error: GENERIC_INVALID }, { status: 410 });
      }
    } else if (isUuid(agreementId)) {
      const auth = await authenticateInvoiceCaller(req);
      if ("error" in auth) return auth.error;
      const { data, error } = await svc
        .from("contractor_agreements")
        .select(CONTRACTOR_AGREEMENT_COLUMNS)
        .eq("id", agreementId)
        .maybeSingle();
      if (error || !data) {
        return NextResponse.json({ error: "Agreement not found" }, { status: 404 });
      }
      const { data: contractor } = await svc
        .from("contractors")
        .select("id,profile_id")
        .eq("id", data.contractor_id)
        .maybeSingle();
      // Client isolation: only a vendor/contractor login may sign
      // in-portal — a client/staff login linked to the roster row
      // by a legacy claim does not gain the contractor agreement.
      if (!contractor || contractor.profile_id !== auth.access.user.id ||
          !["vendor", "contractor"].includes(auth.access.role ?? "")) {
        return NextResponse.json({ error: "Agreement not found" }, { status: 404 });
      }
      agreement = data;
    } else {
      return NextResponse.json({ error: GENERIC_INVALID }, { status: 404 });
    }

    const { data: contractor } = await svc
      .from("contractors")
      .select("id,org_id,company_name,contact_name,email,phone,trade")
      .eq("id", agreement.contractor_id)
      .maybeSingle();
    // Client isolation: a signing link issued before the recipient
    // became (or was recognised as) a client login stops resolving.
    if (token && await emailIsClient(svc, agreement.recipient_email ?? contractor?.email)) {
      return NextResponse.json({ error: GENERIC_INVALID }, { status: 404 });
    }
    const publicView = {
      id: agreement.id,
      title: agreement.title,
      body: agreement.body,
      status: agreement.status,
      contractorName: contractor?.company_name ?? null,
      signerName: agreement.signer_name,
      signedAt: agreement.signed_at,
      primeSignerName: agreement.prime_signer_name,
      primeSignerTitle: agreement.prime_signer_title,
      primeSignedAt: agreement.prime_signed_at,
      finalFiledAt: agreement.final_filed_at,
      tokenExpiresAt: agreement.token_expires_at,
    };

    if (action === "view") {
      return NextResponse.json({ ok: true, agreement: publicView });
    }
    if (agreement.status === "signed") {
      return NextResponse.json(
        { error: "This agreement has already been signed.", agreement: publicView },
        { status: 409 }
      );
    }
    if (agreement.status !== "sent") {
      return NextResponse.json({ error: GENERIC_INVALID }, { status: 410 });
    }

    if (action === "decline") {
      const note = capString(body?.note, 1000);
      const { error } = await svc
        .from("contractor_agreements")
        .update({
          status: "declined",
          decline_note: note,
          token_hash: null,
          token_expires_at: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", agreement.id)
        .eq("status", "sent");
      if (error) {
        return NextResponse.json({ error: "Could not record your response." }, { status: 500 });
      }
      await sendRenderedEmail({
        to: ADMIN_EMAIL,
        email: contractorAgreementDeclinedAdminEmail({
          contractorName: contractor?.company_name ?? "Contractor",
          title: agreement.title,
          note,
          contractorId: agreement.contractor_id,
        }),
        template: "contractor_agreement_declined_admin",
        organizationId: agreement.org_id,
        relatedType: "contractor", relatedId: agreement.contractor_id ?? null,
      });
      return NextResponse.json({ ok: true, status: "declined" });
    }

    // sign
    const signerName = capString(body?.signerName, 200);
    if (!signerName || signerName.split(/\s+/).length < 2) {
      return NextResponse.json(
        { error: "Type your full legal name (first and last) to sign." },
        { status: 400 }
      );
    }
    if (body?.agree !== true) {
      return NextResponse.json(
        { error: "Check the agreement box to confirm you accept the terms." },
        { status: 400 }
      );
    }
    const signedAt = new Date().toISOString();
    const { data: updated, error } = await svc
      .from("contractor_agreements")
      .update({
        status: "signed",
        signer_name: signerName,
        signer_email: agreement.recipient_email ?? contractor?.email ?? null,
        signed_at: signedAt,
        signed_ip: clientIp(req),
        signed_user_agent: (req.headers.get("user-agent") ?? "").slice(0, 500),
        token_hash: null,
        token_expires_at: null,
        updated_at: signedAt,
      })
      .eq("id", agreement.id)
      .eq("status", "sent")
      .select("id")
      .maybeSingle();
    if (error || !updated) {
      return NextResponse.json(
        { error: "This agreement was already signed or the link is no longer valid." },
        { status: 409 }
      );
    }

    const signedAgreement = {
      ...agreement,
      status: "signed",
      signer_name: signerName,
      signer_email: agreement.recipient_email ?? contractor?.email ?? null,
      signed_at: signedAt,
      signed_ip: clientIp(req),
    };
    // File the final fully-signed copy in the contractor portal
    // (Documents, preview/download) + admin tracking. Failure is
    // reported, never fatal to the signature.
    let finalCopy: { documentId: string; filedAt: string } | null = null;
    let finalCopyError: string | null = null;
    try {
      const filed = await fileFinalAgreementCopy(svc, signedAgreement, contractor);
      finalCopy = { documentId: filed.documentId, filedAt: filed.filedAt };
    } catch (e) {
      finalCopyError = e instanceof Error ? e.message : "Final copy filing failed";
      console.error("[agreement/sign] final copy:", finalCopyError);
    }
    // Fully-signed branded PDF copy attached to both emails.
    const signedAttachment = await agreementPdfAttachment(
      agreementPdfInputFor(signedAgreement, contractor)
    );
    const attachments = signedAttachment ? [signedAttachment] : undefined;
    // Confirmation to contractor + alert to admin (Email Log tracked).
    let contractorEmailStatus: string | null = null;
    const to = agreement.recipient_email ?? contractor?.email;
    if (to) {
      contractorEmailStatus = await sendRenderedEmail({
        to,
        email: contractorAgreementSignedEmail({
          name: contractor?.contact_name,
          title: agreement.title,
          signerName,
          signedAt,
        }),
        attachments,
        template: "contractor_agreement_signed",
        organizationId: agreement.org_id,
        relatedType: "contractor", relatedId: agreement.contractor_id ?? null,
      });
    }
    const adminEmailStatus = await sendRenderedEmail({
      to: ADMIN_EMAIL,
      email: contractorAgreementSignedAdminEmail({
        contractorName: contractor?.company_name ?? "Contractor",
        title: agreement.title,
        signerName,
        signedAt,
        contractorId: agreement.contractor_id,
      }),
      attachments,
      template: "contractor_agreement_signed_admin",
      organizationId: agreement.org_id,
        relatedType: "contractor", relatedId: agreement.contractor_id ?? null,
    });

    return NextResponse.json({
      ok: true,
      status: "signed",
      signerName,
      signedAt,
      contractorEmailStatus,
      adminEmailStatus,
      finalCopy,
      finalCopyError,
    });
  } catch (e) {
    console.error("[agreement/sign]:", e instanceof Error ? e.message : e);
    return NextResponse.json(
      { error: "Something went wrong. Please try again or contact iVIbeZ Solutions." },
      { status: 500 }
    );
  }
}
