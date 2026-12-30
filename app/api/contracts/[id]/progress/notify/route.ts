/* eslint-disable @typescript-eslint/no-explicit-any -- service-role reads of untyped 0025 tables, same pattern as app/api/access/[token]. */
// app/api/contracts/[id]/progress/notify/route.ts — progress
// notifications (migration 0025). The record was already saved by the
// caller through RLS; this route only sends the mail + in-app
// notifications for it. The caller can only say "this record changed":
// recipients and content are resolved server-side from the contract +
// record rows, never from request input.
//
// POST { kind: "update" | "scope_requested" | "scope_decided", recordId }
//   update          -> ADMIN_EMAIL + contract owner (dedupe, skip the
//                      author); when the update is client_visible and a
//                      client email is known, the client gets a signed
//                      /access/<token> link (migration 0020) instead of
//                      a login.
//   scope_requested -> ADMIN_EMAIL + contract owner (skip requester),
//                      with the price/time impact.
//   scope_decided   -> the contractor (contractors.email, else the
//                      vendor profile); when approved and a client
//                      email is known, the client also gets a signed
//                      link. Withdrawn / still-pending records send
//                      nothing (ok + skipped).
//
// Authorization: platform admin, org admin of the contract's org, the
// manager who owns the contract (owner_id), or the contract's
// contractor (vendor_id = caller, or contractors.profile_id = caller).
// Everyone else — and unknown contract/record ids — gets the same 404.
// The contract amount is never selected, so it can never leak into an
// email; a scope change carries only its own price/time impact.
import { NextRequest, NextResponse } from "next/server";
import { authenticateInvoiceCaller, UUID_RE } from "@/lib/invoices/access";
import { ADMIN_EMAIL, sendRenderedEmail, type EmailSendStatus } from "@/lib/email/send";
import {
  contractProgressAdminEmail,
  contractProgressClientEmail,
  scopeChangeAdminEmail,
  scopeChangeDecisionEmail,
  type RenderedEmail,
} from "@/lib/email/templates";
import { issueAccessLink } from "@/lib/access-links/token";
import { isEmail } from "@/lib/security/validate";
import { emailIsContractor, profileIsContractor } from "@/lib/contractors/isolation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Row = Record<string, any>;
type Kind = "update" | "scope_requested" | "scope_decided";

const TABLES: Record<Kind, string> = {
  update: "contract_progress_updates",
  scope_requested: "contract_scope_changes",
  scope_decided: "contract_scope_changes",
};

const CONTRACT_COLUMNS =
  "id,org_id,title,contract_number,owner_id,vendor_id,contractor_id," +
  "client_id,client_email,progress_percentage";
// Pre-0020/0024 databases lack client_email / contractor_id.
const CONTRACT_COLUMNS_FALLBACK =
  "id,org_id,title,contract_number,owner_id,vendor_id,client_id,progress_percentage";

const notFound = () =>
  NextResponse.json({ error: "Contract not found" }, { status: 404 });

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() && Number.isFinite(Number(v))) {
    return Number(v);
  }
  return null;
}

function cleanEmail(v: unknown): string | null {
  const email = str(v)?.toLowerCase() ?? null;
  return email && isEmail(email) ? email : null;
}

