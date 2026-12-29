-- ============================================================================
-- 0016_visibility_roles.sql
-- Role-based visibility: assigned-work-only for managers, no dollar values
-- and no other-employee PII for employees (role = 'member').
-- Idempotent: safe to re-run. Run in ivibez-test first, then production.
--
-- INSTALL ORDER: run AFTER 0015_security_hardening.sql (this file relies on
-- its is_platform_admin()/is_org_manager()/is_org_admin() definitions, its
-- profiles rank-guard trigger, which is left untouched, and its removal of
-- anon INSERT on the public-form tables, which is NOT re-added here).
-- Deploy the app code that reads the *_visible views for member/manager
-- screens together with this migration: the moment it runs, member direct
-- SELECT on crm_contacts / proposals / contracts / service_requests returns
-- zero rows, and manager direct SELECT returns only assigned rows.
-- Member writes go through the *_visible views (section 7 INSTEAD OF
-- triggers): Postgres applies the SELECT policy to UPDATE/DELETE target
-- rows, so a member updating a base table by id would match zero rows and
-- INSERT ... RETURNING could not return their row. The view triggers
-- re-check authorization, preserve masked values the member cannot see,
-- and return the masked row, so .from('contracts_visible').update(...)
-- .eq('id', id).select() works for member. Admin/manager/vendor/client
-- may write base tables or views interchangeably.
--
-- ROLE MATRIX (profiles.role; platform admin = is_platform_admin()):
--   owner/admin/platform : everything in the org, all values, all PII.
--   manager              : ONLY rows assigned to them (owner_id on
--                          crm_contacts/proposals/contracts, assigned_to on
--                          service_requests/seller_leads, assigned_to or
--                          created_by on crm_tasks). Values ARE visible on
--                          assigned rows. No other-employee PII/pay:
--                          employees/employee_pay/employee_payments and
--                          other profiles are closed (profiles_directory
--                          gives name/role/avatar only). Exceptions, kept
--                          for operations: org-wide timesheet + expense
--                          approval, and org inbox triage.
--   member (employee)    : NO dollar values anywhere (masked to NULL in
--                          the views; base tables deny SELECT), no employee
--                          count/roster, no other-employee PII. Only own
--                          profile/timesheet/expenses/payments, assigned
--                          tasks, and assigned CRM/proposals/contracts/
--                          service_requests WITHOUT values, via the views.
--   client/vendor        : own-portal access preserved (own contracts,
--                          own service requests, own contractor record,
--                          vendor completion flow incl. contract files).
--   auditor/viewer       : no org-wide values or PII. Auditor keeps only
--                          reports they generated themselves; viewer gets
--                          own profile + profiles_directory + own submitted
--                          service requests, nothing else.
--
-- READ PATH CONTRACT FOR APP CODE (views; write path in section 7):
--   public.crm_contacts_visible      all crm_contacts columns;
--                                    estimated_value NULL unless
--                                    owner/admin/manager/platform.
--   public.proposals_visible         all proposals columns;
--                                    estimated_value + awarded_value masked
--                                    the same way.
--   public.contracts_visible         all contracts columns; final_amount
--                                    NULL for member/auditor/viewer
--                                    (vendor/client still see their own).
--   public.service_requests_visible  all service_requests columns incl.
--                                    assigned_to; form_data = '{}' for
--                                    member (budget data lives there).
--   public.seller_leads_visible      all seller_leads columns incl.
--                                    assigned_to; money columns masked for
--                                    member, who in fact gets no rows.
--   public.profiles_directory        id, org_id, full_name, first_name,
--                                    last_name, role, avatar_url for
--                                    same-org users + platform. No
--                                    email/phone/address, ever.
-- The four work views (crm/proposals/contracts/service_requests) are also
-- the member WRITE path via INSTEAD OF triggers (section 7); masked value
-- columns sent back by a member are ignored, never wiped.
-- Views are deliberately NOT security_invoker: the view owner reads the
-- base table and the WHERE clause in each view is the authorization
-- (role + org + assignment checked against auth.uid()). Do not add
-- security_invoker, and do not widen a view WHERE without re-checking the
-- matrix above. anon has no grant on any view.
--
-- ASSIGNMENT CAVEATS:
--   * Existing rows with owner_id / assigned_to NULL (or org_id NULL on
--     crm_contacts/proposals/contracts/service_requests) are visible to
--     owner/admin/platform ONLY until an admin assigns them (set owner_id
--     or assigned_to, and org_id where missing). Managers see no work
--     until it is assigned to them; that is the point of this migration,
--     but assign the backlog before managers complain the app is empty.
--   * seller_leads has NO org_id column (checked in 0001): owner/admin of
--     ANY org can see all seller leads, managers only assigned ones. Add
--     org_id + backfill in a later migration if a second org ever uses
--     seller leads.
--   * Manager profile updates of other users are removed: membership
--     approval / role changes by a manager must go through an admin or a
--     service-role route (the 0015 rank guard still applies on top).
--   * proposal_files stays owner/admin-only (0014), so a manager assigned
--     a proposal still cannot open its files. deals / contract_opportunities
--     stay user_id = auth.uid() or platform (own rows only, unchanged).
--   * service_role bypasses RLS as before; service-role API routes must
--     keep doing their own authorization.
-- ============================================================================


-- ============================================================================
-- 1. Assignment columns + indexes
-- ============================================================================
-- service_requests and seller_leads had no assignee column. profiles.id is
-- the assignee identity everywhere else (owner_id / assigned_to).

alter table public.service_requests
  add column if not exists assigned_to uuid
    references public.profiles(id) on delete set null;
alter table public.seller_leads
  add column if not exists assigned_to uuid
    references public.profiles(id) on delete set null;
-- profiles_directory needs avatar_url; added in 0006, re-asserted so this
-- file also works on a database that skipped it.
alter table public.profiles
  add column if not exists avatar_url text;

create index if not exists idx_service_requests_assigned_to
  on public.service_requests(assigned_to);
create index if not exists idx_seller_leads_assigned_to
  on public.seller_leads(assigned_to);
create index if not exists idx_crm_contacts_owner_id
  on public.crm_contacts(owner_id);
create index if not exists idx_proposals_owner_id
  on public.proposals(owner_id);
create index if not exists idx_contracts_owner_id
  on public.contracts(owner_id);
create index if not exists idx_contracts_vendor_id
  on public.contracts(vendor_id);
create index if not exists idx_contracts_client_id
  on public.contracts(client_id);
create index if not exists idx_crm_tasks_assigned_to
  on public.crm_tasks(assigned_to);
create index if not exists idx_crm_tasks_created_by
  on public.crm_tasks(created_by);
create index if not exists idx_reports_generated_by
  on public.reports(generated_by);
create index if not exists idx_reports_client_id
  on public.reports(client_id);


-- ============================================================================
-- 2. Parent-visibility helpers (SECURITY DEFINER)
-- ============================================================================
-- Sub-table policies must NOT test the parent with a plain EXISTS subquery:
-- that subquery is itself filtered by the parent table's RLS, and a member
-- has no direct SELECT on contracts/crm_contacts at all, so their assigned
-- work's sub-rows would vanish. These helpers run as the owner (bypassing
-- parent RLS) and the explicit role/org/assignment logic inside IS the
-- authorization. Keep them in sync with the view WHERE clauses below.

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
           or c.client_id = auth.uid()))
$$;

-- Same, but member excluded: for rows carrying dollar amounts
-- (contract_payments, contract_expense_submissions). Vendor/client keep
-- their own amounts; manager only on contracts assigned to them.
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
           or c.client_id = auth.uid()))
$$;

