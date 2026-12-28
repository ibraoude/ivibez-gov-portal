// app/api/email-log/[id]/route.ts — one Email Log row with the
// stored (secret-scrubbed) HTML/text bodies, admin only, org-scoped.
import { NextRequest, NextResponse } from "next/server";
import {
  authorizeEmailLog,
  canAccessEmailLogRow,
  emailLogTableError,
} from "@/lib/email/log-access";
import { REDACTED_MARKER } from "@/lib/email/send";
import { isUuid } from "@/lib/security/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authorizeEmailLog(req);
    if ("error" in auth) return auth.error;
    const { svc } = auth.access;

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
      console.error("[email-log] detail:", error.message);
      return NextResponse.json(
        { error: emailLogTableError(error.message) },
        { status: 500 }
      );
    }
    // Same 404 for missing and out-of-scope rows (no existence leak).
    if (!row || !canAccessEmailLogRow(auth.access, row.organization_id)) {
      return NextResponse.json({ error: "Email log entry not found" }, { status: 404 });
    }

    const redacted =
      (row.body_html ?? "").includes(REDACTED_MARKER) ||
      (row.body_text ?? "").includes(REDACTED_MARKER) ||
      (row.subject ?? "").includes(REDACTED_MARKER);

    return NextResponse.json({
      row,
      // A redacted copy (e.g. invite link) must not be re-sent as-is;
      // the resend route enforces this too.
      canResend: Boolean(row.body_html || row.body_text) && !redacted,
      redacted,
    });
  } catch (e: any) {
    console.error("[email-log] detail error:", e?.message ?? e);
    return NextResponse.json(
      { error: "Failed to load this email" },
      { status: 500 }
    );
  }
}
