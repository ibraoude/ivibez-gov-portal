/* eslint-disable @typescript-eslint/no-explicit-any -- push_subscriptions
   is not in generated Database types until the parent migration lands. */
// Web-push subscription management — any signed-in user manages only
// their own devices (RLS own-row + route checks). Graceful when VAPID
// is unconfigured: GET reports configured:false, POST returns 503 with
// a plain explanation, nothing breaks.
// GET    /api/push/subscriptions — { configured, publicKey, devices }
// POST   { subscription: { endpoint, keys: { p256dh, auth } },
//          deviceLabel? } — upsert by endpoint.
//        { action: "test" } — send a test push to own devices.
// DELETE ?endpoint= — unsubscribe this browser.
import { NextRequest, NextResponse } from "next/server";
import { secureRoute, RouteError } from "@/lib/security/secure-route";
import { createServiceClient } from "@/lib/supabase/service";
import { actorFrom } from "@/lib/server/actor";
import { vapidConfig } from "@/lib/push/web-push";
import { sendPushToUsers } from "@/lib/push/send";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return secureRoute(
    req,
    { requireCaptcha: false, requireOrg: false, requiredRoles: [] },
    async (ctx) => {
      const actor = actorFrom(ctx);
      const config = vapidConfig();
      const svc: any = createServiceClient();
      const { data: devices } = await svc
        .from("push_subscriptions")
        .select("id,device_label,user_agent,is_active,last_seen_at,last_success_at,created_at")
        .eq("user_id", actor.userId)
        .order("created_at", { ascending: false })
        .limit(20);
      return NextResponse.json({
        ok: true,
        configured: Boolean(config),
        publicKey: config?.publicKey ?? null,
        devices: devices ?? [],
      });
    }
  );
}

export async function POST(req: NextRequest) {
  return secureRoute(
    req,
    { requireCaptcha: false, requireOrg: false, requiredRoles: [] },
    async (ctx) => {
      const actor = actorFrom(ctx);
      const body = ctx.body ?? {};
      const config = vapidConfig();
      if (!config) {
        throw new RouteError(
          "Push notifications are not configured on the server yet (VAPID keys missing). In-app notifications still work.",
          503
        );
      }
      const svc: any = createServiceClient();

      if (body.action === "test") {
        const result = await sendPushToUsers(svc, [actor.userId], {
          title: "iVIbeZ test notification",
          body: "Push notifications are working on this device.",
          link: "/notifications",
          tag: "ivibez-test",
        });
        if (!result.sent) {
          throw new RouteError(
            "No active push device received the test. Enable notifications on this device first.",
            400
          );
        }
        return NextResponse.json({ ok: true, ...result });
      }

      const sub = body.subscription ?? {};
      const endpoint = typeof sub.endpoint === "string" ? sub.endpoint : "";
      const p256dh = sub.keys?.p256dh;
      const auth = sub.keys?.auth;
      let endpointUrl: URL;
      try {
        endpointUrl = new URL(endpoint);
      } catch {
        throw new RouteError("Invalid push subscription endpoint.", 400);
      }
      if (endpointUrl.protocol !== "https:" || endpoint.length > 2000) {
        throw new RouteError("Invalid push subscription endpoint.", 400);
      }
      if (
        typeof p256dh !== "string" || typeof auth !== "string" ||
        Buffer.from(p256dh, "base64url").length !== 65 ||
        Buffer.from(auth, "base64url").length < 16
      ) {
        throw new RouteError("Invalid push subscription keys.", 400);
      }
      const now = new Date().toISOString();
      // Endpoint is unique: if another user previously subscribed this
      // browser, the row moves to the current user (shared-device safe).
      const { data, error } = await svc
        .from("push_subscriptions")
        .upsert(
          {
            user_id: actor.userId,
            org_id: actor.orgId,
            endpoint,
            p256dh,
            auth,
            user_agent: (req.headers.get("user-agent") ?? "").slice(0, 300) || null,
            device_label:
              typeof body.deviceLabel === "string"
                ? body.deviceLabel.trim().slice(0, 100) || null
                : null,
            is_active: true,
            failure_count: 0,
            last_seen_at: now,
            updated_at: now,
          },
          { onConflict: "endpoint" }
        )
        .select("id,device_label,is_active,created_at")
        .single();
      if (error) throw new RouteError(error.message, 400);
      return NextResponse.json({ ok: true, device: data });
    }
  );
}

export async function DELETE(req: NextRequest) {
  return secureRoute(
    req,
    { requireCaptcha: false, requireOrg: false, requiredRoles: [] },
    async (ctx) => {
      const actor = actorFrom(ctx);
      const endpoint = new URL(req.url).searchParams.get("endpoint");
      if (!endpoint) throw new RouteError("endpoint is required.", 400);
      const svc: any = createServiceClient();
      const { error } = await svc
        .from("push_subscriptions")
        .delete()
        .eq("user_id", actor.userId)
        .eq("endpoint", endpoint);
      if (error) throw new RouteError(error.message, 400);
      return NextResponse.json({ ok: true });
    }
  );
}
