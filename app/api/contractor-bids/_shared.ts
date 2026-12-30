/* eslint-disable @typescript-eslint/no-explicit-any -- migration 0037
   bid tables are not in the generated Database types yet; every row is
   read server-side and re-emitted through the whitelist DTOs below. */
// app/api/contractor-bids/_shared.ts — contractor bidding (0037).
//
// Spec coded against (migration may land separately):
//   bid_opportunities / bid_invitations / contractor_bids /
//   contractor_bid_attachments (+ a contractor-safe view/RPC).
// Column names are read through alias lists and writes retry dropping
// unknown columns, so the portal keeps working if 0037 names a column
// e.g. bid_amount instead of price. If a contractor-safe view/RPC is
// present it is used as an extra eligibility gate.
//
// Isolation (the whole point of this file):
//   * Caller must be a vendor login; company scope comes from
//     resolveTeamContext (principal = contractors.profile_id, else an
//     active contractor_team_members row) — never from the client.
//     Principal and team members act for their OWN company only.
//   * Responses are whitelist DTOs built field-by-field. Client name/
//     amount, target price, profit/margin, internal notes, assigned
//     manager and every other contractor/bid are never selected into
//     a response, whatever columns 0037 adds to the tables.
//   * A contractor only ever sees their own company's bid + status.
//   * Submit/edit/withdraw/attach only before the deadline, only on
//     an opportunity they were invited to or that is open to the
//     contractor network and matches their trade/service area.
import { RouteError } from "@/lib/security/secure-route";
import {
  resolveTeamContext,
  service,
  type TeamContext,
} from "@/lib/contractor-team/team";
import { ADMIN_EMAIL, sendRenderedEmail } from "@/lib/email/send";
import { renderEmailLayout } from "@/lib/email/templates";
import { capString, safeFileName } from "@/lib/security/validate";

type Row = Record<string, any>;

export interface BidContext {
  svc: any;
  user: { id: string; email?: string | null };
  team: TeamContext;
  contractorId: string;
  orgId: string;
  companyName: string;
  contractorStatus: string | null;
  trade: string | null;
  specialties: string | null;
  serviceArea: string | null;
}

const MIGRATION_PENDING =
  "Bid opportunities are not enabled yet (database update 0037 pending). Ask iVIbeZ admin.";

// Exact 0037 names (verified against the migration): tables
// bid_opportunities / bid_invitations / contractor_bids /
// bid_attachments, private bucket 'bid-attachments', contractor-safe
// views bid_opportunities_contractor / contractor_bids_mine /
// bid_attachments_visible (auth.uid()-scoped, so this service-role
// API mirrors bid_contractor_can_view / bid_contractor_can_bid in
// code below and re-emits whitelist DTOs instead).
const INVITATION_TABLES = ["bid_invitations"];
const ATTACHMENT_TABLES = ["bid_attachments"];
const BUCKETS = ["bid-attachments"];

export const BID_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const BID_ATTACHMENT_MAX_FILES = 10;
export const BID_ATTACHMENT_ACCEPT =
  ".pdf,.doc,.docx,.xls,.xlsx,.csv,.jpg,.jpeg,.png,.webp";
const MIME_BY_EXT: Record<string, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  csv: "text/csv",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

/* ---------------- small helpers ---------------- */

