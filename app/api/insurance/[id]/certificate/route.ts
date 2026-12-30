/* eslint-disable @typescript-eslint/no-explicit-any -- Part B tables are not in generated Database types yet. */
// app/api/insurance/[id]/certificate/route.ts — certificate of
// insurance upload/download (Part B). ADMIN-ONLY. Files live in the
// PRIVATE 'company-insurance' bucket at {org_id}/{policy_id}/{file};
// downloads are short-lived signed URLs issued after the admin check
// (never a public URL). Replacing a certificate removes the old file.
import { NextRequest, NextResponse } from "next/server";
import { UUID_RE } from "@/lib/invoices/access";
import {
  authenticatePartB,
  badRequest,
  forbidden,
  isAdmin,
  notFound,
} from "@/lib/billing/api-access";
import {
  INSURANCE_BUCKET,
  INSURANCE_COLUMNS,
  INSURANCE_MAX_BYTES,
} from "@/lib/insurance/insurance";
import { loadPolicy } from "@/lib/insurance/load";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_MIME = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
]);

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    if (!UUID_RE.test(id)) return notFound("Policy not found");
    const auth = await authenticatePartB(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    if (!isAdmin(a)) return forbidden("Insurance and bonding records are owner/admin only.");
    const loaded = await loadPolicy(a, id);
    if ("error" in loaded) return loaded.error;
    const policy = loaded.policy;

    const form = await req.formData().catch(() => null);
    const file = form?.get("file");
    if (!(file instanceof File)) return badRequest("Attach the certificate as form field 'file'");
    if (file.size <= 0 || file.size > INSURANCE_MAX_BYTES) {
      return badRequest("Certificate must be 10 MB or smaller");
    }
    if (!ALLOWED_MIME.has(file.type)) {
      return badRequest("Certificate must be a PDF, JPG, PNG, WEBP, DOC or DOCX file");
    }

    const safeName = file.name.replace(/[^A-Za-z0-9._-]+/g, "-").slice(-120) || "certificate";
    const path = `${policy.org_id}/${policy.id}/${Date.now()}-${safeName}`;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const { error: upErr } = await a.svc.storage
      .from(INSURANCE_BUCKET)
      .upload(path, bytes, { contentType: file.type, upsert: false });
    if (upErr) {
      console.error("[insurance] certificate upload:", upErr.message);
      return NextResponse.json(
        { error: "Certificate upload failed — is the company-insurance bucket created (Part B SQL)?" },
        { status: 500 }
      );
    }

    const { data, error } = await a.svc
      .from("company_insurance_policies")
      .update({
        certificate_path: path,
        certificate_file_name: file.name.slice(0, 200),
        certificate_mime_type: file.type,
        certificate_size_bytes: file.size,
      })
      .eq("id", id)
      .select(INSURANCE_COLUMNS)
      .single();
    if (error) {
      await a.svc.storage.from(INSURANCE_BUCKET).remove([path]);
      return NextResponse.json({ error: "Failed to save certificate record" }, { status: 500 });
    }
    if (policy.certificate_path && policy.certificate_path !== path) {
      await a.svc.storage.from(INSURANCE_BUCKET).remove([policy.certificate_path]);
    }
    return NextResponse.json({ policy: data });
  } catch (e) {
    console.error("[insurance] certificate POST:", (e as Error).message);
    return NextResponse.json({ error: "Certificate upload failed" }, { status: 500 });
  }
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    if (!UUID_RE.test(id)) return notFound("Policy not found");
    const auth = await authenticatePartB(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    if (!isAdmin(a)) return forbidden("Insurance and bonding records are owner/admin only.");
    const loaded = await loadPolicy(a, id);
    if ("error" in loaded) return loaded.error;
    if (!loaded.policy.certificate_path) {
      return notFound("No certificate uploaded for this policy");
    }
    const { data, error } = await a.svc.storage
      .from(INSURANCE_BUCKET)
      .createSignedUrl(loaded.policy.certificate_path, 600, {
        download: loaded.policy.certificate_file_name ?? undefined,
      });
    if (error || !data?.signedUrl) {
      return NextResponse.json({ error: "Could not create certificate download link" }, { status: 500 });
    }
    return NextResponse.json({ url: data.signedUrl, expiresInSeconds: 600 });
  } catch (e) {
    console.error("[insurance] certificate GET:", (e as Error).message);
    return NextResponse.json({ error: "Failed to load certificate" }, { status: 500 });
  }
}
