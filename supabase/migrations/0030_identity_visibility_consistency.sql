-- ============================================================================
-- 0030_identity_visibility_consistency.sql — identity / org / roles /
-- visibility consistency audit (contractor/employee/client/admin/manager).
-- Idempotent: safe to re-run. Run in ivibez-test first, then production.
-- Also appended to 0001_full_schema.sql so a fresh database gets it in
-- one run. Run AFTER 0029 (views below are the 0029 bodies + own-id
-- unmasking; column order unchanged).
--
-- Rules enforced (standing product rules):
--   admin = all; manager = assigned only (unassigned queues admin-only);
--   employee (member) = no dollar values, no headcount, no other PII;
--   contractor/client = own records only, by own id regardless of the
--   profile role a dual-identity account happens to carry.
--
-- Fixes:
--  1. Profile self-attach hole: an org-less user could UPDATE their own
--     profile to role='member' + any org_id via PostgREST, bypassing
--     invitation/membership approval. Self role changes now require
--     org_id null (owner-of-own-new-org exception kept). Profile email
--     must match the auth email (email-match policies/claim lookups
--     were spoofable by editing profiles.email). Self-INSERT of a
--     profile row is pinned to id=auth.uid(), low role, no org, auth
--     email (was: any role/org/email).
--  2. Stale permissive policies (permissive policies OR together):
--     visibility_contractor_documents_* (0016) survived 0021's
--     admin+own rewrite, so a manager-creator kept W-9/insurance file
--     access incl. delete. visibility_contract_milestones_* (0016)
--     survived 0025's contract-progress policies.
--  3. Manager org-wide -> admin-only for unassigned queues:
--     audit_logs (manager -> owner/admin/auditor own org; auditor had
--     nav but no RLS), invitations select (manager saw invitee
--     emails/roles), membership_requests select/update/delete,
--     contractor_applications select/update (applicant own kept).
--     Kept manager exceptions (documented in 0016): inbox triage,
--     timesheet/expense approval.
--  4. organizations select was using(true): any signed-in client/
--     vendor/member could list every org with contact/address fields.
--     Now platform, own org, or org-less caller (onboarding discovery
--     for membership requests).
--  5. profiles_directory: same-org listing for ANY role let client/
--     vendor/auditor/viewer enumerate staff names/roles/avatars and
--     infer headcount. Now staff roles (owner/admin/manager/member)
--     same-org + platform + self.
--  6. Own-id access regardless of profile role (dual identity / claimed
--     records on a signup-default vendor account):
--     contracts select/update (vendor_id/client_id/linked contractor),
--     can_access_contract[_values] (+ linked contractor_id),
--     invoices select + can_access_invoice (client_profile_id),
--     service_requests select (member own-submitted was excluded),
--     *_visible amount/form masking unmasked for the record's own
--     client/vendor/submitter even when role='member'.
--  7. Employees self-insert: member/manager enabling their own employee
--     profile failed RLS (insert was admin-only) while the UI offered
--     it. Now allowed only profile_id=auth.uid(), org=current org,
--     employee role matching the profile role mapping.
-- ============================================================================

-- 1. Profile privilege guard: close self-attach + email spoof ----------
create or replace function public.prevent_profile_privilege_escalation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  caller_role text    := public.current_role_name();
  caller_org  uuid    := public.current_org_id();
  caller_rank integer := public.profile_role_rank(caller_role);
  old_rank    integer := public.profile_role_rank(old.role);
  new_rank    integer := public.profile_role_rank(new.role);
  auth_email  text;
