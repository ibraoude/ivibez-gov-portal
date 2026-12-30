// Migration 0037 trigger notifications link staff to /bidding/{id};
// the admin/manager bidding UI lives at /bid-opportunities/{id}.
import { redirect } from "next/navigation";

export default async function BiddingRedirect({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  redirect(`/bid-opportunities/${id}`);
}