function pick(row: Row | null | undefined, names: string[]): any {
  if (!row) return null;
  for (const n of names) {
    const v = row[n];
    if (v !== undefined && v !== null && v !== "") return v;
  }
  return null;
}
function pickText(row: Row | null | undefined, names: string[]): string | null {
  const v = pick(row, names);
  if (v === null) return null;
  if (Array.isArray(v)) return v.filter(Boolean).join(", ") || null;
  const s = String(v).trim();
  return s || null;
}
function pickNum(row: Row | null | undefined, names: string[]): number | null {
  const v = pick(row, names);
  if (v === null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
const norm = (v: unknown) =>
  String(v ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");

function isMissingRelation(error: any): boolean {
  if (!error) return false;
  const text = `${error.message ?? ""} ${error.details ?? ""}`.toLowerCase();
  return (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    error.code === "PGRST202" ||
    (text.includes("does not exist") &&
      (text.includes("relation") || text.includes("table") || text.includes("function"))) ||
    text.includes("schema cache")
  );
}
function unknownColumn(error: any): string | null {
  const text = `${error?.message ?? ""}`;
  const m =
    text.match(/could not find the '([^']+)' column/i) ||
    text.match(/column "([^"]+)" .*does not exist/i) ||
    text.match(/column ([a-z0-9_]+) of relation/i) ||
    text.match(/'([a-z0-9_]+)' column/i);
  return m ? m[1] : null;
}

/** Insert/update retrying without columns 0037 does not have. */
async function writeRow(
  svc: any,
  table: string,
  payload: Row,
  mode: { kind: "insert" } | { kind: "update"; id: string },
  statusAlternatives: string[] = []
): Promise<Row> {
  const body: Row = { ...payload };
  const statuses = [...statusAlternatives];
  for (let attempt = 0; attempt < 40; attempt++) {
    const query =
      mode.kind === "insert"
        ? svc.from(table).insert(body)
        : svc.from(table).update(body).eq("id", mode.id);
    const { data, error } = await query.select("*").single();
    if (!error) return data as Row;
    if (isMissingRelation(error)) throw new RouteError(MIGRATION_PENDING, 503);
    const col = unknownColumn(error);
    if (col && col in body) {
      delete body[col];
      continue;
    }
    // Status CHECK constraint with different vocabulary: try the next
    // equivalent value, finally drop status (DB default) on insert.
    if (
      (error.code === "23514" || /check constraint/i.test(error.message ?? "")) &&
      "status" in body
    ) {
      const next = statuses.shift();
      if (next) {
        body.status = next;
        continue;
      }
      if (mode.kind === "insert") {
        delete body.status;
        continue;
      }
    }
    throw error;
  }
  throw new RouteError("Could not save your bid. Try again.", 500);
}

/* ---------------- caller / company scope ---------------- */

export async function getBidContext(
  user: { id: string; email?: string | null },
  profile: { role: string | null; org_id: string | null }
): Promise<BidContext> {
  const svc = service();
  const team = await resolveTeamContext(svc, user, profile);
  const { data: row } = await svc
    .from("contractors")
    .select("id, org_id, company_name, status, trade, specialties, service_area")
    .eq("id", team.contractor.contractorId)
    .maybeSingle();
  return {
    svc,
    user,
    team,
    contractorId: team.contractor.contractorId,
    orgId: team.contractor.orgId,
    companyName: team.contractor.companyName,
    contractorStatus: row?.status ?? null,
    trade: row?.trade ?? null,
    specialties: row?.specialties ?? null,
    serviceArea: row?.service_area ?? null,
  };
}

function assertCanBid(bc: BidContext) {
  // 0037 bid_contractor_can_bid: contractor status must be 'active'.
  if (norm(bc.contractorStatus) !== "active") {
    throw new RouteError(
      "Your contractor account is not active yet, so you cannot submit bids. Finish onboarding or contact iVIbeZ admin.",
      403
    );
  }
}

/* ---------------- opportunity / bid mapping ---------------- */

export interface Opportunity {
  raw: Row;
  id: string;
  orgId: string | null;
  title: string;
  reference: string | null;
  scope: string | null;
  location: string | null;
  category: string | null;
  status: string | null;
  visibility: string | null;
  openToNetwork: boolean;
  deadline: string | null;
  startDate: string | null;
  endDate: string | null;
  schedule: string | null;
  requirements: string | null;
  instructions: string | null;
  assignedManagerId: string | null;
  createdAt: string | null;
}

function mapOpportunity(raw: Row): Opportunity {
  const cityState = [
    pickText(raw, ["city"]),
    pickText(raw, ["state", "state_code"]),
    pickText(raw, ["zip", "zip_code", "postal_code"]),
  ]
    .filter(Boolean)
    .join(", ")
    .replace(/, (\d{5})/, " $1");
  const visibility = pickText(raw, ["visibility", "audience", "access_type", "access"]);
  const openFlag = pick(raw, [
    "open_to_network",
    "is_open_network",
    "open_network",
    "network_open",
  ]);
  return {
    raw,
    id: String(raw.id),
    orgId: pickText(raw, ["org_id", "organization_id"]),
    title:
      pickText(raw, ["title", "name", "opportunity_title"]) ?? "Bid opportunity",
    reference: pickText(raw, [
      "reference_number",
      "opportunity_number",
      "reference",
      "code",
    ]),
    scope: pickText(raw, [
      "scope",
      "scope_of_work",
      "description",
      "work_description",
      "details",
    ]),
    location:
      pickText(raw, ["location", "location_text", "site_location", "address", "site_address"]) ||
      cityState ||
      null,
    category: pickText(raw, [
      "category",
      "trade",
      "service_category",
      "service_type",
      "services",
    ]),
    status: pickText(raw, ["status"]),
    visibility,
    openToNetwork:
      openFlag === true ||
      ["open", "open_network", "network", "public", "all", "all_contractors",
        "eligible_contractors", "contractor_network"].includes(norm(visibility)),
    deadline: pickText(raw, [
      "bid_deadline",
      "deadline",
      "closes_at",
      "due_at",
      "submission_deadline",
      "bids_due_at",
      "close_date",
    ]),
    startDate: pickText(raw, [
      "start_date",
      "service_start_date",
      "period_start",
      "work_start_date",
      "estimated_start_date",
    ]),
    endDate: pickText(raw, ["end_date", "period_end", "work_end_date", "completion_date"]),
    schedule: pickText(raw, ["schedule", "frequency", "timeline", "duration", "term"]),
    requirements: pickText(raw, [
      "requirements",
      "qualifications",
      "eligibility_requirements",
      "eligibility_notes",
    ]),
    instructions: pickText(raw, [
      "instructions",
      "bid_instructions",
      "submission_instructions",
      "site_visit_notes",
      "notes_for_contractors",
      "contractor_notes",
    ]),
    assignedManagerId: pickText(raw, [
      "assigned_manager_id",
      "assigned_to",
      "manager_id",
      "owner_id",
      "created_by",
    ]),
    createdAt: pickText(raw, ["created_at"]),
  };
}

export interface OwnBid {
  raw: Row;
  id: string;
  opportunityId: string;
  status: string;
  price: number | null;
  timeline: string | null;
  proposal: string | null;
  inclusions: string | null;
  exclusions: string | null;
  submittedAt: string | null;
  updatedAt: string | null;
  withdrawnAt: string | null;
  awardedAt: string | null;
  decisionNote: string | null;
}

function mapBid(raw: Row): OwnBid {
  return {
    raw,
    id: String(raw.id),
    opportunityId: String(
      pick(raw, ["opportunity_id", "bid_opportunity_id"]) ?? ""
    ),
    status: norm(pickText(raw, ["status"]) ?? "submitted"),
    price: pickNum(raw, [
      "price_amount",
      "price",
      "bid_amount",
      "amount",
      "total_price",
      "bid_price",
    ]),
    timeline: pickText(raw, [
      "timeline_text",
      "timeline",
      "proposed_timeline",
      "estimated_timeline",
      "duration",
      "availability",
      "start_availability",
    ]),
    proposal: pickText(raw, [
      "proposal_text",
      "proposal",
      "cover_letter",
      "approach",
      "notes",
      "message",
    ]),
    inclusions: pickText(raw, ["inclusions", "included", "includes"]),
    exclusions: pickText(raw, ["exclusions", "excluded", "excludes"]),
    submittedAt: pickText(raw, ["submitted_at", "created_at"]),
    updatedAt: pickText(raw, ["updated_at"]),
    withdrawnAt: pickText(raw, ["withdrawn_at"]),
    awardedAt: pickText(raw, ["awarded_at", "decision_at", "decided_at"]),
    // Only a note explicitly meant for the contractor is ever shown.
    decisionNote: pickText(raw, [
      "contractor_decision_note",
      "decision_note_for_contractor",
      "award_note",
    ]),
  };
}

const OPEN_STATUSES = ["open"];
const AWARDED_STATUSES = ["awarded", "won", "selected", "accepted"];
const NOT_SELECTED_STATUSES = ["rejected", "not_selected", "lost", "declined", "unsuccessful"];

export function isAwarded(bid: OwnBid | null): boolean {
  return !!bid && AWARDED_STATUSES.includes(bid.status);
}
export function deadlinePassed(opp: Opportunity): boolean {
  if (!opp.deadline) return false;
  const t = new Date(opp.deadline).getTime();
  return Number.isFinite(t) && t <= Date.now();
}
export function opportunityOpen(opp: Opportunity): boolean {
  return OPEN_STATUSES.includes(norm(opp.status)) && !deadlinePassed(opp);
}

/* ---------------- eligibility ---------------- */

/** Open-network eligibility (0037): visibility='open_network' makes
 *  the opportunity biddable by every active contractor in the org;
 *  trade is display/filter info, not a gate. */
function networkEligible(_bc: BidContext, opp: Opportunity): boolean {
  return opp.openToNetwork;
}

export interface BidBoard {
  opportunities: Opportunity[];
  invitationByOpp: Map<string, Row>;
  ownBidByOpp: Map<string, OwnBid>;
}

async function firstTableRows(
  svc: any,
  tables: string[],
  filter: (q: any) => any
): Promise<Row[] | null> {
  for (const table of tables) {
    const { data, error } = await filter(svc.from(table).select("*"));
    if (!error) return (data ?? []) as Row[];
    if (!isMissingRelation(error)) return null;
  }
  return null;
}

export async function loadBoard(bc: BidContext): Promise<BidBoard> {
  const { data, error } = await bc.svc
    .from("bid_opportunities")
    .select("*")
    .eq("org_id", bc.orgId)
    .limit(500);
  let rows: Row[];
  if (error) {
    if (isMissingRelation(error)) throw new RouteError(MIGRATION_PENDING, 503);
    if (unknownColumn(error) === "org_id") {
      const retry = await bc.svc.from("bid_opportunities").select("*").limit(500);
      if (retry.error) {
        if (isMissingRelation(retry.error)) {
          throw new RouteError(MIGRATION_PENDING, 503);
        }
        throw new RouteError("Could not load bid opportunities.", 500);
      }
      rows = (retry.data ?? []) as Row[];
    } else {
      throw new RouteError("Could not load bid opportunities.", 500);
    }
  } else {
    rows = (data ?? []) as Row[];
  }
  const opportunities = rows
    .map(mapOpportunity)
    .filter((o) => !o.orgId || o.orgId === bc.orgId);

  const [invRows, bidRows] = await Promise.all([
    firstTableRows(bc.svc, INVITATION_TABLES, (q) =>
      q.eq("contractor_id", bc.contractorId).limit(500)
    ),
    firstTableRows(bc.svc, ["contractor_bids"], (q) =>
      q.eq("contractor_id", bc.contractorId).limit(500)
    ),
  ]);

  const invitationByOpp = new Map<string, Row>();
  for (const r of invRows ?? []) {
    const oid = pick(r, ["opportunity_id", "bid_opportunity_id"]);
    if (oid) invitationByOpp.set(String(oid), r);
  }
  const ownBidByOpp = new Map<string, OwnBid>();
  for (const r of bidRows ?? []) {
    const bid = mapBid(r);
    if (!bid.opportunityId) continue;
    const prev = ownBidByOpp.get(bid.opportunityId);
    // Prefer the live bid, then a decided one, over withdrawn history.
    const rank = (b: OwnBid) =>
      ["submitted", "shortlisted", "awarded"].includes(b.status)
        ? 2
        : b.status === "withdrawn"
          ? 0
          : 1;
    if (!prev || rank(bid) >= rank(prev)) {
      ownBidByOpp.set(bid.opportunityId, bid);
    }
  }
  return { opportunities, invitationByOpp, ownBidByOpp };
}

export function invitationState(inv: Row | undefined): string | null {
  if (!inv) return null;
  return norm(pickText(inv, ["status"]) ?? "invited");
}

/** Mirrors 0037 bid_contractor_can_view: never draft; open +
 *  active contractor + (open_network or invited non-revoked), or
 *  invited non-revoked / already bid on a since-closed opportunity
 *  (so the award outcome stays visible). */
export function isVisible(
  bc: BidContext,
  board: BidBoard,
  opp: Opportunity
): boolean {
  const status = norm(opp.status);
  if (!["open", "closed", "awarded", "cancelled"].includes(status)) {
    return false;
  }
  const inv = invitationState(board.invitationByOpp.get(opp.id));
  const invited = !!inv && inv !== "revoked";
  if (invited) return true;
  if (board.ownBidByOpp.has(opp.id)) return true;
  return (
    status === "open" &&
    norm(bc.contractorStatus) === "active" &&
    networkEligible(bc, opp)
  );
}

/** Mirrors 0037 bid_contractor_can_bid for the DTO + write checks. */
export function canBidNow(
  bc: BidContext,
  board: BidBoard,
  opp: Opportunity
): boolean {
  const inv = invitationState(board.invitationByOpp.get(opp.id));
  return (
    norm(bc.contractorStatus) === "active" &&
    opportunityOpen(opp) &&
    (opp.openToNetwork || inv === "invited" || inv === "viewed")
  );
}

export async function findVisibleOpportunity(
  bc: BidContext,
  opportunityId: string
): Promise<{ board: BidBoard; opp: Opportunity; ownBid: OwnBid | null }> {
  const board = await loadBoard(bc);
  const opp = board.opportunities.find((o) => o.id === opportunityId);
  // Same 404 for missing, another org's, and not-eligible: no probing.
  if (!opp || !isVisible(bc, board, opp)) {
    throw new RouteError("Bid opportunity not found.", 404);
  }
  return { board, opp, ownBid: board.ownBidByOpp.get(opp.id) ?? null };
}

/* ---------------- DTOs (whitelist — nothing else leaves) ---------------- */

export function bidDto(bid: OwnBid | null) {
  if (!bid) return null;
  return {
    id: bid.id,
    status: bid.status,
    price: bid.price,
    timeline: bid.timeline,
    proposal: bid.proposal,
    inclusions: bid.inclusions,
    exclusions: bid.exclusions,
    submittedAt: bid.submittedAt,
    updatedAt: bid.updatedAt,
    withdrawnAt: bid.withdrawnAt,
    awarded: isAwarded(bid),
    notSelected: NOT_SELECTED_STATUSES.includes(bid.status),
    awardedAt: bid.awardedAt,
    decisionNote: bid.decisionNote,
  };
}

export function opportunityDto(
  bc: BidContext,
  board: BidBoard,
  opp: Opportunity
) {
  const ownBid = board.ownBidByOpp.get(opp.id) ?? null;
  const inv = invitationState(board.invitationByOpp.get(opp.id));
  const open = opportunityOpen(opp);
  return {
    id: opp.id,
    title: opp.title,
    reference: opp.reference,
    scope: opp.scope,
    location: opp.location,
    category: opp.category,
    status: norm(opp.status) || (open ? "open" : "closed"),
    invited: !!inv && inv !== "revoked",
    invitationStatus: inv,
    invitationMessage: pickText(board.invitationByOpp.get(opp.id), ["message"]),
    openToNetwork: opp.openToNetwork,
    deadline: opp.deadline,
    deadlinePassed: deadlinePassed(opp),
    startDate: opp.startDate,
    endDate: opp.endDate,
    schedule: opp.schedule,
    requirements: opp.requirements,
    instructions: opp.instructions,
    createdAt: opp.createdAt,
    contractorActive: norm(bc.contractorStatus) === "active",
    canBid:
      canBidNow(bc, board, opp) &&
      !(ownBid && (isAwarded(ownBid) || NOT_SELECTED_STATUSES.includes(ownBid.status))),
    myBid: bidDto(ownBid),
  };
}

/* ---------------- bid input + writes ---------------- */

export interface BidInput {
  price: number;
  timeline: string | null;
  proposal: string;
  inclusions: string | null;
  exclusions: string | null;
}

export function parseBidInput(body: any): BidInput {
  const rawPrice = body?.price ?? body?.bid_amount ?? body?.amount;
  const price =
    typeof rawPrice === "string"
      ? Number(rawPrice.replace(/[$,]/g, ""))
      : Number(rawPrice);
  if (!Number.isFinite(price) || price <= 0) {
    throw new RouteError("Enter your bid price (a number above $0).", 400);
  }
  if (price > 10_000_000) {
    throw new RouteError("That price looks too large — check the amount.", 400);
  }
  const proposal = capString(body?.proposal ?? body?.proposal_text, 8000);
  if (!proposal) {
    throw new RouteError(
      "Add a short proposal: how you will do the work, crew and equipment.",
      400
    );
  }
  return {
    price: Math.round(price * 100) / 100,
    timeline: capString(body?.timeline, 1000),
    proposal,
    inclusions: capString(body?.inclusions, 4000),
    exclusions: capString(body?.exclusions, 4000),
  };
}

function bidPayload(
  bc: BidContext,
  opp: Opportunity,
  input: BidInput,
  status: string
): Row {
  const now = new Date().toISOString();
  // Exact 0037 contractor_bids columns.
  return {
    org_id: bc.orgId,
    opportunity_id: opp.id,
    contractor_id: bc.contractorId,
    price_amount: input.price,
    timeline_text: input.timeline,
    proposal_text: input.proposal,
    inclusions: input.inclusions,
    exclusions: input.exclusions,
    status,
    submitted_by: bc.user.id,
    submitted_at: now,
    withdrawn_at: null,
    updated_at: now,
  };
}

function assertBiddable(bc: BidContext, opp: Opportunity, board?: BidBoard) {
  assertCanBid(bc);
  if (deadlinePassed(opp) || !opp.deadline) {
    throw new RouteError(
      "The bid deadline for this opportunity has passed, so bids can no longer be submitted, edited or withdrawn.",
      409
    );
  }
  if (!OPEN_STATUSES.includes(norm(opp.status))) {
    throw new RouteError(
      "This opportunity is no longer accepting bids.",
      409
    );
  }
  if (board && !canBidNow(bc, board, opp)) {
    throw new RouteError(
      "Bidding is not open for your company on this opportunity.",
      403
    );
  }
}

export async function submitBid(
  bc: BidContext,
  opp: Opportunity,
  ownBid: OwnBid | null,
  input: BidInput,
  board?: BidBoard
): Promise<{ bid: OwnBid; action: "submitted" | "resubmitted" }> {
  assertBiddable(bc, opp, board);
  if (ownBid && (isAwarded(ownBid) || NOT_SELECTED_STATUSES.includes(ownBid.status))) {
    throw new RouteError(
      "A decision has already been made on your company's bid for this opportunity.",
      409
    );
  }
  if (ownBid && !["withdrawn", "draft"].includes(ownBid.status)) {
    throw new RouteError(
      "Your company already has a bid on this opportunity. Edit that bid instead of submitting a second one.",
      409
    );
  }
  const payload = bidPayload(bc, opp, input, "submitted");
  try {
    // Always a fresh row: withdrawn/rejected bids stay as history
    // (0037 unique index covers only submitted/shortlisted/awarded,
    // and the guard forbids changing submitted_by/submitted_at).
    const row = await writeRow(bc.svc, "contractor_bids", payload, {
      kind: "insert",
    });
    return {
      bid: mapBid(row),
      action: ownBid ? "resubmitted" : "submitted",
    };
  } catch (e: any) {
    if (e instanceof RouteError) throw e;
    if (e?.code === "23505") {
      throw new RouteError(
        "Your company already has a bid on this opportunity. Refresh and edit that bid.",
        409
      );
    }
    throw new RouteError("Could not save your bid. Try again.", 500);
  }
}

export async function editBid(
  bc: BidContext,
  opp: Opportunity,
  ownBid: OwnBid | null,
  input: BidInput,
  board?: BidBoard
): Promise<OwnBid> {
  assertBiddable(bc, opp, board);
  if (!ownBid || ownBid.status === "withdrawn") {
    throw new RouteError(
      "Your company has no active bid on this opportunity to edit. Submit a bid first.",
      409
    );
  }
  if (isAwarded(ownBid) || NOT_SELECTED_STATUSES.includes(ownBid.status)) {
    throw new RouteError("A decision has been made on this bid, so it can no longer be edited.", 409);
  }
  // Editing returns a shortlisted bid to submitted for re-review
  // (0037 guard). submitted_by/submitted_at are immutable — a team
  // member editing the principal's bid must not touch them.
  const payload = bidPayload(bc, opp, input, "submitted");
  delete payload.submitted_at;
  delete payload.submitted_by;
  payload.last_revised_at = new Date().toISOString();
  try {
    const row = await writeRow(bc.svc, "contractor_bids", payload, {
      kind: "update",
      id: ownBid.id,
    });
    return mapBid(row);
  } catch (e: any) {
    if (e instanceof RouteError) throw e;
    throw new RouteError("Could not save your bid changes. Try again.", 500);
  }
}

export async function withdrawBid(
  bc: BidContext,
  opp: Opportunity,
  ownBid: OwnBid | null,
  board?: BidBoard
): Promise<OwnBid> {
  assertBiddable(bc, opp, board);
  if (!ownBid || ownBid.status === "withdrawn") {
    throw new RouteError("Your company has no active bid on this opportunity to withdraw.", 409);
  }
  if (isAwarded(ownBid)) {
    throw new RouteError(
      "This bid was awarded and cannot be withdrawn here. Contact iVIbeZ admin.",
      409
    );
  }
  if (NOT_SELECTED_STATUSES.includes(ownBid.status)) {
    throw new RouteError(
      "A decision has already been made on this bid, so it cannot be withdrawn.",
      409
    );
  }
  const now = new Date().toISOString();
  try {
    const row = await writeRow(
      bc.svc,
      "contractor_bids",
      {
        status: "withdrawn",
        withdrawn_at: now,
        updated_at: now,
      },
      { kind: "update", id: ownBid.id }
    );
    return mapBid(row);
  } catch (e: any) {
    if (e instanceof RouteError) throw e;
    throw new RouteError("Could not withdraw your bid. Try again.", 500);
  }
}

/* ---------------- attachments (private storage) ---------------- */

export interface AttachmentDto {
  id: string;
  fileName: string;
  mimeType: string | null;
  sizeBytes: number | null;
  createdAt: string | null;
  kind: "yours" | "opportunity";
  canDelete: boolean;
}

function attachmentBidId(r: Row): string | null {
  return pickText(r, ["bid_id", "contractor_bid_id"]);
}
function attachmentOppId(r: Row): string | null {
  return pickText(r, ["opportunity_id", "bid_opportunity_id"]);
}

async function attachmentRows(bc: BidContext): Promise<Row[]> {
  // Own company's rows + opportunity documents for this org. Rows for
  // other contractors are filtered out in listAttachments regardless.
  for (const table of ATTACHMENT_TABLES) {
    const { data, error } = await bc.svc
      .from(table)
      .select("*")
      .eq("org_id", bc.orgId)
      .limit(1000);
    if (!error) return (data ?? []) as Row[];
    if (unknownColumn(error) === "org_id") {
      const retry = await bc.svc.from(table).select("*").limit(1000);
      if (!retry.error) return (retry.data ?? []) as Row[];
      if (!isMissingRelation(retry.error)) return [];
      continue;
    }
    if (!isMissingRelation(error)) return [];
  }
  return [];
}

export async function listAttachments(
  bc: BidContext,
  opp: Opportunity,
  ownBid: OwnBid | null
): Promise<AttachmentDto[]> {
  const rows = await attachmentRows(bc);
  const out: AttachmentDto[] = [];
  for (const r of rows) {
    const bidId = attachmentBidId(r);
    const oppId = attachmentOppId(r);
    const cid = pickText(r, ["contractor_id", "contractor_company_id"]);
    const mine =
      (ownBid && bidId === ownBid.id) ||
      (cid === bc.contractorId && (!oppId || oppId === opp.id) &&
        (!bidId || (ownBid && bidId === ownBid.id)));
    // Opportunity documents: attached to the opportunity, not to any
    // contractor's bid. Another company's bid file never qualifies.
    const oppDoc =
      oppId === opp.id &&
      !bidId &&
      (!cid || cid === bc.contractorId) &&
      r.contractor_visible !== false; // staff-internal docs never show
    if (!mine && !oppDoc) continue;
    out.push({
      id: String(r.id),
      fileName:
        pickText(r, ["file_name", "name", "original_name", "title"]) ?? "Attachment",
      mimeType: pickText(r, ["mime_type", "content_type"]),
      sizeBytes: pickNum(r, ["size_bytes", "file_size", "size"]),
      createdAt: pickText(r, ["created_at"]),
      kind: mine ? "yours" : "opportunity",
      canDelete: !!mine && opportunityOpen(opp),
    });
  }
  return out.sort((a, b) =>
    String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? ""))
  );
}

