// lib/security/safe-redirect.ts
// Single validator for every user-supplied redirect target
// (returnTo / next / landing). Same-origin relative paths ONLY.
//
// The previous per-file checks (`startsWith("/") && !startsWith("//")`)
// were bypassable: "/\evil.example" is normalised by browsers to
// "//evil.example" (protocol-relative, off-site), and encoded forms
// ("/%2f%2fevil.example", "/%5cevil.example") can be decoded by a
// router hop into the same thing. Whitespace/control characters can
// also be stripped by browsers before scheme parsing.
//
// Rules: must be a string, <=1000 chars, start with exactly one "/",
// contain no backslash, no whitespace/control chars, and no encoded
// slash/backslash anywhere. Anything else -> null (caller falls back
// to its own default landing page).

const MAX_LENGTH = 1000;

export function safeRelativePath(
  value: unknown,
  opts?: { blockedPrefixes?: string[] }
): string | null {
  if (typeof value !== "string") return null;
  if (!value || value.length > MAX_LENGTH) return null;
  // No leading/trailing whitespace tricks, no spaces or control chars.
  if (value !== value.trim() || /[\s\u0000-\u001f\u007f]/.test(value)) return null;
  // Exactly one leading slash: rejects "//host", "https://host",
  // "javascript:...", and bare relative paths.
  if (!value.startsWith("/") || value.startsWith("//")) return null;
  // Backslash anywhere: browsers treat "\" as "/" in URLs, so
  // "/\host" and "/path\..\host" must never pass.
  if (value.includes("\\")) return null;
  // Encoded slash/backslash can be decoded downstream into "//host"
  // (including double-encoded %252f / %255c if a hop decodes twice).
  if (/%2f|%5c|%252f|%255c/i.test(value)) return null;
  // Defence in depth: after one decode pass it must still be a
  // single-slash relative path (catches double-encoding games where
  // the decoded form is what a later hop navigates to).
  try {
    const decoded = decodeURIComponent(value);
    if (!decoded.startsWith("/") || decoded.startsWith("//") || decoded.includes("\\")) {
      return null;
    }
  } catch {
    return null; // malformed percent-encoding
  }
  for (const prefix of opts?.blockedPrefixes ?? []) {
    if (value === prefix || value.startsWith(prefix + "?") || value.startsWith(prefix + "/")) {
      return null;
    }
  }
  return value;
}

/** safeRelativePath with a fallback landing page. */
export function safeRelativePathOr(value: unknown, fallback: string): string {
  return safeRelativePath(value) ?? fallback;
}