begin
  if auth.uid() is null or public.is_platform_admin() then
    return new; -- service role / SQL editor / platform admin
  end if;

  -- Email is an identity key (claim-by-email, invitee/applicant
  -- email-match policies): a non-platform caller may only set it to
  -- their verified auth email.
  if new.email is distinct from old.email then
    select u.email into auth_email from auth.users u where u.id = new.id;
    if auth_email is null
       or lower(coalesce(new.email, '')) <> lower(auth_email) then
      raise exception 'profile email must match the account email'
        using errcode = '42501';
    end if;
  end if;

  if new.role is not distinct from old.role
     and new.org_id is not distinct from old.org_id then
    return new; -- not a privilege change
  end if;

  if auth.uid() = old.id and old.org_id is null then
    -- Low-role self change ONLY while staying org-less. Attaching to
    -- an org (any role, incl. member/client/vendor) goes through
    -- invitation acceptance or membership approval (service role).
    if new.org_id is null
       and coalesce(new.role, 'viewer') in ('client','viewer','vendor') then
      return new;
    end if;
    if new.role = 'owner'
       and exists (select 1 from public.organizations o
                   where o.id = new.org_id and o.created_by = auth.uid()) then
      return new;
    end if;
  end if;

  if auth.uid() = old.id then
    raise exception 'profile role/org change not permitted'
      using errcode = '42501';
  end if;

  if caller_rank < 60 or caller_org is null then
    raise exception 'profile role/org change not permitted'
      using errcode = '42501';
  end if;

  if old_rank >= caller_rank or new_rank >= caller_rank then
    raise exception 'profile role/org change not permitted'
      using errcode = '42501';
  end if;

  if new.org_id is not null then
    if new.org_id is distinct from caller_org
       or (old.org_id is not null and old.org_id is distinct from caller_org) then
      raise exception 'profile role/org change not permitted'
        using errcode = '42501';
    end if;
  else
    if old.org_id is distinct from caller_org or new_rank > 20 then
      raise exception 'profile role/org change not permitted'
        using errcode = '42501';
    end if;
  end if;

  return new;
end $$;

-- Self-insert pin (settings/profile creates the row when missing).
create or replace function public.profiles_insert_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  auth_email text;
begin
  if auth.uid() is null or public.is_platform_admin() then
    return new;
  end if;
  select u.email into auth_email from auth.users u where u.id = auth.uid();
  if new.id is distinct from auth.uid()
     or new.org_id is not null
     or coalesce(new.role, 'viewer') not in ('client','viewer','vendor')
     or (auth_email is not null and new.email is not null
         and lower(new.email) <> lower(auth_email)) then
    raise exception 'profile insert not permitted' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.profiles_insert_guard() from public;
drop trigger if exists trg_profiles_insert_guard on public.profiles;
create trigger trg_profiles_insert_guard
  before insert on public.profiles
  for each row execute function public.profiles_insert_guard();

-- 2. Drop stale permissive policies -------------------------------------
drop policy if exists visibility_contractor_documents_select on public.contractor_documents;
drop policy if exists visibility_contractor_documents_insert on public.contractor_documents;
drop policy if exists visibility_contractor_documents_update on public.contractor_documents;
drop policy if exists visibility_contractor_documents_delete on public.contractor_documents;
drop policy if exists visibility_contract_milestones_select on public.contract_milestones;
drop policy if exists visibility_contract_milestones_insert on public.contract_milestones;
drop policy if exists visibility_contract_milestones_update on public.contract_milestones;
drop policy if exists visibility_contract_milestones_delete on public.contract_milestones;

-- 3. Unassigned queues: manager -> owner/admin (+auditor for audit) -----
drop policy if exists hardening_audit_logs_select on public.audit_logs;
create policy hardening_audit_logs_select on public.audit_logs
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id()
             and (public.is_org_admin()
                  or public.current_role_name() = 'auditor')));

drop policy if exists hardening_invitations_select on public.invitations;
create policy hardening_invitations_select on public.invitations
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()));
-- invitations_select_invitee (own email) is unchanged.

drop policy if exists hardening_membership_requests_select on public.membership_requests;
create policy hardening_membership_requests_select on public.membership_requests
  for select to authenticated
  using (user_id = auth.uid()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or public.is_platform_admin());