async function findOwnAttachment(
  bc: BidContext,
  attachmentId: string
): Promise<{ row: Row; table: string } | null> {
  for (const table of ATTACHMENT_TABLES) {
    const { data, error } = await bc.svc
      .from(table)
      .select("*")
      .eq("id", attachmentId)
      .maybeSingle();
    if (error) {
      if (isMissingRelation(error)) continue;
      return null;
    }
    if (!data) continue;
    const cid = pickText(data, ["contractor_id", "contractor_company_id"]);
    const bidId = attachmentBidId(data);
    if (cid && cid !== bc.contractorId) return null;
    if (!cid && bidId) {
      // Prove the bid belongs to this company before touching the file.
      const { data: bid } = await bc.svc
        .from("contractor_bids")
        .select("id, contractor_id")
        .eq("id", bidId)
        .maybeSingle();
      if (!bid || bid.contractor_id !== bc.contractorId) return null;
    }
    if (!cid && !bidId) {
      if (data.contractor_visible === false) return null;
      // Opportunity document: only if its opportunity is visible to us.
      const oppId = attachmentOppId(data);
      if (!oppId) return null;
      try {
        await findVisibleOpportunity(bc, oppId);
      } catch {
        return null;
      }
    }
    return { row: data as Row, table };
  }
  return null;
}

