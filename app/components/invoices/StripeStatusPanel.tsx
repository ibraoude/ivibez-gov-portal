"use client";

// Admin Stripe status (Task B): connected? test vs live (key prefix
// only — the key never reaches the browser), webhook secret set?,
// the webhook URL to paste into Stripe, last webhook event, last
// payment. Data: GET /api/stripe/status (owner/admin/platform only;
// hides itself on 403, e.g. for managers).

import { useEffect, useState } from "react";
import { Badge, btnGhost, card, money } from "@/app/components/backoffice/shared";
import { invoiceApi } from "@/lib/invoices/invoice";

type StripeStatus = {
  configured: boolean;
  mode: "test" | "live" | "unknown" | null;
  webhookSecretSet: boolean;
  webhookUrl: string;
  lastEvent: {
    id: string;
    type: string;
    livemode: boolean | null;
    status: string | null;
    receivedAt: string | null;
    error: string | null;
    invoiceNumber: string | null;
  } | null;
  lastPayment: {
    invoiceNumber: string | null;
    billingName: string | null;
    amountCents: number;
    method: string;
    paidAt: string | null;
  } | null;
};

const fmtDateTime = (v: string | null | undefined) =>
  v
    ? new Date(v).toLocaleString(undefined, {
        month: "short", day: "numeric", year: "numeric",
        hour: "numeric", minute: "2-digit",
      })
    : "—";

export function StripeStatusPanel() {
  const [status, setStatus] = useState<StripeStatus | null>(null);
  const [hidden, setHidden] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const api = await invoiceApi("/api/stripe/status").catch(() => null);
      if (cancelled) return;
      if (!api || api.status === 403) {
        setHidden(true);
        return;
      }
      if (!api.ok) {
        setError(String(api.data.error ?? "Stripe status could not be loaded."));
        return;
      }
      setStatus(api.data as unknown as StripeStatus);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (hidden) return null;

  async function copyWebhookUrl() {
    if (!status) return;
    try {
      await navigator.clipboard.writeText(status.webhookUrl);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section className={`${card} mb-6`} aria-labelledby="stripe-status">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="stripe-status" className="font-bold text-[#0a1f44]">Stripe</h2>
        {status && (
          <>
            <Badge text={status.configured ? "connected" : "not connected"} />
            {status.configured && (
              <Badge
                text={
                  status.mode === "live"
                    ? "live mode"
                    : status.mode === "test"
                      ? "test mode"
                      : "mode unknown"
                }
              />
            )}
            <Badge text={status.webhookSecretSet ? "webhook secret set" : "webhook secret missing"} />
          </>
        )}
      </div>

      {error ? (
        <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>
      ) : !status ? (
        <p className="mt-2 text-sm text-slate-500">Checking Stripe status…</p>
      ) : (
        <div className="mt-3 space-y-3 text-sm">
          {!status.configured && (
            <p className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-amber-800">
              STRIPE_SECRET_KEY is not set in this environment, so clients cannot
              pay by card yet. Add it in Vercel (test key for Preview, live key
              for Production), then redeploy.
            </p>
          )}
          {status.configured && !status.webhookSecretSet && (
            <p className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-amber-800">
              STRIPE_WEBHOOK_SECRET is not set — payments will not be recorded
              automatically. Add the webhook endpoint below in Stripe, then put
              its signing secret in Vercel and redeploy.
            </p>
          )}
          {status.mode === "test" && (
            <p className="text-slate-500">
              Test mode: card payments here use Stripe test cards and move no real money.
            </p>
          )}

          <div>
            <label htmlFor="stripe-webhook-url" className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Webhook URL (paste into Stripe → Developers → Webhooks)
            </label>
            <div className="mt-1 flex flex-wrap gap-2">
              <input
                id="stripe-webhook-url"
                readOnly
                value={status.webhookUrl}
                onFocus={(e) => e.target.select()}
                className="min-w-0 flex-1 rounded border border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-900"
              />
              <button type="button" className={btnGhost} onClick={copyWebhookUrl}>
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              Events: checkout.session.completed, checkout.session.async_payment_succeeded,
              payment_intent.succeeded, charge.refunded.
            </p>
          </div>

          <dl className="grid gap-3 sm:grid-cols-2">
            <div>
              <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">Last webhook event</dt>
              <dd className="mt-1">
                {status.lastEvent ? (
                  <>
                    <span className="font-semibold text-[#0a1f44]">{status.lastEvent.type}</span>{" "}
                    {status.lastEvent.status && <Badge text={status.lastEvent.status} />}{" "}
                    <span className="block text-xs text-slate-500">
                      {fmtDateTime(status.lastEvent.receivedAt)}
                      {status.lastEvent.livemode != null
                        ? ` · ${status.lastEvent.livemode ? "live" : "test"}`
                        : ""}
                      {status.lastEvent.invoiceNumber
                        ? ` · invoice ${status.lastEvent.invoiceNumber}`
                        : ""}
                    </span>
                    {status.lastEvent.error && (
                      <span className="block text-xs text-red-700">{status.lastEvent.error}</span>
                    )}
                  </>
                ) : (
                  <span className="text-slate-500">
                    None received yet — send a test event from Stripe or pay a test invoice.
                  </span>
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">Last payment</dt>
              <dd className="mt-1">
                {status.lastPayment ? (
                  <>
                    <span className="font-semibold text-[#0a1f44]">
                      {money(status.lastPayment.amountCents / 100)}
                    </span>{" "}
                    <span className="capitalize">{status.lastPayment.method}</span>
                    <span className="block text-xs text-slate-500">
                      {fmtDateTime(status.lastPayment.paidAt)}
                      {status.lastPayment.invoiceNumber
                        ? ` · invoice ${status.lastPayment.invoiceNumber}`
                        : ""}
                      {status.lastPayment.billingName ? ` · ${status.lastPayment.billingName}` : ""}
                    </span>
                  </>
                ) : (
                  <span className="text-slate-500">No payments recorded yet.</span>
                )}
              </dd>
            </div>
          </dl>
        </div>
      )}
    </section>
  );
}
