-- ============================================================================
-- 0001_rls_hardening.sql — Row Level Security hardening (DRAFT, REVIEW FIRST)
-- ============================================================================
-- WARNINGS:
--  1. REVIEW BEFORE RUNNING. These policies were inferred from
--     types/database.ts + the API routes, NOT from the live database. Column
--     names/types, existing policies, and client-side (browser) query patterns
--     in protected pages were not fully audited. A wrong policy can lock
--     users out of data or break flows that query Supabase directly from the
--     browser (which this app does extensively).
--  2. TEST ON A TEST/STAGING SUPABASE PROJECT FIRST, with real logins for
--     each role (owner/admin/manager/member/client/vendor/auditor/viewer +
--     platform admin), before applying to production.
--  3. SERVICE ROLE BYPASSES RLS. Routes using SUPABASE_SERVICE_ROLE_KEY
--     (signup, invitations preview/accept, forms/submit, seller-lead) are
--     unaffected by these policies; their safety depends entirely on the
--     validation in the route code.
--  4. This script DROPS AND RECREATES only policies named hardening_*; it
--     does NOT drop pre-existing policies with other names. Existing
--     permissive policies (e.g. USING (true)) will still OR with these and
--     can silently defeat them. Inventory current policies first:
--       select schemaname, tablename, policyname, cmd, qual, with_check
--       from pg_policies where schemaname = 'public';
--     and remove/replace anything broader than intended.
--  5. auth.uid() is null for service-role and anon requests.
--  6. Three different platform-admin tables exist (admin_users,
--     platform_admins, app_admins) and different routes check different
--     ones. is_platform_admin() below honours all three; consolidate to one
--     table and tighten this function afterwards.
-- ============================================================================

-- ---------- helper functions (SECURITY DEFINER to avoid RLS recursion) ----------
create or replace function public.current_org_id()
returns uuid language sql stable security definer set search_path = public as $$
  select org_id from public.profiles where id = auth.uid()
$$;

create or replace function public.current_role_name()
returns text language sql stable security definer set search_path = public as $$
  select role from public.profiles where id = auth.uid()
$$;

create or replace function public.is_platform_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and (
    exists (select 1 from public.admin_users    where user_id = auth.uid())
    or exists (select 1 from public.platform_admins where user_id = auth.uid())
    or exists (select 1 from public.app_admins  where user_id = auth.uid())
  )
$$;

create or replace function public.is_org_manager()
returns boolean language sql stable security definer set search_path = public as $$
  select public.current_role_name() in ('owner','admin','manager')
$$;

revoke all on function public.current_org_id(), public.current_role_name(),
  public.is_platform_admin(), public.is_org_manager() from public;
grant execute on function public.current_org_id(), public.current_role_name(),
  public.is_platform_admin(), public.is_org_manager() to authenticated;


-- ---------- enable RLS on every table in types/database.ts ----------
alter table public.admin_users enable row level security;
alter table public.app_admins enable row level security;
alter table public.audit_logs enable row level security;
alter table public.contact_submissions enable row level security;
alter table public.contract_activity enable row level security;
alter table public.contract_completion_documents enable row level security;
alter table public.contract_completion_submissions enable row level security;
alter table public.contract_deliverables enable row level security;
alter table public.contract_expense_submissions enable row level security;
alter table public.contract_milestones enable row level security;
alter table public.contract_opportunities enable row level security;
alter table public.contract_payments enable row level security;
alter table public.contract_updates enable row level security;
alter table public.contract_vendors enable row level security;
alter table public.contracts enable row level security;
alter table public.deals enable row level security;
alter table public.gov_submissions enable row level security;
alter table public.invitations enable row level security;
alter table public.membership_requests enable row level security;
alter table public.organizations enable row level security;
alter table public.orgs enable row level security;
alter table public.platform_admins enable row level security;
alter table public.profiles enable row level security;
alter table public.realestate_submissions enable row level security;
alter table public.reports enable row level security;
alter table public.seller_leads enable row level security;
alter table public.service_request_activity enable row level security;
alter table public.service_request_events enable row level security;
alter table public.service_requests enable row level security;

-- ---------- profiles ----------
-- Read: self, same org, or platform admin. (Directory pages list same-org users.)
-- Write: self or same-org manager; role/org changes are additionally guarded
-- by the trigger below (RLS alone cannot stop self-promotion to 'owner').

