/* eslint-disable @typescript-eslint/no-explicit-any -- Part C tables are
   not in generated Database types until the parent migration lands. */
// Document retention — ADMIN ONLY (owner/admin own org, platform all).
// Manager/employee/client/contractor/auditor: no access at all.
//
// GET    /api/document-retention — policies + queue + source catalog.
// POST   { action:"create_policy", sourceTable, docType, retentionDays,
//          retentionAction, enabled?, legalHold?, legalHoldReason?, notes? }
//        { action:"add_recommended_defaults" }
//        { action:"scan" } — queue documents past their retention age.
//          Scan NEVER archives/deletes; it only creates pending items.
// PATCH  { action:"update_policy", policyId, ...fields }
//        { action:"queue", queueId, queueAction:
//            approve|skip|hold|release_hold|archive|delete,
//          legalHoldReason?, confirm? }
//          archive/delete execute only on approved-or-pending items
//          with no legal hold, and require confirm:true. Every step
//          is audit-logged.
// DELETE /api/document-retention?policyId= — remove a policy (queue
//        items it created stay, policy_id nulls).
import { NextRequest, NextResponse } from "next/server";
import { secureRoute, RouteError } from "@/lib/security/secure-route";
import { isUuid } from "@/lib/security/validate";
import { createServiceClient } from "@/lib/supabase/service";
import { actorFrom, requireAdmin, scopedOrgId, canAccessOrg } from "@/lib/server/actor";
import {
  RETENTION_SOURCES, RECOMMENDED_POLICIES, isRetentionSource,
  orgColumn, sourceTitle, sourceDocType, sourceStorage,
} from "@/lib/retention/sources";
import { logAudit } from "@/lib/audit/log-audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ACTIONS = ["review", "archive", "delete"];
const SCAN_LIMIT_PER_POLICY = 500;

function validatePolicyInput(body: any, partial = false) {
  const out: any = {};
  if (!partial || body.sourceTable !== undefined) {
    if (!isRetentionSource(body.sourceTable)) {
      throw new RouteError("Unknown document source.", 400);
    }
    out.source_table = body.sourceTable;
  }
  if (!partial || body.docType !== undefined) {
    const docType = String(body.docType ?? "*").trim().slice(0, 100);
    out.doc_type = docType || "*";
  }
  if (!partial || body.retentionDays !== undefined) {
    const days = Math.round(Number(body.retentionDays));
    if (!Number.isFinite(days) || days < 30 || days > 36500) {
      throw new RouteError("Retention must be 30–36500 days.", 400);
    }
    out.retention_days = days;
  }
  if (!partial || body.retentionAction !== undefined) {
    if (!ACTIONS.includes(body.retentionAction)) {
      throw new RouteError("Action must be review, archive or delete.", 400);
    }
    out.action = body.retentionAction;
  }
  if (body.enabled !== undefined) out.enabled = body.enabled === true;
  if (body.legalHold !== undefined) out.legal_hold = body.legalHold === true;
  if (body.legalHoldReason !== undefined) {
    out.legal_hold_reason =
      typeof body.legalHoldReason === "string"
        ? body.legalHoldReason.trim().slice(0, 500) || null
        : null;
  }
  if (body.notes !== undefined) {
    out.notes =
      typeof body.notes === "string" ? body.notes.trim().slice(0, 1000) || null : null;
  }
  return out;
}

async function scanOrg(svc: any, orgId: string, actorId: string) {
  const { data: policies } = await svc
    .from("document_retention_policies")
    .select("*")
    .eq("org_id", orgId)
    .eq("enabled", true);
  let queued = 0;
  let scanned = 0;
  const skippedPolicies: string[] = [];
  for (const policy of policies ?? []) {
    if (policy.legal_hold) {
      skippedPolicies.push(`${policy.source_table}/${policy.doc_type} (legal hold)`);
      continue;
    }
    const source = RETENTION_SOURCES[policy.source_table];
    if (!source) continue;
    const cutoff = new Date(
      Date.now() - policy.retention_days * 24 * 60 * 60 * 1000
    ).toISOString();
    let query = svc
      .from(source.table)
      .select(source.select)
      .eq(orgColumn(source), orgId)
      .lt("created_at", cutoff)
      .order("created_at", { ascending: true })
      .limit(SCAN_LIMIT_PER_POLICY);
    if (policy.doc_type !== "*" && source.docTypeColumn) {
      query = query.eq(source.docTypeColumn, policy.doc_type);
    }
    const { data: rows, error } = await query;
    if (error) {
      skippedPolicies.push(`${policy.source_table}/${policy.doc_type} (${error.message})`);
      continue;
    }
    scanned += rows?.length ?? 0;
    for (const row of rows ?? []) {
      const storage = sourceStorage(source, row);
      const { error: insertErr } = await svc
        .from("document_retention_queue")
        .insert({
          org_id: orgId,
          policy_id: policy.id,
          source_table: source.table,
          source_id: String(row.id),
          doc_type: sourceDocType(source, row),
          title: sourceTitle(source, row),
          storage_bucket: storage?.bucket ?? null,
          storage_path: storage?.path ?? null,
          document_created_at: row.created_at ?? null,
          eligible_at: cutoff,
          action: policy.action,
          status: "pending",
        });
      // Unique (org, source, id, action): already queued/skipped/done
      // items conflict and are left exactly as they are.
      if (!insertErr) queued += 1;
    }
  }
  await logAudit({
    supabase: svc, org_id: orgId, user_id: actorId,
    action: "document_retention_scan",
    entity_type: "document_retention", entity_id: orgId,
    metadata: { scanned, queued, skipped_policies: skippedPolicies },
  });
  return { scanned, queued, skippedPolicies };
}

