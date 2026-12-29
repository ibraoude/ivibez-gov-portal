// app/api/invoices/[id]/route.ts — invoice detail + edit (migration 0017).
// GET: admin all org / manager assigned / client own / platform all.
// Employee (member) and everyone else: 403. Returns invoice + line
// items + payments. The signed-link token hash is never exposed (it
// lives in invoice_public_links, service-role only).
//
// PATCH: edit a draft/sent/viewed/overdue/partially_paid invoice
// (paid/void/uncollectible: 409). Platform/org admin any invoice in
// scope; manager only their assigned invoice, and a manager cannot
// reassign it away from themselves (admin/platform only). Totals are
// recomputed HERE in integer cents from the (replaced) line items —
// there is no DB totals trigger; the invoices_total_math check keeps
// total = subtotal + tax - discount, balance_due_cents is GENERATED
// (total - amount_paid), and updated_at is bumped by the invoices_touch
// trigger (no updated_by column exists). New total may not drop below
// amount already paid (balance would go negative). Editing does NOT
// email the client — resend is POST /[id]/send (rotates the link).
//
// Body (all optional, only present keys change; snake_case aliases
// accepted): { billingName, billingEmail, billingAddress, issueDate,
// dueDate, notes, taxRateBps, discountCents, assignedTo (uuid|null),
// lineItems: [{ description, quantity?, unitAmountCents }] }
import { NextRequest, NextResponse } from "next/server";
import {
  authenticateInvoiceCaller,
  canManageInvoiceRow,
  canViewInvoiceRow,
  invoiceTableError,
  INVOICE_COLUMNS,
  loadInvoice,
  UUID_RE,
  EMAIL_RE,
} from "@/lib/invoices/access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    if (!UUID_RE.test(id)) {
      return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    }
    const auth = await authenticateInvoiceCaller(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;

    const { invoice, error } = await loadInvoice(a.svc, id);
    if (error) return error;
    if (!canViewInvoiceRow(a, invoice)) {
      return NextResponse.json({ error: "You cannot view this invoice" }, { status: 403 });
    }

    const [{ data: lineItems }, { data: payments }] = await Promise.all([
      a.svc.from("invoice_line_items")
        .select("id,description,quantity,unit_amount_cents,amount_cents,sort_order")
        .eq("invoice_id", id).order("sort_order", { ascending: true }),
      a.svc.from("invoice_payments")
        .select("id,amount_cents,currency,status,method,receipt_url,paid_at,created_at")
        .eq("invoice_id", id).order("created_at", { ascending: false }),
    ]);
    return NextResponse.json({ invoice, lineItems: lineItems ?? [], payments: payments ?? [] });
  } catch (e) {
    console.error("[invoices] detail error:", (e as Error).message);
    return NextResponse.json({ error: "Failed to load invoice" }, { status: 500 });
  }
}

const EDITABLE_STATUSES = ["draft", "sent", "viewed", "overdue", "partially_paid"];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const LINE_ITEM_COLUMNS =
  "id,invoice_id,org_id,description,quantity,unit_amount_cents,amount_cents,sort_order";

