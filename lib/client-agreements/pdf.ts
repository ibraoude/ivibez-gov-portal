// lib/client-agreements/pdf.ts — branded client MSA/SOW PDF.
// Same locked-formatting pattern as lib/agreement-pdf.ts (navy #0a1f44 /
// green #15803d header, logo, footer, page numbers, parties box,
// signature block). Admin edits only the template text; {{variables}}
// are prefilled from the client/company/contract record.
import { jsPDF } from "jspdf";
import {
  clientAgreementKindLabel,
  fillClientAgreementVariables,
  type ClientAgreementParty,
} from "./content";

export interface ClientAgreementPdfInput {
  title: string;
  body: string;
  docKind?: string | null;
  client: ClientAgreementParty;
  status?: string | null;
  signerName?: string | null;
  signerTitle?: string | null;
  signerEmail?: string | null;
  signedAt?: string | null;
  signedIp?: string | null;
  /** iVIbeZ signature — signed first, before sending. */
  primeSignerName?: string | null;
  primeSignerTitle?: string | null;
  primeSignedAt?: string | null;
  sentAt?: string | null;
  logoDataUrl?: string | null;
}

const NAVY: [number, number, number] = [10, 31, 68];
const GREEN: [number, number, number] = [21, 128, 61];
const SLATE: [number, number, number] = [51, 65, 85];

function fmtDate(v?: string | null): string {
  if (!v) return "—";
  const d = new Date(v);
  return Number.isNaN(d.getTime())
    ? "—"
    : d.toLocaleDateString("en-US", {
        year: "numeric",
        month: "long",
        day: "numeric",
      });
}

