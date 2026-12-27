// lib/security/validate.ts — shared input validation helpers (server + client safe, no secrets).
export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(v: unknown): boolean {
  return typeof v === "string" && UUID_RE.test(v.trim());
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export function isEmail(v: unknown): boolean {
  return typeof v === "string" && v.length <= 254 && EMAIL_RE.test(v.trim());
}

/** Return trimmed string capped at max, or null if not a non-empty string / over cap. */
export function cleanString(v: unknown, max = 500): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s || s.length > max) return null;
  return s;
}

/** Like cleanString but truncates instead of rejecting (for free-text fields). */
export function capString(v: unknown, max = 5000): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s ? s.slice(0, max) : null;
}

export function escapeHtml(v: unknown): string {
  return String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Escape PostgREST ilike/or filter metacharacters in user input. */
export function escapeFilterValue(v: string): string {
  return v.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

const ALLOWED_UPLOAD_EXT = new Set([
  "pdf", "png", "jpg", "jpeg", "gif", "webp", "txt", "csv",
  "doc", "docx", "xls", "xlsx", "ppt", "pptx",
]);
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const MAX_UPLOAD_FILES = 10;

/** Strip path separators / traversal from an uploaded file name. */
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "file";
  return base.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "").slice(0, 120) || "file";
}

export function isAllowedUpload(file: File): boolean {
  if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) return false;
  const ext = safeFileName(file.name).split(".").pop()?.toLowerCase() ?? "";
  return ALLOWED_UPLOAD_EXT.has(ext);
}
