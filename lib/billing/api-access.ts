/* eslint-disable @typescript-eslint/no-explicit-any -- Part B tables are not in generated Database types yet. */
// lib/billing/api-access.ts — server-only authorization shared by the
// Part B API routes (recurring billing, compliance, insurance).
// Reuses authenticateInvoiceCaller (Bearer or cookie session, platform
// / org-admin / manager / client / contractor flags resolved
// server-side) and adds the Part B matrix on top:
//   recurring billing : admin all; manager ONLY contracts assigned to
//                       them (contracts.owner_id); everyone else none.
//   compliance        : admin all; contractor own only; manager
//                       assigned-contractors reduced view (API-scoped).
//   insurance         : admin ONLY (no manager view at all).
import { NextRequest, NextResponse } from "next/server";
import {
  authenticateInvoiceCaller,
  type InvoiceAccess,
} from "@/lib/invoices/access";

export type { InvoiceAccess };

export async function authenticatePartB(
  req: NextRequest
): Promise<{ access: InvoiceAccess } | { error: NextResponse }> {
  return authenticateInvoiceCaller(req);
}

export function isAdmin(a: InvoiceAccess): boolean {
  return a.isPlatformAdmin || a.isOrgAdmin;
}

export function forbidden(message: string): NextResponse {
  return NextResponse.json({ error: message }, { status: 403 });
}

export function badRequest(message: string): NextResponse {
  return NextResponse.json({ error: message }, { status: 400 });
}

export function notFound(message = "Not found"): NextResponse {
  return NextResponse.json({ error: message }, { status: 404 });
}

/** Friendly hint when the Part B SQL fragment has not been run yet. */
export function partBTableError(message: string): string {
  const m = message.toLowerCase();
  if (
    (m.includes("contract_recurring_billing") ||
      m.includes("contract_invoice_schedule") ||
      m.includes("invoice_reminder_events") ||
      m.includes("contractor_compliance_reminders") ||
      m.includes("company_insurance")) &&
    (m.includes("does not exist") || m.includes("schema cache") || m.includes("could not find"))
  ) {
    return "The Part B tables do not exist yet — run the b-recurring-compliance SQL fragment (folded into the next migration) in this Supabase project (ivibez-test first, then production), then retry.";
  }
  return "Request failed";
}

/**
 * Load a contract and check Part B recurring-billing access.
 * Returns the contract row, or an error response. Employee/client/
 * contractor/auditor/viewer always 403 (amounts); manager only when
 * the contract is assigned to them (owner_id).
 */
export async function loadContractForBilling(
  a: InvoiceAccess,
  contractId: string
): Promise<{ contract: any } | { error: NextResponse }> {
  if (a.isContractor || a.isClient || (!isAdmin(a) && !a.isManager)) {
    return {
      error: forbidden(
        "Recurring billing is available to owner/admins and the assigned manager only."
      ),
    };
  }
  const cols =
    "id,org_id,title,contract_number,client_id,client_email,owner_id," +
    "source_crm_contact_id,crm_contact_id,service_request_id,source_request_id,status,final_amount";
  let { data: contract } = await a.svc
    .from("contracts").select(cols).eq("id", contractId).maybeSingle();
  if (!contract) {
    ({ data: contract } = await a.svc
      .from("contracts").select(cols.replace(",crm_contact_id", ""))
      .eq("id", contractId).maybeSingle());
  }
  if (!contract) return { error: notFound("Contract not found") };
  if (a.isPlatformAdmin) return { contract };
  if (contract.org_id !== a.organizationId) {
    return { error: notFound("Contract not found") };
  }
  if (a.isOrgAdmin) return { contract };
  if (a.isManager && contract.owner_id === a.user.id) return { contract };
  return {
    error: forbidden("This contract is not assigned to you."),
  };
}