export function createClientAgreementPdf(
  input: ClientAgreementPdfInput
): jsPDF {
  const doc = new jsPDF({ unit: "mm", format: "letter" });
  const W = 215.9,
    H = 279.4,
    M = 18,
    CW = W - M * 2;
  const body = fillClientAgreementVariables(input.body, input.client);
  let y = 0;

  const header = () => {
    doc.setFillColor(...NAVY);
    doc.rect(0, 0, W, 26, "F");
    doc.setFillColor(...GREEN);
    doc.rect(0, 26, W, 1.6, "F");
    if (input.logoDataUrl) {
      try {
        doc.addImage(input.logoDataUrl, "PNG", M, 4, 18, 18);
      } catch {
        /* text brand below */
      }
    }
    const tx = input.logoDataUrl ? M + 22 : M;
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(15);
    doc.text("iVIbeZ Solutions LLC", tx, 12);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.text("Facility · Janitorial · Professional Services", tx, 18);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.text(
      input.status === "signed"
        ? "FULLY SIGNED AGREEMENT"
        : input.primeSignedAt
          ? "SIGNED BY iVIBEZ — COUNTERSIGN"
          : clientAgreementKindLabel(input.docKind).toUpperCase(),
      W - M,
      12,
      { align: "right" }
    );
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.text("Contact@ivibezsolutions.com · 302-468-7119", W - M, 18, {
      align: "right",
    });
    y = 38;
  };
  const footer = (page: number, total: number) => {
    doc.setDrawColor(...GREEN);
    doc.setLineWidth(0.6);
    doc.line(M, H - 14, W - M, H - 14);
    doc.setTextColor(...SLATE);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.text(
      "iVIbeZ Solutions LLC · Maryland · DC · Virginia · Delaware · Pennsylvania · New Jersey",
      M,
      H - 9
    );
    doc.text(`Page ${page} of ${total}`, W - M, H - 9, { align: "right" });
  };
  const ensure = (need: number) => {
    if (y + need > H - 20) {
      doc.addPage();
      header();
    }
  };

  header();
  doc.setTextColor(...NAVY);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(17);
  for (const line of doc.splitTextToSize(
    input.title || clientAgreementKindLabel(input.docKind),
    CW
  )) {
    doc.text(line, W / 2, y, { align: "center" });
    y += 7;
  }
  y += 2;

  // Prefilled parties box (client / company / contract).
  const c = input.client;
  const rows: [string, string][] = [
    ["Provider", "iVIbeZ Solutions LLC"],
    ["Client", c.companyName?.trim() || "—"],
    ["Client contact", c.contactName?.trim() || "—"],
    ["Email", c.email?.trim() || "—"],
    ...(c.phone ? [["Phone", c.phone] as [string, string]] : []),
    ...(c.contractTitle
      ? [["Engagement", c.contractTitle] as [string, string]]
      : []),
    ...(c.contractNumber
      ? [["Contract number", c.contractNumber] as [string, string]]
      : []),
    [
      "Date",
      fmtDate(input.signedAt ?? input.sentAt ?? new Date().toISOString()),
    ],
    ...(input.primeSignerName
      ? [
          [
            "Signed by iVIbeZ",
            `${input.primeSignerName}${input.primeSignerTitle ? `, ${input.primeSignerTitle}` : ""}${input.primeSignedAt ? ` · ${fmtDate(input.primeSignedAt)}` : ""}`,
          ] as [string, string],
        ]
      : []),
    [
      "Status",
      input.status === "signed"
        ? "fully signed (both parties)"
        : input.primeSignedAt
          ? "signed by iVIbeZ — awaiting client countersignature"
          : (input.status ?? "draft").replaceAll("_", " "),
    ],
  ];
  const boxH = rows.length * 5.6 + 6;
  ensure(boxH + 6);
  doc.setFillColor(238, 242, 255);
  doc.setDrawColor(...NAVY);
  doc.setLineWidth(0.3);
  doc.roundedRect(M, y, CW, boxH, 2, 2, "FD");
  let by = y + 7;
  for (const [k, v] of rows) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(...NAVY);
    doc.text(k, M + 4, by);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(...SLATE);
    doc.text(doc.splitTextToSize(v, CW - 48)[0] ?? v, M + 44, by);
    by += 5.6;
  }
  y += boxH + 8;

  // Body: content only — headings/paragraphs auto-formatted.
  const blocks = body
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean);
  for (const block of blocks) {
    const flat = block.replace(/\s*\n\s*/g, " ").trim();
    if (/^(master services agreement|statement of work)$/i.test(flat))
      continue; // title already shown
    const isHeading =
      /^\d+\.\s+[A-Z][A-Z /&-]{2,}$/.test(flat) ||
      (/^[A-Z][A-Z /&-]{4,}$/.test(flat) && flat.length < 70);
    if (isHeading) {
      ensure(14);
      y += 3;
      doc.setFont("helvetica", "bold");
      doc.setFontSize(11);
      doc.setTextColor(...NAVY);
      doc.text(flat, M, y);
      y += 2;
      doc.setDrawColor(...GREEN);
      doc.setLineWidth(0.5);
      doc.line(M, y, M + 22, y);
      y += 6;
    } else {
      doc.setFont("times", "normal");
      doc.setFontSize(10.5);
      doc.setTextColor(30, 41, 59);
      for (const line of doc.splitTextToSize(flat, CW)) {
        ensure(6);
        doc.text(line, M, y);
        y += 5.4;
      }
      y += 3.5;
    }
  }

  // Signature block (locked, prefilled) — iVIbeZ first, client second.
  ensure(52);
  y += 4;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.setTextColor(...NAVY);
  doc.text("SIGNATURES", M, y);
  y += 8;
  const sig = (label: string, name: string, detail: string) => {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9.5);
    doc.setTextColor(...NAVY);
    doc.text(label, M, y);
    y += 7;
    doc.setFont("times", "italic");
    doc.setFontSize(13);
    doc.setTextColor(30, 41, 59);
    doc.text(name || " ", M, y);
    y += 2;
    doc.setDrawColor(...SLATE);
    doc.setLineWidth(0.3);
    doc.line(M, y, M + 82, y);
    y += 5;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(...SLATE);
    doc.text(detail, M, y);
    y += 10;
  };
  sig(
    "iVIbeZ Solutions LLC (Provider) — signed first:",
    input.primeSignerName ?? "",
    `${input.primeSignerTitle ? `${input.primeSignerTitle} · ` : ""}Provider` +
      `${input.primeSignedAt ? ` · Signed ${fmtDate(input.primeSignedAt)}` : ""}` +
      " · Contact@ivibezsolutions.com"
  );
  sig(
    "Client (countersignature):",
    input.signedAt ? (input.signerName ?? "") : "",
    `${c.companyName ?? "Client"}${input.signerTitle ? ` · ${input.signerTitle}` : ""}` +
      `${input.signedAt ? ` · Countersigned ${fmtDate(input.signedAt)}` : " · Awaiting countersignature"}` +
      `${input.signerEmail ? ` · ${input.signerEmail}` : c.email ? ` · ${c.email}` : ""}` +
      `${input.signedIp ? ` · IP ${input.signedIp}` : ""}`
  );

  const total = doc.getNumberOfPages();
  for (let p = 1; p <= total; p++) {
    doc.setPage(p);
    footer(p, total);
  }
  return doc;
}

export async function createClientAgreementPdfBlob(
  input: ClientAgreementPdfInput
): Promise<Blob> {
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
    } catch {
      logoDataUrl = null;
    }
  }
  return createClientAgreementPdf({ ...input, logoDataUrl }).output("blob");
}

export function clientAgreementPdfFilename(
  company?: string | null,
  kind?: string | null,
  signed = false
): string {
  const slug = (company ?? "client")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  const k = kind === "sow" ? "sow" : "msa";
  return `ivibez-${k}-${slug || "client"}${signed ? "-signed" : ""}.pdf`;
}
