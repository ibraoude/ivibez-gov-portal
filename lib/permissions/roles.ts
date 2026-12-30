export type Role =
  | "owner"
  | "admin"
  | "manager"
  | "member"
  | "client"
  | "auditor"
  | "viewer"
  | "vendor";

export type SidebarGroup =
  | "Overview" | "CRM & Requests" | "Operations" | "People" | "Finance" | "System" | "My Portal";
export const SIDEBAR_GROUP_ORDER: SidebarGroup[] = [
  "Overview", "CRM & Requests", "Operations", "People", "Finance", "System", "My Portal",
];
export type SidebarItem = {
  label: string;
  href: string;
  group: SidebarGroup;
};

type RoleConfig = {
  permissions: {
    manageMembers: boolean;
    inviteUsers: boolean;
    approveRequests: boolean;
    manageOrganization: boolean;
    viewReports: boolean;
    readOnly: boolean;
    viewDashboard?: boolean;
    viewContracts?: boolean;
    submitCompletion?: boolean;
    uploadDocuments?: boolean;
    viewPayments?: boolean;
    /** Audit log: owner/admin (own org) + auditor (own org); platform bypasses. */
    viewAudit?: boolean;
    /** Contract analytics (org/assigned values): owner/admin only in nav. */
    viewAnalytics?: boolean;
    /** Admin contractor-payouts list: owner/admin, manager assigned only.
     *  Distinct from viewPayments (a vendor's own payouts). */
    viewPayouts?: boolean;
    /** Awarding unassigned service requests: owner/admin only. */
    approveAwards?: boolean;
    /** Contractor bidding: owner/admin all, manager assigned only.
     *  Employees (member) never — bid prices are dollar values. */
    viewBidding?: boolean;
  };
  sidebar: SidebarItem[];
};


