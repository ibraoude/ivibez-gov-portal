-- ============================================================================
-- 0024_contract_form.sql — contract form fields: entity classification,
-- location, payment terms, and provenance links (CRM contact / proposal /
-- contractor), plus auto-generated contract numbers.
-- Idempotent: safe to re-run. Run in ivibez-test first, then production.
-- Also appended to 0001_full_schema.sql so a fresh database gets it in
-- one run (the 0016 section there creates contracts_visible first; this
-- section then replaces it with the new columns appended at the end,
-- which CREATE OR REPLACE VIEW allows).
--
-- INSTALL ORDER: run AFTER 0023_contractor_login_link_repair.sql. Relies
-- on 0016_visibility_roles.sql (contracts_visible view +
-- visibility_contracts_visible_write() write-through function, both
-- recreated here) and on crm_contacts / proposals / contractors existing
-- (0004/0005).
--
-- WHAT CHANGES:
--   * contracts gains entity_type, entity_name, location, payment_terms,
--     source_crm_contact_id (FK crm_contacts), source_proposal_id (FK
--     proposals), contractor_id (FK contractors); all FKs ON DELETE
--     SET NULL so deleting a source record never deletes the contract.
--   * entity_type vocabulary: federal/state/county/city/school/
--     public_authority/military/commercial/individual/other (or NULL).
--     Backfilled from legacy gov_type (federal->federal, state->state,
--     local->city; a gov_type already in the vocabulary passes through,
--     anything else stays NULL).
--   * contract_number auto-generates as IVB-<year>-<6-digit sequence>
--     (public.contract_number_seq) when an INSERT leaves it NULL/blank,
--     and gov_type is synced from entity_type when gov_type is
--     NULL/blank, so legacy gov_type readers keep working. The sequence
--     does not reset yearly; the year prefix is the insert year.
--   * Unique index on (org_id, contract_number). NOTE: creation fails
--     if duplicate (org_id, contract_number) pairs already exist —
--     check with the verification query at the end, renumber the
--     duplicates, re-run. Rows with org_id NULL are not constrained
--     against each other (NULLs are distinct in a unique index).
--   * source_type check: manual/service_request/request/crm/proposal.
--     No source_type check exists in 0001-0023 (checked); any other
--     check constraint mentioning source_type found on the live table
--     is dropped first, then contracts_source_type_check is added.
--     NOTE: adding it fails if existing rows hold other source_type
--     values — fix those rows and re-run. App code today writes only
--     'manual' and 'request'.
--   * contracts_visible: identical to the 0016 definition with the
--     seven new columns APPENDED at the end, plus contractor
--     visibility — a contractor whose contractors.profile_id =
--     auth.uid() sees contracts where contractor_id points at them.
--     final_amount masking is unchanged (vendor/client roles still see
--     it; 0023 sets linked contractor profiles to role 'vendor').
--     The 0020 client_email/client_approval_* columns remain NOT in
--     the view, exactly as in 0016.
--   * visibility_contracts_visible_write(): 0016 body with the new
--     columns added to its INSERT and UPDATE. Authorization clauses
--     are unchanged — contractor access through the view is read-only;
--     base-table RLS and can_access_contract() are NOT widened here,
--     so contractor sub-rows (files/payments) still follow 0016.
--
-- contract_number, source_type and tracking_id are NOT NULL in 0001.
-- The BEFORE INSERT trigger fills contract_number before the NOT NULL
-- check runs, so inserts may omit it; source_type and tracking_id must
-- still be supplied by the caller, as today.
-- ============================================================================


-- ============================================================================
-- 1. New columns + foreign keys
-- ============================================================================

alter table public.contracts
  add column if not exists entity_type text;
alter table public.contracts
  add column if not exists entity_name text;
alter table public.contracts
  add column if not exists location text;
alter table public.contracts
  add column if not exists payment_terms text;
alter table public.contracts
  add column if not exists source_crm_contact_id uuid;
alter table public.contracts
  add column if not exists source_proposal_id uuid;
alter table public.contracts
  add column if not exists contractor_id uuid;

-- FKs added by name if missing (also repairs a partial earlier run that
-- added a column without its FK).
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'contracts_source_crm_contact_id_fkey'
      and conrelid = 'public.contracts'::regclass
  ) then
    alter table public.contracts
      add constraint contracts_source_crm_contact_id_fkey
      foreign key (source_crm_contact_id)
      references public.crm_contacts(id) on delete set null;
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'contracts_source_proposal_id_fkey'
      and conrelid = 'public.contracts'::regclass
  ) then
    alter table public.contracts
      add constraint contracts_source_proposal_id_fkey
      foreign key (source_proposal_id)
      references public.proposals(id) on delete set null;
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'contracts_contractor_id_fkey'
      and conrelid = 'public.contracts'::regclass
  ) then
    alter table public.contracts
      add constraint contracts_contractor_id_fkey
      foreign key (contractor_id)
      references public.contractors(id) on delete set null;
  end if;
