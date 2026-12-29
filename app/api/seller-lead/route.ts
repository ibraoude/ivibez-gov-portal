export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { createServiceClient } from "@/lib/supabase/service";
import { verifyPublicCaptcha } from "@/lib/security/recaptcha";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { isEmail, capString } from "@/lib/security/validate";
import { recordWebsiteLead } from "@/lib/inbox/record-website-lead";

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
    const { captchaToken, recaptchaToken } = body as Record<string, unknown>;
    // Same gate as the other public forms: skipped only when keys are
    // unset outside production; FAILS CLOSED in production (previously
    // this route skipped captcha whenever the secret was missing).
    const captcha = await verifyPublicCaptcha({
      token: captchaToken ?? recaptchaToken,
      expectedAction: "seller_lead",
      remoteip: getClientIp(req),
    });
    if (!captcha.ok) {
      return Response.json(
        { success: false, error: captcha.status === 503 ? "captcha_unavailable" : "captcha_failed" },
        { status: captcha.status }
      );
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
    const { data: savedLead, error } = await supabase
      .from("seller_leads").insert([lead as any]).select("id").single();
    if (error) {
      console.error("[seller-lead] insert failed:", error.message);
      return Response.json({ success: false, error: "insert_failed" }, { status: 500 });
    }

    // Also file it where the team actually works: dashboard Inbox + CRM
    // lead (deduped by email) + email to Contact@ivibezsolutions.com and a
    // confirmation to the seller. Never fails the submission -- the lead
    // row above is already saved; failures are logged in the helper.
    const s = (k: string) => (typeof lead[k] === "string" ? (lead[k] as string) : null);
    const propertyLine = [s("property_address"), s("city"), s("state"), s("zip")]
      .filter(Boolean).join(", ");
    const summary = [
      propertyLine ? `Property: ${propertyLine}` : null,
      lead.asking_price != null ? `Asking price: $${Number(lead.asking_price).toLocaleString("en-US")}` : null,
      s("sell_timeline") ? `Sell timeline: ${s("sell_timeline")}` : null,
      s("lead_source") ? `Lead source: ${s("lead_source")}` : null,
      s("deal_notes") ? `Notes: ${s("deal_notes")}` : null,
      "Full intake saved in seller_leads.",
    ].filter(Boolean).join("\n");
    await recordWebsiteLead(supabase as any, {
      name: [s("first_name"), s("last_name")].filter(Boolean).join(" ") || "Seller lead",
      email: s("email"),
      phone: s("cell_phone") || s("work_phone"),
      service: "Seller lead",
      subject: "Seller lead",
      message: summary,
      sourcePage: "/seller-lead-sheet",
      crmSource: "seller-lead-sheet",
      serviceInterest: propertyLine ? `Sell property: ${propertyLine}` : "Sell property",
      // Link inbox/CRM back onto the seller_leads row itself (0031).
      relatedType: "seller_lead", relatedId: savedLead?.id ?? null,
    });

    return Response.json({ success: true });
  } catch (err) {
    console.error("[seller-lead] error:", err);
    return Response.json({ success: false, error: "server_error" }, { status: 500 });
  }
}
