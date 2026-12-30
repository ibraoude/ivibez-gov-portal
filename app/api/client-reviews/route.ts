/* eslint-disable @typescript-eslint/no-explicit-any -- client_review_*
   tables are not in the generated Database types yet. */
// app/api/client-reviews — satisfaction/review admin + client-own lists.
//
//   GET   -> { requests, reviews } scoped by the visibility matrix
//            (admin all in org, manager assigned only, client own only,
//            employee and contractor none). ?contractId= filters.
//   POST  { contractId?|invoiceId?, email?, contact?, company? } ->
//            request a review now (admin or assigned manager). Same
//            ask to every client; idempotent per contract/invoice —
//            an existing request is returned, never duplicated.
//            Automatic asks run from /api/cron/client-review-requests
//            (completed contracts + paid invoices).
//   PATCH { id, action: "remind"|"revoke" }        (request id)
//         { reviewId, action: "approve_public"|"unapprove_public" }
//            admin only; approval also requires client consent.
import { NextRequest, NextResponse } from "next/server";
import { authenticateInvoiceCaller, type InvoiceAccess } from "@/lib/invoices/access";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { capString, isEmail, isUuid } from "@/lib/security/validate";
import {
  canViewClientRow,
  clientAgreementMigrationHint,
  requireClientAdmin,
} from "@/lib/client-agreements/server";
import {
  CLIENT_REVIEW_COLUMNS,
  CLIENT_REVIEW_REQUEST_COLUMNS,
} from "@/lib/client-reviews/content";
import {
  remindClientReview,
  requestClientReview,
} from "@/lib/client-reviews/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function scopeQuery(a: InvoiceAccess, table: string, columns: string) {
  const q = a.svc
    .from(table)
    .select(columns)
    .order("created_at", { ascending: false })
    .limit(200);
  if (a.isPlatformAdmin) return q;
  if (a.isOrgAdmin) return q.eq("org_id", a.organizationId);
  if (a.isManager)
    return q.eq("org_id", a.organizationId).eq("assigned_to", a.user.id);
  const email = (a.profile?.email ?? a.user.email ?? "")
    .trim()
    .toLowerCase()
    .replaceAll("%", "\\%")
    .replaceAll("_", "\\_");
  return email
    ? q.or(
        `client_profile_id.eq.${a.user.id},client_email.ilike.${email}` +
          (table === "client_review_requests"
            ? `,recipient_email.ilike.${email}`
            : "")
      )
    : q.eq("client_profile_id", a.user.id);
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
    let requestsQ = scopeQuery(
      a,
      "client_review_requests",
      CLIENT_REVIEW_REQUEST_COLUMNS
    );
    let reviewsQ = scopeQuery(a, "client_reviews", CLIENT_REVIEW_COLUMNS);
    if (contractId && isUuid(contractId)) {
      requestsQ = requestsQ.eq("contract_id", contractId);
      reviewsQ = reviewsQ.eq("contract_id", contractId);
    }
    const [requestsRes, reviewsRes] = await Promise.all([
      requestsQ,
      reviewsQ,
    ]);
    if (requestsRes.error || reviewsRes.error) {
      return NextResponse.json(
        {
          error: clientAgreementMigrationHint(
            (requestsRes.error ?? reviewsRes.error).message
          ),
        },
        { status: 500 }
      );
    }
    return NextResponse.json({
      ok: true,
      requests: (requestsRes.data ?? []).filter((r: any) =>
        canViewClientRow(a, r)
      ),
      reviews: (reviewsRes.data ?? []).filter((r: any) =>
        canViewClientRow(a, r)
      ),
    });
  } catch (e) {
    console.error("[client-reviews] GET:", e instanceof Error ? e.message : e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Could not load reviews" },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/client-reviews", 30))) {
      return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    }
    const auth = await authenticateInvoiceCaller(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    if (
      a.isContractor ||
      (!a.isPlatformAdmin && !a.isOrgAdmin && !a.isManager)
    ) {
      return NextResponse.json(
        { error: "Only an owner, admin or assigned manager can request a review" },
        { status: 403 }
      );
    }
    const body = await req.json().catch(() => null);
    const contractId =
      typeof body?.contractId === "string" && isUuid(body.contractId)
        ? body.contractId
        : null;
    const invoiceId =
      typeof body?.invoiceId === "string" && isUuid(body.invoiceId)
        ? body.invoiceId
        : null;
    if (!contractId && !invoiceId) {
      return NextResponse.json(
        { error: "contractId or invoiceId is required" },
        { status: 400 }
      );
    }
    // Org/assignment check before creating anything.
    const table = contractId ? "contracts" : "invoices";
    const cols = contractId
      ? "id,org_id,owner_id"
      : "id,org_id,assigned_to";
    const { data: target } = await a.svc
      .from(table)
      .select(cols)
      .eq("id", contractId ?? invoiceId)
      .maybeSingle();
    if (!target || (!a.isPlatformAdmin && target.org_id !== a.organizationId)) {
      return NextResponse.json({ error: "Record not found" }, { status: 404 });
    }
    const owner = contractId ? target.owner_id : target.assigned_to;
    if (a.isManager && !a.isPlatformAdmin && !a.isOrgAdmin && owner !== a.user.id) {
      return NextResponse.json({ error: "Record not found" }, { status: 404 });
    }
    const emailOverride = capString(body?.email, 254);
    if (emailOverride && !isEmail(emailOverride)) {
      return NextResponse.json(
        { error: "Enter a valid client email address" },
        { status: 400 }
      );
    }
    const result = await requestClientReview(a.svc, {
      contractId,
      invoiceId,
      trigger: "manual",
      requestedBy: a.user.id,
      requestedByEmail: a.user.email ?? a.profile?.email ?? null,
      emailOverride,
      contactOverride: capString(body?.contact, 200),
      companyOverride: capString(body?.company, 200),
    });
    if (!result.request) {
      return NextResponse.json(
        {
          error:
            result.skipped === "no client email on the record"
              ? "Add the client's email address first — the review link is emailed to them."
              : `Could not request a review: ${result.skipped ?? "unknown reason"}`,
        },
        { status: 400 }
      );
    }
    return NextResponse.json({
      ok: true,
      request: result.request,
      created: result.created,
      emailStatus: result.emailStatus,
      alreadyRequested: !result.created,
    });
  } catch (e) {
    console.error("[client-reviews] POST:", e instanceof Error ? e.message : e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Could not request a review" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  try {
    if (!(await checkRateLimit(req, "PATCH:/api/client-reviews", 30))) {
      return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    }
    const auth = await authenticateInvoiceCaller(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    const body = await req.json().catch(() => null);
    const action = body?.action;

    if (action === "approve_public" || action === "unapprove_public") {
      const denied = requireClientAdmin(a);
      if (denied) return denied;
      const reviewId =
        typeof body?.reviewId === "string" ? body.reviewId : "";
      if (!isUuid(reviewId)) {
        return NextResponse.json({ error: "reviewId is required" }, { status: 400 });
      }
      const { data: review, error } = await a.svc
        .from("client_reviews")
        .select(CLIENT_REVIEW_COLUMNS)
        .eq("id", reviewId)
        .maybeSingle();
      if (error) {
        return NextResponse.json(
          { error: clientAgreementMigrationHint(error.message) },
          { status: 500 }
        );
      }
      if (!review || !canViewClientRow(a, review)) {
        return NextResponse.json({ error: "Review not found" }, { status: 404 });
      }
      const approve = action === "approve_public";
      if (approve && !review.public_consent) {
        return NextResponse.json(
          {
            error:
              "The client did not consent to public display, so this review cannot be shown publicly.",
          },
          { status: 409 }
        );
      }
      const displayName = approve
        ? (capString(body?.displayName, 120) ??
          review.display_name ??
          review.client_company ??
          review.client_contact ??
          "iVIbeZ client")
        : review.display_name;
      const { data: updated, error: upErr } = await a.svc
        .from("client_reviews")
        .update({
          public_approved: approve,
          public_approved_by: approve ? a.user.id : null,
          public_approved_at: approve ? new Date().toISOString() : null,
          display_name: displayName,
          updated_at: new Date().toISOString(),
        })
        .eq("id", reviewId)
        .select(CLIENT_REVIEW_COLUMNS)
        .single();
      if (upErr) {
        return NextResponse.json(
          { error: clientAgreementMigrationHint(upErr.message) },
          { status: 500 }
        );
      }
      return NextResponse.json({ ok: true, review: updated });
    }

    if (action === "remind" || action === "revoke") {
      if (
        a.isContractor ||
        (!a.isPlatformAdmin && !a.isOrgAdmin && !a.isManager)
      ) {
        return NextResponse.json(
          { error: "Only an owner, admin or assigned manager can do this" },
          { status: 403 }
        );
      }
      const id = typeof body?.id === "string" ? body.id : "";
      if (!isUuid(id)) {
        return NextResponse.json({ error: "id is required" }, { status: 400 });
      }
      const { data: request, error } = await a.svc
        .from("client_review_requests")
        .select(CLIENT_REVIEW_REQUEST_COLUMNS)
        .eq("id", id)
        .maybeSingle();
      if (error) {
        return NextResponse.json(
          { error: clientAgreementMigrationHint(error.message) },
          { status: 500 }
        );
      }
      if (!request || !canViewClientRow(a, request)) {
        return NextResponse.json(
          { error: "Review request not found" },
          { status: 404 }
        );
      }
      if (request.status !== "sent") {
        return NextResponse.json(
          { error: `This request is already ${request.status}.` },
          { status: 409 }
        );
      }
      if (action === "revoke") {
        const { error: upErr } = await a.svc
          .from("client_review_requests")
          .update({
            status: "revoked",
            token_hash: null,
            token_expires_at: null,
            updated_at: new Date().toISOString(),
          })
          .eq("id", id);
        if (upErr) {
          return NextResponse.json(
            { error: clientAgreementMigrationHint(upErr.message) },
            { status: 500 }
          );
        }
        return NextResponse.json({ ok: true, status: "revoked" });
      }
      const { emailStatus, expiresAt } = await remindClientReview(
        a.svc,
        request,
        {
          sentBy: a.user.id,
          sentByEmail: a.user.email ?? a.profile?.email ?? null,
        }
      );
      return NextResponse.json({
        ok: true,
        status: "sent",
        emailStatus,
        expiresAt,
      });
    }

    return NextResponse.json(
      {
        error:
          "action must be remind, revoke, approve_public or unapprove_public",
      },
      { status: 400 }
    );
  } catch (e) {
    console.error("[client-reviews] PATCH:", e instanceof Error ? e.message : e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Could not update the review" },
      { status: 500 }
    );
  }
}