end $$;

create index if not exists idx_contracts_source_crm_contact_id
  on public.contracts(source_crm_contact_id);
create index if not exists idx_contracts_source_proposal_id
  on public.contracts(source_proposal_id);
create index if not exists idx_contracts_contractor_id
  on public.contracts(contractor_id);


-- ============================================================================
-- 2. entity_type backfill + vocabulary checks
-- ============================================================================
-- Only fills rows where entity_type is still NULL, so re-running never
-- overwrites a value set through the form.

update public.contracts
set entity_type = case lower(btrim(gov_type))
    when 'federal' then 'federal'
    when 'state' then 'state'
    when 'local' then 'city'
    when 'county' then 'county'
    when 'city' then 'city'
    when 'school' then 'school'
    when 'public_authority' then 'public_authority'
    when 'military' then 'military'
    when 'commercial' then 'commercial'
    when 'individual' then 'individual'
    when 'other' then 'other'
    else null
  end
where entity_type is null
  and gov_type is not null
  and btrim(gov_type) <> '';

do $$
declare
  r record;
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'contracts_entity_type_check'
      and conrelid = 'public.contracts'::regclass
  ) then
    alter table public.contracts
      add constraint contracts_entity_type_check
      check (entity_type is null
             or entity_type in ('federal','state','county','city',
                                'school','public_authority','military',
                                'commercial','individual','other'));
  end if;

  -- Drop any pre-existing check on source_type under another name
  -- (none in 0001-0023; this covers dashboard-created ones), then add
  -- the canonical one. Re-running drops nothing: our own constraint
  -- name is excluded and the add is guarded.
  for r in
    select conname from pg_constraint
    where conrelid = 'public.contracts'::regclass
      and contype = 'c'
      and conname <> 'contracts_source_type_check'
      and pg_get_constraintdef(oid) ilike '%source_type%'
  loop
    execute format('alter table public.contracts drop constraint %I',
                   r.conname);
  end loop;

  if not exists (
    select 1 from pg_constraint
    where conname = 'contracts_source_type_check'
      and conrelid = 'public.contracts'::regclass
  ) then
    alter table public.contracts
      add constraint contracts_source_type_check
      check (source_type in ('manual','service_request','request',
                             'crm','proposal'));
  end if;
end $$;


-- ============================================================================
-- 3. Contract-number sequence + BEFORE INSERT defaults
-- ============================================================================
-- SECURITY DEFINER so nextval works for every inserting role without
-- granting sequence usage to authenticated; the trigger is the only
-- intended caller.

create sequence if not exists public.contract_number_seq;
grant usage, select on sequence public.contract_number_seq to service_role;

create or replace function public.contracts_before_insert_defaults()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.contract_number is null or btrim(new.contract_number) = '' then
    new.contract_number := 'IVB-' || to_char(now(), 'YYYY') || '-'
      || lpad(nextval('public.contract_number_seq')::text, 6, '0');
  end if;
  -- Keep legacy gov_type populated from the new field (blank counts as
  -- unset: the old form submitted '').
  new.gov_type := coalesce(nullif(btrim(new.gov_type), ''), new.entity_type);
  return new;
end $$;

revoke all on function public.contracts_before_insert_defaults() from public;

drop trigger if exists trg_contracts_before_insert_defaults
  on public.contracts;
create trigger trg_contracts_before_insert_defaults
  before insert on public.contracts
  for each row execute function public.contracts_before_insert_defaults();

-- One contract number per org. See header note on pre-existing
-- duplicates and NULL org_id.
create unique index if not exists idx_contracts_org_contract_number_unique
  on public.contracts(org_id, contract_number);


-- ============================================================================
-- 4. contracts_visible view (0016 definition + appended columns +
--    contractor visibility)
-- ============================================================================
-- Column order: the 0016 columns in their exact 0016 order, then the
-- seven new columns appended. Not security_invoker, same as 0016: the
-- view owner reads the base table and this WHERE is the authorization.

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
  c.updated_at,
  c.entity_type,
  c.entity_name,
  c.location,
  c.payment_terms,
  c.source_crm_contact_id,
  c.source_proposal_id,
  c.contractor_id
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


