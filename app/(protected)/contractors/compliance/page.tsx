"use client";

// Contractor compliance expiry (Part B, staff view). Full-width.
// Admin: all contractors + set tracked dates. Manager: contractors on
// assigned contracts only (API-scoped). Nav entry added by parent.
import Link from "next/link";
import { PageHeader } from "@/app/components/backoffice/shared";
import { ComplianceList } from "@/app/components/compliance/ComplianceList";

export default function ContractorsCompliancePage() {
  return (
    <div className="w-full">
      <PageHeader
        title="Contractor compliance"
        sub="W-9, agreement, insurance and license expiry — reminders at 30/14/7/0 days."
      />
      <p className="mb-4 text-sm">
        <Link href="/contractors" className="font-semibold text-emerald-700 underline">
          ← Back to contractors
        </Link>
      </p>
      <ComplianceList mode="staff" />
    </div>
  );
}