async function executeQueueItem(
  svc: any,
  item: any,
  executeAction: "archive" | "delete",
  actorId: string
) {
  const source = RETENTION_SOURCES[item.source_table];
  if (!source) throw new RouteError("Unknown document source.", 400);
  const { data: row } = await svc
    .from(source.table)
    .select(source.select)
    .eq("id", item.source_id)
    .maybeSingle();
  if (!row) {
    await svc
      .from("document_retention_queue")
      .update({
        status: "skipped",
        error: "Source record no longer exists.",
        executed_by: actorId,
        executed_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("id", item.id);
    return { status: "skipped", detail: "Source record no longer exists." };
  }
  const storage = sourceStorage(source, row) ??
    (item.storage_bucket && item.storage_path
      ? { bucket: item.storage_bucket, path: item.storage_path }
      : null);

  if (executeAction === "archive") {
    let archivePath: string | null = null;
    if (storage) {
      archivePath =
        `${item.org_id}/${source.table}/${item.source_id}/` +
        storage.path.split("/").pop();
      const { error: copyErr } = await svc.storage
        .from(storage.bucket)
        .copy(storage.path, archivePath, {
          destinationBucket: "document-archive",
        });
      if (copyErr) {
        throw new RouteError(
          `Archive copy failed (original untouched): ${copyErr.message}`, 502
        );
      }
      const { error: removeErr } = await svc.storage
        .from(storage.bucket)
        .remove([storage.path]);
      if (removeErr) {
        throw new RouteError(
          `Archived copy saved, but removing the original failed: ${removeErr.message}`,
          502
        );
      }
    }
    if (source.clearOnArchive.length) {
      const clear: any = {};
      for (const col of source.clearOnArchive) clear[col] = null;
      // proposal_files.storage_path is NOT NULL: point it at the archive
      // path instead of clearing, so the row keeps a truthful pointer.
      if (source.table === "proposal_files" && archivePath) {
        clear.storage_path = `document-archive/${archivePath}`;
      }
      const { error } = await svc
        .from(source.table)
        .update(clear)
        .eq("id", item.source_id);
      if (error) {
        throw new RouteError(
          `File archived, but clearing the source pointer failed: ${error.message}`,
          502
        );
      }
    }
    await svc
      .from("document_retention_queue")
      .update({
        status: "archived",
        action: "archive",
        archive_bucket: storage ? "document-archive" : null,
        archive_path: archivePath,
        executed_by: actorId,
        executed_at: new Date().toISOString(),
        error: null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", item.id);
    return { status: "archived", archivePath };
  }

  // delete
  if (storage) {
    const { error: removeErr } = await svc.storage
      .from(storage.bucket)
      .remove([storage.path]);
    if (removeErr) {
      throw new RouteError(
        `Storage delete failed (record untouched): ${removeErr.message}`, 502
      );
    }
  }
  const { error: deleteErr } = await svc
    .from(source.table)
    .delete()
    .eq("id", item.source_id);
  if (deleteErr) {
    throw new RouteError(`Record delete failed: ${deleteErr.message}`, 502);
  }
  await svc
    .from("document_retention_queue")
    .update({
      status: "deleted",
      action: "delete",
      executed_by: actorId,
      executed_at: new Date().toISOString(),
      error: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", item.id);
  return { status: "deleted" };
}

export async function GET(req: NextRequest) {
  return secureRoute(
    req,
    { requireCaptcha: false, requireOrg: false, requiredRoles: [] },
    async (ctx) => {
      const actor = actorFrom(ctx);
      requireAdmin(actor);
      const url = new URL(req.url);
      const requested = url.searchParams.get("orgId");
      const orgId = scopedOrgId(actor, isUuid(requested) ? requested : null);
      if (!orgId) throw new RouteError("No organization specified.", 400);
      const svc: any = createServiceClient();
      const [{ data: policies }, { data: queue }] = await Promise.all([
        svc
          .from("document_retention_policies")
          .select("*")
          .eq("org_id", orgId)
          .order("source_table")
          .order("doc_type"),
        svc
          .from("document_retention_queue")
          .select("*")
          .eq("org_id", orgId)
          .order("created_at", { ascending: false })
          .limit(500),
      ]);
      return NextResponse.json({
        ok: true,
        orgId,
        policies: policies ?? [],
        queue: queue ?? [],
        sources: Object.values(RETENTION_SOURCES).map((s) => ({
          table: s.table,
          label: s.label,
          knownDocTypes: s.knownDocTypes,
          hasFile: Boolean(s.storagePathColumn),
        })),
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
      requireAdmin(actor);
      const body = ctx.body ?? {};
      const orgId = scopedOrgId(actor, isUuid(body.orgId) ? body.orgId : null);
      if (!orgId) throw new RouteError("No organization specified.", 400);
      const svc: any = createServiceClient();

      if (body.action === "create_policy") {
        const fields = validatePolicyInput(body);
        const { data, error } = await svc
          .from("document_retention_policies")
          .insert({
            org_id: orgId, ...fields,
            created_by: actor.userId, updated_by: actor.userId,
          })
          .select("*")
          .single();
        if (error) {
          throw new RouteError(
            error.message.includes("duplicate")
              ? "A policy already exists for that source + document type. Edit it instead."
              : error.message,
            400
          );
        }
        await logAudit({
          supabase: svc, org_id: orgId, user_id: actor.userId,
          action: "document_retention_policy_created",
          entity_type: "document_retention_policy", entity_id: data.id,
          metadata: fields,
        });
        return NextResponse.json({ ok: true, policy: data });
      }

      if (body.action === "add_recommended_defaults") {
        let created = 0;
        for (const p of RECOMMENDED_POLICIES) {
          const { error } = await svc
            .from("document_retention_policies")
            .insert({
              org_id: orgId, ...p,
              created_by: actor.userId, updated_by: actor.userId,
            });
          if (!error) created += 1;
        }
        await logAudit({
          supabase: svc, org_id: orgId, user_id: actor.userId,
          action: "document_retention_defaults_added",
          entity_type: "document_retention", entity_id: orgId,
          metadata: { created },
        });
        return NextResponse.json({ ok: true, created });
      }

      if (body.action === "scan") {
        const result = await scanOrg(svc, orgId, actor.userId);
        return NextResponse.json({ ok: true, ...result });
      }

      throw new RouteError("Unknown action.", 400);
    }
  );
}

export async function PATCH(req: NextRequest) {
  return secureRoute(
    req,
    { requireCaptcha: false, requireOrg: false, requiredRoles: [] },
    async (ctx) => {
      const actor = actorFrom(ctx);
      requireAdmin(actor);
      const body = ctx.body ?? {};
      const svc: any = createServiceClient();

      if (body.action === "update_policy") {
        if (!isUuid(body.policyId)) throw new RouteError("policyId is required.", 400);
        const { data: existing } = await svc
          .from("document_retention_policies")
          .select("*")
          .eq("id", body.policyId)
          .maybeSingle();
        if (!existing || !canAccessOrg(actor, existing.org_id)) {
          throw new RouteError("Policy not found.", 404);
        }
        const fields = validatePolicyInput(body, true);
        const { data, error } = await svc
          .from("document_retention_policies")
          .update({
            ...fields,
            updated_by: actor.userId,
            updated_at: new Date().toISOString(),
          })
          .eq("id", body.policyId)
          .select("*")
          .single();
        if (error) throw new RouteError(error.message, 400);
        await logAudit({
          supabase: svc, org_id: existing.org_id, user_id: actor.userId,
          action: "document_retention_policy_updated",
          entity_type: "document_retention_policy", entity_id: body.policyId,
          metadata: { before: existing, after: data },
        });
        return NextResponse.json({ ok: true, policy: data });
      }

      if (body.action === "queue") {
        if (!isUuid(body.queueId)) throw new RouteError("queueId is required.", 400);
        const { data: item } = await svc
          .from("document_retention_queue")
          .select("*")
          .eq("id", body.queueId)
          .maybeSingle();
        if (!item || !canAccessOrg(actor, item.org_id)) {
          throw new RouteError("Queue item not found.", 404);
        }
        const queueAction = body.queueAction;
        const now = new Date().toISOString();
        const finish = async (patch: any, auditAction: string, extra: any = {}) => {
          const { data, error } = await svc
            .from("document_retention_queue")
            .update({ ...patch, updated_at: now })
            .eq("id", item.id)
            .select("*")
            .single();
          if (error) throw new RouteError(error.message, 400);
          await logAudit({
            supabase: svc, org_id: item.org_id, user_id: actor.userId,
            action: auditAction,
            entity_type: "document_retention_queue", entity_id: item.id,
            metadata: {
              source_table: item.source_table, source_id: item.source_id,
              doc_type: item.doc_type, title: item.title, ...extra,
            },
          });
          return NextResponse.json({ ok: true, item: data, ...extra });
        };

        if (queueAction === "hold") {
          return finish(
            {
              legal_hold: true,
              legal_hold_reason:
                typeof body.legalHoldReason === "string"
                  ? body.legalHoldReason.trim().slice(0, 500) || null
                  : item.legal_hold_reason,
            },
            "document_retention_legal_hold_set"
          );
        }
        if (queueAction === "release_hold") {
          return finish(
            { legal_hold: false, legal_hold_reason: null },
            "document_retention_legal_hold_released"
          );
        }
        if (item.legal_hold) {
          throw new RouteError(
            "This item is on legal hold. Release the hold before approving, archiving or deleting it.",
            409
          );
        }
        if (queueAction === "approve") {
          if (item.status !== "pending") {
            throw new RouteError(`Item is already ${item.status}.`, 409);
          }
          return finish(
            { status: "approved", reviewed_by: actor.userId, reviewed_at: now },
            "document_retention_approved"
          );
        }
        if (queueAction === "skip") {
          if (!["pending", "approved"].includes(item.status)) {
            throw new RouteError(`Item is already ${item.status}.`, 409);
          }
          return finish(
            { status: "skipped", reviewed_by: actor.userId, reviewed_at: now },
            "document_retention_skipped"
          );
        }
        if (queueAction === "archive" || queueAction === "delete") {
          if (!["pending", "approved"].includes(item.status)) {
            throw new RouteError(`Item is already ${item.status}.`, 409);
          }
          if (body.confirm !== true) {
            throw new RouteError(
              `Confirm ${queueAction} explicitly — this cannot be undone from the queue.`,
              400
            );
          }
          try {
            const result = await executeQueueItem(
              svc, item, queueAction, actor.userId
            );
            await logAudit({
              supabase: svc, org_id: item.org_id, user_id: actor.userId,
              action:
                queueAction === "archive"
                  ? "document_retention_archived"
                  : "document_retention_deleted",
              entity_type: "document_retention_queue", entity_id: item.id,
              metadata: {
                source_table: item.source_table, source_id: item.source_id,
                doc_type: item.doc_type, title: item.title,
                storage_bucket: item.storage_bucket,
                storage_path: item.storage_path, ...result,
              },
            });
            const { data: updated } = await svc
              .from("document_retention_queue")
              .select("*")
              .eq("id", item.id)
              .single();
            return NextResponse.json({ ok: true, item: updated, ...result });
          } catch (e: any) {
            await svc
              .from("document_retention_queue")
              .update({
                status: "failed",
                error: String(e?.message ?? e).slice(0, 500),
                updated_at: now,
              })
              .eq("id", item.id);
            throw e;
          }
        }
        throw new RouteError("Unknown queue action.", 400);
      }

      throw new RouteError("Unknown action.", 400);
    }
  );
}

export async function DELETE(req: NextRequest) {
  return secureRoute(
    req,
    { requireCaptcha: false, requireOrg: false, requiredRoles: [] },
    async (ctx) => {
      const actor = actorFrom(ctx);
      requireAdmin(actor);
      const policyId = new URL(req.url).searchParams.get("policyId");
      if (!isUuid(policyId)) throw new RouteError("policyId is required.", 400);
      const svc: any = createServiceClient();
      const { data: existing } = await svc
        .from("document_retention_policies")
        .select("*")
        .eq("id", policyId)
        .maybeSingle();
      if (!existing || !canAccessOrg(actor, existing.org_id)) {
        throw new RouteError("Policy not found.", 404);
      }
      const { error } = await svc
        .from("document_retention_policies")
        .delete()
        .eq("id", policyId);
      if (error) throw new RouteError(error.message, 400);
      await logAudit({
        supabase: svc, org_id: existing.org_id, user_id: actor.userId,
        action: "document_retention_policy_deleted",
        entity_type: "document_retention_policy", entity_id: policyId,
        metadata: { policy: existing },
      });
      return NextResponse.json({ ok: true });
    }
  );
}
