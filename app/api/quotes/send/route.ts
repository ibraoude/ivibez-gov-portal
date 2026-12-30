/* eslint-disable @typescript-eslint/no-explicit-any -- client_quotes (0032) is not in the generated Database types yet, same pattern as app/api/access/send. */
// app/api/quotes/send/route.ts — email a client their quote with a
// signed link (migration 0032): POST { quoteId, email?, name? }.
// The link lands on /quote/<token> where the client approves or
// declines with no account (standing signed-link parity rule); the
// quote row carries client_email, so a later signup with that email
// claims/sees it in the portal.
//
// Auth mirrors app/api/access/send (authenticateInvoiceCaller):
// platform admin (any org) or org owner/admin; a manager only for a
// quote assigned to them. Anything else is 404 so other orgs' quote
// ids cannot be probed. Employees never send quotes (client price).
//
// Side effects: issues/rotates the 'quote' access link for the
// recipient, emails the client price only (never contractor cost,
// contract amount or profit), stamps client_email/client_name when an
// override is given, and sets status sent + sent_at — never on an
// approved/converted quote (409). The raw token goes only into the
// emailed URL, is redacted from the Email Log copy, and is never
// returned. Response: { ok, emailStatus, linkExpiresAt, status }
// where emailStatus is sent | failed | not_configured (see Email Log).
import { NextRequest, NextResponse } from "next/server";
import { authenticateInvoiceCaller } from "@/lib/invoices/access";
import { issueAccessLink } from "@/lib/access-links/token";
import { clientQuoteEmail } from "@/lib/quotes/email";
import { quotePdfAttachment } from "@/lib/quotes/quote-attachment";
import { siteBaseUrl } from "@/lib/email/templates";
import { sendRenderedEmail } from "@/lib/email/send";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { capString, isEmail, isUuid } from "@/lib/security/validate";
import { createNotifications, profileIdForEmail } from "@/lib/notifications/create";
import { emailIsContractor } from "@/lib/contractors/isolation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const QUOTE_COLUMNS =
  "id,org_id,quote_number,service_request_id,crm_contact_id,contract_id," +
  "client_email,client_name,title,scope,amount,status,valid_until," +
  "sent_at,decided_at,assigned_to,created_by";

