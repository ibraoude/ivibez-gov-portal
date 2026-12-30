"use client";

// My compliance (Part B, contractor view). Own expiry dates only —
// no amounts, no client data. Inside the contractor-allowed path
// prefix (/contractor/*). Nav entry added by parent.
import Link from "next/link";
import { PageHeader } from "@/app/components/backoffice/shared";
import { ComplianceList } from "@/app/components/compliance/ComplianceList";

export default function ContractorCompliancePage() {
  return (
    <div className="w-full">
      <PageHeader
        title="My compliance"
        sub="Your document expiry dates and renewal reminders."
      />
      <p className="mb-4 text-sm">
        <Link href="/contractor" className="font-semibold text-emerald-700 underline">
          ← Back to contractor portal
        </Link>
      </p>
      <ComplianceList mode="own" />
    </div>
  );
}