export const ROLE_CONFIG: Record<Role, RoleConfig> = {
  owner: {
    permissions: {
      manageMembers: true,
      inviteUsers: true,
      approveRequests: true,
      manageOrganization: true,
      viewReports: true,
      readOnly: false,
      viewDashboard: true,
      viewContracts: true,
      submitCompletion: true,
      uploadDocuments: true,
      viewPayments: true,
      viewAudit: true,
      viewAnalytics: true,
      viewPayouts: true,
      approveAwards: true,
      viewBidding: true,
    },
    // People dedupe: Team is the one people directory in owner/admin nav.
    // Role change/removal (/dashboard/members) and profile editing
    // (/settings/users) are linked from the Team page, not separate nav
    // entries. Auditor/viewer keep those entries (their only people access).
    sidebar: [
      { label: "Dashboard", href: "/dashboard", group: "Overview" },
      { label: "Inbox", href: "/inbox", group: "Overview" },
      { label: "CRM", href: "/crm", group: "CRM & Requests" },
      { label: "Clients", href: "/clients", group: "CRM & Requests" },
      { label: "Referrals", href: "/referrals", group: "CRM & Requests" },
      { label: "Seller Leads", href: "/dashboard#seller-leads", group: "CRM & Requests" },
      { label: "Proposals", href: "/proposals", group: "Operations" },
      { label: "Employees", href: "/employees", group: "People" },
      { label: "My Timesheet", href: "/my-work", group: "Finance" },
      { label: "Expenses", href: "/expenses", group: "Finance" },
      { label: "Quotes", href: "/quotes", group: "Finance" },
      { label: "Billing — Client Invoices", href: "/invoices", group: "Finance" },
      { label: "Contractor Payouts", href: "/payments", group: "Finance" },
      { label: "Approve Contractor Payouts", href: "/contracts/payment-approval", group: "Finance" },
      { label: "Timesheets", href: "/employees#timesheets", group: "Finance" },
      { label: "Pay Runs", href: "/employees#pay-runs", group: "Finance" },
      { label: "Contractors", href: "/contractors", group: "People" },
      { label: "Contractor Bidding", href: "/bid-opportunities", group: "Operations" },
      { label: "Awards", href: "/awards", group: "Operations" },
      { label: "Service Requests", href: "/requests", group: "CRM & Requests" },
      { label: "Invitations", href: "/invitations", group: "People" },
      { label: "Organizations", href: "/settings/organizations", group: "System" },
      { label: "Membership Requests", href: "/dashboard/membership-requests", group: "People" },
      { label: "Contracts", href: "/contracts", group: "Operations" },
      { label: "Reports", href: "/reports", group: "Finance" },
      { label: "Completion Reviews", href: "/contracts/completion-review", group: "Operations" },
      { label: "Client Agreements (MSA/SOW)", href: "/contracts/client-agreements", group: "Operations" },
      { label: "Client Reviews", href: "/contracts/client-reviews", group: "Operations" },
      { label: "Compliance", href: "/contractors/compliance", group: "People" },
      { label: "Insurance & Bonding", href: "/insurance", group: "System" },
      { label: "Time Tracking", href: "/settings/time-tracking", group: "System" },
      { label: "Document Retention", href: "/settings/document-retention", group: "System" },
      { label: "System Health & Backups", href: "/settings/system-health", group: "System" },
      { label: "Onboarding", href: "/dashboard/onboarding", group: "Overview" },
      { label: "Analytics", href: "/dashboard/analytics", group: "Overview" },
      { label: "Audit Logs", href: "/audit", group: "System" },
      { label: "Email Log", href: "/email-log", group: "System" },
      { label: "Review Contractor Applications", href: "/contractor-applications", group: "People" },
      { label: "Team", href: "/team", group: "People" },
      { label: "Notifications", href: "/notifications", group: "Overview" },
      { label: "Notification Settings", href: "/settings/notifications", group: "Overview" },
      { label: "My Profile", href: "/settings/profile", group: "People" },
    ],
  },

  admin: {
    permissions: {
      manageMembers: true,
      inviteUsers: true,
      approveRequests: true,
      manageOrganization: true,
      viewReports: true,
      readOnly: false,
      viewDashboard: true,
      viewContracts: true,
      submitCompletion: true,
      uploadDocuments: true,
      viewPayments: true,
      viewAudit: true,
      viewAnalytics: true,
      viewPayouts: true,
      approveAwards: true,
      viewBidding: true,
    },
    sidebar: [
      { label: "Dashboard", href: "/dashboard", group: "Overview" },
      { label: "Inbox", href: "/inbox", group: "Overview" },
      { label: "CRM", href: "/crm", group: "CRM & Requests" },
      { label: "Clients", href: "/clients", group: "CRM & Requests" },
      { label: "Referrals", href: "/referrals", group: "CRM & Requests" },
      { label: "Seller Leads", href: "/dashboard#seller-leads", group: "CRM & Requests" },
      { label: "Proposals", href: "/proposals", group: "Operations" },
      { label: "Employees", href: "/employees", group: "People" },
      { label: "My Timesheet", href: "/my-work", group: "Finance" },
      { label: "Expenses", href: "/expenses", group: "Finance" },
      { label: "Quotes", href: "/quotes", group: "Finance" },
      { label: "Billing — Client Invoices", href: "/invoices", group: "Finance" },
      { label: "Contractor Payouts", href: "/payments", group: "Finance" },
      { label: "Approve Contractor Payouts", href: "/contracts/payment-approval", group: "Finance" },
      { label: "Timesheets", href: "/employees#timesheets", group: "Finance" },
      { label: "Pay Runs", href: "/employees#pay-runs", group: "Finance" },
      { label: "Contractors", href: "/contractors", group: "People" },
      { label: "Contractor Bidding", href: "/bid-opportunities", group: "Operations" },
      { label: "Awards", href: "/awards", group: "Operations" },
      { label: "Analytics", href: "/dashboard/analytics", group: "Overview" },
      { label: "Audit Logs", href: "/audit", group: "System" },
      { label: "Invitations", href: "/invitations", group: "People" },
      { label: "Membership Requests", href: "/dashboard/membership-requests", group: "People" },
      { label: "Contracts", href: "/contracts", group: "Operations" },
      { label: "Completion Reviews", href: "/contracts/completion-review", group: "Operations" },
      { label: "Client Agreements (MSA/SOW)", href: "/contracts/client-agreements", group: "Operations" },
      { label: "Client Reviews", href: "/contracts/client-reviews", group: "Operations" },
      { label: "Compliance", href: "/contractors/compliance", group: "People" },
      { label: "Insurance & Bonding", href: "/insurance", group: "System" },
      { label: "Time Tracking", href: "/settings/time-tracking", group: "System" },
      { label: "Document Retention", href: "/settings/document-retention", group: "System" },
      { label: "System Health & Backups", href: "/settings/system-health", group: "System" },
      { label: "Reports", href: "/reports", group: "Finance" },
      { label: "Organizations", href: "/settings/organizations", group: "System" },
      { label: "Review Contractor Applications", href: "/contractor-applications", group: "People" },
      { label: "Email Log", href: "/email-log", group: "System" },
      { label: "Team", href: "/team", group: "People" },
      { label: "Notifications", href: "/notifications", group: "Overview" },
      { label: "Notification Settings", href: "/settings/notifications", group: "Overview" },
      { label: "My Profile", href: "/settings/profile", group: "People" },
    ],
  },

  manager: {
    permissions: {
      manageMembers: false, // owner/admin only (nav, profiles RLS, invite API)
      inviteUsers: false, // owner/admin only; manager cannot invite
      approveRequests: true,
      manageOrganization: false,
      viewReports: true,
      readOnly: false,
      viewDashboard: true,
      viewContracts: true,
      submitCompletion: true,
      uploadDocuments: true,
      viewPayments: false,
      viewPayouts: true, // assigned contracts only (RLS)
      viewBidding: true, // assigned bid opportunities only (API + RLS)
    },
    // Manager: assigned work only (RLS/views scope rows; labels say
    // "Assigned" in the UI). No Employees/Contractors roster, Team,
    // Members, Profiles or Billing — headcounts and roster PII are
    // owner/admin only. Timesheets/Expenses approval links stay.
    sidebar: [
      { label: "Dashboard", href: "/dashboard", group: "Overview" },
      { label: "Inbox", href: "/inbox", group: "Overview" },
      { label: "CRM", href: "/crm", group: "CRM & Requests" },
      { label: "Assigned Clients", href: "/clients", group: "CRM & Requests" },
      { label: "Seller Leads", href: "/dashboard#seller-leads", group: "CRM & Requests" },
      { label: "Service Requests", href: "/requests", group: "CRM & Requests" },
      { label: "Proposals", href: "/proposals", group: "Operations" },
      { label: "Contracts", href: "/contracts", group: "Operations" },
      { label: "Completion Reviews", href: "/contracts/completion-review", group: "Operations" },
      { label: "Assigned Agreements", href: "/contracts/client-agreements", group: "Operations" },
      { label: "Assigned Reviews", href: "/contracts/client-reviews", group: "Operations" },
      { label: "Assigned Compliance", href: "/contractors/compliance", group: "People" },
      { label: "Assigned Contractors", href: "/contractors", group: "People" },
      { label: "Contractor Bidding", href: "/bid-opportunities", group: "Operations" },
      { label: "Reports", href: "/reports", group: "Finance" },
      { label: "My Work", href: "/my-work", group: "Finance" },
      { label: "Expenses", href: "/expenses", group: "Finance" },
      { label: "Assigned Referrals", href: "/referrals", group: "CRM & Requests" },
      { label: "Assigned Quotes", href: "/quotes", group: "Finance" },
      { label: "Assigned Invoices", href: "/invoices", group: "Finance" },
      { label: "Approve Contractor Payouts", href: "/contracts/payment-approval", group: "Finance" },
      { label: "Timesheets", href: "/my-work#timesheet-approvals", group: "Finance" },
      { label: "Notifications", href: "/notifications", group: "Overview" },
      { label: "Notification Settings", href: "/settings/notifications", group: "Overview" },
      { label: "My Profile", href: "/settings/profile", group: "People" },
    ],
  },

  member: {
    permissions: {
      manageMembers: false,
      inviteUsers: false,
      approveRequests: false,
      manageOrganization: false,
      viewReports: false, // reports are owner/admin/manager; dashboard/contracts gate on their own keys
      readOnly: false,
      viewDashboard: true,
      viewContracts: true, // assigned only, amounts masked by view
      submitCompletion: false,
      uploadDocuments: false,
      viewPayments: false,
    },
    // Employee (member): own/assigned work only, no dollar values, no
    // headcounts, no roster PII. CRM + Contracts stay (assigned, masked
    // views); Proposals/Reports/Employees/Team/Inbox/Billing/Payments/
    // Email Log/Audit are not in employee nav — assigned proposals are
    // reached from the dashboard. Dashboard/contracts gate on
    // viewDashboard/viewContracts; nav + RLS/views are the real boundary.
    sidebar: [
      { label: "Dashboard", href: "/dashboard", group: "Overview" },
      { label: "My Work", href: "/my-work", group: "Finance" },
      { label: "Expenses", href: "/expenses", group: "Finance" },
      { label: "CRM", href: "/crm", group: "CRM & Requests" },
      { label: "Assigned Clients", href: "/clients", group: "CRM & Requests" },
      { label: "Contracts", href: "/contracts", group: "Operations" },
      { label: "Service Requests", href: "/requests", group: "CRM & Requests" },
      { label: "Assigned Referrals", href: "/referrals", group: "CRM & Requests" },
      { label: "Clock In / Out", href: "/my-work/clock", group: "Finance" },
      { label: "Notifications", href: "/notifications", group: "Overview" },
      { label: "Notification Settings", href: "/settings/notifications", group: "Overview" },
      { label: "My Profile", href: "/settings/profile", group: "People" },
    ],
  },

  client: {
    permissions: {
      manageMembers: false,
      inviteUsers: false,
      approveRequests: false,
      manageOrganization: false,
      viewReports: false,
      readOnly: false,
      viewDashboard: false,
      viewContracts: true, // own contracts only (RLS client_id/vendor_id = me)
      submitCompletion: true, // own contract only (RLS)
      uploadDocuments: false,
      viewPayments: true, // own payouts/invoices only (RLS own-id)
    },
    // Client portal (2026-12-30): every section is a full-width
    // /client/* page over own/company records only. No inbox,
    // proposals, CRM or staff pages (clientPathAllowed below enforces
    // the same boundary on direct URLs); no organization required —
    // Company/Team are the optional shared workspace (0039).
    sidebar: [
      { label: "Dashboard", href: "/client", group: "My Portal" },
      { label: "My Requests", href: "/client/requests", group: "My Portal" },
      { label: "My Quotes", href: "/client/quotes", group: "My Portal" },
      { label: "My Contracts", href: "/client/contracts", group: "My Portal" },
      { label: "My Invoices", href: "/client/invoices", group: "My Portal" },
      { label: "My Documents", href: "/client/documents", group: "My Portal" },
      { label: "Agreements", href: "/client/agreements", group: "My Portal" },
      { label: "Reviews", href: "/client/reviews", group: "My Portal" },
      { label: "My Referrals", href: "/client/referrals", group: "My Portal" },
      { label: "My Company", href: "/client/company", group: "My Portal" },
      { label: "My Team", href: "/client/team", group: "My Portal" },
      { label: "Notifications", href: "/notifications", group: "Overview" },
      { label: "Notification Settings", href: "/settings/notifications", group: "Overview" },
      { label: "My Profile", href: "/client/profile", group: "People" },
    ],
  },

  auditor: {
    permissions: {
      manageMembers: false,
      inviteUsers: false,
      approveRequests: false,
      manageOrganization: false,
      viewReports: false, // Reports page/API are owner/admin/manager
      readOnly: true,
      viewDashboard: true,
      viewAudit: true,
      viewContracts: false,
      submitCompletion: false,
      uploadDocuments: false,
      viewPayments: false,
    },
    sidebar: [
      { label: "Dashboard", href: "/dashboard", group: "Overview" },
      { label: "Audit Logs", href: "/audit", group: "System" },
      { label: "Notifications", href: "/notifications", group: "Overview" },
      { label: "Notification Settings", href: "/settings/notifications", group: "Overview" },
      { label: "My Profile", href: "/settings/profile", group: "People" },
    ],
  },

  viewer: {
    permissions: {
      manageMembers: false,
      inviteUsers: false,
      approveRequests: false,
      manageOrganization: false,
      viewReports: false,
      readOnly: true,
      viewDashboard: true,
      viewContracts: false,
      submitCompletion: false,
      uploadDocuments: false,
      viewPayments: false,
    },
    sidebar: [
      { label: "Dashboard", href: "/dashboard", group: "Overview" },
      { label: "Notifications", href: "/notifications", group: "Overview" },
      { label: "Notification Settings", href: "/settings/notifications", group: "Overview" },
      { label: "My Profile", href: "/settings/profile", group: "People" },
    ],
  },

  vendor: {
    permissions: {
      manageMembers: false,
      inviteUsers: false,
      approveRequests: false,
      manageOrganization: false,
      viewReports: false,
      readOnly: false,
      viewDashboard: false, // lands on /contractor, not the staff dashboard
      viewContracts: true,
      submitCompletion: true,
      uploadDocuments: true,
      viewPayments: true,
    },
    sidebar: [
      { label: "Contractor Portal", href: "/contractor", group: "My Portal" },
      { label: "Bid Opportunities", href: "/vendor/bids", group: "My Portal" },
      { label: "My Team", href: "/vendor/team", group: "My Portal" },
      { label: "My Contracts", href: "/vendor/contracts", group: "My Portal" },
      { label: "My Payouts", href: "/vendor/payments", group: "My Portal" },
      { label: "My Compliance", href: "/contractor/compliance", group: "My Portal" },
      { label: "My Referrals", href: "/referrals", group: "My Portal" },
      // Contractor isolation (0037): NO My Requests / Client Portal /
      // My Invoices for vendor — a contractor sees only their own
      // contract, assignments, documents, payouts and progress, never
      // requests, proposals, invoices, inbox or other contractors.
      // ClientShell enforces the same allowlist on direct URLs.
      { label: "Notifications", href: "/notifications", group: "Overview" },
      { label: "Notification Settings", href: "/settings/notifications", group: "Overview" },
      { label: "My Profile", href: "/settings/profile", group: "People" },
    ],
  }
};

