/* eslint-disable @typescript-eslint/no-explicit-any -- service-role writes. */
// POST /api/contractors/link-login { contractorId } — admin repair:
// find the auth account whose verified email matches the contractor
// record and link contractors.profile_id to it. Fixes records created
// before the contractor signed up (portal worked by email fallback,
// admin showed "Not linked yet").
import { NextRequest, NextResponse } from "next/server";
import { authenticateInvoiceCaller } from "@/lib/invoices/access";
import { ensureContractorProfile } from "@/lib/contractors/link-login";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { isUuid } from "@/lib/security/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/contractors/link-login", 20))) {
      return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    }
    const auth = await authenticateInvoiceCaller(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    const body = await req.json().catch(() => null);
    const contractorId = String(body?.contractorId ?? "");
    if (!isUuid(contractorId)) {
      return NextResponse.json({ error: "Invalid contractor" }, { status: 400 });
    }
    const svc: any = a.svc;
    const { data: contractor } = await svc
      .from("contractors").select("id, org_id, profile_id, email, company_name")
      .eq("id", contractorId).maybeSingle();
    if (!contractor) return NextResponse.json({ error: "Contractor not found" }, { status: 404 });
    const isAdmin = a.isPlatformAdmin ||
      (a.isOrgAdmin && contractor.org_id && contractor.org_id === a.organizationId);
    if (!isAdmin) return NextResponse.json({ error: "Admin only" }, { status: 403 });
    if (contractor.profile_id) {
      return NextResponse.json({ linked: true, alreadyLinked: true, email: contractor.email });
    }
    const email = String(contractor.email ?? "").trim().toLowerCase();
    if (!email) {
      return NextResponse.json(
        { error: "This contractor record has no email — add the email they sign in with first." },
        { status: 400 }
      );
    }

    // 1) Profile row with that email. 2) Auth user with verified email.
    let userId: string | null = null;
    const { data: profile } = await svc
      .from("profiles").select("id").ilike("email", email).limit(1).maybeSingle();
    if (profile?.id) userId = profile.id;
    if (!userId && svc.auth?.admin?.listUsers) {
      for (let page = 1; page <= 10 && !userId; page++) {
        const { data, error } = await svc.auth.admin.listUsers({ page, perPage: 200 });
        if (error || !data?.users?.length) break;
        const hit = data.users.find(
          (u: any) => u.email?.toLowerCase() === email && (u.email_confirmed_at || u.confirmed_at)
        );
        if (hit) userId = hit.id;
        if (data.users.length < 200) break;
      }
    }
    if (!userId) {
      return NextResponse.json(
        { linked: false, error: `No verified portal account found for ${email} yet. Ask the contractor to sign up / verify that email, then link again — or send them an invitation.` },
        { status: 404 }
      );
    }

    const { data: other } = await svc
      .from("contractors").select("id, company_name").eq("profile_id", userId).maybeSingle();
    if (other && other.id !== contractor.id) {
      return NextResponse.json(
        { linked: false, error: `That login is already linked to ${other.company_name}. Unlink it there first.` },
        { status: 409 }
      );
    }

    const { error } = await svc
      .from("contractors")
      .update({ profile_id: userId, updated_at: new Date().toISOString() })
      .eq("id", contractor.id).is("profile_id", null);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    await ensureContractorProfile(svc, userId, email, contractor.org_id ?? null);
    return NextResponse.json({ linked: true, email });
  } catch (e) {
    console.error("[contractors/link-login]", (e as Error).message);
    return NextResponse.json({ error: "Failed to link portal login" }, { status: 500 });
  }
}
