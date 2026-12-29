// Quote & profit math (migration 0032) — pure TypeScript, no imports.
//
// Mirrors public.contract_profitability exactly, so a panel can preview
// numbers before saving and the view can be the source of truth after:
//
//   revenue        approved/converted quote ? quote + approved scope
//                  : contract total (final_amount already includes
//                  applied scope changes — never add scope to it again)
//   expected cost  coalesce(planned contractor cost, payout paid)
//                  + approved expenses + labor cost
//   actual cost    payout paid + approved expenses + labor cost
//   profit         revenue - cost
//   margin %       profit / revenue * 100 (null when revenue <= 0)
//   markup %       profit / cost * 100   (null when cost <= 0)
//
// The three prices stay separate: quoteAmount is what the CLIENT pays,
// contractTotal is the contract total incl. approved scope, and
// contractorCostPlanned / contractorPayoutPaid are what WE pay out.
// originalBudget is the client's original budget for variance only —
// it never enters revenue or profit.
//
// Visibility is NOT this module's job: callers must only compute/show
// these numbers for admin/manager (RLS on client_quotes and
// contract_profitability is the real gate; employees, clients and
// contractors must never receive cost/profit values).

export type QuoteStatus =
  | "draft"
  | "sent"
  | "approved"
  | "declined"
  | "expired"
  | "converted";

export const QUOTE_STATUSES: readonly QuoteStatus[] = [
  "draft",
  "sent",
  "approved",
  "declined",
  "expired",
  "converted",
];

/** Approved and converted both mean "the client accepted this price". */
export function isApprovedQuoteStatus(
  status: QuoteStatus | string | null | undefined
): boolean {
  return status === "approved" || status === "converted";
}

export type RevenueSource = "approved_quote_plus_scope" | "contract_total";

export type ProfitInput = {
  /** Client's original budget (request budget / snapshot). Variance only. */
  originalBudget?: number | null;
  /** Client quote price. Counted as revenue only when approved/converted. */
  quoteAmount?: number | null;
  /**
   * Quote status gate. When omitted/null and quoteAmount is present, the
   * caller is asserting the quote is the accepted price (preview math);
   * pass the real status whenever it is known so a sent/draft quote is
   * never counted as revenue.
   */
  quoteStatus?: QuoteStatus | string | null;
  /** Applied approved scope changes (price_impact sum, amount applied). */
  approvedScopeAmount?: number | null;
  /** contracts.final_amount — contract total incl. applied scope. */
  contractTotal?: number | null;
  /** Planned agreed contractor cost; null = fall back to payout paid. */
  contractorCostPlanned?: number | null;
  /** Actual contractor payout paid (no-double-count rule applied by caller/view). */
  contractorPayoutPaid?: number | null;
  /** Approved/reimbursed expenses linked to the contract. */
  expensesApproved?: number | null;
  /** Approved/paid work hours x hourly rate (unrated hours excluded). */
  laborCost?: number | null;
  laborHours?: number | null;
  laborUnratedHours?: number | null;
};

export type ProfitResult = {
  originalBudget: number | null;
  quoteAmount: number | null;
  quoteStatus: string | null;
  /** True when the quote price is the revenue basis. */
  quoteIsRevenue: boolean;
  approvedScopeAmount: number;
  revenueAmount: number;
  revenueSource: RevenueSource;
  contractTotal: number | null;
  contractorCostPlanned: number | null;
  contractorPayoutPaid: number;
  expensesApproved: number;
  laborCost: number;
  laborHours: number | null;
  laborUnratedHours: number | null;
  expectedTotalCost: number;
  actualTotalCost: number;
  expectedProfit: number;
  /** Percent points (25 = 25%), null when revenue <= 0. */
  expectedMarginPct: number | null;
  actualProfit: number;
  actualMarginPct: number | null;
  /** Profit on cost, percent points; markupPct = expected markup. */
  expectedMarkupPct: number | null;
  actualMarkupPct: number | null;
  markupPct: number | null;
  /** quote - original budget; null when either is unknown. */
  budgetVarianceQuote: number | null;
  /** revenue - original budget; null when budget is unknown. */
  budgetVarianceRevenue: number | null;
  /** quote - contract total; null when either is unknown. */
  quoteVsContractTotal: number | null;
};

const num = (v: number | null | undefined): number | null =>
  v == null || !Number.isFinite(Number(v)) ? null : Number(v);
const num0 = (v: number | null | undefined): number => num(v) ?? 0;
const round2 = (v: number): number => Math.round(v * 100) / 100;
const pctOf = (part: number, whole: number): number | null =>
  whole > 0 ? round2((part / whole) * 100) : null;

