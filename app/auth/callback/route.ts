// app/auth/callback/route.ts
//
// Generic Supabase auth callback. Signup / resend verification now
// redirects straight to /auth/verified, but older emails and any
// Supabase-sent links may still land here, so route by intent:
//   * type=recovery or next=/auth/reset  -> password reset page
//   * everything else (signup/email/magiclink, errors, plain code)
//     -> /auth/verified confirmation page (never the homepage)
// Errors from Supabase (expired/used link) are forwarded to
// /auth/verified, which shows the resend form.

import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { notifyBestEffort, notifyWelcomeOnce } from "@/lib/email/notify";
import { safeRelativePath } from "@/lib/security/safe-redirect";

function safeNext(value: string | null): string | null {
  return safeRelativePath(value);
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const tokenHash = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type");
  const next = safeNext(
    url.searchParams.get("next") ?? url.searchParams.get("returnTo")
  );
  const errorCode =
    url.searchParams.get("error_code") ?? url.searchParams.get("error");

  const isRecovery = type === "recovery" || next === "/auth/reset";
  const destination = new URL(
    isRecovery ? "/auth/reset" : "/auth/verified",
    request.url
  );
  if (!isRecovery && next && next !== "/auth/verified") {
    destination.searchParams.set("returnTo", next);
  }

  // Expired / already-used link: hand the error to the verified page
  // so it can offer a resend instead of dumping the user on the site.
  if (errorCode) {
    destination.searchParams.set("error_code", errorCode);
    return NextResponse.redirect(destination);
  }

  const cookieStore = await cookies();
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => cookieStore.getAll(),
        setAll: (cookiesToSet) => {
          cookiesToSet.forEach(({ name, value, options }) =>
            cookieStore.set(name, value, options)
          );
        },
      },
    }
  );

  let failed = false;
  if (tokenHash && type) {
    const { error } = await supabase.auth.verifyOtp({
      token_hash: tokenHash,
      type: type as "signup" | "email" | "magiclink" | "recovery",
    });
    failed = Boolean(error);
  } else if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    failed = Boolean(error);
  }

  if (failed && !isRecovery) {
    destination.searchParams.set("error_code", "otp_expired");
  }

  // Welcome email once the address is confirmed (deduped per address
  // in lib/email/notify.ts, so the /auth/verified path cannot repeat
  // it). Non-blocking: a mail failure never blocks the redirect.
  if (!failed && !isRecovery && (tokenHash || code)) {
    const { data: userData } = await supabase.auth.getUser();
    const user = userData?.user;
    if (user?.email && (user.email_confirmed_at || user.confirmed_at)) {
      await notifyBestEffort("welcome", (svc) =>
        notifyWelcomeOnce(svc, {
          userId: user.id,
          email: user.email!,
          name: user.user_metadata?.first_name ?? null,
        })
      );
    }
  }

  return NextResponse.redirect(destination);
}
