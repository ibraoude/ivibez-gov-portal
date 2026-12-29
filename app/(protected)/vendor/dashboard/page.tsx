"use client";

// Legacy vendor charts dashboard — superseded by the contractor portal
// dashboard at /contractor (assignments, contracts, documents, payouts,
// profile in one place). Route kept alive for old links/bookmarks.
import { useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import ProtectedPage from "@/components/auth/ProtectedPage";
import { Hero, pageWrap, panel, btnGreenLg } from "@/app/components/backoffice/contractor-system";

function Redirect() {
  const router = useRouter();
  useEffect(() => { router.replace("/contractor"); }, [router]);
  return (
    <div className={pageWrap}>
      <Hero eyebrow="Contractor portal" title="Your dashboard moved"
        sub="Assignments, contracts, documents and payouts now live in the contractor portal." />
      <section className={panel} aria-label="Go to contractor portal">
        <p className="text-sm text-slate-600" role="status">Taking you to your contractor portal…</p>
        <Link href="/contractor" className={`${btnGreenLg} mt-4`}>Open contractor portal</Link>
      </section>
    </div>
  );
}

export default function Page() {
  return (
    <ProtectedPage permission="viewContracts">
      <Redirect />
    </ProtectedPage>
  );
}