export function computeProfit(input: ProfitInput): ProfitResult {
  const originalBudget = num(input.originalBudget);
  const quoteAmount = num(input.quoteAmount);
  const quoteStatus = input.quoteStatus ?? null;
  const approvedScopeAmount = num0(input.approvedScopeAmount);
  const contractTotal = num(input.contractTotal);
  const contractorCostPlanned = num(input.contractorCostPlanned);
  const contractorPayoutPaid = num0(input.contractorPayoutPaid);
  const expensesApproved = num0(input.expensesApproved);
  const laborCost = num0(input.laborCost);

  const quoteIsRevenue =
    quoteAmount != null &&
    (quoteStatus == null || isApprovedQuoteStatus(quoteStatus));
  const revenueAmount = quoteIsRevenue
    ? quoteAmount + approvedScopeAmount
    : (contractTotal ?? 0);
  const revenueSource: RevenueSource = quoteIsRevenue
    ? "approved_quote_plus_scope"
    : "contract_total";

  const expectedTotalCost =
    (contractorCostPlanned ?? contractorPayoutPaid) +
    expensesApproved +
    laborCost;
  const actualTotalCost =
    contractorPayoutPaid + expensesApproved + laborCost;
  const expectedProfit = revenueAmount - expectedTotalCost;
  const actualProfit = revenueAmount - actualTotalCost;
  const expectedMarkupPct = pctOf(expectedProfit, expectedTotalCost);

  return {
    originalBudget,
    quoteAmount,
    quoteStatus,
    quoteIsRevenue,
    approvedScopeAmount: round2(approvedScopeAmount),
    revenueAmount: round2(revenueAmount),
    revenueSource,
    contractTotal,
    contractorCostPlanned,
    contractorPayoutPaid: round2(contractorPayoutPaid),
    expensesApproved: round2(expensesApproved),
    laborCost: round2(laborCost),
    laborHours: num(input.laborHours),
    laborUnratedHours: num(input.laborUnratedHours),
    expectedTotalCost: round2(expectedTotalCost),
    actualTotalCost: round2(actualTotalCost),
    expectedProfit: round2(expectedProfit),
    expectedMarginPct: pctOf(expectedProfit, revenueAmount),
    actualProfit: round2(actualProfit),
    actualMarginPct: pctOf(actualProfit, revenueAmount),
    expectedMarkupPct,
    actualMarkupPct: pctOf(actualProfit, actualTotalCost),
    markupPct: expectedMarkupPct,
    budgetVarianceQuote:
      quoteAmount != null && originalBudget != null
        ? round2(quoteAmount - originalBudget)
        : null,
    budgetVarianceRevenue:
      originalBudget != null
        ? round2(revenueAmount - originalBudget)
        : null,
    quoteVsContractTotal:
      quoteAmount != null && contractTotal != null
        ? round2(quoteAmount - contractTotal)
        : null,
  };
}

/** Shape of one public.contract_profitability row (0032). */
export type ContractProfitabilityRow = {
  contract_id: string;
  org_id: string | null;
  contract_number: string | null;
  title: string | null;
  entity_name: string | null;
  status: string | null;
  owner_id: string | null;
  service_request_id: string | null;
  crm_contact_id: string | null;
  original_budget: number | string | null;
  quote_id: string | null;
  quote_number: string | null;
  quote_status: QuoteStatus | string | null;
  quote_amount: number | string | null;
  approved_scope_amount: number | string | null;
  revenue_amount: number | string | null;
  revenue_source: RevenueSource | string | null;
  contract_total: number | string | null;
  contractor_cost_planned: number | string | null;
  contractor_payout_paid: number | string | null;
  expenses_approved: number | string | null;
  labor_cost: number | string | null;
  labor_hours: number | string | null;
  labor_unrated_hours: number | string | null;
  expected_total_cost: number | string | null;
  actual_total_cost: number | string | null;
  expected_profit: number | string | null;
  expected_margin_pct: number | string | null;
  actual_profit: number | string | null;
  actual_margin_pct: number | string | null;
  budget_variance_quote: number | string | null;
  budget_variance_revenue: number | string | null;
};

const rowNum = (v: number | string | null | undefined): number | null =>
  v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v);

/**
 * Recompute a profitability view row through computeProfit. The result
 * should match the row's own revenue/profit/margin columns; use it when
 * previewing an edit (e.g. a new planned contractor cost) on top of a
 * fetched row: computeProfit({ ...profitInputFromRow(row), ...patch }).
 */
export function profitInputFromRow(
  row: ContractProfitabilityRow
): ProfitInput {
  return {
    originalBudget: rowNum(row.original_budget),
    quoteAmount: rowNum(row.quote_amount),
    quoteStatus: row.quote_status,
    approvedScopeAmount: rowNum(row.approved_scope_amount),
    contractTotal: rowNum(row.contract_total),
    contractorCostPlanned: rowNum(row.contractor_cost_planned),
    contractorPayoutPaid: rowNum(row.contractor_payout_paid),
    expensesApproved: rowNum(row.expenses_approved),
    laborCost: rowNum(row.labor_cost),
    laborHours: rowNum(row.labor_hours),
    laborUnratedHours: rowNum(row.labor_unrated_hours),
  };
}

export function computeProfitFromRow(
  row: ContractProfitabilityRow
): ProfitResult {
  return computeProfit(profitInputFromRow(row));
}

// Money formatting, same pattern as the back-office panels
// (Intl USD, em dash for unknown).
export function formatMoney(
  v: number | string | null | undefined
): string {
  const n = rowNum(v as number | string | null | undefined);
  return n == null
    ? "—"
    : new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD",
      }).format(n);
}

export function formatMoneySigned(
  v: number | string | null | undefined
): string {
  const n = rowNum(v as number | string | null | undefined);
  return n == null ? "—" : `${n > 0 ? "+" : ""}${formatMoney(n)}`;
}

/** Input is percent points (25 -> "25.0%"), matching *_margin_pct. */
export function formatPercent(
  pctPoints: number | string | null | undefined
): string {
  const n = rowNum(pctPoints as number | string | null | undefined);
  return n == null ? "—" : `${n.toFixed(1)}%`;
}
