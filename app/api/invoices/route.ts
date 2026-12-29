// app/api/invoices/route.ts — invoice create + list (migration 0017).
//
// POST: owner/admin (own org), platform admin (org_id in body), or
// manager (own org, invoice force-assigned to themselves). Member/
// client/vendor/auditor/viewer: 403. Totals are computed HERE from the
// line items in integer cents — any totals in the request are ignored.
// Creates a DRAFT; sending (email + signed link) is POST /[id]/send.
//
// Body: {
//   orgId? (platform admin only), clientProfileId?, crmContactId?,
//   contractId?, serviceRequestId?, proposalId?, assignedTo? (admin),
//   billingName?, billingEmail?, billingAddress?, issueDate?, dueDate?,
//   currency? ('usd'), taxRateBps? (0–10000), discountCents?, notes?,
//   lineItems: [{ description, quantity?, unitAmountCents }]  (required)
// }
// billingEmail may be omitted only if clientProfileId/crmContactId
// resolves to an email; it is snapshotted onto the invoice either way.
//
// GET ?status=&page=&pageSize= : scoped list (admin all org, manager
// assigned, client own, platform all; employee none -> 403).
import { NextRequest, NextResponse } from "next/server";
import {
  authenticateInvoiceCaller,
  canCreateInvoices,
  invoiceTableError,
  INVOICE_COLUMNS,
  UUID_RE,
  EMAIL_RE,
} from "@/lib/invoices/access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATUSES = ["draft", "sent", "viewed", "partially_paid", "paid", "overdue", "void", "uncollectible"];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function optUuid(body: any, key: string): { value: string | null; error?: string } {
  const v = body?.[key];
  if (v == null || v === "") return { value: null };
  if (typeof v !== "string" || !UUID_RE.test(v)) return { value: null, error: `${key} must be a UUID` };
  return { value: v };
}

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateInvoiceCaller(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    if (!canCreateInvoices(a)) {
      return NextResponse.json(
        { error: `Your account (role: ${a.role ?? "none"}) cannot create invoices. Owner/admin, an assigned manager, or a platform admin can.` },
        { status: 403 }
      );
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const body: any = await req.json().catch(() => null);
    if (!body || typeof body !== "object") return bad("JSON body required");

    // Org scoping: only a platform admin may name another org.
    let orgId = a.organizationId;
    if (body.orgId) {
      if (!UUID_RE.test(String(body.orgId))) return bad("orgId must be a UUID");
      if (a.isPlatformAdmin) orgId = String(body.orgId);
      else if (String(body.orgId) !== a.organizationId) {
        return NextResponse.json({ error: "You can only create invoices for your own organization" }, { status: 403 });
      }
    }
    if (!orgId) return bad("No organization on your account; a platform admin must pass orgId");
    // Assignment: managers are force-assigned to themselves.
    let assignedTo: string | null = a.isManager ? a.user.id : null;
    if (body.assignedTo && !a.isManager) {
      if (!UUID_RE.test(String(body.assignedTo))) return bad("assignedTo must be a UUID");
      assignedTo = String(body.assignedTo);
    }

    // 0034: invoice assignee receives payment amounts — owner/admin/
    // manager of this org only, never employee/contractor/client.
    if (assignedTo && assignedTo !== a.user.id) {
      const { data: assignee } = await a.svc.from("profiles")
        .select("id,org_id,role").eq("id", assignedTo).maybeSingle();
      if (!assignee || assignee.org_id !== orgId
          || !["owner", "admin", "manager"].includes(assignee.role ?? "")) {
        return bad("assignedTo must be an owner, admin or manager in this organization");
      }
    }

    const refs: Record<string, string | null> = {};
    for (const key of ["clientProfileId", "crmContactId", "contractId", "serviceRequestId", "proposalId"]) {
      const r = optUuid(body, key);
      if (r.error) return bad(r.error);
      refs[key] = r.value;
    }

    // Line items + server-side totals (integer cents).
    const rawItems = body.lineItems;
    if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > 100) {
      return bad("lineItems must be an array of 1–100 items");
    }
    const items = [];
    let subtotal = 0;
    for (const [i, raw] of rawItems.entries()) {
      const description = String(raw?.description ?? "").trim().slice(0, 500);
      const quantity = raw?.quantity == null ? 1 : Number(raw.quantity);
      const unit = raw?.unitAmountCents;
      if (!description) return bad(`lineItems[${i}].description is required`);
      if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 1_000_000) {
        return bad(`lineItems[${i}].quantity must be > 0`);
      }
      if (!Number.isInteger(unit) || unit < 0 || unit > 100_000_000_00) {
        return bad(`lineItems[${i}].unitAmountCents must be a non-negative integer (cents)`);
      }
      const amount = Math.round(quantity * unit);
      subtotal += amount;
      items.push({ description, quantity, unit_amount_cents: unit, amount_cents: amount, sort_order: i });
    }
    const taxRateBps = body.taxRateBps == null ? 0 : Number(body.taxRateBps);
    if (!Number.isInteger(taxRateBps) || taxRateBps < 0 || taxRateBps > 10000) {
      return bad("taxRateBps must be an integer 0–10000 (600 = 6%)");
    }
    const discount = body.discountCents == null ? 0 : Number(body.discountCents);
    if (!Number.isInteger(discount) || discount < 0) return bad("discountCents must be a non-negative integer (cents)");
    // Tax on the discounted subtotal.
    const tax = Math.round(((subtotal - discount) * taxRateBps) / 10000);
    const total = subtotal + tax - discount;
    if (discount > subtotal + tax || total < 0) return bad("discountCents exceeds the invoice subtotal + tax");

    const currency = String(body.currency ?? "usd").toLowerCase();
    if (!/^[a-z]{3}$/.test(currency)) return bad("currency must be a 3-letter code");
    const issueDate = body.issueDate ?? new Date().toISOString().slice(0, 10);
    const dueDate = body.dueDate ?? null;
    if (!DATE_RE.test(String(issueDate))) return bad("issueDate must be YYYY-MM-DD");
    if (dueDate != null && !DATE_RE.test(String(dueDate))) return bad("dueDate must be YYYY-MM-DD");

    // Linked records must belong to this org, and missing links are
    // inherited from them (contract -> CRM/client/request/proposal,
    // request/proposal -> CRM/client) so the invoice is never an
    // orphan that CRM/client portal cannot find.
    const inherit = async () => {
      const check = async (table: string, id: string | null, cols: string) => {
        if (!id) return null;
        const { data } = await a.svc.from(table).select(cols).eq("id", id).maybeSingle();
        if (!data || (data.org_id && data.org_id !== orgId)) {
          throw Object.assign(new Error(`${table} record not found in this organization`), { status: 404 });
        }
        return data;
      };
      const contract = await check("contracts", refs.contractId,
        "id,org_id,client_id,client_email,source_crm_contact_id,source_request_id,service_request_id,source_proposal_id,owner_id");
      if (contract) {
        if (a.isManager && !a.isPlatformAdmin && !a.isOrgAdmin
            && contract.owner_id !== a.user.id) {
          throw Object.assign(new Error("contracts record is not assigned to you"), { status: 404 });
        }
        refs.clientProfileId = refs.clientProfileId ?? contract.client_id ?? null;
        refs.crmContactId = refs.crmContactId ?? contract.source_crm_contact_id ?? null;
        refs.serviceRequestId = refs.serviceRequestId ?? contract.service_request_id ?? contract.source_request_id ?? null;
        refs.proposalId = refs.proposalId ?? contract.source_proposal_id ?? null;
        if (!body.billingEmail && contract.client_email) body.billingEmail = contract.client_email;
        try {
          const { data } = await a.svc.from("contracts").select("crm_contact_id").eq("id", contract.id).maybeSingle();
          refs.crmContactId = refs.crmContactId ?? data?.crm_contact_id ?? null;
        } catch { /* pre-0029 */ }
      }
      const request = await check("service_requests", refs.serviceRequestId,
        "id,org_id,client_id,user_id,requester_email,form_data,assigned_to");
      if (request) {
        if (a.isManager && !a.isPlatformAdmin && !a.isOrgAdmin
            && request.assigned_to !== a.user.id && !refs.contractId) {
          throw Object.assign(new Error("service_requests record is not assigned to you"), { status: 404 });
        }
        refs.clientProfileId = refs.clientProfileId ?? request.client_id ?? request.user_id ?? null;
        if (!body.billingEmail && request.requester_email) body.billingEmail = request.requester_email;
        if (!body.billingName && typeof request.form_data?.name === "string") body.billingName = request.form_data.name;
        try {
          const { data } = await a.svc.from("service_requests").select("crm_contact_id").eq("id", request.id).maybeSingle();
          refs.crmContactId = refs.crmContactId ?? data?.crm_contact_id ?? null;
        } catch { /* pre-0029 */ }
      }
      const proposal = await check("proposals", refs.proposalId, "id,org_id");
      if (proposal) {
        try {
          const { data } = await a.svc.from("proposals")
            .select("client_profile_id,client_email,client_name,crm_contact_id,service_request_id")
            .eq("id", proposal.id).maybeSingle();
          if (data) {
            refs.clientProfileId = refs.clientProfileId ?? data.client_profile_id ?? null;
            refs.crmContactId = refs.crmContactId ?? data.crm_contact_id ?? null;
            refs.serviceRequestId = refs.serviceRequestId ?? data.service_request_id ?? null;
            if (!body.billingEmail && data.client_email) body.billingEmail = data.client_email;
            if (!body.billingName && data.client_name) body.billingName = data.client_name;
          }
        } catch { /* pre-0020/0029 columns */ }
      }
      await check("crm_contacts", refs.crmContactId, "id,org_id");
      if (refs.clientProfileId) {
        const { data: prof } = await a.svc.from("profiles")
          .select("id,org_id").eq("id", refs.clientProfileId).maybeSingle();
        if (!prof || (prof.org_id && prof.org_id !== orgId && !a.isPlatformAdmin)) {
          return NextResponse.json({ error: "clientProfileId is not in this organization" }, { status: 404 });
        }
      }
      return null;
    };
    try {
      const inheritError = await inherit();
      if (inheritError) return inheritError;
    } catch (e: any) {
      return NextResponse.json({ error: e.message }, { status: e.status ?? 400 });
    }

    // Billing snapshot: explicit values win; else resolve from the
    // linked client profile / CRM contact (same org only).
    let billingName = body.billingName ? String(body.billingName).trim().slice(0, 200) : null;
    let billingEmail = body.billingEmail ? String(body.billingEmail).trim().toLowerCase() : null;
    if (billingEmail && !EMAIL_RE.test(billingEmail)) return bad("billingEmail is not a valid email address");
    if (!billingEmail && refs.clientProfileId) {
      const { data: p } = await a.svc.from("profiles")
        .select("email,full_name,org_id").eq("id", refs.clientProfileId).maybeSingle();
      if (p && (a.isPlatformAdmin || p.org_id === orgId || p.org_id == null)) {
        billingEmail = p.email ?? null;
        billingName = billingName ?? p.full_name ?? null;
      }
    }
    if (!billingEmail && refs.crmContactId) {
      const { data: c } = await a.svc.from("crm_contacts")
        .select("email,name,company,org_id").eq("id", refs.crmContactId).maybeSingle();
      if (c && c.org_id === orgId) {
        billingEmail = c.email ?? null;
        billingName = billingName ?? c.company ?? c.name ?? null;
      }
    }
    if (!billingEmail) {
      return bad("billingEmail is required (or link a clientProfileId/crmContactId that has an email)");
    }

    const { data: invoice, error: invErr } = await a.svc
      .from("invoices")
      .insert({
        org_id: orgId,
        status: "draft",
        currency,
        client_profile_id: refs.clientProfileId,
        crm_contact_id: refs.crmContactId,
        contract_id: refs.contractId,
        service_request_id: refs.serviceRequestId,
        proposal_id: refs.proposalId,
        billing_name: billingName,
        billing_email: billingEmail,
        billing_address: body.billingAddress ? String(body.billingAddress).trim().slice(0, 500) : null,
        assigned_to: assignedTo,
        created_by: a.user.id,
        issue_date: issueDate,
        due_date: dueDate,
        subtotal_cents: subtotal,
        tax_rate_bps: taxRateBps,
        tax_cents: tax,
        discount_cents: discount,
        total_cents: total,
        notes: body.notes ? String(body.notes).trim().slice(0, 2000) : null,
      })
      .select(INVOICE_COLUMNS)
      .single();
    if (invErr) {
      console.error("[invoices] create:", invErr.message);
      return NextResponse.json({ error: invoiceTableError(invErr.message) }, { status: 500 });
    }

    const { data: lineItems, error: liErr } = await a.svc
      .from("invoice_line_items")
      .insert(items.map((it) => ({ ...it, invoice_id: invoice.id, org_id: orgId })))
      .select("id,description,quantity,unit_amount_cents,amount_cents,sort_order");
    if (liErr) {
      // Roll back the header so a draft never exists without its lines.
      await a.svc.from("invoices").delete().eq("id", invoice.id);
      console.error("[invoices] line items:", liErr.message);
      return NextResponse.json({ error: "Failed to save line items; invoice was not created" }, { status: 500 });
    }

    return NextResponse.json({ invoice, lineItems: lineItems ?? [] }, { status: 201 });
  } catch (e) {
    console.error("[invoices] POST error:", (e as Error).message);
    return NextResponse.json({ error: "Failed to create invoice" }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateInvoiceCaller(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    if (!a.isPlatformAdmin && !a.isOrgAdmin && !a.isManager && !a.isClient) {
      return NextResponse.json(
        { error: `Your account (role: ${a.role ?? "none"}) cannot view invoices` },
        { status: 403 }
      );
    }
    const params = req.nextUrl.searchParams;
    const status = params.get("status") ?? "";
    const page = Math.max(1, Number(params.get("page")) || 1);
    const pageSize = Math.min(100, Math.max(5, Number(params.get("pageSize")) || 25));

    let query = a.svc.from("invoices").select(INVOICE_COLUMNS, { count: "exact" })
      .order("created_at", { ascending: false });
    if (!a.isPlatformAdmin) {
      if (a.isOrgAdmin) query = query.eq("org_id", a.organizationId);
      else if (a.isManager) query = query.eq("org_id", a.organizationId).eq("assigned_to", a.user.id);
      else query = query.eq("client_profile_id", a.user.id); // client own
    }
    if (STATUSES.includes(status)) query = query.eq("status", status);
    const start = (page - 1) * pageSize;
    const { data, error, count } = await query.range(start, start + pageSize - 1);
    if (error) {
      console.error("[invoices] list:", error.message);
      return NextResponse.json({ error: invoiceTableError(error.message) }, { status: 500 });
    }
    return NextResponse.json({ rows: data ?? [], total: count ?? 0, page, pageSize });
  } catch (e) {
    console.error("[invoices] GET error:", (e as Error).message);
    return NextResponse.json({ error: "Failed to load invoices" }, { status: 500 });
  }
}