drop policy if exists hardening_membership_requests_update on public.membership_requests;
create policy hardening_membership_requests_update on public.membership_requests
  for update to authenticated
  using ((org_id = public.current_org_id() and public.is_org_admin())
         or public.is_platform_admin())
  with check ((org_id = public.current_org_id() and public.is_org_admin())
              or public.is_platform_admin());
drop policy if exists hardening_membership_requests_delete on public.membership_requests;
create policy hardening_membership_requests_delete on public.membership_requests
  for delete to authenticated
  using (user_id = auth.uid()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or public.is_platform_admin());

drop policy if exists contractor_applications_select on public.contractor_applications;
create policy contractor_applications_select on public.contractor_applications
  for select to authenticated
  using (public.is_platform_admin()
         or profile_id = auth.uid()
         or (org_id = public.current_org_id() and public.is_org_admin()));
drop policy if exists contractor_applications_update on public.contractor_applications;
create policy contractor_applications_update on public.contractor_applications
  for update to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()))
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin()));

-- 4. Organizations: no more using(true) ----------------------------------
drop policy if exists hardening_organizations_select on public.organizations;
create policy hardening_organizations_select on public.organizations
  for select to authenticated
  using (public.is_platform_admin()
         or id = public.current_org_id()
         or public.current_org_id() is null);

-- 5. profiles_directory: staff-only same-org listing ---------------------
create or replace view public.profiles_directory as
select
  p.id,
  p.org_id,
  p.full_name,
  p.first_name,
  p.last_name,
  p.role,
  p.avatar_url
from public.profiles p
where public.is_platform_admin()
   or p.id = auth.uid()
   or (public.current_org_id() is not null
       and p.org_id = public.current_org_id()
       and public.current_role_name() in ('owner','admin','manager','member'));
revoke all on public.profiles_directory from public, anon;
grant select on public.profiles_directory to authenticated, service_role;

-- 6. Own-id access regardless of profile role ----------------------------
create or replace function public.can_access_contract(p_contract_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_contract_id is not null and exists (
    select 1 from public.contracts c
    where c.id = p_contract_id
      and (public.is_platform_admin()
           or (c.org_id = public.current_org_id() and public.is_org_admin())
           or (c.org_id = public.current_org_id()
               and public.current_role_name() in ('manager','member')
               and c.owner_id = auth.uid())
           or c.vendor_id = auth.uid()
           or c.client_id = auth.uid()
           or public.is_contract_contractor(c.id)))
$$;

create or replace function public.can_access_contract_values(p_contract_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_contract_id is not null and exists (
    select 1 from public.contracts c
    where c.id = p_contract_id
      and (public.is_platform_admin()
           or (c.org_id = public.current_org_id() and public.is_org_admin())
           or (c.org_id = public.current_org_id()
               and public.current_role_name() = 'manager'
               and c.owner_id = auth.uid())
           or c.vendor_id = auth.uid()
           or c.client_id = auth.uid()
           or public.is_contract_contractor(c.id)))
$$;

create or replace function public.can_access_invoice(p_invoice_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_invoice_id is not null and exists (
    select 1 from public.invoices i
    where i.id = p_invoice_id
      and (public.is_platform_admin()
           or (i.org_id = public.current_org_id() and public.is_org_admin())
           or (i.org_id = public.current_org_id()
               and public.current_role_name() = 'manager'
               and i.assigned_to = auth.uid())
           or i.client_profile_id = auth.uid()))
$$;

revoke all on function public.can_access_contract(uuid),
  public.can_access_contract_values(uuid),
  public.can_access_invoice(uuid) from public;
grant execute on function public.can_access_contract(uuid),
  public.can_access_contract_values(uuid),
  public.can_access_invoice(uuid) to authenticated, service_role;

drop policy if exists visibility_contracts_select on public.contracts;
create policy visibility_contracts_select on public.contracts
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager' and owner_id = auth.uid())))
         or vendor_id = auth.uid()
         or client_id = auth.uid()
         or public.is_contract_contractor(id));

drop policy if exists visibility_contracts_update on public.contracts;
create policy visibility_contracts_update on public.contracts
  for update to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() in ('manager','member') and owner_id = auth.uid())))
         or vendor_id = auth.uid()
         or public.is_contract_contractor(id))
  with check (public.is_platform_admin()
         or (org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() in ('manager','member') and owner_id = auth.uid())))
         or vendor_id = auth.uid()
         or public.is_contract_contractor(id));

