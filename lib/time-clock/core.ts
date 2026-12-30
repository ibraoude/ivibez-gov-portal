/* eslint-disable @typescript-eslint/no-explicit-any -- Part C tables are
   not in generated Database types until the parent migration lands. */
// lib/time-clock/core.ts — self-perform clock in/out domain logic.
// Segments feed the EXISTING timesheet flow as draft rows only: daily
// drafts, Saturday submit, Tuesday approval, no self-approval (0013
// guard) are untouched. A segment that crosses ET midnight is split
// into one draft per ET date. No dollar values anywhere here.
import { RouteError } from "@/lib/security/secure-route";

export const ET = "America/New_York";

export interface TimeTrackingSettings {
  org_id: string;
  clock_enabled: boolean;
  geofence_mode: "off" | "warn" | "enforce";
  require_location: boolean;
  updated_by: string | null;
  updated_at: string;
}

export const DISABLED_SETTINGS = (orgId: string): TimeTrackingSettings => ({
  org_id: orgId,
  clock_enabled: false,
  geofence_mode: "warn",
  require_location: false,
  updated_by: null,
  updated_at: new Date(0).toISOString(),
});

export async function getSettings(
  svc: any,
  orgId: string
): Promise<TimeTrackingSettings> {
  const { data } = await svc
    .from("time_tracking_settings")
    .select("*")
    .eq("org_id", orgId)
    .maybeSingle();
  return data ?? DISABLED_SETTINGS(orgId);
}

/** Haversine distance in metres (mirrors public.geo_distance_m). */
export function distanceM(
  lat1: number, lng1: number, lat2: number, lng2: number
): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const a =
    Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) *
      Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.sqrt(a));
}

export interface GeoPoint {
  latitude: number;
  longitude: number;
  accuracyM: number | null;
}

/** Parse/validate an optional browser-geolocation payload. */
export function parseGeoPoint(v: any): GeoPoint | null {
  if (!v || typeof v !== "object") return null;
  const latitude = Number(v.latitude);
  const longitude = Number(v.longitude);
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) return null;
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) return null;
  const accuracy = Number(v.accuracyM ?? v.accuracy);
  return {
    latitude,
    longitude,
    accuracyM: Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : null,
  };
}

export type GeofenceVerdict =
  | { status: "not_configured" | "unknown"; distanceM: null }
  | { status: "in" | "out"; distanceM: number };

/** Server-side geofence verdict; coordinates of the site never leave here. */
export function geofenceVerdict(
  settings: TimeTrackingSettings,
  fence: { latitude: number; longitude: number; radius_m: number } | null,
  point: GeoPoint | null
): GeofenceVerdict {
  if (!fence || settings.geofence_mode === "off") {
    return { status: "not_configured", distanceM: null };
  }
  if (!point) return { status: "unknown", distanceM: null };
  const d = distanceM(fence.latitude, fence.longitude, point.latitude, point.longitude);
  return { status: d <= fence.radius_m ? "in" : "out", distanceM: Math.round(d) };
}

/** ET calendar date (YYYY-MM-DD) containing an instant. */
export function etDateOf(instant: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: ET, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(instant);
}

/** ISO instant of ET midnight at the start of a YYYY-MM-DD ET date. */
function etMidnightIso(dateStr: string): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  let utc = Date.UTC(y, m - 1, d, 0, 0, 0);
  for (let i = 0; i < 2; i++) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: ET, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
    }).formatToParts(new Date(utc));
    const get = (t: string) =>
      Number(parts.find((p) => p.type === t)?.value ?? 0);
    const asUtc = Date.UTC(
      get("year"), get("month") - 1, get("day"),
      get("hour") % 24, get("minute"), get("second")
    );
    utc += Date.UTC(y, m - 1, d, 0, 0, 0) - asUtc;
  }
  return new Date(utc).toISOString();
}

function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Sunday week-start (YYYY-MM-DD) for an ET date, matching My Work. */
export function weekStartOf(dateStr: string): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return addDays(dateStr, -dow);
}

export interface DayChunk {
  workDate: string;
  hours: number;
}

/**
 * Split a segment into per-ET-date hours. Rounded to the nearest
 * minute (minimum 1 minute for the segment), hours to 2dp — the same
 * precision as manual timesheet entry.
 */