-- Owner/admin of the contract's org, manager it is assigned to, or platform.
-- For writing contract_payments (vendor/client may read theirs, not write).
create or replace function public.can_manage_contract(p_contract_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_contract_id is not null and exists (
    select 1 from public.contracts c
    where c.id = p_contract_id
      and (public.is_platform_admin()
           or (c.org_id = public.current_org_id()
               and (public.is_org_admin()
                    or (public.current_role_name() = 'manager'
                        and c.owner_id = auth.uid())))))
$$;

create or replace function public.can_admin_contract(p_contract_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_contract_id is not null and exists (
    select 1 from public.contracts c
    where c.id = p_contract_id
      and (public.is_platform_admin()
           or (c.org_id = public.current_org_id() and public.is_org_admin())))
$$;

create or replace function public.can_access_service_request(p_request_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_request_id is not null and exists (
    select 1 from public.service_requests r
    where r.id = p_request_id
      and (public.is_platform_admin()
           or (r.org_id = public.current_org_id() and public.is_org_admin())
           or (r.org_id = public.current_org_id()
               and public.current_role_name() in ('manager','member')
               and r.assigned_to = auth.uid())
           or r.submitted_by = auth.uid()
           or r.user_id = auth.uid()
           or r.client_id = auth.uid()))
$$;

create or replace function public.can_admin_service_request(p_request_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_request_id is not null and exists (
    select 1 from public.service_requests r
    where r.id = p_request_id
      and (public.is_platform_admin()
           or (r.org_id = public.current_org_id() and public.is_org_admin())))
$$;

create or replace function public.can_access_crm_contact(p_contact_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_contact_id is not null and exists (
    select 1 from public.crm_contacts c
    where c.id = p_contact_id
      and (public.is_platform_admin()
           or (c.org_id = public.current_org_id() and public.is_org_admin())
           or (c.org_id = public.current_org_id()
               and public.current_role_name() in ('manager','member')
               and c.owner_id = auth.uid())))
$$;

-- Contractors are vendors, not employees, but their roster rows carry PII:
-- admin org-wide, manager only contractors they created, contractor own row.
create or replace function public.can_access_contractor(p_contractor_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_contractor_id is not null and exists (
    select 1 from public.contractors c
    where c.id = p_contractor_id
      and (public.is_platform_admin()
           or (c.org_id = public.current_org_id() and public.is_org_admin())
           or (c.org_id = public.current_org_id()
               and public.current_role_name() = 'manager'
               and c.created_by = auth.uid())
           or c.profile_id = auth.uid()))
$$;

create or replace function public.is_own_employee(p_employee_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_employee_id is not null and exists (
    select 1 from public.employees e
    where e.id = p_employee_id and e.profile_id = auth.uid())
$$;

revoke all on function
  public.can_access_contract(uuid),
  public.can_access_contract_values(uuid),
  public.can_manage_contract(uuid),
  public.can_admin_contract(uuid),
  public.can_access_service_request(uuid),
  public.can_admin_service_request(uuid),
  public.can_access_crm_contact(uuid),
  public.can_access_contractor(uuid),
  public.is_own_employee(uuid)
  from public;
grant execute on function
  public.can_access_contract(uuid),
  public.can_access_contract_values(uuid),
  public.can_manage_contract(uuid),
  public.can_admin_contract(uuid),
  public.can_access_service_request(uuid),
  public.can_admin_service_request(uuid),
  public.can_access_crm_contact(uuid),
  public.can_access_contractor(uuid),
  public.is_own_employee(uuid)
  to authenticated, service_role;


-- ============================================================================
-- 3. Masked views: the member/manager read path
-- ============================================================================
-- No security_invoker (see header): owner reads base, WHERE authorizes.
-- Columns listed explicitly; value columns are CASE-masked. The four work
-- views get INSTEAD OF write triggers in section 7.

create or replace view public.crm_contacts_visible as
select
  c.id,
  c.org_id,
  c.kind,
  c.name,
  c.company,
  c.email,
  c.phone,
  c.source,
  c.status,
  c.service_interest,
  case when public.is_platform_admin()
         or public.current_role_name() in ('owner','admin','manager')
       then c.estimated_value end as estimated_value,
  c.owner_id,
  c.next_follow_up,
  c.last_contact_at,
  c.converted_at,
  c.created_by,
  c.created_at,
  c.updated_at
from public.crm_contacts c
where public.is_platform_admin()
   or (c.org_id = public.current_org_id()
       and (public.is_org_admin()
            or (public.current_role_name() in ('manager','member')
                and c.owner_id = auth.uid())));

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
       then p.estimated_value end as estimated_value,
  case when public.is_platform_admin()
         or public.current_role_name() in ('owner','admin','manager')
       then p.awarded_value end as awarded_value,
  p.owner_id,
  p.submitted_at,
  p.decision_at,
  p.notes,
  p.source_url,
  p.created_by,
  p.created_at,
  p.updated_at
from public.proposals p
where public.is_platform_admin()
   or (p.org_id = public.current_org_id()
       and (public.is_org_admin()
            or (public.current_role_name() in ('manager','member')
                and p.owner_id = auth.uid())));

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
  c.updated_at
from public.contracts c
where public.is_platform_admin()
   or (c.org_id = public.current_org_id() and public.is_org_admin())
   or (c.org_id = public.current_org_id()
       and public.current_role_name() in ('manager','member')
       and c.owner_id = auth.uid())
   or c.vendor_id = auth.uid()
   or c.client_id = auth.uid();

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
       then '{}'::jsonb else r.form_data end as form_data,
  r.created_at,
  r.updated_at
from public.service_requests r
where public.is_platform_admin()
   or (r.org_id = public.current_org_id() and public.is_org_admin())
   or (r.org_id = public.current_org_id()
       and public.current_role_name() in ('manager','member')
       and r.assigned_to = auth.uid())
   or r.submitted_by = auth.uid()
   or r.user_id = auth.uid()
   or r.client_id = auth.uid();

-- No org_id on seller_leads (see header caveat): owner/admin see all,
-- manager only assigned, member/auditor/viewer/client/vendor none.
create or replace view public.seller_leads_visible as
select
  s.id,
  s.assigned_to,
  s.first_name,
  s.last_name,
  s.email,
  s.cell_phone,
  s.work_phone,
  s.property_address,
  s.city,
  s.state,
  s.zip,
  s.bedrooms,
  s.bathrooms,
  s.property_sqft,
  s.lot_sqft,
  s.foundation,
  s.mechanical,
  s.structural,
  s.motivation,
  s.sell_timeline,
  s.lead_source,
  s.lead_score,
  s.deal_notes,
  s.property_api_source,
  s.property_api_payload,
  case when public.current_role_name() = 'member'
         and not public.is_platform_admin()
       then null else s.asking_price end as asking_price,
  case when public.current_role_name() = 'member'
         and not public.is_platform_admin()
       then null else s.estimated_arv end as estimated_arv,
  case when public.current_role_name() = 'member'
         and not public.is_platform_admin()
       then null else s.estimated_profit end as estimated_profit,
  case when public.current_role_name() = 'member'
         and not public.is_platform_admin()
       then null else s.estimated_repairs end as estimated_repairs,
  case when public.current_role_name() = 'member'
         and not public.is_platform_admin()
       then null else s.insurance_amount end as insurance_amount,
  case when public.current_role_name() = 'member'
         and not public.is_platform_admin()
       then null else s.mortgage_payment end as mortgage_payment,
  case when public.current_role_name() = 'member'
         and not public.is_platform_admin()
       then null else s.suggested_offer end as suggested_offer,
  case when public.current_role_name() = 'member'
         and not public.is_platform_admin()
       then null else s.tax_amount end as tax_amount,
  s.created_at
from public.seller_leads s
where public.is_platform_admin()
   or public.current_role_name() in ('owner','admin')
   or (public.current_role_name() = 'manager'
       and s.assigned_to = auth.uid());

-- Name/role/avatar only, for assignee pickers and "who is this" labels.
-- Same-org authenticated users (any role) + platform + self. This is the
-- ONLY way manager/member see other people; profiles base table is
-- self/admin/platform (section 5).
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
       and p.org_id = public.current_org_id());

revoke all on public.crm_contacts_visible, public.proposals_visible,
              public.contracts_visible, public.service_requests_visible,
              public.seller_leads_visible, public.profiles_directory
  from public, anon;
grant select on public.crm_contacts_visible, public.proposals_visible,
                public.contracts_visible, public.service_requests_visible,
                public.seller_leads_visible, public.profiles_directory
  to authenticated, service_role;


-- ============================================================================
-- 4. Value / assignment guard triggers
-- ============================================================================
-- RLS WITH CHECK can pin the NEW row (owner_id = auth.uid()) but cannot
-- compare OLD vs NEW, so it cannot stop a member who was assigned a row
-- with a value already on it from editing that value blind, nor a vendor
-- from rewriting owner_id/vendor_id/org_id on their own contract. These
-- BEFORE UPDATE triggers close that. Skipped for service role / SQL editor
-- (auth.uid() null), platform admin, and org owner/admin (they assign work
-- and set values). The 0015 profiles rank guard is separate and untouched.

create or replace function public.visibility_guard_crm_contacts()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or public.is_platform_admin()
     or public.current_role_name() in ('owner','admin') then
    return new;
  end if;
  if new.owner_id is distinct from old.owner_id
     or new.org_id is distinct from old.org_id then
    raise exception 'only an owner/admin can reassign this contact'
      using errcode = '42501';
  end if;
  if public.current_role_name() = 'member'
     and new.estimated_value is distinct from old.estimated_value then
    raise exception 'employees cannot change estimated_value'
      using errcode = '42501';
  end if;
  return new;
end $$;

create or replace function public.visibility_guard_proposals()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or public.is_platform_admin()
     or public.current_role_name() in ('owner','admin') then
    return new;
  end if;
  if new.owner_id is distinct from old.owner_id
     or new.org_id is distinct from old.org_id then
    raise exception 'only an owner/admin can reassign this proposal'
      using errcode = '42501';
  end if;
  if public.current_role_name() = 'member'
     and (new.estimated_value is distinct from old.estimated_value
          or new.awarded_value is distinct from old.awarded_value) then
    raise exception 'employees cannot change proposal values'
      using errcode = '42501';
  end if;
  return new;
end $$;

create or replace function public.visibility_guard_contracts()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or public.is_platform_admin()
     or public.current_role_name() in ('owner','admin') then
    return new;
  end if;
  if new.owner_id is distinct from old.owner_id
     or new.vendor_id is distinct from old.vendor_id
     or new.client_id is distinct from old.client_id
     or new.org_id is distinct from old.org_id then
    raise exception 'only an owner/admin can change contract assignment'
      using errcode = '42501';
  end if;
  if public.current_role_name() = 'member'
     and new.final_amount is distinct from old.final_amount then
    raise exception 'employees cannot change final_amount'
      using errcode = '42501';
  end if;
  return new;
end $$;

create or replace function public.visibility_guard_service_requests()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or public.is_platform_admin()
     or public.current_role_name() in ('owner','admin') then
    return new;
  end if;
  if new.assigned_to is distinct from old.assigned_to
     or new.org_id is distinct from old.org_id
     or new.submitted_by is distinct from old.submitted_by
     or new.user_id is distinct from old.user_id
     or new.client_id is distinct from old.client_id then
    raise exception 'only an owner/admin can change request assignment'
      using errcode = '42501';
  end if;
  -- form_data carries budget/value answers; member works the request
  -- without seeing or editing them.
  if public.current_role_name() = 'member'
     and new.form_data is distinct from old.form_data then
    raise exception 'employees cannot change form_data'
      using errcode = '42501';
  end if;
  return new;
end $$;

create or replace function public.visibility_guard_seller_leads()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or public.is_platform_admin()
     or public.current_role_name() in ('owner','admin') then
    return new;
  end if;
  if new.assigned_to is distinct from old.assigned_to then
    raise exception 'only an owner/admin can reassign this seller lead'
      using errcode = '42501';
  end if;
  if public.current_role_name() = 'member'
     and (new.asking_price is distinct from old.asking_price
          or new.estimated_arv is distinct from old.estimated_arv
          or new.estimated_profit is distinct from old.estimated_profit
          or new.estimated_repairs is distinct from old.estimated_repairs
          or new.insurance_amount is distinct from old.insurance_amount
          or new.mortgage_payment is distinct from old.mortgage_payment
          or new.suggested_offer is distinct from old.suggested_offer
          or new.tax_amount is distinct from old.tax_amount) then
    raise exception 'employees cannot change seller lead values'
      using errcode = '42501';
  end if;
  return new;
end $$;

revoke all on function
  public.visibility_guard_crm_contacts(),
  public.visibility_guard_proposals(),
  public.visibility_guard_contracts(),
  public.visibility_guard_service_requests(),
  public.visibility_guard_seller_leads()
  from public;

drop trigger if exists trg_visibility_guard_crm_contacts
  on public.crm_contacts;
create trigger trg_visibility_guard_crm_contacts
  before update on public.crm_contacts
  for each row execute function public.visibility_guard_crm_contacts();

drop trigger if exists trg_visibility_guard_proposals
  on public.proposals;
create trigger trg_visibility_guard_proposals
  before update on public.proposals
  for each row execute function public.visibility_guard_proposals();

drop trigger if exists trg_visibility_guard_contracts
  on public.contracts;
create trigger trg_visibility_guard_contracts
  before update on public.contracts
  for each row execute function public.visibility_guard_contracts();

drop trigger if exists trg_visibility_guard_service_requests
  on public.service_requests;
create trigger trg_visibility_guard_service_requests
  before update on public.service_requests
  for each row execute function public.visibility_guard_service_requests();

drop trigger if exists trg_visibility_guard_seller_leads
  on public.seller_leads;
create trigger trg_visibility_guard_seller_leads
  before update on public.seller_leads
  for each row execute function public.visibility_guard_seller_leads();

-- ============================================================================
-- 5. Base-table RLS
-- ============================================================================
-- Every pre-0016 policy name on these tables is dropped by name first
-- (permissive policies are OR-ed, so one survivor would reopen the
-- table). If a live database has extra dashboard-created policies, the
-- audit query at the end of this file lists them; drop anything broader.
-- service_role bypasses RLS and is unaffected throughout.

alter table public.crm_contacts enable row level security;
alter table public.proposals enable row level security;
alter table public.contracts enable row level security;
alter table public.service_requests enable row level security;
alter table public.seller_leads enable row level security;
alter table public.profiles enable row level security;
alter table public.employees enable row level security;
alter table public.employee_pay enable row level security;
alter table public.employee_payments enable row level security;
alter table public.timesheets enable row level security;
alter table public.expenses enable row level security;
alter table public.reports enable row level security;
alter table public.crm_notes enable row level security;
alter table public.crm_tasks enable row level security;
alter table public.inbox_messages enable row level security;
alter table public.contractor_assignments enable row level security;
alter table public.contractors enable row level security;
alter table public.contractor_documents enable row level security;
alter table public.deals enable row level security;
alter table public.contract_activity enable row level security;
alter table public.contract_completion_documents enable row level security;
alter table public.contract_completion_submissions enable row level security;
alter table public.contract_deliverables enable row level security;
alter table public.contract_expense_submissions enable row level security;
alter table public.contract_milestones enable row level security;
alter table public.contract_payments enable row level security;
alter table public.contract_updates enable row level security;
alter table public.contract_vendors enable row level security;
alter table public.service_request_activity enable row level security;
alter table public.service_request_events enable row level security;

revoke all on public.crm_contacts, public.proposals, public.contracts, public.service_requests, public.seller_leads, public.profiles, public.employees, public.employee_pay, public.employee_payments, public.timesheets, public.expenses, public.reports, public.crm_notes, public.crm_tasks, public.inbox_messages, public.contractor_assignments, public.contractors, public.contractor_documents, public.deals, public.contract_activity, public.contract_completion_documents, public.contract_completion_submissions, public.contract_deliverables, public.contract_expense_submissions, public.contract_milestones, public.contract_payments, public.contract_updates, public.contract_vendors, public.service_request_activity, public.service_request_events
  from anon;

-- crm_contacts: admin org-wide; manager assigned only; member NO direct select (masked view), may create own value-less rows and update assigned rows; delete admin only.
drop policy if exists crm_contacts_select on public.crm_contacts;
drop policy if exists crm_contacts_insert on public.crm_contacts;
drop policy if exists crm_contacts_update on public.crm_contacts;
drop policy if exists crm_contacts_delete on public.crm_contacts;
drop policy if exists visibility_crm_contacts_select on public.crm_contacts;
drop policy if exists visibility_crm_contacts_insert on public.crm_contacts;
drop policy if exists visibility_crm_contacts_update on public.crm_contacts;
drop policy if exists visibility_crm_contacts_delete on public.crm_contacts;
create policy visibility_crm_contacts_select on public.crm_contacts
  for select to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() = 'manager' and owner_id = auth.uid()))));
create policy visibility_crm_contacts_insert on public.crm_contacts
  for insert to authenticated
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() = 'manager' and owner_id = auth.uid()) or (public.current_role_name() = 'member' and owner_id = auth.uid() and estimated_value is null))));
create policy visibility_crm_contacts_update on public.crm_contacts
  for update to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() in ('manager','member') and owner_id = auth.uid()))))
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() in ('manager','member') and owner_id = auth.uid()))));
create policy visibility_crm_contacts_delete on public.crm_contacts
  for delete to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_admin()));

