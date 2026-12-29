import type { Metadata } from "next";
import { QuoteClient } from "./QuoteClient";

// Signed-link quote page: /quote/[token] — no account needed, the
// client approves or declines here. The token in the URL is the
// credential, so this route must never be indexed or followed.
export const metadata: Metadata = {
  title: "Your quote",
  description:
    "Review, approve or decline your iVIbeZ Solutions quote through your secure link. No account needed.",
  robots: {
    index: false,
    follow: false,
    googleBot: { index: false, follow: false },
  },
};

export default async function QuotePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  return <QuoteClient token={token} />;
}
