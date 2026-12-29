// lib/agreement-pdf.ts — branded subcontractor agreement PDF.
// Formatting is LOCKED here (navy/green header, logo, footer, page
// numbers, parties box, signature block). Admin edits only the text
// content; {{variables}} are prefilled from the contractor record.
import { jsPDF } from "jspdf";

export interface AgreementParty {
  companyName?: string | null;
  contactName?: string | null;
  email?: string | null;
  phone?: string | null;
  trade?: string | null;
}

export interface AgreementPdfInput {
  title: string;
  body: string;
  contractor: AgreementParty;
  status?: string | null;
  signerName?: string | null;
  signerEmail?: string | null;
  signedAt?: string | null;
  signedIp?: string | null;
  /** Prime (iVIbeZ) signature — signed first, before sending. */
  primeSignerName?: string | null;
  primeSignerTitle?: string | null;
  primeSignedAt?: string | null;
  sentAt?: string | null;
  logoDataUrl?: string | null;
}

export const AGREEMENT_VARIABLES = [
  { token: "{{contractor_company}}", label: "Contractor company" },
  { token: "{{contractor_contact}}", label: "Contact name" },
  { token: "{{contractor_email}}", label: "Contractor email" },
  { token: "{{contractor_phone}}", label: "Contractor phone" },
  { token: "{{contractor_trade}}", label: "Trade / services" },
  { token: "{{today}}", label: "Today's date" },
] as const;

export function fillAgreementVariables(body: string, c: AgreementParty): string {
  const map: Record<string, string> = {
    contractor_company: c.companyName?.trim() || "[Contractor company]",
    contractor_contact: c.contactName?.trim() || "[Contact name]",
    contractor_email: c.email?.trim() || "[Contractor email]",
    contractor_phone: c.phone?.trim() || "[Contractor phone]",
    contractor_trade: c.trade?.trim() || "[Trade / services]",
    today: new Date().toLocaleDateString("en-US", {
      year: "numeric", month: "long", day: "numeric",
    }),
  };
  return body.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (m, k: string) =>
    map[k.toLowerCase()] ?? m
  );
}

const NAVY: [number, number, number] = [10, 31, 68];
const GREEN: [number, number, number] = [21, 128, 61];
const SLATE: [number, number, number] = [51, 65, 85];

function fmtDate(v?: string | null): string {
  if (!v) return "—";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString("en-US", {
    year: "numeric", month: "long", day: "numeric",
  });
}