-- ============================================================================
-- 5. Write-through function (0016 body + new columns), trigger, grants
-- ============================================================================
-- Authorization and final_amount masking are verbatim from 0016; the
-- only change is the seven new columns in the INSERT column/value lists
-- and the UPDATE set list. An INSERT through the view that omits
-- contract_number gets the auto-generated number from the section 3
-- trigger, and the select-back returns it.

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
    insert into public.contracts (id, org_id, owner_id, vendor_id, client_id, service_request_id, source_request_id, source_type, contract_number, tracking_id, title, description, contract_description, gov_type, status, admin_status, completion_status, progress_percentage, final_amount, payment_status, approved_for_payment, deliverables_submitted, period_of_performance, period_start, period_end, submitted_at, awarded_at, awarded_by, approved_by, admin_reviewed_at, admin_reviewed_by, reviewed_at, owner_approved_at, owner_approved_by, paid_at, paid_by, last_updated, created_at, updated_at, entity_type, entity_name, location, payment_terms, source_crm_contact_id, source_proposal_id, contractor_id)
    values (new.id, new.org_id, new.owner_id, new.vendor_id, new.client_id, new.service_request_id, new.source_request_id, new.source_type, new.contract_number, new.tracking_id, new.title, new.description, new.contract_description, new.gov_type, new.status, new.admin_status, new.completion_status, new.progress_percentage, new.final_amount, new.payment_status, new.approved_for_payment, new.deliverables_submitted, new.period_of_performance, new.period_start, new.period_end, new.submitted_at, new.awarded_at, new.awarded_by, new.approved_by, new.admin_reviewed_at, new.admin_reviewed_by, new.reviewed_at, new.owner_approved_at, new.owner_approved_by, new.paid_at, new.paid_by, new.last_updated, new.created_at, new.updated_at, new.entity_type, new.entity_name, new.location, new.payment_terms, new.source_crm_contact_id, new.source_proposal_id, new.contractor_id);
    select * into new from public.contracts_visible where id = new.id;
    return new;
  elsif tg_op = 'UPDATE' then
    if not (public.is_platform_admin() or (old.org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() in ('manager','member') and old.owner_id = auth.uid()))) or (public.current_role_name() = 'vendor' and old.vendor_id = auth.uid())) then
      raise exception 'not permitted to update this contracts row' using errcode = '42501';
    end if;
    update public.contracts set org_id = new.org_id, owner_id = new.owner_id, vendor_id = new.vendor_id, client_id = new.client_id, service_request_id = new.service_request_id, source_request_id = new.source_request_id, source_type = new.source_type, contract_number = new.contract_number, tracking_id = new.tracking_id, title = new.title, description = new.description, contract_description = new.contract_description, gov_type = new.gov_type, status = new.status, admin_status = new.admin_status, completion_status = new.completion_status, progress_percentage = new.progress_percentage, final_amount = case when public.is_platform_admin() or public.current_role_name() in ('owner','admin','manager','vendor','client') then new.final_amount else final_amount end, payment_status = new.payment_status, approved_for_payment = new.approved_for_payment, deliverables_submitted = new.deliverables_submitted, period_of_performance = new.period_of_performance, period_start = new.period_start, period_end = new.period_end, submitted_at = new.submitted_at, awarded_at = new.awarded_at, awarded_by = new.awarded_by, approved_by = new.approved_by, admin_reviewed_at = new.admin_reviewed_at, admin_reviewed_by = new.admin_reviewed_by, reviewed_at = new.reviewed_at, owner_approved_at = new.owner_approved_at, owner_approved_by = new.owner_approved_by, paid_at = new.paid_at, paid_by = new.paid_by, last_updated = now(), created_at = new.created_at, updated_at = now(), entity_type = new.entity_type, entity_name = new.entity_name, location = new.location, payment_terms = new.payment_terms, source_crm_contact_id = new.source_crm_contact_id, source_proposal_id = new.source_proposal_id, contractor_id = new.contractor_id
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

-- Re-apply 0016 view grants (select in its section 3, insert/update/
-- delete at the end of its section 7); anon gets nothing.
revoke all on public.contracts_visible from public, anon;
grant select, insert, update, delete on public.contracts_visible
  to authenticated, service_role;


-- ============================================================================
-- Verification (run after, in ivibez-test first):
--   -- new columns present:
--   select column_name, data_type from information_schema.columns
--    where table_schema = 'public' and table_name = 'contracts'
--      and column_name in ('entity_type','entity_name','location',
--        'payment_terms','source_crm_contact_id','source_proposal_id',
--        'contractor_id')
--    order by column_name;
--   -- backfill sanity (entity_type should be set wherever gov_type
--   -- was federal/state/local):
--   select gov_type, entity_type, count(*) from public.contracts
--    group by 1, 2 order by 1, 2;
--   -- source_type values all in the new vocabulary:
--   select source_type, count(*) from public.contracts group by 1;
--   -- no duplicate contract numbers per org (expect no rows; also run
--   -- BEFORE applying if the unique index creation fails):
--   select org_id, contract_number, count(*) from public.contracts
--    where org_id is not null
--    group by 1, 2 having count(*) > 1;
--   -- auto-number + gov_type sync (in a transaction, roll back):
--   -- begin;
--   -- insert into public.contracts (source_type, tracking_id, entity_type)
--   -- values ('manual', 'test-0024', 'county')
--   -- returning contract_number, gov_type;  -- IVB-<year>-000001-ish, county
--   -- rollback;
--   -- view columns: 0016 order with the seven new ones last:
--   select column_name from information_schema.columns
--    where table_schema = 'public' and table_name = 'contracts_visible'
--    order by ordinal_position;
-- End of 0024_contract_form.sql
-- ============================================================================
