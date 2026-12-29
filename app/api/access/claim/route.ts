/* eslint-disable @typescript-eslint/no-explicit-any -- service-role writes of untyped tables, same pattern as app/api/membership-requests. */
// app/api/access/claim/route.ts — same-email claim parity: a signed-in
// client with a verified email claims records that were created for
// that email before they had an account (signed-link recipients who
// later sign up see everything in the client portal).
//
// POST (Bearer token or cookie session, same auth pattern as
// /api/invitations/repair-pending + /api/membership-requests):
//   invoices         client_profile_id = user
//                    where lower(billing_email) = email, unclaimed
//   service_requests client_id = user, user_id = user
//                    where lower(requester_email) = email, unclaimed
//   contracts        client_id = user
//                    where lower(client_email) = email, unclaimed
//   proposals        client_profile_id = user
//                    where lower(client_email) = email, unclaimed
//   client_documents client_id = user
//                    where lower(client_email) = email, unclaimed
//   -> { claimed: { invoices, service_requests, contracts,
//                   proposals, client_documents } }  (row counts)
//
// Idempotent: already-claimed rows are never moved. Each table is
// best-effort — a missing column/table (migration 0020 not run yet)
// counts 0 for that table instead of failing the whole claim.
import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { createClient } from "@/lib/supabase/server";
import { createUserClient } from "@/lib/supabase/user";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { claimRecordsForUser } from "@/lib/access-links/claim";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/access/claim", 10))) {
      return NextResponse.json(
        { error: "Too many requests. Please try again later." },
        { status: 429 }
      );
    }

    // Authenticate: Bearer token (backoffice/client pages) or cookie.
    const authHeader = req.headers.get("authorization") || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
    const authClient: any = token ? createUserClient(token) : await createClient();
    const { data: userData, error: userErr } = await authClient.auth.getUser();
    const user = userData?.user;
    if (userErr || !user?.email) {
      return NextResponse.json({ error: "Sign in required" }, { status: 401 });
    }

    // Verified email only: claiming by email is only safe once the
    // address is proven. Supabase exposes email_confirmed_at (null
    // until verified); if neither field is available at all, proceed
    // rather than locking the client out.
    const confirmedAt = user.email_confirmed_at ?? user.confirmed_at;
    if (confirmedAt === null) {
      return NextResponse.json(
        { error: "Verify your email address first, then try again." },
        { status: 403 }
      );
    }

    let svc: any;
    try {
      svc = createServiceClient();
    } catch {
      return NextResponse.json(
        { error: "Server configuration missing" },
        { status: 500 }
      );
    }

    const claimed = await claimRecordsForUser(svc, user.id, user.email);
    return NextResponse.json({ claimed });
  } catch (e) {
    console.error("[access/claim] error:", (e as Error).message);
    return NextResponse.json({ error: "Failed to claim records" }, { status: 500 });
  }
}
