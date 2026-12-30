/* eslint-disable @typescript-eslint/no-explicit-any -- service-role reads of untyped tables + 0039 RPC, same pattern as app/api/quote/[token]. */
// app/api/client/quotes/[id]/decision/route.ts — in-portal client
// quote approve/decline (signed-link parity: the same decision the
// emailed /quote/[token] link makes, from the logged-in client portal).
//
// POST { action: "approve" | "decline", note? }
//
// Authorization (all server-side; RLS is the net, not the gate):
//   * signed-in client login only (secureRoute: rate limit + captcha,
//     role client/viewer, no organization required); contractor
//     logins are refused even with a stale client role.
//   * the quote must be the caller's own (client_id = caller, or
//     unlinked quote addressed to the caller's verified email) or
//     their client company's — and a company quote additionally
//     requires client_can(company, 'decide_quotes') (0039 matrix:
//     principal/team_lead only), checked via the RPC as the caller.
//   * drafts are never decidable and never oracled: missing, draft and
//     someone else's quote all return the same 404.
//   * only status 'sent' (and not past valid_until) can be decided;
//     the write is atomic on status='sent'. Already decided is
//     idempotent (200 alreadyDecided, no re-notify), mirroring the
//     signed-link route.
// On a fresh decision: in-app notification + logged admin email
// (related to the quote) + dashboard Inbox row + audit log, all
// best-effort after the quote row itself is saved.
import { NextRequest } from "next/server";
import { secureRoute, RouteError } from "@/lib/security/secure-route";
import { createServiceClient } from "@/lib/supabase/service";
import { isContractorLogin } from "@/lib/contractors/isolation";
import { notifyOrgAdmins } from "@/lib/notifications/create";
import { sendRenderedEmail, ADMIN_EMAIL } from "@/lib/email/send";
import { clientActionAdminEmail } from "@/lib/email/templates";
import { logAudit } from "@/lib/audit/log-audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Row = Record<string, any>;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_NOTE = 1000;
const DECIDED = ["approved", "declined", "converted"];

// Internal columns (org/assignee/FKs) are for scoping + staff notify
// only and are stripped by summarize() before anything is returned.
// Contractor cost / budget / profit are never selected at all.
const QUOTE_COLUMNS =
  "id,org_id,quote_number,service_request_id,crm_contact_id,contract_id," +
  "client_id,client_email,client_name,title,scope,amount,status," +
  "valid_until,sent_at,decided_at,decision_note,assigned_to";
const QUOTE_COLUMNS_0039 = `${QUOTE_COLUMNS},client_company_id`;

function isMissingColumn(error: any, column: string): boolean {
  const text = `${error?.message ?? ""} ${error?.details ?? ""}`;
  return (
    (error?.code === "PGRST204" || error?.code === "42703") &&
    text.includes(column)
  );
}

/** A sent quote past valid_until (a date, inclusive) reads expired. */
function effectiveStatus(row: Row): string {
  const status = typeof row.status === "string" ? row.status : "draft";
  if (status === "sent" && row.valid_until) {
    const end = new Date(`${String(row.valid_until).slice(0, 10)}T23:59:59.999Z`);
    if (!Number.isNaN(end.getTime()) && end.getTime() < Date.now()) {
      return "expired";
    }
  }
  return status;
}

/** Client-safe quote fields ONLY — no costs, budget or profit. */
function summarize(row: Row): Row {
  return {
    id: row.id,
    quote_number: row.quote_number ?? null,
    title: row.title ?? null,
    amount: row.amount == null ? null : Number(row.amount),
    valid_until: row.valid_until ?? null,
    status: effectiveStatus(row),
    decided_at: row.decided_at ?? null,
  };
}

