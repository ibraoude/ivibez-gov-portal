import { createServerClient } from "@supabase/ssr";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

// Defence-in-depth only: API routes and RLS enforce authorization on their
// own. This gate keeps unauthenticated visitors out of every back-office
// prefix and sends org-less users to organization setup.
// (Previously: several prefixes were missing, prefetch requests bypassed
// the gate entirely, and org_id was read from an unverified JWT cookie
// that could crash the proxy on malformed input.)
const PROTECTED_PREFIXES = [
  "/dashboard", "/contracts", "/awards", "/requests", "/reports",
  "/settings", "/audit", "/invitations", "/payments", "/billing",
  "/vendor", "/whoami", "/crm", "/proposals", "/employees", "/contractors", "/inbox",
  "/my-work", "/expenses", "/client", "/contractor", "/contractor-applications",
  "/team", "/notifications", "/invoices",
] as const;

export async function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  // Signed invoice pay links (migration 0017) are public by design: the
  // hashed token + expiry check in the API is the auth, no account
  // needed. Everything else under /invoices stays protected.
  if (pathname.startsWith("/invoices/pay/")) return NextResponse.next();
  const isProtected =
    // Signed-link invoice payment (/invoices/pay/[id]?token=…) is public.
    !pathname.startsWith("/invoices/pay/") &&
    PROTECTED_PREFIXES.some(
      (p) => pathname === p || pathname.startsWith(p + "/")
    );
  if (!isProtected) return NextResponse.next();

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

  // getUser() verifies the token with Supabase Auth (not just cookie decode).
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    const login = new URL("/login", req.url);
    login.searchParams.set("returnTo", pathname + search);
    return NextResponse.redirect(login);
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
        return NextResponse.redirect(new URL("/dashboard/onboarding", req.url));
      }
    }
  }
  return res;
}

// Literal list (Next.js reads matcher statically) — keep in sync with
// PROTECTED_PREFIXES above.
export const config = {
  matcher: [
    "/dashboard/:path*", "/contracts/:path*", "/awards/:path*",
    "/requests/:path*", "/reports/:path*", "/settings/:path*",
    "/audit/:path*", "/invitations/:path*", "/payments/:path*",
    "/billing/:path*", "/vendor/:path*", "/whoami/:path*",
    "/crm/:path*", "/proposals/:path*", "/employees/:path*",
    "/contractors/:path*", "/inbox/:path*", "/my-work/:path*", "/expenses/:path*",
    "/client/:path*", "/contractor/:path*", "/contractor-applications/:path*",
    "/team/:path*", "/notifications/:path*", "/invoices/:path*",
  ],
};