-- proposals: admin org-wide; manager assigned only; member NO direct select (masked view), may create own value-less rows and update assigned rows; delete admin only.
drop policy if exists proposals_select on public.proposals;
drop policy if exists proposals_insert on public.proposals;
drop policy if exists proposals_update on public.proposals;
drop policy if exists proposals_delete on public.proposals;
drop policy if exists visibility_proposals_select on public.proposals;
drop policy if exists visibility_proposals_insert on public.proposals;
drop policy if exists visibility_proposals_update on public.proposals;
drop policy if exists visibility_proposals_delete on public.proposals;
create policy visibility_proposals_select on public.proposals
  for select to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() = 'manager' and owner_id = auth.uid()))));
create policy visibility_proposals_insert on public.proposals
  for insert to authenticated
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() = 'manager' and owner_id = auth.uid()) or (public.current_role_name() = 'member' and owner_id = auth.uid() and estimated_value is null and awarded_value is null))));
create policy visibility_proposals_update on public.proposals
  for update to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() in ('manager','member') and owner_id = auth.uid()))))
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() in ('manager','member') and owner_id = auth.uid()))));
create policy visibility_proposals_delete on public.proposals
  for delete to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_admin()));

-- contracts: admin org-wide; manager assigned only; member NO direct select (masked view) but may update assigned contracts (progress); vendor/client own portal rows; delete admin only.
drop policy if exists hardening_contracts_select on public.contracts;
drop policy if exists hardening_contracts_insert on public.contracts;
drop policy if exists hardening_contracts_update on public.contracts;
drop policy if exists hardening_contracts_delete on public.contracts;
drop policy if exists visibility_contracts_select on public.contracts;
drop policy if exists visibility_contracts_insert on public.contracts;
drop policy if exists visibility_contracts_update on public.contracts;
drop policy if exists visibility_contracts_delete on public.contracts;
create policy visibility_contracts_select on public.contracts
  for select to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() = 'manager' and owner_id = auth.uid()))) or (public.current_role_name() in ('vendor','client') and (vendor_id = auth.uid() or client_id = auth.uid())));
create policy visibility_contracts_insert on public.contracts
  for insert to authenticated
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() = 'manager' and owner_id = auth.uid()))));
create policy visibility_contracts_update on public.contracts
  for update to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() in ('manager','member') and owner_id = auth.uid()))) or (public.current_role_name() = 'vendor' and vendor_id = auth.uid()))
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() in ('manager','member') and owner_id = auth.uid()))) or (public.current_role_name() = 'vendor' and vendor_id = auth.uid()));
create policy visibility_contracts_delete on public.contracts
  for delete to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_admin()));

-- service_requests: admin org-wide; manager assigned only; member NO direct select (form_data values; masked view) but may update assigned requests; submitter/client own rows; delete admin only. No anon insert (0015: public form is service-role).
drop policy if exists hardening_service_requests_select on public.service_requests;
drop policy if exists hardening_service_requests_insert on public.service_requests;
drop policy if exists hardening_service_requests_update on public.service_requests;
drop policy if exists hardening_service_requests_delete on public.service_requests;
drop policy if exists service_requests_insert_anon on public.service_requests;
drop policy if exists public_service_requests_insert_anon on public.service_requests;
drop policy if exists hardening_service_requests_insert_anon on public.service_requests;
drop policy if exists visibility_service_requests_select on public.service_requests;
drop policy if exists visibility_service_requests_insert on public.service_requests;
drop policy if exists visibility_service_requests_update on public.service_requests;
drop policy if exists visibility_service_requests_delete on public.service_requests;
create policy visibility_service_requests_select on public.service_requests
  for select to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() = 'manager' and assigned_to = auth.uid()))) or (public.current_role_name() is distinct from 'member' and (submitted_by = auth.uid() or user_id = auth.uid() or client_id = auth.uid())));
create policy visibility_service_requests_insert on public.service_requests
  for insert to authenticated
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() = 'manager' and assigned_to = auth.uid()))) or (submitted_by = auth.uid() and assigned_to is null and (org_id is null or org_id = public.current_org_id())));
create policy visibility_service_requests_update on public.service_requests
  for update to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() in ('manager','member') and assigned_to = auth.uid()))) or (submitted_by = auth.uid() or user_id = auth.uid() or client_id = auth.uid()))
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() in ('manager','member') and assigned_to = auth.uid()))) or (submitted_by = auth.uid() or user_id = auth.uid() or client_id = auth.uid()));
create policy visibility_service_requests_delete on public.service_requests
  for delete to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_admin()));

-- seller_leads: no org_id column: owner/admin all, manager assigned only, member none. No anon insert (0015: intake is service-role).
drop policy if exists hardening_seller_leads_select on public.seller_leads;
drop policy if exists hardening_seller_leads_insert on public.seller_leads;
drop policy if exists hardening_seller_leads_update on public.seller_leads;
drop policy if exists hardening_seller_leads_delete on public.seller_leads;
drop policy if exists public_seller_leads_insert_anon on public.seller_leads;
drop policy if exists visibility_seller_leads_select on public.seller_leads;
drop policy if exists visibility_seller_leads_insert on public.seller_leads;
drop policy if exists visibility_seller_leads_update on public.seller_leads;
drop policy if exists visibility_seller_leads_delete on public.seller_leads;
create policy visibility_seller_leads_select on public.seller_leads
  for select to authenticated
  using (public.is_platform_admin() or public.current_role_name() in ('owner','admin') or (public.current_role_name() = 'manager' and assigned_to = auth.uid()));
create policy visibility_seller_leads_insert on public.seller_leads
  for insert to authenticated
  with check (public.is_platform_admin() or public.current_role_name() in ('owner','admin') or (public.current_role_name() = 'manager' and assigned_to = auth.uid()));
create policy visibility_seller_leads_update on public.seller_leads
  for update to authenticated
  using (public.is_platform_admin() or public.current_role_name() in ('owner','admin') or (public.current_role_name() = 'manager' and assigned_to = auth.uid()))
  with check (public.is_platform_admin() or public.current_role_name() in ('owner','admin') or (public.current_role_name() = 'manager' and assigned_to = auth.uid()));
create policy visibility_seller_leads_delete on public.seller_leads
  for delete to authenticated
  using (public.is_platform_admin() or public.current_role_name() in ('owner','admin'));

-- profiles: self, platform, or owner/admin of the same org. Manager/member see other people only via profiles_directory; manager updating other profiles is removed (0015 rank guard still applies).
drop policy if exists hardening_profiles_select on public.profiles;
drop policy if exists hardening_profiles_insert on public.profiles;
drop policy if exists hardening_profiles_update on public.profiles;
drop policy if exists hardening_profiles_delete on public.profiles;
drop policy if exists visibility_profiles_select on public.profiles;
drop policy if exists visibility_profiles_insert on public.profiles;
drop policy if exists visibility_profiles_update on public.profiles;
drop policy if exists visibility_profiles_delete on public.profiles;
create policy visibility_profiles_select on public.profiles
  for select to authenticated
  using (id = auth.uid() or public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_admin()));
create policy visibility_profiles_insert on public.profiles
  for insert to authenticated
  with check (id = auth.uid() or public.is_platform_admin());
create policy visibility_profiles_update on public.profiles
  for update to authenticated
  using (id = auth.uid() or public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_admin()))
  with check (id = auth.uid() or public.is_platform_admin() or (public.is_org_admin() and (org_id = public.current_org_id() or org_id is null)));
