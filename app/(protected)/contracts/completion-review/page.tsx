"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import ProtectedPage from "@/components/auth/ProtectedPage";
import { useProfile } from "@/app/components/backoffice/shared";
import { displayName } from "@/lib/display-name";

const supabase = createClient();

type Submission = {
  id: string;
  contract_id: string;
  submitted_at: string | null;
  status: string | null;
  contract_number: string | null;
  title: string | null;
  vendor_name: string | null;
  // Admin-only; never queried for manager/member (0016).
  vendor_email: string | null;
};

function ReviewListPage() {
  const { profile, loading: profileLoading } = useProfile();
  const isAdmin = Boolean(profile?.isAdmin);
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!profileLoading) loadSubmissions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileLoading, isAdmin]);

  async function loadSubmissions() {
    try {
      setLoading(true);
      setError(null);

      // Submissions RLS follows parent-contract visibility (admin org-wide,
      // manager/member assigned). Contract fields come from
      // contracts_visible — a base-table embed returns null for members
      // (no direct SELECT) — and vendor names from profiles_directory.
      // Vendor email is queried only for admins.
      const { data, error } = await supabase
        .from("contract_completion_submissions")
        .select("id, contract_id, status, submitted_at")
        .order("submitted_at", { ascending: false });

      if (error) throw error;

      const rows = data || [];
      const contractIds = Array.from(new Set(rows.map((r) => r.contract_id).filter(Boolean)));
      const contractsById = new Map<string, {
        contract_number: string | null; title: string | null; vendor_id: string | null;
      }>();
      if (contractIds.length) {
        const { data: contracts } = await supabase
          .from("contracts_visible")
          .select("id, contract_number, title, vendor_id")
          .in("id", contractIds);
        (contracts ?? []).forEach((c) => contractsById.set(c.id, c));
      }

      const vendorIds = Array.from(new Set(
        [...contractsById.values()].map((c) => c.vendor_id).filter(Boolean)
      )) as string[];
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

      setSubmissions(rows.map((r) => {
        const contract = contractsById.get(r.contract_id);
        return {
          ...r,
          contract_number: contract?.contract_number ?? null,
          title: contract?.title ?? null,
          vendor_name: contract?.vendor_id
            ? vendorNames.get(contract.vendor_id) ?? "Contractor"
            : null,
          vendor_email: contract?.vendor_id
            ? vendorEmails.get(contract.vendor_id) ?? null
            : null,
        };
      }));
    } catch (err: any) {
      console.error("Failed to load submissions:", err);
      setError(err.message || "Failed to load submissions");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="w-full min-w-0 space-y-6">

      <h1 className="text-2xl font-bold tracking-tight text-[#0a1f44]">
        Completion Reviews
      </h1>

      <div className="rounded-xl border bg-white overflow-hidden">

        {loading && (
          <div className="p-6 text-sm text-gray-500">
            Loading submissions...
          </div>
        )}

        {error && (
          <div className="p-6 text-sm text-red-600">
            {error}
          </div>
        )}

        {!loading && submissions.length === 0 && (
          <div className="p-6 text-sm text-gray-500">
            No completion submissions found.
          </div>
        )}

        {!loading && submissions.length > 0 && (
          <table className="w-full text-sm"><caption className="sr-only">Completion Review table</caption>

            <thead className="bg-gray-50 text-left">

              <tr>
                <th scope="col" className="px-4 py-3">Contract</th>
                <th scope="col" className="px-4 py-3">Contractor</th>
                <th scope="col" className="px-4 py-3">Submitted</th>
                <th scope="col" className="px-4 py-3">Status</th>
                <th scope="col" className="px-4 py-3 text-right">Action</th>
              </tr>

            </thead>

            <tbody>

              {submissions.map((s) => {

                const submittedDate = s.submitted_at
                  ? new Date(s.submitted_at).toLocaleDateString()
                  : "—";

                const vendorName = s.vendor_name || "—";

                return (
                  <tr
                    key={s.id}
                    className="border-t hover:bg-gray-50"
                  >

                    {/* Contract */}
                    <td className="px-4 py-3">

                      <div className="font-medium">
                        {s.contract_number || "—"}
                      </div>

                      <div className="text-gray-500 text-xs">
                        {s.title || ""}
                      </div>

                    </td>

                    {/* Vendor */}
                    <td className="px-4 py-3">

                      <div className="font-medium">
                        {vendorName}
                      </div>

                      <div className="text-gray-500 text-xs">
                        {isAdmin ? s.vendor_email || "" : ""}
                      </div>

                    </td>

                    {/* Submitted */}
                    <td className="px-4 py-3">
                      {submittedDate}
                    </td>

                    {/* Status */}
                    <td className="px-4 py-3">
                      {s.status || "—"}
                    </td>

                    {/* Action */}
                    <td className="px-4 py-3 text-right">

                      <Link
                        href={`/contracts/completion-review/${s.id}`}
                        className="text-emerald-700 hover:underline"
                      >
                        Review
                      </Link>

                    </td>

                  </tr>
                );

              })}

            </tbody>

          </table>
        )}

      </div>

    </div>
  );
}

export default function Page() {

  return (
    <ProtectedPage permission="approveRequests">
      <ReviewListPage />
    </ProtectedPage>
  );
}