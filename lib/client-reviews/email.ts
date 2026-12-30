// lib/client-reviews/email.ts — server-only review-request emails on the
// shared branded layout. Same ask to every client (no gating): the
// wording never changes based on how the job went.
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

export function clientReviewRequestEmail(p: {
  name?: string | null;
  contractTitle?: string | null;
  reviewUrl: string;
  expiresAt?: string | null;
  reminder?: boolean;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: "How did we do?",
    paragraphs: [
      greeting(p.name),
      p.reminder
        ? "A quick reminder: we would still value your feedback on our recent work. It takes about a minute — a star rating and, if you like, a short comment. Honest feedback of any kind helps us improve."
        : "Thank you for working with iVIbeZ Solutions. We would value your feedback on our recent work — it takes about a minute: a star rating and, if you like, a short comment. Honest feedback of any kind helps us improve.",
      "The secure link below opens the review form, no account needed. Your review is shared with our team; it is only shown publicly if you choose that option on the form and we approve it.",
      ...(p.expiresAt
        ? [
            `This link expires on ${new Date(p.expiresAt).toLocaleDateString("en-US")}. If it expires, contact us and we will send a new one.`,
          ]
        : []),
    ],
    details: detailRows([["Engagement", p.contractTitle ?? null]]),
    cta: { label: "Leave a review", path: p.reviewUrl },
  });
  return {
    subject: p.reminder
      ? "Reminder: how did we do?"
      : "How did we do? Share your feedback",
    html,
    text,
  };
}

export function clientReviewSubmittedAdminEmail(p: {
  company: string;
  rating: number;
  comment?: string | null;
  contractTitle?: string | null;
  publicConsent: boolean;
  reviewId: string;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: "New client review",
    paragraphs: [
      `${p.company} left a ${p.rating}-star review${p.contractTitle ? ` for ${p.contractTitle}` : ""}.${p.comment ? ` Their comment: ${p.comment}` : ""}`,
      p.publicConsent
        ? "The client consented to public display. Approve it in Client Reviews before it appears publicly."
        : "The client did not consent to public display, so this review stays internal.",
    ],
    details: detailRows([
      ["Client", p.company],
      ["Rating", `${p.rating} of 5 stars`],
      ["Engagement", p.contractTitle ?? null],
      ["Public consent", p.publicConsent ? "Yes" : "No"],
    ]),
    cta: {
      label: "Open client reviews",
      path: `/login?returnTo=/contracts/client-reviews?reviewId=${p.reviewId}`,
    },
  });
  return {
    subject: `New ${p.rating}-star review: ${p.company}`,
    html,
    text,
  };
}
