export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { createServiceClient } from "@/lib/supabase/service";
import { verifyRecaptchaV3 } from "@/lib/security/recaptcha";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { isEmail, capString } from "@/lib/security/validate";

// Public lead form. Previously the whole request body was spread into a
// service-role insert (mass assignment: caller could set id, lead_score,
// suggested_offer, property_api_payload, ...). Now an explicit allowlist.
const TEXT_FIELDS: Record<string, number> = {
  first_name: 100, last_name: 100, cell_phone: 40, work_phone: 40,
  property_address: 300, city: 100, state: 50, zip: 20,
  foundation: 200, mechanical: 200, structural: 200, deal_notes: 5000,
  sell_timeline: 100, lead_source: 100,
};
const NUMBER_FIELDS = [
  "asking_price", "bathrooms", "bedrooms", "estimated_arv", "estimated_profit",
  "estimated_repairs", "insurance_amount", "lot_sqft", "mortgage_payment",
  "property_sqft", "tax_amount",
];

export async function POST(req: Request) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/seller-lead", 10))) {
      return Response.json({ success: false, error: "rate_limited" }, { status: 429 });
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return Response.json({ success: false, error: "invalid_body" }, { status: 400 });
    }
    const { captchaToken } = body as Record<string, unknown>;
    if (process.env.RECAPTCHA_SECRET_KEY) {
      if (typeof captchaToken !== "string" || !captchaToken) {
        return Response.json({ success: false, error: "captcha_failed" }, { status: 400 });
      }
      const captcha = await verifyRecaptchaV3({ token: captchaToken, expectedAction: "seller_lead" });
      if (!captcha.ok || (captcha.score ?? 0) < 0.5) {
        return Response.json({ success: false, error: "captcha_failed" }, { status: 403 });
      }
    } else {
      // Captcha not configured: rate limit + allowlist validation above/below still apply.
      console.warn("[seller-lead] RECAPTCHA_SECRET_KEY unset; captcha check skipped");
    }

    const lead: Record<string, unknown> = {};
    for (const [field, max] of Object.entries(TEXT_FIELDS)) {
      const v = capString((body as any)[field], max);
      if (v !== null) lead[field] = v;
    }
    for (const field of NUMBER_FIELDS) {
      const raw = (body as any)[field];
      if (raw === undefined || raw === null || raw === "") continue;
      const n = Number(raw);
      if (!Number.isFinite(n) || Math.abs(n) > 1e12) {
        return Response.json({ success: false, error: "invalid_field" }, { status: 400 });
      }
      lead[field] = n;
    }
    if ((body as any).email !== undefined && (body as any).email !== null && (body as any).email !== "") {
      if (!isEmail((body as any).email)) {
        return Response.json({ success: false, error: "invalid_email" }, { status: 400 });
      }
      lead.email = String((body as any).email).trim().toLowerCase();
    }
    if (Object.keys(lead).length === 0) {
      return Response.json({ success: false, error: "empty_lead" }, { status: 400 });
    }

    const supabase = createServiceClient();
    const { error } = await supabase.from("seller_leads").insert([lead as any]);
    if (error) {
      console.error("[seller-lead] insert failed:", error.message);
      return Response.json({ success: false, error: "insert_failed" }, { status: 500 });
    }
    return Response.json({ success: true });
  } catch (err) {
    console.error("[seller-lead] error:", err);
    return Response.json({ success: false, error: "server_error" }, { status: 500 });
  }
}
