/* iVIbeZ service worker (Part C PWA).
 *
 * Deliberately minimal: push notifications + notification clicks ONLY.
 * No fetch handler and no caching — the public site and the signed-in
 * portal always load fresh from the network, so this worker can never
 * serve a stale page, a stale session, or another user's data.
 * Registered only from the signed-in notifications UI when the user
 * opts in (app/components/pwa/PushNotificationsCard.tsx); public
 * visitors never register it.
 */

self.addEventListener("install", (event) => {
  // Activate immediately; there is no cached shell to update.
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (e) {
    payload = { title: "iVIbeZ", body: event.data ? event.data.text() : "" };
  }
  const title = payload.title || "iVIbeZ Solutions";
  // Only same-site relative links are honored.
  const link =
    typeof payload.link === "string" &&
    payload.link.startsWith("/") &&
    !payload.link.startsWith("//")
      ? payload.link
      : "/notifications";
  event.waitUntil(
    self.registration.showNotification(title, {
      body: payload.body || "",
      icon: "/icon-192.png",
      badge: "/favicon-32x32.png",
      tag: payload.tag || "ivibez-notification",
      data: { link },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const link =
    (event.notification.data && event.notification.data.link) ||
    "/notifications";
  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((clients) => {
        for (const client of clients) {
          if ("focus" in client) {
            if ("navigate" in client) client.navigate(link);
            return client.focus();
          }
        }
        return self.clients.openWindow(link);
      })
  );
});

// Browsers may rotate a push subscription; re-subscribe with the same
// options and let the next visit re-register it with the server (the
// card upserts by endpoint on load when permission is granted).
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    self.registration.pushManager
      .subscribe(event.oldSubscription ? event.oldSubscription.options : { userVisibleOnly: true })
      .catch(() => undefined)
  );
});
