"use client";
// Contractor contract detail — target of My Contracts list links.
// Reads contracts_visible (0024) scoped HERE to vendor_id = me OR
// contractor_id = my contractor record (0037): being the client_id
// on someone else's contract must never open it in the contractor
// portal. Explicit safe columns only — no client email/ids,
// proposal/request/CRM links or internal amounts.
import { use, useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import ProtectedPage from "@/components/auth/ProtectedPage";
import ContractProgress from "@/app/components/contracts/ContractProgress";
import { Badge } from "@/app/components/backoffice/shared";
import {
  Hero, Kpi, Notice, ProgressBar, btnGreenLg, btnOutline,
  money, fmtDate, pageWrap, panel, panelTitle,
} from "@/app/components/backoffice/contractor-system";

type C = Record<string, string | number | boolean | null>;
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
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { setState("missing"); return; }
      const { data: own } = await supabase
        .from("contractors").select("id").eq("profile_id", user.id).maybeSingle();
      const { data, error: err } = await supabase
        .from("contracts_visible")
        .select("id,contract_number,title,description,contract_description,agreed_payout_amount,status,completion_status,payment_status,progress_percentage,period_start,period_end,location,entity_name,entity_type,gov_type,payment_terms,created_at")
        .eq("id", id)
        .or(own ? `vendor_id.eq.${user.id},contractor_id.eq.${own.id}` : `vendor_id.eq.${user.id}`)
        .maybeSingle();
      if (err) { setError(err.message); setState("error"); return; }
      if (!data) { setState("missing"); return; }
      setC(data as C); setState("ok");
    })();
  }, [id]);

  if (state === "loading")
    return (
      <div className={pageWrap}>
        <section className={panel}><p className="text-sm text-slate-500" role="status">Loading contract…</p></section>
      </div>
    );

  if (state !== "ok" || !c)
    return (
      <div className={pageWrap}>
        <Hero eyebrow="My Contracts" title="Contract not available"
          sub="This contract could not be opened from your login."
          actions={<Link href="/vendor/contracts" className={btnOutline}>← Back to My Contracts</Link>} />
        <Notice kind="error">
          {state === "error"
            ? `Could not load this contract: ${error}`
            : "This contract was not found, or it is not assigned to your contractor account. If you were just assigned, sign out and back in, then check My Contracts."}
        </Notice>
      </div>
    );

  const completion = String(c.completion_status ?? "not_submitted");
  const canComplete = ["not_submitted", "needs_revision"].includes(completion);
  const progress = Number(c.progress_percentage ?? 0);
  const facts: [string, string][] = [
    ["Contract number", label(c.contract_number)],
    ["Entity", [label(c.entity_type ?? c.gov_type), c.entity_name].filter((x) => x && x !== "—").join(" — ") || "—"],
    ["Location", label(c.location)],
    ["Payment terms", label(c.payment_terms)],
    ["Start date", fmtDate(c.period_start as string | null)],
    ["End date", fmtDate(c.period_end as string | null)],
    ["Contract status", label(c.status)],
    ["Completion", label(completion)],
    ["Payment", label(c.payment_status ?? "unpaid")],
    ["Created", fmtDate(c.created_at as string | null)],
  ];

  return (
    <div className={pageWrap}>
      <Hero
        eyebrow={label(c.contract_number) === "—" ? "My Contracts" : `Contract ${label(c.contract_number)}`}
        title={String(c.title || "Contract")}
        sub={[c.entity_name, c.location].filter(Boolean).join(" · ") || undefined}
        actions={<>
          <Link href="/vendor/contracts" className={btnOutline}>← My Contracts</Link>
          {canComplete && (
            <Link href={`/vendor/contracts/${id}/complete`} className={btnGreenLg}>
              {completion === "needs_revision" ? "Edit & resubmit completion" : "Submit completion"}
            </Link>
          )}
        </>}>
        <div className="flex flex-wrap gap-1.5" aria-label="Contract statuses">
          {c.status ? <Badge text={String(c.status)} /> : null}
          <Badge text={completion} />
          <Badge text={String(c.payment_status ?? "unpaid")} />
        </div>
      </Hero>

      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4" aria-label="Contract summary">
        <Kpi label="Your agreed payout" value={money(c.agreed_payout_amount as number | null)} tone="green" hint="Only the amount agreed for your part" />
        <Kpi label="Progress" value={`${Math.max(0, Math.min(100, Math.round(progress)))}%`}
          hint="From your latest progress update" />
        <Kpi label="Period"
          value={c.period_start || c.period_end
            ? `${fmtDate(c.period_start as string | null)} – ${fmtDate(c.period_end as string | null)}`
            : "—"} />
        <Kpi label="Payment" value={label(c.payment_status ?? "unpaid")}
          tone={c.payment_status === "paid" ? "green" : "amber"}
          hint={completion === "approved" ? "Completion approved"
            : canComplete ? "Submit completion to start payment"
            : "Completion under review"} />
      </div>

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,420px)]">
        <section className={panel} aria-labelledby="contract-scope">
          <h2 id="contract-scope" className={panelTitle}>Scope of work</h2>
          <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-700">
            {String(c.contract_description || c.description || "No scope description on file.")}
          </p>
          <div className="mt-5">
            <ProgressBar value={progress} label="Overall progress" />
          </div>
          {canComplete ? (
            <div className="mt-5 rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
              <p className="text-sm font-semibold text-emerald-900">
                {completion === "needs_revision"
                  ? "iVIbeZ asked for changes to your completion submission."
                  : "Finished the work?"}
              </p>
              <p className="mt-1 text-sm text-emerald-900">
                Submit completion with your deliverables so iVIbeZ can review and release payment.
              </p>
              <Link href={`/vendor/contracts/${id}/complete`} className={`${btnGreenLg} mt-3`}>
                {completion === "needs_revision" ? "Edit & resubmit completion" : "Submit completion"}
              </Link>
            </div>
          ) : completion === "submitted" ? (
            <p className="mt-5 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900" role="status">
              Completion submitted — iVIbeZ is reviewing it. You will see the outcome here.
            </p>
          ) : completion === "approved" ? (
            <p className="mt-5 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-semibold text-emerald-900" role="status">
              Completion approved.
            </p>
          ) : null}
        </section>

        <section className={panel} aria-labelledby="contract-facts">
          <h2 id="contract-facts" className={panelTitle}>Contract details</h2>
          <dl className="mt-3 divide-y divide-slate-100">
            {facts.map(([k, v]) => (
              <div key={k} className="grid grid-cols-[minmax(0,140px)_minmax(0,1fr)] gap-3 py-2.5 text-sm">
                <dt className="font-medium text-slate-500">{k}</dt>
                <dd className="break-words font-semibold capitalize text-[#0a1f44]">{v}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>

      <ContractProgress contractId={id} mode="contractor" />
    </div>
  );
}
