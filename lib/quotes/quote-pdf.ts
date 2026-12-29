// lib/quotes/quote-pdf.ts — branded client quote PDF (navy/green,
// logo, footer, page numbers), matching the agreement/invoice PDFs.
// CLIENT-SAFE ONLY: quote number, client, title, scope, client amount,
// validity and standard terms. Contractor cost, contract amount,
// budget and profit/margin must never be passed in or printed here.
import { jsPDF } from "jspdf";

export interface QuotePdfInput {
  quoteNumber?: string | null;
  clientName?: string | null;
  clientEmail?: string | null;
  title?: string | null;
  scope?: string | null;
  /** Client price only (client_quotes.amount). */
  amount?: number | string | null;
  status?: string | null;
  validUntil?: string | null;
  sentAt?: string | null;
  createdAt?: string | null;
  logoDataUrl?: string | null;
}

export const QUOTE_TERMS = [
  "This quote covers the scope described above. Work outside that scope may change the price and schedule; any change will be agreed in writing before the additional work begins.",
  "Approving this quote authorizes iVIbeZ Solutions LLC to schedule the work and take the next steps with you. Final scheduling is confirmed with you directly.",
  "Unless stated otherwise above, taxes or government fees, if applicable, are not included. Payment terms will be shown on the invoice or agreement for the work.",
  "This quote is valid until the date shown above. After that date, pricing and availability may change and an updated quote may be issued.",
] as const;

const NAVY: [number, number, number] = [10, 31, 68];
const GREEN: [number, number, number] = [21, 128, 61];
const SLATE: [number, number, number] = [51, 65, 85];

function fmtDate(v?: string | null): string {
  if (!v) return "—";
  const d = new Date(v.length <= 10 ? `${v}T12:00:00Z` : v);
  return Number.isNaN(d.getTime())
    ? "—"
    : d.toLocaleDateString("en-US", {
        year: "numeric", month: "long", day: "numeric", timeZone: "UTC",
      });
}

