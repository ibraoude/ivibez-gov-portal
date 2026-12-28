import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { isEmail, capString } from "@/lib/security/validate";
import { verifyRecaptchaV3 } from "@/lib/security/recaptcha";
import { logAudit } from "@/lib/audit/log-audit";

export async function POST(req: Request) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/signup", 5))) {
      return NextResponse.json({ error: "Too many requests. Please try again later." }, { status: 429 });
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
      return NextResponse.json(
        { error: "Missing captcha token" },
        { status: 400 }
      );
    }

    if (!isEmail(email) || typeof password !== "string" || password.length < 10 || password.length > 200) {
      return NextResponse.json(
        { error: "A valid email and a password of at least 10 characters are required" },
        { status: 400 }
      );
    }

    /* ===============================
       CAPTCHA CHECK
    ================================= */
    const captcha = await verifyRecaptchaV3({
      token: recaptchaToken,
      expectedAction: "signup",
    });

    if (!captcha.ok || (captcha.score ?? 0) < 0.7) {
      return NextResponse.json(
        { error: "Security verification failed" },
        { status: 403 }
      );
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
      // Generic message: do not confirm whether an email is registered.
      return NextResponse.json(
        { error: "Unable to complete signup. If you already have an account, please sign in." },
        { status: 400 }
      );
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
      return NextResponse.json(
        { error: "Unable to complete signup. If you already have an account, please sign in." },
        { status: 400 }
      );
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
      return NextResponse.json(
        { error: "Unable to complete signup. Please try again." },
        { status: 500 }
      );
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
    return NextResponse.json(
      { error: "Request failed" },
      { status: 500 }
    );
  }
}