drop policy if exists hardening_profiles_select on public.profiles;
create policy hardening_profiles_select on public.profiles for select to authenticated
  using (id = auth.uid() or org_id = public.current_org_id() or public.is_platform_admin());

drop policy if exists hardening_profiles_insert on public.profiles;
create policy hardening_profiles_insert on public.profiles for insert to authenticated
  with check (id = auth.uid() or public.is_platform_admin());

drop policy if exists hardening_profiles_update on public.profiles;
create policy hardening_profiles_update on public.profiles for update to authenticated
  using (id = auth.uid() or (org_id = public.current_org_id() and public.is_org_manager()) or public.is_platform_admin())
  with check (id = auth.uid() or (org_id = public.current_org_id() and public.is_org_manager()) or public.is_platform_admin());

drop policy if exists hardening_profiles_delete on public.profiles;
create policy hardening_profiles_delete on public.profiles for delete to authenticated
  using (public.is_platform_admin());


create or replace function public.prevent_profile_privilege_escalation()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  caller_role text := public.current_role_name();
  caller_org  uuid := public.current_org_id();
begin
  if auth.uid() is null or public.is_platform_admin() then
    return new; -- service role / platform admin
  end if;
  if new.role is distinct from old.role or new.org_id is distinct from old.org_id then
    -- Org manager managing a member of their own org (cannot mint an owner
    -- unless they are one).
    if caller_role in ('owner','admin','manager') and caller_org = old.org_id
       and (new.role <> 'owner' or caller_role = 'owner') then
      return new;
    end if;
    -- Self-service first attach (org creation / joining): only from no org,
    -- and only into a non-privileged role.
    if auth.uid() = old.id and old.org_id is null
       and coalesce(new.role,'viewer') in ('client','viewer','member','vendor') then
      return new;
    end if;
    raise exception 'profile role/org change not permitted';
  end if;
  return new;
end $$;
drop trigger if exists hardening_profiles_privilege_guard on public.profiles;
create trigger hardening_profiles_privilege_guard
  before update on public.profiles
  for each row execute function public.prevent_profile_privilege_escalation();


-- ---------- platform-admin tables: read self/platform, write platform only ----------
drop policy if exists hardening_admin_users_select on public.admin_users;
create policy hardening_admin_users_select on public.admin_users for select to authenticated
  using (user_id = auth.uid() or public.is_platform_admin());

drop policy if exists hardening_admin_users_insert on public.admin_users;
create policy hardening_admin_users_insert on public.admin_users for insert to authenticated
  with check (public.is_platform_admin());

drop policy if exists hardening_admin_users_update on public.admin_users;
create policy hardening_admin_users_update on public.admin_users for update to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

drop policy if exists hardening_admin_users_delete on public.admin_users;
create policy hardening_admin_users_delete on public.admin_users for delete to authenticated
  using (public.is_platform_admin());

drop policy if exists hardening_platform_admins_select on public.platform_admins;
create policy hardening_platform_admins_select on public.platform_admins for select to authenticated
  using (user_id = auth.uid() or public.is_platform_admin());

drop policy if exists hardening_platform_admins_insert on public.platform_admins;
create policy hardening_platform_admins_insert on public.platform_admins for insert to authenticated
  with check (public.is_platform_admin());

drop policy if exists hardening_platform_admins_update on public.platform_admins;
create policy hardening_platform_admins_update on public.platform_admins for update to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

drop policy if exists hardening_platform_admins_delete on public.platform_admins;
create policy hardening_platform_admins_delete on public.platform_admins for delete to authenticated
  using (public.is_platform_admin());

drop policy if exists hardening_app_admins_select on public.app_admins;
create policy hardening_app_admins_select on public.app_admins for select to authenticated
  using (user_id = auth.uid() or public.is_platform_admin());

drop policy if exists hardening_app_admins_insert on public.app_admins;
create policy hardening_app_admins_insert on public.app_admins for insert to authenticated
  with check (public.is_platform_admin());

drop policy if exists hardening_app_admins_update on public.app_admins;
create policy hardening_app_admins_update on public.app_admins for update to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

drop policy if exists hardening_app_admins_delete on public.app_admins;
create policy hardening_app_admins_delete on public.app_admins for delete to authenticated
  using (public.is_platform_admin());


