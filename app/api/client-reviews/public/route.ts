/* eslint-disable @typescript-eslint/no-explicit-any -- client_reviews
   table is not in the generated Database types yet. */
// GET /api/client-reviews/public — approved public reviews only.
// A review appears here ONLY when the client consented at submit time
// AND an admin approved it. Safe columns only (no email/company PII
// beyond the display name the client/admin chose). Reviews are never
// invented: an empty list is the correct answer until real approved
// reviews exist. Service-role read; there is deliberately no anon RLS
// policy on client_reviews.
import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const svc: any = createServiceClient();
    const { data, error } = await svc
      .from("client_reviews")
      .select("id,rating,comment,display_name,contract_title,public_approved_at,created_at")
      .eq("public_approved", true)
      .eq("public_consent", true)
      .order("public_approved_at", { ascending: false })
      .limit(50);
    if (error) {
      // Pre-migration: no public reviews yet, not an error page.
      console.error("[client-reviews/public]:", error.message);
      return NextResponse.json({ ok: true, reviews: [] });
    }
    return NextResponse.json({
      ok: true,
      reviews: (data ?? []).map((r: any) => ({
        id: r.id,
        rating: r.rating,
        comment: r.comment,
        displayName: r.display_name ?? "iVIbeZ client",
        contractTitle: r.contract_title,
        approvedAt: r.public_approved_at,
      })),
    });
  } catch (e) {
    console.error(
      "[client-reviews/public]:",
      e instanceof Error ? e.message : e
    );
    return NextResponse.json({ ok: true, reviews: [] });
  }
}
