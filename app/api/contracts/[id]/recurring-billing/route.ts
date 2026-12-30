/* eslint-disable @typescript-eslint/no-explicit-any -- Part B tables are not in generated Database types yet. */
// app/api/contracts/[id]/recurring-billing/route.ts — recurring
// contract billing config + invoice schedule (Part B).
//
//   GET    config (or null) + schedule rows + generated invoices.
//   PUT    create/update the config; rebuilds FUTURE scheduled rows
//          from the new settings (generated/skipped history is kept).
//          auto_send may only be set/changed by owner/admin/platform —
//          a manager PUT that flips it is 403 (DB guard trigger too).
//   POST   { action: "generate_now", scheduleId? } — generate due rows
//          (or one named row, incl. retrying a failed row) right now.
//          { action: "skip", scheduleId } — skip a scheduled row.
//          { action: "generate_deposit" } — generate the deposit now.
//   DELETE admin only: removes config + ungenerated schedule rows
//          (generated invoices are untouched).
//
// Access: platform/org admin all; manager ONLY contracts assigned to
// them (owner_id); employee/client/contractor none (amounts).
import { NextRequest, NextResponse } from "next/server";
import { UUID_RE, EMAIL_RE } from "@/lib/invoices/access";
import {
  authenticatePartB,
  badRequest,
  forbidden,
  isAdmin,
  loadContractForBilling,
  notFound,
  partBTableError,
} from "@/lib/billing/api-access";
import {
  ensureScheduleRows,
  generateScheduleRow,
  refreshNextInvoiceDate,
} from "@/lib/billing/generate";
import {
  DATE_RE,
  FREQUENCIES,
  PAYMENT_TERMS_OPTIONS,
  RECURRING_COLUMNS,
  SCHEDULE_COLUMNS,
  todayUtc,
} from "@/lib/billing/recurring";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function loadConfig(svc: any, contractId: string) {
  const { data, error } = await svc
    .from("contract_recurring_billing")
    .select(RECURRING_COLUMNS)
    .eq("contract_id", contractId)
    .maybeSingle();
  return { config: data ?? null, error };
}

async function loadSchedule(svc: any, contractId: string) {
  const { data } = await svc
    .from("contract_invoice_schedule")
    .select(SCHEDULE_COLUMNS)
    .eq("contract_id", contractId)
    .not("recurring_id", "is", null)
    .order("scheduled_date", { ascending: true })
    .limit(200);
  return data ?? [];
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    if (!UUID_RE.test(id)) return notFound("Contract not found");
    const auth = await authenticatePartB(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    const loaded = await loadContractForBilling(a, id);
    if ("error" in loaded) return loaded.error;

    const { config, error } = await loadConfig(a.svc, id);
    if (error) {
      return NextResponse.json(
        { error: partBTableError(error.message) }, { status: 500 }
      );
    }
    const schedule = config ? await loadSchedule(a.svc, id) : [];
    const invoiceIds = schedule.map((s: any) => s.invoice_id).filter(Boolean);
    let invoices: any[] = [];
    if (invoiceIds.length) {
      const { data } = await a.svc
        .from("invoices")
        .select("id,invoice_number,status,total_cents,balance_due_cents,due_date")
        .in("id", invoiceIds);
      invoices = data ?? [];
    }
    return NextResponse.json({
      contract: {
        id: loaded.contract.id,
        title: loaded.contract.title,
        contract_number: loaded.contract.contract_number,
        org_id: loaded.contract.org_id,
      },
      config,
      schedule,
      invoices,
      canAutoSend: isAdmin(a),
    });
  } catch (e) {
    console.error("[recurring-billing] GET:", (e as Error).message);
    return NextResponse.json({ error: "Failed to load recurring billing" }, { status: 500 });
  }
}