function fmtMoney(v?: number | string | null): string {
  const n = Number(v);
  return v == null || v === "" || !Number.isFinite(n)
    ? "—"
    : n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

const STATUS_LABEL: Record<string, string> = {
  draft: "Draft", sent: "Awaiting decision", approved: "Approved",
  declined: "Declined", expired: "Expired", converted: "Approved",
};

export function quotePdfFilename(quoteNumber?: string | null): string {
  const slug = (quoteNumber ?? "quote").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `ivibez-quote-${slug || "quote"}.pdf`;
}

export function createQuotePdf(input: QuotePdfInput): jsPDF {
  const doc = new jsPDF({ unit: "mm", format: "letter" });
  const W = 215.9, H = 279.4, M = 18, CW = W - M * 2;
  let y = 0;

  const header = () => {
    doc.setFillColor(...NAVY);
    doc.rect(0, 0, W, 26, "F");
    doc.setFillColor(...GREEN);
    doc.rect(0, 26, W, 1.6, "F");
    if (input.logoDataUrl) {
      try { doc.addImage(input.logoDataUrl, "PNG", M, 4, 18, 18); } catch { /* text brand */ }
    }
    const tx = input.logoDataUrl ? M + 22 : M;
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold"); doc.setFontSize(15);
    doc.text("iVIbeZ Solutions LLC", tx, 12);
    doc.setFont("helvetica", "normal"); doc.setFontSize(8.5);
    doc.text("Facility · Janitorial · Professional Services", tx, 18);
    doc.setFont("helvetica", "bold"); doc.setFontSize(14);
    doc.text("QUOTE", W - M, 12, { align: "right" });
    doc.setFont("helvetica", "normal"); doc.setFontSize(8.5);
    doc.text("Contact@ivibezsolutions.com · 302-468-7119", W - M, 18, { align: "right" });
    y = 38;
  };
  const footer = (page: number, total: number) => {
    doc.setDrawColor(...GREEN); doc.setLineWidth(0.6);
    doc.line(M, H - 14, W - M, H - 14);
    doc.setTextColor(...SLATE); doc.setFont("helvetica", "normal"); doc.setFontSize(7.5);
    doc.text("iVIbeZ Solutions LLC · Maryland · DC · Virginia · Delaware · Pennsylvania · New Jersey", M, H - 9);
    doc.text(`Page ${page} of ${total}`, W - M, H - 9, { align: "right" });
  };
  const ensure = (need: number) => {
    if (y + need > H - 20) { doc.addPage(); header(); }
  };
  const heading = (text: string) => {
    ensure(14); y += 3;
    doc.setFont("helvetica", "bold"); doc.setFontSize(11); doc.setTextColor(...NAVY);
    doc.text(text, M, y); y += 2;
    doc.setDrawColor(...GREEN); doc.setLineWidth(0.5); doc.line(M, y, M + 22, y);
    y += 6;
  };
  const paragraph = (text: string, size = 10.5) => {
    doc.setFont("helvetica", "normal"); doc.setFontSize(size); doc.setTextColor(30, 41, 59);
    for (const line of doc.splitTextToSize(text, CW)) {
      ensure(6); doc.text(line, M, y); y += 5.4;
    }
    y += 3.5;
  };

  header();
  doc.setTextColor(...NAVY); doc.setFont("helvetica", "bold"); doc.setFontSize(17);
  for (const line of doc.splitTextToSize(input.title?.trim() || "Service Quote", CW)) {
    doc.text(line, W / 2, y, { align: "center" }); y += 7;
  }
  y += 2;

  // Quote details box (client-safe fields only)
  const rows: [string, string][] = [
    ["Quote number", input.quoteNumber?.trim() || "—"],
    ["Prepared for", input.clientName?.trim() || "—"],
    ...(input.clientEmail ? [["Client email", input.clientEmail] as [string, string]] : []),
    ["Quote date", fmtDate(input.sentAt ?? input.createdAt ?? new Date().toISOString())],
    ["Valid until", fmtDate(input.validUntil)],
    ["Status", STATUS_LABEL[(input.status ?? "draft").toLowerCase()] ?? (input.status ?? "Draft")],
  ];
  const boxH = rows.length * 5.6 + 6;
  ensure(boxH + 6);
  doc.setFillColor(238, 242, 255); doc.setDrawColor(...NAVY); doc.setLineWidth(0.3);
  doc.roundedRect(M, y, CW, boxH, 2, 2, "FD");
  let by = y + 7;
  for (const [k, v] of rows) {
    doc.setFont("helvetica", "bold"); doc.setFontSize(9); doc.setTextColor(...NAVY);
    doc.text(k, M + 4, by);
    doc.setFont("helvetica", "normal"); doc.setTextColor(...SLATE);
    doc.text(doc.splitTextToSize(v, CW - 48)[0] ?? v, M + 44, by);
    by += 5.6;
  }
  y += boxH + 6;

  heading("SCOPE OF WORK");
  paragraph(input.scope?.trim() || input.title?.trim() || "Services as discussed with iVIbeZ Solutions LLC.");

  // Amount box
  ensure(26);
  doc.setFillColor(...NAVY);
  doc.roundedRect(M, y, CW, 20, 2, 2, "F");
  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold"); doc.setFontSize(11);
  doc.text("Quote amount", M + 5, y + 9);
  doc.setFont("helvetica", "normal"); doc.setFontSize(8.5);
  doc.text(input.validUntil ? `Valid until ${fmtDate(input.validUntil)}` : "See terms below", M + 5, y + 15.5);
  doc.setFont("helvetica", "bold"); doc.setFontSize(18);
  doc.text(fmtMoney(input.amount), W - M - 5, y + 13.5, { align: "right" });
  y += 27;

  heading("TERMS");
  QUOTE_TERMS.forEach((term, i) => paragraph(`${i + 1}. ${term}`, 9.5));

  heading("ACCEPTANCE");
  paragraph(
    "Approve or decline online using the secure link in our email — no account needed. " +
    "Questions? Reply to that email, call 302-468-7119, or email Contact@ivibezsolutions.com. " +
    "Thank you for considering iVIbeZ Solutions LLC."
  );

  const total = doc.getNumberOfPages();
  for (let p = 1; p <= total; p++) { doc.setPage(p); footer(p, total); }
  return doc;
}

export async function createQuotePdfBlob(input: QuotePdfInput): Promise<Blob> {
  let logoDataUrl = input.logoDataUrl ?? null;
  if (!logoDataUrl && typeof window !== "undefined") {
    try {
      const res = await fetch("/logo.png");
      if (res.ok) {
        const blob = await res.blob();
        if (blob.size < 2_000_000) {
          logoDataUrl = await new Promise<string>((resolve, reject) => {
            const r = new FileReader();
            r.onload = () => resolve(String(r.result));
            r.onerror = reject;
            r.readAsDataURL(blob);
          });
        }
      }
    } catch { logoDataUrl = null; }
  }
  return createQuotePdf({ ...input, logoDataUrl }).output("blob");
}
