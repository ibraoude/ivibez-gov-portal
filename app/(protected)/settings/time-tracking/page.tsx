"use client";

// Settings -> Time Tracking (Part C, admin). Feature flag OFF by
// default: clock in/out stays dark until an admin enables it here.
// Also: geofence mode, per-contract site fences, and audited admin
// corrections of clock segments. Managers see assigned-contract
// segments/fences read-only via the API; this page is admin-only.
import { useCallback, useEffect, useState } from "react";
import {
  useProfile, input, label, btnPrimary, btnGreen, btnGhost, card,
  PageHeader, Badge, Empty, ErrorNote,
} from "@/app/components/backoffice/shared";

type Settings = {
  org_id: string;
  clock_enabled: boolean;
  geofence_mode: "off" | "warn" | "enforce";
  require_location: boolean;
};
type Geofence = {
  contract_id: string;
  site_label: string | null;
  latitude: number;
  longitude: number;
  radius_m: number;
  geofence_enabled: boolean;
};
type ContractRow = {
  id: string;
  label: string;
  contractNumber: string | null;
  status: string | null;
  geofence: Geofence | null;
};
type Segment = {
  id: string;
  employee_name: string;
  contract_label: string;
  clock_in_at: string;
  clock_out_at: string | null;
  status: string;
  hours: number | null;
  clock_in_geofence_status: string;
  clock_in_distance_m: number | null;
  clock_out_geofence_status: string | null;
  clock_out_distance_m: number | null;
  correction_reason: string | null;
  note: string | null;
};

const fmtEt = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("en-US", {
        timeZone: "America/New_York", month: "short", day: "numeric",
        hour: "numeric", minute: "2-digit",
      }) + " ET"
    : "—";

