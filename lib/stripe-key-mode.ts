// lib/stripe-key-mode.ts — pure prefix classification, safe to import
// from client-reachable modules (lib/monitoring.ts is imported by
// app/error.tsx, so this must not pull in node:crypto like
// lib/invoices/stripe.ts does).
//
// Stripe issues two secret-key families, both valid for server API use:
//   sk_live_… / sk_test_…  standard secret keys
//   rk_live_… / rk_test_…  restricted keys (what the Dashboard now
//                           creates by default, e.g. "Full access—except
//                           sensitive operations")
// Mode is decided by the _live_/_test_ segment only. The key value
// itself is never returned, logged, or sent to the browser.

export type StripeKeyMode = "test" | "live" | "unknown" | null;

export function stripeKeyModeFromKey(
  key: string | undefined | null
): StripeKeyMode {
  const trimmed = key?.trim();
  if (!trimmed) return null;
  if (/^(sk|rk)_live_/.test(trimmed)) return "live";
  if (/^(sk|rk)_test_/.test(trimmed)) return "test";
  return "unknown";
}

export function stripeKeyMode(): StripeKeyMode {
  return stripeKeyModeFromKey(process.env.STRIPE_SECRET_KEY);
}
