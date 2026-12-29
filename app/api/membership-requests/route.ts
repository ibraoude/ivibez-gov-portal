import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createUserClient } from "@/lib/supabase/user";
import { createServiceClient } from "@/lib/supabase/service";
import { membershipApprovedEmail } from "@/lib/email/templates";
import { sendRenderedEmail } from "@/lib/email/send";
import { isUuid } from "@/lib/security/validate";
import { createNotifications } from "@/lib/notifications/create";
import { captureError } from "@/lib/monitoring";

// Membership requests admin API.
//
// Why this exists (2026-12-28): the admin page queried membership_requests
// directly from the browser under RLS. The select policy only shows a
// request when (org_id = viewer's profile org AND viewer role is
// owner/admin/manager) OR viewer has a platform_admins/app_admins/
// admin_users row. With duplicate organizations, a profile attached to a
// different org, a non-manager role, or a missing platform-admin row in
// that database, pending requests were silently invisible ("No pending
// requests") even though the row existed. The page also selected the
// 0009 notify_* columns, so before 0009 was run the whole query errored.
//
// Fix: authenticate the caller, verify authorization server-side, then
// read/write with the service role, explicitly scoped:
//   - platform admin  -> pending requests for ALL organizations
//   - org owner/admin -> pending requests for their org only
//     (manager removed: unassigned queue is admin-only, matching nav;
//     RLS tightened the same way in migration 0030)
//   - anyone else -> 403 with a clear message (never a silent empty list)

const MANAGER_ROLES = ["owner", "admin"]; // name kept; manager no longer reviews the unassigned queue

async function authorize(req: NextRequest) {
  const authHeader = req.headers.get("authorization") || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
  const authClient: any = token ? createUserClient(token) : await createClient();
  const { data: userData, error: userErr } = await authClient.auth.getUser();
  if (userErr || !userData?.user) {
    return { error: NextResponse.json({ error: "Sign in required" }, { status: 401 }) };
  }
  const user = userData.user;

  let svc: any;
  try {
    svc = createServiceClient();
  } catch (e: any) {
    console.error("[membership-requests] service client:", e.message);
    return {
      error: NextResponse.json(
        { error: "Server configuration missing (SUPABASE_SERVICE_ROLE_KEY in Vercel for this environment)" },
        { status: 500 }
      ),
    };
  }

  const [{ data: profile }, { data: pa }, { data: aa }, { data: au }] = await Promise.all([
    svc.from("profiles").select("id,email,full_name,first_name,last_name,org_id,role").eq("id", user.id).maybeSingle(),
    svc.from("platform_admins").select("user_id").eq("user_id", user.id).maybeSingle(),
    svc.from("app_admins").select("user_id").eq("user_id", user.id).maybeSingle(),
    svc.from("admin_users").select("user_id").eq("user_id", user.id).limit(1).maybeSingle(),
  ]);

  const isPlatformAdmin = Boolean(pa || aa || au);
  const isOrgManager = Boolean(profile?.org_id && MANAGER_ROLES.includes(profile?.role ?? ""));
  return { svc, user, profile, isPlatformAdmin, isOrgManager };
}

function forbidden(profile: any) {
  return NextResponse.json(
    {
      error:
        `Your account (role: ${profile?.role ?? "none"}, organization: ${profile?.org_id ? "attached" : "not attached"}) ` +
        "cannot review membership requests. You must be a platform admin, or an owner/admin of the organization. " +
        "Run migration 0010 in this Supabase project to register the platform admin, then sign out and back in.",
    },
    { status: 403 }
  );
}