export function createAgreementPdf(input: AgreementPdfInput): jsPDF {
  const doc = new jsPDF({ unit: "mm", format: "letter" });
  const W = 215.9, H = 279.4, M = 18, CW = W - M * 2;
  const body = fillAgreementVariables(input.body, input.contractor);
  let y = 0;

  const header = () => {
    doc.setFillColor(...NAVY);
    doc.rect(0, 0, W, 26, "F");
    doc.setFillColor(...GREEN);
    doc.rect(0, 26, W, 1.6, "F");
    if (input.logoDataUrl) {
      try { doc.addImage(input.logoDataUrl, "PNG", M, 4, 18, 18); } catch { /* text brand below */ }
    }
    const tx = input.logoDataUrl ? M + 22 : M;
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold"); doc.setFontSize(15);
    doc.text("iVIbeZ Solutions LLC", tx, 12);
    doc.setFont("helvetica", "normal"); doc.setFontSize(8.5);
    doc.text("Facility · Janitorial · Professional Services", tx, 18);
    doc.setFont("helvetica", "bold"); doc.setFontSize(9);
    doc.text(input.status === "signed" ? "FULLY SIGNED AGREEMENT"
      : input.primeSignedAt ? "SIGNED BY iVIBEZ — COUNTERSIGN"
      : "SUBCONTRACTOR AGREEMENT",
      W - M, 12, { align: "right" });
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

  header();
  // Title (locked formatting)
  doc.setTextColor(...NAVY); doc.setFont("helvetica", "bold"); doc.setFontSize(17);
  for (const line of doc.splitTextToSize(input.title || "Subcontractor Agreement", CW)) {
    doc.text(line, W / 2, y, { align: "center" }); y += 7;
  }
  y += 2;

  // Prefilled parties box
  const c = input.contractor;
  const rows: [string, string][] = [
    ["Prime Contractor", "iVIbeZ Solutions LLC"],
    ["Subcontractor", c.companyName?.trim() || "—"],
    ["Contact", c.contactName?.trim() || "—"],
    ["Email", c.email?.trim() || "—"],
    ...(c.phone ? [["Phone", c.phone] as [string, string]] : []),
    ...(c.trade ? [["Trade / services", c.trade] as [string, string]] : []),
    ["Date", fmtDate(input.signedAt ?? input.sentAt ?? new Date().toISOString())],
    ...(input.primeSignerName
      ? [["Signed by iVIbeZ", `${input.primeSignerName}${input.primeSignerTitle ? `, ${input.primeSignerTitle}` : ""}${input.primeSignedAt ? ` · ${fmtDate(input.primeSignedAt)}` : ""}`] as [string, string]]
      : []),
    ["Status", input.status === "signed" ? "fully signed (both parties)"
      : input.primeSignedAt ? "signed by iVIbeZ — awaiting contractor countersignature"
      : (input.status ?? "draft").replaceAll("_", " ")],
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
  y += boxH + 8;

  // Body: content only — headings/paragraphs auto-formatted.
  const blocks = body.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
  for (const block of blocks) {
    const flat = block.replace(/\s*\n\s*/g, " ").trim();
    if (/^subcontractor agreement$/i.test(flat)) continue; // title already shown
    const isHeading = /^\d+\.\s+[A-Z][A-Z /&-]{2,}$/.test(flat) ||
      (/^[A-Z][A-Z /&-]{4,}$/.test(flat) && flat.length < 70);
    if (isHeading) {
      ensure(14); y += 3;
      doc.setFont("helvetica", "bold"); doc.setFontSize(11); doc.setTextColor(...NAVY);
      doc.text(flat, M, y); y += 2;
      doc.setDrawColor(...GREEN); doc.setLineWidth(0.5); doc.line(M, y, M + 22, y);
      y += 6;
    } else {
      doc.setFont("times", "normal"); doc.setFontSize(10.5); doc.setTextColor(30, 41, 59);
      for (const line of doc.splitTextToSize(flat, CW)) {
        ensure(6); doc.text(line, M, y); y += 5.4;
      }
      y += 3.5;
    }
  }

  // Signature block (locked, prefilled)
  ensure(52); y += 4;
  doc.setFont("helvetica", "bold"); doc.setFontSize(11); doc.setTextColor(...NAVY);
  doc.text("SIGNATURES", M, y); y += 8;
  const sig = (label: string, name: string, detail: string) => {
    doc.setFont("helvetica", "bold"); doc.setFontSize(9.5); doc.setTextColor(...NAVY);
    doc.text(label, M, y); y += 7;
    doc.setFont("times", "italic"); doc.setFontSize(13); doc.setTextColor(30, 41, 59);
    doc.text(name || " ", M, y); y += 2;
    doc.setDrawColor(...SLATE); doc.setLineWidth(0.3); doc.line(M, y, M + 82, y); y += 5;
    doc.setFont("helvetica", "normal"); doc.setFontSize(8.5); doc.setTextColor(...SLATE);
    doc.text(detail, M, y); y += 10;
  };
  sig("iVIbeZ Solutions LLC (Prime Contractor) — signed first:",
    input.primeSignerName ?? "",
    `${input.primeSignerTitle ? `${input.primeSignerTitle} · ` : ""}Prime Contractor` +
    `${input.primeSignedAt ? ` · Signed ${fmtDate(input.primeSignedAt)}` : ""}` +
    " · Contact@ivibezsolutions.com");
  sig("Subcontractor (countersignature):",
    input.signedAt ? (input.signerName ?? "") : "",
    `${c.companyName ?? "Subcontractor"}${input.signedAt ? ` · Countersigned ${fmtDate(input.signedAt)}` : " · Awaiting countersignature"}` +
    `${input.signerEmail ? ` · ${input.signerEmail}` : c.email ? ` · ${c.email}` : ""}` +
    `${input.signedIp ? ` · IP ${input.signedIp}` : ""}`);

  const total = doc.getNumberOfPages();
  for (let p = 1; p <= total; p++) { doc.setPage(p); footer(p, total); }
  return doc;
}

export async function createAgreementPdfBlob(input: AgreementPdfInput): Promise<Blob> {
  let logoDataUrl = input.logoDataUrl ?? null;
  if (!logoDataUrl && typeof window !== "undefined") {
    try {
      const res = await fetch("/logo.png");
      if (res.ok) {
        const blob = await res.blob();
        logoDataUrl = await new Promise<string>((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(String(r.result));
          r.onerror = reject;
          r.readAsDataURL(blob);
        });
      }
    } catch { logoDataUrl = null; }
  }
  return createAgreementPdf({ ...input, logoDataUrl }).output("blob");
}

export function agreementPdfFilename(company?: string | null, signed = false): string {
  const slug = (company ?? "contractor").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `ivibez-subcontractor-agreement-${slug || "contractor"}${signed ? "-signed" : ""}.pdf`;
}
