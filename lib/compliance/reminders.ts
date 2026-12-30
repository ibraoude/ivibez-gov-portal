/* eslint-disable @typescript-eslint/no-explicit-any -- Part B tables/columns are not in generated Database types yet. */
// lib/compliance/reminders.ts — server-only contractor compliance
// expiry collection + reminders (Part B).
//
// collectComplianceItems() merges approved-document expiry dates with
// the dates tracked on the contractor record (see compliance.ts).
// runComplianceReminders() emails contractor + org admins and creates
// in-app notifications at 30/14/7/0 days before expiry. Dedupe:
// contractor_compliance_reminders UNIQUE (contractor, kind, expiry,
// stage), claimed BEFORE sending. Only the current stage fires.
// Contractor emails/notifications carry no amounts and no client
// data; the notification uses relatedType 'contractor' + the
// /contractor/compliance link so it passes contractor isolation.
import { ADMIN_EMAIL, sendRenderedEmail } from "@/lib/email/send";
import {
  complianceExpiryAdminEmail,
  complianceExpiryContractorEmail,
} from "@/lib/email/gaps-b-templates";
import { createNotifications, orgAdminIds } from "@/lib/notifications/create";
import { diffDays, todayUtc } from "@/lib/billing/recurring";
import {
  COMPLIANCE_KINDS,
  complianceLabel,
  complianceStage,
  type ComplianceItem,
  type ComplianceKind,
} from "./compliance";

const CONTRACTOR_COLUMNS =
  "id,org_id,profile_id,company_name,contact_name,email,status," +
  "insurance_expiry,license_expiry,w9_expiry_date,agreement_expiry_date";

export async function collectComplianceItems(
  svc: any,
  opts: { orgId?: string | null; contractorIds?: string[] | null; today?: string } = {}
): Promise<ComplianceItem[]> {
  const today = opts.today ?? todayUtc();
  let query = svc.from("contractors").select(CONTRACTOR_COLUMNS)
    .in("status", ["onboarding", "active"]);
  if (opts.orgId) query = query.eq("org_id", opts.orgId);
  if (opts.contractorIds) {
    if (!opts.contractorIds.length) return [];
    query = query.in("id", opts.contractorIds);
  }
  let { data: contractors, error } = await query.limit(1000);
  if (error) {
    // Pre-Part-B database: w9/agreement expiry columns absent.
    ({ data: contractors, error } = await svc
      .from("contractors")
      .select(CONTRACTOR_COLUMNS.replace(",w9_expiry_date,agreement_expiry_date", ""))
      .in("status", ["onboarding", "active"])
      .limit(1000));
    if (error) throw new Error(`contractors: ${error.message}`);
    if (opts.orgId) contractors = (contractors ?? []).filter((c: any) => c.org_id === opts.orgId);
    if (opts.contractorIds) {
      contractors = (contractors ?? []).filter((c: any) => opts.contractorIds!.includes(c.id));
    }
  }
  if (!contractors?.length) return [];

  const ids = contractors.map((c: any) => c.id);
  const { data: docs } = await svc
    .from("contractor_documents")
    .select("id,contractor_id,doc_type,expiry_date")
    .in("contractor_id", ids)
    .eq("review_status", "approved")
    .not("expiry_date", "is", null)
    .in("doc_type", COMPLIANCE_KINDS.map((k) => k.value))
    .order("expiry_date", { ascending: false })
    .limit(5000);

  // Latest approved expiry per contractor+kind.
  const docExpiry = new Map<string, { expiry: string; docId: string }>();
  for (const d of docs ?? []) {
    const key = `${d.contractor_id}:${d.doc_type}`;
    if (!docExpiry.has(key)) docExpiry.set(key, { expiry: d.expiry_date, docId: d.id });
  }

  const items: ComplianceItem[] = [];
  for (const c of contractors) {
    for (const kind of COMPLIANCE_KINDS) {
      const doc = docExpiry.get(`${c.id}:${kind.value}`);
      const recordDate = kind.contractorColumn ? c[kind.contractorColumn] : null;
      const expiry = doc?.expiry ?? recordDate ?? null;
      if (!expiry) continue;
      items.push({
        contractor_id: c.id,
        org_id: c.org_id ?? null,
        company_name: c.company_name,
        contact_name: c.contact_name ?? null,
        email: c.email ?? null,
        profile_id: c.profile_id ?? null,
        status: c.status,
        kind: kind.value as ComplianceKind,
        label: complianceLabel(kind.value),
        expiry_date: expiry,
        days_left: diffDays(today, expiry),
        source: doc ? "document" : "contractor_record",
        document_id: doc?.docId ?? null,
      });
    }
  }
  return items.sort((a, b) => a.days_left - b.days_left);
}

