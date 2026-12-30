// lib/invoices/access.ts — server-only authorization for the invoice API
// routes (app/api/invoices/*). Same pattern as lib/email/log-access.ts:
// authenticate the caller (Bearer token or cookie session), verify
// authorization server-side, then read/write with the service role,
// explicitly scoped. RLS (migration 0017) enforces the same matrix for
// direct browser queries:
//   platform admin / org owner-admin : all invoices in the org
//   manager                          : only assigned_to = them
//   member (employee)                : none
//   client                           : own invoices, read + checkout only
//   contractor (vendor/roster/team)  : none, ever (0037 isolation —
//                                      even as the invoice's client)
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createUserClient } from "@/lib/supabase/user";
import { createServiceClient } from "@/lib/supabase/service";
import { isContractorLogin } from "@/lib/contractors/isolation";

export type InvoiceAccess = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  svc: any;
  user: { id: string; email?: string | null };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  profile: any;
  role: string | null;
  organizationId: string | null;
  isPlatformAdmin: boolean;
  isOrgAdmin: boolean;
  isManager: boolean;
  isClient: boolean;
  /** Contractor-isolated login (0037): vendor role, roster or team. */
  isContractor: boolean;
};

export async function authenticateInvoiceCaller(
  req: NextRequest
): Promise<{ access: InvoiceAccess } | { error: NextResponse }> {
  const authHeader = req.headers.get("authorization") || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const authClient: any = token ? createUserClient(token) : await createClient();
  const { data: userData, error: userErr } = await authClient.auth.getUser();
  if (userErr || !userData?.user) {
    return { error: NextResponse.json({ error: "Sign in required" }, { status: 401 }) };
  }
  const user = userData.user;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let svc: any;
  try {
    svc = createServiceClient();
  } catch (e) {
    console.error("[invoices] service client:", (e as Error).message);
    return {
      error: NextResponse.json(
        { error: "Server configuration missing (SUPABASE_SERVICE_ROLE_KEY in Vercel for this environment)" },
        { status: 500 }
      ),
    };
  }

  const [{ data: profile }, { data: pa }, { data: aa }, { data: au }] =
    await Promise.all([
      svc.from("profiles").select("id,email,org_id,role,full_name").eq("id", user.id).maybeSingle(),
      svc.from("platform_admins").select("user_id").eq("user_id", user.id).maybeSingle(),
      svc.from("app_admins").select("user_id").eq("user_id", user.id).maybeSingle(),
      svc.from("admin_users").select("user_id").eq("user_id", user.id).limit(1).maybeSingle(),
    ]);

  const role: string | null = profile?.role ?? null;
  const organizationId: string | null = profile?.org_id ?? null;
  const isPlatformAdmin = Boolean(pa || aa || au);
  const isContractor = await isContractorLogin(svc, {
    userId: user.id,
    email: profile?.email ?? user.email ?? null,
    role,
    isPlatformAdmin,
  });
  return {
    access: {
      svc,
      user,
      profile,
      role,
      organizationId,
      isPlatformAdmin,
      isOrgAdmin: Boolean(organizationId && ["owner", "admin"].includes(role ?? "")),
      isManager: Boolean(organizationId && role === "manager"),
      isClient: role === "client" && !isContractor,
      isContractor,
    },
  };
}

/** May create invoices at all (org scoping checked in the route). */
export function canCreateInvoices(a: InvoiceAccess): boolean {
  return a.isPlatformAdmin || a.isOrgAdmin || a.isManager;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function canManageInvoiceRow(a: InvoiceAccess, invoice: any): boolean {
  if (a.isPlatformAdmin) return true;
  if (a.isOrgAdmin && invoice.org_id === a.organizationId) return true;
  if (a.isManager && invoice.org_id === a.organizationId && invoice.assigned_to === a.user.id) return true;
  return false;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function canViewInvoiceRow(a: InvoiceAccess, invoice: any): boolean {
  if (canManageInvoiceRow(a, invoice)) return true;
  // 0034: own-client access only for client-like roles — an
  // employee/contractor/manager recorded as client must not gain
  // invoice dollars through the dual-identity clause.
  return !a.isContractor
    && invoice.client_profile_id === a.user.id
    && !["member", "vendor", "contractor", "manager", "auditor"].includes(a.role ?? "client");
}

export const INVOICE_COLUMNS =
  "id,org_id,invoice_number,status,currency,client_profile_id,crm_contact_id," +
  "contract_id,service_request_id,proposal_id,billing_name,billing_email," +
  "billing_address,assigned_to,created_by,issue_date,due_date,sent_at," +
  "viewed_at,paid_at,voided_at,last_reminder_at,reminder_count," +
  "subtotal_cents,tax_rate_bps,tax_cents,discount_cents,total_cents," +
  "amount_paid_cents,balance_due_cents,notes,stripe_customer_id," +
  "stripe_checkout_session_id,stripe_payment_intent_id,created_at,updated_at";

/** Load one invoice by id with the service role (caller checks access). */
export async function loadInvoice(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  svc: any,
  id: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<{ invoice: any | null; error: NextResponse | null }> {
  const { data, error } = await svc
    .from("invoices")
    .select(INVOICE_COLUMNS)
    .eq("id", id)
    .maybeSingle();
  if (error) {
    console.error("[invoices] load:", error.message);
    return { invoice: null, error: NextResponse.json({ error: invoiceTableError(error.message) }, { status: 500 }) };
  }
  if (!data) {
    return { invoice: null, error: NextResponse.json({ error: "Invoice not found" }, { status: 404 }) };
  }
  return { invoice: data, error: null };
}

/** Friendly hint when migration 0017 has not been run in this project. */
export function invoiceTableError(message: string): string {
  const m = message.toLowerCase();
  if (
    (m.includes("invoices") || m.includes("invoice_")) &&
    (m.includes("does not exist") || m.includes("schema cache") || m.includes("could not find"))
  ) {
    return "The invoices tables do not exist yet — run supabase/migrations/0017_invoices_stripe.sql in this Supabase project (ivibez-test first, then production), then retry.";
  }
  return "Invoice request failed";
}

export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
