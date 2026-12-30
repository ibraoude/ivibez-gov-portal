import { redirect } from "next/navigation";

// /referral is the short alias for the referral system page; a share
// code (?ref=CODE) is carried through so attribution is never lost.
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ ref?: string }>;
}) {
  const { ref } = await searchParams;
  redirect(ref ? `/referral-form?ref=${encodeURIComponent(ref)}` : "/referral-form");
}
