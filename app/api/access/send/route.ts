/* eslint-disable @typescript-eslint/no-explicit-any -- contracts/proposals/client_documents 0020 columns are not in the generated Database types yet, same pattern as lib/email/notify.ts. */
// app/api/access/send/route.ts — email a client a signed access link
// (migration 0020) for one record, so they can view/approve it with no
// account: POST { resourceType, resourceId, email, name? } where
// resourceType is service_request | contract | proposal |
// client_document.
//
// Auth follows app/api/invoices/* (lib/invoices/access.ts
// authenticateInvoiceCaller: Bearer token or cookie session, profile +
// platform-admin lookup, service-role reads explicitly scoped).
// Callers must be platform admin (any org) or org owner/admin/manager
// and the resource must belong to the caller's org — otherwise 404,
// so other orgs' record ids cannot be probed.
//
// Side effects: stamps <table>.client_email = recipient on
// contracts/proposals/client_documents (best-effort, tolerates 0020
// not run yet; proposals also client_name when a name is given) so
// POST /api/access/claim and later status mail find the client by
// email. Issuing ROTATES any previous link for that resource +
// recipient. The raw token goes only into the emailed URL — it is
// redacted from the Email Log copy and never returned to the caller.
// Response: { ok, emailStatus, linkExpiresAt } where emailStatus is
// sent | failed | not_configured (see Email Log); ok means the link
// was issued and the send attempted.
import { NextRequest, NextResponse } from "next/server";
import { authenticateInvoiceCaller } from "@/lib/invoices/access";
import {
  ACCESS_RESOURCE_TYPES,
  issueAccessLink,
  type AccessResourceType,
} from "@/lib/access-links/token";
import {
  contractUpdateEmail,
  documentSharedEmail,
  proposalUpdateEmail,
  serviceRequestConfirmationEmail,
  type RenderedEmail,
} from "@/lib/email/templates";
import { sendRenderedEmail } from "@/lib/email/send";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { capString, isEmail, isUuid } from "@/lib/security/validate";
import { createNotifications, profileIdForEmail } from "@/lib/notifications/create";
import { emailIsContractor } from "@/lib/contractors/isolation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const label = (s: unknown) =>
  typeof s === "string" && s.trim() ? s.replaceAll("_", " ") : "shared";

/** Load the resource with email-safe columns only (never amounts). */
async function loadResource(
  svc: any,
  resourceType: AccessResourceType,
  resourceId: string
): Promise<any | null> {
  const table =
    resourceType === "service_request"
      ? "service_requests"
      : resourceType === "contract"
        ? "contracts"
        : resourceType === "proposal"
          ? "proposals"
          : "client_documents";
  const columns =
    resourceType === "service_request"
      ? "id,org_id,title,status,tracking_id,requester_email,form_data,assigned_to,client_id"
      : resourceType === "contract"
        ? "id,org_id,title,contract_number,status,owner_id,vendor_id,client_id,client_email"
        : resourceType === "proposal"
          ? "id,org_id,title,status,solicitation_number,owner_id,client_email"
          : "id,org_id,title,contract_id,created_by,client_email";
  const { data, error } = await svc
    .from(table)
    .select(columns)
    .eq("id", resourceId)
    .maybeSingle();
  if (error) {
    console.error("[access/send] load failed:", error.message);
    return null;
  }
  return data ?? null;
}

/** Best-effort client_email (0020) stamp; tolerates missing column. */
async function stampClientEmail(
  svc: any,
  table: "contracts" | "proposals" | "client_documents",
  id: string,
  email: string,
  name: string | null
): Promise<void> {
  try {
    const { error } = await svc
      .from(table)
      .update({ client_email: email })
      .eq("id", id);
    if (error) console.error(`[access/send] ${table}.client_email stamp:`, error.message);
  } catch {
    /* 0020 not run yet — link issue below will surface that */
  }
  if (table === "proposals" && name) {
    try {
      const { error } = await svc
        .from("proposals")
        .update({ client_name: name })
        .eq("id", id);
      if (error) console.error("[access/send] proposals.client_name stamp:", error.message);
    } catch {
      /* best-effort */
    }
  }
}