export function getPermissions(role: Role | null) {
  if (!role || !(role in ROLE_CONFIG)) return null; // e.g. "officer"/"super_admin" appear in routes but not here
  return ROLE_CONFIG[role].permissions;
}

export function getSidebarLinks(role: Role | null): SidebarItem[] {
  if (!role || !(role in ROLE_CONFIG)) return [];
  return ROLE_CONFIG[role].sidebar;
}
/** Where each role lands after login. */
export function landingForRole(role: Role | string | null | undefined): string {
  if (role === "client") return "/client";
  if (role === "vendor" || role === "contractor") return "/contractor";
  return "/dashboard";
}

/** Contractor-isolated roles (0037). Mirrors lib/contractors/isolation. */
export function isContractorRole(role: string | null | undefined): boolean {
  return role === "vendor" || role === "contractor";
}

/**
 * The ONLY protected paths a contractor login may open: their portal
 * (own contract/assignments/documents/payouts/progress/profile/team),
 * notifications and their own profile. Everything else — /client,
 * /requests, /inbox, /crm, /proposals, /quotes, /invoices,
 * /contractors, staff pages — redirects to /contractor in
 * ClientShell before the page (and its queries) ever mounts.
 */
export function contractorPathAllowed(pathname: string): boolean {
  const p = pathname.split("?")[0].split("#")[0];
  return (
    p === "/contractor" || p.startsWith("/contractor/") ||
    p === "/vendor" || p.startsWith("/vendor/") ||
    p === "/notifications" || p.startsWith("/notifications/") ||
    // Own referrals only (0035): /api/referrals/admin + RLS scope a
    // contractor to referrals they made; no one else's data.
    p === "/referrals" || p.startsWith("/referrals/") ||
    p === "/settings/profile" || p === "/settings/notifications"
  );
}

