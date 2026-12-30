"use client";

// Client agreements: own MSA/SOW agreements, countersigned in-portal
// or from the emailed secure link (signed-link parity). Data is
// scoped server-side by /api/client-agreements.

import Link from "next/link";
import {
  Hero, Notice, ClientSectionNav, ClientPageShell, useClientPortal, clientCan,
  pageWrap, panel, panelTitle, btnOutline,
} from "@/app/components/backoffice/client-system";
import { ClientPortalAgreementsReviews } from "@/app/components/backoffice/client-portal-agreements-reviews";

export default function ClientAgreementsPage() {
  const { profile, scope, loading, isContractor } = useClientPortal();
  return (
    <ClientPageShell loading={loading} isContractor={isContractor} profile={profile}>
      <div className={pageWrap}>
        <Hero eyebrow="Client portal" title="My agreements"
          sub="Master services agreements and statements of work between you and iVIbeZ. Preview the PDF, then countersign here or from the secure link in your email." />
        <ClientSectionNav />
        {scope?.company && !clientCan(scope.myTeamRole, "view_agreements") && (
          <Notice kind="info">
            Your team role does not include company agreements, so only your own
            records appear here.
          </Notice>
        )}
        <ClientPortalAgreementsReviews section="agreements" showEmpty />
        <section className={panel} aria-labelledby="agreements-help">
          <h2 id="agreements-help" className={panelTitle}>After you sign</h2>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            The final countersigned copy is filed in your documents, and
            work under the agreement is tracked on your contracts page
            with progress reports.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Link href="/client/documents" className={btnOutline}>My documents</Link>
            <Link href="/client/contracts" className={btnOutline}>My contracts</Link>
          </div>
        </section>
      </div>
    </ClientPageShell>
  );
}
