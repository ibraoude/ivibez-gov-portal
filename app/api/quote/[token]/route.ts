/* eslint-disable @typescript-eslint/no-explicit-any -- service-role reads of untyped tables, same pattern as app/api/access/[token]. */
// app/api/quote/[token]/route.ts — signed-link client quote
// (migration 0032). No account needed: the hashed-token + expiry
// check in lib/access-links/token.ts is the auth, and the link must
// be a 'quote' link. Rate-limited per IP.
//
// GET  -> { quote, expiresAt } where quote carries ONLY the
//         client-safe fields: quote_number, title, scope, amount
//         (the client price), valid_until, status, client_name.
//         Contractor cost, contract amount/budget and profit/margin
//         are never selected for the response.
// POST { action: "approve" | "decline", note? } — only from status
//         'sent' and before valid_until; stamps status/decided_at/
//         decision_note atomically, then notifies staff (in-app
//         notification + admin email + inbox row, all best-effort).
//         Already decided (approved/declined/converted) is
//         idempotent: 200 with alreadyDecided and no change.
//
// Invalid token / wrong resource type / missing quote: 404. Expired
// or revoked link: 410. One generic message each — the response
// never oracles which part failed, and the raw token is never
// logged or echoed.
import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { resolveAccessLink, type AccessLinkRow } from "@/lib/access-links/token";
import { notifyOrgAdmins } from "@/lib/notifications/create";
import { sendRenderedEmail, ADMIN_EMAIL } from "@/lib/email/send";
import { clientActionAdminEmail } from "@/lib/email/templates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Row = Record<string, any>;

const INVALID = "This link is invalid. Please use the most recent email from us, or contact us for a new link.";
const GONE = "This link has expired or been revoked. Please contact us for a new link.";
const MAX_NOTE = 1000;
const DECIDED = ["approved", "declined", "converted"];

// Internal columns (org/assignee/FKs) are for scoping + staff notify
// only and are stripped by summarize() before anything is returned.
const QUOTE_COLUMNS =
  "id,org_id,quote_number,service_request_id,crm_contact_id,contract_id," +
  "client_email,client_name,title,scope,amount,status,valid_until," +
  "sent_at,decided_at,decision_note,assigned_to";

/** A sent quote past valid_until reads as expired, stored or not. */
function effectiveStatus(row: Row): string {
  const status = typeof row.status === "string" ? row.status : "draft";
  if (
    (status === "sent" || status === "draft") &&
    row.valid_until &&
    new Date(row.valid_until).getTime() <= Date.now()
  ) {
    return "expired";
  }
  return status;
}

/** Client-safe quote fields ONLY — no costs, budget or profit. */
function summarize(row: Row): Row {
  return {
    quote_number: row.quote_number ?? null,
    title: row.title ?? null,
    scope: row.scope ?? null,
    amount: row.amount == null ? null : Number(row.amount),
    valid_until: row.valid_until ?? null,
    status: effectiveStatus(row),
    client_name: row.client_name ?? null,
  };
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
  if (check.link.resource_type !== "quote") {
    return { response: NextResponse.json({ error: INVALID }, { status: 404 }) };
  }
  const { data: row, error } = await svc
    .from("client_quotes")
    .select(QUOTE_COLUMNS)
    .eq("id", check.link.resource_id)
    .maybeSingle();
  if (error || !row) {
    return { response: NextResponse.json({ error: INVALID }, { status: 404 }) };
  }
  if (check.link.org_id && row.org_id && row.org_id !== check.link.org_id) {
    return { response: NextResponse.json({ error: INVALID }, { status: 404 }) };
  }
  return { svc, link: check.link, row: row as Row };
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  try {
    if (!(await checkRateLimit(req, "GET:/api/quote/[token]", 30))) {
      return NextResponse.json(
        { error: "Too many requests. Please try again later." },
        { status: 429 }
      );
    }
    const { token } = await params;
    const resolved = await resolveRequest(token);
    if ("response" in resolved) return resolved.response;
    return NextResponse.json({
      quote: summarize(resolved.row),
      expiresAt: resolved.link.expires_at,
    });
  } catch (e) {
    console.error("[quote] read error:", (e as Error).message);
    return NextResponse.json({ error: "Failed to load this quote" }, { status: 500 });
  }
}

/** Best-effort dashboard inbox row so staff see the decision. */
async function insertInboxMessage(
  svc: any,
  link: AccessLinkRow,
  row: Row,
  subject: string,
  message: string
): Promise<void> {
  const base: Row = {
    org_id: link.org_id ?? row.org_id ?? null,
    name: typeof row.client_name === "string" && row.client_name.trim()
      ? row.client_name.trim()
      : "Client (signed link)",
    company: null,
    email: link.recipient_email,
    service: typeof row.title === "string" ? row.title : null,
    subject,
    message,
    source_page: "/quote",
    status: "unread",
  };
  // 0029 FKs when the quote is linked; retry bare pre-migration.
  const linked: Row = { ...base };
  if (row.crm_contact_id) linked.crm_contact_id = row.crm_contact_id;
  if (row.service_request_id) linked.service_request_id = row.service_request_id;
  if (row.contract_id) linked.contract_id = row.contract_id;
  try {
    const { error } = await svc.from("inbox_messages").insert(linked);
    if (error && linked !== base) await svc.from("inbox_messages").insert(base);
  } catch {
    // Best-effort: the quote row itself is the record of truth.
  }
}

