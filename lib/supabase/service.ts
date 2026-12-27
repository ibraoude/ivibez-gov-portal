// lib/supabase/service.ts
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";

export type ServiceSupabase = SupabaseClient<Database>;

/**
 * Server-only client (SERVICE ROLE KEY — bypasses RLS!). Never import in
 * browser code. Only use after the route has done its own auth/validation,
 * and scope every query explicitly (org_id / user id / token).
 */
export function createServiceClient(): ServiceSupabase {
  if (typeof window !== "undefined") {
    throw new Error("createServiceClient must never run in the browser");
  }
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    // Name only — never log secret values.
    throw new Error("Missing SUPABASE_URL/NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
  }
  return createClient<Database>(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}
