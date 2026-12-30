/* eslint-disable @typescript-eslint/no-explicit-any -- see _lib.ts header. */
// Shared invite/open-network logic for create + detail invite routes.
// In-app notifications are trigger-written (0037); this sends email.
import {
  BidAccess, eligibleContractors, emailContractors, insertRow, updateRow,
} from "./_lib";
import { emailIsClient } from "@/lib/clients/isolation";

/**
 * Invite contractors to an OPEN opportunity.
 * - contractorIds given: invite those (must be eligible/active in org).
 * - openNetwork: invite every eligible active contractor not yet invited.
 * - resend: email already-invited contractors again (status untouched —
 *   staff may only revoke/re-invite per the 0037 guard; a revoked
 *   invitation is re-invited). emailAlreadyInvited: also email existing
 *   invitees (publish flow, where draft invitations were never emailed).
 */
export async function inviteContractors(
  access: BidAccess,
  opp: any,
  opts: {
    contractorIds?: string[];
    openNetwork?: boolean;
    resend?: boolean;
    emailAlreadyInvited?: boolean;
    message?: string | null;
  }
) {
  const svc = access.svc;
  const eligible = await eligibleContractors(svc, opp.org_id);
  const eligibleById = new Map(eligible.map((c: any) => [c.id, c]));

  let targets: any[];
  const skipped: { contractor_id: string; reason: string }[] = [];
  if (opts.openNetwork) {
    targets = eligible;
  } else {
    targets = [];
    for (const id of opts.contractorIds ?? []) {
      const c = eligibleById.get(id);
      if (!c) skipped.push({ contractor_id: id, reason: "Not an active contractor in this organization" });
      else targets.push(c);
    }
  }

  // Client isolation: a roster row whose email belongs to a client
  // login is never invited/emailed bid material (one login, one hat).
  const clientFlags = await Promise.all(
    targets.map((c: any) => emailIsClient(svc, c.email))
  );
  targets = targets.filter((c: any, i: number) => {
    if (!clientFlags[i]) return true;
    skipped.push({ contractor_id: c.id, reason: "Email belongs to a client login (isolation)" });
    return false;
  });

  const { data: existing } = await svc
    .from("bid_invitations").select("*").eq("opportunity_id", opp.id);
  const existingByContractor = new Map<string, any>(
    (existing ?? []).map((r: any) => [r.contractor_id, r])
  );

  const toEmail: any[] = [];
  let invited = 0;
  let alreadyInvited = 0;
  for (const contractor of targets) {
    const prior = existingByContractor.get(contractor.id);
    if (prior && prior.status !== "revoked") {
      alreadyInvited++;
      if (opts.resend || opts.emailAlreadyInvited) toEmail.push(contractor);
      continue;
    }
    if (prior?.status === "revoked") {
      const { error } = await updateRow(svc, "bid_invitations", prior.id, {
        status: "invited",
        message: opts.message ?? prior.message ?? null,
      });
      if (error) {
        skipped.push({ contractor_id: contractor.id, reason: error.message });
        continue;
      }
      invited++;
      toEmail.push(contractor);
      continue;
    }
    const { error } = await insertRow(svc, "bid_invitations", {
      org_id: opp.org_id,
      opportunity_id: opp.id,
      contractor_id: contractor.id,
      status: "invited",
      invited_by: access.user.id,
      message: opts.message ?? null,
    });
    if (error) {
      if (String(error.message ?? "").toLowerCase().includes("duplicate")) {
        alreadyInvited++;
      } else {
        skipped.push({ contractor_id: contractor.id, reason: error.message });
      }
      continue;
    }
    invited++;
    toEmail.push(contractor);
  }

  const email = toEmail.length
    ? await emailContractors(access, opp, toEmail, "invitation")
    : { emailed: 0, emailFailures: 0 };

  return { invited, alreadyInvited, skipped, ...email };
}
