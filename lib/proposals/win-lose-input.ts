// lib/proposals/win-lose-input.ts — shared validation for
// POST /api/proposals/[id]/win and /lose (migration 0033).
// The DB RPCs (convert_proposal_win / record_proposal_loss) are the
// authority for authorization, idempotency and persistence; this
// module only rejects malformed input early with a clear 400 and
// builds the jsonb payload containing ONLY fields the caller sent
// (omitted fields fall back to stored proposal values in the RPC,
// which is what makes a bare retry safe).
import { RouteError } from "@/lib/security/secure-route";
import { isUuid, isEmail } from "@/lib/security/validate";

export const DELIVERY_MODELS = [
  "self_performed",
  "subcontracted",
  "mixed",
] as const;
export const INVOICING_FREQUENCIES = [
  "monthly",
  "quarterly",
  "semiannual",
  "annual",
  "milestone",
  "other",
] as const;
export const ENTITY_TYPES = [
  "federal", "state", "county", "city", "school",
  "public_authority", "military", "commercial", "individual", "other",
] as const;
export const LOST_REASON_CATEGORIES = [
  "price", "technical", "past_performance", "staffing",
  "compliance", "incumbent", "cancelled", "other",
] as const;

type Body = Record<string, unknown>;

function bad(message: string): never {
  throw new RouteError(message, 400);
}

/** Optional trimmed string; undefined = not sent, null = clear/blank. */
function optString(
  body: Body, key: string, max: number, out: Body
): void {
  if (!(key in body) || body[key] === undefined) return;
  const v = body[key];
  if (v === null || (typeof v === "string" && v.trim() === "")) return;
  if (typeof v !== "string") bad(`${key} must be a string`);
  const s = v.trim();
  if (s.length > max) bad(`${key} is too long (max ${max})`);
  out[key] = s;
}

function optEmail(body: Body, key: string, out: Body): void {
  if (!(key in body) || body[key] === undefined) return;
  const v = body[key];
  if (v === null || (typeof v === "string" && v.trim() === "")) return;
  if (typeof v !== "string" || !isEmail(v.trim())) {
    bad(`${key} must be a valid email address`);
  }
  out[key] = (v as string).trim().toLowerCase();
}

function optUuid(body: Body, key: string, out: Body): void {
  if (!(key in body) || body[key] === undefined) return;
  const v = body[key];
  if (v === null || (typeof v === "string" && v.trim() === "")) return;
  if (!isUuid(v)) bad(`${key} must be a UUID`);
  out[key] = (v as string).trim();
}

/** Optional non-negative money amount (number or numeric string). */
function optAmount(body: Body, key: string, out: Body): void {
  if (!(key in body) || body[key] === undefined) return;
  const v = body[key];
  if (v === null || (typeof v === "string" && v.trim() === "")) return;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[$,]/g, ""));
  if (!Number.isFinite(n) || n < 0 || n > 999_999_999_999) {
    bad(`${key} must be a non-negative amount`);
  }
  out[key] = Math.round(n * 100) / 100;
}

/** Optional YYYY-MM-DD date (real calendar date). */
function optDate(body: Body, key: string, out: Body): void {
  if (!(key in body) || body[key] === undefined) return;
  const v = body[key];
  if (v === null || (typeof v === "string" && v.trim() === "")) return;
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v.trim())) {
    bad(`${key} must be a date (YYYY-MM-DD)`);
  }
  const s = (v as string).trim();
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) {
    bad(`${key} is not a real calendar date`);
  }
  out[key] = s;
}

function optEnum(
  body: Body, key: string, allowed: readonly string[], out: Body
): void {
  if (!(key in body) || body[key] === undefined) return;
  const v = body[key];
  if (v === null || (typeof v === "string" && v.trim() === "")) return;
  const s = String(v).trim().toLowerCase();
  if (!allowed.includes(s)) {
    bad(`${key} must be one of: ${allowed.join(", ")}`);
  }
  out[key] = s;
}

function optUuidArray(body: Body, key: string, max: number, out: Body): void {
  if (!(key in body) || body[key] === undefined) return;
  const v = body[key];
  if (v === null) return;
  if (!Array.isArray(v)) bad(`${key} must be an array of UUIDs`);
  if (v.length > max) bad(`${key} has too many entries (max ${max})`);
  for (const item of v) {
    if (!isUuid(item)) bad(`${key} must contain only UUIDs`);
  }
  out[key] = [...new Set(v as string[])];
}

