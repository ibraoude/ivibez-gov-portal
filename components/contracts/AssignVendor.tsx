"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useProfile } from "@/app/components/backoffice/shared";
import { displayName } from "@/lib/display-name";

const supabase = createClient();

type Vendor = {
  id: string;
  // Admin-only (this component renders for admins only and gates itself);
  // names come from profiles_directory.
  email: string | null;
  full_name: string | null;
  first_name: string | null;
  last_name: string | null;
};

export default function AssignVendor({
  contractId,
  mode = "assign",
}: {
  contractId: string;
  mode?: "assign" | "change";
}) {
  const { profile, loading: profileLoading } = useProfile();
  const isAdmin = Boolean(profile?.isAdmin);
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [selected, setSelected] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    // Vendor assignment is admin-only; query nothing for anyone else.
    if (!profileLoading && isAdmin) loadVendors();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileLoading, isAdmin]);

  async function loadVendors() {
    setLoading(true);

    // Names from profiles_directory; emails from base profiles, which
    // only admins can read for other people (0016) — and this component
    // only loads for admins.
    const { data, error } = await supabase
      .from("profiles_directory")
      .select("id,full_name,first_name,last_name")
      .eq("role", "vendor")
      .order("first_name");

    if (!error) {
      const rows = (data ?? []) as Omit<Vendor, "email">[];
      const emails = new Map<string, string>();
      if (rows.length) {
        const { data: emailRows } = await supabase
          .from("profiles")
          .select("id,email")
          .in("id", rows.map((r) => r.id));
        (emailRows ?? []).forEach((r) => { if (r.email) emails.set(r.id, r.email); });
      }
      setVendors(rows.map((r) => ({ ...r, email: emails.get(r.id) ?? null })));
    }

    setLoading(false);
  }

  async function assignVendor() {
    if (!selected) {
      alert("Please select a vendor first.");
      return;
    }

    setSaving(true);

    const { data: updatedRows, error } = await supabase
      .from("contracts_visible")
      .update({ vendor_id: selected })
      .eq("id", contractId)
      .select("id");

    setSaving(false);

    if (error) {
      alert(error.message);
      return;
    }
    if (!updatedRows?.length) {
      alert("Contract not found, so the vendor was not assigned.");
      return;
    }

    alert(mode === "change" ? "Vendor updated successfully" : "Vendor assigned successfully");

    // refresh page so vendor card updates
    window.location.reload();
  }

  if (!profileLoading && !isAdmin) return null;

  return (
    <div className="border rounded-lg p-4 space-y-4">
      <h3 className="font-semibold text-gray-900 dark:text-white">
        {mode === "change" ? "Change Vendor" : "Assign Vendor"}
      </h3>

      {loading ? (
        <div className="text-sm text-gray-500">Loading vendors...</div>
      ) : (
        <select aria-label="Selected"
          value={selected}
          onChange={(e) => setSelected(e.target.value)}
          className="border rounded p-2 w-full dark:bg-black"
        >
          <option value="">Select vendor</option>

          {vendors.map((v) => (
            <option key={v.id} value={v.id}>
              {displayName(v, "Vendor")}{v.email ? ` (${v.email})` : ""}
            </option>
          ))}
        </select>
      )}

      <button
        onClick={assignVendor}
        disabled={saving || !selected}
        className="bg-[#0a1f44] text-white px-4 py-2 rounded disabled:opacity-50"
      >
        {saving
          ? "Saving..."
          : mode === "change"
          ? "Update Vendor"
          : "Assign Vendor"}
      </button>
    </div>
  );
}