export function splitSegmentByEtDate(
  clockInAt: string,
  clockOutAt: string
): DayChunk[] {
  const start = new Date(clockInAt).getTime();
  const end = new Date(clockOutAt).getTime();
  if (!(end > start)) return [];
  const chunks: DayChunk[] = [];
  let cursor = start;
  while (cursor < end) {
    const date = etDateOf(new Date(cursor));
    const nextMidnight = new Date(etMidnightIso(addDays(date, 1))).getTime();
    const chunkEnd = Math.min(end, nextMidnight);
    const minutes = (chunkEnd - cursor) / 60000;
    chunks.push({ workDate: date, hours: minutes / 60 });
    cursor = chunkEnd;
  }
  // Round each chunk to 2dp; give the rounding remainder to the last
  // chunk so the total matches the segment length to the minute.
  const totalHours = Math.max(1, Math.round((end - start) / 60000)) / 60;
  let assigned = 0;
  chunks.forEach((c, i) => {
    if (i < chunks.length - 1) {
      c.hours = Math.round(c.hours * 100) / 100;
      assigned += c.hours;
    } else {
      c.hours = Math.round((totalHours - assigned) * 100) / 100;
    }
  });
  return chunks.filter((c) => c.hours > 0);
}

const fmtEtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-US", {
    timeZone: ET, hour: "numeric", minute: "2-digit",
  });

/**
 * Create the draft timesheet row(s) for a closed segment and link them.
 * Drafts only — submit/approve stay in the existing Saturday/Tuesday
 * flow. Returns the created timesheet ids.
 */
export async function feedSegmentToTimesheet(
  svc: any,
  segment: any,
  contractLabel: string
): Promise<string[]> {
  if (!segment.clock_out_at || segment.status === "void") return [];
  const chunks = splitSegmentByEtDate(segment.clock_in_at, segment.clock_out_at);
  const ids: string[] = [];
  for (const chunk of chunks) {
    const { data: row, error } = await svc
      .from("timesheets")
      .insert({
        org_id: segment.org_id,
        employee_id: segment.employee_id,
        profile_id: segment.profile_id,
        contract_id: segment.contract_id,
        work_date: chunk.workDate,
        week_start: weekStartOf(chunk.workDate),
        hours: chunk.hours,
        entry_type: "work",
        status: "draft",
        description:
          `Clock segment · ${contractLabel} · ` +
          `${fmtEtTime(segment.clock_in_at)}–${fmtEtTime(segment.clock_out_at)} ET` +
          (segment.note ? ` · ${String(segment.note).slice(0, 200)}` : ""),
      })
      .select("id")
      .single();
    if (error) {
      throw new RouteError(
        `Clocked out, but the timesheet draft could not be created: ${error.message}`,
        500
      );
    }
    ids.push(row.id);
    const { error: linkErr } = await svc
      .from("time_clock_segment_timesheets")
      .insert({
        segment_id: segment.id,
        timesheet_id: row.id,
        work_date: chunk.workDate,
        hours: chunk.hours,
      });
    if (linkErr) {
      throw new RouteError(
        `Timesheet draft created but could not be linked to the segment: ${linkErr.message}`,
        500
      );
    }
  }
  return ids;
}

/**
 * Remove a segment's draft timesheet rows before a correction/void
 * rebuild. Refuses (409) when any linked row has left draft/rejected —
 * submitted/approved time is never silently rewritten; it must be
 * rejected/reopened through the normal approval flow first.
 */
export async function clearSegmentTimesheets(
  svc: any,
  segmentId: string
): Promise<void> {
  const { data: links } = await svc
    .from("time_clock_segment_timesheets")
    .select("timesheet_id")
    .eq("segment_id", segmentId);
  const ids = (links ?? []).map((l: any) => l.timesheet_id);
  if (!ids.length) return;
  const { data: rows } = await svc
    .from("timesheets")
    .select("id,status")
    .in("id", ids);
  const locked = (rows ?? []).filter(
    (r: any) => !["draft", "rejected"].includes(r.status)
  );
  if (locked.length) {
    throw new RouteError(
      "This segment's timesheet entry has already been submitted. " +
        "Reject/reopen it through the timesheet approval flow before correcting the segment.",
      409
    );
  }
  await svc.from("time_clock_segment_timesheets").delete().eq("segment_id", segmentId);
  await svc.from("timesheets").delete().in("id", ids);
}
