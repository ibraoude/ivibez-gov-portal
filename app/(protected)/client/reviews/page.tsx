"use client";

// Client reviews: open review requests (star rating in-portal or via
// the emailed secure link) and reviews already submitted. Public
// display needs the client's consent plus iVIbeZ approval — nothing
// is published automatically.

import Link from "next/link";
import {
  Hero, Notice, ClientSectionNav, ClientPageShell, useClientPortal, clientCan,
  pageWrap, panel, panelTitle, btnOutline,
} from "@/app/components/backoffice/client-system";
import { ClientPortalAgreementsReviews } from "@/app/components/backoffice/client-portal-agreements-reviews";

export default function ClientReviewsPage() {
  const { profile, scope, loading, isContractor } = useClientPortal();
  return (
    <ClientPageShell loading={loading} isContractor={isContractor} profile={profile}>
      <div className={pageWrap}>
        <Hero eyebrow="Client portal" title="Reviews"
          sub="Tell us how we did after completed work. A star rating and a short comment help us improve." />
        <ClientSectionNav />
        {scope?.company && !clientCan(scope.myTeamRole, "view_reviews") && (
          <Notice kind="info">
            Your team role does not include company reviews, so only your own
            records appear here.
          </Notice>
        )}
        <ClientPortalAgreementsReviews section="reviews" showEmpty />
        <section className={panel} aria-labelledby="reviews-help">
          <h2 id="reviews-help" className={panelTitle}>How reviews are used</h2>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            Reviews stay internal unless you check the public-display
            consent box, and even then iVIbeZ approves each review
            before it appears publicly. Completed work and its progress
            reports stay on your contracts page either way.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Link href="/client/contracts" className={btnOutline}>My contracts</Link>
            <Link href="/reviews" className={btnOutline}>Public reviews</Link>
          </div>
        </section>
      </div>
    </ClientPageShell>
  );
}