-- ---------- organizations / orgs ----------
-- Authenticated users can list organizations (onboarding/join flow needs it);
-- that exposes org names/contact fields to any signed-in user — restrict the
-- select policy if the directory should be private.

drop policy if exists hardening_organizations_select on public.organizations;
create policy hardening_organizations_select on public.organizations for select to authenticated
  using (true);

drop policy if exists hardening_organizations_insert on public.organizations;
create policy hardening_organizations_insert on public.organizations for insert to authenticated
  with check (created_by = auth.uid() or public.is_platform_admin());

drop policy if exists hardening_organizations_update on public.organizations;
create policy hardening_organizations_update on public.organizations for update to authenticated
  using (created_by = auth.uid() or (id = public.current_org_id() and public.is_org_manager()) or public.is_platform_admin())
  with check (created_by = auth.uid() or (id = public.current_org_id() and public.is_org_manager()) or public.is_platform_admin());

drop policy if exists hardening_organizations_delete on public.organizations;
create policy hardening_organizations_delete on public.organizations for delete to authenticated
  using (public.is_platform_admin());

drop policy if exists hardening_orgs_select on public.orgs;
create policy hardening_orgs_select on public.orgs for select to authenticated
  using (true);

drop policy if exists hardening_orgs_insert on public.orgs;
create policy hardening_orgs_insert on public.orgs for insert to authenticated
  with check (public.is_platform_admin());

drop policy if exists hardening_orgs_update on public.orgs;
create policy hardening_orgs_update on public.orgs for update to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

drop policy if exists hardening_orgs_delete on public.orgs;
create policy hardening_orgs_delete on public.orgs for delete to authenticated
  using (public.is_platform_admin());


-- ---------- invitations: org managers only (token is a bearer secret) ----------
drop policy if exists hardening_invitations_select on public.invitations;
create policy hardening_invitations_select on public.invitations for select to authenticated
  using ((org_id = public.current_org_id() and public.is_org_manager()) or public.is_platform_admin());

drop policy if exists hardening_invitations_insert on public.invitations;
create policy hardening_invitations_insert on public.invitations for insert to authenticated
  with check ((org_id = public.current_org_id() and public.is_org_manager() and invited_by = auth.uid()) or public.is_platform_admin());

drop policy if exists hardening_invitations_update on public.invitations;
create policy hardening_invitations_update on public.invitations for update to authenticated
  using ((org_id = public.current_org_id() and public.is_org_manager()) or public.is_platform_admin())
  with check ((org_id = public.current_org_id() and public.is_org_manager()) or public.is_platform_admin());

drop policy if exists hardening_invitations_delete on public.invitations;
create policy hardening_invitations_delete on public.invitations for delete to authenticated
  using ((org_id = public.current_org_id() and public.is_org_manager()) or public.is_platform_admin());


-- ---------- membership_requests ----------
drop policy if exists hardening_membership_requests_select on public.membership_requests;
create policy hardening_membership_requests_select on public.membership_requests for select to authenticated
  using (user_id = auth.uid() or (org_id = public.current_org_id() and public.is_org_manager()) or public.is_platform_admin());

drop policy if exists hardening_membership_requests_insert on public.membership_requests;
create policy hardening_membership_requests_insert on public.membership_requests for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists hardening_membership_requests_update on public.membership_requests;
create policy hardening_membership_requests_update on public.membership_requests for update to authenticated
  using ((org_id = public.current_org_id() and public.is_org_manager()) or public.is_platform_admin())
  with check ((org_id = public.current_org_id() and public.is_org_manager()) or public.is_platform_admin());

drop policy if exists hardening_membership_requests_delete on public.membership_requests;
create policy hardening_membership_requests_delete on public.membership_requests for delete to authenticated
  using (user_id = auth.uid() or (org_id = public.current_org_id() and public.is_org_manager()) or public.is_platform_admin());


-- ---------- audit_logs: append-only for self, read managers/platform ----------
drop policy if exists hardening_audit_logs_select on public.audit_logs;
create policy hardening_audit_logs_select on public.audit_logs for select to authenticated
  using ((org_id = public.current_org_id() and public.is_org_manager()) or public.is_platform_admin());

drop policy if exists hardening_audit_logs_insert on public.audit_logs;
create policy hardening_audit_logs_insert on public.audit_logs for insert to authenticated
  with check (user_id = auth.uid());