create policy visibility_profiles_delete on public.profiles
  for delete to authenticated
  using (public.is_platform_admin());

-- employees: self (profile_id) or owner/admin org or platform. Manager roster/PII access removed; writes admin only.
drop policy if exists employees_select on public.employees;
drop policy if exists employees_insert on public.employees;
drop policy if exists employees_update on public.employees;
drop policy if exists employees_delete on public.employees;
drop policy if exists visibility_employees_select on public.employees;
drop policy if exists visibility_employees_insert on public.employees;
drop policy if exists visibility_employees_update on public.employees;
drop policy if exists visibility_employees_delete on public.employees;
create policy visibility_employees_select on public.employees
  for select to authenticated
  using (public.is_platform_admin() or profile_id = auth.uid() or (org_id = public.current_org_id() and public.is_org_admin()));
create policy visibility_employees_insert on public.employees
  for insert to authenticated
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_admin()));
create policy visibility_employees_update on public.employees
  for update to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_admin()))
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_admin()));
create policy visibility_employees_delete on public.employees
  for delete to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_admin()));

-- employee_pay: pay rates: owner/admin org or platform only, re-asserted. Not even the employee themselves.
drop policy if exists employee_pay_select on public.employee_pay;
drop policy if exists employee_pay_insert on public.employee_pay;
drop policy if exists employee_pay_update on public.employee_pay;
drop policy if exists employee_pay_delete on public.employee_pay;
drop policy if exists visibility_employee_pay_select on public.employee_pay;
drop policy if exists visibility_employee_pay_insert on public.employee_pay;
drop policy if exists visibility_employee_pay_update on public.employee_pay;
drop policy if exists visibility_employee_pay_delete on public.employee_pay;
create policy visibility_employee_pay_select on public.employee_pay
  for select to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_admin()));
create policy visibility_employee_pay_insert on public.employee_pay
  for insert to authenticated
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_admin()));
create policy visibility_employee_pay_update on public.employee_pay
  for update to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_admin()))
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_admin()));
create policy visibility_employee_pay_delete on public.employee_pay
  for delete to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_admin()));

-- employee_payments: owner/admin org, platform, or the employee themselves. Manager: none. Writes admin only.
drop policy if exists employee_payments_select on public.employee_payments;
drop policy if exists employee_payments_insert on public.employee_payments;
drop policy if exists employee_payments_update on public.employee_payments;
drop policy if exists employee_payments_delete on public.employee_payments;
drop policy if exists visibility_employee_payments_select on public.employee_payments;
drop policy if exists visibility_employee_payments_insert on public.employee_payments;
drop policy if exists visibility_employee_payments_update on public.employee_payments;
drop policy if exists visibility_employee_payments_delete on public.employee_payments;
create policy visibility_employee_payments_select on public.employee_payments
  for select to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_admin()) or public.is_own_employee(employee_id));
create policy visibility_employee_payments_insert on public.employee_payments
  for insert to authenticated
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_admin()));
create policy visibility_employee_payments_update on public.employee_payments
  for update to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_admin()))
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_admin()));
create policy visibility_employee_payments_delete on public.employee_payments
  for delete to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_admin()));

-- timesheets: UNCHANGED from 0004/0005/0013 (manager org approval is the stated exception; Saturday-submit / no-self-approval guard triggers untouched). Employee: own rows only.
drop policy if exists timesheets_select on public.timesheets;
drop policy if exists timesheets_insert on public.timesheets;
drop policy if exists timesheets_update on public.timesheets;
drop policy if exists timesheets_delete on public.timesheets;
drop policy if exists visibility_timesheets_select on public.timesheets;
drop policy if exists visibility_timesheets_insert on public.timesheets;
drop policy if exists visibility_timesheets_update on public.timesheets;
drop policy if exists visibility_timesheets_delete on public.timesheets;
create policy visibility_timesheets_select on public.timesheets
  for select to authenticated
  using (public.is_platform_admin() or profile_id = auth.uid() or (org_id = public.current_org_id() and public.is_org_manager()));
create policy visibility_timesheets_insert on public.timesheets
  for insert to authenticated
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_manager()) or (profile_id = auth.uid() and org_id = public.current_org_id()));
create policy visibility_timesheets_update on public.timesheets
  for update to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_manager()) or (profile_id = auth.uid() and status in ('draft','submitted','rejected')))
  with check (public.is_platform_admin() or org_id = public.current_org_id());
create policy visibility_timesheets_delete on public.timesheets
  for delete to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_admin()) or (profile_id = auth.uid() and status = 'draft'));

-- expenses: UNCHANGED from 0005 (manager org approval exception; guard trigger untouched). Employee: own rows only.
drop policy if exists expenses_select on public.expenses;
drop policy if exists expenses_insert on public.expenses;
drop policy if exists expenses_update on public.expenses;
drop policy if exists expenses_delete on public.expenses;
drop policy if exists visibility_expenses_select on public.expenses;
drop policy if exists visibility_expenses_insert on public.expenses;
drop policy if exists visibility_expenses_update on public.expenses;
drop policy if exists visibility_expenses_delete on public.expenses;
create policy visibility_expenses_select on public.expenses
  for select to authenticated
  using (public.is_platform_admin() or (profile_id = auth.uid() or public.is_own_employee(employee_id)) or (org_id = public.current_org_id() and public.is_org_manager()));
create policy visibility_expenses_insert on public.expenses
  for insert to authenticated
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and (profile_id = auth.uid() or public.is_own_employee(employee_id))));
create policy visibility_expenses_update on public.expenses
  for update to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_manager()) or (status in ('draft','rejected') and (profile_id = auth.uid() or public.is_own_employee(employee_id))))
  with check (public.is_platform_admin() or org_id = public.current_org_id());
create policy visibility_expenses_delete on public.expenses
  for delete to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_admin()) or (status = 'draft' and (profile_id = auth.uid() or public.is_own_employee(employee_id))));

-- reports: snapshots carry org-wide values: admin org-wide, manager only reports they generated, client own, auditor only own generated, member/viewer none.
drop policy if exists hardening_reports_select on public.reports;
drop policy if exists hardening_reports_insert on public.reports;
drop policy if exists hardening_reports_update on public.reports;
drop policy if exists hardening_reports_delete on public.reports;
drop policy if exists visibility_reports_select on public.reports;
drop policy if exists visibility_reports_insert on public.reports;
drop policy if exists visibility_reports_update on public.reports;
drop policy if exists visibility_reports_delete on public.reports;
create policy visibility_reports_select on public.reports
  for select to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_admin()) or (org_id = public.current_org_id() and public.current_role_name() in ('manager','auditor') and generated_by = auth.uid()) or client_id = auth.uid());
create policy visibility_reports_insert on public.reports
  for insert to authenticated
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and public.current_role_name() in ('owner','admin','manager') and generated_by = auth.uid()));
create policy visibility_reports_update on public.reports
  for update to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() = 'manager' and generated_by = auth.uid()))))
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() = 'manager' and generated_by = auth.uid()))));
create policy visibility_reports_delete on public.reports
  for delete to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_admin()));

-- crm_notes: follows contact visibility (admin org, manager/member assigned contact) plus author-own. No update policy: notes are append-only, as before.
drop policy if exists crm_notes_select on public.crm_notes;
drop policy if exists crm_notes_insert on public.crm_notes;
drop policy if exists crm_notes_delete on public.crm_notes;
drop policy if exists visibility_crm_notes_select on public.crm_notes;
drop policy if exists visibility_crm_notes_insert on public.crm_notes;
drop policy if exists visibility_crm_notes_delete on public.crm_notes;
create policy visibility_crm_notes_select on public.crm_notes
  for select to authenticated
  using (public.is_platform_admin() or public.can_access_crm_contact(contact_id) or author_id = auth.uid());
create policy visibility_crm_notes_insert on public.crm_notes
  for insert to authenticated
  with check (public.is_platform_admin() or (public.can_access_crm_contact(contact_id) and author_id = auth.uid()) or (author_id = auth.uid() and org_id = public.current_org_id() and public.is_org_admin()));
create policy visibility_crm_notes_delete on public.crm_notes
  for delete to authenticated
  using (public.is_platform_admin() or author_id = auth.uid() or (org_id = public.current_org_id() and public.is_org_admin()));

-- crm_tasks: admin org-wide; manager assigned or created; member assigned only and may create only tasks assigned to themselves. A task may link a contact the assignee cannot see; the task row itself is the assignment, notes/contact stay scoped.
drop policy if exists crm_tasks_select on public.crm_tasks;
drop policy if exists crm_tasks_insert on public.crm_tasks;
drop policy if exists crm_tasks_update on public.crm_tasks;
drop policy if exists crm_tasks_delete on public.crm_tasks;
drop policy if exists visibility_crm_tasks_select on public.crm_tasks;
drop policy if exists visibility_crm_tasks_insert on public.crm_tasks;
drop policy if exists visibility_crm_tasks_update on public.crm_tasks;
drop policy if exists visibility_crm_tasks_delete on public.crm_tasks;
create policy visibility_crm_tasks_select on public.crm_tasks
  for select to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() = 'manager' and (assigned_to = auth.uid() or created_by = auth.uid())) or (public.current_role_name() = 'member' and assigned_to = auth.uid()))));
create policy visibility_crm_tasks_insert on public.crm_tasks
  for insert to authenticated
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() = 'manager' and created_by = auth.uid()) or (public.current_role_name() = 'member' and assigned_to = auth.uid() and created_by = auth.uid()))));
create policy visibility_crm_tasks_update on public.crm_tasks
  for update to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() = 'manager' and (assigned_to = auth.uid() or created_by = auth.uid())) or (public.current_role_name() = 'member' and assigned_to = auth.uid()))))
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() = 'manager' and (assigned_to = auth.uid() or created_by = auth.uid())) or (public.current_role_name() = 'member' and assigned_to = auth.uid()))));
create policy visibility_crm_tasks_delete on public.crm_tasks
  for delete to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() = 'manager' and created_by = auth.uid()))));

-- inbox_messages: UNCHANGED from 0015 M4: manager+ of the row's own org triages, delete owner/admin, null-org rows platform only, member none. Public form inserts via service role.
drop policy if exists inbox_messages_select on public.inbox_messages;
drop policy if exists inbox_messages_insert_auth on public.inbox_messages;
drop policy if exists inbox_messages_insert_anon on public.inbox_messages;
drop policy if exists inbox_messages_update on public.inbox_messages;
drop policy if exists inbox_messages_delete on public.inbox_messages;
drop policy if exists visibility_inbox_messages_select on public.inbox_messages;
drop policy if exists visibility_inbox_messages_insert on public.inbox_messages;
drop policy if exists visibility_inbox_messages_update on public.inbox_messages;
drop policy if exists visibility_inbox_messages_delete on public.inbox_messages;
create policy visibility_inbox_messages_select on public.inbox_messages
  for select to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_manager()));
