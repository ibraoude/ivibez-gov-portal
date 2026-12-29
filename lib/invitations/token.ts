// lib/invitations/token.ts — server-only invitation token hashing (M7).
//
// Invitation links carry a random raw token; the database stores only
// its SHA-256 hex digest in invitations.token_hash (migration 0015) and
// invitations.token is left null, so a database leak does not hand out
// usable invite links. Legacy rows created before 0015 may still hold a
// plaintext token — lookups try the hash first, then the plaintext
// column, and every write path (create/resend/revoke/accept) clears or
// rotates both columns. If token_hash does not exist yet (pre-0015),
// writes fall back to the old plaintext column so invites keep working
// until the migration is run; once 0015 lands the same code stores
// hashes with no further change.
import crypto from "node:crypto";

/** SHA-256 hex digest of a raw invitation token. */
export function hashInvitationToken(token: string): string {
  return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

/** New raw invitation token (64 hex chars). Only its hash is stored. */
export function generateInvitationToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

/**
 * True when a PostgREST/Postgres error means invitations.token_hash
 * does not exist yet (migration 0015 not run in this project):
 * PGRST204 = column not in schema cache (insert/update),
 * 42703 = undefined column (select).
 */
export function isMissingTokenHashColumn(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { code?: string; message?: string; details?: string };
  const text = `${e.message ?? ""} ${e.details ?? ""}`;
  return (
    (e.code === "PGRST204" || e.code === "42703") &&
    text.includes("token_hash")
  );
}

export type InvitationLookup = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: any | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  error: any | null;
  matchedBy: "token_hash" | "token" | null;
};

/**
 * Find an invitation by raw token: token_hash = sha256(token) first,
 * then legacy plaintext token = token. `columns` is the select list
 * WITHOUT token/token_hash; both are appended so callers can restore
 * the exact stored values if a claim has to be rolled back. Pre-0015
 * (no token_hash column) the hash query is skipped after its error and
 * only the plaintext lookup runs.
 */
export async function lookupInvitationByToken(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  token: string,
  columns: string
): Promise<InvitationLookup> {
  const hashed = await supabase
    .from("invitations")
    .select(`${columns}, token, token_hash`)
    .eq("token_hash", hashInvitationToken(token))
    .limit(1)
    .maybeSingle();

  if (!hashed.error && hashed.data) {
    return { data: hashed.data, error: null, matchedBy: "token_hash" };
  }
  if (hashed.error && !isMissingTokenHashColumn(hashed.error)) {
    return { data: null, error: hashed.error, matchedBy: null };
  }

  // Legacy plaintext row (or pre-0015 project). When token_hash exists
  // it is selected too so rollback restores both columns faithfully.
  const select = hashed.error ? `${columns}, token` : `${columns}, token, token_hash`;
  const plain = await supabase
    .from("invitations")
    .select(select)
    .eq("token", token)
    .limit(1)
    .maybeSingle();

  if (plain.error) return { data: null, error: plain.error, matchedBy: null };
  return {
    data: plain.data
      ? { token_hash: null, ...plain.data }
      : null,
    error: null,
    matchedBy: plain.data ? "token" : null,
  };
}

/**
 * Insert an invitation storing only the token hash (token = null).
 * Pre-0015 fallback: retry once with the plaintext token column.
 * `row` must not contain token/token_hash.
 */
export async function insertInvitationWithHashedToken(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  row: Record<string, any>,
  token: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<{ data: any | null; error: any | null }> {
  const hashed = await supabase
    .from("invitations")
    .insert({ ...row, token: null, token_hash: hashInvitationToken(token) })
    .select()
    .single();
  if (!hashed.error || !isMissingTokenHashColumn(hashed.error)) {
    return { data: hashed.data ?? null, error: hashed.error ?? null };
  }
  const plain = await supabase
    .from("invitations")
    .insert({ ...row, token })
    .select()
    .single();
  return { data: plain.data ?? null, error: plain.error ?? null };
}

/**
 * Update an invitation and set/clear its token columns in one write:
 * token = raw string rotates to that token (hash stored, plaintext
 * nulled); token = null clears both columns (revoke). Pre-0015
 * fallback retries with only the plaintext column. `patch` must not
 * contain token/token_hash. Optionally scope to an org.
 */
export async function updateInvitationToken(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  id: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  patch: Record<string, any>,
  token: string | null,
  options?: { orgId?: string | null }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<{ error: any | null }> {
  const run = async (fields: Record<string, unknown>) => {
    let query = supabase.from("invitations").update(fields).eq("id", id);
    if (options?.orgId) query = query.eq("org_id", options.orgId);
    return query;
  };

  const hashed = await run({
    ...patch,
    token: null,
    token_hash: token ? hashInvitationToken(token) : null,
  });
  if (!hashed.error || !isMissingTokenHashColumn(hashed.error)) {
    return { error: hashed.error ?? null };
  }
  const plain = await run({ ...patch, token });
  return { error: plain.error ?? null };
}
