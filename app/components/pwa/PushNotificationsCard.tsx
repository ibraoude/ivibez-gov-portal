"use client";

// PushNotificationsCard — opt-in web-push for this device (Part C PWA).
// Registers /sw.js only when the user clicks Enable (never on public
// pages), subscribes with the server VAPID public key, and upserts the
// subscription via /api/push/subscriptions. Graceful states for:
// unconfigured server, unsupported browser, denied permission, iOS
// (requires Add to Home Screen first).
import { useCallback, useEffect, useState } from "react";
import {
  btnGreen, btnGhost, card, ErrorNote,
} from "@/app/components/backoffice/shared";

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replaceAll("-", "+").replaceAll("_", "/");
  const raw = window.atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

type State =
  | "loading" | "unconfigured" | "unsupported" | "denied"
  | "off" | "on" | "working";

export default function PushNotificationsCard() {
  const [state, setState] = useState<State>("loading");
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [deviceCount, setDeviceCount] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/push/subscriptions");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not load push settings.");
      setDeviceCount(
        (data.devices ?? []).filter((d: { is_active: boolean }) => d.is_active).length
      );
      if (!data.configured || !data.publicKey) {
        setState("unconfigured");
        return;
      }
      setPublicKey(data.publicKey);
      if (!("serviceWorker" in navigator) || !("PushManager" in window) ||
          !("Notification" in window)) {
        setState("unsupported");
        return;
      }
      if (Notification.permission === "denied") {
        setState("denied");
        return;
      }
      const registration = await navigator.serviceWorker.getRegistration("/sw.js");
      const subscription = registration
        ? await registration.pushManager.getSubscription()
        : null;
      setState(subscription ? "on" : "off");
      // Heal a rotated subscription: re-upsert the current endpoint.
      if (subscription) {
        await fetch("/api/push/subscriptions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ subscription: subscription.toJSON() }),
        }).catch(() => undefined);
      }
    } catch (e) {
      setError((e as Error).message);
      setState("off");
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  async function enable() {
    if (!publicKey) return;
    setState("working");
    setError("");
    setNotice("");
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setState(permission === "denied" ? "denied" : "off");
        return;
      }
      const registration = await navigator.serviceWorker.register("/sw.js", {
        scope: "/",
      });
      await navigator.serviceWorker.ready;
      const subscription =
        (await registration.pushManager.getSubscription()) ??
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource,
        }));
      const res = await fetch("/api/push/subscriptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subscription: subscription.toJSON(),
          deviceLabel: navigator.platform || "This device",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not save this device.");
      setNotice("Push notifications are on for this device.");
      await refresh();
    } catch (e) {
      setError((e as Error).message);
      setState("off");
    }
  }

  async function disable() {
    setState("working");
    setError("");
    setNotice("");
    try {
      const registration = await navigator.serviceWorker.getRegistration("/sw.js");
      const subscription = registration
        ? await registration.pushManager.getSubscription()
        : null;
      if (subscription) {
        await fetch(
          `/api/push/subscriptions?endpoint=${encodeURIComponent(subscription.endpoint)}`,
          { method: "DELETE" }
        );
        await subscription.unsubscribe();
      }
      setNotice("Push notifications are off for this device.");
      await refresh();
    } catch (e) {
      setError((e as Error).message);
      await refresh();
    }
  }

  async function sendTest() {
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/push/subscriptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Test push failed.");
      setNotice("Test notification sent — check this device.");
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <section className={`${card} mb-6`} aria-label="Push notifications">
      <h2 className="font-bold text-[#0a1f44]">Push notifications</h2>
      <p className="mt-1 text-sm text-slate-500">
        Get notified on this device when something needs your attention —
        the same updates that land in Notifications here.{" "}
        {deviceCount > 0 && (
          <span>
            {deviceCount} device{deviceCount === 1 ? "" : "s"} currently subscribed.
          </span>
        )}
      </p>
      <ErrorNote error={error} />
      {notice && (
        <p role="status" className="mt-3 rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {notice}
        </p>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        {state === "loading" && <p className="text-sm text-slate-500">Checking this device…</p>}
        {state === "unconfigured" && (
          <p className="text-sm text-slate-500">
            Push is not configured on the server yet. In-app notifications
            and email still work as usual.
          </p>
        )}
        {state === "unsupported" && (
          <p className="text-sm text-slate-500">
            This browser does not support web push. On iPhone/iPad, add
            iVIbeZ to your Home Screen first, then open it from there and
            enable notifications.
          </p>
        )}
        {state === "denied" && (
          <p className="text-sm text-slate-500">
            Notifications are blocked for this site in your browser
            settings. Allow them there, then reload this page.
          </p>
        )}
        {(state === "off" || state === "working") && (
          <button type="button" className={btnGreen} onClick={enable} disabled={state === "working"}>
            {state === "working" ? "Enabling…" : "Enable on this device"}
          </button>
        )}
        {state === "on" && (
          <>
            <span className="rounded bg-emerald-100 px-2 py-1 text-xs font-semibold text-emerald-800">
              On for this device
            </span>
            <button type="button" className={btnGhost} onClick={sendTest}>
              Send test
            </button>
            <button type="button" className={btnGhost} onClick={disable}>
              Turn off
            </button>
          </>
        )}
      </div>
    </section>
  );
}
