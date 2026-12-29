"use client";

// Billing = client invoices (money IN). This old page was a read-only
// duplicate of the contractor-payout ledger (contract_payments), which
// caused the Billing/Payments confusion. It now sends everyone to the
// real billing page; contractor money OUT lives at /payments
// (Contractor Payouts) and /contracts/payment-approval
// (Approve Contractor Payouts).
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

export default function BillingRedirectPage() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/invoices");
  }, [router]);
  return (
    <div className="w-full min-w-0">
      <h1 className="text-2xl font-bold tracking-tight text-[#0a1f44]">Billing — Client Invoices</h1>
      <p className="mt-2 text-sm text-slate-600">
        Billing moved to{" "}
        <Link href="/invoices" className="font-semibold underline">
          Billing — Client Invoices
        </Link>
        . Contractor payouts (money out) are under Contractor Payouts.
      </p>
    </div>
  );
}
