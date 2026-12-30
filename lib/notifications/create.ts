/* eslint-disable @typescript-eslint/no-explicit-any -- notifications 0029 columns are not in generated types yet. */
// lib/notifications/create.ts — server-only in-app notifications.
// One place creates public.notifications rows so every emailed/status
// event also lands in the recipient's Notifications page (which reads
// this table). Best-effort: never throws into the caller, and retries
// without the 0029 columns (type/related_*/actor_id) so it works
// before migration 0029 runs.
//
// Contractor isolation (0037): notifications about proposals,
// invoices, quotes, service requests, inbox, CRM or client
// documents are dropped for contractor recipients here, whatever
// the caller — a contractor is only notified about their own
// contract/assignments/payouts/documents/agreement. A contract
// notification addressed to a contractor with a staff/client link
// is rewritten to their vendor contract page.
import { contractorNotificationAllowed } from "@/lib/permissions/roles";
import { profileIsContractor } from "@/lib/contractors/isolation";

export interface NotificationInput {
  orgId?: string | null;
  userIds: (string | null | undefined)[];
  title: string;
  body?: string | null;
  link?: string | null;
  type?: string | null;
  relatedType?: string | null;
  relatedId?: string | null;
  actorId?: string | null;
  /** Skip this user (the actor does not notify themselves). */
  excludeUserId?: string | null;
}

export async function createNotifications(
  svc: any,
  input: NotificationInput
): Promise<number> {
  try {
    let userIds = [...new Set(input.userIds.filter(Boolean) as string[])]
      .filter((id) => id !== input.excludeUserId);
    if (!userIds.length || !input.title.trim()) return 0;
    // Contractor isolation filter (see header). Only recipients who
    // are contractor logins are filtered; staff/client unchanged.
    const contractorFlags = await Promise.all(
      userIds.map((id) => profileIsContractor(svc, id))
    );
    const linkByUser = new Map<string, string | null>();
    userIds = userIds.filter((id, i) => {
      if (!contractorFlags[i]) return true;
      const ok = contractorNotificationAllowed({
        relatedType: input.relatedType, type: input.type,
        link: input.link, title: input.title, body: input.body,
      });
      if (!ok) return false;
      const link = (input.link ?? "").toLowerCase();
      if (input.relatedType === "contract" && input.relatedId &&
          (link.startsWith("/contracts/") || link === "/client" || link.startsWith("/client/"))) {
        linkByUser.set(id, `/vendor/contracts/${input.relatedId}`);
      }
      return true;
    });
    if (!userIds.length) return 0;
    const base = userIds.map((user_id) => ({
      user_id,
      org_id: input.orgId ?? null,
      title: input.title.slice(0, 300),
      body: input.body ? input.body.slice(0, 2000) : null,
      link: linkByUser.get(user_id) ?? input.link ?? null,
      is_read: false,
    }));
    const full = base.map((row) => ({
      ...row,
      type: input.type ?? null,
      related_type: input.relatedType ?? null,
      related_id: input.relatedId ?? null,
      actor_id: input.actorId ?? null,
    }));
    let { error } = await svc.from("notifications").insert(full);
    if (error) {
      // Pre-0029 database: retry with the original 0006 columns only.
      ({ error } = await svc.from("notifications").insert(base));
    }
    if (error) {
      console.error("[notifications] insert failed:", error.message);
      return 0;
    }
    return userIds.length;
  } catch (e) {
    console.error("[notifications] insert failed:", (e as Error).message);
    return 0;
  }
}

/** Owner/admin profile ids for an org (empty when org unknown). */
export async function orgAdminIds(svc: any, orgId: string | null | undefined): Promise<string[]> {
  if (!orgId) return [];
  try {
    const { data } = await svc
      .from("profiles")
      .select("id")
      .eq("org_id", orgId)
      .in("role", ["owner", "admin", "super_admin"]);
    return (data ?? []).map((p: any) => p.id).filter(Boolean);
  } catch {
    return [];
  }
}

/** Notify org owner/admins plus any extra user ids (owner/assignee). */
export async function notifyOrgAdmins(
  svc: any,
  input: Omit<NotificationInput, "userIds"> & { extraUserIds?: (string | null | undefined)[] }
): Promise<number> {
  const admins = await orgAdminIds(svc, input.orgId);
  return createNotifications(svc, {
    ...input,
    userIds: [...admins, ...(input.extraUserIds ?? [])],
  });
}

/** Profile id for an email, or null (no account yet — claim creates it later). */
export async function profileIdForEmail(
  svc: any,
  email: string | null | undefined
): Promise<string | null> {
  if (!email) return null;
  try {
    const { data } = await svc
      .from("profiles")
      .select("id")
      .ilike("email", email.trim().toLowerCase().replaceAll("%", "\\%").replaceAll("_", "\\_"))
      .limit(1)
      .maybeSingle();
    return data?.id ?? null;
  } catch {
    return null;
  }
}
