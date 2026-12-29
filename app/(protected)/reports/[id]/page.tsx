'use client'

import { useEffect, useState } from "react";
import Link from "next/link";
import { supabase } from "@/lib/supabase";
import { useParams } from "next/navigation";

// Visibility (0016): report detail (snapshot includes contract amounts) is
// owner/admin (all) and manager (own generated reports, RLS-scoped) only.
// Members/employees get an access message and the report is not queried
// for them. Platform admins count as owner, matching useProfile.

export default function ReportDetailPage() {
  const params = useParams();
  const reportId = params.id as string;

  const [report, setReport] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [denied, setDenied] = useState(false);

  useEffect(() => {
    const fetchReport = async () => {
      const { data: auth } = await supabase.auth.getUser();
      if (!auth?.user) {
        setDenied(true);
        setLoading(false);
        return;
      }
      const [{ data: profile }, ...adminChecks] = await Promise.all([
        supabase.from("profiles").select("role").eq("id", auth.user.id).maybeSingle(),
        supabase.from("admin_users").select("user_id").eq("user_id", auth.user.id).limit(1).maybeSingle(),
        supabase.from("platform_admins").select("user_id").eq("user_id", auth.user.id).maybeSingle(),
        supabase.from("app_admins").select("user_id").eq("user_id", auth.user.id).maybeSingle(),
      ]);
      const role = adminChecks.some((r) => r.data)
        ? "owner"
        : profile?.role ?? null;
      if (!role || !["owner", "admin", "manager"].includes(role)) {
        setDenied(true);
        setLoading(false);
        return;
      }

      const { data, error } = await supabase
        .from("reports")
        .select("*")
        .eq("id", reportId)
        .single();

      if (!error && data) {
        setReport(data);
      }

      setLoading(false);
    };

    fetchReport();
  }, [reportId]);

  if (loading) return <div className="p-6">Loading report...</div>;

  if (denied) {
    return (
      <div className="w-full min-w-0">
        <h1 className="text-2xl font-bold tracking-tight text-[#0a1f44]">Report</h1>
        <div className="mt-4 rounded-xl border bg-white p-5">
          <p className="text-sm text-gray-600">
            Reports are available to owner, admin, and manager accounts only.
          </p>
          <p className="mt-4 flex flex-wrap gap-3 text-sm">
            <Link href="/my-work" className="font-semibold text-emerald-700 underline">
              My Work
            </Link>
            <Link href="/settings/profile" className="font-semibold text-emerald-700 underline">
              My Profile
            </Link>
          </p>
        </div>
      </div>
    );
  }

  if (!report) return <div className="p-6">Report not found.</div>;

  if (report.status !== "locked") {
    return (
      <div className="p-6 text-red-600">
        This report must be approved and locked before viewing.
      </div>
    );
  }

  const handleDownload = async () => {
    const { data: sessionData } = await supabase.auth.getSession();

    const res = await fetch(`/api/reports/${report.id}/download`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${sessionData.session?.access_token}`,
      },
    });

    if (!res.ok) {
      const err = await res.json();
      alert(err.error || "Download failed");
      return;
    }

    const blob = await res.blob();
    const url = window.URL.createObjectURL(blob);

    const a = document.createElement("a");
    a.href = url;
    a.download = `compliance-report-${report.id}.csv`;
    a.click();

    window.URL.revokeObjectURL(url);
  };

  const handleDownloadPDF = async () => {
    const { data: sessionData } = await supabase.auth.getSession();

    const token = sessionData.session?.access_token;

    if (!token) {
      alert("You are not logged in.");
      return;
    }

    const res = await fetch(`/api/reports/${report.id}/download-pdf`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    if (!res.ok) {
      let errMessage = "PDF download failed";

      const body = await res.text();

      try {
        const data = JSON.parse(body);
        errMessage = data.error || errMessage;
      } catch {
        if (body) errMessage = body;
      }

      alert(errMessage);
      return;
    }

    // Download the PDF
    const blob = await res.blob();
    const url = window.URL.createObjectURL(blob);

    const a = document.createElement("a");
    a.href = url;
    a.download = `report-${report.id}.pdf`;
    a.click();

    window.URL.revokeObjectURL(url);
  };

  return (
    <div className="bg-white rounded-xl shadow-sm p-6 space-y-6">
      <h1 className="text-2xl font-bold tracking-tight text-[#0a1f44]">Report Snapshot</h1>

      <div className="flex justify-between items-center">
        <div className="text-sm text-gray-600">
          Contracts: {report.contract_count}
        </div>

        <button
          onClick={handleDownload}
          className="px-4 py-2 bg-[#0a1f44] text-white rounded-lg hover:bg-[#12306b] text-sm"
        >
          Download JSON
        </button>
        <button
          onClick={handleDownloadPDF}
          className="px-4 py-2 bg-gray-900 text-white rounded-lg hover:bg-black text-sm"
        >
          Download PDF
        </button>
      </div>

      <div className="bg-gray-50 p-4 rounded-lg overflow-auto text-xs max-h-[500px]">
        <pre>{JSON.stringify(report.snapshot, null, 2)}</pre>
      </div>
    </div>
  );
}