-- ---------- contracts ----------
drop policy if exists hardening_contracts_select on public.contracts;
create policy hardening_contracts_select on public.contracts for select to authenticated
  using (org_id = public.current_org_id() or vendor_id = auth.uid() or client_id = auth.uid() or owner_id = auth.uid() or public.is_platform_admin());

drop policy if exists hardening_contracts_insert on public.contracts;
create policy hardening_contracts_insert on public.contracts for insert to authenticated
  with check ((org_id = public.current_org_id() and public.is_org_manager()) or public.is_platform_admin());

drop policy if exists hardening_contracts_update on public.contracts;
create policy hardening_contracts_update on public.contracts for update to authenticated
  using ((org_id = public.current_org_id() and public.current_role_name() in ('owner','admin','manager','member')) or vendor_id = auth.uid() or public.is_platform_admin())
  with check ((org_id = public.current_org_id() and public.current_role_name() in ('owner','admin','manager','member')) or vendor_id = auth.uid() or public.is_platform_admin());

drop policy if exists hardening_contracts_delete on public.contracts;
create policy hardening_contracts_delete on public.contracts for delete to authenticated
  using ((org_id = public.current_org_id() and public.current_role_name() in ('owner','admin')) or public.is_platform_admin());


-- ---------- contract child tables (via parent contract) ----------
drop policy if exists hardening_contract_activity_select on public.contract_activity;
create policy hardening_contract_activity_select on public.contract_activity for select to authenticated
  using (exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin())));

drop policy if exists hardening_contract_activity_insert on public.contract_activity;
create policy hardening_contract_activity_insert on public.contract_activity for insert to authenticated
  with check (exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin())));

drop policy if exists hardening_contract_activity_update on public.contract_activity;
create policy hardening_contract_activity_update on public.contract_activity for update to authenticated
  using (exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin())))
  with check (exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin())));

drop policy if exists hardening_contract_activity_delete on public.contract_activity;
create policy hardening_contract_activity_delete on public.contract_activity for delete to authenticated
  using ((exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin()))) and (public.is_org_manager() or public.is_platform_admin()));

drop policy if exists hardening_contract_completion_documents_select on public.contract_completion_documents;
create policy hardening_contract_completion_documents_select on public.contract_completion_documents for select to authenticated
  using (exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin())));

drop policy if exists hardening_contract_completion_documents_insert on public.contract_completion_documents;
create policy hardening_contract_completion_documents_insert on public.contract_completion_documents for insert to authenticated
  with check (exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin())));

drop policy if exists hardening_contract_completion_documents_update on public.contract_completion_documents;
create policy hardening_contract_completion_documents_update on public.contract_completion_documents for update to authenticated
  using (exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin())))
  with check (exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin())));

drop policy if exists hardening_contract_completion_documents_delete on public.contract_completion_documents;
create policy hardening_contract_completion_documents_delete on public.contract_completion_documents for delete to authenticated
  using ((exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin()))) and (public.is_org_manager() or public.is_platform_admin()));

drop policy if exists hardening_contract_completion_submissions_select on public.contract_completion_submissions;
create policy hardening_contract_completion_submissions_select on public.contract_completion_submissions for select to authenticated
  using (exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin())));

drop policy if exists hardening_contract_completion_submissions_insert on public.contract_completion_submissions;
create policy hardening_contract_completion_submissions_insert on public.contract_completion_submissions for insert to authenticated
  with check (exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin())));

drop policy if exists hardening_contract_completion_submissions_update on public.contract_completion_submissions;
create policy hardening_contract_completion_submissions_update on public.contract_completion_submissions for update to authenticated
  using (exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin())))
  with check (exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin())));

drop policy if exists hardening_contract_completion_submissions_delete on public.contract_completion_submissions;
create policy hardening_contract_completion_submissions_delete on public.contract_completion_submissions for delete to authenticated
  using ((exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin()))) and (public.is_org_manager() or public.is_platform_admin()));

drop policy if exists hardening_contract_deliverables_select on public.contract_deliverables;
create policy hardening_contract_deliverables_select on public.contract_deliverables for select to authenticated
  using (exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin())));

drop policy if exists hardening_contract_deliverables_insert on public.contract_deliverables;
create policy hardening_contract_deliverables_insert on public.contract_deliverables for insert to authenticated
  with check (exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin())));

