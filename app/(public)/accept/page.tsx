// app/(public)/accept/page.tsx
//
// Legacy duplicate of /invite/accept. It accepted invitations with a
// different payload, no reCAPTCHA, and always landed on /dashboard —
// one of the paths that stranded invited contractors/clients. Keep the
// route only as a redirect so old links keep working, preserving token.
import { redirect } from "next/navigation";
import { safeRelativePath } from "@/lib/security/safe-redirect";

export const dynamic = "force-dynamic";

type Props = {
  searchParams: Promise<{
    token?: string;
    inviteToken?: string;
    returnTo?: string;
  }>;
};

export default async function AcceptInvitePage({ searchParams }: Props) {
  const params = await searchParams;
  const token = (params.token ?? params.inviteToken ?? "").trim();

  if (!token) {
    redirect("/invite/accept");
  }

  const qs = new URLSearchParams({ token });
  const returnTo = safeRelativePath(params.returnTo);
  if (returnTo) qs.set("returnTo", returnTo);
  redirect(`/invite/accept?${qs.toString()}`);
}
