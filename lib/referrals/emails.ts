// lib/referrals/emails.ts — referral email templates (0035), built on
// the existing lib/email/templates layout and sent/logged through
// lib/email/send like every other transactional email. Kept in this
// folder so the referral package does not have to edit the big shared
// templates file. No internal notes, margins or another customer's
// data ever goes in these emails. The signed status URL is a bearer
// secret: callers MUST pass the raw token + URL in redactValues so the
// Email Log copy is scrubbed.
import {
  EMAIL_BRAND, renderEmailLayout, type RenderedEmail,
} from "@/lib/email/templates";
import {
  REFERRAL_STATUS_LABELS, REFERRAL_STATUS_PUBLIC, REWARD_STATUS_LABELS,
  referralMoney, type ReferralStatus, type RewardStatus,
} from "./shared";

function greeting(name: string | null | undefined): string {
  const first = name?.trim().split(/\s+/)[0];
  return first ? `Hello ${first},` : "Hello,";
}

function rows(
  pairs: [string, string | null | undefined][]
): [string, string][] {
  return pairs.filter((p): p is [string, string] => Boolean(p[1]?.trim()));
}

/** Referrer registered / asked for their link again. */
export function referralPartnerLinkEmail(p: {
  name: string;
  code: string;
  shareUrl: string;
  statusUrl: string;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: "Your iVIbeZ referral link",
    preheader: `Your referral code is ${p.code}`,
    paragraphs: [
      greeting(p.name),
      "Thank you for referring people to iVIbeZ Solutions LLC. Share your personal link below — when someone submits it, the referral is credited to you automatically, no account needed for either of you.",
      "For a property seller, you earn $500 when their deal closes and funds, subject to our referral terms. For service referrals, any reward is confirmed with you in writing.",
      "Use your private status link to see where each referral stands and whether a reward is pending, approved or paid. Keep that link to yourself — anyone with it can view your referral status. This email carries the newest status link; older ones no longer work.",
    ],
    details: rows([
      ["Your referral code", p.code],
      ["Share this link", p.shareUrl],
    ]),
    cta: { label: "View my referral status", path: p.statusUrl },
    secondaryCta: { label: "Referral terms", path: "/referral-terms" },
  });
  return { subject: `Your referral link (code ${p.code}) — ${EMAIL_BRAND.name}`, html, text };
}

/** Referrer submitted a referral (or one came in through their link). */
export function referralReceivedReferrerEmail(p: {
  referrerName: string;
  refereeName: string;
  referralTypeLabel: string;
  code: string;
  shareUrl: string;
  statusUrl: string;
  rewardAmount?: number | null;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: "Referral received — thank you",
    paragraphs: [
      greeting(p.referrerName),
      `We received your referral of ${p.refereeName} (${p.referralTypeLabel.toLowerCase()}) and credited it to your referral code ${p.code}. Our team will follow up and keep the status updated.`,
      p.rewardAmount != null
        ? `The reward recorded for this referral is ${referralMoney(p.rewardAmount)}, paid only if and when the deal closes and funds (or the agreed conversion happens), subject to the referral terms.`
        : "If a reward applies to this referral, we will confirm the amount with you in writing; it is paid only after the agreed conversion or closing, subject to the referral terms.",
      "Track this and your other referrals any time with your private status link below — no account needed. This email carries the newest status link; older ones no longer work. You can also share your referral link again for your next introduction.",
    ],
    details: rows([
      ["Referred", p.refereeName],
      ["Type", p.referralTypeLabel],
      ["Your code", p.code],
      ["Share your link", p.shareUrl],
    ]),
    cta: { label: "Track my referrals", path: p.statusUrl },
    secondaryCta: { label: "Referral terms", path: "/referral-terms" },
  });
  return { subject: `Referral received: ${p.refereeName} — ${EMAIL_BRAND.name}`, html, text };
}