drop policy if exists invoices_select on public.invoices;
create policy invoices_select on public.invoices
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or (org_id = public.current_org_id()
             and public.current_role_name() = 'manager'
             and assigned_to = auth.uid())
         or client_profile_id = auth.uid());

drop policy if exists visibility_service_requests_select on public.service_requests;
create policy visibility_service_requests_select on public.service_requests
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager' and assigned_to = auth.uid())))
         or submitted_by = auth.uid()
         or user_id = auth.uid()
         or client_id = auth.uid());

-- *_visible views: 0029 bodies + own-id unmasking (column order same).
create or replace view public.proposals_visible as
select
  p.id,
  p.org_id,
  p.title,
  p.solicitation_number,
  p.agency,
  p.naics,
  p.due_at,
  p.questions_deadline,
  p.status,
  case when public.is_platform_admin()
         or public.current_role_name() in ('owner','admin','manager')
         or p.client_profile_id = auth.uid()
       then p.estimated_value end as estimated_value,
  case when public.is_platform_admin()
         or public.current_role_name() in ('owner','admin','manager')
         or p.client_profile_id = auth.uid()
       then p.awarded_value end as awarded_value,
  p.owner_id,
  p.submitted_at,
  p.decision_at,
  case when public.current_role_name() = 'client'
         and not public.is_platform_admin()
       then null else p.notes end as notes,
  p.source_url,
  p.created_by,
  p.created_at,
  p.updated_at,
  case when public.current_role_name() = 'member'
         and not public.is_platform_admin()
       then null else p.client_email end as client_email,
  p.client_name,
  p.client_profile_id,
  p.client_approval_status,
  p.client_approved_at,
  p.client_approval_note,
  p.crm_contact_id,
  p.service_request_id
from public.proposals p
where public.is_platform_admin()
   or (p.org_id = public.current_org_id()
       and (public.is_org_admin()
            or (public.current_role_name() in ('manager','member')
                and p.owner_id = auth.uid())))
   or p.client_profile_id = auth.uid()
   or (p.client_email is not null
       and lower(p.client_email) = lower(coalesce(
         (select email from public.profiles where id = auth.uid()), '')));

create or replace view public.contracts_visible as
select
  c.id,
  c.org_id,
  c.owner_id,
  c.vendor_id,
  c.client_id,
  c.service_request_id,
  c.source_request_id,
  c.source_type,
  c.contract_number,
  c.tracking_id,
  c.title,
  c.description,
  c.contract_description,
  c.gov_type,
  c.status,
  c.admin_status,
  c.completion_status,
  c.progress_percentage,
  case when public.is_platform_admin()
         or public.current_role_name()
              in ('owner','admin','manager','vendor','client')
         or c.client_id = auth.uid()
         or c.vendor_id = auth.uid()
         or exists (select 1 from public.contractors ct2
                    where ct2.id = c.contractor_id
                      and ct2.profile_id = auth.uid())
       then c.final_amount end as final_amount,
  c.payment_status,
  c.approved_for_payment,
  c.deliverables_submitted,
  c.period_of_performance,
  c.period_start,
  c.period_end,
  c.submitted_at,
  c.awarded_at,
  c.awarded_by,
  c.approved_by,
  c.admin_reviewed_at,
  c.admin_reviewed_by,
  c.reviewed_at,
  c.owner_approved_at,
  c.owner_approved_by,
  c.paid_at,
  c.paid_by,
  c.last_updated,
  c.created_at,
  c.updated_at,
  c.entity_type,
  c.entity_name,
  c.location,
  c.payment_terms,
  c.source_crm_contact_id,
  c.source_proposal_id,
  c.contractor_id,
  case when public.current_role_name() = 'member'
         and not public.is_platform_admin()
       then null else c.client_email end as client_email,
  c.client_approval_status,
  c.client_approved_at,
  c.client_approval_note,
  c.crm_contact_id
