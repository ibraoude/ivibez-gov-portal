
// app/api/contracts/[id]/route.ts
import { NextResponse } from "next/server";
import { IdRouteContext } from "@/lib/types/route-context";
import { NextRequest } from "next/server";
import type { Database } from "@/types/database";
import { secureRoute } from "@/lib/security/secure-route";
import { isUuid, safeFileName, isAllowedUpload, MAX_UPLOAD_FILES } from "@/lib/security/validate";
import { logAudit } from "@/lib/audit/log-audit";
import { CONTRACT_STATUS_FLOW } from "@/lib/contracts/status-flow";
import { notifyBestEffort, notifyContractStatus } from "@/lib/email/notify";
import { registerContractAttachments } from "@/lib/contracts/contract-documents";
import {
  ENTITY_TYPES, normalizeEntityType, normalizeSourceType,
} from "@/lib/contracts/contract-form";

export const runtime = "nodejs";

export async function PUT(req: NextRequest, context: IdRouteContext
) {
  const { id } = await context.params;

  return secureRoute(
    req,
    {
      expectedAction: "contract_update",
      requireCaptcha: true,
      requireOrg: true,
      // Visibility (0016): admin edits any contract in the org;
      // manager/member only contracts assigned to them (owner_id = caller),
      // enforced explicitly below and again by the view write trigger.
      // secureRoute's client is user-scoped (RLS), never service-role.
      requiredRoles: ["admin", "owner", "super_admin", "manager", "member"],
      logCaptcha: true,
    },
    async ({ supabase, profile, body, formData, user, isPlatformAdmin }) => {
      const isAdmin =
        isPlatformAdmin || ["owner", "admin", "super_admin"].includes(profile.role ?? "");
      const isMember = !isAdmin && profile.role === "member";

      // 1) Fetch via contracts_visible: a member has no base-table SELECT,
      // so the base table would 404 their own assigned contract. The view
      // scopes rows (admin org-wide, manager/member assigned-only);
      // final_amount is masked for members and is not read here.
      const { data: existing, error: getErr } = await supabase
        .from("contracts_visible")
        .select("id, org_id, owner_id, vendor_id, client_id, status, contractor_id, source_type")
        .eq("id", id)
        .maybeSingle();

      if (getErr || !existing) {
        return NextResponse.json({ error: "Contract not found" }, { status: 404 });
      }
      // Previously a contract with org_id=null was editable by any org admin.
      if (!isPlatformAdmin && (!existing.org_id || profile.org_id !== existing.org_id)) {
        return NextResponse.json({ error: "Cross-organization access denied" }, { status: 403 });
      }
      // Manager/member: assigned contracts only. (The view also returns
      // rows where the caller is vendor/client — that is not assignment.)
      if (!isAdmin && existing.owner_id !== user.id) {
        return NextResponse.json(
          { error: "Only the assigned owner or an admin can update this contract" },
          { status: 403 }
        );
      }

      const has = (k: string) => body != null && k in body && body[k] !== undefined;
      const sentValue = (k: string) =>
        has(k) && body[k] !== null && String(body[k]).trim() !== "";

      // Assignment + admin-stage fields are admin-only; final_amount is
      // additionally off-limits to members (they cannot see it). The edit
      // page omits these keys for non-admins/members, so a present value
      // here is a direct API attempt — reject rather than silently apply.
      if (!isAdmin) {
        for (const k of ["owner_id", "vendor_id", "client_id", "admin_status"]) {
          if (sentValue(k)) {
            return NextResponse.json(
              { error: `Only an admin can change ${k}` },
              { status: 403 }
            );
          }
        }
        if (isMember && sentValue("final_amount")) {
          return NextResponse.json(
            { error: "Employees cannot change final_amount" },
            { status: 403 }
          );
        }
        if (isMember) {
          for (const k of ["contractor_id", "source_id", "payment_terms"]) {
            if (sentValue(k)) {
              return NextResponse.json(
                { error: `Only an admin or manager can change ${k}` },
                { status: 403 }
              );
            }
          }
        }
      }

      for (const k of ["client_id", "owner_id", "vendor_id", "contractor_id", "source_id"]) {
        if (sentValue(k) && !isUuid(String(body[k]))) {
          return NextResponse.json({ error: `Invalid ${k}` }, { status: 400 });
        }
      }
      if (body.status && !(CONTRACT_STATUS_FLOW as readonly string[]).includes(String(body.status))) {
        return NextResponse.json({ error: "Invalid status" }, { status: 400 });
      }
      if (sentValue("final_amount")) {
        const n = Number(body.final_amount);
        if (!Number.isFinite(n) || n < 0) return NextResponse.json({ error: "Invalid final_amount" }, { status: 400 });
      }
      if (has("title") && !String(body.title ?? "").trim()) {
        return NextResponse.json({ error: "title is required" }, { status: 400 });
      }
      // Entity (0024): validate vocabulary; legacy gov_type honoured.
      const entityTypeRaw = has("entity_type") ? body.entity_type
        : has("gov_type") ? body.gov_type : undefined;
      const entity_type = entityTypeRaw === undefined
        ? undefined
        : normalizeEntityType(String(entityTypeRaw ?? "")) || null;
      if (entity_type && !ENTITY_TYPES.includes(entity_type)) {
        return NextResponse.json({ error: "Invalid entity_type" }, { status: 400 });
      }
      for (const [k, max] of [["entity_name", 300], ["location", 300],
                              ["payment_terms", 500], ["description", 10000],
                              ["title", 300]] as const) {
        if (sentValue(k) && String(body[k]).trim().length > max) {
          return NextResponse.json({ error: `${k} too long` }, { status: 400 });
        }
      }
      // Source + linked record (0024 vocabulary; legacy "request" maps).
      const source_type = has("source_type")
        ? normalizeSourceType(String(body.source_type ?? ""))
        : undefined;
      const source_id = has("source_id")
        ? String(body.source_id ?? "").trim() || null
        : undefined;
      const effectiveSource = source_type ?? normalizeSourceType(existing.source_type);
      if (source_id && effectiveSource === "manual") {
        return NextResponse.json(
          { error: "source_id requires a non-manual source_type" },
          { status: 400 }
        );
      }
      if (has("source_type") && effectiveSource !== "manual" && source_id === null) {
        return NextResponse.json(
          { error: "Select the linked record for this source" },
          { status: 400 }
        );
      }
      // Period dates valid + ordered (only when both sent, as the form does).
      if (sentValue("period_start") && Number.isNaN(Date.parse(String(body.period_start)))) {
        return NextResponse.json({ error: "Invalid period_start" }, { status: 400 });
      }
      if (sentValue("period_end") && Number.isNaN(Date.parse(String(body.period_end)))) {
        return NextResponse.json({ error: "Invalid period_end" }, { status: 400 });
      }
      if (sentValue("period_start") && sentValue("period_end") &&
          Date.parse(String(body.period_end)) < Date.parse(String(body.period_start))) {
        return NextResponse.json(
          { error: "period_end must be on or after period_start" },
          { status: 400 }
        );
      }

      // Same-org validation for assignment + source links (mirrors create).
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const untyped = supabase as any;
      if (isAdmin) {
        for (const k of ["client_id", "owner_id"] as const) {
          if (sentValue(k)) {
            const { data: person } = await supabase
              .from("profiles_directory")
              .select("id")
              .eq("id", String(body[k]))
              .eq("org_id", existing.org_id as string)
              .maybeSingle();
            if (!person) {
              return NextResponse.json(
                { error: `${k} is not a member of this organization` },
                { status: 400 }
              );
            }
          }
        }
      }
      let contractorVendorId: string | null | undefined = undefined;
      if (has("contractor_id") && !isMember) {
        const contractorId = String(body.contractor_id ?? "").trim() || null;
        if (contractorId) {
          const { data: contractorRow } = await untyped
            .from("contractors")
            .select("id, profile_id")
            .eq("id", contractorId)
            .eq("org_id", existing.org_id as string)
            .maybeSingle();
          if (!contractorRow) {
            return NextResponse.json({ error: "Contractor not found" }, { status: 404 });
          }
          contractorVendorId = (contractorRow.profile_id as string | null) ?? null;
        } else if (existing.contractor_id) {
          // Clearing a previously assigned contractor also clears vendor.
          // (Empty + no contractor_id on file = legacy vendor assignment,
          // preserved untouched.)
          contractorVendorId = null;
        }
      }
      if (source_id && !isMember) {
        const table = effectiveSource === "service_request" ? "service_requests_visible"
          : effectiveSource === "crm" ? "crm_contacts_visible"
          : "proposals_visible";
        // Public service requests may carry org_id=null (no account/org
        // at submission); the visibility view already scopes what this
        // caller may see, so accept same-org OR unclaimed-null-org.
        // CRM/proposal rows always have an org and stay strict via view.
        let srcQuery = untyped.from(table).select("id").eq("id", source_id);
        srcQuery = effectiveSource === "service_request"
          ? srcQuery.or(`org_id.eq.${existing.org_id},org_id.is.null`)
          : srcQuery.eq("org_id", existing.org_id as string);
        const { data: src } = await srcQuery.maybeSingle();
        if (!src) {
          return NextResponse.json({ error: "Linked source record not found" }, { status: 404 });
        }
      }

      // 2) Patch ONLY fields present in the body. A missing field means
      // "unchanged" — critically final_amount/client_id/admin_status,
      // which the edit page omits for members/non-admins so masked or
      // admin-only values are never blanked. A present empty string
      // clears a nullable field (admin clearing client_id, etc.).
      const patch: Database["public"]["Tables"]["contracts"]["Update"] = {
        last_updated: new Date().toISOString(),
      };
      // contract_number is locked (auto-generated, 0024) — any sent
      // value is ignored, never patched.
      if (source_type !== undefined) patch.source_type = source_type;
      if (entity_type !== undefined) {
        patch.entity_type = entity_type;
        patch.gov_type = entity_type; // mirror for legacy readers
      }
      if (has("entity_name")) patch.entity_name = toStrOrNull(body.entity_name);
      if (has("location")) patch.location = toStrOrNull(body.location);
      if (!isMember && has("payment_terms")) patch.payment_terms = toStrOrNull(body.payment_terms);
      if (!isMember && (has("source_type") || has("source_id"))) {
        // Keep exactly one provenance link, matching the source.
        patch.source_request_id = effectiveSource === "service_request" ? (source_id ?? null) : null;
        patch.service_request_id = effectiveSource === "service_request" ? (source_id ?? null) : null;
        patch.source_crm_contact_id = effectiveSource === "crm" ? (source_id ?? null) : null;
        patch.source_proposal_id = effectiveSource === "proposal" ? (source_id ?? null) : null;
      }
      if (!isMember && has("contractor_id")) {
        patch.contractor_id = toStrOrNull(body.contractor_id);
        if (contractorVendorId !== undefined) patch.vendor_id = contractorVendorId;
      }
      if (has("title")) patch.title = toStrOrNull(body.title);
      if (has("description")) patch.description = toStrOrNull(body.description);
      if (has("period_start")) patch.period_start = toStrOrNull(body.period_start);
      if (has("period_end")) patch.period_end = toStrOrNull(body.period_end);
      if (has("status")) patch.status = toStrOrNull(body.status);
      if (isAdmin) {
        if (has("final_amount")) patch.final_amount = toNumOrNull(body.final_amount);
        if (has("client_id")) patch.client_id = toStrOrNull(body.client_id);
        if (has("admin_status")) patch.admin_status = toStrOrNull(body.admin_status);
        if (has("owner_id")) patch.owner_id = toStrOrNull(body.owner_id);
        if (has("vendor_id") && contractorVendorId === undefined) {
          patch.vendor_id = toStrOrNull(body.vendor_id);
        }
      } else if (!isMember && has("final_amount")) {
        // Manager on their assigned contract may set the amount (visible
        // to them); member final_amount never reaches the patch.
        patch.final_amount = toNumOrNull(body.final_amount);
      }

      // Remove keys that are undefined to avoid unintended overwrites
      Object.keys(patch).forEach((k) => {
        const key = k as keyof typeof patch;
        if (patch[key] === undefined) delete patch[key];
      });

      // 3) Update through the view write trigger (member base-table UPDATE
      // matches 0 rows; the trigger re-checks assignment and preserves
      // masked final_amount). .select() proves a row actually changed.
      const { data: updatedRows, error: updErr } = await supabase
        .from("contracts_visible")
        .update(patch)
        .eq("id", id)
        .select("id");
      if (updErr) {
        return NextResponse.json({ error: "Request failed" }, { status: 400 });
      }
      if (!updatedRows?.length) {
        return NextResponse.json(
          { error: "Contract not found or not assigned to you" },
          { status: 403 }
        );
      }

      // 4) Upload new files (if any)
      const uploads: { path: string; name: string }[] = [];
      const files = (formData?.getAll("files") as File[]) || [];
      if (files.length) {
        const orgId = existing.org_id || profile.org_id || "unknown";
        for (const file of files.slice(0, MAX_UPLOAD_FILES)) {
          if (!(file instanceof File) || !isAllowedUpload(file)) continue;
          try {
            const bytes = new Uint8Array(await file.arrayBuffer());
            const path = `${orgId}/${id}/${Date.now()}_${safeFileName(file.name)}`;
            const { error: upErr } = await supabase.storage
              .from("contracts")
              .upload(path, bytes, {
                contentType: file.type || "application/octet-stream",
                upsert: false,
              });
            if (!upErr) uploads.push({ path, name: file.name });
          } catch {
            // ignore single-file failure
          }
        }
      }
      // Auto-create client_documents rows (0031), hidden unless an
      // admin marked these uploads client-visible. Best-effort.
      if (uploads.length) {
        await registerContractAttachments({
          contractId: id,
          uploads,
          clientVisible:
            isAdmin &&
            String(body.attachments_client_visible ?? "") === "true",
          createdBy: user.id,
        });
      }

      await logAudit({ supabase, org_id: existing.org_id, user_id: user.id, action: "contract_updated", entity_type: "contract", entity_id: id, metadata: { uploaded: uploads.length } });

      // Email client/vendor/owner only when the status actually
      // changed. Non-blocking; no amount in the email.
      if (patch.status && patch.status !== existing.status) {
        await notifyBestEffort("contract", (svc) =>
          notifyContractStatus(svc, id, {
            id: user.id, email: user.email ?? null,
            orgId: existing.org_id, role: profile.role ?? null, isPlatformAdmin,
          }, { trusted: true })
        );
      }
      return { ok: true, uploaded: uploads.length };
    }
  );
}

/* ---------------- helpers ---------------- */

// For update fields that are `string | null` (nullable) → send string or explicit null
function toStrOrNull(v: unknown): string | null {
  const s = (v ?? "").toString().trim();
  return s ? s : null;
}

function toNumOrNull(v: unknown): number | null {
  const s = (v ?? "").toString().trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
