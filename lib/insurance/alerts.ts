/* eslint-disable @typescript-eslint/no-explicit-any -- Part B tables are not in generated Database types yet. */
// lib/insurance/alerts.ts — server-only company insurance/bonding
// expiry alerts (Part B): 60/30/14/7/0 days before expiry, email +
// in-app notification to org owner/admins ONLY (policy data is
// admin-only; the email itself carries no policy number or limits).
// Dedupe: company_insurance_alerts UNIQUE (policy, expiry, stage),
// claimed before sending; only the current stage fires. Policies
// already past expiry get no further automatic alerts (the tracker
// page flags them) — the day-0 alert is the last one.
import { ADMIN_EMAIL, sendRenderedEmail } from "@/lib/email/send";
import { insuranceExpiryAdminEmail } from "@/lib/email/gaps-b-templates";
import { createNotifications, orgAdminIds } from "@/lib/notifications/create";
import { diffDays, todayUtc } from "@/lib/billing/recurring";
import {
  INSURANCE_COLUMNS,
  insuranceStage,
  policyTypeLabel,
} from "./insurance";

export async function runInsuranceAlerts(
  svc: any,
  opts: { today?: string; limit?: number } = {}
): Promise<{ policies: number; alerted: number; skipped: number }> {
  const today = opts.today ?? todayUtc();
  const horizon = new Date(`${today}T00:00:00Z`);
  horizon.setUTCDate(horizon.getUTCDate() + 60);
  const { data: policies, error } = await svc
    .from("company_insurance_policies")
    .select(INSURANCE_COLUMNS)
    .eq("status", "active")
    .not("expiry_date", "is", null)
    .gte("expiry_date", today)
    .lte("expiry_date", horizon.toISOString().slice(0, 10))
    .order("expiry_date", { ascending: true })
    .limit(opts.limit ?? 100);
  if (error) throw new Error(`insurance policies: ${error.message}`);

  let alerted = 0;
  let skipped = 0;
  for (const policy of policies ?? []) {
    const daysLeft = diffDays(today, policy.expiry_date);
    const stage = insuranceStage(daysLeft);
    if (stage == null) { skipped++; continue; }

    const { data: claimed, error: claimErr } = await svc
      .from("company_insurance_alerts")
      .insert({
        org_id: policy.org_id,
        policy_id: policy.id,
        expiry_date: policy.expiry_date,
        stage: String(stage),
      })
      .select("id");
    if (claimErr || !claimed?.length) { skipped++; continue; }

    const adminIds = await orgAdminIds(svc, policy.org_id);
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

    const email = insuranceExpiryAdminEmail({
      policyTypeLabel: policyTypeLabel(policy.policy_type),
      carrier: policy.carrier,
      expiryDate: policy.expiry_date,
      daysLeft: stage,
    });
    const statuses = await Promise.all(
      adminEmails.map((to) =>
        sendRenderedEmail({
          to,
          email,
          template: `insurance_expiry_${stage}`,
          organizationId: policy.org_id,
          relatedType: "insurance_policy",
          relatedId: policy.id,
        })
      )
    );
    await createNotifications(svc, {
      orgId: policy.org_id,
      userIds: adminIds,
      title: email.subject,
      link: "/insurance",
      type: `insurance_expiry_${stage}`,
      relatedType: "insurance_policy",
      relatedId: policy.id,
    });
    await svc.from("company_insurance_alerts")
      .update({
        email_status: statuses.includes("sent") ? "sent" : statuses[0] ?? "failed",
      })
      .eq("id", claimed[0].id);
    alerted++;
  }

  return { policies: policies?.length ?? 0, alerted, skipped };
}