create policy visibility_inbox_messages_insert on public.inbox_messages
  for insert to authenticated
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_manager()));
create policy visibility_inbox_messages_update on public.inbox_messages
  for update to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_manager()))
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_manager()));
create policy visibility_inbox_messages_delete on public.inbox_messages
  for delete to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_admin()));

-- contractors: admin org-wide; manager only contractors they created; contractor own row (profile_id, or profile-email match preserved from 0004 for claim flow); member none.
drop policy if exists contractors_select on public.contractors;
drop policy if exists contractors_insert on public.contractors;
drop policy if exists contractors_update on public.contractors;
drop policy if exists contractors_delete on public.contractors;
drop policy if exists visibility_contractors_select on public.contractors;
drop policy if exists visibility_contractors_insert on public.contractors;
drop policy if exists visibility_contractors_update on public.contractors;
drop policy if exists visibility_contractors_delete on public.contractors;
create policy visibility_contractors_select on public.contractors
  for select to authenticated
  using (public.is_platform_admin() or profile_id = auth.uid() or (lower(coalesce(email,'')) <> '' and lower(coalesce(email,'')) = lower(coalesce((select p.email from public.profiles p where p.id = auth.uid()), ''))) or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() = 'manager' and created_by = auth.uid()))));
create policy visibility_contractors_insert on public.contractors
  for insert to authenticated
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() = 'manager' and created_by = auth.uid()))));
create policy visibility_contractors_update on public.contractors
  for update to authenticated
  using (public.is_platform_admin() or profile_id = auth.uid() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() = 'manager' and created_by = auth.uid()))))
  with check (public.is_platform_admin() or profile_id = auth.uid() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() = 'manager' and created_by = auth.uid()))));
create policy visibility_contractors_delete on public.contractors
  for delete to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_admin()));

-- contractor_documents: follows contractor visibility; contractor may upload own documents; update/delete admin or creating manager.
drop policy if exists contractor_documents_select on public.contractor_documents;
drop policy if exists contractor_documents_insert on public.contractor_documents;
drop policy if exists contractor_documents_update on public.contractor_documents;
drop policy if exists contractor_documents_delete on public.contractor_documents;
drop policy if exists visibility_contractor_documents_select on public.contractor_documents;
drop policy if exists visibility_contractor_documents_insert on public.contractor_documents;
drop policy if exists visibility_contractor_documents_update on public.contractor_documents;
drop policy if exists visibility_contractor_documents_delete on public.contractor_documents;
create policy visibility_contractor_documents_select on public.contractor_documents
  for select to authenticated
  using (public.is_platform_admin() or public.can_access_contractor(contractor_id));
create policy visibility_contractor_documents_insert on public.contractor_documents
  for insert to authenticated
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or exists (select 1 from public.contractors c where c.id = contractor_id and c.org_id = public.current_org_id() and public.current_role_name() = 'manager' and c.created_by = auth.uid()))) or exists (select 1 from public.contractors c where c.id = contractor_id and c.profile_id = auth.uid()));
create policy visibility_contractor_documents_update on public.contractor_documents
  for update to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or exists (select 1 from public.contractors c where c.id = contractor_id and c.org_id = public.current_org_id() and public.current_role_name() = 'manager' and c.created_by = auth.uid()))))
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or exists (select 1 from public.contractors c where c.id = contractor_id and c.org_id = public.current_org_id() and public.current_role_name() = 'manager' and c.created_by = auth.uid()))));
create policy visibility_contractor_documents_delete on public.contractor_documents
  for delete to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or exists (select 1 from public.contractors c where c.id = contractor_id and c.org_id = public.current_org_id() and public.current_role_name() = 'manager' and c.created_by = auth.uid()))));

-- contractor_assignments: amounts/payouts on these rows: admin org-wide, manager only assignments they created, contractor own, member none.
drop policy if exists contractor_assignments_select on public.contractor_assignments;
drop policy if exists contractor_assignments_insert on public.contractor_assignments;
drop policy if exists contractor_assignments_update on public.contractor_assignments;
drop policy if exists contractor_assignments_delete on public.contractor_assignments;
drop policy if exists visibility_contractor_assignments_select on public.contractor_assignments;
drop policy if exists visibility_contractor_assignments_insert on public.contractor_assignments;
drop policy if exists visibility_contractor_assignments_update on public.contractor_assignments;
drop policy if exists visibility_contractor_assignments_delete on public.contractor_assignments;
create policy visibility_contractor_assignments_select on public.contractor_assignments
  for select to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() = 'manager' and created_by = auth.uid()))) or exists (select 1 from public.contractors c where c.id = contractor_id and c.profile_id = auth.uid()));
create policy visibility_contractor_assignments_insert on public.contractor_assignments
  for insert to authenticated
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() = 'manager' and created_by = auth.uid()))));
create policy visibility_contractor_assignments_update on public.contractor_assignments
  for update to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() = 'manager' and created_by = auth.uid()))))
  with check (public.is_platform_admin() or (org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() = 'manager' and created_by = auth.uid()))));
create policy visibility_contractor_assignments_delete on public.contractor_assignments
  for delete to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_admin()));

-- contract_activity: parent-contract visibility (admin org, manager/member assigned, vendor/client own).
drop policy if exists hardening_contract_activity_select on public.contract_activity;
drop policy if exists hardening_contract_activity_insert on public.contract_activity;
drop policy if exists hardening_contract_activity_update on public.contract_activity;
drop policy if exists hardening_contract_activity_delete on public.contract_activity;
drop policy if exists visibility_contract_activity_select on public.contract_activity;
drop policy if exists visibility_contract_activity_insert on public.contract_activity;
drop policy if exists visibility_contract_activity_update on public.contract_activity;
drop policy if exists visibility_contract_activity_delete on public.contract_activity;
create policy visibility_contract_activity_select on public.contract_activity
  for select to authenticated
  using (public.can_access_contract(contract_id) or actor_id = auth.uid());
create policy visibility_contract_activity_insert on public.contract_activity
  for insert to authenticated
  with check (public.can_access_contract(contract_id) or actor_id = auth.uid());
create policy visibility_contract_activity_update on public.contract_activity
  for update to authenticated
  using (public.can_access_contract(contract_id) or actor_id = auth.uid())
  with check (public.can_access_contract(contract_id) or actor_id = auth.uid());
create policy visibility_contract_activity_delete on public.contract_activity
  for delete to authenticated
  using (public.can_admin_contract(contract_id));

-- contract_completion_documents: parent-contract visibility plus uploader-own; vendor completion flow preserved.
drop policy if exists hardening_contract_completion_documents_select on public.contract_completion_documents;
drop policy if exists hardening_contract_completion_documents_insert on public.contract_completion_documents;
drop policy if exists hardening_contract_completion_documents_update on public.contract_completion_documents;
drop policy if exists hardening_contract_completion_documents_delete on public.contract_completion_documents;
drop policy if exists visibility_contract_completion_documents_select on public.contract_completion_documents;
drop policy if exists visibility_contract_completion_documents_insert on public.contract_completion_documents;
drop policy if exists visibility_contract_completion_documents_update on public.contract_completion_documents;
drop policy if exists visibility_contract_completion_documents_delete on public.contract_completion_documents;
create policy visibility_contract_completion_documents_select on public.contract_completion_documents
  for select to authenticated
  using (public.can_access_contract(contract_id) or uploaded_by = auth.uid());
create policy visibility_contract_completion_documents_insert on public.contract_completion_documents
  for insert to authenticated
  with check (public.can_access_contract(contract_id) or uploaded_by = auth.uid());
create policy visibility_contract_completion_documents_update on public.contract_completion_documents
  for update to authenticated
  using (public.can_access_contract(contract_id) or uploaded_by = auth.uid())
  with check (public.can_access_contract(contract_id) or uploaded_by = auth.uid());
create policy visibility_contract_completion_documents_delete on public.contract_completion_documents
  for delete to authenticated
  using (public.can_admin_contract(contract_id));

-- contract_completion_submissions: parent-contract visibility plus submitter-own; vendor completion flow preserved.
drop policy if exists hardening_contract_completion_submissions_select on public.contract_completion_submissions;
drop policy if exists hardening_contract_completion_submissions_insert on public.contract_completion_submissions;
drop policy if exists hardening_contract_completion_submissions_update on public.contract_completion_submissions;
drop policy if exists hardening_contract_completion_submissions_delete on public.contract_completion_submissions;
drop policy if exists visibility_contract_completion_submissions_select on public.contract_completion_submissions;
drop policy if exists visibility_contract_completion_submissions_insert on public.contract_completion_submissions;
drop policy if exists visibility_contract_completion_submissions_update on public.contract_completion_submissions;
drop policy if exists visibility_contract_completion_submissions_delete on public.contract_completion_submissions;
create policy visibility_contract_completion_submissions_select on public.contract_completion_submissions
  for select to authenticated
  using (public.can_access_contract(contract_id) or submitted_by = auth.uid());
create policy visibility_contract_completion_submissions_insert on public.contract_completion_submissions
  for insert to authenticated
  with check (public.can_access_contract(contract_id) or submitted_by = auth.uid());
create policy visibility_contract_completion_submissions_update on public.contract_completion_submissions
  for update to authenticated
  using (public.can_access_contract(contract_id) or submitted_by = auth.uid())
  with check (public.can_access_contract(contract_id) or submitted_by = auth.uid());
create policy visibility_contract_completion_submissions_delete on public.contract_completion_submissions
  for delete to authenticated
  using (public.can_admin_contract(contract_id));

-- contract_deliverables: parent-contract visibility plus uploader-own.
drop policy if exists hardening_contract_deliverables_select on public.contract_deliverables;
drop policy if exists hardening_contract_deliverables_insert on public.contract_deliverables;
drop policy if exists hardening_contract_deliverables_update on public.contract_deliverables;
drop policy if exists hardening_contract_deliverables_delete on public.contract_deliverables;
drop policy if exists visibility_contract_deliverables_select on public.contract_deliverables;
drop policy if exists visibility_contract_deliverables_insert on public.contract_deliverables;
drop policy if exists visibility_contract_deliverables_update on public.contract_deliverables;
drop policy if exists visibility_contract_deliverables_delete on public.contract_deliverables;
create policy visibility_contract_deliverables_select on public.contract_deliverables
  for select to authenticated
  using (public.can_access_contract(contract_id) or uploaded_by = auth.uid());
create policy visibility_contract_deliverables_insert on public.contract_deliverables
  for insert to authenticated
  with check (public.can_access_contract(contract_id) or uploaded_by = auth.uid());