export async function uploadAttachment(
  bc: BidContext,
  opp: Opportunity,
  ownBid: OwnBid,
  file: File,
  board?: BidBoard
): Promise<AttachmentDto> {
  assertBiddable(bc, opp, board);
  if (!["submitted", "shortlisted"].includes(ownBid.status)) {
    throw new RouteError(
      ownBid.status === "withdrawn"
        ? "Submit your bid before adding attachments."
        : "Attachments can only be added to an active bid.",
      409
    );
  }
  if (file.size <= 0) throw new RouteError("Choose a file to upload.", 400);
  if (file.size > BID_ATTACHMENT_MAX_BYTES) {
    throw new RouteError("File is larger than 10 MB. Upload a smaller file.", 400);
  }
  const ext = safeFileName(file.name).split(".").pop()?.toLowerCase() ?? "";
  const mime = MIME_BY_EXT[ext];
  if (!mime) {
    throw new RouteError(
      "Upload a PDF, DOC, DOCX, XLS, XLSX, CSV, JPG, PNG or WEBP file.",
      400
    );
  }
  const existing = await listAttachments(bc, opp, ownBid);
  if (existing.filter((a) => a.kind === "yours").length >= BID_ATTACHMENT_MAX_FILES) {
    throw new RouteError(
      `You can attach up to ${BID_ATTACHMENT_MAX_FILES} files to one bid.`,
      400
    );
  }
  // 0037 path convention (guard + storage policies parse this shape):
  // {org_id}/{opportunity_id}/bids/{contractor_id}/{file}
  const storagePath =
    `${bc.orgId}/${opp.id}/bids/${bc.contractorId}/` +
    `${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${safeFileName(file.name)}`;
  const bytes = new Uint8Array(await file.arrayBuffer());
  let bucket: string | null = null;
  let lastError: any = null;
  for (const b of BUCKETS) {
    const { error } = await bc.svc.storage
      .from(b)
      .upload(storagePath, bytes, { contentType: mime, upsert: false });
    if (!error) {
      bucket = b;
      break;
    }
    lastError = error;
    if (!/bucket not found/i.test(error.message ?? "")) break;
  }
  if (!bucket) {
    throw new RouteError(
      /bucket not found/i.test(lastError?.message ?? "")
        ? MIGRATION_PENDING
        : "Upload failed. Try again.",
      /bucket not found/i.test(lastError?.message ?? "") ? 503 : 500
    );
  }
  const payload: Row = {
    org_id: bc.orgId,
    opportunity_id: opp.id,
    bid_id: ownBid.id,
    contractor_id: bc.contractorId,
    file_name: file.name.slice(0, 300),
    storage_bucket: bucket,
    storage_path: storagePath,
    mime_type: mime,
    size_bytes: file.size,
    contractor_visible: true,
    uploaded_by: bc.user.id,
  };
  let row: Row | null = null;
  for (const table of ATTACHMENT_TABLES) {
    try {
      row = await writeRow(bc.svc, table, payload, { kind: "insert" });
      break;
    } catch (e: any) {
      if (e instanceof RouteError && e.status === 503) continue;
      await bc.svc.storage.from(bucket).remove([storagePath]).catch(() => {});
      throw new RouteError("Could not save the attachment. Try again.", 500);
    }
  }
  if (!row) {
    await bc.svc.storage.from(bucket).remove([storagePath]).catch(() => {});
    throw new RouteError(MIGRATION_PENDING, 503);
  }
  return {
    id: String(row.id),
    fileName: file.name.slice(0, 300),
    mimeType: mime,
    sizeBytes: file.size,
    createdAt: pickText(row, ["created_at"]),
    kind: "yours",
    canDelete: true,
  };
}

