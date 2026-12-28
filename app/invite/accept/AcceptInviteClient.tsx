"use client";

import { useSearchParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { getRecaptchaToken } from "@/lib/security/recaptcha-client";
import ThemeToggle from "@/components/ThemeToggle";

type Status = "loading" | "success" | "error";

type AcceptInviteResponse = {
  success?: boolean;
  error?: string;
};

export default function AcceptInviteClient() {
  const searchParams = useSearchParams();
  const router = useRouter();

  const inviteToken = searchParams.get("token");

  const [status, setStatus] = useState<Status>("loading");
  const [message, setMessage] = useState<string>("");

  useEffect(() => {
    if (!inviteToken) {
      setStatus("error");
      setMessage("Invalid invitation link.");
      return;
    }

    const acceptInvitation = async () => {
      try {
        /* CHECK USER SESSION */

        const { data: sessionData, error: sessionError } =
          await supabase.auth.getSession();

        if (sessionError) throw sessionError;

        const session = sessionData.session;

        if (!session) {
          router.push(`/signup?inviteToken=${inviteToken}`);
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

        const result: AcceptInviteResponse = await response.json();

        if (!response.ok) {
          throw new Error(result.error || "Failed to accept invitation.");
        }

        setStatus("success");
        setMessage("Invitation accepted successfully.");

        setTimeout(() => {
          router.push("/dashboard");
        }, 1500);
      } catch (error: unknown) {
        const msg =
          error instanceof Error
            ? error.message
            : "Unexpected error occurred while accepting the invitation.";

        setStatus("error");
        setMessage(msg);
      }
    };

    acceptInvitation();
  }, [inviteToken, router]);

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

        {status === "success" && (
          <div role="status">
            <h2 className="text-lg font-semibold mb-2 text-green-700">
              Success
            </h2>
            <p>{message}</p>
          </div>
        )}

        {status === "error" && (
          <div role="alert">
            <h2 className="text-lg font-semibold mb-2 text-red-700">
              Error
            </h2>
            <p>{message}</p>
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