create policy visibility_contract_deliverables_update on public.contract_deliverables
  for update to authenticated
  using (public.can_access_contract(contract_id) or uploaded_by = auth.uid())
  with check (public.can_access_contract(contract_id) or uploaded_by = auth.uid());
create policy visibility_contract_deliverables_delete on public.contract_deliverables
  for delete to authenticated
  using (public.can_admin_contract(contract_id));

-- contract_vendors: parent-contract visibility plus vendor-own.
drop policy if exists hardening_contract_vendors_select on public.contract_vendors;
drop policy if exists hardening_contract_vendors_insert on public.contract_vendors;
drop policy if exists hardening_contract_vendors_update on public.contract_vendors;
drop policy if exists hardening_contract_vendors_delete on public.contract_vendors;
drop policy if exists visibility_contract_vendors_select on public.contract_vendors;
drop policy if exists visibility_contract_vendors_insert on public.contract_vendors;
drop policy if exists visibility_contract_vendors_update on public.contract_vendors;
drop policy if exists visibility_contract_vendors_delete on public.contract_vendors;
create policy visibility_contract_vendors_select on public.contract_vendors
  for select to authenticated
  using (public.can_access_contract(contract_id) or vendor_id = auth.uid());
create policy visibility_contract_vendors_insert on public.contract_vendors
  for insert to authenticated
  with check (public.can_access_contract(contract_id) or vendor_id = auth.uid());
create policy visibility_contract_vendors_update on public.contract_vendors
  for update to authenticated
  using (public.can_access_contract(contract_id) or vendor_id = auth.uid())
  with check (public.can_access_contract(contract_id) or vendor_id = auth.uid());
create policy visibility_contract_vendors_delete on public.contract_vendors
  for delete to authenticated
  using (public.can_admin_contract(contract_id));

-- contract_expense_submissions: amounts: member excluded (values helper), manager assigned contract only, vendor own expenses.
drop policy if exists hardening_contract_expense_submissions_select on public.contract_expense_submissions;
drop policy if exists hardening_contract_expense_submissions_insert on public.contract_expense_submissions;
drop policy if exists hardening_contract_expense_submissions_update on public.contract_expense_submissions;
drop policy if exists hardening_contract_expense_submissions_delete on public.contract_expense_submissions;
drop policy if exists visibility_contract_expense_submissions_select on public.contract_expense_submissions;
drop policy if exists visibility_contract_expense_submissions_insert on public.contract_expense_submissions;
drop policy if exists visibility_contract_expense_submissions_update on public.contract_expense_submissions;
drop policy if exists visibility_contract_expense_submissions_delete on public.contract_expense_submissions;
create policy visibility_contract_expense_submissions_select on public.contract_expense_submissions
  for select to authenticated
  using (public.can_access_contract_values(contract_id) or vendor_id = auth.uid());
create policy visibility_contract_expense_submissions_insert on public.contract_expense_submissions
  for insert to authenticated
  with check (public.can_access_contract(contract_id) or vendor_id = auth.uid());
create policy visibility_contract_expense_submissions_update on public.contract_expense_submissions
  for update to authenticated
  using (public.can_access_contract_values(contract_id) or vendor_id = auth.uid())
  with check (public.can_access_contract_values(contract_id) or vendor_id = auth.uid());
create policy visibility_contract_expense_submissions_delete on public.contract_expense_submissions
  for delete to authenticated
  using (public.can_admin_contract(contract_id));

-- contract_payments: amounts: admin org, manager assigned contract only, vendor/client own, member none. Write admin/manager-assigned only; delete platform only (as before).
drop policy if exists hardening_contract_payments_select on public.contract_payments;
drop policy if exists hardening_contract_payments_insert on public.contract_payments;
drop policy if exists hardening_contract_payments_update on public.contract_payments;
drop policy if exists hardening_contract_payments_delete on public.contract_payments;
drop policy if exists visibility_contract_payments_select on public.contract_payments;
drop policy if exists visibility_contract_payments_insert on public.contract_payments;
drop policy if exists visibility_contract_payments_update on public.contract_payments;
drop policy if exists visibility_contract_payments_delete on public.contract_payments;
create policy visibility_contract_payments_select on public.contract_payments
  for select to authenticated
  using (public.can_access_contract_values(contract_id) or vendor_id = auth.uid());
create policy visibility_contract_payments_insert on public.contract_payments
  for insert to authenticated
  with check (public.can_manage_contract(contract_id));
create policy visibility_contract_payments_update on public.contract_payments
  for update to authenticated
  using (public.can_manage_contract(contract_id))
  with check (public.can_manage_contract(contract_id));
create policy visibility_contract_payments_delete on public.contract_payments
  for delete to authenticated
  using (public.is_platform_admin());

-- service_request_activity: parent-request visibility.
drop policy if exists hardening_service_request_activity_select on public.service_request_activity;
drop policy if exists hardening_service_request_activity_insert on public.service_request_activity;
drop policy if exists hardening_service_request_activity_update on public.service_request_activity;
drop policy if exists hardening_service_request_activity_delete on public.service_request_activity;
drop policy if exists visibility_service_request_activity_select on public.service_request_activity;
drop policy if exists visibility_service_request_activity_insert on public.service_request_activity;
drop policy if exists visibility_service_request_activity_update on public.service_request_activity;
drop policy if exists visibility_service_request_activity_delete on public.service_request_activity;
create policy visibility_service_request_activity_select on public.service_request_activity
  for select to authenticated
  using (public.can_access_service_request(request_id));
create policy visibility_service_request_activity_insert on public.service_request_activity
  for insert to authenticated
  with check (public.can_access_service_request(request_id));
create policy visibility_service_request_activity_update on public.service_request_activity
  for update to authenticated
  using (public.can_access_service_request(request_id))
  with check (public.can_access_service_request(request_id));
create policy visibility_service_request_activity_delete on public.service_request_activity
  for delete to authenticated
  using (public.can_admin_service_request(request_id));

-- service_request_events: parent-request visibility.
drop policy if exists hardening_service_request_events_select on public.service_request_events;
drop policy if exists hardening_service_request_events_insert on public.service_request_events;
drop policy if exists hardening_service_request_events_update on public.service_request_events;
drop policy if exists hardening_service_request_events_delete on public.service_request_events;
drop policy if exists visibility_service_request_events_select on public.service_request_events;
drop policy if exists visibility_service_request_events_insert on public.service_request_events;
drop policy if exists visibility_service_request_events_update on public.service_request_events;
drop policy if exists visibility_service_request_events_delete on public.service_request_events;
create policy visibility_service_request_events_select on public.service_request_events
  for select to authenticated
  using (public.can_access_service_request(request_id));
create policy visibility_service_request_events_insert on public.service_request_events
  for insert to authenticated
  with check (public.can_access_service_request(request_id));
create policy visibility_service_request_events_update on public.service_request_events
  for update to authenticated
  using (public.can_access_service_request(request_id))
  with check (public.can_access_service_request(request_id));
create policy visibility_service_request_events_delete on public.service_request_events
  for delete to authenticated
  using (public.can_admin_service_request(request_id));

-- contract_milestones: parent-request visibility (request_id references service_requests, as in 0001).
drop policy if exists hardening_contract_milestones_select on public.contract_milestones;
drop policy if exists hardening_contract_milestones_insert on public.contract_milestones;
drop policy if exists hardening_contract_milestones_update on public.contract_milestones;
drop policy if exists hardening_contract_milestones_delete on public.contract_milestones;
drop policy if exists visibility_contract_milestones_select on public.contract_milestones;
drop policy if exists visibility_contract_milestones_insert on public.contract_milestones;
drop policy if exists visibility_contract_milestones_update on public.contract_milestones;
drop policy if exists visibility_contract_milestones_delete on public.contract_milestones;
create policy visibility_contract_milestones_select on public.contract_milestones
  for select to authenticated
  using (public.can_access_service_request(request_id));
create policy visibility_contract_milestones_insert on public.contract_milestones
  for insert to authenticated
  with check (public.can_access_service_request(request_id));
create policy visibility_contract_milestones_update on public.contract_milestones
  for update to authenticated
  using (public.can_access_service_request(request_id))
  with check (public.can_access_service_request(request_id));
create policy visibility_contract_milestones_delete on public.contract_milestones
  for delete to authenticated
  using (public.can_admin_service_request(request_id));

-- contract_updates: parent-request visibility (request_id references service_requests, as in 0001).
drop policy if exists hardening_contract_updates_select on public.contract_updates;
drop policy if exists hardening_contract_updates_insert on public.contract_updates;
drop policy if exists hardening_contract_updates_update on public.contract_updates;
drop policy if exists hardening_contract_updates_delete on public.contract_updates;
drop policy if exists visibility_contract_updates_select on public.contract_updates;
drop policy if exists visibility_contract_updates_insert on public.contract_updates;
drop policy if exists visibility_contract_updates_update on public.contract_updates;
drop policy if exists visibility_contract_updates_delete on public.contract_updates;
create policy visibility_contract_updates_select on public.contract_updates
  for select to authenticated
  using (public.can_access_service_request(request_id));
create policy visibility_contract_updates_insert on public.contract_updates
  for insert to authenticated
  with check (public.can_access_service_request(request_id));
create policy visibility_contract_updates_update on public.contract_updates
  for update to authenticated
  using (public.can_access_service_request(request_id))
  with check (public.can_access_service_request(request_id));
create policy visibility_contract_updates_delete on public.contract_updates
  for delete to authenticated
  using (public.can_admin_service_request(request_id));

-- deals: own rows or platform only, re-asserted unchanged.
drop policy if exists hardening_deals_select on public.deals;
drop policy if exists hardening_deals_insert on public.deals;
drop policy if exists hardening_deals_update on public.deals;
drop policy if exists hardening_deals_delete on public.deals;
drop policy if exists visibility_deals_select on public.deals;
drop policy if exists visibility_deals_insert on public.deals;
drop policy if exists visibility_deals_update on public.deals;
drop policy if exists visibility_deals_delete on public.deals;
create policy visibility_deals_select on public.deals
  for select to authenticated
  using (user_id = auth.uid() or public.is_platform_admin());
create policy visibility_deals_insert on public.deals
  for insert to authenticated
  with check (user_id = auth.uid() or public.is_platform_admin());
create policy visibility_deals_update on public.deals
  for update to authenticated
  using (user_id = auth.uid() or public.is_platform_admin())
  with check (user_id = auth.uid() or public.is_platform_admin());
create policy visibility_deals_delete on public.deals
  for delete to authenticated
  using (user_id = auth.uid() or public.is_platform_admin());


