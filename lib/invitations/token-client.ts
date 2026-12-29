// lib/invitations/token-client.ts — browser counterpart of
// lib/invitations/token.ts (which imports node:crypto and must stay
// server-only). Client pages that insert invitations directly
// (Team, Contractor applications) hash the raw token with WebCrypto
// so only invitations.token_hash is stored (M7); callers fall back to
// the plaintext token column when token_hash does not exist yet
// (pre-0015), matching the server routes.

/** SHA-256 hex digest of a raw invitation token (WebCrypto). */
export async function hashInvitationTokenClient(
  token: string
): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token)
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** New raw invitation token (64 hex chars). Only its hash is stored. */
export function generateInvitationTokenClient(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** True when an error means invitations.token_hash is missing (pre-0015). */
export function isMissingTokenHashColumnClient(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { code?: string; message?: string; details?: string };
  const text = `${e.message ?? ""} ${e.details ?? ""}`;
  return (
    (e.code === "PGRST204" || e.code === "42703") &&
    text.includes("token_hash")
  );
}
