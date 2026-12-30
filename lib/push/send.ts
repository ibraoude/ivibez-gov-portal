/* eslint-disable @typescript-eslint/no-explicit-any -- push_subscriptions
   is not in generated Database types until the parent migration lands. */
// lib/push/send.ts — fan a notification out to users' push devices.
// Best-effort and non-blocking for callers: unconfigured VAPID, a
// missing table (pre-migration) or a dead endpoint never fail the
// request that created the in-app notification. Gone endpoints
// (404/410) are deactivated; repeated failures are counted.
import { sendWebPush, vapidConfig } from "./web-push";

export interface PushPayload {
  title: string;
  body?: string | null;
  link?: string | null;
  tag?: string;
}

/** Only same-site relative links ride in a push payload. */
function safeLink(link: string | null | undefined): string {
  if (link && link.startsWith("/") && !link.startsWith("//")) {
    return link.slice(0, 500);
  }
  return "/notifications";
}

export async function sendPushToUsers(
  svc: any,
  userIds: string[],
  payload: PushPayload
): Promise<{ sent: number; failed: number; pruned: number }> {
  const result = { sent: 0, failed: 0, pruned: 0 };
  const config = vapidConfig();
  const ids = [...new Set(userIds.filter(Boolean))];
  if (!config || !ids.length || !payload.title.trim()) return result;
  try {
    const { data: subs, error } = await svc
      .from("push_subscriptions")
      .select("id,endpoint,p256dh,auth,failure_count")
      .in("user_id", ids)
      .eq("is_active", true)
      .limit(200);
    if (error || !subs?.length) return result;

    const message = {
      title: payload.title.slice(0, 120),
      body: payload.body ? payload.body.slice(0, 300) : null,
      link: safeLink(payload.link),
      tag: payload.tag ?? "ivibez-notification",
    };
    await Promise.all(
      subs.map(async (sub: any) => {
        const res = await sendWebPush(sub, message, config);
        if (res.ok) {
          result.sent += 1;
          await svc
            .from("push_subscriptions")
            .update({
              last_success_at: new Date().toISOString(),
              failure_count: 0,
              updated_at: new Date().toISOString(),
            })
            .eq("id", sub.id);
        } else if (res.gone) {
          result.pruned += 1;
          await svc
            .from("push_subscriptions")
            .update({ is_active: false, updated_at: new Date().toISOString() })
            .eq("id", sub.id);
        } else {
          result.failed += 1;
          await svc
            .from("push_subscriptions")
            .update({
              failure_count: (sub.failure_count ?? 0) + 1,
              is_active: (sub.failure_count ?? 0) + 1 < 10,
              updated_at: new Date().toISOString(),
            })
            .eq("id", sub.id);
        }
      })
    );
  } catch (e) {
    console.error("[push] send failed:", (e as Error).message);
  }
  return result;
}