drop policy if exists hardening_contract_deliverables_update on public.contract_deliverables;
create policy hardening_contract_deliverables_update on public.contract_deliverables for update to authenticated
  using (exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin())))
  with check (exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin())));

drop policy if exists hardening_contract_deliverables_delete on public.contract_deliverables;
create policy hardening_contract_deliverables_delete on public.contract_deliverables for delete to authenticated
  using ((exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin()))) and (public.is_org_manager() or public.is_platform_admin()));

drop policy if exists hardening_contract_expense_submissions_select on public.contract_expense_submissions;
create policy hardening_contract_expense_submissions_select on public.contract_expense_submissions for select to authenticated
  using (exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin())));

drop policy if exists hardening_contract_expense_submissions_insert on public.contract_expense_submissions;
create policy hardening_contract_expense_submissions_insert on public.contract_expense_submissions for insert to authenticated
  with check (exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin())));

drop policy if exists hardening_contract_expense_submissions_update on public.contract_expense_submissions;
create policy hardening_contract_expense_submissions_update on public.contract_expense_submissions for update to authenticated
  using (exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin())))
  with check (exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin())));

drop policy if exists hardening_contract_expense_submissions_delete on public.contract_expense_submissions;
create policy hardening_contract_expense_submissions_delete on public.contract_expense_submissions for delete to authenticated
  using ((exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin()))) and (public.is_org_manager() or public.is_platform_admin()));

drop policy if exists hardening_contract_vendors_select on public.contract_vendors;
create policy hardening_contract_vendors_select on public.contract_vendors for select to authenticated
  using (exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin())));

drop policy if exists hardening_contract_vendors_insert on public.contract_vendors;
create policy hardening_contract_vendors_insert on public.contract_vendors for insert to authenticated
  with check (exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin())));

drop policy if exists hardening_contract_vendors_update on public.contract_vendors;
create policy hardening_contract_vendors_update on public.contract_vendors for update to authenticated
  using (exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin())))
  with check (exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin())));

drop policy if exists hardening_contract_vendors_delete on public.contract_vendors;
create policy hardening_contract_vendors_delete on public.contract_vendors for delete to authenticated
  using ((exists (select 1 from public.contracts c where c.id = contract_id
    and (c.org_id = public.current_org_id() or c.vendor_id = auth.uid()
         or c.client_id = auth.uid() or public.is_platform_admin()))) and (public.is_org_manager() or public.is_platform_admin()));


-- ---------- contract_payments: money — managers + the vendor only ----------
drop policy if exists hardening_contract_payments_select on public.contract_payments;
create policy hardening_contract_payments_select on public.contract_payments for select to authenticated
  using (vendor_id = auth.uid() or public.is_platform_admin() or exists (select 1 from public.contracts c
    where c.id = contract_id and c.org_id = public.current_org_id() and public.is_org_manager()));

drop policy if exists hardening_contract_payments_insert on public.contract_payments;
create policy hardening_contract_payments_insert on public.contract_payments for insert to authenticated
  with check (public.is_platform_admin() or exists (select 1 from public.contracts c where c.id = contract_id and c.org_id = public.current_org_id() and public.is_org_manager()));

drop policy if exists hardening_contract_payments_update on public.contract_payments;
create policy hardening_contract_payments_update on public.contract_payments for update to authenticated
  using (vendor_id = auth.uid() or public.is_platform_admin() or exists (select 1 from public.contracts c
    where c.id = contract_id and c.org_id = public.current_org_id() and public.is_org_manager()))
  with check (vendor_id = auth.uid() or public.is_platform_admin() or exists (select 1 from public.contracts c
    where c.id = contract_id and c.org_id = public.current_org_id() and public.is_org_manager()));

drop policy if exists hardening_contract_payments_delete on public.contract_payments;
create policy hardening_contract_payments_delete on public.contract_payments for delete to authenticated
  using (public.is_platform_admin());


-- ---------- service_requests + children ----------
drop policy if exists hardening_service_requests_select on public.service_requests;
create policy hardening_service_requests_select on public.service_requests for select to authenticated
  using (org_id = public.current_org_id() or submitted_by = auth.uid() or user_id = auth.uid() or client_id = auth.uid() or public.is_platform_admin());

drop policy if exists hardening_service_requests_insert on public.service_requests;
create policy hardening_service_requests_insert on public.service_requests for insert to authenticated
  with check ((org_id = public.current_org_id() and submitted_by = auth.uid()) or public.is_platform_admin());

