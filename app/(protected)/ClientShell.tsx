"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { useCallback, useEffect, useState } from "react";
import { clientPathAllowed, contractorPathAllowed, getSidebarLinks, isClientRole, isContractorRole, SIDEBAR_GROUP_ORDER, type Role, type SidebarGroup, type SidebarItem } from "@/lib/permissions/roles";
import ThemeToggle from "@/components/ThemeToggle";
import GlobalSearch from "@/app/components/backoffice/GlobalSearch";
import { Avatar } from "@/app/components/backoffice/profile-photo";
import { displayName, hasRealName } from "@/lib/display-name";

const supabase = createClient();

const ROLE_LABEL: Record<Role, string> = {
  owner: "Owner",
  admin: "Administrator",
  manager: "Manager",
  member: "Team member",
  client: "Client",
  auditor: "Auditor",
  viewer: "Viewer",
  vendor: "Contractor",
};

// Employee view: the same person, wearing their employee hat. CRM stays
// because employees work leads; admin-only areas drop out of the nav.
// Hiding links is UX only — routes and RLS enforce access server-side.
// Mirrors the member nav in lib/permissions/roles.ts: own/assigned work
// only — no inbox, proposals, reports, roster or billing links.
const EMPLOYEE_NAV: SidebarItem[] = [
  { label: "Dashboard", href: "/dashboard", group: "Overview" },
  { label: "My Work", href: "/my-work", group: "Finance" },
  { label: "Clock In / Out", href: "/my-work/clock", group: "Finance" },
  { label: "Expenses", href: "/expenses", group: "Finance" },
  { label: "CRM", href: "/crm", group: "CRM & Requests" },
  { label: "Assigned Clients", href: "/clients", group: "CRM & Requests" },
  { label: "Contracts", href: "/contracts", group: "Operations" },
  { label: "Service Requests", href: "/requests", group: "CRM & Requests" },
  { label: "Notifications", href: "/notifications", group: "Overview" },
  { label: "Notification Settings", href: "/settings/notifications", group: "Overview" },
  { label: "My Profile", href: "/settings/profile", group: "People" },
];

type View = "admin" | "employee";

