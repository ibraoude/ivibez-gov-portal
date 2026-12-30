/* eslint-disable @typescript-eslint/no-explicit-any -- client_review_*
   tables are not in the generated Database types yet. */
// app/api/client-reviews/submit — public review form endpoint for the
// emailed /review/<token> link (no account needed), plus the signed-in
// client-portal path. Same ask to every client; star rating 1–5 +
// optional comment + optional public-display consent (admin approval
// still required before anything shows publicly).
//
//   POST { token, action: "view" }
//   POST { token, action: "submit", rating, comment?, publicConsent?,
//          displayName? }
//   POST { requestId, action: ... }  (signed-in client, own request)
import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { authenticateInvoiceCaller } from "@/lib/invoices/access";
import { hashAccessToken } from "@/lib/access-links/token";
import {
  clientIp,
  isOwnClientRow,
} from "@/lib/client-agreements/server";
import { CLIENT_REVIEW_REQUEST_COLUMNS } from "@/lib/client-reviews/content";
import { clientReviewSubmittedAdminEmail } from "@/lib/client-reviews/email";
import { ADMIN_EMAIL, sendRenderedEmail } from "@/lib/email/send";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { capString, isUuid } from "@/lib/security/validate";
import { emailIsContractor } from "@/lib/contractors/isolation";
import { createNotifications, orgAdminIds } from "@/lib/notifications/create";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const GENERIC_INVALID =
  "This review link is invalid or has expired. Contact iVIbeZ Solutions and we will send you a new link.";

export async function POST(req: NextRequest) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/client-reviews/submit", 30))) {
      return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    }
    const body = await req.json().catch(() => null);
    const action = body?.action;
    if (!["view", "submit"].includes(action)) {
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

    let request: any = null;
    let via: "signed_link" | "portal" = "signed_link";
    const token = typeof body?.token === "string" ? body.token.trim() : "";
    const requestId =
      typeof body?.requestId === "string" ? body.requestId : "";
    if (token) {
      if (!/^[a-f0-9]{64}$/i.test(token)) {
        return NextResponse.json({ error: GENERIC_INVALID }, { status: 404 });
      }
      const { data, error } = await svc
        .from("client_review_requests")
        .select(`${CLIENT_REVIEW_REQUEST_COLUMNS},token_hash`)
        .eq("token_hash", hashAccessToken(token))
        .maybeSingle();
      if (error) {
        console.error("[client-review/submit] lookup:", error.message);
        return NextResponse.json(
          {
            error:
              "Reviews are not set up yet — the Part A migration may not be run.",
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
      if (
        data.recipient_email &&
        (await emailIsContractor(svc, data.recipient_email))
      ) {
        return NextResponse.json({ error: GENERIC_INVALID }, { status: 410 });
      }
      request = data;
      if (
        request.status === "sent" &&
        request.token_expires_at &&
        new Date(request.token_expires_at).getTime() < Date.now()
      ) {
        return NextResponse.json({ error: GENERIC_INVALID }, { status: 410 });
      }
    } else if (isUuid(requestId)) {
      const auth = await authenticateInvoiceCaller(req);
      if ("error" in auth) return auth.error;
      const { data, error } = await svc
        .from("client_review_requests")
        .select(CLIENT_REVIEW_REQUEST_COLUMNS)
        .eq("id", requestId)
        .maybeSingle();
      if (error || !data || !isOwnClientRow(auth.access, data)) {
        return NextResponse.json(
          { error: "Review request not found" },
          { status: 404 }
        );
      }
      request = data;
      via = "portal";
    } else {
      return NextResponse.json({ error: GENERIC_INVALID }, { status: 404 });
    }

    const publicView = {
      id: request.id,
      status: request.status,
      clientCompany: request.client_company,
      clientContact: request.client_contact,
      contractTitle: request.contract_title,
      tokenExpiresAt: request.token_expires_at,
    };
    if (action === "view") {
      return NextResponse.json({ ok: true, request: publicView });
    }
    if (request.status === "submitted") {
      return NextResponse.json(
        {
          error: "Thank you — your review has already been submitted.",
          request: publicView,
        },
        { status: 409 }
      );
    }
    if (request.status !== "sent") {
      return NextResponse.json({ error: GENERIC_INVALID }, { status: 410 });
    }

    const rating = Number(body?.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      return NextResponse.json(
        { error: "Choose a star rating from 1 to 5." },
        { status: 400 }
      );
    }
    const comment = capString(body?.comment, 2000);
    const publicConsent = body?.publicConsent === true;
    const displayName = publicConsent
      ? (capString(body?.displayName, 120) ??
        request.client_company ??
        request.client_contact ??
        null)
      : null;

    // Claim the request first (guarded update) so a double submit
    // cannot create two reviews.
    const submittedAt = new Date().toISOString();
    const { data: claimed, error: claimErr } = await svc
      .from("client_review_requests")
      .update({
        status: "submitted",
        submitted_at: submittedAt,
        token_hash: null,
        token_expires_at: null,
        updated_at: submittedAt,
      })
      .eq("id", request.id)
      .eq("status", "sent")
      .select("id")
      .maybeSingle();
    if (claimErr || !claimed) {
      return NextResponse.json(
        { error: "Thank you — your review has already been submitted." },
        { status: 409 }
      );
    }

    const { data: review, error: insErr } = await svc
      .from("client_reviews")
      .insert({
        org_id: request.org_id,
        request_id: request.id,
        contract_id: request.contract_id,
        invoice_id: request.invoice_id,
        crm_contact_id: request.crm_contact_id,
        client_profile_id: request.client_profile_id,
        client_company: request.client_company,
        client_contact: request.client_contact,
        client_email: request.recipient_email ?? request.client_email,
        contract_title: request.contract_title,
        rating,
        comment,
        public_consent: publicConsent,
        public_approved: false, // admin approval required, always
        display_name: displayName,
        assigned_to: request.assigned_to,
        submitted_via: via,
        submitted_ip: clientIp(req),
        submitted_user_agent: (req.headers.get("user-agent") ?? "").slice(
          0,
          500
        ),
      })
      .select("id")
      .single();
    if (insErr || !review) {
      console.error("[client-review/submit] insert:", insErr?.message);
      return NextResponse.json(
        {
          error:
            "Your review could not be saved. Please contact iVIbeZ Solutions.",
        },
        { status: 500 }
      );
    }

    const adminEmailStatus = await sendRenderedEmail({
      to: ADMIN_EMAIL,
      email: clientReviewSubmittedAdminEmail({
        company: request.client_company ?? request.client_contact ?? "Client",
        rating,
        comment,
        contractTitle: request.contract_title,
        publicConsent,
        reviewId: review.id,
      }),
      template: "client_review_submitted_admin",
      organizationId: request.org_id,
      relatedType: "client_review",
      relatedId: review.id,
      crmContactId: request.crm_contact_id ?? null,
    });
    const admins = await orgAdminIds(svc, request.org_id);
    await createNotifications(svc, {
      orgId: request.org_id,
      userIds: [...admins, request.assigned_to],
      title: `New ${rating}-star client review`,
      body: `${request.client_company ?? request.client_contact ?? "A client"} left a review${publicConsent ? " and consented to public display (approval needed)" : ""}.`,
      link: `/contracts/client-reviews?reviewId=${review.id}`,
      type: "client_review_submitted",
      relatedType: "client_review",
      relatedId: review.id,
    });

    return NextResponse.json({
      ok: true,
      status: "submitted",
      rating,
      adminEmailStatus,
    });
  } catch (e) {
    console.error(
      "[client-review/submit]:",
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
