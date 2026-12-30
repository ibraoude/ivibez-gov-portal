import type { Metadata } from "next";
import { ClientAgreementSignClient } from "./ClientAgreementSignClient";

// Secure countersign landing page: /client-agreement/[token] — no
// account needed. The token in the URL is the credential, so never
// index this route.
export const metadata: Metadata = {
  title: "Countersign your agreement",
  description:
    "Review and electronically countersign your iVIbeZ Solutions agreement through your secure link. No account needed.",
  robots: {
    index: false,
    follow: false,
    googleBot: { index: false, follow: false },
  },
};

export default async function ClientAgreementPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  return <ClientAgreementSignClient token={token} />;
}
