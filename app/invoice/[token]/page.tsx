"use client";

// Public signed-link invoice: /invoice/[token] — no account needed.
// Accepts a bare token, or "<invoiceId>.<token>" when the id is embedded.

import { use } from "react";
import { PublicInvoice } from "@/app/components/invoices/PublicInvoice";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default function PublicInvoicePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token: raw } = use(params);
  const dot = raw.indexOf(".");
  const maybeId = dot > 0 ? raw.slice(0, dot) : "";
  const isEmbedded = UUID_RE.test(maybeId);
  return (
    <PublicInvoice
      token={isEmbedded ? raw.slice(dot + 1) : raw}
      invoiceId={isEmbedded ? maybeId : null}
    />
  );
}
