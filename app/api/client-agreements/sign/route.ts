/* eslint-disable @typescript-eslint/no-explicit-any -- client_agreements
   table is not in the generated Database types yet. */
// app/api/client-agreements/sign — public countersign endpoint for the
// emailed /client-agreement/<token> link (no account needed, same
// signed-link pattern as app/agreement/[token]), plus the signed-in
// client-portal path. Raw token POSTed in the body, never a query
// string; only its SHA-256 hash is stored/compared. A contractor email
// or login never resolves here (0037 isolation).
//
//   POST { token, action: "view" }                  -> agreement to read
//   POST { token, action: "sign", signerName, signerTitle?, agree: true }
//   POST { token, action: "decline", note? }
//   POST { agreementId, action: ... }  (signed-in client, own row only)
//
// The agreement arrives already signed by iVIbeZ (admin signs first);
// the client countersigns. Signing records typed legal name + title +
// timestamp + IP + user agent, kills the token, files the final
// fully-signed PDF into client documents (portal-visible), and emails
// the client a confirmation + admin an alert with the PDF attached
// (Email Log tracked, related to the agreement + CRM contact). A
// filing failure never undoes the signature — admin can re-file from
// Client Agreements (PATCH action file_final).
import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { authenticateInvoiceCaller } from "@/lib/invoices/access";
import { hashAccessToken } from "@/lib/access-links/token";
import { CLIENT_AGREEMENT_COLUMNS } from "@/lib/client-agreements/content";
import {
  clientAgreementDeclinedAdminEmail,
  clientAgreementSignedAdminEmail,
  clientAgreementSignedEmail,
} from "@/lib/client-agreements/email";
import {
  clientAgreementPdfAttachment,
  clientAgreementPdfInputFor,
  clientIp,
  fileFinalClientAgreementCopy,
  isOwnClientRow,
} from "@/lib/client-agreements/server";
import { ADMIN_EMAIL, sendRenderedEmail } from "@/lib/email/send";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { capString, isUuid } from "@/lib/security/validate";
import { emailIsContractor } from "@/lib/contractors/isolation";
import { createNotifications, orgAdminIds } from "@/lib/notifications/create";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const GENERIC_INVALID =
  "This signing link is invalid or has expired. Contact iVIbeZ Solutions and we will send you a new link.";

