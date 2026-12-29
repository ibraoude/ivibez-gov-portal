import type { Metadata } from "next";
import { AccessClient } from "./AccessClient";

// Signed-link landing page: /access/[token] — no account needed.
// The token in the URL is the credential, so this route must never be
// indexed or followed by search engines.
export const metadata: Metadata = {
  title: "Secure access",
  description:
    "View and respond to your iVIbeZ Solutions request, contract, proposal, or document through your secure link. No account needed.",
  robots: {
    index: false,
    follow: false,
    googleBot: { index: false, follow: false },
  },
};

export default async function AccessPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  return <AccessClient token={token} />;
}
