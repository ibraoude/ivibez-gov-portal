"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import Link from "next/link";
import { useProfile } from "@/app/components/backoffice/shared";
import { displayName } from "@/lib/display-name";

const supabase = createClient();

type Contract = {
  id: string;
  contract_number: string | null;
  title: string | null;
  agreed_payout_amount: number | null;
  payment_status: string | null;
  vendor_id: string | null;
  vendor_name: string | null;
  // Admin-only; never queried for managers (0016).
  vendor_email: string | null;
};

function PaymentApprovalList() {
  const { profile, loading: profileLoading } = useProfile();
  // Payment amounts: owner/admin (org-wide) and manager (assigned
  // contracts only). Members/employees are gated out BEFORE any amount
  // query runs. Amount shown is the AGREED CONTRACTOR PAYOUT
  // (agreed_payout_amount, 0034) — never the contract total.
  const canApprovePayments = Boolean(profile?.isManager); // owner/admin/manager
  const isAdmin = Boolean(profile?.isAdmin);
  const isManagerOnly = Boolean(profile?.isManagerOnly);

  const [pendingContracts, setPendingContracts] = useState<Contract[]>([]);
  const [paidContracts, setPaidContracts] = useState<Contract[]>([]);
  const [search, setSearch] = useState("");

  const [pendingTotal, setPendingTotal] = useState(0);
  const [paidTotal, setPaidTotal] = useState(0);

  useEffect(() => {
    if (profileLoading || !canApprovePayments || !profile) return;
    loadContracts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileLoading, canApprovePayments, profile?.id, isManagerOnly, isAdmin]);

  async function loadContracts() {
    if (!profile) return;
    // contracts_visible scopes rows (admin org-wide, manager assigned);
    // the explicit owner_id filter for managers also excludes rows the
    // view returns because the manager happens to be vendor/client.
    const base = () => {
      let q = supabase
        .from("contracts_visible")
        .select("id, contract_number, title, agreed_payout_amount, payment_status, vendor_id, owner_id, updated_at");
      if (isManagerOnly) q = q.eq("owner_id", profile.id);
      return q;
    };
    const [{ data: pending }, { data: paid }] = await Promise.all([
      base().eq("payment_status", "pending"),
      base().eq("payment_status", "paid").order("updated_at", { ascending: false }).limit(10),
    ]);

    const all = [...(pending ?? []), ...(paid ?? [])];
    const vendorIds = Array.from(new Set(all.map((c) => c.vendor_id).filter(Boolean))) as string[];
    const vendorNames = new Map<string, string>();
    const vendorEmails = new Map<string, string>();
    if (vendorIds.length) {
      const { data: people } = await supabase
        .from("profiles_directory")
        .select("id, full_name, first_name, last_name")
        .in("id", vendorIds);
      (people ?? []).forEach((person) =>
        vendorNames.set(person.id, displayName(person, "Contractor")));
      if (isAdmin) {
        const { data: emails } = await supabase
          .from("profiles")
          .select("id, email")
          .in("id", vendorIds);
        (emails ?? []).forEach((row) => {
          if (row.email) vendorEmails.set(row.id, row.email);
        });
      }
    }
    const decorate = (rows: typeof all): Contract[] => rows.map((c) => ({
      ...c,
      vendor_name: c.vendor_id ? vendorNames.get(c.vendor_id) ?? "Contractor" : null,
      vendor_email: c.vendor_id ? vendorEmails.get(c.vendor_id) ?? null : null,
    }));

    const pendingRows = decorate(pending ?? []);
    const paidRows = decorate(paid ?? []);
    setPendingContracts(pendingRows);
    setPaidContracts(paidRows);
    setPendingTotal(pendingRows.reduce((sum, c) => sum + (c.agreed_payout_amount || 0), 0));
    setPaidTotal(paidRows.reduce((sum, c) => sum + (c.agreed_payout_amount || 0), 0));
  }

  const filteredPaid = paidContracts.filter((c) => {

    const vendorName = (c.vendor_name ?? "").toLowerCase();

    return (
      c.contract_number?.toLowerCase().includes(search.toLowerCase()) ||
      vendorName.includes(search.toLowerCase())
    );

  });

  if (profileLoading) {
    return <div className="p-6 text-sm text-gray-500">Loading…</div>;
  }
  if (!canApprovePayments) {
    return (
      <div className="w-full min-w-0">
        <h1 className="text-2xl font-bold tracking-tight text-[#0a1f44]">Approve Contractor Payouts</h1>
        <div className="mt-4 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
          <p className="text-sm text-slate-600">
            Payment approvals are available to owner, admin, and manager
            accounts only. Contracts assigned to you are on the contracts list.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full min-w-0 space-y-8">

      <h1 className="text-2xl font-bold tracking-tight text-[#0a1f44]">
        Approve Contractor Payouts
      </h1>
      <p className="mt-1 text-sm text-slate-600">Money OUT — approve payment to a contractor/vendor after their completion is approved. Client invoices (money IN) are under Billing — Client Invoices.</p>
      {isManagerOnly && (
        <p className="text-sm text-gray-600">Showing contracts assigned to you.</p>
      )}

      <div className="grid grid-cols-3 gap-4">

        <div className="rounded-xl border p-4 bg-white">
          <div className="text-sm text-gray-500">Pending Contracts</div>
          <div className="text-2xl font-semibold">
            {pendingContracts.length}
          </div>
        </div>

        <div className="rounded-xl border p-4 bg-white">
          <div className="text-sm text-gray-500">Pending agreed payout</div>
          <div className="text-2xl font-semibold">
            ${pendingTotal.toLocaleString()}
          </div>
        </div>

        <div className="rounded-xl border p-4 bg-white">
          <div className="text-sm text-gray-500">Total Paid</div>
          <div className="text-2xl font-semibold">
            ${paidTotal.toLocaleString()}
          </div>
        </div>

      </div>

      {/* Pending Payments */}

      <div className="rounded-xl border bg-white overflow-hidden">

        <div className="px-4 py-3 border-b font-medium">
          Pending Approve Contractor Payouts
        </div>

        <table className="w-full text-sm"><caption className="sr-only">Approve Contractor Payout table</caption>

          <thead className="bg-gray-50 text-left">
            <tr>
              <th scope="col" className="px-4 py-3">Contract</th>
              <th scope="col" className="px-4 py-3">Contractor</th>
              <th scope="col" className="px-4 py-3">Amount</th>
              <th scope="col" className="px-4 py-3">Status</th>
              <th scope="col" className="px-4 py-3 text-right"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>

          <tbody>

            {pendingContracts.map((c) => {

              const vendorName = c.vendor_name ?? "—";

              return (
                <tr key={c.id} className="border-t">

                  <td className="px-4 py-3">

                    <div className="font-medium">
                      {c.contract_number}
                    </div>

                    <div className="text-xs text-gray-500">
                      {c.title}
                    </div>

                  </td>

                  <td className="px-4 py-3">

                    <div className="font-medium">
                      {vendorName}
                    </div>

                    <div className="text-xs text-gray-500">
                      {isAdmin ? c.vendor_email ?? "" : ""}
                    </div>

                  </td>

                  <td className="px-4 py-3">
                    {c.agreed_payout_amount != null ? `$${c.agreed_payout_amount.toLocaleString()}` : "Not set"}
                  </td>

                  <td className="px-4 py-3">
                    {c.payment_status}
                  </td>

                  <td className="px-4 py-3 text-right">

                    <Link
                      href={`/contracts/payment-approval/${c.id}`}
                      className="text-emerald-700 hover:underline"
                    >
                      Approve Payment
                    </Link>

                  </td>

                </tr>
              );

            })}

            {pendingContracts.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-6 text-center text-gray-500">
                  No pending payments.
                </td>
              </tr>
            )}

          </tbody>

        </table>

      </div>


      {/* Paid Contracts */}

      <div className="space-y-3">

        <div className="flex items-center justify-between">

          <h2 className="text-lg font-semibold">
            Recently Paid
          </h2>

          <input aria-label="Search paid contracts..."
            type="text"
            placeholder="Search paid contracts..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="border rounded px-3 py-1 text-sm"
          />

        </div>

        <div className="rounded-xl border bg-white overflow-hidden">

          <table className="w-full text-sm"><caption className="sr-only">Approve Contractor Payout table</caption>

            <thead className="bg-gray-50 text-left">

              <tr>
                <th scope="col" className="px-4 py-3">Contract</th>
                <th scope="col" className="px-4 py-3">Contractor</th>
                <th scope="col" className="px-4 py-3">Amount</th>
                <th scope="col" className="px-4 py-3">Status</th>
              </tr>

            </thead>

            <tbody>

              {filteredPaid.map((c) => {

                const vendorName = c.vendor_name ?? "—";

                return (
                  <tr key={c.id} className="border-t">

                    <td className="px-4 py-3">

                      <div className="font-medium">
                        {c.contract_number}
                      </div>

                      <div className="text-xs text-gray-500">
                        {c.title}
                      </div>

                    </td>

                    <td className="px-4 py-3">

                      <div className="font-medium">
                        {vendorName}
                      </div>

                      <div className="text-xs text-gray-500">
                        {isAdmin ? c.vendor_email ?? "" : ""}
                      </div>

                    </td>

                    <td className="px-4 py-3">
                      {c.agreed_payout_amount != null ? `$${c.agreed_payout_amount.toLocaleString()}` : "Not set"}
                    </td>

                    <td className="px-4 py-3">
                      {c.payment_status}
                    </td>

                  </tr>
                );

              })}

              {filteredPaid.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-4 py-6 text-center text-gray-500">
                    No paid contracts found.
                  </td>
                </tr>
              )}

            </tbody>

          </table>

        </div>

      </div>

    </div>
  );
}

export default function Page() {
  // No ProtectedPage manageOrganization gate: that excluded managers.
  // PaymentApprovalList gates by profile (member out, manager assigned).
  return <PaymentApprovalList />;
}