export async function POST(req: NextRequest) {
  try {
    if (
      !(await checkRateLimit(req, "POST:/api/client-agreements/sign", 30))
    ) {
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

    let agreement: any = null;
    const token = typeof body?.token === "string" ? body.token.trim() : "";
    const agreementId =
      typeof body?.agreementId === "string" ? body.agreementId : "";
    if (token) {
      if (!/^[a-f0-9]{64}$/i.test(token)) {
        return NextResponse.json({ error: GENERIC_INVALID }, { status: 404 });
      }
      const { data, error } = await svc
        .from("client_agreements")
        .select(`${CLIENT_AGREEMENT_COLUMNS},token_hash`)
        .eq("token_hash", hashAccessToken(token))
        .maybeSingle();
      if (error) {
        console.error("[client-agreement/sign] lookup:", error.message);
        return NextResponse.json(
          {
            error:
              "Client agreements are not set up yet — the Part A migration may not be run.",
          },
          { status: 500 }
        );
      }
      if (!data)
        return NextResponse.json({ error: GENERIC_INVALID }, { status: 404 });
      const expected = Buffer.from(String(data.token_hash ?? ""), "hex");
      const actual = Buffer.from(hashAccessToken(token), "hex");
      if (
        expected.length !== actual.length ||
        !crypto.timingSafeEqual(expected, actual)
      ) {
        return NextResponse.json({ error: GENERIC_INVALID }, { status: 404 });
      }
      // Contractor isolation: a link whose recipient became a
      // contractor stops resolving.
      if (
        data.recipient_email &&
        (await emailIsContractor(svc, data.recipient_email))
      ) {
        return NextResponse.json({ error: GENERIC_INVALID }, { status: 410 });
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
        .from("client_agreements")
        .select(CLIENT_AGREEMENT_COLUMNS)
        .eq("id", agreementId)
        .maybeSingle();
      if (error || !data || !isOwnClientRow(auth.access, data)) {
        return NextResponse.json(
          { error: "Agreement not found" },
          { status: 404 }
        );
      }
      agreement = data;
    } else {
      return NextResponse.json({ error: GENERIC_INVALID }, { status: 404 });
    }

    const publicView = {
      id: agreement.id,
      title: agreement.title,
      body: agreement.body,
      docKind: agreement.doc_kind,
      status: agreement.status,
      clientCompany: agreement.client_company,
      clientContact: agreement.client_contact,
      clientEmail: agreement.client_email,
      clientPhone: agreement.client_phone,
      contractTitle: agreement.contract_title,
      contractNumber: agreement.contract_number,
      signerName: agreement.signer_name,
      signerTitle: agreement.signer_title,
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
        {
          error: "This agreement has already been signed.",
          agreement: publicView,
        },
        { status: 409 }
      );
    }
    if (agreement.status !== "sent" || !agreement.prime_signed_at) {
      return NextResponse.json({ error: GENERIC_INVALID }, { status: 410 });
    }

    if (action === "decline") {
      const note = capString(body?.note, 1000);
      const { data: updated, error } = await svc
        .from("client_agreements")
        .update({
          status: "declined",
          decline_note: note,
          token_hash: null,
          token_expires_at: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", agreement.id)
        .eq("status", "sent")
        .select("id")
        .maybeSingle();
      if (error || !updated) {
        return NextResponse.json(
          { error: "Could not record your response." },
          { status: 409 }
        );
      }
      await sendRenderedEmail({
        to: ADMIN_EMAIL,
        email: clientAgreementDeclinedAdminEmail({
          company: agreement.client_company ?? "Client",
          title: agreement.title,
          note,
          agreementId: agreement.id,
        }),
        template: "client_agreement_declined_admin",
        organizationId: agreement.org_id,
        relatedType: "client_agreement",
        relatedId: agreement.id,
        crmContactId: agreement.crm_contact_id ?? null,
      });
      const admins = await orgAdminIds(svc, agreement.org_id);
      await createNotifications(svc, {
        orgId: agreement.org_id,
        userIds: [...admins, agreement.assigned_to],
        title: `Client agreement declined: ${agreement.client_company ?? "Client"}`,
        link: `/contracts/client-agreements?agreementId=${agreement.id}`,
        type: "client_agreement_declined",
        relatedType: "client_agreement",
        relatedId: agreement.id,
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
        {
          error: "Check the agreement box to confirm you accept the terms.",
        },
        { status: 400 }
      );
    }
    const signerTitle = capString(body?.signerTitle, 100);
    const signedAt = new Date().toISOString();
    const { data: updated, error } = await svc
      .from("client_agreements")
      .update({
        status: "signed",
        signer_name: signerName,
        signer_title: signerTitle,
        signer_email:
          agreement.recipient_email ?? agreement.client_email ?? null,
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
        {
          error:
            "This agreement was already signed or the link is no longer valid.",
        },
        { status: 409 }
      );
    }

    const signedAgreement = {
      ...agreement,
      status: "signed",
      signer_name: signerName,
      signer_title: signerTitle,
      signer_email:
        agreement.recipient_email ?? agreement.client_email ?? null,
      signed_at: signedAt,
      signed_ip: clientIp(req),
    };
    // File the final fully-signed copy into client documents
    // (portal-visible) + admin tracking. Failure is reported, never
    // fatal to the signature.
    let finalCopy: { documentId: string; filedAt: string } | null = null;
    let finalCopyError: string | null = null;
    try {
      const filed = await fileFinalClientAgreementCopy(svc, signedAgreement);
      finalCopy = { documentId: filed.documentId, filedAt: filed.filedAt };
    } catch (e) {
      finalCopyError =
        e instanceof Error ? e.message : "Final copy filing failed";
      console.error("[client-agreement/sign] final copy:", finalCopyError);
    }
    const signedAttachment = await clientAgreementPdfAttachment(
      clientAgreementPdfInputFor(signedAgreement)
    );
    const attachments = signedAttachment ? [signedAttachment] : undefined;
    let clientEmailStatus: string | null = null;
    const to = agreement.recipient_email ?? agreement.client_email;
    if (to) {
      clientEmailStatus = await sendRenderedEmail({
        to,
        email: clientAgreementSignedEmail({
          name: agreement.client_contact,
          title: agreement.title,
          signerName,
          signedAt,
        }),
        attachments,
        template: "client_agreement_signed",
        organizationId: agreement.org_id,
        relatedType: "client_agreement",
        relatedId: agreement.id,
        crmContactId: agreement.crm_contact_id ?? null,
        recipientProfileId: agreement.client_profile_id ?? null,
      });
    }
    const adminEmailStatus = await sendRenderedEmail({
      to: ADMIN_EMAIL,
      email: clientAgreementSignedAdminEmail({
        company: agreement.client_company ?? "Client",
        title: agreement.title,
        signerName,
        signedAt,
        agreementId: agreement.id,
      }),
      attachments,
      template: "client_agreement_signed_admin",
      organizationId: agreement.org_id,
      relatedType: "client_agreement",
      relatedId: agreement.id,
      crmContactId: agreement.crm_contact_id ?? null,
    });
    const admins = await orgAdminIds(svc, agreement.org_id);
    await createNotifications(svc, {
      orgId: agreement.org_id,
      userIds: [...admins, agreement.assigned_to],
      title: `Client agreement signed: ${agreement.client_company ?? "Client"}`,
      body: `${signerName} countersigned the ${agreement.title}.`,
      link: `/contracts/client-agreements?agreementId=${agreement.id}`,
      type: "client_agreement_signed",
      relatedType: "client_agreement",
      relatedId: agreement.id,
    });

    return NextResponse.json({
      ok: true,
      status: "signed",
      signerName,
      signedAt,
      clientEmailStatus,
      adminEmailStatus,
      finalCopy,
      finalCopyError,
    });
  } catch (e) {
    console.error(
      "[client-agreement/sign]:",
      e instanceof Error ? e.message : e
    );
    return NextResponse.json(
      {
        error:
          "Something went wrong. Please try again or contact iVIbeZ Solutions.",
      },
      { status: 500 }
    );
  }
}
