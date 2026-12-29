import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

/**
 * Canonical Supabase SSR server client — use this everywhere on the
 * server (Server Components, Route Handlers, Server Actions) instead
 * of hand-rolling createServerClient per page.
 *
 * getAll/setAll is the supported cookie interface. The old
 * get/set/remove form (and a no-op setAll) triggers the
 * "@supabase/ssr: createServerClient was configured without set and
 * remove cookie methods" warning and, worse, silently drops refreshed
 * session tokens — the cause of random logouts / early session
 * termination.
 *
 * setAll really writes cookies: in Route Handlers and Server Actions
 * Next.js attaches them to the outgoing response. In a Server
 * Component render, cookie writes throw; that is safe to ignore
 * because proxy.ts refreshes the session on every request and writes
 * the rotated cookies to its response before the page renders.
 */
export async function createClient() {
  const cookieStore = await cookies();

  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            );
          } catch {
            // Called from a Server Component render, where cookies are
            // read-only. proxy.ts has already refreshed the session
            // and persisted the rotated cookies on its response, so
            // nothing is lost.
          }
        },
      },
    }
  );
}
