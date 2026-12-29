"use client";

// Emailed signed-link invoice: /invoices/pay/[id]?token=… — public
// (proxy.ts exempts this prefix from the back-office gate), no account
// needed. Same view/pay/PDF as /invoice/[token].

import { Suspense, use } from "react";
import { useSearchParams } from "next/navigation";
import { PublicInvoice } from "@/app/components/invoices/PublicInvoice";
import { Empty } from "@/app/components/backoffice/shared";

function PayInvoice({ id }: { id: string }) {
  const token = useSearchParams().get("token") ?? "";
  if (!token) {
    return (
      <main className="mx-auto max-w-3xl p-4 sm:p-6">
        <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
          <Empty text="This invoice link is missing its access token. Use the full link from your email, or contact iVIbeZ Solutions for a new one." />
        </div>
      </main>
    );
  }
  return <PublicInvoice token={token} invoiceId={id} />;
}

export default function PayInvoicePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  return (
    <Suspense fallback={<p className="p-8 text-slate-500">Loading your invoice…</p>}>
      <PayInvoice id={id} />
    </Suspense>
  );
}
