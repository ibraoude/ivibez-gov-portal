// app/api/referrals/route.ts — public referral endpoints (0035).
// POST { action: "register" }  -> get/re-send my referral code + share
//   link + signed status link, by email. The code/link are only ever
//   emailed to the address given (or returned to a signed-in user whose
//   proven email matches), so typing someone else's email reveals
//   nothing.
// POST { action: "submit" }    -> submit a referral, either as the
//   referrer (your details + who you are referring) or through a share
//   link (code + your own details as the referee). No account needed.
// Same public-form gates as /api/contact: rate limit, honeypot,
// reCAPTCHA v3 (action "referral", fail-closed in production). Anon has
// no direct table access; everything writes via the service role here.
import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { createClient } from "@/lib/supabase/server";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { verifyPublicCaptcha } from "@/lib/security/recaptcha";
import { isEmail, capString } from "@/lib/security/validate";
import { isReferralType } from "@/lib/referrals/shared";
import {
  createReferral, emailPartnerLink, ensureReferralPartner,
  normalizeReferralCode, operatingOrgId, partnerByCode,
  referralShareUrl,
} from "@/lib/referrals/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const err = (message: string, status = 400) =>
  NextResponse.json({ error: message }, { status });

/** Proven login (if any) — links the partner record to the account. */
async function provenLogin(): Promise<{ id: string; email: string } | null> {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (user?.id && user.email) {
      return { id: user.id, email: user.email.trim().toLowerCase() };
    }
  } catch { /* anonymous is the normal case */ }
  return null;
}

export async function POST(req: Request) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/referrals", 10))) {
      return err("Too many requests. Please try again later.", 429);
    }
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") return err("Invalid request.");

    // Honeypot: bots fill the hidden field; pretend success, store nothing.
    if (typeof body.website === "string" && body.website.trim()) {
      return NextResponse.json({ ok: true });
    }
    const captcha = await verifyPublicCaptcha({
      token: body.recaptchaToken ?? body.captchaToken,
      expectedAction: "referral",
      remoteip: getClientIp(req),
    });
    if (!captcha.ok) return err(captcha.error, captcha.status);

    const action = body.action === "register" ? "register" : "submit";
    const svc = createServiceClient() as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    const orgId = await operatingOrgId(svc);
    const login = await provenLogin();

    if (action === "register") {
      const name = capString(body.name, 200);
      const email = (capString(body.email, 254) || "").trim().toLowerCase();
      if (!name || !email || !isEmail(email)) {
        return err("Your name and a valid email are required.");
      }
      const { partner } = await ensureReferralPartner(svc, {
        orgId, name, email,
        phone: capString(body.phone, 50),
        company: capString(body.company, 200),
        profileId: login && login.email === email ? login.id : null,
      });
      if (partner.status !== "active") {
        return err(
          "This referral account is paused. Please contact " +
          "Contact@ivibezsolutions.com.", 403);
      }
      const sent = await emailPartnerLink(svc, partner);
      // Only a signed-in user proving the same email sees the link in
      // the response; everyone else gets it by email only.
      const proven = login && login.email === email;
      return NextResponse.json({
        ok: true,
        emailed: sent.status === "sent",
        ...(proven
          ? { code: partner.code, share_url: referralShareUrl(partner.code),
              status_url: sent.statusUrl }
          : {}),
      });
    }

    // ---- submit a referral ----
    const referralType = isReferralType(body.referral_type)
      ? body.referral_type : "seller";
    const code = normalizeReferralCode(body.code ?? body.ref);
    const viaShareLink = Boolean(code) && body.via_share_link === true;
    const consent = body.consent === true || body.consent === "true";
    if (!consent) {
      return err(viaShareLink
        ? "Please confirm we may contact you about this referral."
        : "Please confirm the person you are referring gave you " +
          "permission to share their details.");
    }

    const refereeName = capString(body.referee_name, 200);
    const refereeEmailRaw = (capString(body.referee_email, 254) || "")
      .trim().toLowerCase();
    const refereeEmail = refereeEmailRaw && isEmail(refereeEmailRaw)
      ? refereeEmailRaw : null;
    if (refereeEmailRaw && !refereeEmail) {
      return err("The referred person's email does not look valid.");
    }
    const refereePhone = capString(body.referee_phone, 50);
    if (!refereeName) return err("Who are you referring? A name is required.");
    if (!refereeEmail && !refereePhone) {
      return err("Add the referred person's email or phone so we can reach them.");
    }
    if (referralType !== "seller" && !refereeEmail) {
      return err("Service referrals need the referred person's email.");
    }

    let partner: any; // eslint-disable-line @typescript-eslint/no-explicit-any
    if (viaShareLink) {
      partner = await partnerByCode(svc, orgId, code as string);
      if (!partner) {
        return err("That referral link is not recognized. " +
          "Please check the link or contact Contact@ivibezsolutions.com.", 404);
      }
      if (partner.status !== "active") {
        return err("This referral link is paused. Please contact " +
          "Contact@ivibezsolutions.com.", 403);
      }
    } else {
      const referrerName = capString(body.referrer_name, 200);
      const referrerEmail = (capString(body.referrer_email, 254) || "")
        .trim().toLowerCase();
      if (!referrerName || !referrerEmail || !isEmail(referrerEmail)) {
        return err("Your name and a valid email are required so we can " +
          "credit the referral and pay any reward.");
      }
      // A code typed on the direct form must belong to the referrer;
      // otherwise attribution would silently go to someone else.
      if (code) {
        const byCode = await partnerByCode(svc, orgId, code);
        if (byCode && byCode.email.toLowerCase() !== referrerEmail) {
          return err("That referral code belongs to a different email. " +
            "Use the email you registered with, or leave the code blank.");
        }
      }
      ({ partner } = await ensureReferralPartner(svc, {
        orgId, name: referrerName, email: referrerEmail,
        phone: capString(body.referrer_phone, 50),
        company: capString(body.referrer_company, 200),
        profileId: login && login.email === referrerEmail ? login.id : null,
      }));
      if (partner.status !== "active") {
        return err("This referral account is paused. Please contact " +
          "Contact@ivibezsolutions.com.", 403);
      }
    }

    // Referral terms: no self-referrals.
    if (refereeEmail && refereeEmail === String(partner.email).toLowerCase()) {
      return err("You cannot refer yourself. Refer someone else, or " +
        "request a service directly at /request-service.");
    }

    const result = await createReferral(svc, {
      orgId, partner, referralType,
      source: viaShareLink ? "share_link" : "public_form",
      refereeName, refereeEmail, refereePhone,
      refereeCompany: capString(body.referee_company, 200),
      serviceInterest: capString(body.service_interest, 200),
      propertyAddress: capString(body.property_address, 300),
      message: capString(body.message, 5000),
      consentConfirmed: true,
      confirmReferee: viaShareLink,
    });

    return NextResponse.json({
      ok: true,
      referral_id: result.referral.id,
      duplicate: result.duplicate,
      already_on_file: result.alreadyOnFile,
      // The code is shareable/public by design; the private status
      // link is emailed to the referrer, never returned here.
      ...(viaShareLink ? {} : {
        code: partner.code,
        share_url: referralShareUrl(partner.code),
      }),
    });
  } catch (e) {
    console.error("[referrals] unexpected error",
      e instanceof Error ? e.message : e);
    return err(
      "Could not save your referral. Please call 302-468-7119 or email " +
      "Contact@ivibezsolutions.com. If this keeps happening, migration " +
      "0035 may not be run in this database yet.", 500);
  }
}
