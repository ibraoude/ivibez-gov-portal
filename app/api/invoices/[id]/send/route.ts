// app/api/invoices/[id]/send/route.ts — send an invoice (migration 0017).
// POST, admin/manager-assigned/platform only. Rotates the signed link
// (hash + expiry in invoice_public_links), emails invoiceSentEmail with
// the pay URL via Resend (Email Log entry, token scrubbed from the log
// copy), and marks the invoice sent. Re-sending an already-sent invoice
// is allowed and rotates the link (the old emailed link stops working).
// Paid/void invoices cannot be sent. If email is not configured the
// response says so (emailStatus: "not_configured") — the invoice is
// still marked sent and the payUrl is returned to the authorized caller
// so it can be delivered another way.
import { NextRequest, NextResponse } from "next/server";
import {
  authenticateInvoiceCaller,
  canManageInvoiceRow,
  loadInvoice,
  UUID_RE,
} from "@/lib/invoices/access";
import { emailInvoiceLink } from "@/lib/invoices/email";
import { emailIsContractor, profileIsContractor } from "@/lib/contractors/isolation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    if (!UUID_RE.test(id)) return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    const auth = await authenticateInvoiceCaller(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;

    const { invoice, error } = await loadInvoice(a.svc, id);
    if (error) return error;
    if (!canManageInvoiceRow(a, invoice)) {
      return NextResponse.json({ error: "You cannot send this invoice" }, { status: 403 });
    }
    if (["paid", "void", "uncollectible"].includes(invoice.status)) {
      return NextResponse.json({ error: `A ${invoice.status} invoice cannot be sent` }, { status: 409 });
    }
    if (!invoice.billing_email) {
      return NextResponse.json({ error: "Invoice has no billing email" }, { status: 400 });
    }
    if (invoice.total_cents <= 0) {
      return NextResponse.json({ error: "Invoice total is $0 — nothing to send for payment" }, { status: 400 });
    }

    // Contractor isolation (0037): client invoices never go to a
    // contractor billing identity.
    if (
      (await emailIsContractor(a.svc, invoice.billing_email)) ||
      (invoice.client_profile_id && (await profileIsContractor(a.svc, invoice.client_profile_id)))
    ) {
      return NextResponse.json(
        { error: "The billing recipient is a contractor. Client invoices are not sent to contractor logins." },
        { status: 403 }
      );
    }

    const { emailStatus, payUrl, expiresAt } = await emailInvoiceLink({
      svc: a.svc, invoice, kind: "sent",
      sentBy: a.user.id, sentByEmail: a.user.email ?? a.profile?.email ?? null,
    });

    const now = new Date().toISOString();
    const nextStatus =
      invoice.status === "draft" || invoice.status === "viewed"
        ? (invoice.due_date && invoice.due_date < now.slice(0, 10) ? "overdue" : "sent")
        : invoice.status; // keep partially_paid / overdue as-is
    const { data: updated, error: updErr } = await a.svc
      .from("invoices")
      .update({ status: nextStatus, sent_at: invoice.sent_at ?? now })
      .eq("id", id)
      .select("id,invoice_number,status,sent_at")
      .single();
    if (updErr) {
      console.error("[invoices] send update:", updErr.message);
      return NextResponse.json({ error: "Email attempted but invoice status update failed", emailStatus }, { status: 500 });
    }

    return NextResponse.json({
      invoice: updated,
      emailStatus, // sent | failed | not_configured (see Email Log)
      payUrl,      // authorized caller only; raw token inside — do not log
      linkExpiresAt: expiresAt,
    });
  } catch (e) {
    console.error("[invoices] send error:", (e as Error).message);
    return NextResponse.json({ error: "Failed to send invoice" }, { status: 500 });
  }
}
