// POST /api/inbox/reply { messageId, body } — staff reply to an inbox
// message from the dashboard: sent via Resend (Email Log, related to
// the message/CRM/record), recorded as an outbound inbox row + CRM
// note, original marked replied, client notified in-app if they have
// an account. Replaces the old mailto: link, whose replies were
// invisible to the system.
import { NextRequest, NextResponse } from "next/server";
import { authenticateInvoiceCaller } from "@/lib/invoices/access";
import { sendRenderedEmail } from "@/lib/email/send";
import { inboxReplyEmail } from "@/lib/email/templates";
import { createNotifications, profileIdForEmail } from "@/lib/notifications/create";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { capString, isUuid } from "@/lib/security/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/inbox/reply", 30))) {
      return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    }
    const body = await req.json().catch(() => null);
    const messageId = typeof body?.messageId === "string" ? body.messageId.trim() : "";
    const text = capString(body?.body, 10000);
    if (!isUuid(messageId) || !text) {
      return NextResponse.json({ error: "messageId and a reply are required" }, { status: 400 });
    }
    const auth = await authenticateInvoiceCaller(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    if (!a.isPlatformAdmin && !a.isOrgAdmin && !a.isManager) {
      return NextResponse.json({ error: "Only an owner, admin or manager can reply" }, { status: 403 });
    }
    const { data: msg } = await a.svc.from("inbox_messages")
      .select("*").eq("id", messageId).maybeSingle();
    if (!msg || (!a.isPlatformAdmin && msg.org_id && msg.org_id !== a.organizationId)) {
      return NextResponse.json({ error: "Message not found" }, { status: 404 });
    }
    // 0034: manager replies only on messages linked to records
    // assigned to them; unlinked triage is admin work (message bodies
    // may carry budgets/amounts).
    if (a.isManager && !a.isPlatformAdmin && !a.isOrgAdmin) {
      const checks: Promise<boolean>[] = [];
      const own = async (table: string, id: string | null, col: string) => {
        if (!id) return false;
        const { data } = await a.svc.from(table).select(col).eq("id", id).maybeSingle();
        return data?.[col] === a.user.id;
      };
      checks.push(own("contracts", msg.contract_id, "owner_id"));
      checks.push(own("service_requests", msg.service_request_id, "assigned_to"));
      checks.push(own("proposals", msg.proposal_id, "owner_id"));
      checks.push(own("invoices", msg.invoice_id, "assigned_to"));
      checks.push(own("crm_contacts", msg.crm_contact_id, "owner_id"));
      checks.push(own("seller_leads", msg.seller_lead_id, "assigned_to"));
      if (!(await Promise.all(checks)).some(Boolean)) {
        return NextResponse.json({ error: "Message not found" }, { status: 404 });
      }
    }
    const relatedType = msg.service_request_id ? "service_request"
      : msg.contract_id ? "contract"
      : msg.proposal_id ? "proposal"
      : msg.invoice_id ? "invoice"
      : msg.seller_lead_id ? "seller_lead"
      : msg.contractor_application_id ? "contractor_application"
      : msg.contact_submission_id ? "contact_submission"
      : msg.gov_submission_id ? "gov_submission"
      : msg.realestate_submission_id ? "realestate_submission"
      : "inbox_message";
    const relatedId = msg.service_request_id ?? msg.contract_id ??
      msg.proposal_id ?? msg.invoice_id ?? msg.seller_lead_id ??
      msg.contractor_application_id ?? msg.contact_submission_id ??
      msg.gov_submission_id ?? msg.realestate_submission_id ?? msg.id;
    const recipientProfileId = msg.profile_id ?? await profileIdForEmail(a.svc, msg.email);
    const emailStatus = await sendRenderedEmail({
      to: msg.email,
      email: inboxReplyEmail({ name: msg.name, subject: msg.subject, body: text }),
      template: "inbox_reply",
      organizationId: msg.org_id ?? a.organizationId,
      sentBy: a.user.id,
      sentByEmail: a.user.email ?? a.profile?.email ?? null,
      relatedType, relatedId,
      crmContactId: msg.crm_contact_id ?? null,
      recipientProfileId,
    });
    // Outbound record (0029 direction/profile/links; fallback stripped).
    const outbound: Record<string, unknown> = {
      org_id: msg.org_id, name: a.profile?.full_name ?? "iVIbeZ Solutions",
      company: msg.company, email: msg.email, service: msg.service,
      subject: msg.subject ? `Re: ${msg.subject}` : "Reply from iVIbeZ Solutions",
      message: text, source_page: "/inbox", status: "read",
      email_notification_status: emailStatus,
      client_confirmation_status: emailStatus,
      crm_contact_id: msg.crm_contact_id ?? null,
      direction: "outbound",
      profile_id: recipientProfileId,
      service_request_id: msg.service_request_id ?? null,
      contract_id: msg.contract_id ?? null,
      proposal_id: msg.proposal_id ?? null,
      invoice_id: msg.invoice_id ?? null,
      client_document_id: msg.client_document_id ?? null,
      seller_lead_id: msg.seller_lead_id ?? null,
      contractor_application_id: msg.contractor_application_id ?? null,
      contact_submission_id: msg.contact_submission_id ?? null,
      gov_submission_id: msg.gov_submission_id ?? null,
      realestate_submission_id: msg.realestate_submission_id ?? null,
    };
    let { error: outErr } = await a.svc.from("inbox_messages").insert(outbound);
    if (outErr) {
      for (const k of ["direction", "profile_id", "service_request_id", "contract_id",
        "proposal_id", "invoice_id", "client_document_id", "seller_lead_id",
        "contractor_application_id", "contact_submission_id",
        "gov_submission_id", "realestate_submission_id"]) delete outbound[k];
      ({ error: outErr } = await a.svc.from("inbox_messages").insert(outbound));
      if (outErr) console.error("[inbox/reply] outbound record failed:", outErr.message);
    }
    await a.svc.from("inbox_messages").update({ status: "replied" }).eq("id", msg.id);
    if (msg.crm_contact_id) {
      try {
        await a.svc.from("crm_notes").insert({
          org_id: msg.org_id, contact_id: msg.crm_contact_id,
          author_id: a.user.id, body: `Reply sent: ${text}`,
        });
        await a.svc.from("crm_contacts")
          .update({ last_contact_at: new Date().toISOString() }).eq("id", msg.crm_contact_id);
      } catch { /* best-effort */ }
    }
    if (recipientProfileId) {
      await createNotifications(a.svc, {
        orgId: msg.org_id, userIds: [recipientProfileId],
        title: "Reply from iVIbeZ Solutions", body: text.slice(0, 500),
        link: "/client", type: "inbox_reply",
        relatedType, relatedId, actorId: a.user.id,
      });
    }
    return NextResponse.json({ ok: true, emailStatus });
  } catch (e) {
    console.error("[inbox/reply] error:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Failed to send reply" }, { status: 500 });
  }
}
