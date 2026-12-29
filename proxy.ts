import { createServerClient } from "@supabase/ssr";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

// Two jobs:
// 1. Session refresh on EVERY request (public pages included). This is
//    the Supabase SSR contract: getUser() rotates an expiring access
//    token and setAll writes the new cookies to the response. When
//    refresh only ran on protected prefixes, a token expiring while
//    the user browsed public pages was never rotated, Server
//    Components could not persist it either (cookies are read-only
//    during render), and the stale refresh token eventually failed —
//    random logouts. Redirects below copy the refreshed cookies over;
//    returning a bare NextResponse.redirect() would drop them.
// 2. Defence-in-depth gate: API routes and RLS enforce authorization
//    on their own. This keeps unauthenticated visitors out of every
//    back-office prefix and sends org-less users to organization
//    setup. (Previously: several prefixes were missing, prefetch
//    requests bypassed the gate entirely, and org_id was read from an
//    unverified JWT cookie that could crash the proxy on malformed
//    input.)
const PROTECTED_PREFIXES = [
  "/dashboard", "/contracts", "/awards", "/requests", "/reports",
  "/settings", "/audit", "/invitations", "/payments", "/billing",
  "/vendor", "/whoami", "/crm", "/proposals", "/employees", "/contractors", "/inbox",
  "/my-work", "/expenses", "/client", "/contractor", "/contractor-applications",
  "/team", "/notifications", "/invoices", "/email-log",
] as const;

export async function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  // Signed invoice pay links (migration 0017) are public by design: the
  // hashed token + expiry check in the API is the auth, no account
  // needed. Everything else under /invoices stays protected.
  const isProtected =
    !pathname.startsWith("/invoices/pay/") &&
    PROTECTED_PREFIXES.some(
      (p) => pathname === p || pathname.startsWith(p + "/")
    );

  // No Supabase auth cookie => no session to refresh. Skip the Auth
  // round-trip for anonymous traffic (public pages, webhooks, cron);
  // the gate below still applies to protected prefixes.
  const hasAuthCookie = req.cookies
    .getAll()
    .some((c) => c.name.startsWith("sb-") && c.name.includes("-auth-token"));
  if (!hasAuthCookie && !isProtected) return NextResponse.next();

  let res = NextResponse.next({ request: req });
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() { return req.cookies.getAll(); },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => req.cookies.set(name, value));
          res = NextResponse.next({ request: req });
          cookiesToSet.forEach(({ name, value, options }) =>
            res.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  // getUser() verifies the token with Supabase Auth (not just cookie
  // decode) and triggers the refresh-token rotation persisted above.
  const { data: { user } } = await supabase.auth.getUser();

  // Redirects must carry any cookies setAll just wrote, or the
  // rotated session is lost and the user is logged out next request.
  const redirectWithCookies = (url: URL) => {
    const redirect = NextResponse.redirect(url);
    res.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
    return redirect;
  };

  if (!isProtected) return res;

  if (!user) {
    const login = new URL("/login", req.url);
    login.searchParams.set("returnTo", pathname + search);
    return redirectWithCookies(login);
  }

  // Org-less users finish setup first. They are sent to onboarding to
  // join / request to join an existing organization — NOT to org
  // creation. Client and vendor roles are exempt: they use their
  // portals (/client, /contractor) without belonging to an org.
  const orgExempt = pathname.startsWith("/dashboard/onboarding");
  if (!orgExempt) {
    const { data: profile } = await supabase
      .from("profiles").select("org_id, role").eq("id", user.id).maybeSingle();
    if (profile && !profile.org_id && profile.role !== "client" && profile.role !== "vendor") {
      const { data: platformAdmin } = await supabase
        .from("admin_users").select("user_id").eq("user_id", user.id).maybeSingle();
      if (!platformAdmin) {
        return redirectWithCookies(new URL("/dashboard/onboarding", req.url));
      }
    }
  }
  return res;
}

// Run on every route except static assets and image files, so the
// session refresh above also covers public pages (/, /login, /seller…).
// The protected-prefix gate inside proxy() decides what is gated;
// anonymous requests without an auth cookie return immediately.
export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|pdf|txt|xml)$).*)",
  ],
};