drop policy if exists hardening_service_requests_update on public.service_requests;
create policy hardening_service_requests_update on public.service_requests for update to authenticated
  using ((org_id = public.current_org_id() and public.is_org_manager()) or submitted_by = auth.uid() or public.is_platform_admin())
  with check ((org_id = public.current_org_id() and public.is_org_manager()) or submitted_by = auth.uid() or public.is_platform_admin());

drop policy if exists hardening_service_requests_delete on public.service_requests;
create policy hardening_service_requests_delete on public.service_requests for delete to authenticated
  using ((org_id = public.current_org_id() and public.current_role_name() in ('owner','admin')) or public.is_platform_admin());

drop policy if exists hardening_service_request_activity_select on public.service_request_activity;
create policy hardening_service_request_activity_select on public.service_request_activity for select to authenticated
  using (exists (select 1 from public.service_requests r where r.id = request_id
    and (r.org_id = public.current_org_id() or r.submitted_by = auth.uid()
         or public.is_platform_admin())));

drop policy if exists hardening_service_request_activity_insert on public.service_request_activity;
create policy hardening_service_request_activity_insert on public.service_request_activity for insert to authenticated
  with check (exists (select 1 from public.service_requests r where r.id = request_id
    and (r.org_id = public.current_org_id() or r.submitted_by = auth.uid()
         or public.is_platform_admin())));

drop policy if exists hardening_service_request_activity_update on public.service_request_activity;
create policy hardening_service_request_activity_update on public.service_request_activity for update to authenticated
  using (exists (select 1 from public.service_requests r where r.id = request_id
    and (r.org_id = public.current_org_id() or r.submitted_by = auth.uid()
         or public.is_platform_admin())))
  with check (exists (select 1 from public.service_requests r where r.id = request_id
    and (r.org_id = public.current_org_id() or r.submitted_by = auth.uid()
         or public.is_platform_admin())));

drop policy if exists hardening_service_request_activity_delete on public.service_request_activity;
create policy hardening_service_request_activity_delete on public.service_request_activity for delete to authenticated
  using ((exists (select 1 from public.service_requests r where r.id = request_id
    and (r.org_id = public.current_org_id() or r.submitted_by = auth.uid()
         or public.is_platform_admin()))) and (public.is_org_manager() or public.is_platform_admin()));

drop policy if exists hardening_service_request_events_select on public.service_request_events;
create policy hardening_service_request_events_select on public.service_request_events for select to authenticated
  using (exists (select 1 from public.service_requests r where r.id = request_id
    and (r.org_id = public.current_org_id() or r.submitted_by = auth.uid()
         or public.is_platform_admin())));

drop policy if exists hardening_service_request_events_insert on public.service_request_events;
create policy hardening_service_request_events_insert on public.service_request_events for insert to authenticated
  with check (exists (select 1 from public.service_requests r where r.id = request_id
    and (r.org_id = public.current_org_id() or r.submitted_by = auth.uid()
         or public.is_platform_admin())));

drop policy if exists hardening_service_request_events_update on public.service_request_events;
create policy hardening_service_request_events_update on public.service_request_events for update to authenticated
  using (exists (select 1 from public.service_requests r where r.id = request_id
    and (r.org_id = public.current_org_id() or r.submitted_by = auth.uid()
         or public.is_platform_admin())))
  with check (exists (select 1 from public.service_requests r where r.id = request_id
    and (r.org_id = public.current_org_id() or r.submitted_by = auth.uid()
         or public.is_platform_admin())));

drop policy if exists hardening_service_request_events_delete on public.service_request_events;
create policy hardening_service_request_events_delete on public.service_request_events for delete to authenticated
  using ((exists (select 1 from public.service_requests r where r.id = request_id
    and (r.org_id = public.current_org_id() or r.submitted_by = auth.uid()
         or public.is_platform_admin()))) and (public.is_org_manager() or public.is_platform_admin()));

drop policy if exists hardening_contract_milestones_select on public.contract_milestones;
create policy hardening_contract_milestones_select on public.contract_milestones for select to authenticated
  using (exists (select 1 from public.service_requests r where r.id = request_id
    and (r.org_id = public.current_org_id() or r.submitted_by = auth.uid()
         or public.is_platform_admin())));

