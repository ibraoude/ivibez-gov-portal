// lib/insurance/insurance.ts — company insurance/bonding vocabulary +
// capability-statement-safe summary (Part B). Pure/browser-safe.
//
// ADMIN-ONLY data (policy numbers, premiums, certificates). The
// capability summary deliberately includes ONLY type, carrier, limits
// and expiry of ACTIVE, unexpired policies exactly as entered — no
// policy numbers, no invented coverage, no "fully insured/bonded"
// claims. If nothing is entered, the summary says so instead of
// implying coverage that may not exist.

export const INSURANCE_BUCKET = "company-insurance";
export const INSURANCE_MAX_BYTES = 10 * 1024 * 1024;
export const INSURANCE_ACCEPT =
  ".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,application/pdf,image/jpeg,image/png,image/webp";

export const POLICY_TYPES = [
  { value: "general_liability", label: "General Liability" },
  { value: "auto", label: "Commercial Auto" },
  { value: "workers_comp", label: "Workers' Compensation" },
  { value: "bond", label: "Bond" },
  { value: "professional_liability", label: "Professional Liability" },
  { value: "umbrella", label: "Umbrella / Excess" },
  { value: "other", label: "Other" },
] as const;

export type PolicyType = (typeof POLICY_TYPES)[number]["value"];

export function policyTypeLabel(value: string | null | undefined): string {
  return POLICY_TYPES.find((t) => t.value === value)?.label
    ?? (value ? value.replaceAll("_", " ") : "Policy");
}

export const POLICY_STATUSES = ["active", "expired", "cancelled", "pending"] as const;

export interface InsurancePolicyRow {
  id: string;
  org_id: string;
  policy_type: string;
  carrier: string;
  policy_number: string | null;
  each_occurrence_cents: number | null;
  aggregate_cents: number | null;
  deductible_cents: number | null;
  premium_cents: number | null;
  effective_date: string | null;
  expiry_date: string | null;
  status: string;
  agent_name: string | null;
  agent_email: string | null;
  agent_phone: string | null;
  certificate_path: string | null;
  certificate_file_name: string | null;
  certificate_mime_type: string | null;
  certificate_size_bytes: number | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export const INSURANCE_COLUMNS =
  "id,org_id,policy_type,carrier,policy_number,each_occurrence_cents," +
  "aggregate_cents,deductible_cents,premium_cents,effective_date," +
  "expiry_date,status,agent_name,agent_email,agent_phone," +
  "certificate_path,certificate_file_name,certificate_mime_type," +
  "certificate_size_bytes,notes,created_by,created_at,updated_at";

/** Expiry alert stages: days before expiry (0 = expiry day). */
export const INSURANCE_STAGES = [60, 30, 14, 7, 0] as const;

export function insuranceStage(daysLeft: number): number | null {
  if (daysLeft < 0 || daysLeft > 60) return null;
  for (const stage of [0, 7, 14, 30, 60]) {
    if (daysLeft <= stage) return stage;
  }
  return 60;
}

function limitText(cents: number | null): string | null {
  if (cents == null) return null;
  return (cents / 100).toLocaleString("en-US", {
    style: "currency", currency: "USD", maximumFractionDigits: 0,
  });
}

function dateText(date: string | null): string | null {
  if (!date) return null;
  const d = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return date;
  return d.toLocaleDateString("en-US", {
    month: "long", day: "numeric", year: "numeric", timeZone: "UTC",
  });
}

export interface CapabilitySummary {
  lines: string[];
  text: string;
  /** Active-but-expired / expiring-soon warnings for the admin. */
  warnings: string[];
  includedPolicyIds: string[];
}

/**
 * Capability-statement-safe summary from entered data only.
 * Includes active policies whose expiry is today or later (or unset,
 * flagged). Expired/cancelled/pending policies are excluded and
 * warned about — never quoted as current coverage.
 */
export function capabilitySummary(
  policies: InsurancePolicyRow[],
  today: string
): CapabilitySummary {
  const lines: string[] = [];
  const warnings: string[] = [];
  const included: string[] = [];

  for (const p of policies) {
    const label = policyTypeLabel(p.policy_type);
    if (p.status !== "active") {
      warnings.push(`${label} (${p.carrier}) is marked ${p.status} — excluded from the summary.`);
      continue;
    }
    if (p.expiry_date && p.expiry_date < today) {
      warnings.push(
        `${label} (${p.carrier}) expired ${dateText(p.expiry_date)} but is still marked active — excluded. Renew it or mark it expired.`
      );
      continue;
    }
    const limits = [
      p.each_occurrence_cents != null
        ? `${limitText(p.each_occurrence_cents)} each occurrence`
        : null,
      p.aggregate_cents != null
        ? `${limitText(p.aggregate_cents)} aggregate`
        : null,
    ].filter(Boolean);
    const parts = [
      `${label} — ${p.carrier}`,
      limits.length ? limits.join(" / ") : null,
      p.expiry_date ? `through ${dateText(p.expiry_date)}` : null,
    ].filter(Boolean);
    lines.push(parts.join(", "));
    included.push(p.id);
    if (!p.expiry_date) {
      warnings.push(`${label} (${p.carrier}) has no expiry date entered — add one before quoting it.`);
    }
    if (!limits.length) {
      warnings.push(`${label} (${p.carrier}) has no limits entered — the summary quotes none.`);
    }
  }

  const text = lines.length
    ? `Insurance / bonding (as entered in the tracker):\n${lines.map((l) => `• ${l}`).join("\n")}\nCertificates available on request.`
    : "No active insurance or bonding policies are entered in the tracker. Do not claim coverage in a capability statement until a policy is entered here.";

  return { lines, text, warnings, includedPolicyIds: included };
}
