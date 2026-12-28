"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import ProtectedPage from "@/components/auth/ProtectedPage";

type Organization = {
  id: string;
  name: string;
};

export default function OrganizationOnboarding(props: {
  user: { id: string; email?: string | null };
}) {
  return (
    <ProtectedPage>
      <OrganizationOnboardingContent {...props} />
    </ProtectedPage>
  );
}

function OrganizationOnboardingContent({
  user,
}: {
  user: { id: string; email?: string | null };
}) {
  const supabase = createClient();
  const [orgs, setOrgs] = useState<Organization[]>([]);
  const [selectedOrg, setSelectedOrg] = useState("");
  const [loadingOrgs, setLoadingOrgs] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    async function loadOrgs() {
      setLoadingOrgs(true);
      setError(null);

      const { data, error } = await supabase
        .from("organizations")
        .select("id, name")
        .order("name", { ascending: true });

      if (error) {
        setError(error.message);
        setOrgs([]);
      } else {
        setOrgs((data ?? []) as Organization[]);
      }

      setLoadingOrgs(false);
    }

    loadOrgs();
  }, []);

  async function requestJoin() {
    if (!selectedOrg) {
      setError("Please select an organization first.");
      return;
    }

    setSubmitting(true);
    setError(null);
    setMessage(null);

    let notifyRes: Response | undefined;
    const { error } = await supabase
      .from("membership_requests")
      .insert({
      user_id:user.id,
      org_id:selectedOrg
      });

      if (!error) {

        const { data: { session } } = await supabase.auth.getSession();
        notifyRes = await fetch("/api/membership-request/notify",{
          method:"POST",
          headers:{
            "Content-Type":"application/json",
            ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
          },
          body: JSON.stringify({
            org_id:selectedOrg,
            user_id:user.id
          })
        });

      }

    setSubmitting(false);

    if (error) {
      setError(error.message);
      return;
    }

    const notifyBody = await notifyRes?.json().catch(() => null);
    setMessage(notifyBody?.emailStatus === "sent"
      ? "Request sent. The organization owner has been notified by email and must approve your membership."
      : "Request saved. The organization owner must approve your membership. (Email notification status: " + (notifyBody?.emailStatus ?? "unknown") + ")");
  }

  return (
    <div className="max-w-2xl mx-auto mt-12 bg-white dark:bg-white/5 rounded-xl border border-gray-200 dark:border-white/10 shadow-sm p-8">
      <h2 className="text-2xl font-semibold text-gray-900 dark:text-white mb-2">
        Join an Organization
      </h2>
      <p className="text-sm text-gray-600 dark:text-gray-300 mb-8">
        Your account is active, but it is not attached to an organization yet.
        Organizations are created by the platform admin only — request to join
        an existing organization below, or accept an invitation if one was
        sent to your email.
      </p>

      {error && (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {message && (
        <div className="mb-4 rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-700">
          {message}
        </div>
      )}

      <div className="mb-8">
        <label htmlFor="select-an-existing-organization" className="block text-sm font-medium text-gray-700 dark:text-gray-200 mb-2">
          Select an existing organization
        </label>

        <select id="select-an-existing-organization"
          value={selectedOrg}
          onChange={(e) => setSelectedOrg(e.target.value)}
          className="w-full rounded-lg border border-gray-500 px-3 py-2 text-sm bg-white dark:bg-black/20"
          disabled={loadingOrgs || submitting}
        >
          <option value="">Choose organization</option>
          {orgs.map((org) => (
            <option key={org.id} value={org.id}>
              {org.name}
            </option>
          ))}
        </select>

        <button
          onClick={requestJoin}
          disabled={submitting || loadingOrgs}
          className="mt-3 w-full rounded-lg bg-blue-600 px-4 py-2 text-white hover:bg-blue-700 disabled:opacity-60"
        >
          {submitting ? "Sending Request..." : "Request to Join"}
        </button>
      </div>

      <div className="border-t pt-8 border-gray-200 dark:border-white/10 space-y-3 text-sm text-gray-600 dark:text-gray-300">
        <p>
          <span className="font-medium text-gray-700 dark:text-gray-200">
            Contractors / vendors:
          </span>{" "}
          you don&apos;t need an organization of your own —{" "}
          <Link href="/contractor-apply" className="text-blue-600 hover:underline">
            apply to work with us as a contractor
          </Link>{" "}
          and we&apos;ll review your application.
        </p>
        <p>
          <span className="font-medium text-gray-700 dark:text-gray-200">
            Clients:
          </span>{" "}
          your account is set up by our team — if you were expecting access,
          check your email for an invitation, or request to join above and
          we&apos;ll approve you as a client.
        </p>
        <p>
          Need a new organization created? Only the platform admin can create
          organizations — contact us and we&apos;ll set it up for you.
        </p>
      </div>
    </div>
  );
}
