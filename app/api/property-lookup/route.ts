import { NextRequest } from "next/server";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { capString } from "@/lib/security/validate";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Was Access-Control-Allow-Origin: * on an endpoint that spends a paid
// RentCast key. Same allowlist as /api/forms/submit.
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

export async function OPTIONS(req: NextRequest) {
  return new Response(null, {
    status: 204,
    headers: corsHeadersFor(req.headers.get("origin")),
  });
}

export async function POST(req: NextRequest) {
  const origin = req.headers.get("origin");
  try {
    if (!(await checkRateLimit(req, "POST:/api/property-lookup", 10))) {
      return jsonResponse({ success: false, error: "rate_limited" }, 429, origin);
    }
    const body = await req.json().catch(() => ({}));

    const address = buildAddress(body);

    if (!address) {
return jsonResponse({ success: false, error: "missing_address" }, 400, origin);
    }

    const rentCastApiKey = process.env.RENTCAST_API_KEY;

    if (!rentCastApiKey) {
      console.error("Missing RENTCAST_API_KEY");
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
      console.error("RentCast error status:", res.status);

return jsonResponse({ success: false, error: "property_lookup_failed" }, 500, origin);
    }

    const data = await res.json();

    if (!Array.isArray(data) || data.length === 0) {
return jsonResponse({ success: false, error: "property_not_found" }, 404, origin);
    }

    const property = data[0];

return jsonResponse({ success: true, property }, 200, origin);

  } catch (error) {
    console.error("Property lookup error:", error);

return jsonResponse({ success: false, error: "server_error" }, 500, origin);
  }
}