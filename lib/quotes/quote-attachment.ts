// Server-only: branded quote PDF as an email attachment (same
// pattern as lib/agreement-attachment.ts). Client-safe fields only.
import {
  createQuotePdf, quotePdfFilename, type QuotePdfInput,
} from "@/lib/quotes/quote-pdf";
import { siteBaseUrl } from "@/lib/email/templates";

export async function quotePdfAttachment(
  input: QuotePdfInput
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
    const doc = createQuotePdf({ ...input, logoDataUrl });
    return {
      filename: quotePdfFilename(input.quoteNumber),
      content: Buffer.from(doc.output("arraybuffer")),
    };
  } catch (e) {
    console.error("[quote-pdf] attachment failed:", e instanceof Error ? e.message : e);
    return null; // never block sending the quote on PDF generation
  }
}