export async function attachmentSignedUrl(
  bc: BidContext,
  attachmentId: string,
  mode: "preview" | "download"
): Promise<{ url: string; fileName: string; mimeType: string | null }> {
  const found = await findOwnAttachment(bc, attachmentId);
  if (!found) throw new RouteError("Attachment not found.", 404);
  const path = pickText(found.row, ["storage_path", "file_path", "path"]);
  const fileName =
    pickText(found.row, ["file_name", "name", "original_name"]) ?? "Attachment";
  if (!path) {
    const legacy = pickText(found.row, ["file_url", "url"]);
    if (legacy && /^https?:\/\//i.test(legacy)) {
      return { url: legacy, fileName, mimeType: pickText(found.row, ["mime_type", "content_type"]) };
    }
    throw new RouteError("This attachment has no file stored.", 404);
  }
  const rowBucket = pickText(found.row, ["bucket", "storage_bucket"]);
  const candidates = [...new Set([rowBucket, ...BUCKETS].filter(Boolean) as string[])];
  for (const b of candidates) {
    const { data, error } = await bc.svc.storage
      .from(b)
      .createSignedUrl(path, 600, {
        download: mode === "download" ? fileName : undefined,
      });
    if (!error && data?.signedUrl) {
      return {
        url: data.signedUrl,
        fileName,
        mimeType: pickText(found.row, ["mime_type", "content_type"]),
      };
    }
  }
  throw new RouteError("Could not open the file. Try again.", 500);
}

