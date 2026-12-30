// GET /api/bid-opportunities/[id]/attachments/[attachmentId]
// Returns a short-lived signed URL (or the stored file_url) for one
// attachment on an opportunity the viewer may access.
import { NextRequest, NextResponse } from "next/server";
import { isUuid } from "@/lib/security/validate";
import {
  authorizeBidStaff, jsonError, loadOpportunity, normalizeAttachment,
} from "../../../_lib";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string; attachmentId: string }> };

export async function GET(req: NextRequest, { params }: Ctx) {
  const auth = await authorizeBidStaff(req);
  if ("error" in auth) return auth.error;
  const access = auth.access;
  const { id, attachmentId } = await params;
  const { error } = await loadOpportunity(access, id);
  if (error) return error;
  if (!isUuid(attachmentId)) return jsonError("Invalid attachment id", 400);

  const { data: row, error: attErr } = await access.svc
    .from("bid_attachments").select("*")
    .eq("id", attachmentId).eq("opportunity_id", id).maybeSingle();
  if (attErr) return jsonError(attErr.message, 500);
  if (!row) return jsonError("Attachment not found", 404);
  const att = normalizeAttachment(row);

  if (att.file_url && /^https?:\/\//i.test(att.file_url)) {
    return NextResponse.json({ url: att.file_url, file_name: att.file_name });
  }
  if (att.storage_path) {
    const buckets = [att.bucket_id, "bid-attachments", "contractor-documents"]
      .filter(Boolean) as string[];
    for (const bucket of [...new Set(buckets)]) {
      const { data, error: signErr } = await access.svc.storage
        .from(bucket).createSignedUrl(att.storage_path, 600);
      if (!signErr && data?.signedUrl) {
        return NextResponse.json({ url: data.signedUrl, file_name: att.file_name });
      }
    }
    return jsonError(
      "Could not create a download link for this attachment (storage bucket/path mismatch).",
      502
    );
  }
  return jsonError("This attachment has no file attached", 404);
}