-- client_documents: was manager org-wide; now admin org-wide, manager/member
-- only documents on contracts assigned to them, client own documents.
alter table public.client_documents enable row level security;
revoke all on public.client_documents from anon;
drop policy if exists client_documents_select on public.client_documents;
drop policy if exists client_documents_insert on public.client_documents;
drop policy if exists client_documents_update on public.client_documents;
drop policy if exists client_documents_delete on public.client_documents;
drop policy if exists visibility_client_documents_select on public.client_documents;
drop policy if exists visibility_client_documents_insert on public.client_documents;
drop policy if exists visibility_client_documents_update on public.client_documents;
drop policy if exists visibility_client_documents_delete on public.client_documents;
create policy visibility_client_documents_select on public.client_documents
  for select to authenticated
  using (public.is_platform_admin()
         or client_id = auth.uid()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or (public.current_role_name() in ('manager','member')
             and public.can_access_contract(contract_id)));
create policy visibility_client_documents_insert on public.client_documents
  for insert to authenticated
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin())
              or (public.current_role_name() in ('manager','member')
                  and created_by = auth.uid()
                  and public.can_access_contract(contract_id))
              or (client_id = auth.uid() and created_by = auth.uid()
                  and (org_id is null
                       or org_id = public.current_org_id())));
create policy visibility_client_documents_update on public.client_documents
  for update to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or (public.current_role_name() in ('manager','member')
             and public.can_access_contract(contract_id))
         or (client_id = auth.uid() and created_by = auth.uid()))
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin())
              or (public.current_role_name() in ('manager','member')
                  and public.can_access_contract(contract_id))
              or (client_id = auth.uid() and created_by = auth.uid()
                  and (org_id is null
                       or org_id = public.current_org_id())));
create policy visibility_client_documents_delete on public.client_documents
  for delete to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or (client_id = auth.uid() and created_by = auth.uid()));

-- ============================================================================
-- 6. Contract storage files: same assignment rule
-- ============================================================================
-- 0015 let any same-org owner/admin/manager/member read contract files and
-- any same-org manager/member upload into an org-prefixed path. Now:
-- owner/admin org-wide, manager/member only contracts assigned to them
-- (owner_id), vendor/client own contract (completion flow preserved).
-- Object-owner and platform clauses in the policies are unchanged.

create or replace function public.can_access_contract_file(
  p_contract_id uuid, p_write boolean default false)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_contract_id is not null
     and exists (
       select 1 from public.contracts c
       where c.id = p_contract_id
         and (c.vendor_id = auth.uid()
              or c.client_id = auth.uid()
              or c.owner_id  = auth.uid()
              or (c.org_id = public.current_org_id()
                  and public.is_org_admin())
              or (p_write
                  and c.org_id = public.current_org_id()
                  and public.current_role_name() in ('vendor','client')))
     )
$$;
revoke all on function public.can_access_contract_file(uuid, boolean)
  from public;
grant execute on function public.can_access_contract_file(uuid, boolean)
  to authenticated, service_role;

-- Org-prefix clause narrowed from manager+ to owner/admin; assigned
-- manager/member and vendor/client reach files through
-- can_access_contract_file above.
drop policy if exists contract_files_select on storage.objects;
create policy contract_files_select on storage.objects
  for select to authenticated
  using (
    bucket_id in ('contracts','contract-completion-files','contract-deliverables')
    and (public.is_platform_admin()
         or owner = auth.uid()
         or ((storage.foldername(name))[1] = public.current_org_id()::text
             and public.is_org_admin())
         or public.can_access_contract_file(
              public.contract_id_from_storage_path(bucket_id, name), false))
  );

drop policy if exists contract_files_insert on storage.objects;
create policy contract_files_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id in ('contracts','contract-completion-files','contract-deliverables')
    and (public.is_platform_admin()
         or ((owner is null or owner = auth.uid())
             and public.current_role_name()
                 in ('owner','admin','manager','member','client','vendor')
             and (((storage.foldername(name))[1] = public.current_org_id()::text
                   and public.is_org_admin())
                  or public.can_access_contract_file(
                       public.contract_id_from_storage_path(bucket_id, name),
                       true))))
  );


-- ============================================================================
-- 7. Write-through triggers on the masked views
-- ============================================================================
-- Postgres applies the SELECT policy to UPDATE/DELETE target rows, so a
-- member (no direct SELECT) updating the base table by id matches zero
-- rows, and INSERT ... RETURNING cannot return their row. Member writes
-- therefore go through the views: INSTEAD OF triggers re-check the same
-- authorization as the base-table policies, apply the change to the
-- base table (section 4 guard triggers still fire), and silently keep
-- the stored value for masked columns the caller may not see/set
-- (member sending estimated_value/final_amount/form_data back as NULL/
-- '{}' from the view must not wipe the real value). Admin/manager/
-- vendor/client may keep writing the base tables directly; writing the
-- view works for them too. seller_leads_visible needs no trigger
-- (manager has direct SELECT on assigned rows) and profiles_directory
-- is read-only.

create or replace function public.visibility_crm_contacts_visible_write()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if not (public.is_platform_admin() or (new.org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() in ('manager','member') and new.owner_id = auth.uid())))) then
      raise exception 'not permitted to insert into crm_contacts' using errcode = '42501';
    end if;
    new.id := coalesce(new.id, gen_random_uuid());
    new.kind := coalesce(new.kind, 'lead');
    new.source := coalesce(new.source, 'manual');
    new.status := coalesce(new.status, 'new');
    new.created_at := coalesce(new.created_at, now());
    new.updated_at := coalesce(new.updated_at, now());
    insert into public.crm_contacts (id, org_id, kind, name, company, email, phone, source, status, service_interest, estimated_value, owner_id, next_follow_up, last_contact_at, converted_at, created_by, created_at, updated_at)
    values (new.id, new.org_id, new.kind, new.name, new.company, new.email, new.phone, new.source, new.status, new.service_interest, case when public.is_platform_admin() or public.current_role_name() in ('owner','admin','manager') then new.estimated_value else null end, new.owner_id, new.next_follow_up, new.last_contact_at, new.converted_at, new.created_by, new.created_at, new.updated_at);
    select * into new from public.crm_contacts_visible where id = new.id;
    return new;
  elsif tg_op = 'UPDATE' then
    if not (public.is_platform_admin() or (old.org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() in ('manager','member') and old.owner_id = auth.uid())))) then
      raise exception 'not permitted to update this crm_contacts row' using errcode = '42501';
    end if;
    update public.crm_contacts set org_id = new.org_id, kind = new.kind, name = new.name, company = new.company, email = new.email, phone = new.phone, source = new.source, status = new.status, service_interest = new.service_interest, estimated_value = case when public.is_platform_admin() or public.current_role_name() in ('owner','admin','manager') then new.estimated_value else estimated_value end, owner_id = new.owner_id, next_follow_up = new.next_follow_up, last_contact_at = new.last_contact_at, converted_at = new.converted_at, created_by = new.created_by, created_at = new.created_at, updated_at = now()
    where id = old.id;
    select * into new from public.crm_contacts_visible where id = old.id;
    return new;
  else
    if not (public.is_platform_admin() or (old.org_id = public.current_org_id() and public.is_org_admin())) then
      raise exception 'only an owner/admin can delete from crm_contacts' using errcode = '42501';
    end if;
    delete from public.crm_contacts where id = old.id;
    return old;
  end if;
end $$;
revoke all on function public.visibility_crm_contacts_visible_write() from public;
drop trigger if exists trg_crm_contacts_visible_write on public.crm_contacts_visible;
create trigger trg_crm_contacts_visible_write
  instead of insert or update or delete on public.crm_contacts_visible
  for each row execute function public.visibility_crm_contacts_visible_write();

create or replace function public.visibility_proposals_visible_write()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if not (public.is_platform_admin() or (new.org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() in ('manager','member') and new.owner_id = auth.uid())))) then
      raise exception 'not permitted to insert into proposals' using errcode = '42501';
    end if;
    new.id := coalesce(new.id, gen_random_uuid());
    new.status := coalesce(new.status, 'draft');
    new.created_at := coalesce(new.created_at, now());
    new.updated_at := coalesce(new.updated_at, now());
    insert into public.proposals (id, org_id, title, solicitation_number, agency, naics, due_at, questions_deadline, status, estimated_value, awarded_value, owner_id, submitted_at, decision_at, notes, source_url, created_by, created_at, updated_at)
    values (new.id, new.org_id, new.title, new.solicitation_number, new.agency, new.naics, new.due_at, new.questions_deadline, new.status, case when public.is_platform_admin() or public.current_role_name() in ('owner','admin','manager') then new.estimated_value else null end, case when public.is_platform_admin() or public.current_role_name() in ('owner','admin','manager') then new.awarded_value else null end, new.owner_id, new.submitted_at, new.decision_at, new.notes, new.source_url, new.created_by, new.created_at, new.updated_at);
    select * into new from public.proposals_visible where id = new.id;
    return new;
  elsif tg_op = 'UPDATE' then
    if not (public.is_platform_admin() or (old.org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() in ('manager','member') and old.owner_id = auth.uid())))) then
      raise exception 'not permitted to update this proposals row' using errcode = '42501';
    end if;
    update public.proposals set org_id = new.org_id, title = new.title, solicitation_number = new.solicitation_number, agency = new.agency, naics = new.naics, due_at = new.due_at, questions_deadline = new.questions_deadline, status = new.status, estimated_value = case when public.is_platform_admin() or public.current_role_name() in ('owner','admin','manager') then new.estimated_value else estimated_value end, awarded_value = case when public.is_platform_admin() or public.current_role_name() in ('owner','admin','manager') then new.awarded_value else awarded_value end, owner_id = new.owner_id, submitted_at = new.submitted_at, decision_at = new.decision_at, notes = new.notes, source_url = new.source_url, created_by = new.created_by, created_at = new.created_at, updated_at = now()
    where id = old.id;
    select * into new from public.proposals_visible where id = old.id;
    return new;
  else
    if not (public.is_platform_admin() or (old.org_id = public.current_org_id() and public.is_org_admin())) then
      raise exception 'only an owner/admin can delete from proposals' using errcode = '42501';
    end if;
    delete from public.proposals where id = old.id;
    return old;
  end if;
end $$;
revoke all on function public.visibility_proposals_visible_write() from public;
drop trigger if exists trg_proposals_visible_write on public.proposals_visible;
create trigger trg_proposals_visible_write
  instead of insert or update or delete on public.proposals_visible
  for each row execute function public.visibility_proposals_visible_write();

