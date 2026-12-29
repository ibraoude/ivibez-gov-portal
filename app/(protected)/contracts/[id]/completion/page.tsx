"use client";

import { useState } from "react";
import { useRouter, useParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import ProtectedPage from "@/components/auth/ProtectedPage";

const supabase = createClient();

export default function ContractCompletionPage() {
  return (
    <ProtectedPage>
      <CompletionForm />
    </ProtectedPage>
  );
}

function CompletionForm() {
  const router = useRouter();
  const params = useParams();
  const contractId = params.id as string;

  const [report, setReport] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();

    try {
      setLoading(true);

      // Through contracts_visible: an assigned member has no base-table
      // SELECT, so a base UPDATE would silently match 0 rows. The view
      // trigger re-checks assignment; .select() proves a row changed.
      const { data: updatedRows, error } = await supabase
        .from("contracts_visible")
        .update({
          status: "work_submitted",
          deliverables_submitted: true,
          submitted_at: new Date().toISOString(),
        })
        .eq("id", contractId)
        .select("id");

      if (error) {
        alert(error.message);
        return;
      }
      if (!updatedRows?.length) {
        alert("That contract is not assigned to you, so nothing was submitted.");
        return;
      }

      router.replace(`/contracts/${contractId}`);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="w-full min-w-0">

      <h1 className="mb-6 text-2xl font-bold tracking-tight text-[#0a1f44]">
        Submit Contract Completion
      </h1>

      <form onSubmit={handleSubmit} className="space-y-6">

        <div>
          <label htmlFor="completion-report" className="text-sm font-medium">
            Completion Report
          </label>

          <textarea id="completion-report"
            value={report}
            onChange={(e) => setReport(e.target.value)}
            className="mt-1 w-full border rounded-lg p-3"
            rows={5}
          />
        </div>

        <div>
          <label htmlFor="deliverables" className="text-sm font-medium">
            Deliverables
          </label>

          <input id="deliverables"
            type="file"
            multiple
            onChange={(e) =>
              setFiles(Array.from(e.target.files || []))
            }
          />
        </div>

        <button
          disabled={loading}
          className="rounded-lg bg-[#0a1f44] text-white px-4 py-2"
        >
          {loading ? "Submitting..." : "Submit for Review"}
        </button>

      </form>
    </div>
  );
}