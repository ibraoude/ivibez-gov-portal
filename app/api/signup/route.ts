import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { isEmail, capString } from "@/lib/security/validate";
import { verifyRecaptchaV3 } from "@/lib/security/recaptcha";
import { logAudit } from "@/lib/audit/log-audit";

function fail(error: string, status: number, field?: string, code?: string) {
  return NextResponse.json({ error, field, code }, { status });
}

export async function POST(req: Request) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/signup", 5))) {
      return fail("Too many signup attempts. Please wait a few minutes and try again.", 429, undefined, "rate_limited");
    }
    const body = await req.json().catch(() => ({}));

    const {
      recaptchaToken,
      email,
      password,
      first_name,
      last_name,
      phone,
      address_line1,
      address_line2,
      city,
      state,
      postal_code,
      country,
      country_code,
    } = body ?? {};

    /* ===============================
       BASIC VALIDATION
    ================================= */
    if (!recaptchaToken) {
return fail("Security verification did not complete. Refresh the page and try again.", 400, undefined, "captcha_missing");
    }

    if (!isEmail(email)) return fail("Enter a valid email address.", 400, "email", "invalid_email");
    if (typeof password !== "string" || password.length < 10 || password.length > 200) {
      return fail("Password must be at least 10 characters.", 400, "password", "weak_password");
    }
    const required: Array<[string, unknown, string]> = [
      ["first_name", first_name, "First name is required."],
      ["last_name", last_name, "Last name is required."],
      ["phone", phone, "Phone number is required."],
      ["address_line1", address_line1, "Address is required."],
      ["city", city, "City is required."],
      ["state", state, "State is required."],
      ["postal_code", postal_code, "ZIP code is required."],
    ];
    for (const [field, value, message] of required) {
      if (typeof value !== "string" || !value.trim()) return fail(message, 400, field, "required");
    }
    const phoneDigits = String(phone).replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
    if (phoneDigits.length !== 10) return fail("Enter a valid 10-digit US phone number.", 400, "phone", "invalid_phone");

    /* ===============================
       CAPTCHA CHECK
    ================================= */
    const captcha = await verifyRecaptchaV3({
      token: recaptchaToken,
      expectedAction: "signup",
    });

    if (!captcha.ok || (captcha.score ?? 0) < 0.7) {
      console.error("SIGNUP CAPTCHA FAILED", captcha.errorCodes, "score", captcha.score);
      return fail("Security verification failed. Refresh the page and try again.", 403, undefined, "captcha_failed");
    }

    /* ===============================
       SERVICE ROLE CLIENT
    ================================= */
    const supabase = createServiceClient();

    const { data: existing } = await supabase
      .from("profiles")
      .select("id")
      .eq("email", String(email).toLowerCase())
      .maybeSingle();

    if (existing) {
      return fail("An account with this email already exists. Please sign in instead, or use a different email.", 409, "email", "email_exists");
    }

    const { data: phoneRows } = await supabase
      .from("profiles")
      .select("phone")
      .ilike("phone", `%${phoneDigits.slice(-4)}%`)
      .limit(50);
    const phoneTaken = (phoneRows ?? []).some((row: any) =>
      String(row.phone ?? "").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "") === phoneDigits
    );
    if (phoneTaken) {
      return fail("This phone number is already used by another account. Sign in, or use a different phone number.", 409, "phone", "phone_exists");
    }

    /* ===============================
       CREATE AUTH USER
    ================================= */
    const { data: created, error: createErr } =
      await supabase.auth.admin.createUser({
        email: String(email).toLowerCase(),
        password: String(password),
        email_confirm: true,
        user_metadata: {
          first_name: capString(first_name, 100),
          last_name: capString(last_name, 100),
          phone: capString(phone, 40),

          address_line1: capString(address_line1, 200),
          address_line2: capString(address_line2, 200),
          city: capString(city, 100),
          state: capString(state, 50),
          postal_code: capString(postal_code, 20),
          country: capString(country, 100),
          country_code: capString(country_code, 10),

          company: null,
          role: "vendor"
        }
      });

    if (createErr || !created?.user) {
      console.error("AUTH CREATE ERROR:", createErr);
      const msg = String((createErr as any)?.message ?? "").toLowerCase();
      if (msg.includes("already") || msg.includes("registered") || msg.includes("exists")) {
        return fail("An account with this email already exists. Please sign in instead, or use a different email.", 409, "email", "email_exists");
      }
      if (msg.includes("password")) return fail("Password does not meet the requirements. Use at least 10 characters.", 400, "password", "weak_password");
      if (msg.includes("email")) return fail("Enter a valid email address.", 400, "email", "invalid_email");
      return fail("Unable to create your account right now. Please try again in a few minutes.", 500, undefined, "auth_create_failed");
    }

    const userId = created.user.id;

    // Create the profile row. Without it every org-attach UPDATE hits
    // 0 rows and the user loops on OrganizationOnboarding forever.
    // (DB trigger handle_new_user also does this; upsert is belt-and-braces
    // for projects where the trigger has not been installed yet.)
    const { error: profileErr } = await supabase.from("profiles").upsert(
      {
        id: userId,
        email: String(email).toLowerCase(),
        role: "vendor",
        first_name: capString(first_name, 100),
        last_name: capString(last_name, 100),
        phone: capString(phone, 40),
        address_line1: capString(address_line1, 200),
        address_line2: capString(address_line2, 200),
        city: capString(city, 100),
        state: capString(state, 50),
        postal_code: capString(postal_code, 20),
        country: capString(country, 100),
        country_code: capString(country_code, 10),
      },
      { onConflict: "id", ignoreDuplicates: true }
    );
    if (profileErr) {
      console.error("PROFILE CREATE ERROR:", profileErr);
      await supabase.auth.admin.deleteUser(userId).catch(() => {});
return fail("Your account could not be finished. Please try again.", 500, undefined, "profile_failed");
    }

    /* ===============================
       AUDIT LOG
    ================================= */
    await logAudit({
      supabase,
      org_id: null,
      user_id: userId,
      action: "user_signed_up",
      entity_type: "user",
      entity_id: userId,
      metadata: {
        captcha_score: captcha.score,
        captcha_action: captcha.action,
      },
    });

    return NextResponse.json(
      { success: true, user_id: userId },
      { status: 200 }
    );

  } catch (err: any) {
    console.error("signup route error", err);
return fail("Signup server error. Please try again in a few minutes.", 500, undefined, "server_error");
  }
}