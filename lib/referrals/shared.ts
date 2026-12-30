// lib/referrals/shared.ts — client-safe referral vocabulary (0035).
// Shared by the public form, signed status page, admin pages and API
// routes so status/reward labels never drift.

export const REFERRAL_TYPES = ["seller", "service", "general"] as const;
export type ReferralType = (typeof REFERRAL_TYPES)[number];

export const REFERRAL_TYPE_LABELS: Record<ReferralType, string> = {
  seller: "Property seller",
  service: "Service / facility client",
  general: "General introduction",
};

export const REFERRAL_STATUSES = [
  "new",
  "contacted",
  "qualified",
  "quoted",
  "converted",
  "closed_won",
  "closed_lost",
  "rejected",
  "duplicate",
] as const;
export type ReferralStatus = (typeof REFERRAL_STATUSES)[number];

export const REFERRAL_STATUS_LABELS: Record<ReferralStatus, string> = {
  new: "New",
  contacted: "Contacted",
  qualified: "Qualified",
  quoted: "Quote sent",
  converted: "Converted",
  closed_won: "Closed — won",
  closed_lost: "Closed — lost",
  rejected: "Not a fit",
  duplicate: "Duplicate",
};

/** Plain-language status for the referrer's signed status page. */
export const REFERRAL_STATUS_PUBLIC: Record<ReferralStatus, string> = {
  new: "Received — we are reviewing your referral.",
  contacted: "We have reached out to your referral.",
  qualified: "Your referral looks like a fit — next steps are underway.",
  quoted: "We have sent your referral a quote or offer.",
  converted: "Your referral became a client / signed with us.",
  closed_won: "Closed successfully. Thank you!",
  closed_lost: "This one did not move forward.",
  rejected: "We were not able to take this one on.",
  duplicate: "We already had this referral on file, so the earlier referral takes priority.",
};

export const REWARD_STATUSES = [
  "pending",
  "approved",
  "paid",
  "void",
  "not_eligible",
] as const;
export type RewardStatus = (typeof REWARD_STATUSES)[number];

export const REWARD_STATUS_LABELS: Record<RewardStatus, string> = {
  pending: "Pending",
  approved: "Approved — to pay",
  paid: "Paid",
  void: "Void",
  not_eligible: "Not eligible",
};

/** Published seller-referral reward (see /referral-terms). */
export const SELLER_REFERRAL_REWARD = 500;

export function isReferralStatus(v: unknown): v is ReferralStatus {
  return typeof v === "string" &&
    (REFERRAL_STATUSES as readonly string[]).includes(v);
}
export function isRewardStatus(v: unknown): v is RewardStatus {
  return typeof v === "string" &&
    (REWARD_STATUSES as readonly string[]).includes(v);
}
export function isReferralType(v: unknown): v is ReferralType {
  return typeof v === "string" &&
    (REFERRAL_TYPES as readonly string[]).includes(v);
}

export function referralMoney(v: number | string | null | undefined): string {
  if (v == null || v === "") return "—";
  const n = Number(v);
  if (!Number.isFinite(n)) return "—";
  return n.toLocaleString("en-US", {
    style: "currency", currency: "USD", maximumFractionDigits: 2,
  });
}

/** Shareable link a referrer sends to the person they are referring. */
export function referralSharePath(code: string): string {
  return `/referral-form?ref=${encodeURIComponent(code)}`;
}