drop policy if exists hardening_contract_milestones_insert on public.contract_milestones;
create policy hardening_contract_milestones_insert on public.contract_milestones for insert to authenticated
  with check (exists (select 1 from public.service_requests r where r.id = request_id
    and (r.org_id = public.current_org_id() or r.submitted_by = auth.uid()
         or public.is_platform_admin())));

drop policy if exists hardening_contract_milestones_update on public.contract_milestones;
create policy hardening_contract_milestones_update on public.contract_milestones for update to authenticated
  using (exists (select 1 from public.service_requests r where r.id = request_id
    and (r.org_id = public.current_org_id() or r.submitted_by = auth.uid()
         or public.is_platform_admin())))
  with check (exists (select 1 from public.service_requests r where r.id = request_id
    and (r.org_id = public.current_org_id() or r.submitted_by = auth.uid()
         or public.is_platform_admin())));

drop policy if exists hardening_contract_milestones_delete on public.contract_milestones;
create policy hardening_contract_milestones_delete on public.contract_milestones for delete to authenticated
  using ((exists (select 1 from public.service_requests r where r.id = request_id
    and (r.org_id = public.current_org_id() or r.submitted_by = auth.uid()
         or public.is_platform_admin()))) and (public.is_org_manager() or public.is_platform_admin()));

drop policy if exists hardening_contract_updates_select on public.contract_updates;
create policy hardening_contract_updates_select on public.contract_updates for select to authenticated
  using (exists (select 1 from public.service_requests r where r.id = request_id
    and (r.org_id = public.current_org_id() or r.submitted_by = auth.uid()
         or public.is_platform_admin())));

drop policy if exists hardening_contract_updates_insert on public.contract_updates;
create policy hardening_contract_updates_insert on public.contract_updates for insert to authenticated
  with check (exists (select 1 from public.service_requests r where r.id = request_id
    and (r.org_id = public.current_org_id() or r.submitted_by = auth.uid()
         or public.is_platform_admin())));

drop policy if exists hardening_contract_updates_update on public.contract_updates;
create policy hardening_contract_updates_update on public.contract_updates for update to authenticated
  using (exists (select 1 from public.service_requests r where r.id = request_id
    and (r.org_id = public.current_org_id() or r.submitted_by = auth.uid()
         or public.is_platform_admin())))
  with check (exists (select 1 from public.service_requests r where r.id = request_id
    and (r.org_id = public.current_org_id() or r.submitted_by = auth.uid()
         or public.is_platform_admin())));

drop policy if exists hardening_contract_updates_delete on public.contract_updates;
create policy hardening_contract_updates_delete on public.contract_updates for delete to authenticated
  using ((exists (select 1 from public.service_requests r where r.id = request_id
    and (r.org_id = public.current_org_id() or r.submitted_by = auth.uid()
         or public.is_platform_admin()))) and (public.is_org_manager() or public.is_platform_admin()));


-- ---------- reports: owner/admin/manager/auditor of the org (matches API) ----------
drop policy if exists hardening_reports_select on public.reports;
create policy hardening_reports_select on public.reports for select to authenticated
  using ((org_id = public.current_org_id() and public.current_role_name() in ('owner','admin','manager','auditor')) or public.is_platform_admin());

drop policy if exists hardening_reports_insert on public.reports;
create policy hardening_reports_insert on public.reports for insert to authenticated
  with check ((org_id = public.current_org_id() and public.current_role_name() in ('owner','admin','manager','auditor') and generated_by = auth.uid()) or public.is_platform_admin());

drop policy if exists hardening_reports_update on public.reports;
create policy hardening_reports_update on public.reports for update to authenticated
  using ((org_id = public.current_org_id() and public.current_role_name() in ('owner','admin','manager')) or public.is_platform_admin())
  with check ((org_id = public.current_org_id() and public.current_role_name() in ('owner','admin','manager')) or public.is_platform_admin());

drop policy if exists hardening_reports_delete on public.reports;
create policy hardening_reports_delete on public.reports for delete to authenticated
  using ((org_id = public.current_org_id() and public.current_role_name() in ('owner','admin')) or public.is_platform_admin());


-- ---------- personal tables ----------
drop policy if exists hardening_contract_opportunities_select on public.contract_opportunities;
create policy hardening_contract_opportunities_select on public.contract_opportunities for select to authenticated
  using (user_id = auth.uid() or public.is_platform_admin());