/** Referee submitted through a share link (self-submit confirmation). */
export function referralReceivedRefereeEmail(p: {
  refereeName: string;
  referrerName?: string | null;
  serviceInterest?: string | null;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: "Thank you — we received your details",
    paragraphs: [
      greeting(p.refereeName),
      `Thank you for reaching out to ${EMAIL_BRAND.name}${p.referrerName ? ` through ${p.referrerName}'s referral` : ""}. We received your details${p.serviceInterest ? ` about ${p.serviceInterest}` : ""} and will follow up shortly. No account is needed.`,
      `For anything urgent, call ${EMAIL_BRAND.phone} or email ${EMAIL_BRAND.email}.`,
    ],
    cta: { label: "Request a service", path: "/request-service" },
  });
  return { subject: `We received your details — ${EMAIL_BRAND.name}`, html, text };
}

/** Staff alert: new referral landed (saved in Referrals/Inbox/CRM). */
export function referralAdminAlertEmail(p: {
  referralId: string;
  referrerName: string;
  referrerEmail: string;
  refereeName: string;
  refereeEmail?: string | null;
  refereePhone?: string | null;
  referralTypeLabel: string;
  detail?: string | null;
  message?: string | null;
  duplicate?: boolean;
}): RenderedEmail {
  const { html, text } = renderEmailLayout({
    heading: p.duplicate
      ? "New referral (possible duplicate)"
      : "New referral received",
    paragraphs: [
      `${p.referrerName} (${p.referrerEmail}) referred ${p.refereeName} — ${p.referralTypeLabel}.`,
      ...(p.message ? [`Notes: ${p.message}`] : []),
      p.duplicate
        ? "This referee/property was already referred earlier, so it was filed as a duplicate (earlier referral takes priority). It is saved in Referrals, the dashboard Inbox and CRM."
        : "Saved in Referrals, the dashboard Inbox and CRM. Open the referral to assign it, work the pipeline and track conversion/reward.",
    ],
    details: rows([
      ["Referrer", `${p.referrerName} · ${p.referrerEmail}`],
      ["Referred", p.refereeName],
      ["Referee email", p.refereeEmail],
      ["Referee phone", p.refereePhone],
      ["Type", p.referralTypeLabel],
      ["Detail", p.detail],
    ]),
    cta: { label: "Open referral", path: `/referrals/${p.referralId}` },
  });
  return {
    subject: `${p.duplicate ? "Duplicate referral" : "New referral"}: ${p.refereeName} via ${p.referrerName}`,
    html, text,
  };
}

/** Pipeline / reward update -> referrer, with a fresh status link. */
export function referralStatusUpdateEmail(p: {
  referrerName: string;
  refereeName: string;
  status: ReferralStatus;
  rewardStatus?: RewardStatus | null;
  rewardAmount?: number | null;
  statusUrl: string;
}): RenderedEmail {
  const rewardLine =
    p.rewardStatus === "paid"
      ? `Your reward${p.rewardAmount != null ? ` of ${referralMoney(p.rewardAmount)}` : ""} has been paid. Thank you!`
      : p.rewardStatus === "approved"
        ? `Your reward${p.rewardAmount != null ? ` of ${referralMoney(p.rewardAmount)}` : ""} is approved and will be paid shortly. We may ask for payment/tax details if we do not have them.`
        : p.rewardStatus === "not_eligible" || p.rewardStatus === "void"
          ? "No reward is due on this referral. Questions? Reply to this email and we will explain."
          : null;
  const { html, text } = renderEmailLayout({
    heading: `Referral update: ${REFERRAL_STATUS_LABELS[p.status]}`,
    paragraphs: [
      greeting(p.referrerName),
      `Your referral of ${p.refereeName} is now: ${REFERRAL_STATUS_LABELS[p.status]}. ${REFERRAL_STATUS_PUBLIC[p.status]}`,
      ...(rewardLine ? [rewardLine] : []),
      "See all your referrals and rewards with your private status link below — no account needed. This email carries the newest status link; older ones no longer work.",
    ],
    details: rows([
      ["Referred", p.refereeName],
      ["Status", REFERRAL_STATUS_LABELS[p.status]],
      ["Reward", p.rewardStatus ? REWARD_STATUS_LABELS[p.rewardStatus] : null],
      ["Reward amount", p.rewardAmount != null ? referralMoney(p.rewardAmount) : null],
    ]),
    cta: { label: "View my referral status", path: p.statusUrl },
  });
  return {
    subject: `Referral update (${REFERRAL_STATUS_LABELS[p.status]}): ${p.refereeName}`,
    html, text,
  };
}
