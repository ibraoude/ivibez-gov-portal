"use client";
// Contractor contract detail — target of My Contracts list links.
// Reads contracts_visible (0024): vendor_id = me OR contractor_id
// linked to my profile. RLS/view is the authorization; a contract
// not assigned to the signed-in contractor returns no row.
import { use, useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import ProtectedPage from "@/components/auth/ProtectedPage";
import ContractProgress from "@/app/components/contracts/ContractProgress";

type C = Record<string, string | number | boolean | null>;
const money = (n: unknown) =>
  n == null ? "—" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number(n));
const date = (d: unknown) => (d ? new Date(String(d)).toLocaleDateString() : "—");
const label = (s: unknown) => (s ? String(s).replace(/_/g, " ") : "—");

export default function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return (
    <ProtectedPage permission="viewContracts">
      <Detail id={id} />
    </ProtectedPage>
  );
}

function Detail({ id }: { id: string }) {
  const [c, setC] = useState<C | null>(null);
  const [state, setState] = useState<"loading" | "ok" | "missing" | "error">("loading");
  const [error, setError] = useState("");

  useEffect(() => {
    (async () => {
      const supabase = createClient();
      const { data, error } = await supabase
        .from("contracts_visible")
        .select("*")
        .eq("id", id)
        .maybeSingle();
      if (error) { setError(error.message); setState("error"); return; }
      if (!data) { setState("missing"); return; }
      setC(data as C); setState("ok");
    })();
  }, [id]);

  if (state === "loading") return <div className="p-6 text-sm text-gray-500" role="status">Loading contract…</div>;
  if (state !== "ok" || !c)
    return (
      <div className="p-6 space-y-4">
        <Link href="/vendor/contracts" className="text-sm font-semibold text-green-700 underline">← Back to My Contracts</Link>
        <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          {state === "error" ? `Could not load this contract: ${error}` : "This contract was not found, or it is not assigned to your contractor account. If you were just assigned, sign out and back in, then check My Contracts."}
        </div>
      </div>
    );

  const rows: [string, string][] = [
    ["Contract number", label(c.contract_number)],
    ["Entity", [label(c.entity_type ?? c.gov_type), c.entity_name].filter((x) => x && x !== "—").join(" — ") || "—"],
    ["Location", label(c.location)],
    ["Amount", money(c.final_amount)],
    ["Payment terms", label(c.payment_terms)],
    ["Start date", date(c.period_start)],
    ["End date", date(c.period_end)],
    ["Contract status", label(c.status)],
    ["Completion", label(c.completion_status ?? "not_submitted")],
    ["Payment", label(c.payment_status ?? "unpaid")],
  ];
  const canComplete = ["not_submitted", "needs_revision", null].includes(c.completion_status as string | null);

  return (
    <div className="p-6 space-y-6 max-w-3xl">
      <Link href="/vendor/contracts" className="text-sm font-semibold text-green-700 underline">← Back to My Contracts</Link>
      <div>
        <h1 className="text-2xl font-semibold">{String(c.title || "Contract")}</h1>
        <p className="text-sm text-gray-600">{label(c.contract_number)}</p>
      </div>
      <section className="rounded-xl border bg-white shadow p-6 space-y-4">
        <h2 className="font-semibold">Scope of work</h2>
        <p className="text-sm whitespace-pre-wrap">{String(c.contract_description || c.description || "—")}</p>
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 text-sm">
          {rows.map(([k, v]) => (
            <div key={k}><dt className="text-gray-500">{k}</dt><dd className="font-medium capitalize">{v}</dd></div>
          ))}
        </dl>
        {canComplete && (
          <Link href={`/vendor/contracts/${id}/complete`} className="inline-flex min-h-[44px] items-center rounded-lg bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-800">
            {c.completion_status === "needs_revision" ? "Edit & Resubmit Completion" : "Submit Completion"}
          </Link>
        )}
      </section>
      <ContractProgress contractId={id} mode="contractor" />
    </div>
  );
}
