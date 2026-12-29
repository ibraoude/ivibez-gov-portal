"use client";

// Public signed-link invoice view (no account needed), shared by
// /invoice/[token] and /invoices/pay/[id]?token=… (the emailed link).
// Load order: GET /api/invoices/public/[id]?token=… when the invoice id is
// known; GET /api/invoices/public/[token]; then a direct token-column read
// in case RLS exposes exactly the token-matched row. Pay goes through
// POST /api/invoices/checkout { token } (falling back to
// /api/invoices/[id]/checkout) inside InvoiceView. The token is the
// credential — never logged or sent anywhere else.

import { useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { InvoiceView } from "@/app/components/invoices/InvoiceView";
import { type Invoice, normalizeInvoice } from "@/lib/invoices/invoice";
import { Empty } from "@/app/components/backoffice/shared";

async function loadPublicInvoice(
  token: string,
  invoiceId?: string | null,
): Promise<Invoice | null> {
  const urls = [
    ...(invoiceId
      ? [`/api/invoices/public/${encodeURIComponent(invoiceId)}?token=${encodeURIComponent(token)}`]
      : []),
    `/api/invoices/public/${encodeURIComponent(token)}`,
  ];
  for (const url of urls) {
    try {
      const res = await fetch(url, { headers: { Accept: "application/json" } });
      if (!res.ok) continue;
      const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      const row = (data?.invoice ?? data) as Record<string, unknown> | null;
      if (row && (row.id || row.invoice_number)) {
        return normalizeInvoice({
          ...row,
          lineItems: data?.lineItems ?? row.lineItems,
          public_token: token,
        });
      }
    } catch {
      // Try the next lookup.
    }
  }
  const supabase = createClient();
  for (const column of ["public_token", "signed_token", "token"]) {
    const { data, error } = await supabase
      .from("invoices").select("*").eq(column, token).maybeSingle();
    if (!error && data) {
      return normalizeInvoice({ ...(data as Record<string, unknown>), public_token: token });
    }
  }
  return null;
}

export function PublicInvoice({
  token,
  invoiceId,
}: {
  token: string;
  invoiceId?: string | null;
}) {
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "not-found">("loading");
  const [justPaid, setJustPaid] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadPublicInvoice(token, invoiceId).then((inv) => {
      if (cancelled) return;
      setJustPaid(new URLSearchParams(window.location.search).has("paid"));
      // Drafts/void invoices are not public, even with a token.
      if (!inv || inv.status === "draft" || inv.status === "void") {
        setState("not-found");
      } else {
        setInvoice(inv);
        setState("ready");
      }
    });
    return () => { cancelled = true; };
  }, [token, invoiceId]);

  return (
    <main className="mx-auto max-w-3xl p-4 sm:p-6">
      <p className="mb-4 text-sm font-semibold text-[#0a1f44]">
        iVIbeZ Solutions LLC
        <span className="ml-2 font-normal text-slate-500">Secure invoice</span>
      </p>
      {justPaid && state === "ready" && (
        <p role="status" className="mb-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          Payment received — thank you. It may take a moment for the status below to update.
        </p>
      )}
      {state === "loading" && <p className="p-8 text-slate-500">Loading your invoice…</p>}
      {state === "not-found" && (
        <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
          <Empty text="This invoice link is not valid or has expired. Check the link in your email, or contact iVIbeZ Solutions for a new one." />
          <p className="pb-4 text-center text-sm">
            <Link href="/contact" className="text-emerald-700 underline">Contact iVIbeZ Solutions</Link>
          </p>
        </div>
      )}
      {state === "ready" && invoice && (
        <>
          <InvoiceView invoice={invoice} payToken={token} />
          <p className="mt-4 text-center text-xs text-slate-500">
            Paying online is processed securely. Prefer another method, or have a
            question about this invoice? Contact iVIbeZ Solutions and reference{" "}
            {invoice.invoice_number ?? "this invoice"}.
          </p>
        </>
      )}
    </main>
  );
}
