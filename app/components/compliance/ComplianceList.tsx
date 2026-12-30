"use client";

// ComplianceList — contractor compliance expiry list (Part B).
// mode "staff": admin sees every contractor in the org and can set
// tracked expiry dates; an assigned manager sees only contractors on
// their contracts (API-scoped, reduced fields). mode "own": a
// contractor sees ONLY their own items — no amounts, no client data.
// Reminders (30/14/7/0 days) are sent by the daily cron.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Badge, btnGhost, card, Empty, fmtDate, input, useProfile,
} from "@/app/components/backoffice/shared";
import { invoiceApi } from "@/lib/invoices/invoice";
import {
  complianceState, type ComplianceItem,
} from "@/lib/compliance/compliance";

const PUT_FIELD: Record<string, string> = {
  w9: "w9ExpiryDate",
  agreement: "agreementExpiryDate",
  insurance: "insuranceExpiry",
  license: "licenseExpiry",
};

export function ComplianceList({ mode }: { mode: "staff" | "own" }) {
  const { profile, loading: profileLoading } = useProfile();
  const [items, setItems] = useState<ComplianceItem[]>([]);
  const [scope, setScope] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [filter, setFilter] = useState<"all" | "expired" | "expiring" | "ok">("all");
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await invoiceApi("/api/compliance");
    if (!res.ok) {
      setError(String(res.data.error ?? "Could not load compliance"));
    } else {
      setItems((res.data.items as ComplianceItem[]) ?? []);
      setScope(String(res.data.scope ?? ""));
    }
    setLoaded(true);
  }, []);

  useEffect(() => { if (profile) void load(); }, [profile, load]);

  if (profileLoading || !loaded) {
    return <div className={card}><p className="text-sm text-slate-500">Loading compliance…</p></div>;
  }

  const visible = items.filter(
    (i) => filter === "all" || complianceState(i.days_left) === filter
  );
  const counts = {
    expired: items.filter((i) => i.days_left < 0).length,
    expiring: items.filter((i) => i.days_left >= 0 && i.days_left <= 30).length,
    ok: items.filter((i) => i.days_left > 30).length,
  };
  const isAdminScope = scope === "admin";

  async function saveExpiry(item: ComplianceItem) {
    const field = PUT_FIELD[item.kind];
    if (!field) return;
    const key = `${item.contractor_id}:${item.kind}`;
    const value = edits[key] ?? item.expiry_date;
    setBusy(true); setError(""); setNotice("");
    const res = await invoiceApi("/api/compliance", {
      method: "PUT",
      body: { contractorId: item.contractor_id, [field]: value || null },
    });
    setBusy(false);
    if (!res.ok) { setError(String(res.data.error ?? "Save failed")); return; }
    setNotice(`Expiry date updated for ${item.company_name} — ${item.label}.`);
    void load();
  }

  return (
    <section className={`${card} w-full`} aria-labelledby="compliance-heading">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b-2 border-[#0a1f44] pb-3">
        <div>
          <h2 id="compliance-heading" className="text-lg font-bold text-[#0a1f44]">
            {mode === "own" ? "My compliance documents" : "Contractor compliance expiry"}
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            W-9, agreement, insurance and license expiry dates. Reminders are
            emailed {mode === "own" ? "to you" : "to the contractor and admins"} 30,
            14, 7 and 0 days before expiry.
            {scope === "assigned" && " Showing contractors on contracts assigned to you."}
          </p>
        </div>
        <div className="flex gap-2" role="group" aria-label="Filter by state">
          {(["all", "expired", "expiring", "ok"] as const).map((f) => (
            <button
              key={f} type="button" onClick={() => setFilter(f)}
              className={`${btnGhost} ${filter === f ? "border-[#0a1f44] font-bold text-[#0a1f44]" : ""}`}
              aria-pressed={filter === f}
            >
              {f === "all" ? `All (${items.length})`
                : f === "expired" ? `Expired (${counts.expired})`
                : f === "expiring" ? `Expiring ≤30d (${counts.expiring})`
                : `Current (${counts.ok})`}
            </button>
          ))}
        </div>
      </div>

      {error && <p role="alert" className="mt-4 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      {notice && <p role="status" className="mt-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</p>}

      {visible.length === 0 ? (
        <Empty text={items.length === 0
          ? "No expiry dates are tracked yet. Expiry dates come from approved contractor documents, or an admin can set them on the contractor record."
          : "Nothing in this filter."} />
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                {mode === "staff" && <th className="px-3 py-2">Contractor</th>}
                <th className="px-3 py-2">Document</th>
                <th className="px-3 py-2">Expiry date</th>
                <th className="px-3 py-2">Days left</th>
                <th className="px-3 py-2">State</th>
                <th className="px-3 py-2">Source</th>
                {isAdminScope && <th className="px-3 py-2">Set tracked date</th>}
              </tr>
            </thead>
            <tbody>
              {visible.map((item) => {
                const state = complianceState(item.days_left);
                const key = `${item.contractor_id}:${item.kind}`;
                return (
                  <tr key={key} className="border-b border-slate-100 align-top">
                    {mode === "staff" && (
                      <td className="px-3 py-2">
                        <Link href={`/contractors/${item.contractor_id}`} className="font-semibold text-[#0a1f44] underline">
                          {item.company_name}
                        </Link>
                        {item.contact_name && <span className="block text-xs text-slate-500">{item.contact_name}</span>}
                      </td>
                    )}
                    <td className="px-3 py-2">{item.label}</td>
                    <td className="px-3 py-2">{fmtDate(item.expiry_date)}</td>
                    <td className={`px-3 py-2 font-semibold ${state === "expired" ? "text-red-700" : state === "expiring" ? "text-amber-700" : "text-emerald-700"}`}>
                      {item.days_left < 0 ? `${Math.abs(item.days_left)}d ago` : `${item.days_left}d`}
                    </td>
                    <td className="px-3 py-2">
                      <Badge text={state === "ok" ? "current" : state} />
                    </td>
                    <td className="px-3 py-2 text-slate-500">
                      {item.source === "document" ? "Approved document" : "Contractor record"}
                    </td>
                    {isAdminScope && (
                      <td className="px-3 py-2">
                        {PUT_FIELD[item.kind] ? (
                          <span className="flex items-center gap-2">
                            <input
                              type="date" className={`${input} w-auto`}
                              aria-label={`Tracked expiry for ${item.company_name} ${item.label}`}
                              value={edits[key] ?? item.expiry_date}
                              onChange={(e) => setEdits((s) => ({ ...s, [key]: e.target.value }))}
                            />
                            <button type="button" className={btnGhost} disabled={busy} onClick={() => saveExpiry(item)}>
                              Save
                            </button>
                          </span>
                        ) : (
                          <span className="text-xs text-slate-400">From document only</span>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {mode === "own" && (
        <p className="mt-4 text-sm text-slate-600">
          To renew, upload the new document from your{" "}
          <Link href="/contractor" className="font-semibold text-emerald-700 underline">
            contractor portal
          </Link>{" "}
          and it will be reviewed and approved.
        </p>
      )}
    </section>
  );
}