create or replace function public.visibility_contracts_visible_write()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if not (public.is_platform_admin() or (new.org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() = 'manager' and new.owner_id = auth.uid())))) then
      raise exception 'not permitted to insert into contracts' using errcode = '42501';
    end if;
    new.id := coalesce(new.id, gen_random_uuid());
    new.status := coalesce(new.status, 'draft');
    new.payment_status := coalesce(new.payment_status, 'pending');
    new.approved_for_payment := coalesce(new.approved_for_payment, false);
    new.deliverables_submitted := coalesce(new.deliverables_submitted, false);
    new.progress_percentage := coalesce(new.progress_percentage, 0);
    new.submitted_at := coalesce(new.submitted_at, now());
    new.last_updated := coalesce(new.last_updated, now());
    new.created_at := coalesce(new.created_at, now());
    new.updated_at := coalesce(new.updated_at, now());
    insert into public.contracts (id, org_id, owner_id, vendor_id, client_id, service_request_id, source_request_id, source_type, contract_number, tracking_id, title, description, contract_description, gov_type, status, admin_status, completion_status, progress_percentage, final_amount, payment_status, approved_for_payment, deliverables_submitted, period_of_performance, period_start, period_end, submitted_at, awarded_at, awarded_by, approved_by, admin_reviewed_at, admin_reviewed_by, reviewed_at, owner_approved_at, owner_approved_by, paid_at, paid_by, last_updated, created_at, updated_at)
    values (new.id, new.org_id, new.owner_id, new.vendor_id, new.client_id, new.service_request_id, new.source_request_id, new.source_type, new.contract_number, new.tracking_id, new.title, new.description, new.contract_description, new.gov_type, new.status, new.admin_status, new.completion_status, new.progress_percentage, new.final_amount, new.payment_status, new.approved_for_payment, new.deliverables_submitted, new.period_of_performance, new.period_start, new.period_end, new.submitted_at, new.awarded_at, new.awarded_by, new.approved_by, new.admin_reviewed_at, new.admin_reviewed_by, new.reviewed_at, new.owner_approved_at, new.owner_approved_by, new.paid_at, new.paid_by, new.last_updated, new.created_at, new.updated_at);
    select * into new from public.contracts_visible where id = new.id;
    return new;
  elsif tg_op = 'UPDATE' then
    if not (public.is_platform_admin() or (old.org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() in ('manager','member') and old.owner_id = auth.uid()))) or (public.current_role_name() = 'vendor' and old.vendor_id = auth.uid())) then
      raise exception 'not permitted to update this contracts row' using errcode = '42501';
    end if;
    update public.contracts set org_id = new.org_id, owner_id = new.owner_id, vendor_id = new.vendor_id, client_id = new.client_id, service_request_id = new.service_request_id, source_request_id = new.source_request_id, source_type = new.source_type, contract_number = new.contract_number, tracking_id = new.tracking_id, title = new.title, description = new.description, contract_description = new.contract_description, gov_type = new.gov_type, status = new.status, admin_status = new.admin_status, completion_status = new.completion_status, progress_percentage = new.progress_percentage, final_amount = case when public.is_platform_admin() or public.current_role_name() in ('owner','admin','manager','vendor','client') then new.final_amount else final_amount end, payment_status = new.payment_status, approved_for_payment = new.approved_for_payment, deliverables_submitted = new.deliverables_submitted, period_of_performance = new.period_of_performance, period_start = new.period_start, period_end = new.period_end, submitted_at = new.submitted_at, awarded_at = new.awarded_at, awarded_by = new.awarded_by, approved_by = new.approved_by, admin_reviewed_at = new.admin_reviewed_at, admin_reviewed_by = new.admin_reviewed_by, reviewed_at = new.reviewed_at, owner_approved_at = new.owner_approved_at, owner_approved_by = new.owner_approved_by, paid_at = new.paid_at, paid_by = new.paid_by, last_updated = now(), created_at = new.created_at, updated_at = now()
    where id = old.id;
    select * into new from public.contracts_visible where id = old.id;
    return new;
  else
    if not (public.is_platform_admin() or (old.org_id = public.current_org_id() and public.is_org_admin())) then
      raise exception 'only an owner/admin can delete from contracts' using errcode = '42501';
    end if;
    delete from public.contracts where id = old.id;
    return old;
  end if;
end $$;
revoke all on function public.visibility_contracts_visible_write() from public;
drop trigger if exists trg_contracts_visible_write on public.contracts_visible;
create trigger trg_contracts_visible_write
  instead of insert or update or delete on public.contracts_visible
  for each row execute function public.visibility_contracts_visible_write();

create or replace function public.visibility_service_requests_visible_write()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if not (public.is_platform_admin() or (new.org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() = 'manager' and new.assigned_to = auth.uid()))) or (new.submitted_by = auth.uid() and new.assigned_to is null and (new.org_id is null or new.org_id = public.current_org_id()))) then
      raise exception 'not permitted to insert into service_requests' using errcode = '42501';
    end if;
    new.id := coalesce(new.id, gen_random_uuid());
    new.status := coalesce(new.status, 'pending');
    new.awarded := coalesce(new.awarded, false);
    new.form_data := coalesce(new.form_data, '{}'::jsonb);
    new.created_at := coalesce(new.created_at, now());
    new.updated_at := coalesce(new.updated_at, now());
    insert into public.service_requests (id, org_id, assigned_to, submitted_by, user_id, client_id, requester_email, title, description, gov_type, gov_entity_type, gov_entity_name, solicitation_number, status, admin_status, awarded, tracking_id, form_data, created_at, updated_at)
    values (new.id, new.org_id, new.assigned_to, new.submitted_by, new.user_id, new.client_id, new.requester_email, new.title, new.description, new.gov_type, new.gov_entity_type, new.gov_entity_name, new.solicitation_number, new.status, new.admin_status, new.awarded, new.tracking_id, new.form_data, new.created_at, new.updated_at);
    select * into new from public.service_requests_visible where id = new.id;
    return new;
  elsif tg_op = 'UPDATE' then
    if not (public.is_platform_admin() or (old.org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() in ('manager','member') and old.assigned_to = auth.uid()))) or old.submitted_by = auth.uid() or old.user_id = auth.uid() or old.client_id = auth.uid()) then
      raise exception 'not permitted to update this service_requests row' using errcode = '42501';
    end if;
    update public.service_requests set org_id = new.org_id, assigned_to = new.assigned_to, submitted_by = new.submitted_by, user_id = new.user_id, client_id = new.client_id, requester_email = new.requester_email, title = new.title, description = new.description, gov_type = new.gov_type, gov_entity_type = new.gov_entity_type, gov_entity_name = new.gov_entity_name, solicitation_number = new.solicitation_number, status = new.status, admin_status = new.admin_status, awarded = new.awarded, tracking_id = new.tracking_id, form_data = case when public.is_platform_admin() or public.current_role_name() is distinct from 'member' then new.form_data else form_data end, created_at = new.created_at, updated_at = now()
    where id = old.id;
    select * into new from public.service_requests_visible where id = old.id;
    return new;
  else
    if not (public.is_platform_admin() or (old.org_id = public.current_org_id() and public.is_org_admin())) then
      raise exception 'only an owner/admin can delete from service_requests' using errcode = '42501';
    end if;
    delete from public.service_requests where id = old.id;
    return old;
  end if;
end $$;
revoke all on function public.visibility_service_requests_visible_write() from public;
drop trigger if exists trg_service_requests_visible_write on public.service_requests_visible;
create trigger trg_service_requests_visible_write
  instead of insert or update or delete on public.service_requests_visible
  for each row execute function public.visibility_service_requests_visible_write();

grant insert, update, delete on public.crm_contacts_visible,
  public.proposals_visible, public.contracts_visible,
  public.service_requests_visible to authenticated, service_role;


-- ============================================================================
-- Verify (read-only; run by hand after applying, in ivibez-test first)
-- ============================================================================
-- 1. No anon policies/grants left on the in-scope tables or the views:
-- select policyname, tablename, cmd, roles from pg_policies
-- where schemaname = 'public' and 'anon' = any (roles)
--   and tablename in ('crm_contacts','proposals','contracts',
--     'service_requests','seller_leads','profiles','employees',
--     'employee_pay','employee_payments','reports','crm_notes','crm_tasks',
--     'inbox_messages','contractors','contractor_documents',
--     'contractor_assignments','contract_payments','deals');
-- -- expect: no rows
--
-- 2. No stray permissive policies survive on in-scope tables (every policy
--    should be visibility_*; anything else is dashboard-created, review it):
-- select tablename, policyname, cmd from pg_policies
-- where schemaname = 'public' and policyname not like 'visibility_%'
--   and tablename in ('crm_contacts','proposals','contracts',
--     'service_requests','seller_leads','profiles','employees',
--     'employee_pay','employee_payments','timesheets','expenses','reports',
--     'crm_notes','crm_tasks','inbox_messages','contractors',
--     'contractor_documents','contractor_assignments','contract_activity',
--     'contract_completion_documents','contract_completion_submissions',
--     'contract_deliverables','contract_expense_submissions',
--     'contract_milestones','contract_payments','contract_updates',
--     'contract_vendors','service_request_activity',
--     'service_request_events','deals','client_documents')
-- order by tablename, policyname;
-- -- expect: no rows
--
-- 3. Unassigned backlog (admin-only until assigned; assign before go-live):
-- select
--   (select count(*) from public.crm_contacts
--     where owner_id is null or org_id is null)        as crm_unassigned,
--   (select count(*) from public.proposals
--     where owner_id is null or org_id is null)        as proposals_unassigned,
--   (select count(*) from public.contracts
--     where owner_id is null)                          as contracts_unassigned,
--   (select count(*) from public.service_requests
--     where assigned_to is null)                       as requests_unassigned,
--   (select count(*) from public.seller_leads
--     where assigned_to is null)                       as seller_leads_unassigned;
--
-- 4. Role-matrix spot check. Run as each test user (Supabase SQL editor
--    runs as postgres and bypasses RLS, so use the app / PostgREST with
--    that user's JWT, or set role + request.jwt.claims in a transaction):
--    member : select count(*) from public.crm_contacts;            -- 0
--             select count(*) from public.crm_contacts_visible
--               where estimated_value is not null;                 -- 0
--             select count(*) from public.contracts_visible
--               where final_amount is not null;                    -- 0
--             select count(*) from public.service_requests_visible
--               where form_data <> '{}'::jsonb
--                 and assigned_to = auth.uid();                    -- 0
--             select count(*) from public.seller_leads_visible;    -- 0
--             select count(*) from public.employees
--               where profile_id is distinct from auth.uid();       -- 0
--             select count(*) from public.profiles
--               where id <> auth.uid();                            -- 0
--    manager: select count(*) from public.crm_contacts
--               where owner_id is distinct from auth.uid();        -- 0
--             select count(*) from public.contracts_visible
--               where owner_id is distinct from auth.uid()
--                 and vendor_id is distinct from auth.uid()
--                 and client_id is distinct from auth.uid();       -- 0
--             select count(*) from public.employee_pay;            -- 0
--             select count(*) from public.employee_payments;       -- 0
--    admin  : counts match the base tables for their org, values present.
--    vendor : own contracts_visible rows present with final_amount;
--             other vendors' contracts absent.
--
-- End of 0016_visibility_roles.sql
