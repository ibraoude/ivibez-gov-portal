"use client";

// My Work -> Clock In/Out (Part C, feature-flagged OFF by default).
// Employee clocks in/out against an assigned contract; browser
// geolocation is checked server-side against the contract's optional
// site geofence (warn + acknowledge by default, hard-block only when
// an admin enables enforce mode). Clock-out creates draft timesheet
// entries — Saturday submit / Tuesday approval / no self-approval in
// My Work are unchanged. Own segments only; no dollar values.
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  useProfile, input, label, btnGreen, btnPrimary, btnGhost, card,
  PageHeader, Badge, Empty, ErrorNote,
} from "@/app/components/backoffice/shared";

type ContractOption = {
  id: string;
  label: string;
  contractNumber: string | null;
  status: string | null;
  geofence: { siteLabel: string | null; radiusM: number } | null;
};
type Segment = {
  id: string;
  contract_id: string;
  clock_in_at: string;
  clock_out_at: string | null;
  status: string;
  clock_in_geofence_status: string;
  clock_out_geofence_status: string | null;
  note: string | null;
};
type ClockState = {
  enabled: boolean;
  geofenceMode: string;
  requireLocation: boolean;
  employee: { id: string; fullName: string; status: string } | null;
  contracts: ContractOption[];
  openSegment: Segment | null;
  recentSegments: Segment[];
};

const fmtEt = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("en-US", {
        timeZone: "America/New_York",
        weekday: "short", month: "short", day: "numeric",
        hour: "numeric", minute: "2-digit",
      }) + " ET"
    : "—";

function getLocation(): Promise<{ latitude: number; longitude: number; accuracyM: number } | null> {
  return new Promise((resolve) => {
    if (!("geolocation" in navigator)) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        resolve({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracyM: pos.coords.accuracy,
        }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
    );
  });
}

