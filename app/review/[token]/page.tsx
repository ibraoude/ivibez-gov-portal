import type { Metadata } from "next";
import { ReviewClient } from "./ReviewClient";

// Secure review landing page: /review/[token] — no account needed.
// The token in the URL is the credential, so never index this route.
export const metadata: Metadata = {
  title: "How did we do?",
  description:
    "Share a quick star rating and comment about your iVIbeZ Solutions service through your secure link. No account needed.",
  robots: {
    index: false,
    follow: false,
    googleBot: { index: false, follow: false },
  },
};

export default async function ReviewPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  return <ReviewClient token={token} />;
}
