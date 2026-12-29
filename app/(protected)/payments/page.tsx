"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import ProtectedPage from "@/components/auth/ProtectedPage";
import { useProfile } from "@/app/components/backoffice/shared";
import { displayName } from "@/lib/display-name";
import { notifyStatusEmail } from "@/lib/email/notify-client";

const supabase = createClient();

type Payment = {
  id: string;
  amount: number | null;
  payment_status: string | null;
  paid_at: string | null;
  vendor_id: string | null;
  contract_id: string | null;
  contracts: {
    contract_number: string | null;
  } | null;
  // Vendor name from profiles_directory; email/company only for admin
  // or the vendor themselves (0016: base profiles self/admin-only).
  profiles: {
    full_name: string | null;
    email: string | null;
    company: string | null;
  } | null;
};

function money(n: number | null) {
  if (!n) return "—";

  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(n);
}

function PaymentsPage() {
  const { profile, loading: profileLoading } = useProfile();

  const [payments, setPayments] = useState<Payment[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");

  useEffect(() => {
    if (!profileLoading && profile) loadPayments();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileLoading, profile?.id]);

  async function loadPayments() {

    try {

      setLoading(true);
      setError(null);

      // contract_payments RLS: admin org-wide, manager assigned-contract
      // only, member/vendor none (page gates viewPayouts; vendors use /vendor/payments).
      const { data, error } = await supabase
        .from("contract_payments")
        .select(`
          id,
          amount,
          payment_status,
          paid_at,
          vendor_id,
          contract_id,
          contracts (
            contract_number
          )
        `)
        .order("created_at", { ascending: false });

      if (error) throw error;

      const rows = data || [];
      const vendorIds = Array.from(new Set(rows.map((r) => r.vendor_id).filter(Boolean))) as string[];
      const vendorInfo = new Map<string, NonNullable<Payment["profiles"]>>();
      if (vendorIds.length) {
        const { data: people } = await supabase
          .from("profiles_directory")
          .select("id, full_name, first_name, last_name")
          .in("id", vendorIds);
        (people ?? []).forEach((person) => vendorInfo.set(person.id, {
          full_name: displayName(person, "Unknown Vendor"),
          email: null,
          company: null,
        }));
        // Email/company: admin (any vendor) or vendor viewing their own.
        const emailIds = profile?.isAdmin
          ? vendorIds
          : vendorIds.filter((id) => id === profile?.id);
        if (emailIds.length) {
          const { data: details } = await supabase
            .from("profiles")
            .select("id, email, company")
            .in("id", emailIds);
          (details ?? []).forEach((row) => {
            const info = vendorInfo.get(row.id) ?? { full_name: null, email: null, company: null };
            info.email = row.email;
            info.company = row.company;
            vendorInfo.set(row.id, info);
          });
        }
      }
      setPayments(rows.map((r) => ({
        ...r,
        profiles: r.vendor_id ? vendorInfo.get(r.vendor_id) ?? null : null,
      })) as unknown as Payment[]);

    } catch (err: any) {

      console.error("Failed to load payments:", err);
      setError(err.message || "Failed to load payments");

    } finally {

      setLoading(false);

    }
  }

  async function markPaid(paymentId: string) {

    try {

      setSaving(paymentId);

      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!user) throw new Error("User not authenticated");

      const { error } = await supabase
        .from("contract_payments")
        .update({
          payment_status: "paid",
          paid_at: new Date().toISOString(),
          paid_by: user.id,
        })
        .eq("id", paymentId);

      if (error) throw error;

      // Keep the contract's own payment_status in sync — the Approve
      // Contractor Payouts queue reads contracts, this page reads
      // contract_payments; updating only one left the other pending.
      const row = payments.find((p) => p.id === paymentId);
      if (row?.contract_id) {
        await supabase.from("contracts_visible").update({
          payment_status: "paid",
          paid_at: new Date().toISOString(),
          paid_by: user.id,
        }).eq("id", row.contract_id);
      }

      // Email the vendor their contract was paid (no amount; this is
      // a payout TO the vendor, not a client payment receipt).
      notifyStatusEmail("vendor_payment", paymentId);
      await loadPayments();

    } catch (err: any) {

      console.error("Payment update failed:", err);
      alert(err.message || "Payment update failed");

    } finally {

      setSaving(null);

    }
  }

  /* SPLIT DATA WITHOUT useMemo */

  const pendingPayments = payments.filter(
    (p) => p.payment_status === "pending"
  );

  /* FINANCE METRICS */

  const totalPending = pendingPayments.reduce(
    (sum, p) => sum + (p.amount || 0),
    0
  );

  const paidPaymentsTotal = payments
    .filter((p) => p.payment_status === "paid")
    .reduce((sum, p) => sum + (p.amount || 0), 0);

  const now = new Date();
  const paymentsThisMonth = payments
    .filter((p) => {
      if (!p.paid_at) return false;

      const d = new Date(p.paid_at);

      return (
        d.getMonth() === now.getMonth() &&
        d.getFullYear() === now.getFullYear()
      );
    })
    .reduce((sum, p) => sum + (p.amount || 0), 0);

  const paidPayments = payments.filter((p) => {

    if (p.payment_status !== "paid") return false;

    const contract = p.contracts?.contract_number || "";
    const vendor =
      `${p.profiles?.full_name ?? ""} ${p.profiles?.email ?? ""} ${p.profiles?.company ?? ""}`;

    const matchesSearch =
      contract.toLowerCase().includes(search.toLowerCase()) ||
      vendor.toLowerCase().includes(search.toLowerCase());

    const matchesStatus =
      statusFilter === "all" || p.payment_status === statusFilter;

    return matchesSearch && matchesStatus;
  });

  return (
    <div className="w-full min-w-0 space-y-10">

      <h1 className="text-2xl font-bold tracking-tight text-[#0a1f44]">
        Contractor Payouts
      </h1>
      <p className="text-sm text-slate-600">Money OUT — what iVIbeZ pays contractors/vendors for completed contracts. Client money IN is under Billing — Client Invoices. Approve pending payouts under Approve Contractor Payouts.</p>
      {/* FINANCE OVERVIEW */}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">

        <FinanceCard
          title="Pending Liability"
          value={money(totalPending)}
        />

        <FinanceCard
          title="Total Paid"
          value={money(paidPaymentsTotal)}
        />

        <FinanceCard
          title="Paid This Month"
          value={money(paymentsThisMonth)}
        />

      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {/* PENDING PAYMENTS */}

      <section className="space-y-3">

        <h2 className="text-lg font-semibold">
          Pending Payments
        </h2>

        <div className="rounded-xl border bg-white overflow-hidden">

          {loading ? (
            <div className="p-6 text-sm text-gray-500">
              Loading payments...
            </div>
          ) : pendingPayments.length === 0 ? (
            <div className="p-6 text-sm text-gray-500">
              No pending payments.
            </div>
          ) : (

            <table className="w-full text-sm"><caption className="sr-only">Payments table</caption>

              <thead className="bg-gray-50 text-left">
                <tr>
                  <th scope="col" className="px-4 py-3">Contract</th>
                  <th scope="col" className="px-4 py-3">Vendor</th>
                  <th scope="col" className="px-4 py-3">Amount</th>
                  <th scope="col" className="px-4 py-3">Action</th>
                </tr>
              </thead>

              <tbody>

                {pendingPayments.map((p) => (

                  <tr key={p.id} className="border-t">

                    <td className="px-4 py-3">
                      {p.contracts?.contract_number ?? "—"}
                    </td>

                    <td className="px-4 py-3">
                    <div className="font-medium">
                      {p.profiles?.full_name ?? "Unknown Vendor"}
                    </div>
                    <div className="text-xs text-gray-500">
                      {p.profiles?.email ?? "—"}
                    </div>
                    <div className="text-xs text-gray-500">
                      {p.profiles?.company ?? "—"}
                    </div>
                  </td>

                    <td className="px-4 py-3">
                      {money(p.amount)}
                    </td>

                    <td className="px-4 py-3">

                      <button
                        onClick={() => markPaid(p.id)}
                        disabled={saving === p.id}
                        className="rounded-md bg-green-700 px-3 py-1 text-white hover:bg-green-800 disabled:opacity-60"
                      >
                        {saving === p.id ? "Saving..." : "Mark Paid"}
                      </button>

                    </td>

                  </tr>

                ))}

              </tbody>

            </table>

          )}

        </div>

      </section>


      {/* PAYMENT HISTORY */}

      <section className="space-y-3">

        <h2 className="text-lg font-semibold">
          Payment History
        </h2>

        <div className="flex gap-4">

          <input aria-label="Search contract or vendor..."
            placeholder="Search contract or vendor..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="border rounded-md px-3 py-2 text-sm w-64"
          />

          <select aria-label="Status Filter"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="border rounded-md px-3 py-2 text-sm"
          >
            <option value="all">All</option>
            <option value="paid">Paid</option>
          </select>

        </div>

        <div className="rounded-xl border bg-white overflow-hidden">

          {paidPayments.length === 0 ? (
            <div className="p-6 text-sm text-gray-500">
              No payment history found.
            </div>
          ) : (

            <table className="w-full text-sm"><caption className="sr-only">Payments table</caption>

              <thead className="bg-gray-50 text-left">
                <tr>
                  <th scope="col" className="px-4 py-3">Contract</th>
                  <th scope="col" className="px-4 py-3">Vendor</th>
                  <th scope="col" className="px-4 py-3">Amount</th>
                  <th scope="col" className="px-4 py-3">Paid At</th>
                </tr>
              </thead>

              <tbody>

                {paidPayments.map((p) => (

                  <tr key={p.id} className="border-t">

                    <td className="px-4 py-3">
                      {p.contracts?.contract_number ?? "—"}
                    </td>

                    <td className="px-4 py-3">
                    <div className="font-medium">
                      {p.profiles?.full_name ?? "Unknown Vendor"}
                    </div>
                    <div className="text-xs text-gray-500">
                      {p.profiles?.email ?? "—"}
                    </div>
                    <div className="text-xs text-gray-500">
                      {p.profiles?.company ?? "—"}
                    </div>
                  </td>

                    <td className="px-4 py-3">
                      {money(p.amount)}
                    </td>

                    <td className="px-4 py-3">
                      {p.paid_at
                        ? new Date(p.paid_at).toLocaleDateString()
                        : "—"}
                    </td>

                  </tr>

                ))}

              </tbody>

            </table>

          )}

        </div>

      </section>

    </div>
  );
}

export default function Page() {
  return (
    <ProtectedPage permission="viewPayouts">
      <PaymentsPage />
    </ProtectedPage>
  );
}

function FinanceCard({
  title,
  value,
}: {
  title: string;
  value: string;
}) {
  return (
    <div className="bg-white rounded-xl border p-4 shadow-sm">

      <p className="text-sm text-gray-500">
        {title}
      </p>

      <p className="text-xl font-semibold mt-1">
        {value}
      </p>

    </div>
  );
}