export default function ClockPage() {
  const { profile, loading } = useProfile();
  const [state, setState] = useState<ClockState | null>(null);
  const [contractId, setContractId] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [warning, setWarning] = useState<{
    message: string;
    action: "clock_in" | "clock_out";
  } | null>(null);
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/time-clock");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not load time tracking.");
      setState(data);
      setContractId((prev) => prev || data.contracts?.[0]?.id || "");
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => { if (profile) load(); }, [profile, load]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);

  const openContract = useMemo(
    () => state?.contracts.find((c) => c.id === state.openSegment?.contract_id),
    [state]
  );
  const elapsed = state?.openSegment
    ? Math.max(0, now - new Date(state.openSegment.clock_in_at).getTime())
    : 0;
  const elapsedText = `${Math.floor(elapsed / 3600000)}h ${Math.floor(
    (elapsed % 3600000) / 60000
  )}m`;

  async function submit(action: "clock_in" | "clock_out", acknowledge = false) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const location = await getLocation();
      const res = await fetch("/api/time-clock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          contractId: action === "clock_in" ? contractId : undefined,
          location,
          acknowledgeWarning: acknowledge,
          note: note.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && data.code === "geofence_warning") {
        setWarning({ message: data.error, action });
        return;
      }
      if (!res.ok) throw new Error(data.error || "Something went wrong.");
      setWarning(null);
      setNote("");
      setNotice(
        action === "clock_in"
          ? "Clocked in. Your segment is running."
          : "Clocked out. Draft timesheet entries were added in My Work — submit the week on Saturday as usual."
      );
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (loading || !state) {
    return <p className="p-8 text-slate-500">Loading…</p>;
  }

  return (
    <div className="w-full min-w-0">
      <PageHeader
        title="Clock In / Out"
        sub="Self-perform time tracking against your assigned contracts. Clock-out adds draft entries to your timesheet in My Work."
      />
      <ErrorNote error={error} />
      {notice && (
        <p role="status" className="mb-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </p>
      )}

      {!state.enabled && (
        <div className={`${card} mb-6`}>
          <h2 className="font-bold text-[#0a1f44]">Time tracking is off</h2>
          <p className="mt-1 text-sm text-slate-500">
            Clock in/out has not been enabled for your organization yet.
            Keep entering hours manually in{" "}
            <Link href="/my-work" className="font-semibold text-emerald-700 underline">
              My Work
            </Link>
            . An admin can turn this on in Settings → Time Tracking.
          </p>
        </div>
      )}

      {state.enabled && !state.employee && (
        <div className={`${card} mb-6`}>
          <h2 className="font-bold text-[#0a1f44]">No employee profile linked</h2>
          <p className="mt-1 text-sm text-slate-500">
            Ask an admin to add you as an employee and link your login,
            then you can clock in here.
          </p>
        </div>
      )}

      {state.enabled && state.employee && (
        <div className="grid items-start gap-6 lg:grid-cols-[1fr_420px]">
          <div className="space-y-6">
            <section className={card} aria-label="Clock">
              {state.openSegment ? (
                <>
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Clocked in
                  </p>
                  <p className="mt-1 text-3xl font-bold text-emerald-700">
                    {elapsedText}
                  </p>
                  <p className="mt-1 text-sm text-slate-600">
                    {openContract?.label ?? "Contract"} · since{" "}
                    {fmtEt(state.openSegment.clock_in_at)}
                  </p>
                  {state.openSegment.clock_in_geofence_status === "out" && (
                    <p className="mt-2 text-sm text-amber-700">
                      Clock-in was recorded outside the job-site area
                      (warning acknowledged).
                    </p>
                  )}
                </>
              ) : (
                <>
                  <label className={label} htmlFor="clock-contract">
                    Assigned contract
                  </label>
                  {state.contracts.length ? (
                    <select
                      id="clock-contract"
                      className={input}
                      value={contractId}
                      onChange={(e) => setContractId(e.target.value)}
                    >
                      {state.contracts.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label}
                          {c.contractNumber ? ` (${c.contractNumber})` : ""}
                          {c.geofence
                            ? ` — site check ${c.geofence.radiusM}m`
                            : ""}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <Empty text="No contracts are assigned to you yet. Ask your manager to assign you to a contract." />
                  )}
                </>
              )}

              <label className={label} htmlFor="clock-note">
                Note (optional)
              </label>
              <input
                id="clock-note"
                className={input}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="e.g. Evening clean, Building B"
                maxLength={500}
              />
              <p className="mt-2 text-xs text-slate-500">
                Your browser location is checked against the job site
                {state.geofenceMode === "enforce"
                  ? " and clocking outside the site area is blocked."
                  : state.geofenceMode === "warn"
                    ? "; outside the site area you will be asked to confirm, and the warning is recorded."
                    : " (site checks are currently off)."}
                {state.requireLocation &&
                  " Location is required — allow it when your browser asks."}
              </p>

              {warning && (
                <div
                  role="alert"
                  className="mt-4 rounded border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
                >
                  <p>{warning.message}</p>
                  <div className="mt-3 flex gap-3">
                    <button
                      type="button"
                      className={btnPrimary}
                      disabled={busy}
                      onClick={() => submit(warning.action, true)}
                    >
                      Confirm anyway
                    </button>
                    <button
                      type="button"
                      className={btnGhost}
                      disabled={busy}
                      onClick={() => setWarning(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              <div className="mt-5">
                {state.openSegment ? (
                  <button
                    type="button"
                    className={btnPrimary}
                    disabled={busy}
                    onClick={() => submit("clock_out")}
                  >
                    {busy ? "Clocking out…" : "Clock out"}
                  </button>
                ) : (
                  <button
                    type="button"
                    className={btnGreen}
                    disabled={busy || !contractId}
                    onClick={() => submit("clock_in")}
                  >
                    {busy ? "Clocking in…" : "Clock in"}
                  </button>
                )}
              </div>
            </section>

            <p className="text-sm text-slate-500">
              Draft hours land in{" "}
              <Link href="/my-work" className="font-semibold text-emerald-700 underline">
                My Work
              </Link>
              . Submit the week on Saturday (ET); approval is due the
              following Tuesday. You cannot approve your own timesheet.
            </p>
          </div>

          <section className={card} aria-label="Recent segments">
            <h2 className="font-bold text-[#0a1f44]">My recent segments</h2>
            {state.recentSegments.length === 0 ? (
              <Empty text="No clock segments yet." />
            ) : (
              <ul className="mt-3 divide-y divide-slate-100">
                {state.recentSegments.map((s) => {
                  const contract = state.contracts.find(
                    (c) => c.id === s.contract_id
                  );
                  const hours = s.clock_out_at
                    ? Math.round(
                        ((new Date(s.clock_out_at).getTime() -
                          new Date(s.clock_in_at).getTime()) / 3600000) * 100
                      ) / 100
                    : null;
                  return (
                    <li key={s.id} className="py-3 text-sm">
                      <p className="flex flex-wrap items-center gap-2">
                        <strong className="text-[#0a1f44]">
                          {contract?.label ?? "Contract"}
                        </strong>
                        <Badge text={s.status} />
                        {hours != null && s.status !== "void" && (
                          <span className="text-slate-600">{hours} hrs</span>
                        )}
                      </p>
                      <p className="mt-0.5 text-slate-500">
                        {fmtEt(s.clock_in_at)} → {fmtEt(s.clock_out_at)}
                      </p>
                      {(s.clock_in_geofence_status === "out" ||
                        s.clock_out_geofence_status === "out") && (
                        <p className="text-amber-700">
                          Outside job-site area (warning recorded)
                        </p>
                      )}
                      {s.note && <p className="text-slate-500">{s.note}</p>}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
