// lib/compliance/compliance.ts — contractor compliance expiry
// vocabulary (Part B). Pure/browser-safe: shared by the compliance
// pages, the API and the cron reminder runner.
//
// Expiry sources, in priority order per kind:
//   1. latest APPROVED contractor_documents row of that doc_type with
//      an expiry_date (0021 review workflow);
//   2. the date tracked on the contractor record itself
//      (insurance_expiry / license_expiry from 0004, plus
//      w9_expiry_date / agreement_expiry_date added in Part B).
// A kind with no date anywhere is "not tracked" — never invented.

export const COMPLIANCE_KINDS = [
  { value: "w9", label: "W-9", contractorColumn: "w9_expiry_date" },
  { value: "agreement", label: "Subcontractor agreement", contractorColumn: "agreement_expiry_date" },
  { value: "insurance", label: "Insurance certificate", contractorColumn: "insurance_expiry" },
  { value: "license", label: "License", contractorColumn: "license_expiry" },
  { value: "cert", label: "Certification", contractorColumn: null },
] as const;

export type ComplianceKind = (typeof COMPLIANCE_KINDS)[number]["value"];

export function complianceLabel(kind: string): string {
  return COMPLIANCE_KINDS.find((k) => k.value === kind)?.label
    ?? kind.replaceAll("_", " ");
}

/** Reminder stages: days before expiry (0 = expiry day). */
export const COMPLIANCE_STAGES = [30, 14, 7, 0] as const;

/**
 * Stage in force for days-left: the smallest stage >= daysLeft, but
 * only once within 30 days. Past expiry (daysLeft < 0) returns null —
 * the day-0 reminder is the last automatic one; expired items stay
 * visible on the compliance list for admin follow-up.
 */
export function complianceStage(daysLeft: number): number | null {
  if (daysLeft < 0 || daysLeft > 30) return null;
  for (const stage of [0, 7, 14, 30]) {
    if (daysLeft <= stage) return stage;
  }
  return 30;
}

export interface ComplianceItem {
  contractor_id: string;
  org_id: string | null;
  company_name: string;
  contact_name: string | null;
  email: string | null;
  profile_id: string | null;
  status: string;
  kind: ComplianceKind;
  label: string;
  expiry_date: string;
  days_left: number;
  source: "document" | "contractor_record";
  document_id: string | null;
}

export function complianceState(daysLeft: number): "expired" | "expiring" | "ok" {
  if (daysLeft < 0) return "expired";
  if (daysLeft <= 30) return "expiring";
  return "ok";
}
