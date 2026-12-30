// app/api/invoices/[id]/reminder/route.ts — manual payment reminder
// (migration 0017). POST, admin/manager-assigned/platform only. Only for
// outstanding invoices (sent/viewed/partially_paid/overdue). Rotates the
// signed link, emails invoiceReminderEmail (Email Log, token scrubbed),
// stamps last_reminder_at / reminder_count. Automatic overdue reminders
// run from /api/cron/invoice-reminders using the same helper.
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

const REMINDABLE = ["sent", "viewed", "partially_paid", "overdue"];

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
      return NextResponse.json({ error: "You cannot remind on this invoice" }, { status: 403 });
    }
    if (!REMINDABLE.includes(invoice.status) || invoice.balance_due_cents <= 0) {
      return NextResponse.json(
        { error: `Reminders only go on outstanding invoices (this one is ${invoice.status})` },
        { status: 409 }
      );
    }
    if (!invoice.billing_email) {
      return NextResponse.json({ error: "Invoice has no billing email" }, { status: 400 });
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
      svc: a.svc, invoice, kind: "reminder",
      sentBy: a.user.id, sentByEmail: a.user.email ?? a.profile?.email ?? null,
    });

    const { data: updated, error: updErr } = await a.svc
      .from("invoices")
      .update({
        last_reminder_at: new Date().toISOString(),
        reminder_count: (invoice.reminder_count ?? 0) + 1,
      })
      .eq("id", id)
      .select("id,invoice_number,status,last_reminder_at,reminder_count")
      .single();
    if (updErr) {
      console.error("[invoices] reminder update:", updErr.message);
      return NextResponse.json({ error: "Email attempted but reminder stamp failed", emailStatus }, { status: 500 });
    }

    return NextResponse.json({ invoice: updated, emailStatus, payUrl, linkExpiresAt: expiresAt });
  } catch (e) {
    console.error("[invoices] reminder error:", (e as Error).message);
    return NextResponse.json({ error: "Failed to send reminder" }, { status: 500 });
  }
}
