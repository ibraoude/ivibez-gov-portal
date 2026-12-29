// lib/email/notify-client.ts — browser side of status-change email.
// Call AFTER the status change has saved successfully. Fire-and-forget:
// it never throws, never blocks the UI action, and sends only the
// record kind + id — the server (app/api/notifications/status +
// lib/email/notify.ts) re-reads the record, authorizes the caller, and
// decides the recipient and content.

import { createClient } from "@/lib/supabase/client";

export type NotifyKind =
  | "welcome"
  | "proposal"
  | "contract"
  | "contract_completion"
  | "contract_payment"
  | "vendor_payment"
  | "timesheet"
  | "expense"
  | "service_request";

export function notifyStatusEmail(kind: NotifyKind, id?: string | null): void {
  void (async () => {
    try {
      const supabase = createClient();
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session?.access_token) return;
      await fetch("/api/notifications/status", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ kind, id: id ?? undefined }),
        keepalive: true,
      });
    } catch {
      // Email is best-effort; the saved status change stands.
    }
  })();
}