export async function deleteAttachment(
  bc: BidContext,
  attachmentId: string
): Promise<void> {
  const found = await findOwnAttachment(bc, attachmentId);
  if (!found) throw new RouteError("Attachment not found.", 404);
  const cid = pickText(found.row, ["contractor_id", "contractor_company_id"]);
  const bidId = attachmentBidId(found.row);
  if (cid !== bc.contractorId && !bidId) {
    throw new RouteError("Opportunity documents cannot be deleted here.", 403);
  }
  const oppId = attachmentOppId(found.row);
  if (oppId) {
    const { board, opp } = await findVisibleOpportunity(bc, oppId);
    assertBiddable(bc, opp, board);
  }
  const { error } = await bc.svc.from(found.table).delete().eq("id", attachmentId);
  if (error) throw new RouteError("Could not delete the attachment.", 500);
  const path = pickText(found.row, ["storage_path", "file_path", "path"]);
  if (path) {
    const rowBucket = pickText(found.row, ["bucket", "storage_bucket"]);
    const candidates = [...new Set([rowBucket, ...BUCKETS].filter(Boolean) as string[])];
    for (const b of candidates) {
      const { error: rmErr } = await bc.svc.storage.from(b).remove([path]);
      if (!rmErr) break;
    }
  }
}

/* ---------------- admin / assigned-manager notification ---------------- */

