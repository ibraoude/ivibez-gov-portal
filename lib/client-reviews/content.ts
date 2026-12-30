// lib/client-reviews/content.ts — browser-safe constants for client
// satisfaction/review requests. Asked of EVERY client after contract
// completion / invoice paid, with the same wording (no gating on
// expected rating). Public display only with client consent + admin
// approval; reviews are never invented or seeded.

export interface ClientReviewRequestRow {
  id: string;
  org_id: string | null;
  contract_id: string | null;
  invoice_id: string | null;
  crm_contact_id: string | null;
  client_profile_id: string | null;
  client_company: string | null;
  client_contact: string | null;
  client_email: string | null;
  contract_title: string | null;
  trigger_source: string;
  status: "sent" | "submitted" | "revoked" | string;
  assigned_to: string | null;
  recipient_email: string | null;
  requested_at: string | null;
  reminder_count: number | null;
  submitted_at: string | null;
  token_expires_at: string | null;
  created_at: string | null;
}

export const CLIENT_REVIEW_REQUEST_COLUMNS =
  "id,org_id,contract_id,invoice_id,crm_contact_id,client_profile_id," +
  "client_company,client_contact,client_email,contract_title," +
  "trigger_source,status,assigned_to,recipient_email,requested_at," +
  "reminder_count,submitted_at,token_expires_at,created_at";

export interface ClientReviewRow {
  id: string;
  org_id: string | null;
  request_id: string | null;
  contract_id: string | null;
  invoice_id: string | null;
  crm_contact_id: string | null;
  client_profile_id: string | null;
  client_company: string | null;
  client_contact: string | null;
  client_email: string | null;
  contract_title: string | null;
  rating: number;
  comment: string | null;
  public_consent: boolean;
  public_approved: boolean;
  public_approved_at: string | null;
  display_name: string | null;
  assigned_to: string | null;
  submitted_via: string;
  created_at: string | null;
}

export const CLIENT_REVIEW_COLUMNS =
  "id,org_id,request_id,contract_id,invoice_id,crm_contact_id," +
  "client_profile_id,client_company,client_contact,client_email," +
  "contract_title,rating,comment,public_consent,public_approved," +
  "public_approved_at,display_name,assigned_to,submitted_via,created_at";
