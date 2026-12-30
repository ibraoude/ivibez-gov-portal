// lib/client-agreements/email.ts — server-only MSA/SOW emails, built on
// the shared branded layout (lib/email/templates renderEmailLayout) and
// sent/logged through lib/email/send sendRenderedEmail by the routes.
// No internal costs, margins, or another customer's data in these emails.
import {
  renderEmailLayout,
  type RenderedEmail,
} from "@/lib/email/templates";

function greeting(name: string | null | undefined): string {
  const first = name?.trim().split(/\s+/)[0];
  return first ? `Hello ${first},` : "Hello,";
}
function detailRows(
  pairs: [string, string | null | undefined][]
): [string, string][] {
  return pairs.filter((p): p is [string, string] => Boolean(p[1]?.trim()));
}

export function clientAgreementSentEmail(p: {
  name?: string | null;
  title: string;
  company?: string | null;
  contractTitle?: string | null;
  signUrl: string;
  expiresAt?: string | null;
  primeSignerName?: string | null;
  primeSignedAt?: string | null;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: "Please countersign your agreement",
    paragraphs: [
      greeting(p.name),
      p.primeSignerName
        ? `${p.primeSignerName} has already signed the ${p.title} for iVIbeZ Solutions LLC${p.primeSignedAt ? ` on ${new Date(p.primeSignedAt).toLocaleDateString("en-US")}` : ""}. Please review it and countersign electronically — the secure link below opens the full agreement with our signature on it, no account needed. Type your full legal name to countersign. A PDF copy is attached.`
        : `iVIbeZ Solutions has sent you the ${p.title} to review and sign electronically. The secure link below opens the full agreement, no account needed. Type your full legal name to sign.`,
      p.expiresAt
        ? `This link expires on ${new Date(p.expiresAt).toLocaleDateString("en-US")}. If it expires, contact us and we will send a new one.`
        : "If the link stops working, contact us and we will send a new one.",
    ],
    details: detailRows([
      ["Agreement", p.title],
      ["Client", p.company ?? null],
      ["Engagement", p.contractTitle ?? null],
      ["Signed by iVIbeZ", p.primeSignerName ?? null],
    ]),
    cta: { label: "Review and countersign agreement", path: p.signUrl },
  });
  return { subject: `Action needed: countersign your ${p.title}`, html, text };
}

export function clientAgreementSignedEmail(p: {
  name?: string | null;
  title: string;
  signerName: string;
  signedAt: string;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: "Agreement signed — thank you",
    paragraphs: [
      greeting(p.name),
      `Your fully signed ${p.title} is on file with iVIbeZ Solutions. The final copy is attached and also saved to your client documents, where you can open it any time from your client portal.`,
    ],
    details: detailRows([
      ["Agreement", p.title],
      ["Signed by", p.signerName],
      ["Signed at", new Date(p.signedAt).toLocaleString("en-US")],
    ]),
    cta: { label: "Open client portal", path: "/login?returnTo=/client" },
  });
  return { subject: `Signed: ${p.title}`, html, text };
}

export function clientAgreementSignedAdminEmail(p: {
  company: string;
  title: string;
  signerName: string;
  signedAt: string;
  agreementId: string;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: "Client agreement signed",
    paragraphs: [
      `${p.signerName} signed the ${p.title} for ${p.company}. Both signatures are recorded and the final fully-signed PDF is filed in the client's documents and tracked in Client Agreements.`,
    ],
    details: detailRows([
      ["Client", p.company],
      ["Agreement", p.title],
      ["Signed by", p.signerName],
      ["Signed at", new Date(p.signedAt).toLocaleString("en-US")],
    ]),
    cta: {
      label: "Open client agreements",
      path: `/login?returnTo=/contracts/client-agreements?agreementId=${p.agreementId}`,
    },
  });
  return { subject: `Agreement signed: ${p.company}`, html, text };
}

export function clientAgreementDeclinedAdminEmail(p: {
  company: string;
  title: string;
  note?: string | null;
  agreementId: string;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: "Client agreement declined",
    paragraphs: [
      `${p.company} declined the ${p.title}.${p.note ? ` Their note: ${p.note}` : ""} Follow up before starting work under it.`,
    ],
    details: detailRows([
      ["Client", p.company],
      ["Agreement", p.title],
      ["Note", p.note ?? null],
    ]),
    cta: {
      label: "Open client agreements",
      path: `/login?returnTo=/contracts/client-agreements?agreementId=${p.agreementId}`,
    },
  });
  return { subject: `Agreement declined: ${p.company}`, html, text };
}
