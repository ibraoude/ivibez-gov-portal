
import { NextResponse, NextRequest } from "next/server";
import type { Database } from "@/types/database";
import { secureRoute } from "@/lib/security/secure-route";
import { isUuid, safeFileName, isAllowedUpload, MAX_UPLOAD_FILES } from "@/lib/security/validate";
import { logAudit } from "@/lib/audit/log-audit";
import { logContractActivity } from "@/lib/contracts/log-contract-activity";
import { CONTRACT_ACTIVITY_TYPES } from "@/lib/contracts/activity-types";
import { notifyBestEffort, notifyContractStatus } from "@/lib/email/notify";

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
      // 0) Required field: contract_number (Insert requires string)
      const contract_number = String(body.contract_number || "").trim();
      if (contract_number.length > 100) {
        return NextResponse.json({ error: "contract_number too long" }, { status: 400 });
      }
      if (!contract_number) {
        return NextResponse.json(
          { error: "contract_number is required" },
          { status: 400 }
        );
      }

      // Coerce and sanitize optional fields
      const source_type = String(body.source_type || "manual");
      const gov_type = (String(body.gov_type || "").trim() || null) as string | null;
      const title = (String(body.title || "").trim() || null) as string | null;
      const description = (String(body.description || "").trim() || null) as string | null;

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

      const source_request_id =
        body.source_request_id && String(body.source_request_id).trim() !== ""
          ? String(body.source_request_id)
          : null;

      // Check if contract number already exists
        const { data: existingContract } = await supabase
          .from("contracts_visible")
          .select("id")
          .eq("contract_number", contract_number)
          .eq("org_id", org_id)
          .maybeSingle();

        if (existingContract) {
          return NextResponse.json(
            { error: "A contract with this contract number already exists." },
            { status: 409 }
          );
        }

      if (source_request_id) {
        if (!isUuid(source_request_id)) {
          return NextResponse.json({ error: "Invalid source_request_id" }, { status: 400 });
        }
        const { data: srcReq } = await supabase.from("service_requests_visible").select("id").eq("id", source_request_id).eq("org_id", org_id).maybeSingle();
        if (!srcReq) return NextResponse.json({ error: "Source request not found" }, { status: 404 });
      }

      // 3) Insert through the view write trigger (typed + RLS enforced;
      // trigger re-checks admin-or-manager-owning-it and returns the row).
      const { data: inserted, error: insertErr } = await supabase
        .from("contracts_visible")
        .insert({
          org_id,
          contract_number,         // <-- string (required on Insert)
          tracking_id,             // <-- string (required on Insert)
          source_type,             // <-- string (required on Insert)
          gov_type,                // string | null
          title,                   // string | null
          description,             // string | null
          final_amount,            // number | null
          period_start,            // string | null
          period_end,              // string | null
          owner_id,                // string | null
          client_id,               // string | null
          source_request_id,       // string | null        
          status: "active",        // string | null (Insert allows null; string is fine)
          admin_status: "awarded", // string | null
          last_updated: new Date().toISOString(),
        } satisfies Database["public"]["Tables"]["contracts"]["Insert"])
        .select("id, tracking_id")
        .single();

      if (insertErr || !inserted) {
        return NextResponse.json(
          { error: "Request failed" },
          { status: 400 }
        );
      }

      const contractId = inserted.id;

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
            contract_number,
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
      const uploads: string[] = [];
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
            if (!upErr) uploads.push(path);
          } catch {
            // non-fatal: skip file
          }
        }
      }

      await logAudit({ supabase, org_id, user_id: user.id, action: "contract_created", entity_type: "contract", entity_id: contractId, metadata: { contract_number } });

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
        tracking_id: inserted.tracking_id,
        uploaded: uploads.length,
      };
    }
  );
}