/** datetime-local value (browser-local) for an ISO instant. */
function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function TimeTrackingSettingsPage() {
  const { profile, loading } = useProfile();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [contracts, setContracts] = useState<ContractRow[]>([]);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [fenceForm, setFenceForm] = useState({
    contractId: "", siteLabel: "", latitude: "", longitude: "",
    radiusM: "200", enabled: true,
  });
  const [correction, setCorrection] = useState<{
    segment: Segment; clockIn: string; clockOut: string; reason: string;
  } | null>(null);

  const load = useCallback(async () => {
    try {
      const [sRes, gRes, segRes] = await Promise.all([
        fetch("/api/time-clock/settings"),
        fetch("/api/time-clock/geofences"),
        fetch("/api/time-clock/segments?limit=100"),
      ]);
      const [s, g, seg] = await Promise.all([
        sRes.json().catch(() => ({})),
        gRes.json().catch(() => ({})),
        segRes.json().catch(() => ({})),
      ]);
      if (!sRes.ok) throw new Error(s.error || "Could not load settings.");
      setSettings(s.settings);
      setContracts(g.contracts ?? []);
      setSegments(seg.segments ?? []);
      setFenceForm((f) => ({
        ...f,
        contractId: f.contractId || g.contracts?.[0]?.id || "",
      }));
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => { if (profile?.isAdmin) load(); }, [profile, load]);

  async function saveSettings(patch: Partial<Settings>) {
    if (!settings) return;
    setBusy("settings");
    setError("");
    setNotice("");
    try {
      const next = { ...settings, ...patch };
      const res = await fetch("/api/time-clock/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clockEnabled: next.clock_enabled,
          geofenceMode: next.geofence_mode,
          requireLocation: next.require_location,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not save settings.");
      setSettings(data.settings);
      setNotice(
        data.settings.clock_enabled
          ? "Time tracking is ON. Employees can clock in from My Work → Clock In / Out."
          : "Time tracking is OFF. Employees keep entering hours manually."
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  function pickContract(contractId: string) {
    const c = contracts.find((x) => x.id === contractId);
    setFenceForm({
      contractId,
      siteLabel: c?.geofence?.site_label ?? "",
      latitude: c?.geofence ? String(c.geofence.latitude) : "",
      longitude: c?.geofence ? String(c.geofence.longitude) : "",
      radiusM: c?.geofence ? String(c.geofence.radius_m) : "200",
      enabled: c?.geofence?.geofence_enabled ?? true,
    });
  }

  function useMyLocation() {
    if (!("geolocation" in navigator)) {
      setError("This browser does not provide location.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        setFenceForm((f) => ({
          ...f,
          latitude: pos.coords.latitude.toFixed(6),
          longitude: pos.coords.longitude.toFixed(6),
        })),
      () => setError("Location was denied. Enter coordinates manually (right-click the site in Google Maps to copy them)."),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }

  async function saveFence() {
    setBusy("fence");
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/time-clock/geofences", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contractId: fenceForm.contractId,
          siteLabel: fenceForm.siteLabel,
          latitude: Number(fenceForm.latitude),
          longitude: Number(fenceForm.longitude),
          radiusM: Number(fenceForm.radiusM),
          geofenceEnabled: fenceForm.enabled,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not save the site fence.");
      setNotice("Job-site fence saved.");
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function removeFence() {
    if (!window.confirm("Remove the job-site fence for this contract?")) return;
    setBusy("fence");
    setError("");
    try {
      const res = await fetch(
        `/api/time-clock/geofences?contractId=${encodeURIComponent(fenceForm.contractId)}`,
        { method: "DELETE" }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not remove the fence.");
      setNotice("Job-site fence removed.");
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function submitCorrection(isVoid: boolean) {
    if (!correction) return;
    if (!correction.reason.trim()) {
      setError("A correction reason is required — it is written to the audit log.");
      return;
    }
    setBusy("correction");
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/time-clock/segments", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          segmentId: correction.segment.id,
          clockInAt: correction.clockIn
            ? new Date(correction.clockIn).toISOString()
            : undefined,
          clockOutAt: correction.clockOut
            ? new Date(correction.clockOut).toISOString()
            : null,
          void: isVoid,
          reason: correction.reason.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Correction failed.");
      setCorrection(null);
      setNotice(
        isVoid
          ? "Segment voided and its draft timesheet entries removed."
          : "Segment corrected; draft timesheet entries rebuilt. The correction is in the audit log."
      );
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  if (loading) return <p className="p-8 text-slate-500">Loading…</p>;
  if (!profile?.isAdmin) {
    return (
      <div className="w-full min-w-0">
        <PageHeader title="Time Tracking" />
        <Empty text="Admin access required." />
      </div>
    );
  }

  return (
    <div className="w-full min-w-0">
      <PageHeader
        title="Time Tracking"
        sub="Self-perform clock in/out for assigned contracts. Off by default — nothing changes for employees until you enable it."
      />
      <ErrorNote error={error} />
      {notice && (
        <p role="status" className="mb-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </p>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <section className={card} aria-label="Feature settings">
          <h2 className="font-bold text-[#0a1f44]">Clock in/out</h2>
          {settings ? (
            <>
              <p className="mt-2 flex items-center gap-2 text-sm">
                Status:{" "}
                <Badge text={settings.clock_enabled ? "active" : "off"} />
                <span className="text-slate-500">
                  {settings.clock_enabled
                    ? "Employees can clock in/out."
                    : "Dark — employees enter hours manually in My Work."}
                </span>
              </p>
              <div className="mt-4 flex gap-3">
                {settings.clock_enabled ? (
                  <button
                    type="button" className={btnGhost} disabled={busy === "settings"}
                    onClick={() => saveSettings({ clock_enabled: false })}
                  >
                    Turn off
                  </button>
                ) : (
                  <button
                    type="button" className={btnGreen} disabled={busy === "settings"}
                    onClick={() => saveSettings({ clock_enabled: true })}
                  >
                    Enable time tracking
                  </button>
                )}
              </div>

              <label className={label} htmlFor="geofence-mode">
                Job-site check (geofence)
              </label>
              <select
                id="geofence-mode"
                className={input}
                value={settings.geofence_mode}
                onChange={(e) =>
                  saveSettings({
                    geofence_mode: e.target.value as Settings["geofence_mode"],
                  })
                }
              >
                <option value="warn">Warn — ask to confirm, record the warning (recommended)</option>
                <option value="enforce">Enforce — hard-block outside the site area</option>
                <option value="off">Off — never check location</option>
              </select>
              <label className="mt-4 flex items-start gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={settings.require_location}
                  onChange={(e) =>
                    saveSettings({ require_location: e.target.checked })
                  }
                />
                <span>
                  Require browser location when a contract has a site
                  fence (clock in/out fails if location is denied).
                </span>
              </label>
              <p className="mt-3 text-xs text-slate-500">
                Clock-out creates draft timesheet entries. Saturday
                submit, Tuesday approval and no-self-approval are
                unchanged. Employees see only their own segments and
                never dollar values.
              </p>
            </>
          ) : (
            <p className="mt-2 text-sm text-slate-500">Loading settings…</p>
          )}
        </section>

        <section className={card} aria-label="Contract site fence">
          <h2 className="font-bold text-[#0a1f44]">Contract job-site fence</h2>
          <label className={label} htmlFor="fence-contract">Contract</label>
          <select
            id="fence-contract"
            className={input}
            value={fenceForm.contractId}
            onChange={(e) => pickContract(e.target.value)}
          >
            {contracts.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
                {c.contractNumber ? ` (${c.contractNumber})` : ""}
                {c.geofence ? " — fence set" : ""}
              </option>
            ))}
          </select>
          <label className={label} htmlFor="fence-label">Site label</label>
          <input
            id="fence-label" className={input} value={fenceForm.siteLabel}
            onChange={(e) => setFenceForm({ ...fenceForm, siteLabel: e.target.value })}
            placeholder="e.g. Building B, main entrance"
          />
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={label} htmlFor="fence-lat">Latitude</label>
              <input
                id="fence-lat" className={input} inputMode="decimal"
                value={fenceForm.latitude}
                onChange={(e) => setFenceForm({ ...fenceForm, latitude: e.target.value })}
                placeholder="38.8951"
              />
            </div>
            <div>
              <label className={label} htmlFor="fence-lng">Longitude</label>
              <input
                id="fence-lng" className={input} inputMode="decimal"
                value={fenceForm.longitude}
                onChange={(e) => setFenceForm({ ...fenceForm, longitude: e.target.value })}
                placeholder="-77.0364"
              />
            </div>
          </div>
          <button type="button" className={`${btnGhost} mt-3`} onClick={useMyLocation}>
            Use my current location
          </button>
          <label className={label} htmlFor="fence-radius">Radius (metres)</label>
          <input
            id="fence-radius" className={input} inputMode="numeric"
            value={fenceForm.radiusM}
            onChange={(e) => setFenceForm({ ...fenceForm, radiusM: e.target.value })}
          />
          <label className="mt-4 flex items-center gap-2 text-sm text-slate-700">
            <input
              type="checkbox" checked={fenceForm.enabled}
              onChange={(e) => setFenceForm({ ...fenceForm, enabled: e.target.checked })}
            />
            Fence enabled for this contract
          </label>
          <div className="mt-5 flex gap-3">
            <button
              type="button" className={btnPrimary}
              disabled={busy === "fence" || !fenceForm.contractId}
              onClick={saveFence}
            >
              Save fence
            </button>
            <button
              type="button" className={btnGhost}
              disabled={busy === "fence" || !fenceForm.contractId}
              onClick={removeFence}
            >
              Remove fence
            </button>
          </div>
          <p className="mt-3 text-xs text-slate-500">
            Employees never see these coordinates — only the site label,
            radius, and whether they are inside the area.
          </p>
        </section>
      </div>

      <section className={`${card} mt-6`} aria-label="Recent segments">
        <h2 className="font-bold text-[#0a1f44]">Recent clock segments</h2>
        {segments.length === 0 ? (
          <Empty text="No clock segments yet." />
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                  <th className="py-2 pr-3">Employee</th>
                  <th className="py-2 pr-3">Contract</th>
                  <th className="py-2 pr-3">In → Out</th>
                  <th className="py-2 pr-3">Hours</th>
                  <th className="py-2 pr-3">Site check</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2">Correct</th>
                </tr>
              </thead>
              <tbody>
                {segments.map((s) => (
                  <tr key={s.id} className="border-b border-slate-100 align-top">
                    <td className="py-2 pr-3 font-medium text-[#0a1f44]">
                      {s.employee_name}
                    </td>
                    <td className="py-2 pr-3">{s.contract_label}</td>
                    <td className="py-2 pr-3 text-slate-600">
                      {fmtEt(s.clock_in_at)} → {fmtEt(s.clock_out_at)}
                      {s.correction_reason && (
                        <span className="block text-xs text-slate-500">
                          Corrected: {s.correction_reason}
                        </span>
                      )}
                    </td>
                    <td className="py-2 pr-3">{s.hours ?? "—"}</td>
                    <td className="py-2 pr-3 text-slate-600">
                      in: {s.clock_in_geofence_status}
                      {s.clock_in_distance_m != null &&
                        ` (${Math.round(s.clock_in_distance_m)}m)`}
                      {s.clock_out_geofence_status &&
                        ` · out: ${s.clock_out_geofence_status}`}
                    </td>
                    <td className="py-2 pr-3"><Badge text={s.status} /></td>
                    <td className="py-2">
                      <button
                        type="button" className={btnGhost}
                        onClick={() =>
                          setCorrection({
                            segment: s,
                            clockIn: toLocalInput(s.clock_in_at),
                            clockOut: toLocalInput(s.clock_out_at),
                            reason: "",
                          })
                        }
                      >
                        Correct
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {correction && (
          <div className="mt-5 rounded border border-slate-200 bg-slate-50 p-4">
            <h3 className="font-bold text-[#0a1f44]">
              Correct segment — {correction.segment.employee_name}
            </h3>
            <p className="mt-1 text-sm text-slate-500">
              Original times are preserved and the correction is written
              to the audit log. Draft timesheet entries are rebuilt; if
              the timesheet was already submitted, reject it in the
              approval flow first.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className={label} htmlFor="corr-in">Clock in</label>
                <input
                  id="corr-in" type="datetime-local" className={input}
                  value={correction.clockIn}
                  onChange={(e) =>
                    setCorrection({ ...correction, clockIn: e.target.value })
                  }
                />
              </div>
              <div>
                <label className={label} htmlFor="corr-out">Clock out</label>
                <input
                  id="corr-out" type="datetime-local" className={input}
                  value={correction.clockOut}
                  onChange={(e) =>
                    setCorrection({ ...correction, clockOut: e.target.value })
                  }
                />
              </div>
            </div>
            <label className={label} htmlFor="corr-reason">
              Reason (required, audit-logged)
            </label>
            <input
              id="corr-reason" className={input} value={correction.reason}
              onChange={(e) =>
                setCorrection({ ...correction, reason: e.target.value })
              }
              placeholder="e.g. Employee forgot to clock out; confirmed with site lead"
            />
            <div className="mt-4 flex flex-wrap gap-3">
              <button
                type="button" className={btnPrimary} disabled={busy === "correction"}
                onClick={() => submitCorrection(false)}
              >
                Save correction
              </button>
              <button
                type="button" className={btnGhost} disabled={busy === "correction"}
                onClick={() => {
                  if (window.confirm("Void this segment and remove its draft timesheet entries?")) {
                    submitCorrection(true);
                  }
                }}
              >
                Void segment
              </button>
              <button
                type="button" className={btnGhost}
                onClick={() => setCorrection(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
