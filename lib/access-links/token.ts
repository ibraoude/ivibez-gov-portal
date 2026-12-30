// lib/access-links/token.ts — server-only signed-link tokens for client
// access without an account (migration 0020). Same pattern as
// lib/invoices/token.ts: the raw token (32 random bytes, hex) exists
// only in the emailed URL (/access/<token>); the database stores only
// its SHA-256 hex digest in client_access_links (service-role only, no
// RLS policies), plus expiry/revocation. One live link per
// (resource_type, resource_id, recipient_email) — issuing a new token
// rotates the row and kills the previous link for that recipient.
//
// CONTRACTOR ISOLATION (0037): these are CLIENT capability links
// (request/contract/proposal/client document/quote — they expose
// client prices, invoices and approve/decline actions). A link is
// never issued to, and never resolves for, a contractor email: a
// contractor uses the contractor portal for their own work only.
import crypto from "node:crypto";
import { siteBaseUrl } from "@/lib/email/templates";
import { isEmail, isUuid } from "@/lib/security/validate";
import { emailIsContractor } from "@/lib/contractors/isolation";

export const ACCESS_RESOURCE_TYPES = [
  "service_request",
  "contract",
  "proposal",
  "client_document",
  // 0032: client quote — its signed link lands on /quote/<token>
  // (app/quote/[token]), not /access/<token>; callers build that URL.
  "quote",
] as const;

export type AccessResourceType = (typeof ACCESS_RESOURCE_TYPES)[number];

export interface AccessLinkRow {
  id: string;
  org_id: string | null;
  resource_type: AccessResourceType;
  resource_id: string;
  recipient_email: string;
  token_hash: string;
  expires_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export function hashAccessToken(token: string): string {
  return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

export function generateAccessToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

/**
 * Link lifetime in days: explicit `days` wins, else
 * ACCESS_TOKEN_TTL_DAYS, else 30. Always clamped to 1–180.
 */
export function accessTokenTtlDays(days?: number | null): number {
  const n =
    days != null && Number.isFinite(days)
      ? days
      : Number(process.env.ACCESS_TOKEN_TTL_DAYS);
  if (!Number.isFinite(n) || n <= 0) return 30;
  return Math.min(180, Math.max(1, Math.floor(n)));
}

/** Public access-page URL carrying the raw token. */
export function accessLinkUrl(rawToken: string): string {
  return `${siteBaseUrl()}/access/${rawToken}`;
}

export interface IssueAccessLinkParams {
  orgId?: string | null;
  resourceType: AccessResourceType;
  resourceId: string;
  email: string;
  createdBy?: string | null;
  days?: number | null;
}

/**
 * Issue (rotate) the signed link for one resource + recipient. Returns
 * the raw token — hand it to the email/URL and never store or log it.
 * `svc` must be the service-role client (client_access_links has no
 * anon/authenticated access). recipient_email is stored lowercased so
 * the unique triple is case-insensitive. Throws on invalid input or a
 * database error (e.g. migration 0020 not run yet).
 */
export async function issueAccessLink(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  svc: any,
  params: IssueAccessLinkParams
): Promise<{ rawToken: string; expiresAt: string; url: string }> {
  const { orgId, resourceType, resourceId, createdBy, days } = params;
  const email = typeof params.email === "string" ? params.email.trim().toLowerCase() : "";
  if (!ACCESS_RESOURCE_TYPES.includes(resourceType)) {
    throw new Error(`access link issue failed: unknown resourceType ${String(resourceType)}`);
  }
  if (!isUuid(resourceId)) {
    throw new Error("access link issue failed: resourceId must be a uuid");
  }
  if (!isEmail(email)) {
    throw new Error("access link issue failed: recipient email is invalid");
  }
  if (orgId != null && !isUuid(orgId)) {
    throw new Error("access link issue failed: orgId must be a uuid or null");
  }
  if (createdBy != null && !isUuid(createdBy)) {
    throw new Error("access link issue failed: createdBy must be a uuid or null");
  }
  if (await emailIsContractor(svc, email)) {
    throw new Error(
      "access link issue failed: recipient is a contractor — client links are never sent to contractor logins (contractor isolation)"
    );
  }

  const rawToken = generateAccessToken();
  const expiresAt = new Date(
    Date.now() + accessTokenTtlDays(days) * 24 * 60 * 60 * 1000
  ).toISOString();
  const { error } = await svc.from("client_access_links").upsert(
    {
      org_id: orgId ?? null,
      resource_type: resourceType,
      resource_id: resourceId,
      recipient_email: email,
      token_hash: hashAccessToken(rawToken),
      expires_at: expiresAt,
      revoked_at: null,
      last_used_at: null,
      created_by: createdBy ?? null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "resource_type,resource_id,recipient_email" }
  );
  if (error) throw new Error(`access link issue failed: ${error.message}`);
  return { rawToken, expiresAt, url: accessLinkUrl(rawToken) };
}

export type ResolveAccessLinkResult =
  | { ok: true; link: AccessLinkRow }
  | { ok: false; reason: "invalid" | "expired" | "revoked" };

const LINK_COLUMNS =
  "id,org_id,resource_type,resource_id,recipient_email,token_hash," +
  "expires_at,revoked_at,last_used_at,created_by,created_at,updated_at";

/**
 * Resolve a raw token to its link row. The hash lookup is the auth;
 * the stored digest is additionally compared timing-safely. Expired
 * (including a missing/unparseable expires_at) and revoked links fail
 * closed. Touches last_used_at on success (best-effort). The reason is
 * for server logs/status mapping only — routes answer with one generic
 * message per status so the token cannot be oracled.
 */
export async function resolveAccessLink(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  svc: any,
  rawToken: string | null | undefined
): Promise<ResolveAccessLinkResult> {
  if (!rawToken || !/^[a-f0-9]{64}$/i.test(rawToken)) {
    return { ok: false, reason: "invalid" };
  }
  const { data: link, error } = await svc
    .from("client_access_links")
    .select(LINK_COLUMNS)
    .eq("token_hash", hashAccessToken(rawToken))
    .maybeSingle();
  if (error || !link) return { ok: false, reason: "invalid" };

  const expected = Buffer.from(String(link.token_hash ?? ""), "hex");
  const actual = Buffer.from(hashAccessToken(rawToken), "hex");
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    return { ok: false, reason: "invalid" };
  }
  if (link.revoked_at) return { ok: false, reason: "revoked" };
  // Contractor isolation: a link issued before the recipient became
  // (or was recognised as) a contractor stops resolving.
  if (await emailIsContractor(svc, link.recipient_email)) {
    return { ok: false, reason: "revoked" };
  }
  const expiresMs = new Date(link.expires_at).getTime();
  if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
    return { ok: false, reason: "expired" };
  }
  // Best-effort usage stamp; never fail the request over it.
  await svc
    .from("client_access_links")
    .update({ last_used_at: new Date().toISOString() })
    .eq("id", link.id)
    .then(() => undefined, () => undefined);
  return { ok: true, link: link as AccessLinkRow };
}
