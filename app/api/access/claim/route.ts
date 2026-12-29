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
import { escapeFilterValue } from "@/lib/security/validate";
import { linkContractorByEmail } from "@/lib/contractors/link-login";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface ClaimSpec {
  key: string;
  table: string;
  emailColumn: string;
  unclaimedColumn: string;
  patch: (userId: string) => Record<string, string>;
}

const CLAIMS: ClaimSpec[] = [
  {
    key: "invoices",
    table: "invoices",
    emailColumn: "billing_email",
    unclaimedColumn: "client_profile_id",
    patch: (userId) => ({ client_profile_id: userId }),
  },
  {
    key: "service_requests",
    table: "service_requests",
    emailColumn: "requester_email",
    unclaimedColumn: "client_id",
    patch: (userId) => ({ client_id: userId, user_id: userId }),
  },
  {
    key: "contracts",
    table: "contracts",
    emailColumn: "client_email",
    unclaimedColumn: "client_id",
    patch: (userId) => ({ client_id: userId }),
  },
  {
    key: "proposals",
    table: "proposals",
    emailColumn: "client_email",
    unclaimedColumn: "client_profile_id",
    patch: (userId) => ({ client_profile_id: userId }),
  },
  {
    key: "client_documents",
    table: "client_documents",
    emailColumn: "client_email",
    unclaimedColumn: "client_id",
    patch: (userId) => ({ client_id: userId }),
  },
];

async function claimTable(
  svc: any,
  spec: ClaimSpec,
  userId: string,
  email: string
): Promise<number> {
  try {
    // ilike with wildcards escaped = case-insensitive exact match.
    const { data, error } = await svc
      .from(spec.table)
      .update(spec.patch(userId))
      .ilike(spec.emailColumn, escapeFilterValue(email))
      .is(spec.unclaimedColumn, null)
      .select("id");
    if (error) {
      // Missing 0020 column/table pre-migration lands here: count 0.
      console.warn(`[access/claim] ${spec.table} skipped:`, error.message);
      return 0;
    }
    return Array.isArray(data) ? data.length : 0;
  } catch (e) {
    console.warn(`[access/claim] ${spec.table} skipped:`, (e as Error).message);
    return 0;
  }
}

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

    const email = user.email.trim().toLowerCase();
    const counts = await Promise.all(
      CLAIMS.map((spec) => claimTable(svc, spec, user.id, email))
    );
    // Contractor record created before signup: link profile_id by
    // verified email so admin stops showing "Not linked yet".
    const contractorLinked = await linkContractorByEmail(svc, user.id, email);
    const claimed: Record<string, number> = {};
    CLAIMS.forEach((spec, i) => {
      claimed[spec.key] = counts[i];
    });

    return NextResponse.json({ claimed: { ...claimed, contractors: contractorLinked } });
  } catch (e) {
    console.error("[access/claim] error:", (e as Error).message);
    return NextResponse.json({ error: "Failed to claim records" }, { status: 500 });
  }
}
