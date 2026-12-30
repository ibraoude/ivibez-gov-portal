"use client";

// Contract billing page (Part B): recurring billing config + invoice
// schedule for one contract. Full-width. Nav entry is added by the
// parent integration; the panel enforces role visibility and the API
// enforces access (admin all, assigned manager only, no amounts for
// employee/client/contractor).
import { use } from "react";
import Link from "next/link";
import { PageHeader } from "@/app/components/backoffice/shared";
import { RecurringBillingPanel } from "@/app/components/billing/RecurringBillingPanel";

export default function ContractBillingPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  return (
    <div className="w-full">
      <PageHeader
        title="Contract billing"
        sub="Recurring invoices, deposit, payment terms and the generation schedule for this contract."
      />
      <p className="mb-4 text-sm">
        <Link href={`/contracts/${id}`} className="font-semibold text-emerald-700 underline">
          ← Back to contract
        </Link>
      </p>
      <RecurringBillingPanel contractId={id} />
    </div>
  );
}
