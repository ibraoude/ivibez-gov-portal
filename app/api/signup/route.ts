import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { isEmail, capString } from "@/lib/security/validate";
import { verifyRecaptchaV3 } from "@/lib/security/recaptcha";
import { logAudit } from "@/lib/audit/log-audit";
import { verifyEmailEmail } from "@/lib/email/templates";
import { sendRenderedEmail } from "@/lib/email/send";
import { captureError } from "@/lib/monitoring";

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
      returnTo,
      account_type,
      accountType,
    } = body ?? {};

    // Public signup can only ever create a client or a contractor
    // (vendor) login. Only the exact value "client" is forwarded to
    // auth metadata (0039 handle_new_user turns it into role 'client',
    // org_id NULL); "contractor"/"vendor" keeps the vendor default.
    // Staff/platform roles are never accepted from self-signup.
    const rawAccountType = String(account_type ?? accountType ?? "")
      .trim().toLowerCase();
    if (
      rawAccountType &&
      !["client", "contractor", "vendor"].includes(rawAccountType)
    ) {
      return fail(
        "Choose whether you are signing up as a client or a contractor.",
        400, "account_type", "invalid_account_type"
      );
    }
    const isClientSignup = rawAccountType === "client";
    const signupRole = isClientSignup ? "client" : "vendor";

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
        email_confirm: false,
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
          // 0039: account_type is forwarded ONLY for client signups;
          // contractor signups carry no account_type and default to
          // vendor in handle_new_user. Never a staff role either way.
          ...(isClientSignup ? { account_type: "client" } : {}),
          role: signupRole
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
        role: signupRole,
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

    // Reconcile the profile role with the chosen account type. The
    // upsert above is ignoreDuplicates, so when the DB trigger created
    // the row first (pre-0039 triggers always create 'vendor') it wins
    // and a client signup would land in the contractor portal. Service
    // role only, org-less low roles only — this can never grant staff
    // access or move the account into an organization.
    const { error: roleErr } = await supabase
      .from("profiles")
      .update({ role: signupRole })
      .eq("id", userId)
      .is("org_id", null)
      .in("role", ["client", "vendor", "viewer"]);
    if (roleErr) {
      console.error("PROFILE ROLE RECONCILE ERROR:", roleErr);
      await supabase.auth.admin.deleteUser(userId).catch(() => {});
      return fail("Your account could not be finished. Please try again.", 500, undefined, "profile_failed");
    }

    /* ===============================
       EMAIL VERIFICATION (M3)
       admin.createUser with email_confirm:false does NOT send mail.
       Generate the Supabase confirmation link and send it ourselves
       via Resend so it uses the branded template and lands (scrubbed)
       in the Email Log. generateLink type "signup" needs the password
       and works for the just-created unconfirmed user; if a project
       rejects that, fall back to a magic link, which also confirms
       the email when clicked. Until the link is clicked Supabase
       blocks password sign-in (email_not_confirmed) and the login
       page offers a resend. A failed send does not delete the
       account: the user can resend from /login.
    ================================= */
    const appUrl = (
      process.env.NEXT_PUBLIC_APP_URL ||
      process.env.NEXT_PUBLIC_SITE_URL ||
      "https://www.ivibezsolutions.com"
    ).replace(/\/+$/, "");
    // Land on the dedicated confirmation page, not /login: if this
    // URL is missing from the Supabase redirect allowlist, Supabase
    // silently falls back to the Site URL (homepage).
    // CRITICAL: keep redirectTo BARE — no query string. Contractor /
    // invited signups used to append ?returnTo=/invite/accept?token=…
    // and Supabase's allowlist exact-match failed on the query, so
    // contractor confirm links landed on the homepage while plain
    // signups worked. The invite is completed server-side by email
    // (repair-pending on /auth/verified and on login), so no token
    // needs to ride in this URL. `returnTo` is accepted for API
    // compatibility but deliberately not forwarded to Supabase.
    void returnTo;
    const redirectTo = `${appUrl}/auth/verified`;

    let verifyUrl: string | null = null;
    const link = await supabase.auth.admin.generateLink({
      type: "signup",
      email: String(email).toLowerCase(),
      password: String(password),
      options: { redirectTo },
    });
    if (link.data?.properties?.action_link) {
      verifyUrl = link.data.properties.action_link;
    } else {
      console.error(
        "SIGNUP generateLink(signup) failed, trying magiclink:",
        link.error?.message
      );
      const magic = await supabase.auth.admin.generateLink({
        type: "magiclink",
        email: String(email).toLowerCase(),
        options: { redirectTo },
      });
      if (magic.data?.properties?.action_link) {
        verifyUrl = magic.data.properties.action_link;
      } else {
        console.error(
          "SIGNUP generateLink(magiclink) failed:",
          magic.error?.message
        );
      }
    }

    let emailStatus: string = "failed";
    if (verifyUrl) {
      emailStatus = await sendRenderedEmail({
        to: String(email).toLowerCase(),
        email: verifyEmailEmail({
          verifyUrl,
          name: capString(first_name, 100),
        }),
        template: "verify_email",
        sentBy: userId, relatedType: "auth", recipientProfileId: userId,
        // The action link is a bearer secret: scrub it (and its token
        // params, handled generically) from the stored Email Log copy.
        redactValues: [verifyUrl],
      });
    }
    if (emailStatus !== "sent") {
      console.error("Signup verification email not sent:", emailStatus);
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
        email_verification_status: emailStatus,
        account_type: isClientSignup ? "client" : "contractor",
      },
    });

    return NextResponse.json(
      {
        success: true,
        user_id: userId,
        account_type: isClientSignup ? "client" : "contractor",
        landing: isClientSignup ? "/client" : "/contractor",
        verification_required: true,
        email_status: emailStatus,
        message:
          emailStatus === "sent"
            ? "Account created. Check your email and click the verification link to confirm your address before signing in."
            : "Account created, but the verification email could not be sent. Go to the login page, try signing in, and use Resend verification email.",
      },
      { status: 200 }
    );

  } catch (err: any) {
    captureError(err, { route: "api/signup" });
return fail("Signup server error. Please try again in a few minutes.", 500, undefined, "server_error");
  }
}