async function loadQuote(svc: any, id: string): Promise<Row | null> {
  let result = await svc
    .from("client_quotes")
    .select(QUOTE_COLUMNS_0039)
    .eq("id", id)
    .maybeSingle();
  if (result.error && isMissingColumn(result.error, "client_company_id")) {
    // Pre-0039: no company linking yet, own-quote path only.
    result = await svc
      .from("client_quotes")
      .select(QUOTE_COLUMNS)
      .eq("id", id)
      .maybeSingle();
    if (result.data) result.data.client_company_id = null;
  }
  if (result.error) {
    console.error("[client/quotes/decision] load failed:", result.error.message);
    throw new RouteError("Could not load this quote. Please try again.", 500);
  }
  return (result.data as Row) ?? null;
}

/** Staff side of a quote decision: notification + logged admin email + inbox. */
async function notifyStaffOfDecision(
  svc: any,
  row: Row,
  approved: boolean,
  note: string | null,
  actor: { id: string; email: string }
): Promise<void> {
  const recordLabel = row.quote_number || row.title || "quote";
  const actionLabel = `Client ${approved ? "approved" : "declined"} the quote`;
  const dashboardPath = row.contract_id
    ? `/contracts/${row.contract_id}`
    : row.service_request_id
      ? `/requests/${row.service_request_id}`
      : "/quotes";
  const orgId = row.org_id ?? null;

  await notifyOrgAdmins(svc, {
    orgId,
    extraUserIds: [row.assigned_to ?? null],
    title: `${actionLabel}: ${recordLabel}`,
    body: note ?? `From ${actor.email} in the client portal.`,
    link: dashboardPath,
    type: "client_quote_decision",
    relatedType: "quote",
    relatedId: row.id,
  });
  await sendRenderedEmail({
    to: ADMIN_EMAIL,
    replyTo: actor.email,
    email: clientActionAdminEmail({
      actionLabel,
      recordLabel,
      clientEmail: actor.email,
      message: note,
      dashboardPath,
    }),
    template: "quote_decision_admin",
    organizationId: orgId,
    sentBy: actor.id,
    sentByEmail: actor.email,
    relatedType: "quote",
    relatedId: row.id,
    crmContactId: row.crm_contact_id ?? null,
  });

  // Dashboard Inbox row, mirroring the signed-link decision tail.
  try {
    const base: Row = {
      org_id: orgId,
      name:
        typeof row.client_name === "string" && row.client_name.trim()
          ? row.client_name.trim()
          : "Client (portal)",
      company: null,
      email: actor.email,
      service: typeof row.title === "string" ? row.title : null,
      subject: `Quote ${approved ? "approved" : "declined"} by client`,
      message:
        `${note ? `${note}\n\n` : ""}The client ` +
        `${approved ? "approved" : "declined"} quote ` +
        `${row.quote_number || row.title || ""} in the client portal.`.trim(),
      source_page: "/client/quotes",
      status: "unread",
    };
    const linked: Row = { ...base };
    if (row.crm_contact_id) linked.crm_contact_id = row.crm_contact_id;
    if (row.service_request_id) linked.service_request_id = row.service_request_id;
    if (row.contract_id) linked.contract_id = row.contract_id;
    const { error } = await svc.from("inbox_messages").insert(linked);
    if (error) await svc.from("inbox_messages").insert(base);
  } catch {
    // Best-effort: the quote row itself is the record of truth.
  }
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return secureRoute(
    req,
    {
      expectedAction: "client_quote_decision",
      requireOrg: false,
      requiredRoles: ["client", "viewer"],
      logCaptcha: true,
    },
    async ({ user, profile, supabase, body }) => {
      if (!UUID_RE.test(id ?? "")) throw new RouteError("Quote not found.", 404);

      const action = typeof body?.action === "string" ? body.action : "";
      const approved = action === "approve" || action === "approved";
      const declined = action === "decline" || action === "declined";
      if (!approved && !declined) {
        throw new RouteError("Choose approve or decline.", 400);
      }
      let note: string | null = null;
      if (body?.note != null) {
        if (typeof body.note !== "string" || body.note.trim().length > MAX_NOTE) {
          throw new RouteError(
            `Note must be ${MAX_NOTE} characters or less.`,
            400
          );
        }
        note = body.note.trim() || null;
      }
      const actorEmail = String(user.email ?? "").trim().toLowerCase();
      if (!actorEmail) throw new RouteError("Sign in required", 401);

      const svc: any = createServiceClient();

      // Contractor isolation wins dual identity (0037/0039).
      if (
        await isContractorLogin(svc, {
          userId: user.id,
          email: actorEmail,
          role: profile.role ?? null,
        })
      ) {
        throw new RouteError(
          "Contractor accounts cannot decide client quotes. Please use your contractor portal.",
          403
        );
      }

      const row = await loadQuote(svc, id);
      // Drafts are never client-visible; same 404 as missing/foreign.
      if (!row || row.status === "draft") {
        throw new RouteError("Quote not found.", 404);
      }

      const ownQuote =
        row.client_id === user.id ||
        (!row.client_id &&
          typeof row.client_email === "string" &&
          row.client_email.trim().toLowerCase() === actorEmail);

      if (row.client_company_id) {
        // Company quote: the 0039 capability decides, checked as the
        // caller so client_can() sees the real membership. This also
        // covers a principal/team_lead deciding a quote addressed to
        // a teammate, and blocks billing/viewer/team_member even when
        // the quote carries their own client_id.
        const { data: canDecide, error: canErr } = await (supabase as any).rpc(
          "client_can",
          {
            p_company_id: row.client_company_id,
            p_capability: "decide_quotes",
          }
        );
        if (canErr) {
          console.error(
            "[client/quotes/decision] client_can failed:",
            canErr.message
          );
          throw new RouteError("Quote not found.", 404);
        }
        if (canDecide !== true) throw new RouteError("Quote not found.", 404);
      } else if (!ownQuote) {
        throw new RouteError("Quote not found.", 404);
      }

      const status = effectiveStatus(row);

      // Idempotent: a decision already recorded stands, whichever
      // button is clicked again (double-submit, second device, or
      // the emailed signed link was used first).
      if (DECIDED.includes(status)) {
        return { ok: true, alreadyDecided: true, quote: summarize(row) };
      }
      if (status === "expired") {
        try {
          await svc.from("client_quotes")
            .update({ status: "expired", updated_at: new Date().toISOString() })
            .eq("id", row.id).eq("status", "sent");
        } catch { /* read-side effectiveStatus still covers it */ }
        throw new RouteError(
          "This quote has expired. Please contact us for an updated quote.",
          410
        );
      }
      if (status !== "sent") {
        throw new RouteError(
          "This quote is not open for a decision. Please contact us.",
          409
        );
      }

      // Atomic: only a still-'sent' quote can be decided, so the
      // portal and the signed link cannot both write (or both notify).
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
        console.error("[client/quotes/decision] update failed:", error.message);
        throw new RouteError("Could not save your decision. Please try again.", 500);
      }
      if (!updated || updated.length === 0) {
        const fresh = await loadQuote(svc, id);
        return {
          ok: true,
          alreadyDecided: true,
          quote: fresh ? summarize(fresh) : summarize(row),
        };
      }
      const fresh = { ...row, ...(updated[0] as Row) };

      await notifyStaffOfDecision(svc, fresh, approved, note, {
        id: user.id,
        email: actorEmail,
      });
      await logAudit({
        supabase: svc,
        org_id: fresh.org_id ?? null,
        user_id: user.id,
        action: "client_quote_decision",
        entity_type: "quote",
        entity_id: fresh.id,
        metadata: {
          decision: approved ? "approved" : "declined",
          quote_number: fresh.quote_number ?? null,
          client_company_id: row.client_company_id ?? null,
          source: "client_portal",
        },
      });

      return { ok: true, alreadyDecided: false, quote: summarize(fresh) };
    }
  );
}
