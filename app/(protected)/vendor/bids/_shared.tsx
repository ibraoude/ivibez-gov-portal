"use client";

// Shared types/helpers for the contractor bid portal pages. The API
// (/api/contractor-bids) returns whitelist DTOs only — this UI never
// receives other contractors' bids, client amounts or internal
// pricing, so there is nothing here to hide.
import { supabase } from "@/app/components/backoffice/shared";

export interface MyBid {
  id: string;
  status: string;
  price: number | null;
  timeline: string | null;
  proposal: string | null;
  inclusions: string | null;
  exclusions: string | null;
  submittedAt: string | null;
  updatedAt: string | null;
  withdrawnAt: string | null;
  awarded: boolean;
  notSelected: boolean;
  awardedAt: string | null;
  decisionNote: string | null;
}

export interface Opportunity {
  id: string;
  title: string;
  reference: string | null;
  scope: string | null;
  location: string | null;
  category: string | null;
  status: string;
  invited: boolean;
  invitationStatus: string | null;
  invitationMessage: string | null;
  openToNetwork: boolean;
  deadline: string | null;
  deadlinePassed: boolean;
  startDate: string | null;
  endDate: string | null;
  schedule: string | null;
  requirements: string | null;
  instructions: string | null;
  createdAt: string | null;
  contractorActive: boolean;
  canBid: boolean;
  myBid: MyBid | null;
}

export interface BidAttachment {
  id: string;
  fileName: string;
  mimeType: string | null;
  sizeBytes: number | null;
  createdAt: string | null;
  kind: "yours" | "opportunity";
  canDelete: boolean;
}

export async function authHeaders(json = true): Promise<Record<string, string>> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  return {
    ...(json ? { "Content-Type": "application/json" } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

export async function apiJson<T>(
  url: string,
  init: RequestInit = {}
): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { ...(await authHeaders(!(init.body instanceof FormData))), ...(init.headers ?? {}) },
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      payload?.error || `Request failed (${res.status}). Try again.`
    );
  }
  return payload as T;
}

export function fmtDeadline(v: string | null): string {
  if (!v) return "No deadline set";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return v;
  return d.toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function deadlineHint(o: Opportunity): string {
  if (!o.deadline) return "";
  const ms = new Date(o.deadline).getTime() - Date.now();
  if (Number.isNaN(ms)) return "";
  if (ms <= 0) return "Deadline passed";
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 1) return "Closes in under an hour";
  if (hours < 48) return `Closes in ${hours} hour${hours === 1 ? "" : "s"}`;
  const days = Math.ceil(hours / 24);
  return `Closes in ${days} days`;
}

export const prettyStatus = (s: string | null | undefined) =>
  (s ?? "").replaceAll("_", " ").replace(/\b\w/g, (c) => c.toUpperCase());

/** One clear status pill per opportunity, from the company's viewpoint. */
export function BidStatusPill({ o }: { o: Opportunity }) {
  const bid = o.myBid;
  let text: string;
  let cls: string;
  if (bid?.awarded) {
    text = "Awarded to you";
    cls = "bg-[#15803d] text-white";
  } else if (bid?.notSelected) {
    text = "Not selected";
    cls = "bg-slate-200 text-slate-700";
  } else if (bid && bid.status !== "withdrawn") {
    text = o.deadlinePassed ? "Bid submitted — closed" : "Your bid is in";
    cls = "bg-emerald-100 text-emerald-900";
  } else if (bid?.status === "withdrawn") {
    text = o.canBid ? "Bid withdrawn — can resubmit" : "Bid withdrawn";
    cls = "bg-amber-100 text-amber-900";
  } else if (o.canBid) {
    text = o.invited ? "Invited — bid open" : "Open to network";
    cls = "bg-[#0a1f44] text-white";
  } else {
    text = o.deadlinePassed ? "Closed" : prettyStatus(o.status);
    cls = "bg-slate-200 text-slate-700";
  }
  return (
    <span
      className={`inline-flex min-h-7 items-center rounded-full px-2.5 py-1 text-xs font-bold ${cls}`}
    >
      {text}
    </span>
  );
}

export function formatBytes(n: number | null): string {
  if (n == null) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
