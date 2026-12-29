// app/api/email-log/[id]/resend/route.ts — re-send a logged email
// to its original recipient (admin only, org-scoped). The re-send
// goes through sendRenderedEmail, so it creates a NEW email_logs row
// (template "resend:<original>", sent_by = the admin who clicked).
//
// Blocked when the stored copy was secret-scrubbed (invite tokens,
// passwords): re-sending the redacted body would mail a broken
// link. Use the original flow instead (e.g. Invitations -> Resend,
// which issues a fresh token).
import { NextRequest, NextResponse } from "next/server";
import {
  authorizeEmailLog,
  canAccessEmailLogRow,
  emailLogTableError,
} from "@/lib/email/log-access";
import { sendRenderedEmail, REDACTED_MARKER } from "@/lib/email/send";
import { isUuid } from "@/lib/security/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authorizeEmailLog(req);
    if ("error" in auth) return auth.error;
    const { svc, user } = auth.access;

    const { id } = await context.params;
    if (!isUuid(id)) {
      return NextResponse.json({ error: "Invalid email log id" }, { status: 400 });
    }

    const { data: row, error } = await svc
      .from("email_logs")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (error) {
      console.error("[email-log] resend load:", error.message);
      return NextResponse.json(
        { error: emailLogTableError(error.message) },
        { status: 500 }
      );
    }
    if (!row || !canAccessEmailLogRow(auth.access, row.organization_id)) {
      return NextResponse.json({ error: "Email log entry not found" }, { status: 404 });
    }
    if (!row.body_html && !row.body_text) {
      return NextResponse.json(
        { error: "No stored body for this email, so it cannot be re-sent." },
        { status: 409 }
      );
    }
    const redacted =
      (row.body_html ?? "").includes(REDACTED_MARKER) ||
      (row.body_text ?? "").includes(REDACTED_MARKER) ||
      (row.subject ?? "").includes(REDACTED_MARKER);
    if (redacted) {
      return NextResponse.json(
        {
          error:
            "This email contained a secret (for example an invite link) that was scrubbed from the log, so the stored copy cannot be re-sent. Use the original flow instead — for invites, Invitations -> Resend issues a fresh link.",
        },
        { status: 409 }
      );
    }

    const status = await sendRenderedEmail({
      to: row.recipient,
      email: {
        subject: row.subject,
        html: row.body_html ?? "",
        text: row.body_text ?? "",
      },
      replyTo: row.reply_to ?? undefined,
      template: `resend:${row.template ?? "unknown"}`.slice(0, 120),
      organizationId: row.organization_id ?? null,
      sentBy: user.id,
      sentByEmail: user.email ?? null,
      // Carry the original record link (0029) onto the re-send row.
      relatedType: row.related_type ?? null,
      relatedId: row.related_id ?? null,
      crmContactId: row.crm_contact_id ?? null,
      recipientProfileId: row.recipient_profile_id ?? null,
    });

    console.log(
      `[email-log] resend of ${id} to recipient by=${user.id} status=${status}`
    );
    return NextResponse.json({ ok: status === "sent", status });
  } catch (e: any) {
    console.error("[email-log] resend error:", e?.message ?? e);
    return NextResponse.json(
      { error: "Failed to re-send this email" },
      { status: 500 }
    );
  }
}
