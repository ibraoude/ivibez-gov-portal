"use client";

import { useSearchParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import Link from "next/link";
import { supabase } from "@/lib/supabase";
import { getRecaptchaToken } from "@/lib/security/recaptcha-client";
import ThemeToggle from "@/components/ThemeToggle";

type Status = "loading" | "needs_auth" | "success" | "already" | "error";

type AcceptInviteResponse = {
  success?: boolean;
  error?: string;
  message?: string;
  role?: string;
  landing?: string;
};

function landingForRole(role?: string | null): string {
  if (role === "vendor" || role === "contractor") return "/contractor";
  if (role === "client") return "/client";
  return "/dashboard";
}

function safeLanding(value: unknown): string | null {
  return typeof value === "string" && value.startsWith("/") && !value.startsWith("//")
    ? value
    : null;
}

function clearStoredInviteToken() {
  try {
    window.localStorage.removeItem("ivibez_invite_token");
  } catch { /* ignore */ }
}

const ALREADY_RE =
  /already accepted|already a member|already belong|already.*(member|organization|organisation)/i;

export default function AcceptInviteClient() {
  const searchParams = useSearchParams();
  const router = useRouter();

  const inviteToken =
    searchParams.get("token")?.trim() ||
    searchParams.get("inviteToken")?.trim() ||
    null;

  const [status, setStatus] = useState<Status>("loading");
  const [message, setMessage] = useState<string>("");
  const [landing, setLanding] = useState<string>("/dashboard");

  const loginHref = inviteToken
    ? `/login?inviteToken=${encodeURIComponent(inviteToken)}`
    : "/login";
  const signupHref = inviteToken
    ? `/signup?inviteToken=${encodeURIComponent(inviteToken)}`
    : "/signup";

  useEffect(() => {
    if (!inviteToken) {
      setStatus("error");
      setMessage("Invalid invitation link.");
      return;
    }

    // Backup copy in case the login/signup/verification round-trip
    // drops the query string; LoginForm recovers it from here.
    try {
      window.localStorage.setItem("ivibez_invite_token", inviteToken);
    } catch { /* ignore */ }

    let cancelled = false;
    let redirectTimer: ReturnType<typeof setTimeout> | undefined;

    const acceptInvitation = async () => {
      try {
        /* CHECK USER SESSION */

        const { data: sessionData, error: sessionError } =
          await supabase.auth.getSession();

        if (sessionError) throw sessionError;

        const session = sessionData.session;

        if (!session) {
          // Do NOT force everyone to signup: existing account holders
          // log in, new invitees create an account. Both paths keep
          // the token attached and come back here to finish accepting.
          if (!cancelled) {
            setStatus("needs_auth");
            setMessage(
              "Log in with the email address this invitation was sent to, or create an account with that email. Your invitation will be completed right after."
            );
          }
          return;
        }

        /* GET RECAPTCHA */

        const captchaToken = await getRecaptchaToken("invite_accept");

        /* CALL API */

        const response = await fetch("/api/invitations/accept", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({
            inviteToken,
            recaptchaToken: captchaToken,
          }),
        });

        const result: AcceptInviteResponse = await response
          .json()
          .catch(() => ({}));

        if (!response.ok) {
          const errorMessage = result.error || "Failed to accept invitation.";

          // Already accepted / already a member is not a dead end:
          // the account is set up, so send them to their portal.
          if (ALREADY_RE.test(errorMessage)) {
            clearStoredInviteToken();
            let portal = safeLanding(result.landing) ?? landingForRole(result.role);
            if (!result.landing && !result.role && session.user?.id) {
              try {
                const { data: profile } = await supabase
                  .from("profiles")
                  .select("role")
                  .eq("id", session.user.id)
                  .maybeSingle();
                portal = landingForRole(profile?.role);
              } catch { /* fall back to /dashboard */ }
            }
            if (!cancelled) {
              setLanding(portal);
              setStatus("already");
              setMessage(
                `${errorMessage} You can go straight to your portal.`
              );
            }
            return;
          }

          // Terminal errors (wrong email / invalid / expired / revoked):
          // drop the localStorage backup so a later plain login does not
          // loop back here. The URL token in the login/signup links
          // below still lets the invited email finish.
          if (/different email|invalid|expired|revoked/i.test(errorMessage)) {
            clearStoredInviteToken();
          }
          throw new Error(errorMessage);
        }

        clearStoredInviteToken();
        const next = safeLanding(result.landing) ?? landingForRole(result.role);

        if (!cancelled) {
          setLanding(next);
          setStatus("success");
          setMessage(result.message || "Invitation accepted successfully.");
          redirectTimer = setTimeout(() => {
            router.push(next);
          }, 1500);
        }
      } catch (error: unknown) {
        const msg =
          error instanceof Error
            ? error.message
            : "Unexpected error occurred while accepting the invitation.";

        if (!cancelled) {
          if (ALREADY_RE.test(msg)) {
            clearStoredInviteToken();
            setStatus("already");
            setMessage(`${msg} You can go straight to your portal.`);
          } else {
            setStatus("error");
            setMessage(msg);
          }
        }
      }
    };

    acceptInvitation();
    return () => {
      cancelled = true;
      if (redirectTimer) clearTimeout(redirectTimer);
    };
  }, [inviteToken, router]);

  const primaryBtn =
    "flex min-h-[44px] w-full items-center justify-center rounded-xl bg-green-700 px-4 py-3 font-semibold text-white hover:bg-green-800";
  const secondaryBtn =
    "flex min-h-[44px] w-full items-center justify-center rounded-xl border border-gray-400 px-4 py-3 font-semibold hover:bg-gray-50 dark:border-slate-600 dark:hover:bg-[#0b1220]";

  return (
    <div className="min-h-screen flex flex-col bg-gray-100 text-gray-900 dark:bg-[#0b1220] dark:text-[#e6edf7]">
      <a href="#main-content" className="skip-link">Skip to main content</a>
      <header className="flex w-full items-center justify-end px-4 pt-4 sm:px-6">
        <ThemeToggle />
      </header>
      <main id="main-content" tabIndex={-1} className="mx-auto flex w-full max-w-sm flex-1 items-center px-4 py-10">
      <div className="bg-white p-8 rounded-lg shadow-md w-full text-center dark:bg-[#111c30]">
        <h1 className="text-xl font-bold mb-4">Accept Invitation</h1>
        {status === "loading" && (
          <p role="status" className="text-gray-600">Processing invitation...</p>
        )}

        {status === "needs_auth" && (
          <div role="status">
            <p className="mb-5 text-sm text-gray-700 dark:text-slate-300">{message}</p>
            <div className="space-y-3">
              <Link href={loginHref} className={primaryBtn}>
                I already have an account — Log in
              </Link>
              <Link href={signupHref} className={secondaryBtn}>
                I am new — Create account
              </Link>
            </div>
          </div>
        )}

        {status === "success" && (
          <div role="status">
            <h2 className="text-lg font-semibold mb-2 text-green-700">
              Success
            </h2>
            <p className="mb-5">{message}</p>
            <Link href={landing} className={primaryBtn}>
              Go to your portal
            </Link>
          </div>
        )}

        {status === "already" && (
          <div role="status">
            <h2 className="text-lg font-semibold mb-2 text-green-700">
              You are already set up
            </h2>
            <p className="mb-5">{message}</p>
            <div className="space-y-3">
              <Link href={landing} className={primaryBtn}>
                Go to your portal
              </Link>
              <Link href="/login" className={secondaryBtn}>
                Go to login
              </Link>
            </div>
          </div>
        )}

        {status === "error" && (
          <div role="alert">
            <h2 className="text-lg font-semibold mb-2 text-red-700">
              Error
            </h2>
            <p className="mb-5">{message}</p>
            <div className="space-y-3">
              <Link href={loginHref} className={primaryBtn}>
                Go to login
              </Link>
              {inviteToken && (
                <Link href={signupHref} className={secondaryBtn}>
                  Create account
                </Link>
              )}
            </div>
          </div>
        )}
        <p className="mt-4 text-sm text-gray-600">
          Need help? Call <a href="tel:+13024687119" className="font-semibold text-blue-700 underline">302-468-7119</a>{" "}
          or email <a href="mailto:Contact@ivibezsolutions.com" className="font-semibold text-blue-700 underline">Contact@ivibezsolutions.com</a>
        </p>
      </div>
      </main>
    </div>
  );
}
