/* eslint-disable @typescript-eslint/no-explicit-any -- service-role reads of untyped tables, same pattern as app/api/membership-requests. */
// POST /api/notifications/status — email the right person after a
// status change that happened client-side (proposals, expenses,
// timesheets, completion review, vendor payout) or send the one-time
// welcome email after address verification.
//
// The client sends only { kind, id }. Recipient, status, and content
// are all re-read from the database server-side in lib/email/notify.ts
// (service role, explicitly scoped, actor authorized per record), so
// this endpoint cannot be used to mail arbitrary people or values.
// Email failure never fails the underlying action: callers fire and
// forget, and this route answers 200 with the email status.
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createUserClient } from "@/lib/supabase/user";
import { createServiceClient } from "@/lib/supabase/service";
import { isUuid } from "@/lib/security/validate";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { captureError } from "@/lib/monitoring";
import {
  notifyWelcomeOnce,
  notifyProposalStatus,
  notifyContractStatus,
  notifyContractCompletion,
  notifyContractPaymentPaid,
  notifyTimesheetDecision,
  notifyExpenseDecision,
  notifyServiceRequestStatus,
  type NotifyActor,
} from "@/lib/email/notify";

export const runtime = "nodejs";

const KINDS = [
  "welcome",
  "proposal",
  "contract",
  "contract_completion",
  "contract_payment",
  "vendor_payment",
  "timesheet",
  "expense",
  "service_request",
] as const;
type Kind = (typeof KINDS)[number];

export async function POST(req: NextRequest) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/notifications/status", 30))) {
      return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    }

    const body = await req.json().catch(() => ({}));
    const kind = body?.kind as Kind;
    const id = typeof body?.id === "string" ? body.id : null;
    if (!KINDS.includes(kind) || (kind !== "welcome" && !isUuid(id))) {
      return NextResponse.json({ error: "Missing or invalid kind/id" }, { status: 400 });
    }

    // Authenticate: Bearer token (backoffice pages) or cookie session.
    const authHeader = req.headers.get("authorization") || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
    const authClient: any = token ? createUserClient(token) : await createClient();
    const { data: userData, error: userErr } = await authClient.auth.getUser();
    if (userErr || !userData?.user) {
      return NextResponse.json({ error: "Sign in required" }, { status: 401 });
    }
    const user = userData.user;

    const svc: any = createServiceClient();
    const [{ data: profile }, { data: pa }, { data: aa }, { data: au }] =
      await Promise.all([
        svc.from("profiles")
          .select("id,email,full_name,first_name,last_name,org_id,role")
          .eq("id", user.id).maybeSingle(),
        svc.from("platform_admins").select("user_id").eq("user_id", user.id).maybeSingle(),
        svc.from("app_admins").select("user_id").eq("user_id", user.id).maybeSingle(),
        svc.from("admin_users").select("user_id").eq("user_id", user.id).limit(1).maybeSingle(),
      ]);

    const actor: NotifyActor = {
      id: user.id,
      email: user.email ?? profile?.email ?? null,
      orgId: profile?.org_id ?? null,
      role: profile?.role ?? null,
      isPlatformAdmin: Boolean(pa || aa || au),
    };

    let result;
    switch (kind) {
      case "welcome": {
        // Self only, and only once the address is actually confirmed.
        if (!user.email || !(user.email_confirmed_at || user.confirmed_at)) {
          result = { status: "skipped", reason: "email_not_confirmed" };
          break;
        }
        const name =
          profile?.full_name ||
          `${profile?.first_name ?? ""} ${profile?.last_name ?? ""}`.trim() ||
          user.user_metadata?.first_name ||
          null;
        result = await notifyWelcomeOnce(svc, {
          userId: user.id,
          email: user.email,
          name,
          orgId: profile?.org_id ?? null,
        });
        break;
      }
      case "proposal":
        result = await notifyProposalStatus(svc, id!, actor);
        break;
      case "contract":
        result = await notifyContractStatus(svc, id!, actor);
        break;
      case "contract_completion":
        result = await notifyContractCompletion(svc, id!, actor);
        break;
      case "contract_payment":
        result = await notifyContractPaymentPaid(svc, id!, actor, "contract");
        break;
      case "vendor_payment":
        result = await notifyContractPaymentPaid(svc, id!, actor, "contract_payment");
        break;
      case "timesheet":
        result = await notifyTimesheetDecision(svc, id!, actor);
        break;
      case "expense":
        result = await notifyExpenseDecision(svc, id!, actor);
        break;
      case "service_request":
        result = await notifyServiceRequestStatus(svc, id!, actor);
        break;
    }

    return NextResponse.json({ ok: true, emailStatus: result.status });
  } catch (e) {
    captureError(e, { route: "api/notifications/status" });
    // Non-blocking by contract: the status change already saved.
    return NextResponse.json({ ok: true, emailStatus: "failed" });
  }
}