/** Client-isolated role. Mirrors lib/clients/isolation. */
export function isClientRole(role: string | null | undefined): boolean {
  return role === "client";
}

/**
 * The ONLY protected paths a client login may open: their own portal
 * (/client/* — requests, quotes, contracts, invoices, documents,
 * agreements, reviews, company/team), their own service requests
 * (RLS own-rows), own referrals, notifications and their own
 * profile. Everything else — the admin Clients command center
 * (/clients), /crm, /contractors, /contractor, /vendor, /inbox,
 * /proposals, /quotes, /invoices (admin billing), /dashboard,
 * /employees, /team, /payments, /reports, /bid-opportunities and
 * every other staff/contractor page — redirects to /client in
 * ClientShell before the page (and its queries) ever mounts. This
 * is the mirror image of contractorPathAllowed: one login, one hat.
 */
export function clientPathAllowed(pathname: string): boolean {
  const p = pathname.split("?")[0].split("#")[0];
  return (
    p === "/client" || p.startsWith("/client/") ||
    // Own service requests only (RLS scopes rows to the client);
    // /client/requests is the portal home for these.
    p === "/requests" || p.startsWith("/requests/") ||
    p === "/notifications" || p.startsWith("/notifications/") ||
    // Own referrals only (0035), same as contractor.
    p === "/referrals" || p.startsWith("/referrals/") ||
    p === "/settings/profile" || p === "/settings/notifications"
  );
}

