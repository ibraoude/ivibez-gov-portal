// app/(public)/login/page.tsx
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import LoginForm from "./LoginForm";
import { safeRelativePath } from "@/lib/security/safe-redirect";
import type { Metadata } from "next";

// IV-10: distinct page title (was inheriting the homepage title).
export const metadata: Metadata = { title: "Portal Login" };


type LoginSearchParams = {
  inviteToken?: string;
  token?: string;
  returnTo?: string;
  verified?: string;
};

function safeReturnTo(value?: string): string | null {
  // Same-origin relative only (rejects "//host", "/\host", encoded
  // forms); /login itself is blocked to avoid a redirect loop.
  return safeRelativePath(value, { blockedPrefixes: ["/login"] });
}

function inviteTokenFromReturnTo(returnTo: string | null): string | undefined {
  if (!returnTo?.startsWith("/invite/accept")) return undefined;
  const q = returnTo.split("?")[1];
  return q ? new URLSearchParams(q).get("token")?.trim() || undefined : undefined;
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<LoginSearchParams>;
}) {
  const params = await searchParams;

  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const returnTo = safeReturnTo(params.returnTo);
  const inviteToken =
    params.inviteToken?.trim() ||
    params.token?.trim() ||
    inviteTokenFromReturnTo(returnTo) ||
    undefined;

  if (user) {
    // Invitation first: an invited user who just verified/logged in has
    // no org yet *because* the invitation has not been accepted. Sending
    // them to org creation first (the old order) stranded the pending
    // invitation and left them in a portal with no record.
    if (inviteToken) {
      redirect(`/invite/accept?token=${encodeURIComponent(inviteToken)}`);
    }
    if (returnTo?.startsWith("/invite/accept")) {
      redirect(returnTo);
    }

    const { data: profile } = await supabase
      .from("profiles")
      .select("org_id")
      .eq("id", user.id)
      .maybeSingle();

    // If the user has no org, go directly to org creation
    if (!profile?.org_id) {
      redirect("/settings/organizations/new");
    }

    if (returnTo) {
      redirect(returnTo);
    }

    redirect("/dashboard");
  }

  return (
    <LoginForm
      inviteToken={inviteToken}
      defaultReturnTo={returnTo ?? "/dashboard"}
      verified={params.verified === "1"}
    />
  );
}