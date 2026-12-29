// Shared New/Edit Contract form vocabulary (0024). Keep the create and
// edit forms on these constants so they cannot drift apart.

export type ContractSourceType = "manual" | "service_request" | "crm" | "proposal";

export const SOURCE_OPTIONS: { value: ContractSourceType; label: string }[] = [
  { value: "manual", label: "Manual" },
  { value: "service_request", label: "Service Request" },
  { value: "crm", label: "CRM" },
  { value: "proposal", label: "Proposal" },
];

export const ENTITY_OPTIONS = [
  { value: "", label: "Select entity" },
  { value: "federal", label: "Federal agency" },
  { value: "state", label: "State" },
  { value: "county", label: "County" },
  { value: "city", label: "City / Municipality" },
  { value: "school", label: "School district" },
  { value: "public_authority", label: "Public authority / utility" },
  { value: "military", label: "Military installation" },
  { value: "commercial", label: "Commercial" },
  { value: "individual", label: "Individual" },
  { value: "other", label: "Other" },
];

export const ENTITY_TYPES = ENTITY_OPTIONS.map((o) => o.value).filter(Boolean);

// Service requests store the entity as the public form's label text;
// legacy contracts may carry gov_type values (local). Map all of those
// to entity_type values.
export const ENTITY_FROM_REQUEST: Record<string, string> = {
  "federal agency": "federal", federal: "federal",
  state: "state",
  county: "county",
  "city / municipality": "city", "city/municipality": "city", city: "city", local: "city",
  "school district": "school", school: "school",
  "public authority / utility": "public_authority",
  "public authority/utility": "public_authority",
  public_authority: "public_authority",
  "military installation": "military", military: "military",
  commercial: "commercial",
  individual: "individual",
  other: "other",
};

export function normalizeEntityType(
  entityType: string | null | undefined,
  govType?: string | null | undefined
): string {
  for (const raw of [entityType, govType]) {
    const mapped = ENTITY_FROM_REQUEST[(raw ?? "").trim().toLowerCase()];
    if (mapped) return mapped;
  }
  return "";
}

export function normalizeSourceType(
  raw: string | null | undefined
): ContractSourceType {
  const v = (raw ?? "").trim().toLowerCase();
  if (v === "request") return "service_request";
  if (v === "service_request" || v === "crm" || v === "proposal") return v;
  return "manual";
}

// Stored as the label text so it reads as-is wherever displayed.
export const PAYMENT_TERMS = [
  "Due on receipt", "Net 15", "Net 30", "Net 45", "Milestone billing", "Other",
];

export type ServiceRequestRow = {
  id: string; title: string | null; tracking_id: string | null;
  requester_email: string | null; gov_entity_type: string | null;
  gov_entity_name: string | null; description: string | null;
  client_id: string | null;
  // 0026: exact client budget (null when only a range was given, or
  // masked for members). Prefills the contract amount; reports track
  // budget vs contract amount vs payout/expenses/profit.
  budget_amount?: number | null;
  form_data?: { budget?: string } | null;
};
export type CrmRow = {
  id: string; name: string | null; company: string | null;
  email: string | null; service_interest: string | null;
  estimated_value: number | null;
};
export type ProposalRow = {
  id: string; title: string | null; agency: string | null;
  estimated_value: number | null; awarded_value: number | null;
  solicitation_number: string | null;
};
export type SourceRow = ServiceRequestRow | CrmRow | ProposalRow;

const moneyText = (v: number | null | undefined) =>
  v == null ? "" : ` — $${Number(v).toLocaleString()}`;

export function sourceOptionLabel(source: ContractSourceType, row: SourceRow): string {
  if (source === "service_request") {
    const r = row as ServiceRequestRow;
    const head = [r.tracking_id, r.title].filter(Boolean).join(" — ") || "Service request";
    const tail = r.gov_entity_name || r.requester_email;
    const budget = r.budget_amount != null
      ? ` · budget $${Number(r.budget_amount).toLocaleString()}`
      : r.form_data?.budget ? ` · budget ${r.form_data.budget}` : "";
    return `${tail ? `${head} (${tail})` : head}${budget}`;
  }
  if (source === "crm") {
    const r = row as CrmRow;
    const head = [r.company, r.name].filter(Boolean).join(" — ") || r.email || "CRM contact";
    return `${head}${r.service_interest ? ` · ${r.service_interest}` : ""}${moneyText(r.estimated_value)}`;
  }
  const r = row as ProposalRow;
  const head = r.title || r.solicitation_number || "Proposal";
  return `${head}${r.agency ? ` (${r.agency})` : ""}${moneyText(r.awarded_value ?? r.estimated_value)}`;
}

export function sourceNoun(source: ContractSourceType): string {
  return source === "service_request" ? "service request"
    : source === "crm" ? "CRM contact"
    : "proposal";
}