export default function ClientShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [role, setRole] = useState<Role | null>(null);
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [orgId, setOrgId] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [hasEmployee, setHasEmployee] = useState(false);
  const [view, setView] = useState<View>("admin");
  const [unread, setUnread] = useState(0);
  const [enabling, setEnabling] = useState(false);
  const [enableError, setEnableError] = useState("");
  const [loading, setLoading] = useState(true);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [openGroups, setOpenGroups] = useState<Partial<Record<SidebarGroup, boolean>>>({});

  // Mobile drawer: close on route change and on Escape.
  useEffect(() => { setMobileOpen(false); }, [pathname]);
  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMobileOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [mobileOpen]);

  const isManager = role === "owner" || role === "admin" || role === "manager";
  // Only staff who also have an admin/manager hat can switch views; a
  // plain member (employee) or vendor/client with an employee row must
  // not get an "Admin" view toggle.
  const canSwitch = isManager;

  useEffect(() => {
    let cancelled = false;
    async function loadRole() {
      try {
        const { data } = await supabase.auth.getUser();
        if (!data.user) return;
        if (!cancelled) {
          setEmail(data.user.email ?? "");
          setUserId(data.user.id);
        }

        const [{ data: profile }, ...adminChecks] =
          await Promise.all([
            supabase
              .from("profiles")
              .select("role, org_id, full_name, first_name, last_name, email")
              .eq("id", data.user.id)
              .maybeSingle(),
            // All three admin tables, matching DB is_platform_admin()
            // (was admin_users only: platform admins registered in
            // platform_admins/app_admins got no owner nav).
            supabase.from("admin_users").select("user_id").eq("user_id", data.user.id).limit(1).maybeSingle(),
            supabase.from("platform_admins").select("user_id").eq("user_id", data.user.id).maybeSingle(),
            supabase.from("app_admins").select("user_id").eq("user_id", data.user.id).maybeSingle(),
            // Own employee row (admin-also-employee). Error (e.g. table not
            // migrated yet) just means "no employee profile" here.
            supabase.from("employees").select("id").eq("profile_id", data.user.id).maybeSingle(),
          ]);
        const platformAdmin = adminChecks.slice(0, 3).some((r) => r.data);
        const employee = adminChecks[3]?.data;

        // Role-aware nav: each role only sees its own links (see
        // lib/permissions/roles.ts). Platform admins get the owner nav
        // even without an org profile role.
        let effective: Role | null =
          platformAdmin ? "owner" : ((profile?.role as Role | null) ?? null);
        // Contractor isolation (0037): a non-staff login with a
        // contractor roster row (linked, or same email) is a
        // contractor even if its profile role still says client/viewer
        // — it gets the contractor nav + path allowlist below, never
        // the client portal, requests, invoices or inbox.
        const staffRoles = ["owner", "admin", "super_admin", "manager", "member"];
        if (!platformAdmin && !staffRoles.includes(profile?.role ?? "")) {
          try {
            const { data: linked } = await supabase
              .from("contractors").select("id")
              .eq("profile_id", data.user.id).limit(1);
            let roster = Boolean(linked?.length);
            const loginEmail = (profile?.email ?? data.user.email ?? "").trim().toLowerCase();
            if (!roster && loginEmail) {
              const { data: byEmail } = await supabase
                .from("contractors").select("id")
                .ilike("email", loginEmail).limit(1);
              roster = Boolean(byEmail?.length);
            }
            if (!roster) {
              const { data: team } = await supabase
                .from("contractor_team_members").select("id")
                .eq("profile_id", data.user.id).eq("status", "active").limit(1);
              roster = Boolean(team?.length);
            }
            if (roster) effective = "vendor";
            else if (effective !== "client") {
              // Client isolation (mirror of 0037): an active
              // client-company team membership (0039) makes a plain
              // viewer/vendor-default login a client — client nav +
              // path allowlist below, never staff/contractor pages.
              // Contractor roster above wins over a stale client
              // identity; staff roles never reach this branch.
              try {
                const { data: cTeam } = await supabase
                  .from("client_company_members").select("id")
                  .eq("profile_id", data.user.id).eq("status", "active").limit(1);
                let clientTeam = Boolean(cTeam?.length);
                if (!clientTeam && loginEmail) {
                  const { data: cByEmail } = await supabase
                    .from("client_company_members").select("id")
                    .ilike("email", loginEmail.replace(/[%_\\]/g, "\\$&"))
                    .eq("status", "active").limit(1);
                  clientTeam = Boolean(cByEmail?.length);
                }
                if (clientTeam) effective = "client";
              } catch { /* pre-0039: role alone decides */ }
            }
          } catch { /* pre-0016: role alone decides */ }
        }
        if (!cancelled) {
          setRole(effective);
          setOrgId(profile?.org_id ?? null);
          // Actual full name only; email shows on its own line below.
          setFullName(hasRealName(profile) ? displayName(profile) : "");
          if (profile?.email) setEmail(profile.email);
          const emp = Boolean(employee);
          setHasEmployee(emp);
          const manager =
            effective === "owner" || effective === "admin" || effective === "manager";
          let stored: string | null = null;
          try {
            stored = window.localStorage.getItem("ivibez-view");
          } catch {}
          setView(stored === "employee" && manager ? "employee" : "admin");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    loadRole();
    return () => {
      cancelled = true;
    };
  }, []);

  // Profile photo for the header/sidebar. Fetched separately (and on
  // navigation, so a just-uploaded photo shows) because before migration
  // 0008 profiles.avatar_url may not exist — that must not break the
  // role/profile load above; initials show instead.
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    supabase
      .from("profiles")
      .select("avatar_url")
      .eq("id", userId)
      .maybeSingle()
      .then(({ data }) => {
        if (!cancelled) {
          setAvatarUrl(
            (data as { avatar_url?: string | null } | null)?.avatar_url ?? null
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [userId, pathname]);

  // Unread inbox badge (managers only — inbox RLS is manager-only too).
  // Refreshes on every navigation, so triaging in /inbox then moving on
  // updates the count.
  const refreshUnread = useCallback(async () => {
    if (!isManager) {
      setUnread(0);
      return;
    }
    const { count, error } = await supabase
      .from("inbox_messages")
      .select("id", { count: "exact", head: true })
      .eq("status", "unread");
    if (!error) setUnread(count ?? 0);
  }, [isManager]);

  useEffect(() => {
    refreshUnread();
  }, [refreshUnread, pathname]);

  function switchView(next: View) {
    setView(next);
    try {
      window.localStorage.setItem("ivibez-view", next);
    } catch {}
    // Same-tab listeners (useProfile / dashboard) mask values + counts
    // immediately; the storage event alone does not fire in this tab.
    window.dispatchEvent(new Event("ivibez-view-change"));
  }

  // Admin with no employee row yet: create one linked to this login, then
  // land in My Work as an employee. 1099 default; role admin on the
  // employee record. Pay rate is set separately (employee_pay, admin-only).
  async function enableEmployeeProfile() {
    if (!userId || enabling) return;
    setEnabling(true);
    setEnableError("");
    const name = fullName.trim() || "Employee";
    const { error } = await supabase.from("employees").insert({
      org_id: orgId,
      profile_id: userId,
      full_name: name,
      email: email || null,
      employment_type: "1099",
      // Employee-record role mirrors the profile role (was always
      // "admin", even for a manager enabling their own profile).
      role: role === "manager" ? "manager" : "admin",
      created_by: userId,
    });
    setEnabling(false);
    if (error) {
      setEnableError(error.message);
      return;
    }
    setHasEmployee(true);
    switchView("employee");
    router.push("/my-work");
  }

  const handleLogout = async () => {
    try {
      await supabase.auth.signOut();
    } catch {}
    document.location = "/login";
  };

  // Contractor isolation (0037): direct URLs outside the contractor
  // allowlist (client portal, requests, inbox, CRM, proposals,
  // quotes, invoices, contractor roster, staff pages) redirect to
  // the contractor portal. Children are not rendered for a blocked
  // path (see main below), so the page's queries never fire.
  const contractorBlocked =
    !loading && isContractorRole(role) && !contractorPathAllowed(pathname);
  useEffect(() => {
    if (contractorBlocked) router.replace("/contractor");
  }, [contractorBlocked, router]);

  // Client isolation (mirror of contractor 0037): direct URLs
  // outside the client allowlist (admin Clients/CRM, contractors,
  // vendor portal, inbox, proposals, admin quotes/invoices,
  // dashboard, employees/team, payments, reports, bidding, staff
  // settings) redirect to the client portal. Children are not
  // rendered for a blocked path, so the page's queries never fire.
  const clientBlocked =
    !loading && isClientRole(role) && !clientPathAllowed(pathname);
  useEffect(() => {
    if (clientBlocked) router.replace("/client");
  }, [clientBlocked, router]);

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-slate-50 text-slate-500">
        Loading…
      </div>
    );
  }

  const inEmployeeView = canSwitch && view === "employee";
  const nav = inEmployeeView ? EMPLOYEE_NAV : getSidebarLinks(role);
  const isActive = (href: string) => {
    const base = href.split("#")[0];
    // Portal dashboards are exact-only, or they stay highlighted on
    // every /client/* (or /contractor/*) subpage.
    if (base === "/client" || base === "/contractor") return pathname === base;
    return pathname === base || pathname.startsWith(base + "/");
  };
  const groupedNav = SIDEBAR_GROUP_ORDER
    .map((group) => ({ group, items: nav.filter((i) => i.group === group) }))
    .filter((g) => g.items.length > 0);
  const groupHasActive = (items: SidebarItem[]) => items.some((i) => isActive(i.href));
  const isGroupOpen = (group: SidebarGroup, items: SidebarItem[]) =>
    openGroups[group] ?? (group === "Overview" || group === "My Portal" || groupHasActive(items));

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 md:flex-row">
      <a href="#main-content" className="skip-link">Skip to main content</a>
      {/* Navy sidebar on desktop, top bar on mobile */}
      {mobileOpen && (
        <button
          type="button"
          aria-label="Close navigation"
          onClick={() => setMobileOpen(false)}
          className="fixed inset-0 z-30 bg-black/50 md:hidden"
        />
      )}
      <aside className="relative z-40 flex shrink-0 flex-col bg-[#0a1f44] text-white md:sticky md:top-0 md:h-screen md:w-72">
        {/* Top header bar: logo left, light/dark toggle top-right
            (visible on mobile next to the hamburger, and on desktop) */}
        <div className="flex items-start justify-between gap-2 px-4 pb-4 pt-5 sm:px-6 sm:pt-6">
          <div>
          <Link href="/" aria-label="iVIbeZ Solutions — Back to website" className="block">
            <span className="flex items-center gap-3">
              <Image
                src="/logo.png"
                alt="iVIbeZ Solutions"
                width={56}
                height={56}
                className="h-11 w-11 rounded-xl bg-[#ffffff] object-contain p-1 sm:h-14 sm:w-14"
                priority
              />
              <span>
                <span className="block text-base font-bold leading-tight tracking-tight sm:text-xl">
                  iVIbeZ <span className="text-emerald-400">Solutions</span>
                </span>
                <span className="block text-xs uppercase tracking-widest text-slate-300">
                  Company Portal
                </span>
              </span>
            </span>
          </Link>
          <Link href="/" className="mt-2 inline-block text-sm font-medium text-emerald-300 underline hover:text-emerald-200">
            ← Back to website
          </Link>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <ThemeToggle variant="on-dark" />
          <button
            type="button"
            aria-expanded={mobileOpen}
            aria-controls="portal-nav"
            aria-label={mobileOpen ? "Close navigation menu" : "Open navigation menu"}
            onClick={() => setMobileOpen((o) => !o)}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-white/30 text-2xl leading-none text-white hover:bg-white/10 md:hidden"
          >
            <span aria-hidden="true">{mobileOpen ? "×" : "☰"}</span>
          </button>
          </div>
        </div>

        {/* Drawer on mobile (fixed, slides in over the overlay);
            plain sidebar column on desktop, unchanged. */}
        <div
          id="portal-nav"
          className={[
            "fixed inset-y-0 left-0 z-40 flex w-72 max-w-[85vw] flex-col overflow-y-auto bg-[#0a1f44] shadow-2xl transition-transform duration-200",
            mobileOpen ? "visible translate-x-0" : "invisible -translate-x-full",
            "md:visible md:static md:z-auto md:w-auto md:max-w-none md:flex-1 md:translate-x-0 md:overflow-visible md:shadow-none",
          ].join(" ")}
        >
        <div className="flex items-center justify-between px-6 pt-5 md:hidden">
          <span className="text-sm font-semibold uppercase tracking-widest text-slate-300">Menu</span>
          <button
            type="button"
            aria-label="Close navigation menu"
            onClick={() => setMobileOpen(false)}
            className="flex h-11 w-11 items-center justify-center rounded-lg border border-white/30 text-2xl leading-none text-white hover:bg-white/10"
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
        {/* Global search queries inbox/requests/contracts — staff only.
            Contractor/client/auditor/viewer never see it (0037). */}
        {(role === "owner" || role === "admin" || role === "manager" || role === "member") && (
          <GlobalSearch />
        )}
        <div className="px-6 pb-4 pt-2 md:pt-0">
          {(fullName || role || email) && (
            <Link
              href={role === "client" ? "/client/profile" : "/settings/profile"}
              className="mt-4 flex min-h-11 items-center gap-3 rounded-lg hover:bg-white/10"
              aria-label="Open my profile"
            >
              <Avatar name={fullName || email} photo={avatarUrl} />
              <div className="min-w-0">
                {fullName && (
                  <p className="truncate text-sm font-semibold text-white">{fullName}</p>
                )}
                {(role || email) && (
                  <p className="truncate text-sm text-slate-300">
                    {role ? ROLE_LABEL[role] : ""}
                    {role && email ? " · " : ""}
                    {email}
                  </p>
                )}
              </div>
            </Link>
          )}

          {canSwitch && (
            <div
              role="group"
              aria-label="View mode"
              className="mt-4 flex rounded-lg border border-white/30 p-1"
            >
              {(["admin", "employee"] as View[]).map((v) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={view === v}
                  aria-label={`Switch to ${v} view`}
                  onClick={() => switchView(v)}
                  className={[
                    "flex-1 rounded-md px-3 py-1.5 text-sm font-medium capitalize transition",
                    view === v
                      ? "bg-[#ffffff] font-semibold text-[#0a1f44]"
                      : "text-slate-200 hover:bg-white/10 hover:text-white",
                  ].join(" ")}
                >
                  {v}
                </button>
              ))}
            </div>
          )}

          {inEmployeeView && !hasEmployee && (
            <div className="mt-4 rounded-lg border border-white/30 p-3">
              <p className="text-sm text-slate-200">
                You don&apos;t have an employee profile yet. Create one to log
                timesheets and expenses as an employee.
              </p>
              <button
                type="button"
                onClick={enableEmployeeProfile}
                disabled={enabling}
                className="mt-3 w-full rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
              >
                {enabling ? "Creating…" : "Enable my employee profile"}
              </button>
              {enableError && (
                <p role="alert" className="mt-2 text-sm text-red-300">
                  {enableError}
                </p>
              )}
            </div>
          )}
        </div>

        <nav
          aria-label="Primary"
          className="flex flex-1 flex-col gap-1 overflow-y-auto px-3 pb-4"
        >
          {groupedNav.map(({ group, items }) => {
            const open = isGroupOpen(group, items);
            const groupId = `nav-group-${group.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`;
            return (
              <div key={group}>
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={groupId}
                  onClick={() => setOpenGroups((o) => ({ ...o, [group]: !open }))}
                  className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-bold uppercase tracking-widest text-slate-300 transition hover:bg-white/10 hover:text-white"
                >
                  <span>{group}</span>
                  {group === "Overview" && isManager && !inEmployeeView && unread > 0 && !open && (
                    <span aria-hidden="true" className="inline-flex min-w-6 items-center justify-center rounded-full bg-emerald-600 px-1.5 py-0.5 text-xs font-bold normal-case tracking-normal text-white">
                      {unread > 99 ? "99+" : unread}
                    </span>
                  )}
                  <span aria-hidden="true" className="ml-auto text-base leading-none">{open ? "▾" : "▸"}</span>
                </button>
                {open && (
                  <div id={groupId} className="ml-2 flex flex-col gap-1 border-l border-white/15 pl-2">
                    {items.map((item) => {
                      const showBadge = item.href === "/inbox" && isManager && !inEmployeeView && unread > 0;
                      return (
                        <Link
                          key={item.href + item.label}
                          href={item.href}
                          prefetch={false}
                          aria-current={isActive(item.href) ? "page" : undefined}
                          aria-label={showBadge ? `${item.label}, ${unread} unread ${unread === 1 ? "message" : "messages"}` : undefined}
                          className={[
                            "flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-sm transition",
                            isActive(item.href)
                              ? "bg-[#ffffff] font-semibold text-[#0a1f44] shadow-[inset_3px_0_0_#10b981]"
                              : "text-slate-200 hover:bg-white/10 hover:text-white",
                          ].join(" ")}
                        >
                          <span>{item.label}</span>
                          {showBadge && (
                            <span aria-hidden="true" className="ml-auto inline-flex min-w-6 items-center justify-center rounded-full bg-emerald-600 px-1.5 py-0.5 text-xs font-bold text-white">
                              {unread > 99 ? "99+" : unread}
                            </span>
                          )}
                        </Link>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
          {nav.length === 0 && (
            <p className="px-3 py-2 text-sm text-slate-300">
              Your account is not attached to a workspace yet.
            </p>
          )}
        </nav>

        <div className="border-t border-white/15 p-4">
          <p className="mb-3 text-sm text-slate-300">
            Need help? Call{" "}
            <a href="tel:+13024687119" className="font-semibold text-white underline">302-468-7119</a>{" "}
            or email{" "}
            <a href="mailto:Contact@ivibezsolutions.com" className="font-semibold text-white underline">Contact@ivibezsolutions.com</a>
          </p>
          <button
            onClick={handleLogout}
            className="w-full rounded-lg border border-white/30 py-2 text-sm font-medium text-white transition hover:bg-white/10"
          >
            Sign out
          </button>
        </div>
        </div>
      </aside>

      <main id="main-content" tabIndex={-1} className="min-w-0 flex-1 p-4 sm:p-6 lg:p-8">
        {contractorBlocked ? (
          <p className="text-sm text-slate-500">Redirecting to your contractor portal…</p>
        ) : clientBlocked ? (
          <p className="text-sm text-slate-500">Redirecting to your client portal…</p>
        ) : (
          children
        )}
      </main>
    </div>
  );
}
