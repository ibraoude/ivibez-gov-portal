// lib/billing/recurring.ts — recurring contract billing vocabulary +
// date math (Part B). Pure/browser-safe: shared by the billing panel,
// the API route and the cron generator so period math never drifts.
//
// Money is integer cents. amount_cents is the UNIT amount per period;
// the period total is round(quantity * amount_cents) (quantity is
// normally 1). Dates are YYYY-MM-DD handled in UTC.

export const FREQUENCIES = [
  { value: "weekly", label: "Weekly" },
  { value: "biweekly", label: "Every 2 weeks" },
  { value: "monthly", label: "Monthly" },
  { value: "quarterly", label: "Quarterly" },
] as const;
export type Frequency = (typeof FREQUENCIES)[number]["value"];

export const PAYMENT_TERMS_OPTIONS = [
  { days: 0, label: "Due on receipt" },
  { days: 7, label: "Net 7" },
  { days: 14, label: "Net 14" },
  { days: 15, label: "Net 15" },
  { days: 30, label: "Net 30" },
  { days: 45, label: "Net 45" },
  { days: 60, label: "Net 60" },
  { days: 90, label: "Net 90" },
] as const;

export function termsLabel(days: number): string {
  return PAYMENT_TERMS_OPTIONS.find((t) => t.days === days)?.label ?? `Net ${days}`;
}

export interface RecurringBillingRow {
  id: string;
  org_id: string;
  contract_id: string;
  enabled: boolean;
  frequency: Frequency;
  amount_cents: number;
  description: string;
  quantity: number;
  tax_rate_bps: number;
  discount_cents: number;
  currency: string;
  payment_terms_days: number;
  start_date: string;
  end_date: string | null;
  next_invoice_date: string | null;
  occurrences_total: number | null;
  auto_send: boolean;
  deposit_type: "none" | "fixed" | "percent";
  deposit_amount_cents: number | null;
  deposit_percent_bps: number | null;
  deposit_invoice_id: string | null;
  billing_name: string | null;
  billing_email: string | null;
  billing_address: string | null;
  notes: string | null;
  assigned_to: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export const RECURRING_COLUMNS =
  "id,org_id,contract_id,enabled,frequency,amount_cents,description," +
  "quantity,tax_rate_bps,discount_cents,currency,payment_terms_days," +
  "start_date,end_date,next_invoice_date,occurrences_total,auto_send," +
  "deposit_type,deposit_amount_cents,deposit_percent_bps," +
  "deposit_invoice_id,billing_name,billing_email,billing_address,notes," +
  "assigned_to,created_by,created_at,updated_at";

export interface ScheduleRow {
  id: string;
  org_id: string;
  contract_id: string;
  recurring_id: string;
  kind: "deposit" | "recurring";
  period_start: string;
  period_end: string | null;
  scheduled_date: string;
  due_date: string;
  amount_cents: number;
  description: string;
  status: "scheduled" | "generated" | "skipped" | "cancelled" | "failed";
  invoice_id: string | null;
  generation_key: string;
  generated_at: string | null;
  auto_sent_at: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export const SCHEDULE_COLUMNS =
  "id,org_id,contract_id,recurring_id,kind,period_start,period_end," +
  "scheduled_date,due_date,amount_cents,description,status,invoice_id," +
  "generation_key,generated_at,auto_sent_at,error,created_at,updated_at";

/* ---------------- date helpers (UTC, YYYY-MM-DD) ---------------- */

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function parse(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}

export function addDays(date: string, days: number): string {
  const d = parse(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Whole days from a to b (b - a). */
export function diffDays(a: string, b: string): number {
  return Math.round((parse(b).getTime() - parse(a).getTime()) / 864e5);
}

/**
 * The n-th period start (n = 0 is start_date). Monthly/quarterly are
 * anchored on the start day-of-month and clamped to the month length,
 * so Jan 31 -> Feb 28 -> Mar 31 (no drift to Mar 28).
 */
export function periodStart(startDate: string, frequency: Frequency, n: number): string {
  if (frequency === "weekly") return addDays(startDate, 7 * n);
  if (frequency === "biweekly") return addDays(startDate, 14 * n);
  const months = frequency === "monthly" ? n : 3 * n;
  const start = parse(startDate);
  const anchorDay = start.getUTCDate();
  const target = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + months, 1));
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)
  ).getUTCDate();
  target.setUTCDate(Math.min(anchorDay, lastDay));
  return target.toISOString().slice(0, 10);
}

export function periodLabel(start: string, end: string | null): string {
  const fmt = (d: string) =>
    parse(d).toLocaleDateString("en-US", {
      month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
    });
  return end && end !== start ? `${fmt(start)} – ${fmt(end)}` : fmt(start);
}

/** Period total in cents for one recurring invoice. */
export function periodTotalCents(config: {
  amount_cents: number; quantity: number;
}): number {
  return Math.round(config.quantity * config.amount_cents);
}

/** Deposit total in cents, or null when no deposit is configured. */
export function depositTotalCents(config: {
  deposit_type: string;
  deposit_amount_cents: number | null;
  deposit_percent_bps: number | null;
  amount_cents: number;
  quantity: number;
}): number | null {
  if (config.deposit_type === "fixed") return config.deposit_amount_cents;
  if (config.deposit_type === "percent" && config.deposit_percent_bps) {
    return Math.round((periodTotalCents(config) * config.deposit_percent_bps) / 10000);
  }
  return null;
}

export interface PlannedPeriod {
  index: number;
  period_start: string;
  period_end: string;
  scheduled_date: string;
  due_date: string;
}

/**
 * Plan period starts from start_date, honouring end_date (a period
 * must START on/before end_date) and occurrences_total. Returns at
 * most `limit` periods beginning at index `fromIndex`.
 */
export function planPeriods(
  config: {
    frequency: Frequency;
    start_date: string;
    end_date: string | null;
    occurrences_total: number | null;
    payment_terms_days: number;
  },
  fromIndex = 0,
  limit = 12
): PlannedPeriod[] {
  const out: PlannedPeriod[] = [];
  for (let n = fromIndex; out.length < limit; n++) {
    if (config.occurrences_total != null && n >= config.occurrences_total) break;
    const start = periodStart(config.start_date, config.frequency, n);
    if (config.end_date && start > config.end_date) break;
    const next = periodStart(config.start_date, config.frequency, n + 1);
    out.push({
      index: n,
      period_start: start,
      period_end: addDays(next, -1),
      scheduled_date: start,
      due_date: addDays(start, config.payment_terms_days),
    });
    if (n > 10000) break; // safety; weekly for ~192 years
  }
  return out;
}

/** Index of the first period starting on/after `date` (0 if before start). */
export function firstIndexOnOrAfter(
  config: { frequency: Frequency; start_date: string },
  date: string
): number {
  if (date <= config.start_date) return 0;
  // Binary-search-free estimate then walk; frequencies are coarse.
  let n = Math.max(0, Math.floor(diffDays(config.start_date, date) / 7) - 2);
  while (periodStart(config.start_date, config.frequency, n) < date) n++;
  while (n > 0 && periodStart(config.start_date, config.frequency, n - 1) >= date) n--;
  return n;
}

export const generationKey = (
  contractId: string,
  kind: "deposit" | "recurring",
  periodStartDate: string
) => `${contractId}:${kind}:${periodStartDate}`;

export function dollars(cents: number | null | undefined): string {
  if (cents == null) return "—";
  return (cents / 100).toLocaleString("en-US", {
    style: "currency", currency: "USD",
  });
}