function bad(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

/** Present-key lookup accepting camelCase or snake_case. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function pick(body: any, camel: string, snake: string): { present: boolean; value: any } {
  if (Object.prototype.hasOwnProperty.call(body, camel)) {
    return { present: true, value: body[camel] };
  }
  if (Object.prototype.hasOwnProperty.call(body, snake)) {
    return { present: true, value: body[snake] };
  }
  return { present: false, value: undefined };
}

function validDate(v: unknown): v is string {
  if (typeof v !== "string" || !DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    if (!UUID_RE.test(id)) return bad("Invoice not found", 404);
    const auth = await authenticateInvoiceCaller(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;

    const { invoice, error } = await loadInvoice(a.svc, id);
    if (error) return error;
    if (!canManageInvoiceRow(a, invoice)) {
      return bad("You cannot edit this invoice", 403);
    }
    if (!EDITABLE_STATUSES.includes(invoice.status)) {
      return bad(
        `A ${invoice.status} invoice cannot be edited. Only draft, sent, viewed, overdue, or partially paid invoices can.`,
        409
      );
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const body: any = await req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return bad("JSON body required");
    }

    const patch: Record<string, unknown> = {};

    // Billing snapshot (name/address/notes nullable, email required).
    const name = pick(body, "billingName", "billing_name");
    if (name.present) {
      patch.billing_name =
        name.value == null ? null : String(name.value).trim().slice(0, 200) || null;
    }
    const email = pick(body, "billingEmail", "billing_email");
    if (email.present) {
      const v = email.value == null ? "" : String(email.value).trim().toLowerCase();
      if (!EMAIL_RE.test(v)) {
        return bad("billingEmail must be a valid email address (the payment link is sent there)");
      }
      patch.billing_email = v;
    }
    const address = pick(body, "billingAddress", "billing_address");
    if (address.present) {
      patch.billing_address =
        address.value == null ? null : String(address.value).trim().slice(0, 500) || null;
    }
    const notes = pick(body, "notes", "notes");
    if (notes.present) {
      patch.notes =
        notes.value == null ? null : String(notes.value).trim().slice(0, 2000) || null;
    }

    const issue = pick(body, "issueDate", "issue_date");
    if (issue.present) {
      if (!validDate(issue.value)) return bad("issueDate must be YYYY-MM-DD");
      patch.issue_date = issue.value;
    }
    const due = pick(body, "dueDate", "due_date");
    if (due.present) {
      if (due.value != null && due.value !== "" && !validDate(due.value)) {
        return bad("dueDate must be YYYY-MM-DD");
      }
      patch.due_date = due.value ? due.value : null;
    }
    const nextIssue = (patch.issue_date as string | undefined) ?? invoice.issue_date;
    const nextDue = "due_date" in patch ? (patch.due_date as string | null) : invoice.due_date;
    if (nextIssue && nextDue && nextDue < nextIssue) {
      return bad("dueDate cannot be before issueDate");
    }

    // Assignment: admin/platform may assign to any owner/admin/manager
    // in the invoice's org (or unassign); a manager may only keep the
    // invoice assigned to themselves.
    const assigned = pick(body, "assignedTo", "assigned_to");
    if (assigned.present) {
      const v = assigned.value === "" ? null : assigned.value;
      if (v != null && (typeof v !== "string" || !UUID_RE.test(v))) {
        return bad("assignedTo must be a UUID or null");
      }
      if (a.isManager && !a.isOrgAdmin && !a.isPlatformAdmin) {
        if (v !== a.user.id) {
          return bad(
            "A manager cannot reassign an invoice away from themselves — ask an admin to reassign it.",
            403
          );
        }
      } else if (v != null && v !== invoice.assigned_to) {
        const { data: assignee } = await a.svc
          .from("profiles")
          .select("id,org_id,role")
          .eq("id", v)
          .maybeSingle();
        if (!assignee) return bad("assignedTo: that person was not found");
        if (assignee.org_id !== invoice.org_id) {
          return bad("assignedTo: that person is not in this invoice's organization");
        }
        if (!["owner", "admin", "manager"].includes(assignee.role ?? "")) {
          return bad(
            "assignedTo: only an owner, admin, or manager can be assigned an invoice (employees and clients cannot see invoices)"
          );
        }
      }
      patch.assigned_to = v;
    }

    // Line items + totals. Recompute whenever items, tax, or discount
    // change; unchanged parts fall back to the stored values.
    const itemsField = pick(body, "lineItems", "line_items");
    const taxField = pick(body, "taxRateBps", "tax_rate_bps");
    const discountField = pick(body, "discountCents", "discount_cents");
    const totalsChange = itemsField.present || taxField.present || discountField.present;

    // Current line items: needed for totals fallback and for rollback
    // if replacing them fails halfway.
    const { data: oldItems, error: oldErr } = await a.svc
      .from("invoice_line_items")
      .select(LINE_ITEM_COLUMNS)
      .eq("invoice_id", id)
      .order("sort_order", { ascending: true });
    if (oldErr) {
      console.error("[invoices] edit load line items:", oldErr.message);
      return bad(invoiceTableError(oldErr.message), 500);
    }

    let newItems: Record<string, unknown>[] | null = null;
    if (totalsChange) {
      let subtotal: number;
      if (itemsField.present) {
        const rawItems = itemsField.value;
        if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > 100) {
          return bad("lineItems must be an array of 1–100 items");
        }
        newItems = [];
        subtotal = 0;
        for (const [i, raw] of rawItems.entries()) {
          const description = String(raw?.description ?? "").trim().slice(0, 500);
          const quantity = raw?.quantity == null ? 1 : Number(raw.quantity);
          const unit = raw?.unitAmountCents ?? raw?.unit_amount_cents;
          if (!description) return bad(`lineItems[${i}].description is required`);
          if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 1_000_000) {
            return bad(`lineItems[${i}].quantity must be > 0`);
          }
          if (!Number.isInteger(unit) || unit < 0 || unit > 100_000_000_00) {
            return bad(`lineItems[${i}].unitAmountCents must be a non-negative integer (cents)`);
          }
          const amount = Math.round(quantity * unit);
          subtotal += amount;
          newItems.push({
            invoice_id: id,
            org_id: invoice.org_id,
            description,
            quantity,
            unit_amount_cents: unit,
            amount_cents: amount,
            sort_order: i,
          });
        }
      } else {
        subtotal = (oldItems ?? []).reduce(
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (s: number, it: any) => s + Number(it.amount_cents ?? 0),
          0
        );
      }
      const taxRateBps = taxField.present ? Number(taxField.value) : invoice.tax_rate_bps;
      if (!Number.isInteger(taxRateBps) || taxRateBps < 0 || taxRateBps > 10000) {
        return bad("taxRateBps must be an integer 0–10000 (600 = 6%)");
      }
      const discount = discountField.present
        ? Number(discountField.value)
        : invoice.discount_cents;
      if (!Number.isInteger(discount) || discount < 0) {
        return bad("discountCents must be a non-negative integer (cents)");
      }
      if (discount > subtotal) return bad("discountCents exceeds the invoice subtotal");
      // Tax on the discounted subtotal (same formula as create).
      const tax = Math.round(((subtotal - discount) * taxRateBps) / 10000);
      const total = subtotal + tax - discount;
      if (total < 0) return bad("Invoice total cannot be negative");
      const amountPaid = Number(invoice.amount_paid_cents ?? 0);
      if (total < amountPaid) {
        return bad(
          `New total ($${(total / 100).toFixed(2)}) is below the amount already paid ` +
            `($${(amountPaid / 100).toFixed(2)}) — the balance due cannot go negative. ` +
            `Raise the total to at least the amount paid, or refund the difference first.`,
          409
        );
      }
      patch.subtotal_cents = subtotal;
      patch.tax_rate_bps = taxRateBps;
      patch.tax_cents = tax;
      patch.discount_cents = discount;
      patch.total_cents = total;
      // balance_due_cents is generated; amount_paid_cents/status are
      // payment-trigger territory and are deliberately untouched.
    }

    if (Object.keys(patch).length === 0) return bad("Nothing to update");

    // Header first, guarded on the status/amount_paid we validated
    // against: if a payment landed (or the invoice was paid/voided)
    // since load, this matches 0 rows instead of clobbering it.
    const { data: updated, error: updErr } = await a.svc
      .from("invoices")
      .update(patch)
      .eq("id", id)
      .in("status", EDITABLE_STATUSES)
      .eq("amount_paid_cents", invoice.amount_paid_cents)
      .select(INVOICE_COLUMNS)
      .maybeSingle();
    if (updErr) {
      console.error("[invoices] edit update:", updErr.message);
      return bad(invoiceTableError(updErr.message), 500);
    }
    if (!updated) {
      return bad(
        "This invoice changed while you were editing (a payment may have landed, or it was paid/voided). Reload it and try again.",
        409
      );
    }

    // Replace line items; on failure restore the old items and header
    // so the invoice never shows totals that disagree with its lines.
    let lineItems = oldItems ?? [];
    if (newItems) {
      const restoreHeader = async () => {
        const back: Record<string, unknown> = {};
        for (const k of Object.keys(patch)) back[k] = invoice[k];
        await a.svc.from("invoices").update(back).eq("id", id);
      };
      const { error: delErr } = await a.svc
        .from("invoice_line_items")
        .delete()
        .eq("invoice_id", id);
      if (delErr) {
        console.error("[invoices] edit delete line items:", delErr.message);
        await restoreHeader();
        return bad("Could not replace line items; the invoice was not changed", 500);
      }
      const { data: inserted, error: insErr } = await a.svc
        .from("invoice_line_items")
        .insert(newItems)
        .select(LINE_ITEM_COLUMNS);
      if (insErr) {
        console.error("[invoices] edit insert line items:", insErr.message);
        if ((oldItems ?? []).length > 0) {
          await a.svc.from("invoice_line_items").insert(
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (oldItems as any[]).map((it) => {
              const copy = { ...it };
              delete copy.id;
              return copy;
            })
          );
        }
        await restoreHeader();
        return bad("Could not save line items; the invoice was restored unchanged", 500);
      }
      lineItems = (inserted ?? []).sort(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (x: any, y: any) => x.sort_order - y.sort_order
      );
    }

    return NextResponse.json({ invoice: updated, lineItems });
  } catch (e) {
    console.error("[invoices] PATCH error:", (e as Error).message);
    return NextResponse.json({ error: "Failed to update invoice" }, { status: 500 });
  }
}
