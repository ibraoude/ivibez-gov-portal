
import { NextResponse, NextRequest } from "next/server";
import type { Database } from "@/types/database";
import { secureRoute } from "@/lib/security/secure-route";
import { isUuid, safeFileName, isAllowedUpload, MAX_UPLOAD_FILES } from "@/lib/security/validate";
import { logAudit } from "@/lib/audit/log-audit";
import { logContractActivity } from "@/lib/contracts/log-contract-activity";
import { CONTRACT_ACTIVITY_TYPES } from "@/lib/contracts/activity-types";
import { notifyBestEffort, notifyContractStatus } from "@/lib/email/notify";
import { registerContractAttachments } from "@/lib/contracts/contract-documents";

/** Generate a unique tracking id like CON-2026-4821-ABCD */
function generateTrackingId(prefix = "CON") {
  const year = new Date().getFullYear();
  const rand4 = Math.floor(1000 + Math.random() * 9000);
  const tail = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `${prefix}-${year}-${rand4}-${tail}`;
}

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  return secureRoute(
    req,
    {
      expectedAction: "contract_create",
      requireCaptcha: true,
      requireOrg: true,
      // Visibility (0016): admin creates for anyone; manager creates
      // assigned to themselves (owner_id derived below). Member: none.
      // secureRoute's client is user-scoped (RLS), never service-role.
      requiredRoles: ["admin", "owner", "super_admin", "manager"],
      logCaptcha: true, // optional: writes a small audit row
    },
    async ({ supabase, user, profile, body, formData, isPlatformAdmin }) => {
      // 0) contract_number is NOT accepted from the client (0024): any
      // body value is ignored and null is inserted so the DB trigger
      // generates IVB-YYYY-000001. The generated value is returned below.

      // Title is required.
      const title = String(body.title || "").trim();
      if (!title) {
        return NextResponse.json({ error: "title is required" }, { status: 400 });
      }
      if (title.length > 300) {
        return NextResponse.json({ error: "title too long" }, { status: 400 });
      }

      // Source: manual | service_request | crm | proposal
      // (legacy "request" maps to "service_request"). A legacy caller
      // sending only source_request_id implies a service-request source.
      const rawSourceType = String(body.source_type || "").trim().toLowerCase();
      let source_type = rawSourceType === "request" ? "service_request" : rawSourceType;
      if (!source_type) {
        source_type =
          body.source_request_id && String(body.source_request_id).trim() !== ""
            ? "service_request"
            : "manual";
      }
      if (!["manual", "service_request", "crm", "proposal"].includes(source_type)) {
        return NextResponse.json({ error: "Invalid source_type" }, { status: 400 });
      }
      const source_id =
        String(body.source_id || body.source_request_id || "").trim() || null;
      if (source_id && !isUuid(source_id)) {
        return NextResponse.json({ error: "Invalid source_id" }, { status: 400 });
      }
      if (source_id && source_type === "manual") {
        return NextResponse.json(
          { error: "source_id requires a non-manual source_type" },
          { status: 400 }
        );
      }

      // Entity (0024): entity_type validated; gov_type mirrors it for
      // existing readers. A legacy gov_type-only caller is honoured.
      const ENTITY_TYPES = [
        "federal", "state", "county", "city", "school",
        "public_authority", "military", "commercial", "individual", "other",
      ];
      const entity_type =
        String(body.entity_type || body.gov_type || "").trim().toLowerCase() || null;
      if (entity_type && !ENTITY_TYPES.includes(entity_type)) {
        return NextResponse.json({ error: "Invalid entity_type" }, { status: 400 });
      }
      const gov_type = entity_type;
      const entity_name = String(body.entity_name || "").trim() || null;
      const location = String(body.location || "").trim() || null;
      const payment_terms = String(body.payment_terms || "").trim() || null;
      if (entity_name && entity_name.length > 300) {
        return NextResponse.json({ error: "entity_name too long" }, { status: 400 });
      }
      if (location && location.length > 300) {
        return NextResponse.json({ error: "location too long" }, { status: 400 });
      }
      if (payment_terms && payment_terms.length > 500) {
        return NextResponse.json({ error: "payment_terms too long" }, { status: 400 });
      }
      const description = (String(body.description || "").trim() || null) as string | null;
      if (description && description.length > 10000) {
        return NextResponse.json({ error: "description too long" }, { status: 400 });
      }

      const final_amount =
        body.final_amount !== undefined &&
        body.final_amount !== null &&
        String(body.final_amount).trim() !== ""
          ? Number(body.final_amount)
          : null;

      const period_start = (String(body.period_start || "").trim() || null) as string | null;
      const period_end = (String(body.period_end || "").trim() || null) as string | null;
      // client_id is admin-assigned; a manager-sent value is ignored.
      const callerIsAdmin =
        isPlatformAdmin || ["owner", "admin", "super_admin"].includes(profile.role ?? "");
      const client_id = (callerIsAdmin
        ? String(body.client_id || "").trim() || null
        : null) as string | null;
      if (client_id && !isUuid(client_id)) {
        return NextResponse.json({ error: "Invalid client_id" }, { status: 400 });
      }
      if (final_amount !== null && (!Number.isFinite(final_amount) || final_amount < 0)) {
        return NextResponse.json({ error: "Invalid final_amount" }, { status: 400 });
      }
      const contractor_id = String(body.contractor_id || "").trim() || null;
      if (contractor_id && !isUuid(contractor_id)) {
        return NextResponse.json({ error: "Invalid contractor_id" }, { status: 400 });
      }
      // Period: valid dates, end on/after start.
      const startMs = period_start ? Date.parse(period_start) : null;
      const endMs = period_end ? Date.parse(period_end) : null;
      if ((period_start && Number.isNaN(startMs)) || (period_end && Number.isNaN(endMs))) {
        return NextResponse.json({ error: "Invalid period date" }, { status: 400 });
      }
      if (startMs !== null && endMs !== null && endMs < startMs) {
        return NextResponse.json(
          { error: "period_end must be on or after period_start" },
          { status: 400 }
        );
      }

      // org_id comes from secureRoute profile (RLS-safe)
      const org_id = profile.org_id;
      if (!org_id) {
        return NextResponse.json(
          { error: "User is not attached to an organization" },
          { status: 403 }
        );
      }

      // 1) Owner: a manager's contract is always assigned to the manager
      // (any owner_id in the body is ignored — assignment is admin-only).
      // An admin may set owner_id explicitly (validated same-org via
      // profiles_directory); otherwise the caller owns it (matches the
      // New Contract page: "Owner: you, assigned automatically").
      const isAdmin =
        isPlatformAdmin || ["owner", "admin", "super_admin"].includes(profile.role ?? "");
      let owner_id: string | null = user.id;
      if (isAdmin && body.owner_id && String(body.owner_id).trim() !== "") {
        const requestedOwner = String(body.owner_id).trim();
        if (!isUuid(requestedOwner)) {
          return NextResponse.json({ error: "Invalid owner_id" }, { status: 400 });
        }
        const { data: ownerRow } = await supabase
          .from("profiles_directory")
          .select("id")
          .eq("id", requestedOwner)
          .eq("org_id", org_id)
          .maybeSingle();
        if (!ownerRow) {
          return NextResponse.json(
            { error: "owner_id is not a member of this organization" },
            { status: 400 }
          );
        }
        owner_id = requestedOwner;
      }

      // 2) Generate a tracking_id and ensure uniqueness (reroll up to 3 times)
      let tracking_id = generateTrackingId();
      for (let i = 0; i < 3; i++) {
        // View reads: manager sees assigned rows only, so these duplicate
        // checks are best-effort for managers (DB constraints/random
        // tracking id are the backstop); admin sees the whole org.
        const { data: existing } = await supabase
          .from("contracts_visible")
          .select("id")
          .eq("tracking_id", tracking_id)
          .maybeSingle();
        if (!existing) break;
        tracking_id = generateTrackingId();
      }

      // client_id (admin-assigned above) must be a profile in this org.
      if (client_id) {
        const { data: clientRow } = await supabase
          .from("profiles_directory")
          .select("id")
          .eq("id", client_id)
          .eq("org_id", org_id)
          .maybeSingle();
        if (!clientRow) {
          return NextResponse.json(
            { error: "client_id is not a member of this organization" },
            { status: 400 }
          );
        }
      }

      // Source existence/org check via the visibility views (manager:
      // assigned rows only). crm_contacts_visible / proposals_visible /
      // contractors are not in types/database.ts yet, hence the cast.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const untyped = supabase as any;
      let source_request_id: string | null = null;
      let service_request_id: string | null = null;
      let source_crm_contact_id: string | null = null;
      let source_proposal_id: string | null = null;
      // Inherited client identity (0029): without it the client is
      // never emailed/notified and cannot claim the contract.
      let inheritedClientId: string | null = null;
      let inheritedClientEmail: string | null = null;
      let inheritedCrmId: string | null = null;
      if (source_id) {
        if (source_type === "service_request") {
          // Public requests may have org_id=null; view scopes visibility.
          const { data: src } = await supabase
            .from("service_requests_visible")
            .select("*")
            .eq("id", source_id)
            .or(`org_id.eq.${org_id},org_id.is.null`)
            .maybeSingle();
          if (!src) return NextResponse.json({ error: "Source request not found" }, { status: 404 });
          source_request_id = source_id;
          service_request_id = source_id;
          inheritedClientId = (src as any).client_id ?? (src as any).user_id ?? null;
          inheritedClientEmail = (src as any).requester_email ?? null;
          inheritedCrmId = (src as any).crm_contact_id ?? null;
          if (inheritedCrmId) source_crm_contact_id = inheritedCrmId;
        } else if (source_type === "crm") {
          const { data: src } = await untyped
            .from("crm_contacts_visible")
            .select("*")
            .eq("id", source_id)
            .eq("org_id", org_id)
            .maybeSingle();
          if (!src) return NextResponse.json({ error: "Source CRM contact not found" }, { status: 404 });
          source_crm_contact_id = source_id;
          inheritedCrmId = source_id;
          inheritedClientEmail = src.email ?? null;
          inheritedClientId = src.profile_id ?? null;
        } else if (source_type === "proposal") {
          const { data: src } = await untyped
            .from("proposals_visible")
            .select("*")
            .eq("id", source_id)
            .eq("org_id", org_id)
            .maybeSingle();
          if (!src) return NextResponse.json({ error: "Source proposal not found" }, { status: 404 });
          source_proposal_id = source_id;
          inheritedClientId = src.client_profile_id ?? null;
          inheritedClientEmail = src.client_email ?? null;
          inheritedCrmId = src.crm_contact_id ?? null;
          if (inheritedCrmId) source_crm_contact_id = inheritedCrmId;
        }
      }

      // Contractor (0024): must be a contractors row in this org
      // (RLS: manager sees only contractors they created). vendor_id
      // mirrors the contractor's login profile, null if they have none.
      let vendor_id: string | null = null;
      if (contractor_id) {
        const { data: contractorRow } = await untyped
          .from("contractors")
          .select("id, profile_id")
          .eq("id", contractor_id)
          .eq("org_id", org_id)
          .maybeSingle();
        if (!contractorRow) {
          return NextResponse.json({ error: "Contractor not found" }, { status: 404 });
        }
        vendor_id = (contractorRow.profile_id as string | null) ?? null;
      }

      // 3) Insert through the view write trigger (typed + RLS enforced;
      // trigger re-checks admin-or-manager-owning-it and returns the row).
      const { data: inserted, error: insertErr } = await supabase
        .from("contracts_visible")
        .insert({
          org_id,
          contract_number: null,   // DB trigger generates IVB-YYYY-000001 (0024)
          tracking_id,             // <-- string (required on Insert)
          source_type,             // <-- string (required on Insert)
          gov_type,                // mirrors entity_type
          entity_type,
          entity_name,
          location,
          payment_terms,
          title,
          description,             // string | null
          final_amount,            // number | null
          period_start,            // string | null
          period_end,              // string | null
          owner_id,                // string | null
          client_id: client_id ?? inheritedClientId,
          contractor_id,           // string | null
          vendor_id,               // contractor's profile_id, may be null
          source_request_id,       // string | null
          service_request_id,      // string | null
          source_crm_contact_id,   // string | null
          source_proposal_id,      // string | null
          status: "active",        // string | null (Insert allows null; string is fine)
          admin_status: "awarded", // string | null
          last_updated: new Date().toISOString(),
        } satisfies Database["public"]["Tables"]["contracts"]["Insert"])
        .select("id, tracking_id, contract_number")
        .single();

      if (insertErr || !inserted) {
        return NextResponse.json(
          { error: "Request failed" },
          { status: 400 }
        );
      }

      const contractId = inserted.id;
      if (inheritedClientEmail || inheritedCrmId) {
        try {
          await untyped.from("contracts").update({
            ...(inheritedClientEmail ? { client_email: inheritedClientEmail } : {}),
            ...(inheritedCrmId ? { crm_contact_id: inheritedCrmId } : {}),
          }).eq("id", contractId);
        } catch { /* pre-0029 crm column; notify still uses client_id */ }
        if (inheritedClientEmail) {
          try {
            await untyped.from("contracts")
              .update({ client_email: inheritedClientEmail }).eq("id", contractId);
          } catch { /* best-effort */ }
        }
      }

      try {
        await logContractActivity({
          supabase,
          contractId,
          activityType: CONTRACT_ACTIVITY_TYPES.CONTRACT_CREATED,
          actorId: user.id,
          actorEmail: user.email ?? null,
          note: "Contract created",
          details: inserted.tracking_id
            ? `Contract ${inserted.tracking_id} created`
            : "Contract created",
          metadata: {
            tracking_id: inserted.tracking_id,
            contract_number: inserted.contract_number,
            title,
            status: "active",
            admin_status: "awarded",
            source_type,
            gov_type,
            final_amount,
          },
        });
      } catch (e) {
        console.error("Failed to log contract activity:", e);
      }

      // 4) Handle file uploads if present
      const uploads: { path: string; name: string }[] = [];
      const files = (formData?.getAll("files") as File[]) || [];
      if (files.length) {
        for (const file of files.slice(0, MAX_UPLOAD_FILES)) {
          if (!(file instanceof File) || !isAllowedUpload(file)) continue;
          try {
            const bytes = new Uint8Array(await file.arrayBuffer());
            const path = `${org_id}/${contractId}/${Date.now()}_${safeFileName(file.name)}`;
            const { error: upErr } = await supabase.storage
              .from("contracts")
              .upload(path, bytes, {
                contentType: file.type || "application/octet-stream",
                upsert: false,
              });
            if (!upErr) uploads.push({ path, name: file.name });
          } catch {
            // non-fatal: skip file
          }
        }
      }
      // Auto-create a client_documents row per attachment (0031),
      // hidden from the client unless an admin marked these uploads
      // client-visible on the form. Best-effort; never fails create.
      if (uploads.length) {
        await registerContractAttachments({
          contractId,
          uploads,
          clientVisible:
            callerIsAdmin &&
            String(body.attachments_client_visible ?? "") === "true",
          createdBy: user.id,
        });
      }

      await logAudit({ supabase, org_id, user_id: user.id, action: "contract_created", entity_type: "contract", entity_id: contractId, metadata: { contract_number: inserted.contract_number, source_type, entity_type, contractor_id } });

      // Email the client (or assigned owner) the contract is active.
      // Non-blocking; no amount in the email. Self is skipped server-side.
      await notifyBestEffort("contract", (svc) =>
        notifyContractStatus(svc, contractId, {
          id: user.id, email: user.email ?? null,
          orgId: org_id, role: profile.role ?? null, isPlatformAdmin,
        }, { trusted: true })
      );

      // 5) Return success payload
      return {
        success: true,
        contract_id: contractId,
        contract_number: inserted.contract_number,
        tracking_id: inserted.tracking_id,
        uploaded: uploads.length,
      };
    }
  );
}