function fmtDate(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T12:00:00Z`) : new Date(s);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
  });
}

function displayName(row: Row | null | undefined): string | null {
  if (!row) return null;
  return (
    str(row.full_name) ||
    `${str(row.first_name) ?? ""} ${str(row.last_name) ?? ""}`.trim() ||
    null
  );
}

async function profileContact(
  svc: any,
  id: string | null | undefined
): Promise<{ id: string; email: string | null; name: string | null; role: string | null } | null> {
  if (!id || !UUID_RE.test(id)) return null;
  const { data } = await svc
    .from("profiles")
    .select("id,email,full_name,first_name,last_name,role")
    .eq("id", id)
    .maybeSingle();
  if (!data) return null;
  return { id: data.id, email: cleanEmail(data.email), name: displayName(data), role: data.role ?? null };
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateInvoiceCaller(req);
  if ("error" in auth) return auth.error;
  const { svc, user, organizationId, isPlatformAdmin, isOrgAdmin, isManager } =
    auth.access;
  const callerEmail = cleanEmail(user.email ?? auth.access.profile?.email);

  const { id: contractId } = await params;
  if (!UUID_RE.test(contractId ?? "")) return notFound();

  const body = await req.json().catch(() => null);
  const kind = body?.kind as Kind;
  const recordId = typeof body?.recordId === "string" ? body.recordId : "";
  if (!["update", "scope_requested", "scope_decided"].includes(kind) || !UUID_RE.test(recordId)) {
    return NextResponse.json(
      { error: "kind (update | scope_requested | scope_decided) and recordId are required" },
      { status: 400 }
    );
  }

  try {
    // Contract, scoped columns only — final_amount is never selected.
    let { data: contract, error: contractError } = await svc
      .from("contracts")
      .select(CONTRACT_COLUMNS)
      .eq("id", contractId)
      .maybeSingle();
    if (contractError && /column .* does not exist|schema cache/i.test(contractError.message ?? "")) {
      ({ data: contract, error: contractError } = await svc
        .from("contracts")
        .select(CONTRACT_COLUMNS_FALLBACK)
        .eq("id", contractId)
        .maybeSingle());
    }
    if (contractError || !contract) return notFound();

    // The contract's contractor row (email + login), when linked.
    let contractor: Row | null = null;
    if (contract.contractor_id) {
      const { data } = await svc
        .from("contractors")
        .select("id,org_id,profile_id,email,contact_name,company_name")
        .eq("id", contract.contractor_id)
        .maybeSingle();
      contractor = data ?? null;
    }

    const isContractorCaller =
      contract.vendor_id === user.id || contractor?.profile_id === user.id;
    const authorized =
      isPlatformAdmin ||
      (isOrgAdmin && contract.org_id && contract.org_id === organizationId) ||
      (isManager &&
        contract.owner_id === user.id &&
        (!contract.org_id || contract.org_id === organizationId)) ||
      isContractorCaller;
    if (!authorized) return notFound();

    // The record, scoped to this contract.
    const { data: record, error: recordError } = await svc
      .from(TABLES[kind])
      .select("*")
      .eq("id", recordId)
      .eq("contract_id", contract.id)
      .maybeSingle();
    if (recordError) {
      const missing =
        recordError.code === "42P01" ||
        recordError.code === "PGRST205" ||
        /does not exist|schema cache|could not find the table/i.test(recordError.message ?? "");
      console.error("[progress/notify] record load:", recordError.message);
      return NextResponse.json(
        {
          error: missing
            ? "Contract progress tables do not exist yet — run supabase/migrations/0025 in this Supabase project (ivibez-test first, then production), then retry."
            : "Could not load that record",
        },
        { status: missing ? 503 : 500 }
      );
    }
    if (!record) return notFound();

    const contractTitle =
      str(contract.title) || str(contract.contract_number) || "Contract";
    const reference = str(contract.contract_number);
    const emails: { template: string; status: EmailSendStatus }[] = [];
    let notificationsInserted = 0;

    const send = async (
      to: string,
      email: RenderedEmail,
      template: string,
      redactValues: string[] = []
    ) => {
      const status = await sendRenderedEmail({
        to,
        email,
        template,
        organizationId: contract.org_id ?? null,
        sentBy: user.id,
        sentByEmail: callerEmail,
        redactValues,
        relatedType: "contract", relatedId: contract.id,
      });
      emails.push({ template, status });
      return status;
    };

    /** Best-effort in-app notifications; never fails the request. */
    const notifyInApp = async (
      userIds: (string | null | undefined)[],
      title: string,
      bodyText: string,
      skipIds: (string | null | undefined)[] = [],
      // Per-audience link (0037): staff /contracts, client /client,
      // contractor /vendor/contracts — never a staff/client link in
      // a contractor's notifications.
      link: string = `/contracts/${contract.id}`
    ) => {
      const skip = new Set([user.id, ...skipIds].filter(Boolean));
      const rows = [...new Set(userIds.filter(Boolean) as string[])]
        .filter((uid) => UUID_RE.test(uid) && !skip.has(uid))
        .map((uid) => ({
          user_id: uid,
          org_id: contract.org_id ?? null,
          title,
          body: bodyText,
          link,
        }));
      if (rows.length === 0) return;
      try {
        const full = rows.map((r) => ({
          ...r, type: "contract_progress",
          related_type: "contract", related_id: contract.id, actor_id: user.id,
        }));
        let { error } = await svc.from("notifications").insert(full);
        if (error) ({ error } = await svc.from("notifications").insert(rows));
        if (error) {
          console.error("[progress/notify] notifications insert:", error.message);
        } else {
          notificationsInserted += rows.length;
          // Web-push fan-out (Part C): this route inserts notifications
          // directly instead of via lib/notifications/create, so mirror
          // the push here. Best-effort; no-op when VAPID unconfigured.
          try {
            const { sendPushToUsers } = await import("@/lib/push/send");
            await sendPushToUsers(
              svc,
              rows.map((r) => r.user_id),
              { title, body: bodyText, link, tag: "contract_progress" }
            );
          } catch (e) {
            console.error("[progress/notify] push fan-out:", (e as Error).message);
          }
        }
      } catch (e) {
        console.error("[progress/notify] notifications insert:", (e as Error).message);
      }
    };

    const owner = await profileContact(svc, contract.owner_id);

    /**
     * ADMIN_EMAIL + contract owner, deduped by address, skipping the
     * record's author/requester (by user id and by email).
     */
    const adminRecipients = (
      skipUserId: string | null,
      skipEmail: string | null,
      includeAmounts = true
    ): { email: string; name: string | null }[] => {
      const out: { email: string; name: string | null }[] = [];
      const seen = new Set<string>();
      const candidates: { email: string | null; name: string | null; userId: string | null }[] = [
        { email: cleanEmail(ADMIN_EMAIL), name: null, userId: null },
        // 0034: an employee/member contract owner gets progress mail
        // WITHOUT amounts; price-bearing mail goes only to an
        // admin/manager owner (assigned manager).
        { email: !includeAmounts || ["owner","admin","manager"].includes(owner?.role ?? "") ? owner?.email ?? null : null, name: owner?.name ?? null, userId: contract.owner_id ?? null },
      ];
      for (const c of candidates) {
        if (!c.email || seen.has(c.email)) continue;
        if (skipUserId && c.userId === skipUserId) continue;
        if (skipEmail && c.email === skipEmail) continue;
        seen.add(c.email);
        out.push({ email: c.email, name: c.name });
      }
      return out;
    };

    /** Client email: contracts.client_email, else the client profile. */
    const clientContact = async () => {
      const profile = await profileContact(svc, contract.client_id);
      const email = cleanEmail(contract.client_email) ?? profile?.email ?? null;
      // Contractor isolation (0037): if the "client" identity is a
      // contractor (roster/team/vendor on this contract), the client
      // copy — signed link, scope price impact, /client notification
      // — is skipped entirely.
      const isContractorClient = Boolean(
        (contract.client_id && contract.client_id === contract.vendor_id) ||
        (contract.client_id && contract.client_id === contractor?.profile_id) ||
        (email && contractor?.email && email === cleanEmail(contractor.email)) ||
        (email && (await emailIsContractor(svc, email))) ||
        (contract.client_id && (await profileIsContractor(svc, contract.client_id)))
      );
      return {
        email,
        name: profile?.name ?? null,
        profileId: profile?.id ?? null,
        isContractorClient,
      };
    };

    /**
     * Signed-link client email (0020): issue/rotate the contract link
     * for this recipient and mail it, raw token redacted from the Email
     * Log copy. If issuing fails (0020 not run), the email still goes
     * out with its portal-login CTA.
     */
    const sendClientSignedLink = async (
      to: string,
      build: (accessUrl: string | null) => RenderedEmail,
      template: string
    ) => {
      let accessUrl: string | null = null;
      let redactValues: string[] = [];
      try {
        const link = await issueAccessLink(svc, {
          orgId: contract.org_id ?? null,
          resourceType: "contract",
          resourceId: contract.id,
          email: to,
          createdBy: user.id,
        });
        accessUrl = link.url;
        redactValues = [link.rawToken];
      } catch (e) {
        console.error("[progress/notify] access link issue failed:", (e as Error).message);
      }
      return send(to, build(accessUrl), template, redactValues);
    };

    let skipped: string | null = null;

    if (kind === "update") {
      const authorId = str(record.author_id);
      const authorProfile =
        authorId && authorId !== user.id
          ? await profileContact(svc, authorId)
          : null;
      const authorEmail =
        authorId === user.id ? callerEmail : authorProfile?.email ?? null;
      const authorName =
        str(record.author_name) ??
        (authorId === user.id
          ? displayName(auth.access.profile)
          : authorProfile?.name ?? null);
      const percentComplete =
        num(record.percent_complete) ?? num(contract.progress_percentage);
      const summary = str(record.summary);

      for (const recipient of adminRecipients(authorId, authorEmail)) {
        await send(
          recipient.email,
          contractProgressAdminEmail({
            name: recipient.name,
            contractTitle,
            contractId: contract.id,
            reference,
            summary,
            percentComplete,
            authorName,
            updateDate: fmtDate(record.update_date ?? record.created_at),
            issues: str(record.issues),
            nextSteps: str(record.next_steps),
            clientVisible: record.client_visible === true,
          }),
          "contract_progress_admin"
        );
      }
      await notifyInApp(
        [contract.owner_id],
        "Contract progress update",
        `${authorName ? `${authorName} posted` : "New"} progress update on "${contractTitle}".`,
        [authorId]
      );

      if (record.client_visible === true) {
        const client = await clientContact();
        if (
          client.email && !client.isContractorClient &&
          client.email !== authorEmail &&
          client.email !== callerEmail
        ) {
          await sendClientSignedLink(
            client.email,
            (accessUrl) =>
              contractProgressClientEmail({
                name: client.name,
                contractTitle,
                reference,
                summary,
                percentComplete,
                updateDate: fmtDate(record.update_date ?? record.created_at),
                nextSteps: str(record.next_steps),
                accessUrl,
              }),
            "contract_progress_client"
          );
          await notifyInApp(
            [contract.client_id],
            "Progress update on your contract",
            `A new progress update was posted on "${contractTitle}".`,
            [authorId],
            "/client"
          );
        }
      }
    } else if (kind === "scope_requested") {
      const status = (str(record.status) ?? "pending").toLowerCase();
      if (status !== "pending") {
        skipped = "status_not_pending";
      } else {
        const requesterId = str(record.requested_by);
        const requesterProfile =
          requesterId && requesterId !== user.id
            ? await profileContact(svc, requesterId)
            : null;
        const requesterEmail =
          requesterId === user.id ? callerEmail : requesterProfile?.email ?? null;
        const requesterName =
          str(record.requested_by_name) ??
          (requesterId === user.id
            ? displayName(auth.access.profile)
            : requesterProfile?.name ?? null);
        const title = str(record.title) ?? "Scope change";

        for (const recipient of adminRecipients(requesterId, requesterEmail)) {
          await send(
            recipient.email,
            scopeChangeAdminEmail({
              name: recipient.name,
              contractTitle,
              contractId: contract.id,
              reference,
              title,
              description: str(record.description),
              reason: str(record.reason),
              priceImpact: num(record.price_impact),
              timeImpactDays: num(record.time_impact_days),
              requestedByName: requesterName,
            }),
            "scope_change_admin"
          );
        }
        await notifyInApp(
          [contract.owner_id],
          "Scope change requested",
          `"${title}" was requested on "${contractTitle}" and needs a decision.`,
          [requesterId]
        );
      }
    } else {
      // scope_decided
      const status = (str(record.status) ?? "").toLowerCase();
      if (status !== "approved" && status !== "rejected") {
        skipped = "status_not_decided";
      } else {
        const decision = status as "approved" | "rejected";
        const title = str(record.title) ?? "Scope change";
        const priceImpact = num(record.price_impact);
        const timeImpactDays = num(record.time_impact_days);

        // Contractor: contractors.email via contractor_id, else the
        // vendor profile's email.
        const vendor = contractor?.email
          ? null
          : await profileContact(svc, contract.vendor_id);
        const contractorEmail = cleanEmail(contractor?.email) ?? vendor?.email ?? null;
        const contractorName =
          str(contractor?.contact_name) ||
          str(contractor?.company_name) ||
          vendor?.name ||
          null;
        if (contractorEmail && contractorEmail !== callerEmail) {
          await send(
            contractorEmail,
            scopeChangeDecisionEmail({
              name: contractorName,
              contractTitle,
              reference,
              title,
              decision,
              description: str(record.description),
              // 0034: price_impact is the CLIENT price change, not
              // the contractor's agreed payout — never email it to
              // the contractor, even for their own request.
              priceImpact: null,
              timeImpactDays,
              decisionNote: str(record.decision_note),
            }),
            "scope_change_decision"
          );
        }
        await notifyInApp(
          [contractor?.profile_id, contract.vendor_id],
          `Scope change ${decision}`,
          `"${title}" on "${contractTitle}" was ${decision}.`,
          [],
          `/vendor/contracts/${contract.id}`
        );

        if (decision === "approved") {
          const client = await clientContact();
          if (client.email && !client.isContractorClient && client.email !== callerEmail) {
            await sendClientSignedLink(
              client.email,
              (accessUrl) =>
                contractProgressClientEmail({
                  name: client.name,
                  contractTitle,
                  reference,
                  accessUrl,
                  kind: "scope_approved",
                  scopeChangeTitle: title,
                  priceImpact,
                  timeImpactDays,
                }),
              "contract_progress_client"
            );
            await notifyInApp(
              [contract.client_id],
              "Approved change to your contract",
              `"${title}" was approved on "${contractTitle}".`,
              [],
              "/client"
            );
          }
        }
      }
    }

    return NextResponse.json({
      ok: true,
      kind,
      contractId: contract.id,
      recordId: record.id,
      ...(skipped ? { skipped } : {}),
      emails,
      notifications: notificationsInserted,
    });
  } catch (e) {
    console.error("[progress/notify] error:", (e as Error).message);
    return NextResponse.json({ error: "Failed to send notifications" }, { status: 500 });
  }
}
