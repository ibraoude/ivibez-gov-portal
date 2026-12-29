import { NextRequest } from "next/server";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { verifyPublicCaptcha } from "@/lib/security/recaptcha";
import {
  getCachedLookup,
  setCachedLookup,
  normalizeLookupInput,
} from "@/lib/security/paid-lookup-cache";
import { capString } from "@/lib/security/validate";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Public endpoint that spends a paid RentCast key, so it is gated like
// the public forms: strict per-IP rate limit (5/min) + reCAPTCHA v3
// (action "property_lookup", fail closed in production when keys are
// unset) + a 24h cache so repeat lookups of the same address are free.
// The RentCast key stays server-side and the response is an allowlist
// of the fields the seller form actually uses — never the raw payload.
// CORS allowlist (was Access-Control-Allow-Origin: *).
const allowedOrigins = [
  "https://www.ivibezsolutions.com",
  "https://ivibezsolutions.com",
  "http://localhost:3000",
];
function corsHeadersFor(origin: string | null): Record<string, string> {
  return {
    ...(origin && allowedOrigins.includes(origin)
      ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" }
      : {}),
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
  };
}

function jsonResponse(body: unknown, status = 200, origin: string | null = null) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeadersFor(origin) },
  });
}

function buildAddress(data: any) {
  return [
    capString(data?.property_address, 300),
    capString(data?.city, 100),
    capString(data?.state, 50),
    capString(data?.zip, 20),
  ]
    .filter(Boolean)
    .join(", ");
}

// Only what SellerLeadForm consumes (beds/baths/sqft/year/value prefill)
// plus basic address echo. Everything else RentCast returns (owner,
// tax, sale history, ...) is dropped before it reaches the browser.
const PROPERTY_FIELDS = [
  "formattedAddress", "addressLine1", "city", "state", "zipCode",
  "propertyType", "bedrooms", "bathrooms", "squareFootage", "lotSize",
  "yearBuilt", "value",
] as const;

function pickProperty(property: any): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const field of PROPERTY_FIELDS) {
    const v = property?.[field];
    if (typeof v === "string" || typeof v === "number") picked[field] = v;
  }
  return picked;
}

export async function OPTIONS(req: NextRequest) {
  return new Response(null, {
    status: 204,
    headers: corsHeadersFor(req.headers.get("origin")),
  });
}

export async function POST(req: NextRequest) {
  const origin = req.headers.get("origin");
  try {
    if (!(await checkRateLimit(req, "POST:/api/property-lookup", 5))) {
      return jsonResponse({ success: false, error: "rate_limited" }, 429, origin);
    }
    const body = await req.json().catch(() => ({}));

    const captcha = await verifyPublicCaptcha({
      token: body?.recaptchaToken ?? body?.captchaToken,
      expectedAction: "property_lookup",
      remoteip: getClientIp(req),
    });
    if (!captcha.ok) {
      return jsonResponse(
        { success: false, error: captcha.status === 503 ? "captcha_unavailable" : "captcha_failed" },
        captcha.status,
        origin
      );
    }

    const address = buildAddress(body);
    if (!address) {
      return jsonResponse({ success: false, error: "missing_address" }, 400, origin);
    }

    const cacheInput = normalizeLookupInput(address);
    const cached = await getCachedLookup<{ property: Record<string, unknown> | null }>(
      "rentcast-property",
      cacheInput
    );
    if (cached) {
      return cached.property
        ? jsonResponse({ success: true, property: cached.property, cached: true }, 200, origin)
        : jsonResponse({ success: false, error: "property_not_found", cached: true }, 404, origin);
    }

    const rentCastApiKey = process.env.RENTCAST_API_KEY;
    if (!rentCastApiKey) {
      console.error("[property-lookup] RENTCAST_API_KEY unset");
      return jsonResponse({ success: false, error: "server_configuration_error" }, 500, origin);
    }

    const url = new URL("https://api.rentcast.io/v1/properties");
    url.searchParams.set("address", address);

    const res = await fetch(url.toString(), {
      method: "GET",
      headers: {
        "X-Api-Key": rentCastApiKey,
        Accept: "application/json",
      },
      cache: "no-store",
    });

    if (!res.ok) {
      // Status only — never log the key, URL, or upstream body.
      console.error("[property-lookup] RentCast error status:", res.status);
      return jsonResponse({ success: false, error: "property_lookup_failed" }, 502, origin);
    }

    const data = await res.json().catch(() => null);

    if (!Array.isArray(data) || data.length === 0) {
      // Cache misses briefly so address-guessing cannot burn quota.
      await setCachedLookup("rentcast-property", cacheInput, { property: null }, 3600);
      return jsonResponse({ success: false, error: "property_not_found" }, 404, origin);
    }

    const property = pickProperty(data[0]);
    await setCachedLookup("rentcast-property", cacheInput, { property }, 86_400);
    return jsonResponse({ success: true, property }, 200, origin);
  } catch (error) {
    console.error(
      "[property-lookup] error:",
      error instanceof Error ? error.message : "unknown"
    );
    return jsonResponse({ success: false, error: "server_error" }, 500, origin);
  }
}