export async function POST(req: NextRequest) {
  try {
    if (!(await checkRateLimit(req, "POST:/api/access/send", 30))) {
      return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    }

    const body = await req.json().catch(() => null);
    const resourceType = body?.resourceType as AccessResourceType;
    const resourceId = typeof body?.resourceId === "string" ? body.resourceId.trim() : "";
    const email =
      typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    const name = capString(body?.name, 200);
    if (
      resourceType === "quote" ||
      !ACCESS_RESOURCE_TYPES.includes(resourceType) ||
      !isUuid(resourceId) ||
      !isEmail(email)
    ) {
      return NextResponse.json(
        { error: "resourceType, resourceId and a valid email are required" },
        { status: 400 }
      );
    }

    const auth = await authenticateInvoiceCaller(req);
    if ("error" in auth) return auth.error;
    const a = auth.access;
    if (!a.isPlatformAdmin && !a.isOrgAdmin && !a.isManager) {
      return NextResponse.json(
        { error: "Only an owner, admin or manager can send access links" },
        { status: 403 }
      );
    }

    const resource = await loadResource(a.svc, resourceType, resourceId);
    if (
      !resource ||
      (!a.isPlatformAdmin &&
        (!resource.org_id || resource.org_id !== a.organizationId))
    ) {
      return NextResponse.json({ error: "Resource not found" }, { status: 404 });
    }

    // 0034 amount visibility: a manager may send a client link only
    // for a record ASSIGNED to them (contract/proposal owner, request
    // assignee, document on their contract or created by them), and
    // never to themselves or to the contract vendor/owner — the link
    // is a client view with invoice/scope dollars.
    const callerEmail = (a.profile?.email ?? a.user.email ?? "").trim().toLowerCase();
    if (email === callerEmail) {
      return NextResponse.json(
        { error: "Access links go to the client, not to your own email" },
        { status: 403 }
      );
    }
    // Contractor isolation (0037): a client signed link (request /
    // contract / proposal / client document, with client prices and
    // invoices) is never sent to a contractor email.
    if (await emailIsContractor(a.svc, email)) {
      return NextResponse.json(
        { error: "That email belongs to a contractor. Client access links are not sent to contractor logins — contractors use their contractor portal." },
        { status: 403 }
      );
    }
    if (a.isManager && !a.isPlatformAdmin && !a.isOrgAdmin) {
      let assigned = false;
      if (resourceType === "contract" || resourceType === "proposal") {
        assigned = resource.owner_id === a.user.id;
      } else if (resourceType === "service_request") {
        assigned = resource.assigned_to === a.user.id;
      } else if (resource.contract_id) {
        const { data: c } = await a.svc.from("contracts")
          .select("owner_id").eq("id", resource.contract_id).maybeSingle();
        assigned = c?.owner_id === a.user.id;
      } else {
        assigned = resource.created_by === a.user.id;
      }
      if (!assigned) {
        return NextResponse.json({ error: "Resource not found" }, { status: 404 });
      }
    }
    if (resourceType === "contract") {
      for (const pid of [resource.vendor_id, resource.owner_id]) {
        if (!pid) continue;
        const { data: prof } = await a.svc.from("profiles")
          .select("email").eq("id", pid).maybeSingle();
        if (prof?.email && prof.email.trim().toLowerCase() === email) {
          return NextResponse.json(
            { error: "That email belongs to the contract vendor/owner, not the client" },
            { status: 403 }
          );
        }
      }
    }

    // Stamp the client email first so claim/status mail can match it
    // even if the send below is retried.
    if (resourceType === "contract") {
      await stampClientEmail(a.svc, "contracts", resource.id, email, name);
    } else if (resourceType === "proposal") {
      await stampClientEmail(a.svc, "proposals", resource.id, email, name);
    } else if (resourceType === "client_document") {
      // 0031: a hidden document's signed link would 404. Sending the
      // link is a deliberate share, so an admin sender marks it
      // client-visible; a manager must ask an admin to show it first
      // (visibility is an admin decision).
      try {
        const { data: doc } = await a.svc
          .from("client_documents")
          .select("client_visible")
          .eq("id", resource.id)
          .maybeSingle();
        if (doc && doc.client_visible === false) {
          if (!a.isPlatformAdmin && !a.isOrgAdmin) {
            return NextResponse.json(
              { error: "This document is hidden from the client. An owner or admin must show it to the client before a link can be sent." },
              { status: 403 }
            );
          }
          await a.svc
            .from("client_documents")
            .update({ client_visible: true })
            .eq("id", resource.id);
        }
      } catch { /* pre-0031: no visibility flag */ }
      await stampClientEmail(a.svc, "client_documents", resource.id, email, name);
    } else if (!resource.requester_email) {
      // service_requests has requester_email, not client_email: fill
      // it only when empty so claim-by-email can find the request.
      try {
        await a.svc
          .from("service_requests")
          .update({ requester_email: email })
          .eq("id", resource.id)
          .is("requester_email", null);
      } catch {
        /* best-effort */
      }
    }

    let link: { rawToken: string; expiresAt: string; url: string };
    try {
      link = await issueAccessLink(a.svc, {
        orgId: resource.org_id ?? null,
        resourceType,
        resourceId: resource.id,
        email,
        createdBy: a.user.id,
      });
    } catch (e) {
      console.error(
        "[access/send] link issue failed:",
        e instanceof Error ? e.message : e
      );
      return NextResponse.json(
        {
          error:
            "Could not create the access link — migration 0020 (client access links) may not be run in this Supabase project yet.",
        },
        { status: 500 }
      );
    }

    let emailContent: RenderedEmail;
    let template: string;
    if (resourceType === "contract") {
      // Approval-pending copy only when the record says so (0020
      // column read separately so pre-0020 degrades to generic copy).
      let actionNeeded = false;
      try {
        const { data } = await a.svc
          .from("contracts")
          .select("client_approval_status")
          .eq("id", resource.id)
          .maybeSingle();
        actionNeeded = data?.client_approval_status === "pending";
      } catch {
        /* generic approve-if-asked copy */
      }
      emailContent = contractUpdateEmail({
        name,
        title: resource.title || resource.contract_number || "Contract",
        status: label(resource.status),
        reference: resource.contract_number ?? null,
        accessUrl: link.url,
        actionNeeded,
      });
      template = "contract_access_link";
    } else if (resourceType === "proposal") {
      emailContent = proposalUpdateEmail({
        name,
        title: resource.title || "Proposal",
        status: label(resource.status),
        solicitation: resource.solicitation_number ?? null,
        accessUrl: link.url,
        clientFacing: true,
      });
      template = "proposal_access_link";
    } else if (resourceType === "client_document") {
      emailContent = documentSharedEmail({
        name,
        title: resource.title || "Document",
        accessUrl: link.url,
      });
      template = "document_shared";
    } else {
      const service =
        typeof resource.form_data?.service === "string"
          ? resource.form_data.service
          : null;
      emailContent = serviceRequestConfirmationEmail({
        name: name ?? "",
        service,
        tracking: resource.tracking_id ?? null,
        accessUrl: link.url,
      });
      template = "service_request_access_link";
    }

    const emailStatus = await sendRenderedEmail({
      to: email,
      email: emailContent,
      template,
      organizationId: resource.org_id ?? null,
      sentBy: a.user.id,
      sentByEmail: a.user.email ?? a.profile?.email ?? null,
      redactValues: [link.rawToken, link.url],
      relatedType: resourceType, relatedId: resource.id,
    });
    const recipientProfileId = await profileIdForEmail(a.svc, email);
    if (recipientProfileId) {
      await createNotifications(a.svc, {
        orgId: resource.org_id ?? null, userIds: [recipientProfileId],
        title: emailContent.subject, link: "/client",
        type: template, relatedType: resourceType, relatedId: resource.id,
        actorId: a.user.id, excludeUserId: a.user.id,
      });
    }

    return NextResponse.json({
      ok: true,
      emailStatus, // sent | failed | not_configured (see Email Log)
      linkExpiresAt: link.expiresAt,
    });
  } catch (e) {
    console.error("[access/send] error:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Failed to send access link" }, { status: 500 });
  }
}