/**
 * Client notification allowlist (mirror of the contractor one): a
 * client login may only be notified about their own requests,
 * quotes, contracts/progress, invoices, documents, agreements,
 * reviews and referrals. Contractor (assignments, payouts, bids,
 * compliance, contractor documents/agreements), staff (timesheet,
 * expense, membership, audit, retention, system health, insurance,
 * inbox/CRM/seller-lead admin alerts) notifications are dropped for
 * client recipients — in createNotifications (new rows) and on the
 * Notifications page (old rows). Links must stay inside the client
 * allowlist; a contract/invoice admin link is rewritten by the
 * caller to the client portal, anything else outside is dropped.
 */
const CLIENT_NOTIF_RELATED = new Set([
  "contract", "service_request", "client_quote", "quote", "proposal",
  "invoice", "client_document", "document", "client_agreement",
  "client_review", "referral", "referral_partner", "client_company",
  "client_team_member",
]);
const CLIENT_NOTIF_LINK_OK = [
  "/client", "/requests", "/notifications", "/settings/profile",
  "/referral", "/referrals", "/access", "/quote", "/invoice",
  "/client-agreement", "/review",
];
export function clientNotificationAllowed(n: {
  relatedType?: string | null;
  type?: string | null;
  link?: string | null;
  title?: string | null;
  body?: string | null;
}): boolean {
  const related = (n.relatedType ?? "").toLowerCase();
  const type = (n.type ?? "").toLowerCase();
  const link = (n.link ?? "").toLowerCase();
  if (
    /^(contractor|bid_|vendor|timesheet|expense|membership|audit|document_retention|system|health|backup|insurance|compliance|inbox|crm|seller|website_lead|payment_approval|payout|time_clock|time_tracking|push)/.test(type)
  ) return false;
  if (related && !CLIENT_NOTIF_RELATED.has(related)) return false;
  if (link && !CLIENT_NOTIF_LINK_OK.some((p) => link === p || link.startsWith(p + "/") || link.startsWith(p + "?") || link.startsWith(p + "#"))) {
    // Admin contract/invoice/quote links are rewritten by the caller
    // to /client (or /client/invoices); anything else outside the
    // client portal (staff/contractor pages) is dropped.
    if (!/^\/(contracts|invoices|quotes)(\/|$|\?|#)/.test(link)) return false;
  }
  if (!related) {
    const text = `${n.title ?? ""} ${n.body ?? ""}`.toLowerCase();
    if (/\b(contractor payout|bid opportunit|timesheet|expense report|membership request|audit log)\b/.test(text)) return false;
  }
  return true;
}

/**
 * Contractor notification allowlist (0037): a contractor login may
 * only be notified about their own contract / assignment / payout /
 * documents / agreement (and their own referral, if any). Proposal,
 * invoice, quote, service-request, inbox, CRM, client-document,
 * membership, timesheet and expense notifications are client/staff
 * material and are dropped for contractor recipients — in
 * createNotifications (new rows), on the Notifications page (old
 * rows), and in the notifications RLS policy (0037).
 */
const CONTRACTOR_NOTIF_RELATED = new Set([
  "contract", "contractor", "contractor_assignment", "contract_payment",
  "vendor_payment", "contractor_document", "contractor_agreement",
  "referral", "referral_partner",
  // Own bid opportunities/bids only (0037): invitation, award and
  // not-selected notices link into /vendor/bids, never admin pages.
  "contractor_bid", "bid_opportunity", "bid_invitation",
]);
const CONTRACTOR_NOTIF_LINK_OK = [
  "/contractor", "/vendor", "/notifications", "/settings/profile", "/referral", "/referrals",
];
export function contractorNotificationAllowed(n: {
  relatedType?: string | null;
  type?: string | null;
  link?: string | null;
  title?: string | null;
  body?: string | null;
}): boolean {
  const related = (n.relatedType ?? "").toLowerCase();
  const type = (n.type ?? "").toLowerCase();
  const link = (n.link ?? "").toLowerCase();
  if (type.endsWith("_access_link")) return false; // client signed links
  if (
    /^(proposal|invoice|quote|service_request|inbox|client_document|document_shared|crm|seller|membership|timesheet|expense|payment_received)/.test(type)
  ) return false;
  if (related && !CONTRACTOR_NOTIF_RELATED.has(related)) return false;
  if (link && !CONTRACTOR_NOTIF_LINK_OK.some((p) => link === p || link.startsWith(p + "/") || link.startsWith(p + "?") || link.startsWith(p + "#"))) {
    // A contract notification pointing at the staff/client contract
    // page is rewritten by the caller to /vendor/contracts/<id>;
    // anything else outside the contractor portal is dropped.
    if (!(related === "contract" && (link.startsWith("/contracts/") || link === "/client" || link.startsWith("/client/")))) {
      return false;
    }
  }
  if (!related) {
    const text = `${n.title ?? ""} ${n.body ?? ""}`.toLowerCase();
    if (/\b(proposal|invoice|quote|inbox|service request|client document)\b/.test(text)) return false;
  }
  return true;
}