/** Staff side of a quote decision: notification + logged admin email. */
async function notifyStaffOfDecision(
  svc: any,
  link: AccessLinkRow,
  row: Row,
  approved: boolean,
  note: string | null
): Promise<void> {
  const recordLabel = row.quote_number || row.title || "quote";
  const actionLabel = `Client ${approved ? "approved" : "declined"} the quote`;
  const dashboardPath = row.contract_id
    ? `/contracts/${row.contract_id}`
    : row.service_request_id
      ? `/requests/${row.service_request_id}`
      : "/crm";
  const orgId = link.org_id ?? row.org_id ?? null;
  await notifyOrgAdmins(svc, {
    orgId,
    extraUserIds: [row.assigned_to ?? null],
    title: `${actionLabel}: ${recordLabel}`,
    body: note ?? `From ${link.recipient_email} via secure quote link.`,
    link: dashboardPath,
    type: "client_quote_decision",
    relatedType: "quote",
    relatedId: row.id,
  });
  await sendRenderedEmail({
    to: ADMIN_EMAIL,
    replyTo: link.recipient_email,
    email: clientActionAdminEmail({
      actionLabel,
      recordLabel,
      clientEmail: link.recipient_email,
      message: note,
      dashboardPath,
    }),
    template: "quote_decision_admin",
    organizationId: orgId,
    relatedType: "quote",
    relatedId: row.id,
    crmContactId: row.crm_contact_id ?? null,
  });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/quote/[token]", 10))) {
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
    const approved = action === "approve" || action === "approved";
    const declined = action === "decline" || action === "declined";
    if (!approved && !declined) {
      return NextResponse.json(
        { error: "That action is not available for this link." },
        { status: 400 }
      );
    }
    let note: string | null = null;
    if (body.note != null) {
      if (typeof body.note !== "string" || body.note.trim().length > MAX_NOTE) {
        return NextResponse.json(
          { error: `Note must be ${MAX_NOTE} characters or less.` },
          { status: 400 }
        );
      }
      note = body.note.trim() || null;
    }

    const { token } = await params;
    const resolved = await resolveRequest(token);
    if ("response" in resolved) return resolved.response;
    const { svc, link, row } = resolved;
    const status = effectiveStatus(row);

    // Idempotent: a decision already recorded stands, whichever
    // button is clicked again (double-submit, second device, ...).
    if (DECIDED.includes(status)) {
      return NextResponse.json({
        ok: true,
        alreadyDecided: true,
        quote: summarize(row),
        expiresAt: link.expires_at,
      });
    }
    if (status === "expired") {
      // Persist the expiry so reports/CRM agree with what the client saw.
      try {
        await svc.from("client_quotes")
          .update({ status: "expired", updated_at: new Date().toISOString() })
          .eq("id", row.id).eq("status", row.status);
      } catch { /* read-side effectiveStatus still covers it */ }
      return NextResponse.json(
        {
          error: "This quote has expired. Please contact us for an updated quote.",
          quote: summarize(row),
        },
        { status: 410 }
      );
    }
    if (status !== "sent") {
      return NextResponse.json(
        { error: "This quote is not open for a decision. Please contact us." },
        { status: 409 }
      );
    }

    // Atomic: only a still-'sent' quote can be decided, so two
    // simultaneous clicks cannot both write (or both notify).
    const now = new Date().toISOString();
    const { data: updated, error } = await svc
      .from("client_quotes")
      .update({
        status: approved ? "approved" : "declined",
        decided_at: now,
        decision_note: note,
        updated_at: now,
      })
      .eq("id", row.id)
      .eq("status", "sent")
      .select(QUOTE_COLUMNS);
    if (error) {
      console.error("[quote] decision failed:", error.message);
      return NextResponse.json({ error: "Could not save your decision." }, { status: 500 });
    }
    if (!updated || updated.length === 0) {
      // Lost the race: report the decision that actually landed.
      const again = await resolveRequest(token);
      if ("response" in again) return again.response;
      return NextResponse.json({
        ok: true,
        alreadyDecided: true,
        quote: summarize(again.row),
        expiresAt: link.expires_at,
      });
    }
    const fresh = updated[0] as Row;

    await insertInboxMessage(
      svc, link, fresh,
      `Quote ${approved ? "approved" : "declined"} by client`,
      `${note ? `${note}\n\n` : ""}The client ${approved ? "approved" : "declined"} quote ${fresh.quote_number || fresh.title || ""} via signed link.`.trim()
    );
    await notifyStaffOfDecision(svc, link, fresh, approved, note);

    return NextResponse.json({
      ok: true,
      alreadyDecided: false,
      quote: summarize(fresh),
      expiresAt: link.expires_at,
    });
  } catch (e) {
    console.error("[quote] action error:", (e as Error).message);
    return NextResponse.json({ error: "Failed to process this action" }, { status: 500 });
  }
}
