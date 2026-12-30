// lib/insurance/validate.ts — server-only policy payload validation
// shared by POST /api/insurance and PATCH /api/insurance/[id].
// Admin-only endpoints; values are stored exactly as entered (cents).
import { DATE_RE } from "@/lib/billing/recurring";
import { POLICY_STATUSES, POLICY_TYPES } from "./insurance";

const CENTS_FIELDS: Record<string, string> = {
  eachOccurrenceCents: "each_occurrence_cents",
  aggregateCents: "aggregate_cents",
  deductibleCents: "deductible_cents",
  premiumCents: "premium_cents",
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function validatePolicyBody(body: any, partial: boolean):
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  { values: Record<string, any> } | { error: string } {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const values: Record<string, any> = {};

  if (!partial || "policyType" in body) {
    const policyType = String(body?.policyType ?? "");
    if (!POLICY_TYPES.some((t) => t.value === policyType)) {
      return { error: `policyType must be one of ${POLICY_TYPES.map((t) => t.value).join(", ")}` };
    }
    values.policy_type = policyType;
  }
  if (!partial || "carrier" in body) {
    const carrier = String(body?.carrier ?? "").trim().slice(0, 200);
    if (!carrier) return { error: "carrier is required" };
    values.carrier = carrier;
  }
  if ("policyNumber" in body) {
    values.policy_number = body.policyNumber
      ? String(body.policyNumber).trim().slice(0, 100) : null;
  }
  for (const [field, column] of Object.entries(CENTS_FIELDS)) {
    if (!(field in body)) continue;
    const value = body[field];
    if (value == null || value === "") { values[column] = null; continue; }
    const cents = Number(value);
    if (!Number.isInteger(cents) || cents < 0 || cents > 1_000_000_000_00) {
      return { error: `${field} must be a non-negative integer (cents) or null` };
    }
    values[column] = cents;
  }
  for (const [field, column] of [
    ["effectiveDate", "effective_date"],
    ["expiryDate", "expiry_date"],
  ] as const) {
    if (!(field in body)) continue;
    const value = body[field];
    if (value == null || value === "") { values[column] = null; continue; }
    if (typeof value !== "string" || !DATE_RE.test(value)) {
      return { error: `${field} must be YYYY-MM-DD or null` };
    }
    values[column] = value;
  }
  if (values.effective_date && values.expiry_date
      && values.expiry_date < values.effective_date) {
    return { error: "expiryDate is before effectiveDate" };
  }
  if ("status" in body) {
    const status = String(body.status ?? "active");
    if (!(POLICY_STATUSES as readonly string[]).includes(status)) {
      return { error: `status must be one of ${POLICY_STATUSES.join(", ")}` };
    }
    values.status = status;
  }
  for (const [field, column, max] of [
    ["agentName", "agent_name", 200],
    ["agentEmail", "agent_email", 200],
    ["agentPhone", "agent_phone", 50],
    ["notes", "notes", 2000],
  ] as const) {
    if (!(field in body)) continue;
    values[column] = body[field] ? String(body[field]).trim().slice(0, max) : null;
  }
  if (values.agent_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.agent_email)) {
    return { error: "agentEmail is not a valid email address" };
  }
  return { values };
}