export async function POST(req: NextRequest) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/quotes/send", 30))) {
      return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    }

    const body = await req.json().catch(() => null);
    const quoteId = typeof body?.quoteId === "string" ? body.quoteId.trim() : "";
    const emailOverride =
      typeof body?.email === "string" && body.email.trim()
        ? body.email.trim().toLowerCase()
        : null;
    const nameOverride = capString(body?.name, 200);
    if (!isUuid(quoteId) || (emailOverride !== null && !isEmail(emailOverride))) {
      return NextResponse.json(
        { error: "quoteId and a valid email (when given) are required" },
        { status: 400 }
      );
    }

    const auth = await authenticateInvoiceCaller(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    if (!a.isPlatformAdmin && !a.isOrgAdmin && !a.isManager) {
      return NextResponse.json(
        { error: "Only an owner, admin or manager can send quotes" },
        { status: 403 }
      );
    }

    const { data: quote, error: loadError } = await a.svc
      .from("client_quotes")
      .select(QUOTE_COLUMNS)
      .eq("id", quoteId)
      .maybeSingle();
    if (loadError) {
      console.error("[quotes/send] load failed:", loadError.message);
      return NextResponse.json(
        {
          error:
            "Could not load the quote — migration 0032 (client quotes) may not be run in this Supabase project yet.",
        },
        { status: 500 }
      );
    }
    // Org scoping + manager assigned-only; 404 (not 403) so ids of
    // other orgs / other managers' quotes cannot be probed.
    const inScope =
      quote &&
      (a.isPlatformAdmin ||
        (quote.org_id && quote.org_id === a.organizationId &&
          (a.isOrgAdmin || quote.assigned_to === a.user.id)));
    if (!inScope) {
      return NextResponse.json({ error: "Quote not found" }, { status: 404 });
    }

    if (quote.status === "approved" || quote.status === "converted") {
      return NextResponse.json(
        { error: "This quote has already been approved and cannot be resent." },
        { status: 409 }
      );
    }
    if (quote.valid_until && new Date(quote.valid_until).getTime() <= Date.now()) {
      return NextResponse.json(
        { error: "This quote has expired. Extend its valid-until date before sending." },
        { status: 409 }
      );
    }

    const email = emailOverride ??
      (typeof quote.client_email === "string" ? quote.client_email.trim().toLowerCase() : "");
    if (!isEmail(email)) {
      return NextResponse.json(
        { error: "This quote has no valid client email. Add one before sending." },
        { status: 400 }
      );
    }
    // Contractor isolation (0037): a client quote (client price)
    // is never sent to a contractor email.
    if (await emailIsContractor(a.svc, email)) {
      return NextResponse.json(
        { error: "That email belongs to a contractor. Client quotes are not sent to contractor logins." },
        { status: 403 }
      );
    }
    const name = nameOverride ?? quote.client_name ?? null;

    // Stamp the recipient on the quote so claim-by-email and portal
    // visibility (client_email matching) find it even on a retry.
    if (email !== quote.client_email || (name && name !== quote.client_name)) {
      try {
        const { error } = await a.svc
          .from("client_quotes")
          .update({ client_email: email, ...(name ? { client_name: name } : {}) })
          .eq("id", quote.id);
        if (error) console.error("[quotes/send] client stamp:", error.message);
      } catch {
        /* best-effort; link issue below surfaces real failures */
      }
    }

    let link: { rawToken: string; expiresAt: string; url: string };
    try {
      link = await issueAccessLink(a.svc, {
        orgId: quote.org_id ?? null,
        resourceType: "quote",
        resourceId: quote.id,
        email,
        createdBy: a.user.id,
      });
    } catch (e) {
      console.error(
        "[quotes/send] link issue failed:",
        e instanceof Error ? e.message : e
      );
      return NextResponse.json(
        {
          error:
            "Could not create the quote link — migration 0032 (client quotes / 'quote' access links) may not be run in this Supabase project yet.",
        },
        { status: 500 }
      );
    }
    // Quote links land on /quote/<token>, not /access/<token>.
    const quoteUrl = `${siteBaseUrl()}/quote/${link.rawToken}`;

    const emailContent = clientQuoteEmail({
      name,
      quoteNumber: quote.quote_number ?? null,
      title: quote.title ?? null,
      scope: quote.scope ?? null,
      amount: quote.amount ?? null,
      validUntil: quote.valid_until ?? null,
      quoteUrl,
    });
    // Branded PDF attached (client-safe fields only); generation
    // failure returns null and never blocks the send.
    const attachment = await quotePdfAttachment({
      quoteNumber: quote.quote_number ?? null,
      clientName: name,
      clientEmail: email,
      title: quote.title ?? null,
      scope: quote.scope ?? null,
      amount: quote.amount ?? null,
      status: "sent",
      validUntil: quote.valid_until ?? null,
      sentAt: new Date().toISOString(),
    });
    const emailStatus = await sendRenderedEmail({
      ...(attachment ? { attachments: [attachment] } : {}),
      to: email,
      email: emailContent,
      template: "client_quote",
      organizationId: quote.org_id ?? null,
      sentBy: a.user.id,
      sentByEmail: a.user.email ?? a.profile?.email ?? null,
      redactValues: [link.rawToken, quoteUrl, link.url],
      relatedType: "quote",
      relatedId: quote.id,
      crmContactId: quote.crm_contact_id ?? null,
    });

    // Mark sent (the send was attempted; emailStatus tells the caller
    // whether it actually went out — resend rotates the link). The
    // status guard keeps an approval that landed mid-send untouched.
    const now = new Date().toISOString();
    const { error: stampError } = await a.svc
      .from("client_quotes")
      .update({
        status: "sent", sent_at: now, updated_at: now,
        // A resent declined/expired quote starts a fresh decision.
        decided_at: null, decision_note: null,
      })
      .eq("id", quote.id)
      .in("status", ["draft", "sent", "declined", "expired"]);
    if (stampError) {
      console.error("[quotes/send] sent stamp:", stampError.message);
    }

    const recipientProfileId = await profileIdForEmail(a.svc, email);
    if (recipientProfileId) {
      await createNotifications(a.svc, {
        orgId: quote.org_id ?? null,
        userIds: [recipientProfileId],
        title: emailContent.subject,
        link: "/client",
        type: "client_quote",
        relatedType: "quote",
        relatedId: quote.id,
        actorId: a.user.id,
        excludeUserId: a.user.id,
      });
    }

    return NextResponse.json({
      ok: true,
      emailStatus, // sent | failed | not_configured (see Email Log)
      linkExpiresAt: link.expiresAt,
      status: "sent",
    });
  } catch (e) {
    console.error("[quotes/send] error:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Failed to send quote" }, { status: 500 });
  }
}