export async function runComplianceReminders(
  svc: any,
  opts: { today?: string; limit?: number } = {}
): Promise<{ items: number; reminded: number; skipped: number }> {
  const today = opts.today ?? todayUtc();
  const items = await collectComplianceItems(svc, { today });
  let reminded = 0;
  let skipped = 0;

  for (const item of items.slice(0, opts.limit ?? 200)) {
    const stage = complianceStage(item.days_left);
    if (stage == null) { skipped++; continue; }

    // Claim first — unique (contractor, kind, expiry, stage) dedupes.
    const { data: claimed, error: claimErr } = await svc
      .from("contractor_compliance_reminders")
      .insert({
        org_id: item.org_id,
        contractor_id: item.contractor_id,
        kind: item.kind,
        expiry_date: item.expiry_date,
        stage: String(stage),
      })
      .select("id");
    if (claimErr || !claimed?.length) { skipped++; continue; }

    // Contractor email (own compliance only, no amounts/client data).
    let contractorStatus = "no_email";
    if (item.email) {
      contractorStatus = await sendRenderedEmail({
        to: item.email,
        email: complianceExpiryContractorEmail({
          name: item.contact_name,
          companyName: item.company_name,
          documentLabel: item.label,
          expiryDate: item.expiry_date,
          daysLeft: stage,
        }),
        template: `compliance_expiry_${stage}`,
        organizationId: item.org_id,
        relatedType: "contractor",
        relatedId: item.contractor_id,
        recipientProfileId: item.profile_id,
      });
    }
    if (item.profile_id) {
      await createNotifications(svc, {
        orgId: item.org_id,
        userIds: [item.profile_id],
        title: `${item.label} ${stage === 0 ? "expires today" : `expires in ${stage} days`}`,
        body: `Please upload the renewed ${item.label.toLowerCase()} in your contractor portal.`,
        link: "/contractor/compliance",
        type: `compliance_expiry_${stage}`,
        relatedType: "contractor",
        relatedId: item.contractor_id,
      });
    }

    // Admin emails + notifications.
    const adminIds = await orgAdminIds(svc, item.org_id);
    let adminEmails: string[] = [];
    if (adminIds.length) {
      const { data } = await svc.from("profiles").select("email").in("id", adminIds);
      adminEmails = [...new Set<string>(
        (data ?? [])
          .map((p: any) => String(p.email ?? "").trim().toLowerCase())
          .filter((e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))
      )];
    }
    if (!adminEmails.length) adminEmails = [ADMIN_EMAIL.toLowerCase()];
    const adminEmail = complianceExpiryAdminEmail({
      companyName: item.company_name,
      contactName: item.contact_name,
      documentLabel: item.label,
      expiryDate: item.expiry_date,
      daysLeft: stage,
      contractorId: item.contractor_id,
    });
    const adminStatuses = await Promise.all(
      adminEmails.map((to) =>
        sendRenderedEmail({
          to,
          email: adminEmail,
          template: `compliance_expiry_admin_${stage}`,
          organizationId: item.org_id,
          relatedType: "contractor",
          relatedId: item.contractor_id,
        })
      )
    );
    await createNotifications(svc, {
      orgId: item.org_id,
      userIds: adminIds,
      title: adminEmail.subject,
      link: "/contractors/compliance",
      type: `compliance_expiry_admin_${stage}`,
      relatedType: "contractor",
      relatedId: item.contractor_id,
    });

    await svc.from("contractor_compliance_reminders")
      .update({
        contractor_email_status: contractorStatus,
        admin_email_status: adminStatuses.includes("sent")
          ? "sent"
          : adminStatuses[0] ?? "failed",
      })
      .eq("id", claimed[0].id);
    reminded++;
  }

  return { items: items.length, reminded, skipped };
}
