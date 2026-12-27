// lib/security/safe-logger.ts — log without leaking secrets (recursive).
const SENSITIVE_KEY = /(service_role|secret|password|api[_-]?key|token|authorization|cookie)/i;
// JWT-shaped strings and bearer tokens anywhere in a value.
const JWT_RE = /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g;

function sanitize(value: any, depth = 0): any {
  if (typeof value === "string") return value.replace(JWT_RE, "[REDACTED_JWT]");
  if (!value || typeof value !== "object" || depth > 4) return value;
  if (Array.isArray(value)) return value.map((v) => sanitize(v, depth + 1));
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = SENSITIVE_KEY.test(k) ? "[REDACTED_SECRET]" : sanitize(v, depth + 1);
  }
  return out;
}

export const safeLog = (...args: any[]) => {
  console.log(...args.map((a) => sanitize(a)));
};
