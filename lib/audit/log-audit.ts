// lib/audit/log-audit.ts
const SENSITIVE_KEY = /(token|password|secret|api[_-]?key|authorization)/i;

function sanitizeMetadata(metadata: any): any {
  if (!metadata || typeof metadata !== "object") return metadata ?? {};
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(metadata)) {
    out[k] = SENSITIVE_KEY.test(k) ? "[redacted]" : v;
  }
  return out;
}

/**
 * Best-effort audit insert: never throws (an audit failure must not fail a
 * request whose main action already succeeded), but failures are logged
 * server-side instead of being silently swallowed.
 */
export async function logAudit({
  supabase,
  org_id,
  user_id,
  action,
  entity_type,
  entity_id,
  metadata = {},
}: {
  supabase: any;
  org_id: string | null;
  user_id: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  metadata?: any;
}) {
  try {
    const { error } = await supabase.from("audit_logs").insert({
      // record_id/table_name are NOT NULL in the schema (0001); omitting
      // them made every insert through this helper fail silently.
      record_id: entity_id ?? user_id,
      table_name: entity_type,
      org_id,
      user_id,
      action,
      entity_type,
      entity_id,
      metadata: sanitizeMetadata(metadata),
    });
    if (error) console.error("[audit] insert failed:", action, error.message);
  } catch (e) {
    console.error("[audit] insert threw:", action, e);
  }
}