/** Optional array of seed items {title, description?, due_date?, ...}. */
function optSeedItems(body: Body, key: string, out: Body): void {
  if (!(key in body) || body[key] === undefined) return;
  const v = body[key];
  if (v === null) return;
  if (!Array.isArray(v)) bad(`${key} must be an array`);
  if (v.length > 50) bad(`${key} has too many entries (max 50)`);
  const items: Body[] = [];
  for (const raw of v) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      bad(`${key} entries must be objects`);
    }
    const item: Body = {};
    const src = raw as Body;
    optString(src, "title", 300, item);
    if (!item.title) bad(`${key} entries need a title`);
    optString(src, "description", 2000, item);
    optString(src, "category", 50, item);
    optString(src, "obligation_type", 50, item);
    optString(src, "frequency", 50, item);
    optDate(src, "due_date", item);
    for (const flag of ["client_visible", "contractor_visible"]) {
      if (flag in src && src[flag] !== undefined) {
        if (typeof src[flag] !== "boolean") bad(`${flag} must be a boolean`);
        item[flag] = src[flag];
      }
    }
    items.push(item);
  }
  out[key] = items;
}

export function buildAwardPayload(body: Body): Body {
  const out: Body = {};
  optString(body, "award_number", 200, out);
  optDate(body, "award_date", out);
  optAmount(body, "award_amount", out);
  optAmount(body, "base_period_amount", out);
  optAmount(body, "options_amount", out);
  if ("option_years" in body && body.option_years != null
      && body.option_years !== "") {
    const n = Number(body.option_years);
    if (!Number.isInteger(n) || n < 0 || n > 30) {
      bad("option_years must be an integer between 0 and 30");
    }
    out.option_years = n;
  }
  optDate(body, "period_start", out);
  optDate(body, "period_end", out);
  if (out.period_start && out.period_end
      && String(out.period_end) < String(out.period_start)) {
    bad("period_end must be on or after period_start");
  }
  optString(body, "contracting_officer_name", 300, out);
  optEmail(body, "contracting_officer_email", out);
  optString(body, "contracting_officer_phone", 50, out);
  optString(body, "client_contact_name", 300, out);
  optEmail(body, "client_contact_email", out);
  optString(body, "client_contact_phone", 50, out);
  optString(body, "place_of_performance", 500, out);
  if (!out.place_of_performance) optString(body, "location", 500, out);
  optString(body, "payment_terms", 1000, out);
  optString(body, "invoicing_terms", 1000, out);
  optEnum(body, "invoicing_frequency", INVOICING_FREQUENCIES, out);
  optString(body, "compliance_notes", 5000, out);
  optEnum(body, "delivery_model", DELIVERY_MODELS, out);
  optEnum(body, "entity_type", ENTITY_TYPES, out);
  optString(body, "description", 10000, out);
  optString(body, "scope", 10000, out);
  optUuid(body, "crm_contact_id", out);
  optUuid(body, "quote_id", out);
  optUuid(body, "contractor_id", out);
  optUuid(body, "crew_lead_employee_id", out);
  optUuidArray(body, "crew_employee_ids", 100, out);
  optSeedItems(body, "kickoff_items", out);
  optSeedItems(body, "compliance_obligations", out);
  optSeedItems(body, "milestones", out);
  return out;
}

export function buildLossPayload(body: Body): Body {
  const out: Body = {};
  optEnum(body, "lost_reason_category", LOST_REASON_CATEGORIES, out);
  optString(body, "lost_reason_detail", 5000, out);
  optString(body, "competitor_name", 300, out);
  if (!out.competitor_name) optString(body, "winner_name", 300, out);
  optAmount(body, "winning_price", out);
  optAmount(body, "our_price", out);
  optDate(body, "debrief_requested_at", out);
  optDate(body, "debrief_received_at", out);
  if (out.debrief_requested_at && out.debrief_received_at
      && String(out.debrief_received_at)
         < String(out.debrief_requested_at)) {
    bad("debrief_received_at must be on or after debrief_requested_at");
  }
  optString(body, "debrief_notes", 10000, out);
  optString(body, "lessons_learned", 10000, out);
  optDate(body, "follow_up_date", out);
  optUuid(body, "follow_up_owner_id", out);
  optDate(body, "recompete_date", out);
  optUuid(body, "crm_contact_id", out);
  optString(body, "client_contact_name", 300, out);
  optEmail(body, "client_contact_email", out);
  optString(body, "client_contact_phone", 50, out);
  return out;
}

/**
 * Map a PostgREST RPC error to a RouteError. RPC messages are ours
 * (migration 0033) and safe to surface for known SQLSTATEs; anything
 * else becomes a generic 500 so internals never leak.
 */
export function rpcError(error: { code?: string; message?: string }): never {
  const code = error?.code ?? "";
  const message = error?.message ?? "";
  if (code === "42501") throw new RouteError(message || "Not permitted", 403);
  if (code === "P0002") throw new RouteError(message || "Not found", 404);
  if (["23514", "23503", "22P02", "23505"].includes(code)) {
    throw new RouteError(message || "Invalid request", 400);
  }
  // Migration not run yet: function/table missing.
  if (code === "42883" || code === "42P01" || code === "PGRST202") {
    throw new RouteError(
      "Proposal win/lose flow is not installed yet (run migration 0033).",
      503
    );
  }
  throw new RouteError("Request failed", 500);
}