function validateBody(body: any): { values: any } | { error: string } {
  const frequency = String(body?.frequency ?? "monthly");
  if (!FREQUENCIES.some((f) => f.value === frequency)) {
    return { error: "frequency must be weekly, biweekly, monthly or quarterly" };
  }
  const amount = Number(body?.amountCents);
  if (!Number.isInteger(amount) || amount <= 0 || amount > 100_000_000_00) {
    return { error: "amountCents must be a positive integer (cents)" };
  }
  const quantity = body?.quantity == null ? 1 : Number(body.quantity);
  if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 1_000_000) {
    return { error: "quantity must be > 0" };
  }
  const description = String(body?.description ?? "Recurring services").trim().slice(0, 500);
  if (!description) return { error: "description is required" };
  const taxRateBps = body?.taxRateBps == null ? 0 : Number(body.taxRateBps);
  if (!Number.isInteger(taxRateBps) || taxRateBps < 0 || taxRateBps > 10000) {
    return { error: "taxRateBps must be an integer 0–10000" };
  }
  const discount = body?.discountCents == null ? 0 : Number(body.discountCents);
  if (!Number.isInteger(discount) || discount < 0) {
    return { error: "discountCents must be a non-negative integer (cents)" };
  }
  if (discount > Math.round(quantity * amount)) {
    return { error: "discountCents exceeds the period amount" };
  }
  const terms = body?.paymentTermsDays == null ? 30 : Number(body.paymentTermsDays);
  if (!PAYMENT_TERMS_OPTIONS.some((t) => t.days === terms)) {
    return { error: "paymentTermsDays must be one of 0, 7, 14, 15, 30, 45, 60, 90" };
  }
  const startDate = String(body?.startDate ?? todayUtc());
  if (!DATE_RE.test(startDate)) return { error: "startDate must be YYYY-MM-DD" };
  const endDate = body?.endDate ? String(body.endDate) : null;
  if (endDate && !DATE_RE.test(endDate)) return { error: "endDate must be YYYY-MM-DD" };
  if (endDate && endDate < startDate) return { error: "endDate is before startDate" };
  const occurrences = body?.occurrencesTotal == null || body?.occurrencesTotal === ""
    ? null : Number(body.occurrencesTotal);
  if (occurrences != null && (!Number.isInteger(occurrences) || occurrences <= 0)) {
    return { error: "occurrencesTotal must be a positive integer or empty" };
  }
  const depositType = String(body?.depositType ?? "none");
  if (!["none", "fixed", "percent"].includes(depositType)) {
    return { error: "depositType must be none, fixed or percent" };
  }
  const depositAmount = body?.depositAmountCents == null ? null : Number(body.depositAmountCents);
  if (depositType === "fixed" && (!Number.isInteger(depositAmount) || (depositAmount ?? 0) <= 0)) {
    return { error: "depositAmountCents must be a positive integer (cents) for a fixed deposit" };
  }
  const depositBps = body?.depositPercentBps == null ? null : Number(body.depositPercentBps);
  if (depositType === "percent"
      && (!Number.isInteger(depositBps) || (depositBps ?? 0) <= 0 || (depositBps ?? 0) > 10000)) {
    return { error: "depositPercentBps must be an integer 1–10000 (5000 = 50%)" };
  }
  const billingEmail = body?.billingEmail
    ? String(body.billingEmail).trim().toLowerCase() : null;
  if (billingEmail && !EMAIL_RE.test(billingEmail)) {
    return { error: "billingEmail is not a valid email address" };
  }
  const assignedTo = body?.assignedTo ? String(body.assignedTo) : null;
  if (assignedTo && !UUID_RE.test(assignedTo)) {
    return { error: "assignedTo must be a UUID" };
  }
  return {
    values: {
      enabled: body?.enabled !== false,
      frequency,
      amount_cents: amount,
      description,
      quantity,
      tax_rate_bps: taxRateBps,
      discount_cents: discount,
      payment_terms_days: terms,
      start_date: startDate,
      end_date: endDate,
      occurrences_total: occurrences,
      deposit_type: depositType,
      deposit_amount_cents: depositType === "fixed" ? depositAmount : null,
      deposit_percent_bps: depositType === "percent" ? depositBps : null,
      billing_name: body?.billingName ? String(body.billingName).trim().slice(0, 200) : null,
      billing_email: billingEmail,
      billing_address: body?.billingAddress
        ? String(body.billingAddress).trim().slice(0, 500) : null,
      notes: body?.notes ? String(body.notes).trim().slice(0, 2000) : null,
      assigned_to: assignedTo,
    },
  };
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    if (!UUID_RE.test(id)) return notFound("Contract not found");
    const auth = await authenticatePartB(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    const loaded = await loadContractForBilling(a, id);
    if ("error" in loaded) return loaded.error;
    const contract = loaded.contract;
    if (!contract.org_id) return badRequest("Contract has no organization");

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") return badRequest("JSON body required");
    const validated = validateBody(body);
    if ("error" in validated) return badRequest(validated.error);

    const { config: existing, error: loadErr } = await loadConfig(a.svc, id);
    if (loadErr) {
      return NextResponse.json({ error: partBTableError(loadErr.message) }, { status: 500 });
    }

    // Auto-send toggle: admin-only. A manager may save the rest of the
    // form with the toggle value unchanged; flipping it is 403.
    const wantsAutoSend = body.autoSend === true;
    const currentAutoSend = existing?.auto_send ?? false;
    if (wantsAutoSend !== currentAutoSend && !isAdmin(a)) {
      return forbidden("Auto-send can only be changed by an owner/admin.");
    }

    // Assigned manager must be owner/admin/manager in the org (0034).
    if (validated.values.assigned_to) {
      const { data: assignee } = await a.svc
        .from("profiles").select("id,org_id,role")
        .eq("id", validated.values.assigned_to).maybeSingle();
      if (!assignee || assignee.org_id !== contract.org_id
          || !["owner", "admin", "manager"].includes(assignee.role ?? "")) {
        return badRequest("assignedTo must be an owner, admin or manager in this organization");
      }
    }

    const row = {
      ...validated.values,
      org_id: contract.org_id,
      contract_id: id,
      auto_send: wantsAutoSend,
      created_by: existing?.created_by ?? a.user.id,
    };
    const { data: config, error: upErr } = await a.svc
      .from("contract_recurring_billing")
      .upsert(row, { onConflict: "contract_id" })
      .select(RECURRING_COLUMNS)
      .single();
    if (upErr) {
      console.error("[recurring-billing] PUT:", upErr.message);
      return NextResponse.json({ error: partBTableError(upErr.message) }, { status: 500 });
    }

    // Rebuild future schedule rows from the new settings. Generated /
    // skipped / past-due scheduled rows keep their original amounts.
    await a.svc.from("contract_invoice_schedule")
      .delete()
      .eq("contract_id", id)
      .not("recurring_id", "is", null)
      .eq("status", "scheduled")
      .gte("scheduled_date", todayUtc());
    // A changed deposit that was never generated also rebuilds; a
    // generated deposit invoice is never touched.
    if (!config.deposit_invoice_id) {
      await a.svc.from("contract_invoice_schedule")
        .delete()
        .eq("contract_id", id)
        .not("recurring_id", "is", null)
        .eq("kind", "deposit")
        .in("status", ["scheduled", "failed"]);
    }
    await ensureScheduleRows(a.svc, config, a.user.id);
    await refreshNextInvoiceDate(a.svc, config);

    const { config: fresh } = await loadConfig(a.svc, id);
    return NextResponse.json({
      config: fresh ?? config,
      schedule: await loadSchedule(a.svc, id),
    });
  } catch (e) {
    console.error("[recurring-billing] PUT error:", (e as Error).message);
    return NextResponse.json({ error: "Failed to save recurring billing" }, { status: 500 });
  }
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    if (!UUID_RE.test(id)) return notFound("Contract not found");
    const auth = await authenticatePartB(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    const loaded = await loadContractForBilling(a, id);
    if ("error" in loaded) return loaded.error;

    const body = await req.json().catch(() => ({}));
    const action = String(body?.action ?? "generate_now");
    const { config } = await loadConfig(a.svc, id);
    if (!config) return badRequest("Set up recurring billing first");

    if (action === "skip") {
      const scheduleId = String(body?.scheduleId ?? "");
      if (!UUID_RE.test(scheduleId)) return badRequest("scheduleId must be a UUID");
      const { data, error } = await a.svc
        .from("contract_invoice_schedule")
        .update({ status: "skipped" })
        .eq("id", scheduleId)
        .eq("contract_id", id)
        .not("recurring_id", "is", null)
        .eq("status", "scheduled")
        .select("id");
      if (error || !data?.length) {
        return badRequest("That schedule row cannot be skipped (already generated or skipped)");
      }
      await refreshNextInvoiceDate(a.svc, config);
      return NextResponse.json({ ok: true, schedule: await loadSchedule(a.svc, id) });
    }

    if (action === "generate_deposit") {
      await ensureScheduleRows(a.svc, config, a.user.id);
      const { data: depositRow } = await a.svc
        .from("contract_invoice_schedule")
        .select("id,status,invoice_id")
        .eq("contract_id", id)
        .not("recurring_id", "is", null)
        .eq("kind", "deposit")
        .maybeSingle();
      if (!depositRow) return badRequest("No deposit is configured for this contract");
      if (depositRow.invoice_id) {
        return NextResponse.json({ ok: true, alreadyGenerated: true, invoiceId: depositRow.invoice_id });
      }
      const result = await generateScheduleRow(a.svc, depositRow.id, {
        actorId: a.user.id,
        actorEmail: a.user.email ?? a.profile?.email ?? null,
      });
      return NextResponse.json({ ok: result.outcome !== "failed", result, schedule: await loadSchedule(a.svc, id) });
    }

    if (action === "generate_now") {
      await ensureScheduleRows(a.svc, config, a.user.id);
      let rowIds: string[] = [];
      if (body?.scheduleId) {
        const scheduleId = String(body.scheduleId);
        if (!UUID_RE.test(scheduleId)) return badRequest("scheduleId must be a UUID");
        const { data: row } = await a.svc
          .from("contract_invoice_schedule")
          .select("id")
          .eq("id", scheduleId)
          .eq("contract_id", id)
          .not("recurring_id", "is", null)
          .maybeSingle();
        if (!row) return notFound("Schedule row not found");
        rowIds = [row.id];
      } else {
        const { data: due } = await a.svc
          .from("contract_invoice_schedule")
          .select("id")
          .eq("contract_id", id)
          .not("recurring_id", "is", null)
          .eq("status", "scheduled")
          .lte("scheduled_date", todayUtc())
          .order("scheduled_date", { ascending: true })
          .limit(24);
        rowIds = (due ?? []).map((r: any) => r.id);
      }
      const results = [];
      for (const rowId of rowIds) {
        results.push(await generateScheduleRow(a.svc, rowId, {
          actorId: a.user.id,
          actorEmail: a.user.email ?? a.profile?.email ?? null,
        }));
      }
      return NextResponse.json({
        ok: true,
        generated: results.filter((r) => r.outcome === "draft" || r.outcome === "auto_sent").length,
        results,
        schedule: await loadSchedule(a.svc, id),
      });
    }

    return badRequest(`Unknown action: ${action}`);
  } catch (e) {
    console.error("[recurring-billing] POST error:", (e as Error).message);
    return NextResponse.json({ error: "Failed to generate invoices" }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    if (!UUID_RE.test(id)) return notFound("Contract not found");
    const auth = await authenticatePartB(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    if (!isAdmin(a)) return forbidden("Only an owner/admin can remove recurring billing.");
    const loaded = await loadContractForBilling(a, id);
    if ("error" in loaded) return loaded.error;

    // Schedule rows cascade with the config; generated invoices stay.
    const { error } = await a.svc
      .from("contract_recurring_billing")
      .delete()
      .eq("contract_id", id);
    if (error) {
      return NextResponse.json({ error: partBTableError(error.message) }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("[recurring-billing] DELETE error:", (e as Error).message);
    return NextResponse.json({ error: "Failed to remove recurring billing" }, { status: 500 });
  }
}
