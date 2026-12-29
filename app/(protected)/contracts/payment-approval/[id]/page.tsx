"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useParams, useRouter } from "next/navigation";
import { useProfile } from "@/app/components/backoffice/shared";
import { notifyStatusEmail } from "@/lib/email/notify-client";



type Contract = {
  id: string;
  contract_number: string | null;
  title: string | null;
  agreed_payout_amount: number | null;
  vendor_id: string | null;
  payment_status: string | null;
};

export default function Page() {
  // Profile gate inside (member out, manager assigned-only); the old
  // manageOrganization permission excluded managers entirely.
  return <PaymentApprovalPage />;
}
function PaymentApprovalPage() {
  const supabase = createClient();
  const params = useParams();
  const router = useRouter();
  const contractId = params?.id as string;
  const { profile, loading: profileLoading } = useProfile();
  // Amounts: owner/admin org-wide, manager assigned-only, member gated
  // out before any amount query. Amount is the agreed contractor
  // payout (0034), never the contract total / client quote.
  const canApprovePayments = Boolean(profile?.isManager);
  const isManagerOnly = Boolean(profile?.isManagerOnly);

  const [contract, setContract] = useState<Contract | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [reference, setReference] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (profileLoading || !canApprovePayments || !profile) return;
    loadContract();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileLoading, canApprovePayments, profile?.id, contractId]);

  async function loadContract() {
    if (!profile) return;
    let q = supabase
      .from("contracts_visible")
      .select("id, contract_number, title, agreed_payout_amount, vendor_id, payment_status, owner_id")
      .eq("id", contractId);
    // Manager: assigned contracts only (also excludes view rows returned
    // because the manager is the vendor/client on someone else's contract).
    if (isManagerOnly) q = q.eq("owner_id", profile.id);
    const { data } = await q.maybeSingle();
    if (!data) setNotFound(true);
    setContract(data);
  }

  async function markPaid() {
    if (!profile || !contract) return;
    setSaving(true);
    setError("");

    // Through the view write trigger; .select() proves the row changed
    // (a manager on an unassigned contract would match 0 rows).
    const { data: updatedRows, error: updErr } = await supabase
      .from("contracts_visible")
      .update({
        payment_status: "paid",
        paid_at: new Date().toISOString(),
        paid_by: profile.id,
      })
      .eq("id", contractId)
      .select("id");

    if (updErr || !updatedRows?.length) {
      setSaving(false);
      setError(updErr?.message || "That contract is not assigned to you, so it was not marked paid.");
      return;
    }

    // Keep contract_payments in sync — Contractor Payouts / My Payouts
    // read that table; updating only the contract left it pending there.
    await supabase.from("contract_payments").update({
      payment_status: "paid",
      paid_at: new Date().toISOString(),
      paid_by: profile.id,
    }).eq("contract_id", contractId);

    // Email the vendor their contract was paid (no amount).
    notifyStatusEmail("contract_payment", contractId);

    await supabase.from("contract_activity").insert({
      contract_id: contractId,
      actor_id: profile.id,
      actor_email: profile.email,
      activity_type: "payment_marked_paid",
      note: `Payment completed. Ref: ${reference}`,
    });

    setSaving(false);
    router.push("/contracts/payment-approval");
  }

  if (profileLoading) {
    return <div className="p-6 text-sm text-gray-500">Loading…</div>;
  }
  if (!canApprovePayments) {
    return (
      <div className="w-full min-w-0">
        <h1 className="text-2xl font-bold tracking-tight text-[#0a1f44]">Approve Contractor Payout</h1>
        <div className="mt-4 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
          <p className="text-sm text-slate-600">
            Payment approvals are available to owner, admin, and manager
            accounts only. Contracts assigned to you are on the contracts list.
          </p>
        </div>
      </div>
    );
  }
  if (notFound) {
    return (
      <div className="w-full min-w-0">
        <h1 className="text-2xl font-bold tracking-tight text-[#0a1f44]">Approve Contractor Payout</h1>
        <p className="mt-4 text-sm text-slate-600">
          Contract not found{isManagerOnly ? " or not assigned to you" : ""}.
        </p>
      </div>
    );
  }

  return (
    <div className="w-full min-w-0 space-y-6">
      <h1 className="text-2xl font-bold tracking-tight text-[#0a1f44]">Approve Contractor Payout</h1>

      {error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {error}
        </div>
      )}
      <div className="rounded-xl border bg-white p-6 space-y-4">
        <div>
          <div className="text-xs text-gray-500">Contract</div>
          <div className="font-medium">{contract?.contract_number}</div>
        </div>

        <div>
          <div className="text-xs text-gray-500">Agreed contractor payout</div>
          <div className="font-medium">
            {contract?.agreed_payout_amount != null ? `$${contract.agreed_payout_amount.toLocaleString()}` : "Not set — set the contractor cost / assignment payout on the contract first"}
          </div>
        </div>

        <div>
          <label htmlFor="payment-reference" className="text-sm font-medium">Payment Reference</label>
          <input id="payment-reference"
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            className="mt-1 w-full rounded-lg border border-gray-500 px-3 py-2"
            placeholder="ACH / Wire / Check number"
          />
        </div>

        <button
          onClick={markPaid}
          disabled={saving}
          className="rounded-lg bg-green-700 text-white px-4 py-2 hover:bg-green-800"
        >
          {saving ? "Processing..." : "Mark as Paid"}
        </button>
      </div>
    </div>
  );
}