drop policy if exists hardening_contract_opportunities_insert on public.contract_opportunities;
create policy hardening_contract_opportunities_insert on public.contract_opportunities for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists hardening_contract_opportunities_update on public.contract_opportunities;
create policy hardening_contract_opportunities_update on public.contract_opportunities for update to authenticated
  using (user_id = auth.uid() or public.is_platform_admin())
  with check (user_id = auth.uid() or public.is_platform_admin());

drop policy if exists hardening_contract_opportunities_delete on public.contract_opportunities;
create policy hardening_contract_opportunities_delete on public.contract_opportunities for delete to authenticated
  using (user_id = auth.uid() or public.is_platform_admin());

drop policy if exists hardening_deals_select on public.deals;
create policy hardening_deals_select on public.deals for select to authenticated
  using (user_id = auth.uid() or public.is_platform_admin());

drop policy if exists hardening_deals_insert on public.deals;
create policy hardening_deals_insert on public.deals for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists hardening_deals_update on public.deals;
create policy hardening_deals_update on public.deals for update to authenticated
  using (user_id = auth.uid() or public.is_platform_admin())
  with check (user_id = auth.uid() or public.is_platform_admin());

drop policy if exists hardening_deals_delete on public.deals;
create policy hardening_deals_delete on public.deals for delete to authenticated
  using (user_id = auth.uid() or public.is_platform_admin());


-- ---------- public-form submissions / leads ----------
-- No anon or authenticated access at all: inserts happen via service role in
-- the API routes. Only platform admins can read/manage them through the API.
-- If org admins (not platform admins) need these in the UI, add a scoped
-- select policy deliberately — these rows contain submitter PII.

drop policy if exists hardening_contact_submissions_select on public.contact_submissions;
create policy hardening_contact_submissions_select on public.contact_submissions for select to authenticated
  using (public.is_platform_admin());

drop policy if exists hardening_contact_submissions_update on public.contact_submissions;
create policy hardening_contact_submissions_update on public.contact_submissions for update to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

drop policy if exists hardening_contact_submissions_delete on public.contact_submissions;
create policy hardening_contact_submissions_delete on public.contact_submissions for delete to authenticated
  using (public.is_platform_admin());

drop policy if exists hardening_gov_submissions_select on public.gov_submissions;
create policy hardening_gov_submissions_select on public.gov_submissions for select to authenticated
  using (public.is_platform_admin());

drop policy if exists hardening_gov_submissions_update on public.gov_submissions;
create policy hardening_gov_submissions_update on public.gov_submissions for update to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

drop policy if exists hardening_gov_submissions_delete on public.gov_submissions;
create policy hardening_gov_submissions_delete on public.gov_submissions for delete to authenticated
  using (public.is_platform_admin());

drop policy if exists hardening_realestate_submissions_select on public.realestate_submissions;
create policy hardening_realestate_submissions_select on public.realestate_submissions for select to authenticated
  using (public.is_platform_admin());

drop policy if exists hardening_realestate_submissions_update on public.realestate_submissions;
create policy hardening_realestate_submissions_update on public.realestate_submissions for update to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

drop policy if exists hardening_realestate_submissions_delete on public.realestate_submissions;
create policy hardening_realestate_submissions_delete on public.realestate_submissions for delete to authenticated
  using (public.is_platform_admin());

drop policy if exists hardening_seller_leads_select on public.seller_leads;
create policy hardening_seller_leads_select on public.seller_leads for select to authenticated
  using (public.is_platform_admin());

drop policy if exists hardening_seller_leads_update on public.seller_leads;
create policy hardening_seller_leads_update on public.seller_leads for update to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

drop policy if exists hardening_seller_leads_delete on public.seller_leads;
create policy hardening_seller_leads_delete on public.seller_leads for delete to authenticated
  using (public.is_platform_admin());


-- ============================================================================
-- POST-RUN CHECKS (run manually):
--  1. select tablename, rowsecurity from pg_tables where schemaname='public';
--  2. select * from pg_policies where schemaname='public' order by tablename;
--     -- look for leftover permissive policies not named hardening_*
--  3. Log in as each role and exercise: dashboard, contracts list/detail,
--     vendor contracts/payments, reports + download, invitations, members,
--     onboarding (org list + membership request), public forms, seller lead.
--  4. Storage buckets (e.g. 'contracts') have separate policies in
--     storage.objects — NOT covered here; audit them too.
-- ============================================================================