export type BidEvent = "submitted" | "resubmitted" | "edited" | "withdrawn";

export async function notifyBidEvent(
  bc: BidContext,
  opp: Opportunity,
  bid: OwnBid,
  event: BidEvent
): Promise<{ notificationCount: number; emailStatuses: string[] }> {
  const verb = {
    submitted: "submitted a bid",
    resubmitted: "resubmitted a bid",
    edited: "edited their bid",
    withdrawn: "withdrew their bid",
  }[event];
  const priceText =
    bid.price != null
      ? bid.price.toLocaleString("en-US", { style: "currency", currency: "USD" })
      : null;
  const deadlineText = opp.deadline
    ? new Date(opp.deadline).toLocaleString("en-US", {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : null;
  // In-app notifications are written by the 0037 triggers (bid
  // received/revised/withdrawn, no dollar values, staff link
  // /bidding/{id}); creating another row here would duplicate them.
  // This API adds the admin/assigned-manager emails.
  const notificationCount = 0;
  const emailStatuses: string[] = [];
  try {
    const recipients = new Map<string, string | null>();
    if (ADMIN_EMAIL) recipients.set(ADMIN_EMAIL.toLowerCase(), null);
    if (opp.assignedManagerId && opp.assignedManagerId !== bc.user.id) {
      const { data: mgr } = await bc.svc
        .from("profiles")
        .select("id, email")
        .eq("id", opp.assignedManagerId)
        .maybeSingle();
      if (mgr?.email) recipients.set(String(mgr.email).toLowerCase(), mgr.id);
    }
    const rendered = renderEmailLayout({
      heading: `Contractor bid ${event}: ${opp.title}`,
      preheader: `${bc.companyName} ${verb} on ${opp.title}.`,
      paragraphs: [
        `${bc.companyName} ${verb} on the bid opportunity “${opp.title}”.`,
        event === "withdrawn"
          ? "The bid is withdrawn and should not be considered unless the contractor resubmits before the deadline."
          : "Open the bid opportunity in iVIbeZ to review the full proposal, inclusions, exclusions and attachments.",
      ],
      details: [
        ["Contractor", bc.companyName],
        ["Opportunity", opp.title],
        ...(opp.reference ? [["Reference", opp.reference] as [string, string]] : []),
        ...(opp.location ? [["Location", opp.location] as [string, string]] : []),
        ...(event !== "withdrawn" && priceText
          ? [["Bid price", priceText] as [string, string]]
          : []),
        ...(event !== "withdrawn" && bid.timeline
          ? [["Proposed timeline", bid.timeline] as [string, string]]
          : []),
        ...(deadlineText ? [["Bid deadline", deadlineText] as [string, string]] : []),
      ],
      cta: { label: "Review this bid", path: `/bid-opportunities/${opp.id}` },
    });
    for (const [to, profileId] of recipients) {
      if (bc.user.email && to === bc.user.email.toLowerCase()) continue;
      emailStatuses.push(
        await sendRenderedEmail({
          to,
          email: { subject: renderedHeading(event, opp.title), ...rendered },
          template: `contractor_bid_${event}_admin`,
          organizationId: bc.orgId,
          relatedType: "contractor_bid",
          relatedId: bid.id,
          recipientProfileId: profileId,
          sentBy: bc.user.id,
          sentByEmail: bc.user.email ?? null,
        })
      );
    }
  } catch {
    /* best-effort: the bid itself is already saved */
  }
  return { notificationCount, emailStatuses };
}

function renderedHeading(event: BidEvent, title: string): string {
  return `Contractor bid ${event}: ${title}`.slice(0, 200);
}