from public.contracts c
where public.is_platform_admin()
   or (c.org_id = public.current_org_id() and public.is_org_admin())
   or (c.org_id = public.current_org_id()
       and public.current_role_name() in ('manager','member')
       and c.owner_id = auth.uid())
   or c.vendor_id = auth.uid()
   or c.client_id = auth.uid()
   or exists (select 1 from public.contractors ct
              where ct.id = c.contractor_id
                and ct.profile_id = auth.uid());

create or replace view public.service_requests_visible as
select
  r.id,
  r.org_id,
  r.assigned_to,
  r.submitted_by,
  r.user_id,
  r.client_id,
  r.requester_email,
  r.title,
  r.description,
  r.gov_type,
  r.gov_entity_type,
  r.gov_entity_name,
  r.solicitation_number,
  r.status,
  r.admin_status,
  r.awarded,
  r.tracking_id,
  case when public.current_role_name() = 'member'
         and not public.is_platform_admin()
         and r.submitted_by is distinct from auth.uid()
         and r.user_id is distinct from auth.uid()
         and r.client_id is distinct from auth.uid()
       then '{}'::jsonb else r.form_data end as form_data,
  r.created_at,
  r.updated_at,
  case when public.current_role_name() = 'member'
         and not public.is_platform_admin()
         and r.submitted_by is distinct from auth.uid()
         and r.user_id is distinct from auth.uid()
         and r.client_id is distinct from auth.uid()
       then null else r.budget_amount end as budget_amount,
  r.crm_contact_id
from public.service_requests r
where public.is_platform_admin()
   or (r.org_id = public.current_org_id() and public.is_org_admin())
   or (r.org_id = public.current_org_id()
       and public.current_role_name() in ('manager','member')
       and r.assigned_to = auth.uid())
   or r.submitted_by = auth.uid()
   or r.user_id = auth.uid()
   or r.client_id = auth.uid();

revoke all on public.proposals_visible, public.contracts_visible,
  public.service_requests_visible from public, anon;
grant select, insert, update, delete on public.proposals_visible,
  public.contracts_visible, public.service_requests_visible
  to authenticated, service_role;

-- 7. Employee self-insert (own row, own org, role mirrors profile) ------
drop policy if exists visibility_employees_insert on public.employees;
create policy visibility_employees_insert on public.employees
  for insert to authenticated
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin())
              or (profile_id = auth.uid()
                  and org_id = public.current_org_id()
                  and ((public.current_role_name() = 'member' and role = 'employee')
                       or (public.current_role_name() = 'manager' and role = 'manager')
                       or (public.current_role_name() in ('owner','admin') and role = 'admin'))));

-- Verify (read-only; check output after running in ivibez-test):
--   select tablename, count(*) from pg_policies
--    where schemaname = 'public'
--      and tablename in ('contractor_documents','contract_milestones')
--    group by tablename;  -- expect 4 and 4
--   -- As a member JWT: select count(*) from profiles_directory
--   --   where org_id = current_org_id();  -- staff names only, no $ anywhere
--   -- As a vendor JWT with a claimed invoice: select id from invoices;
--   --   -- own invoice visible even though role = 'vendor'
--   -- As an org-less JWT: update profiles set role='member',
--   --   org_id = '<org>' where id = auth.uid();  -- must raise 42501
