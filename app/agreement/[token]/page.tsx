import type { Metadata } from "next";
import { AgreementSignClient } from "./AgreementSignClient";

// Secure e-sign landing page: /agreement/[token] — no account needed.
// The token in the URL is the credential, so never index this route.
export const metadata: Metadata = {
  title: "Sign your subcontractor agreement",
  description:
    "Review and electronically sign your iVIbeZ Solutions subcontractor agreement through your secure link. No account needed.",
  robots: {
    index: false,
    follow: false,
    googleBot: { index: false, follow: false },
  },
};

export default async function AgreementPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  return <AgreementSignClient token={token} />;
}