export async function GET(req: NextRequest) {
  try {
    const auth = await authorize(req);
    if (auth.error) return auth.error;
    const { svc, profile, isPlatformAdmin, isOrgManager } = auth;
    if (!isPlatformAdmin && !isOrgManager) return forbidden(profile);

    // select("*") so missing 0009 notify_* columns can never break the list.
    let query = svc
      .from("membership_requests")
      .select("*")
      .or("status.eq.pending,status.is.null")
      .order("requested_at", { ascending: true });
    if (!isPlatformAdmin) query = query.eq("org_id", profile.org_id);

    const { data: rows, error } = await query;
    if (error) {
      console.error("[membership-requests] list:", error.message);
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    const requests = rows ?? [];

    const userIds = [...new Set(requests.map((r: any) => r.user_id).filter(Boolean))];
    const orgIds = [...new Set(requests.map((r: any) => r.org_id).filter(Boolean))];
    const [{ data: profiles }, { data: orgs }] = await Promise.all([
      userIds.length
        ? svc.from("profiles").select("id,email,full_name,first_name,last_name,phone,org_id,role").in("id", userIds)
        : Promise.resolve({ data: [] }),
      orgIds.length
        ? svc.from("organizations").select("id,name").in("id", orgIds)
        : Promise.resolve({ data: [] }),
    ]);
    const profileById = new Map((profiles ?? []).map((p: any) => [p.id, p]));
    const orgById = new Map((orgs ?? []).map((o: any) => [o.id, o]));

    return NextResponse.json({
      scope: isPlatformAdmin ? "platform_admin_all_organizations" : "organization_manager",
      viewer: { role: profile?.role ?? null, org_id: profile?.org_id ?? null, isPlatformAdmin },
      requests: requests.map((r: any) => {
        const p: any = profileById.get(r.user_id);
        const name =
          p?.full_name ||
          `${p?.first_name ?? ""} ${p?.last_name ?? ""}`.trim() ||
          p?.email ||
          "Unnamed user";
        return {
          id: r.id,
          user_id: r.user_id,
          org_id: r.org_id,
          org_name: (orgById.get(r.org_id) as any)?.name ?? "Unknown organization",
          requested_at: r.requested_at,
          status: r.status ?? "pending",
          notify_status: r.notify_status ?? null,
          notified_at: r.notified_at ?? null,
          notify_recipients: r.notify_recipients ?? null,
          requester: { name, email: p?.email ?? null, phone: p?.phone ?? null },
        };
      }),
    });
  } catch (e: any) {
    captureError(e, { route: "api/membership-requests", method: "GET" });
    return NextResponse.json({ error: "Failed to load membership requests" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await authorize(req);
    if (auth.error) return auth.error;
    const { svc, user, profile, isPlatformAdmin, isOrgManager } = auth;
    if (!isPlatformAdmin && !isOrgManager) return forbidden(profile);

    const body = await req.json().catch(() => ({}));
    const { id, action } = body ?? {};
    if (!isUuid(id) || !["approve", "reject"].includes(action)) {
      return NextResponse.json({ error: "Missing or invalid id/action" }, { status: 400 });
    }

    const { data: request, error: reqErr } = await svc
      .from("membership_requests").select("*").eq("id", id).maybeSingle();
    if (reqErr) return NextResponse.json({ error: reqErr.message }, { status: 500 });
    if (!request) return NextResponse.json({ error: "Request not found" }, { status: 404 });
    if (!isPlatformAdmin && request.org_id !== profile.org_id) {
      return NextResponse.json({ error: "This request belongs to another organization" }, { status: 403 });
    }
    if ((request.status ?? "pending") !== "pending") {
      return NextResponse.json({ error: `Request already ${request.status}` }, { status: 409 });
    }
    if (action === "approve" && request.user_id) {
      const { data: existingProfile } = await svc
        .from("profiles").select("org_id, role").eq("id", request.user_id).maybeSingle();
      if (existingProfile?.org_id && existingProfile.org_id !== request.org_id) {
        return NextResponse.json(
          { error: "This account already belongs to another organization; approving would move and downgrade it. Remove them there first." },
          { status: 409 }
        );
      }
    }

    const now = new Date().toISOString();
    const { data: updated, error: updErr } = await svc
      .from("membership_requests")
      .update({
        status: action === "approve" ? "approved" : "rejected",
        approved_at: now,
        approved_by: user.id,
      })
      .eq("id", id)
      .or("status.eq.pending,status.is.null")
      .select("id")
      .maybeSingle();
    if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });
    if (!updated) return NextResponse.json({ error: "Request was already decided" }, { status: 409 });

    const [{ data: requester }, { data: org }] = await Promise.all([
      svc.from("profiles").select("id,email,full_name,first_name,last_name,org_id,role").eq("id", request.user_id).maybeSingle(),
      svc.from("organizations").select("id,name").eq("id", request.org_id).maybeSingle(),
    ]);
    const requesterName =
      requester?.full_name ||
      `${requester?.first_name ?? ""} ${requester?.last_name ?? ""}`.trim() ||
      requester?.email || null;

    if (action === "approve" && request.user_id) {
      // Attach to the org as member; never downgrade an existing
      // owner/admin/manager of that same org.
      const keepRole =
        requester?.org_id === request.org_id && MANAGER_ROLES.includes(requester?.role ?? "");
      const { error: profErr } = await svc
        .from("profiles")
        .update({ org_id: request.org_id, ...(keepRole ? {} : { role: "member" }) })
        .eq("id", request.user_id);
      if (profErr) {
        console.error("[membership-requests] profile attach:", profErr.message);
        return NextResponse.json(
          { error: `Request approved but attaching the profile failed: ${profErr.message}` },
          { status: 500 }
        );
      }
      // Member identity: link/create the employee record so My Work,
      // timesheets and expenses work immediately (vendor invites
      // already create the contractor record; this was missing here).
      try {
        const { data: linkedEmp } = await svc
          .from("employees").select("id").eq("profile_id", request.user_id).maybeSingle();
        if (!linkedEmp) {
          const email = String(requester?.email ?? "").trim().toLowerCase();
          let unlinked: any = null;
          if (email) {
            const { data } = await svc.from("employees").select("id")
              .eq("org_id", request.org_id).ilike("email", email.replace(/[%_\\]/g, "\\$&"))
              .is("profile_id", null).order("created_at", { ascending: true })
              .limit(1).maybeSingle();
            unlinked = data;
          }
          if (unlinked) {
            await svc.from("employees").update({ profile_id: request.user_id })
              .eq("id", unlinked.id).is("profile_id", null);
          } else {
            const name =
              requester?.full_name ||
              `${requester?.first_name ?? ""} ${requester?.last_name ?? ""}`.trim() ||
              requester?.email || "Employee";
            await svc.from("employees").insert({
              org_id: request.org_id, profile_id: request.user_id,
              full_name: name, email: requester?.email ?? null,
              employment_type: "1099", role: "employee", created_by: user.id,
            });
          }
        }
      } catch (e: any) {
        console.error("[membership-requests] employee record:", e?.message);
      }
    }

    // In-app notification + (on approve) email to the requester. Best
    // effort: the decision itself is already saved.
    if (request.user_id) {
      await createNotifications(svc, {
        orgId: request.org_id,
        userIds: [request.user_id],
        title: action === "approve" ? "Membership approved" : "Membership request declined",
        body:
          action === "approve"
            ? `You are now a member of ${org?.name ?? "the organization"}.`
            : `Your request to join ${org?.name ?? "the organization"} was declined.`,
        link: action === "approve" ? "/dashboard" : "/dashboard/onboarding",
        type: action === "approve" ? "membership_approved" : "membership_declined",
        relatedType: "membership_request",
        relatedId: request.id,
        actorId: user.id,
      });
    }
    let emailStatus: string | null = null;
    if (action === "approve" && requester?.email) {
      emailStatus = await sendRenderedEmail({
        to: requester.email,
        email: membershipApprovedEmail({ name: requesterName, orgName: org?.name ?? null }),
        template: "membership_approved",
        organizationId: request.org_id ?? null,
        sentBy: user.id,
        sentByEmail: user.email ?? null,
        relatedType: "membership_request",
        relatedId: request.id,
        recipientProfileId: request.user_id ?? null,
      }).catch((e: any) => {
        console.error("[membership-requests] approval email:", e?.message ?? e);
        return "failed";
      });
    }

    console.log(`[membership-requests] ${action} request=${id} org=${request.org_id} by=${user.id} email=${emailStatus ?? "n/a"}`);
    return NextResponse.json({ ok: true, action, emailStatus });
  } catch (e: any) {
    captureError(e, { route: "api/membership-requests", method: "POST" });
    return NextResponse.json({ error: "Failed to update membership request" }, { status: 500 });
  }
}
