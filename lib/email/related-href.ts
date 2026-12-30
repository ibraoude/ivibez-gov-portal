// lib/email/related-href.ts — Email Log "Open <record>" link for a
// row's 0029 related_type/related_id. Pure/client-safe; shared by the
// Email Log list and detail pages so the two never drift. Types with
// no staff page of their own return null (the label still shows on
// the detail page, just unlinked).
export function relatedHref(
  relatedType: string | null | undefined,
  relatedId: string | null | undefined
): string | null {
  if (!relatedType || !relatedId) return null;
  switch (relatedType) {
    case "contract": return `/contracts/${relatedId}`;
    case "service_request": return `/requests/${relatedId}`;
    case "contractor": return `/contractors/${relatedId}`;
    // Invitations/membership requests have list pages (no per-record
    // route); link there — the row is on that page.
    case "invitation": return "/invitations";
    case "membership_request": return "/dashboard/membership-requests";
    case "contractor_application": return "/contractor-applications";
    case "invoice": return "/invoices";
    case "proposal": return "/proposals";
    case "crm_contact": return "/crm";
    case "inbox_message": return "/inbox";
    case "expense": return "/expenses";
    case "referral": return `/referrals/${relatedId}`;
    case "bid_opportunity": return `/bid-opportunities/${relatedId}`;
    default: return null;
  }
}

export function relatedLabel(relatedType: string | null | undefined): string {
  return (relatedType ?? "").replaceAll("_", " ");
}
