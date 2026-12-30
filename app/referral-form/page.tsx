import Link from "next/link";
import PublicShell from "../components/public/PublicShell";
import ReferralForm from "../components/public/ReferralForm";
import { pageMetadata } from "../components/public/PublicPage";

// Upgraded referral system page (0035). The old page was a generic
// lead form that packed seller details into an Inbox message; this is
// the real tracked flow: refer someone, get a shareable code/link, or
// submit through someone else's link (?ref=CODE) — all no-account,
// with a private signed status link emailed to the referrer.
export const metadata = pageMetadata("referral-form");
export const dynamic = "force-dynamic";

function normalizeCode(ref: string | undefined): string | undefined {
  if (!ref) return undefined;
  const code = ref.trim().toUpperCase().replace(/\s+/g, "");
  return /^[A-Z0-9-]{4,32}$/.test(code) ? code : undefined;
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ ref?: string }>;
}) {
  const { ref } = await searchParams;
  const code = normalizeCode(ref);
  return (
    <PublicShell>
      <section className="page-hero">
        <div className="container">
          <div className="section-label on-dark">Referrals</div>
          <h1>{code ? "You were referred to iVIbeZ." : "Refer a seller, earn $500 at closing."}</h1>
          <p className="lead">
            {code
              ? "Tell us what you need — selling a property as-is, facility or janitorial services, or another introduction — and our team will follow up. No account needed."
              : "Know someone who needs to sell, or a business that needs facility services? Refer them with permission, get your own shareable link, and track every referral and reward on a private status page — no account needed."}
          </p>
          <div className="hero-buttons">
            <Link href="/referral-terms" className="btn btn-primary">
              Read the Referral Terms
            </Link>
          </div>
        </div>
      </section>
      <section className="page-body">
        <div className="container grid items-start gap-14 lg:grid-cols-[1.25fr_0.75fr]">
          <div>
            <div className="prose-block">
              <h2>How it works</h2>
              <ul className="rule-list">
                <li>1. Submit the referral, or share your personal referral link.</li>
                <li>2. We contact the seller or client and evaluate — every offer is no-obligation.</li>
                <li>3. Track the status and any reward on your private status page, emailed to you.</li>
                <li>4. For a property seller, you earn $500 when their deal closes and funds.</li>
              </ul>
            </div>
            <div className="prose-block">
              <h2>Referral terms</h2>
              <p>
                The $500 seller referral reward is paid only when a referred
                property deal closes and funds, subject to our{" "}
                <Link href="/referral-terms">referral terms</Link> — including
                eligibility, one reward per property, and no guarantee that
                any property will be purchased. Service-referral rewards, if
                any, are confirmed with you in writing before work begins.
              </p>
            </div>
            <div className="prose-block">
              <h2>Already referred someone?</h2>
              <p>
                Use the private status link in our email to see where each
                referral stands. Lost it? Choose “Get my referral link” in
                the form and we will email you a fresh one.
              </p>
            </div>
          </div>
          <ReferralForm initialCode={code} />
        </div>
      </section>
    </PublicShell>
  );
}
