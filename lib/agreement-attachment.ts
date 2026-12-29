// Server-only: branded agreement PDF as an email attachment.
import {
  agreementPdfFilename, createAgreementPdf, type AgreementPdfInput,
} from "@/lib/agreement-pdf";
import { siteBaseUrl } from "@/lib/email/templates";

export async function agreementPdfAttachment(
  input: AgreementPdfInput
): Promise<{ filename: string; content: Buffer } | null> {
  try {
    let logoDataUrl: string | null = null;
    try {
      const res = await fetch(`${siteBaseUrl()}/logo.png`);
      if (res.ok) {
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length < 2_000_000)
          logoDataUrl = `data:image/png;base64,${buf.toString("base64")}`;
      }
    } catch { /* text branding fallback */ }
    const doc = createAgreementPdf({ ...input, logoDataUrl });
    return {
      filename: agreementPdfFilename(input.contractor.companyName, input.status === "signed"),
      content: Buffer.from(doc.output("arraybuffer")),
    };
  } catch (e) {
    console.error("[agreement-pdf] attachment failed:", e instanceof Error ? e.message : e);
    return null; // never block signing/email on PDF generation
  }
}
