// app/(public)/accept/page.tsx
//
// Legacy duplicate of /invite/accept. It accepted invitations with a
// different payload, no reCAPTCHA, and always landed on /dashboard —
// one of the paths that stranded invited contractors/clients. Keep the
// route only as a redirect so old links keep working, preserving token.
import { redirect } from "next/navigation";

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
  if (params.returnTo) qs.set("returnTo", params.returnTo);
  redirect(`/invite/accept?${qs.toString()}`);
}
