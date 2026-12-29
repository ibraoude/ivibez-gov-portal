-- ============================================================================
-- 0032_quote_profit_tracking.sql — client quotes separate from contract
-- total and contractor cost, plus per-contract profitability.
-- Idempotent: safe to re-run. Run in ivibez-test first, then production.
-- INSTALL ORDER: after 0031 (and therefore after 0026 budget_amount /
-- scope-amount application, 0020 client_access_links, 0029 link columns,
-- 0030 contracts_visible + own-id visibility). Parent appends this file
-- to 0001_full_schema.sql; this file does not edit it.
--
-- The three money concepts this migration keeps apart:
--   * client_quotes.amount        = the CLIENT PRICE (what we quote the
--                                   client). A quote may differ from both
--                                   the client's original budget and the
--                                   final contract total.
--   * contracts.final_amount      = the CONTRACT TOTAL, including every
--                                   approved scope change whose price_impact
--                                   was applied (0026/0027). Unchanged here.
--   * contracts.contractor_cost_amount
--                                 = the PLANNED agreed contractor cost
--                                   (what we expect to pay the contractor).
--                                   Actual payout is tracked separately in
--                                   contract_payments / contractor_assignments.
--   * contracts.original_budget_amount
--                                 = snapshot of the client's original budget
--                                   (backfilled from the linked service
--                                   request's budget_amount, 0026).
--
-- VISIBILITY (standing rules):
--   admin (platform / org owner+admin) = all quotes + all profit rows.
--   manager = only quotes assigned to / created by them, and profit rows
--             only for contracts they own (contracts.owner_id = them).
--   employee (member) = NO quotes, NO profit rows, and contractor cost /
--             original budget masked to NULL in contracts_visible.
--   client = own quote only (client_id or profile-email match), and only
--            once it has been sent (never a draft). Clients never see
--            contractor cost or profit: contract_profitability returns
--            zero rows for them and the cost columns are masked above.
--   contractor/vendor = NO quotes, NO profit rows, cost masked. A vendor
--            also cannot write the cost/quote-link columns on their own
--            contract (guard trigger, section 5).
--
-- Helpers used (verified signatures, all no-arg): is_platform_admin()
-- (0015), current_org_id() / current_role_name() (0001),
-- is_org_admin() = role in ('owner','admin') (0015), is_service_role().
-- ============================================================================


-- ============================================================================
-- 1. client_quotes
-- ============================================================================
-- quote_number is auto-generated Q-YYYY-000001 by trigger + sequence
-- (section 2). The sequence is global (not reset per year), so the year
-- is the issue year and the number keeps counting across years.
-- All links are ON DELETE SET NULL: deleting a request/contact/contract/
-- profile must not delete the quote history. org_id cascades with the
-- organization, like every other org table.

create sequence if not exists public.client_quotes_quote_number_seq;

create table if not exists public.client_quotes (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete cascade,
  quote_number text,
  service_request_id uuid
    references public.service_requests(id) on delete set null,
  crm_contact_id uuid
    references public.crm_contacts(id) on delete set null,
  contract_id uuid
    references public.contracts(id) on delete set null,
  client_id uuid
    references public.profiles(id) on delete set null,
  client_email text,
  client_name text,
  title text,
  scope text,
  amount numeric(14,2) not null default 0,
  status text not null default 'draft',
  valid_until date,
  sent_at timestamptz,
  decided_at timestamptz,
  decision_note text,
  created_by uuid
    references public.profiles(id) on delete set null,
  assigned_to uuid
    references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint client_quotes_quote_number_key unique (quote_number),
  constraint client_quotes_amount_check check (amount >= 0),
  constraint client_quotes_status_check
    check (status in ('draft','sent','approved','declined','expired',
                      'converted'))
);

-- Same columns for a pre-existing table (partial earlier run).
alter table public.client_quotes
  add column if not exists org_id uuid,
  add column if not exists quote_number text,
  add column if not exists service_request_id uuid,
  add column if not exists crm_contact_id uuid,
  add column if not exists contract_id uuid,
  add column if not exists client_id uuid,
  add column if not exists client_email text,
  add column if not exists client_name text,
  add column if not exists title text,
  add column if not exists scope text,
  add column if not exists amount numeric(14,2) default 0,
  add column if not exists status text default 'draft',
  add column if not exists valid_until date,
  add column if not exists sent_at timestamptz,
  add column if not exists decided_at timestamptz,
  add column if not exists decision_note text,
  add column if not exists created_by uuid,
  add column if not exists assigned_to uuid,
  add column if not exists created_at timestamptz default now(),
  add column if not exists updated_at timestamptz default now();

-- Constraints for a pre-existing table that lacks them (add once). The
-- status/amount checks fail loudly if existing rows hold other values —
-- fix those rows and re-run, same as 0020's approval-status checks.
do $$
begin
  if not exists (select 1 from pg_constraint
                 where conname = 'client_quotes_org_id_fkey'
                   and conrelid = 'public.client_quotes'::regclass) then
    alter table public.client_quotes
      add constraint client_quotes_org_id_fkey
      foreign key (org_id) references public.organizations(id)
      on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'client_quotes_service_request_id_fkey'
                   and conrelid = 'public.client_quotes'::regclass) then
    alter table public.client_quotes
      add constraint client_quotes_service_request_id_fkey
      foreign key (service_request_id)
      references public.service_requests(id) on delete set null;
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'client_quotes_crm_contact_id_fkey'
                   and conrelid = 'public.client_quotes'::regclass) then
    alter table public.client_quotes
      add constraint client_quotes_crm_contact_id_fkey
      foreign key (crm_contact_id) references public.crm_contacts(id)
      on delete set null;
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'client_quotes_contract_id_fkey'
                   and conrelid = 'public.client_quotes'::regclass) then
    alter table public.client_quotes
      add constraint client_quotes_contract_id_fkey
      foreign key (contract_id) references public.contracts(id)
      on delete set null;
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'client_quotes_client_id_fkey'
                   and conrelid = 'public.client_quotes'::regclass) then
    alter table public.client_quotes
      add constraint client_quotes_client_id_fkey
      foreign key (client_id) references public.profiles(id)
      on delete set null;
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'client_quotes_created_by_fkey'
                   and conrelid = 'public.client_quotes'::regclass) then
    alter table public.client_quotes
      add constraint client_quotes_created_by_fkey
      foreign key (created_by) references public.profiles(id)
      on delete set null;
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'client_quotes_assigned_to_fkey'
                   and conrelid = 'public.client_quotes'::regclass) then
    alter table public.client_quotes
      add constraint client_quotes_assigned_to_fkey
      foreign key (assigned_to) references public.profiles(id)
      on delete set null;
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'client_quotes_quote_number_key'
                   and conrelid = 'public.client_quotes'::regclass) then
    alter table public.client_quotes
      add constraint client_quotes_quote_number_key unique (quote_number);
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'client_quotes_amount_check'
                   and conrelid = 'public.client_quotes'::regclass) then
    alter table public.client_quotes
      add constraint client_quotes_amount_check check (amount >= 0);
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'client_quotes_status_check'
                   and conrelid = 'public.client_quotes'::regclass) then
    alter table public.client_quotes
      add constraint client_quotes_status_check
      check (status in ('draft','sent','approved','declined','expired',
                         'converted'));
  end if;
end $$;

create index if not exists idx_client_quotes_org_status
  on public.client_quotes(org_id, status);
create index if not exists idx_client_quotes_service_request_id
  on public.client_quotes(service_request_id)
  where service_request_id is not null;
create index if not exists idx_client_quotes_crm_contact_id
  on public.client_quotes(crm_contact_id)
  where crm_contact_id is not null;
create index if not exists idx_client_quotes_contract_id
  on public.client_quotes(contract_id)
  where contract_id is not null;
create index if not exists idx_client_quotes_client_email
  on public.client_quotes(lower(client_email))
  where client_email is not null;
create index if not exists idx_client_quotes_client_id
  on public.client_quotes(client_id) where client_id is not null;
create index if not exists idx_client_quotes_assigned_to
  on public.client_quotes(assigned_to) where assigned_to is not null;
create index if not exists idx_client_quotes_created_by
  on public.client_quotes(created_by) where created_by is not null;

comment on table public.client_quotes is
  'Client price quotes (0032). amount = what the CLIENT pays, separate from contracts.final_amount (contract total incl. approved scope) and contracts.contractor_cost_amount (planned contractor cost). Clients see only their own sent-or-later quote; contractors/employees see none.';
comment on column public.client_quotes.amount is
  'Client quote price. Immutable for non-admins once status is approved/converted (guard trigger).';
comment on column public.client_quotes.status is
  'draft | sent | approved | declined | expired | converted (converted = approved quote linked to a contract).';

-- RLS: platform admin all; org admin all in org; manager assigned/created
-- in org; client own non-draft only. Member/vendor/auditor get nothing
-- (the client clause explicitly excludes those roles, so an employee or
-- contractor account that happens to share the client email/id still
-- cannot read quotes — client access is for client/viewer identities).
alter table public.client_quotes enable row level security;
revoke all on public.client_quotes from public, anon;
grant select, insert, update, delete
  on public.client_quotes to authenticated;
grant all on public.client_quotes to service_role;
revoke all on sequence public.client_quotes_quote_number_seq
  from public, anon;
grant usage, select on sequence public.client_quotes_quote_number_seq
  to authenticated, service_role;

drop policy if exists client_quotes_select on public.client_quotes;
create policy client_quotes_select on public.client_quotes
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and (assigned_to = auth.uid()
                           or created_by = auth.uid()))))
         or (status in ('sent','approved','declined','expired','converted')
             and coalesce(public.current_role_name(), 'client')
                   not in ('member','vendor','auditor')
             and (client_id = auth.uid()
                  or (client_email is not null
                      and btrim(client_email) <> ''
                      and lower(client_email) = lower(coalesce(
                        (select p.email from public.profiles p
                          where p.id = auth.uid()), ''))))));

-- Writes are staff-only. Manager scope is assigned_to/created_by = self
-- on BOTH the old row (USING) and the new row (WITH CHECK), so a manager
-- cannot take over someone else's quote; they can reassign assigned_to
-- only while they remain the creator (created_by is pinned by the guard
-- trigger for non-admins).
drop policy if exists client_quotes_insert on public.client_quotes;
create policy client_quotes_insert on public.client_quotes
  for insert to authenticated
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id()
                  and (public.is_org_admin()
                       or (public.current_role_name() = 'manager'
                           and (assigned_to = auth.uid()
                                or created_by = auth.uid())))));

drop policy if exists client_quotes_update on public.client_quotes;
create policy client_quotes_update on public.client_quotes
  for update to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and (assigned_to = auth.uid()
                           or created_by = auth.uid())))))
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id()
                  and (public.is_org_admin()
                       or (public.current_role_name() = 'manager'
                           and (assigned_to = auth.uid()
                                or created_by = auth.uid())))));

drop policy if exists client_quotes_delete on public.client_quotes;
create policy client_quotes_delete on public.client_quotes
  for delete to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and (assigned_to = auth.uid()
                           or created_by = auth.uid())))));


-- ============================================================================
-- 2. Quote guard trigger: numbering + stamps + approved-amount lock
-- ============================================================================
-- Light-touch by design (no full transition state machine — the send /
-- decide / convert flows already guard their own transitions):
--   * INSERT: quote_number generated when blank; created_by defaults to
--     the caller and a non-admin cannot forge someone else as creator;
--     sent_at/decided_at stamped from the starting status.
--   * UPDATE: updated_at always; quote_number, org_id and created_by are
--     immutable for non-admins; amount is immutable for non-admins once
--     the quote is approved/converted (an admin can still correct it, or
--     duplicate the quote and re-approve). Moving INTO 'sent' stamps
--     sent_at and clears any earlier decision (resend after decline /
--     expiry); moving into approved/declined stamps decided_at.
-- Service role / SQL editor (auth.uid() null or service_role JWT) and
-- platform/org admins bypass the immutability locks, not the stamps.

create or replace function public.client_quotes_guard()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_is_admin boolean;
begin
  v_is_admin := auth.uid() is null
                or public.is_service_role()
                or public.is_platform_admin()
                or (coalesce(new.org_id,
                             case when tg_op = 'UPDATE'
                                  then old.org_id end)
                      = public.current_org_id()
                    and public.is_org_admin());

  if tg_op = 'INSERT' then
    new.status := coalesce(new.status, 'draft');
    new.amount := coalesce(new.amount, 0);
    new.created_at := coalesce(new.created_at, now());
    new.updated_at := coalesce(new.updated_at, now());
    if new.quote_number is null or btrim(new.quote_number) = '' then
      new.quote_number :=
        'Q-' || to_char(now(), 'YYYY') || '-'
        || lpad(nextval('public.client_quotes_quote_number_seq')::text,
                6, '0');
    end if;
    if auth.uid() is not null and not v_is_admin then
      if new.created_by is not null
         and new.created_by is distinct from auth.uid() then
        raise exception 'created_by must be the quote creator'
          using errcode = '42501';
      end if;
      new.created_by := coalesce(new.created_by, auth.uid());
    end if;
    if new.status = 'sent' then
      new.sent_at := coalesce(new.sent_at, now());
    elsif new.status in ('approved','declined','converted') then
      new.decided_at := coalesce(new.decided_at, now());
    end if;
    return new;
  end if;

  -- UPDATE.
  new.updated_at := now();
  if not v_is_admin then
    if new.quote_number is distinct from old.quote_number
       or new.org_id is distinct from old.org_id
       or new.created_by is distinct from old.created_by then
      raise exception
        'only an owner/admin can change quote number, organization, or creator'
        using errcode = '42501';
    end if;
    if old.status in ('approved','converted')
       and new.amount is distinct from old.amount then
      raise exception
        'quote amount is locked once approved; duplicate the quote to change the price'
        using errcode = '42501';
    end if;
  end if;
  if new.quote_number is null or btrim(new.quote_number) = '' then
    new.quote_number :=
      'Q-' || to_char(now(), 'YYYY') || '-'
      || lpad(nextval('public.client_quotes_quote_number_seq')::text,
              6, '0');
  end if;
  if new.status = 'sent' and old.status is distinct from 'sent' then
    -- Fresh send or resend after decline/expiry: new sent stamp, and the
    -- earlier decision no longer describes this quote.
    new.sent_at := coalesce(new.sent_at, now());
    if old.status in ('declined','expired','approved','converted') then
      new.sent_at := now();
      new.decided_at := null;
      new.decision_note := null;
    end if;
  elsif new.status in ('approved','declined')
        and old.status is distinct from new.status then
    new.decided_at := coalesce(new.decided_at, now());
  elsif new.status = 'converted'
        and old.status is distinct from 'converted' then
    new.decided_at := coalesce(new.decided_at, now());
  end if;
  return new;
end $$;
revoke all on function public.client_quotes_guard() from public;
drop trigger if exists trg_client_quotes_guard on public.client_quotes;
create trigger trg_client_quotes_guard
  before insert or update on public.client_quotes
  for each row execute function public.client_quotes_guard();


-- ============================================================================
-- 3. contracts: planned contractor cost, quote link, original budget
-- ============================================================================
-- client_quote_id starts NULL for every existing contract (no backfill:
-- which quote priced an old contract is a human decision — link it from
-- the quote panel / convert flow). original_budget_amount is backfilled
-- once from the linked request; re-running only fills rows still NULL,
-- so a later manual correction is never overwritten.

alter table public.contracts
  add column if not exists contractor_cost_amount numeric(14,2),
  add column if not exists client_quote_id uuid,
  add column if not exists original_budget_amount numeric(14,2);

do $$
begin
  if not exists (select 1 from pg_constraint
                 where conname = 'contracts_client_quote_id_fkey'
                   and conrelid = 'public.contracts'::regclass) then
    alter table public.contracts
      add constraint contracts_client_quote_id_fkey
      foreign key (client_quote_id) references public.client_quotes(id)
      on delete set null;
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'contracts_contractor_cost_amount_check'
                   and conrelid = 'public.contracts'::regclass) then
    alter table public.contracts
      add constraint contracts_contractor_cost_amount_check
      check (contractor_cost_amount is null
             or contractor_cost_amount >= 0);
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'contracts_original_budget_amount_check'
                   and conrelid = 'public.contracts'::regclass) then
    alter table public.contracts
      add constraint contracts_original_budget_amount_check
      check (original_budget_amount is null
             or original_budget_amount >= 0);
  end if;
end $$;

create index if not exists idx_contracts_client_quote_id
  on public.contracts(client_quote_id) where client_quote_id is not null;

-- Linked request = source_request_id first, then service_request_id
-- (same precedence as BusinessReports and contract_profitability).
update public.contracts c
set original_budget_amount = r.budget_amount
from public.service_requests r
where c.original_budget_amount is null
  and r.id = coalesce(c.source_request_id, c.service_request_id)
  and r.budget_amount is not null;

comment on column public.contracts.final_amount is
  'Contract total including approved scope changes applied by 0026/0027. This is NOT the client quote price (client_quotes.amount) and NOT the contractor cost (contractor_cost_amount).';
comment on column public.contracts.contractor_cost_amount is
  'Planned agreed contractor cost (0032): what we expect to pay the contractor. Actual payout lives in contract_payments / contractor_assignments. Admin/manager only — masked in contracts_visible, never shown to client/contractor/employee.';
comment on column public.contracts.client_quote_id is
  'The client_quotes row that priced this contract (0032), if linked. The quote amount is the client price; final_amount remains the contract total incl. approved scope.';
comment on column public.contracts.original_budget_amount is
  'Snapshot of the client''s original budget (0032), backfilled from the linked service request budget_amount. Compare with quote amount / final_amount for budget variance. Admin/manager only — masked in contracts_visible.';


-- ============================================================================
-- 4. timesheets.contract_id (labor attribution) + access-link 'quote'
-- ============================================================================
-- Nullable, ON DELETE SET NULL (labor history survives a contract
-- delete), same as expenses/contractor_assignments in 0026. Existing
-- rows stay unlinked until someone attributes them; profitability only
-- counts approved/paid WORK entries linked to the contract.

alter table public.timesheets
  add column if not exists contract_id uuid;

do $$
begin
  if not exists (select 1 from pg_constraint
                 where conname = 'timesheets_contract_id_fkey'
                   and conrelid = 'public.timesheets'::regclass) then
    alter table public.timesheets
      add constraint timesheets_contract_id_fkey
      foreign key (contract_id) references public.contracts(id)
      on delete set null;
  end if;
end $$;

create index if not exists idx_timesheets_contract_id
  on public.timesheets(contract_id) where contract_id is not null;

comment on column public.timesheets.contract_id is
  'Contract this labor belongs to (0032), for contract_profitability labor cost. Only approved/paid work entries count.';

-- Signed-link parity for quotes: a client can approve/decline from the
-- emailed link with no account, same as contract/proposal/document.
-- Current list verified in 0020 (0029 did not change it):
-- service_request | contract | proposal | client_document -> + quote.
-- Drop + recreate is idempotent; existing rows keep validating because
-- the new list is a superset.
do $$
begin
  if exists (select 1 from pg_constraint
             where conname = 'client_access_links_resource_type_check'
               and conrelid = 'public.client_access_links'::regclass) then
    alter table public.client_access_links
      drop constraint client_access_links_resource_type_check;
  end if;
  alter table public.client_access_links
    add constraint client_access_links_resource_type_check
    check (resource_type in ('service_request','contract','proposal',
                             'client_document','quote'));
end $$;


-- ============================================================================
-- 5. contracts_visible: 0030 definition + masked cost/budget columns
-- ============================================================================
-- EXACT 0030 body and column order, with three columns APPENDED (create
-- or replace view can only append): contractor_cost_amount and
-- original_budget_amount masked to platform admin / org admin / manager
-- of the contract's org (NULL for member, vendor/contractor, client,
-- auditor, viewer — even on their own contract), client_quote_id plain
-- (an id, not a dollar value; the quote row itself is RLS-gated).
-- Grants preserved from 0030: no anon/public, CRUD for authenticated
-- (writes go through the INSTEAD OF trigger below).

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
  c.crm_contact_id,
  case when public.is_platform_admin()
         or (c.org_id = public.current_org_id()
             and (public.is_org_admin()
                  or public.current_role_name() = 'manager'))
       then c.contractor_cost_amount end as contractor_cost_amount,
  c.client_quote_id,
  case when public.is_platform_admin()
         or (c.org_id = public.current_org_id()
             and (public.is_org_admin()
                  or public.current_role_name() = 'manager'))
       then c.original_budget_amount end as original_budget_amount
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

revoke all on public.contracts_visible from public, anon;
grant select, insert, update, delete
  on public.contracts_visible to authenticated, service_role;

-- Write-through trigger: the 0029 body ENUMERATES every column (it is
-- not a generic row copy), so without this update the three new columns
-- would be read-only through the view — inserts/updates via
-- contracts_visible would silently drop them. Same body + the new
-- columns, staff-gated exactly like client_email/crm_contact_id: only
-- platform admin or owner/admin/manager writes them; a member/vendor/
-- client view write preserves the stored values (never wipes them with
-- the masked NULL they were shown).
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
    insert into public.contracts (id, org_id, owner_id, vendor_id, client_id, service_request_id, source_request_id, source_type, contract_number, tracking_id, title, description, contract_description, gov_type, status, admin_status, completion_status, progress_percentage, final_amount, payment_status, approved_for_payment, deliverables_submitted, period_of_performance, period_start, period_end, submitted_at, awarded_at, awarded_by, approved_by, admin_reviewed_at, admin_reviewed_by, reviewed_at, owner_approved_at, owner_approved_by, paid_at, paid_by, last_updated, created_at, updated_at, entity_type, entity_name, location, payment_terms, source_crm_contact_id, source_proposal_id, contractor_id, client_email, client_approval_status, client_approved_at, client_approval_note, crm_contact_id, contractor_cost_amount, client_quote_id, original_budget_amount)
    values (new.id, new.org_id, new.owner_id, new.vendor_id, new.client_id, new.service_request_id, new.source_request_id, new.source_type, new.contract_number, new.tracking_id, new.title, new.description, new.contract_description, new.gov_type, new.status, new.admin_status, new.completion_status, new.progress_percentage, new.final_amount, new.payment_status, new.approved_for_payment, new.deliverables_submitted, new.period_of_performance, new.period_start, new.period_end, new.submitted_at, new.awarded_at, new.awarded_by, new.approved_by, new.admin_reviewed_at, new.admin_reviewed_by, new.reviewed_at, new.owner_approved_at, new.owner_approved_by, new.paid_at, new.paid_by, new.last_updated, new.created_at, new.updated_at, new.entity_type, new.entity_name, new.location, new.payment_terms, new.source_crm_contact_id, new.source_proposal_id, new.contractor_id, new.client_email, new.client_approval_status, new.client_approved_at, new.client_approval_note, new.crm_contact_id,
      case when public.is_platform_admin() or public.current_role_name() in ('owner','admin','manager') then new.contractor_cost_amount else null end,
      case when public.is_platform_admin() or public.current_role_name() in ('owner','admin','manager') then new.client_quote_id else null end,
      case when public.is_platform_admin() or public.current_role_name() in ('owner','admin','manager') then new.original_budget_amount else null end);
    select * into new from public.contracts_visible where id = new.id;
    return new;
  elsif tg_op = 'UPDATE' then
    if not (public.is_platform_admin() or (old.org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() in ('manager','member') and old.owner_id = auth.uid()))) or (public.current_role_name() = 'vendor' and old.vendor_id = auth.uid())) then
      raise exception 'not permitted to update this contracts row' using errcode = '42501';
    end if;
    update public.contracts set org_id = new.org_id, owner_id = new.owner_id, vendor_id = new.vendor_id, client_id = new.client_id, service_request_id = new.service_request_id, source_request_id = new.source_request_id, source_type = new.source_type, contract_number = new.contract_number, tracking_id = new.tracking_id, title = new.title, description = new.description, contract_description = new.contract_description, gov_type = new.gov_type, status = new.status, admin_status = new.admin_status, completion_status = new.completion_status, progress_percentage = new.progress_percentage, final_amount = case when public.is_platform_admin() or public.current_role_name() in ('owner','admin','manager','vendor','client') then new.final_amount else final_amount end, payment_status = new.payment_status, approved_for_payment = new.approved_for_payment, deliverables_submitted = new.deliverables_submitted, period_of_performance = new.period_of_performance, period_start = new.period_start, period_end = new.period_end, submitted_at = new.submitted_at, awarded_at = new.awarded_at, awarded_by = new.awarded_by, approved_by = new.approved_by, admin_reviewed_at = new.admin_reviewed_at, admin_reviewed_by = new.admin_reviewed_by, reviewed_at = new.reviewed_at, owner_approved_at = new.owner_approved_at, owner_approved_by = new.owner_approved_by, paid_at = new.paid_at, paid_by = new.paid_by, last_updated = now(), created_at = new.created_at, updated_at = now(), entity_type = new.entity_type, entity_name = new.entity_name, location = new.location, payment_terms = new.payment_terms, source_crm_contact_id = new.source_crm_contact_id, source_proposal_id = new.source_proposal_id, contractor_id = new.contractor_id,
    client_email = case when public.current_role_name() in ('owner','admin','manager') or public.is_platform_admin() then new.client_email else client_email end,
    client_approval_status = client_approval_status,
    client_approved_at = client_approved_at,
    client_approval_note = client_approval_note,
    crm_contact_id = case when public.current_role_name() in ('owner','admin','manager') or public.is_platform_admin() then new.crm_contact_id else crm_contact_id end,
    contractor_cost_amount = case when public.current_role_name() in ('owner','admin','manager') or public.is_platform_admin() then new.contractor_cost_amount else contractor_cost_amount end,
    client_quote_id = case when public.current_role_name() in ('owner','admin','manager') or public.is_platform_admin() then new.client_quote_id else client_quote_id end,
    original_budget_amount = case when public.current_role_name() in ('owner','admin','manager') or public.is_platform_admin() then new.original_budget_amount else original_budget_amount end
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

-- Base-table guard: 0016 body + the new columns. RLS lets a vendor /
-- linked contractor UPDATE their own contract (progress flow) and a
-- member update an assigned one; without this they could rewrite the
-- planned contractor cost, the budget snapshot, or the quote link
-- blind. Only platform admin, org owner/admin, or a manager (RLS has
-- already scoped the manager to their own contract) may change them.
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
  if coalesce(public.current_role_name(), '') <> 'manager'
     and (new.contractor_cost_amount
            is distinct from old.contractor_cost_amount
          or new.original_budget_amount
            is distinct from old.original_budget_amount
          or new.client_quote_id is distinct from old.client_quote_id) then
    raise exception
      'only an owner/admin/manager can change contractor cost, original budget, or the linked quote'
      using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.visibility_guard_contracts() from public;
drop trigger if exists trg_visibility_guard_contracts
  on public.contracts;
create trigger trg_visibility_guard_contracts
  before update on public.contracts
  for each row execute function public.visibility_guard_contracts();


-- ============================================================================
-- 6. contract_profitability: one row per contract, staff-scoped
-- ============================================================================
-- Rows ONLY for platform admin, org owner/admin (own org), or a manager
-- who owns the contract (contracts.owner_id = auth.uid()). Employee,
-- client, contractor/vendor, auditor and viewer get zero rows — the
-- WHERE clause is the authorization (view is deliberately NOT
-- security_invoker, same pattern as the *_visible views in 0016: the
-- view owner reads the base tables, including employee_pay, so a
-- manager sees the AGGREGATE labor cost of their own contract but never
-- an individual's pay rate).
--
-- Definitions (mirrored in lib/quotes/profit.ts computeProfit):
--   quote pick        approved/converted quote linked by
--                     contracts.client_quote_id or client_quotes.contract_id
--                     (client_quote_id link wins, then latest decided);
--                     else the latest SENT linked quote (shown for
--                     comparison, not counted as revenue). Draft /
--                     declined / expired quotes are never picked.
--   approved_scope    sum of price_impact for scope changes that are
--                     approved AND applied (amount_applied_at set, 0026).
--   revenue           approved/converted quote ? quote + approved_scope
--                     : contract total (final_amount, which already
--                     includes applied scope — adding it again would
--                     double-count). revenue_source says which.
--   payout            paid contract_payments; ONLY if none exist, paid
--                     contractor_assignments for the contract (status not
--                     cancelled, coalesce(payout_amount, amount)). Same
--                     no-double-count rule as BusinessReports: the same
--                     job tracked in both systems counts once.
--   expenses          approved/reimbursed expenses linked to contract.
--   labor             approved/paid WORK timesheets linked to contract,
--                     hours x employee_pay hourly rate. Salary/per-job/
--                     missing rates are excluded from labor_cost and
--                     reported in labor_unrated_hours (labor_hours is
--                     all approved work hours).
--   expected cost     coalesce(planned contractor cost, payout)
--                     + expenses + labor.
--   actual cost       payout + expenses + labor.
--   profit / margin   revenue - cost; margin_pct = profit / revenue x
--                     100, NULL when revenue <= 0.
--   budget variance   quote - original budget, revenue - original
--                     budget (NULL when either side is unknown).

create or replace view public.contract_profitability as
with base as (
  select
    c.id as contract_id,
    c.org_id,
    c.contract_number,
    c.title,
    c.entity_name,
    c.status,
    c.owner_id,
    coalesce(c.source_request_id, c.service_request_id)
      as service_request_id,
    coalesce(c.crm_contact_id, c.source_crm_contact_id,
             sr.crm_contact_id, q.crm_contact_id) as crm_contact_id,
    coalesce(c.original_budget_amount, sr.budget_amount)
      as original_budget,
    q.id as quote_id,
    q.quote_number,
    q.status as quote_status,
    q.amount as quote_amount,
    coalesce(sc.approved_scope_amount, 0) as approved_scope_amount,
    case when q.status in ('approved','converted')
         then coalesce(q.amount, 0)
              + coalesce(sc.approved_scope_amount, 0)
         else coalesce(c.final_amount, 0) end as revenue_amount,
    case when q.status in ('approved','converted')
         then 'approved_quote_plus_scope'
         else 'contract_total' end as revenue_source,
    c.final_amount as contract_total,
    c.contractor_cost_amount as contractor_cost_planned,
    case when coalesce(cp.paid_count, 0) > 0
         then coalesce(cp.paid_amount, 0)
         else coalesce(ca.paid_amount, 0) end as contractor_payout_paid,
    coalesce(ex.expenses_approved, 0) as expenses_approved,
    coalesce(lb.labor_cost, 0) as labor_cost,
    coalesce(lb.labor_hours, 0) as labor_hours,
    coalesce(lb.labor_unrated_hours, 0) as labor_unrated_hours
  from public.contracts c
  left join public.service_requests sr
    on sr.id = coalesce(c.source_request_id, c.service_request_id)
  left join lateral (
    select qq.id, qq.quote_number, qq.status, qq.amount,
           qq.crm_contact_id
    from public.client_quotes qq
    where (qq.id = c.client_quote_id or qq.contract_id = c.id)
      and qq.status in ('approved','converted','sent')
    order by
      case when qq.status in ('approved','converted') then 0 else 1 end,
      case when qq.id = c.client_quote_id then 0 else 1 end,
      coalesce(qq.decided_at, qq.sent_at, qq.created_at) desc,
      qq.created_at desc
    limit 1
  ) q on true
  left join lateral (
    select sum(s.price_impact) as approved_scope_amount
    from public.contract_scope_changes s
    where s.contract_id = c.id
      and s.status = 'approved'
      and s.amount_applied_at is not null
  ) sc on true
  left join lateral (
    select count(*) as paid_count, sum(p.amount) as paid_amount
    from public.contract_payments p
    where p.contract_id = c.id
      and p.payment_status = 'paid'
  ) cp on true
  left join lateral (
    select sum(coalesce(a.payout_amount, a.amount, 0)) as paid_amount
    from public.contractor_assignments a
    where a.contract_id = c.id
      and a.payout_status = 'paid'
      and a.status <> 'cancelled'
  ) ca on true
  left join lateral (
    select sum(e.amount) as expenses_approved
    from public.expenses e
    where e.contract_id = c.id
      and e.status in ('approved','reimbursed')
  ) ex on true
  left join lateral (
    select
      sum(t.hours) as labor_hours,
      sum(case when ep.pay_type = 'hourly' and ep.pay_rate is not null
               then t.hours * ep.pay_rate else 0 end) as labor_cost,
      sum(case when ep.pay_type = 'hourly' and ep.pay_rate is not null
               then 0 else t.hours end) as labor_unrated_hours
    from public.timesheets t
    left join public.employee_pay ep
      on ep.employee_id = t.employee_id
    where t.contract_id = c.id
      and t.status in ('approved','paid')
      and coalesce(t.entry_type, 'work') = 'work'
  ) lb on true
  where public.is_platform_admin()
     or (c.org_id = public.current_org_id() and public.is_org_admin())
     or (c.org_id = public.current_org_id()
         and public.current_role_name() = 'manager'
         and c.owner_id = auth.uid())
),
calc as (
  select
    b.*,
    coalesce(b.contractor_cost_planned, b.contractor_payout_paid)
      + b.expenses_approved + b.labor_cost as expected_total_cost,
    b.contractor_payout_paid + b.expenses_approved + b.labor_cost
      as actual_total_cost
  from base b
)
select
  contract_id,
  org_id,
  contract_number,
  title,
  entity_name,
  status,
  owner_id,
  service_request_id,
  crm_contact_id,
  original_budget,
  quote_id,
  quote_number,
  quote_status,
  quote_amount,
  round(approved_scope_amount, 2) as approved_scope_amount,
  round(revenue_amount, 2) as revenue_amount,
  revenue_source,
  contract_total,
  contractor_cost_planned,
  round(contractor_payout_paid, 2) as contractor_payout_paid,
  round(expenses_approved, 2) as expenses_approved,
  round(labor_cost, 2) as labor_cost,
  labor_hours,
  labor_unrated_hours,
  round(expected_total_cost, 2) as expected_total_cost,
  round(actual_total_cost, 2) as actual_total_cost,
  round(revenue_amount - expected_total_cost, 2) as expected_profit,
  case when revenue_amount > 0
       then round((revenue_amount - expected_total_cost)
                  / revenue_amount * 100, 2) end as expected_margin_pct,
  round(revenue_amount - actual_total_cost, 2) as actual_profit,
  case when revenue_amount > 0
       then round((revenue_amount - actual_total_cost)
                  / revenue_amount * 100, 2) end as actual_margin_pct,
  case when quote_amount is not null and original_budget is not null
       then round(quote_amount - original_budget, 2) end
    as budget_variance_quote,
  case when original_budget is not null
       then round(revenue_amount - original_budget, 2) end
    as budget_variance_revenue
from calc;

revoke all on public.contract_profitability from public, anon;
grant select on public.contract_profitability
  to authenticated, service_role;

comment on view public.contract_profitability is
  'Per-contract quote/budget/cost/profit (0032). Platform/org admin all, manager own contracts only, everyone else zero rows. Revenue = approved/converted quote + applied scope, else contract total. See migration header for full definitions.';


-- ============================================================================
-- Verification (run after, in ivibez-test first):
--   -- Objects exist:
--   select table_name from information_schema.tables
--    where table_schema = 'public'
--      and table_name in ('client_quotes','contract_profitability');
--      -- expect 2 rows (contract_profitability is a view)
--   select column_name from information_schema.columns
--    where table_schema = 'public'
--      and ((table_name = 'contracts' and column_name in
--            ('contractor_cost_amount','client_quote_id',
--             'original_budget_amount'))
--        or (table_name = 'timesheets' and column_name = 'contract_id')
--        or (table_name = 'contracts_visible' and column_name in
--            ('contractor_cost_amount','client_quote_id',
--             'original_budget_amount')))
--    order by table_name, column_name;  -- expect 7 rows
--   select pg_get_constraintdef(oid) from pg_constraint
--    where conname = 'client_access_links_resource_type_check';
--      -- expect the five values incl. 'quote'
--   select policyname, cmd from pg_policies
--    where schemaname = 'public' and tablename = 'client_quotes'
--    order by cmd;  -- expect DELETE/INSERT/SELECT/UPDATE, 4 rows
--   -- Backfill sanity (contracts with a linked request budget):
--   select count(*) filter (where original_budget_amount is not null)
--            as budget_filled,
--          count(*) as contracts
--     from public.contracts;
--   -- Quote numbering (transaction, roll back; use a real org id):
--   -- begin;
--   -- insert into public.client_quotes (org_id, title, amount)
--   --   values ('<org>', 'Numbering check', 100)
--   --   returning quote_number;  -- expect Q-<year>-000001 style
--   -- rollback;
--   -- Profit math spot-check against a known contract (as an admin or
--   -- contract-owning manager JWT — the SQL editor has no auth.uid(),
--   -- so it correctly returns zero rows there):
--   -- select contract_number, original_budget, quote_amount,
--   --        approved_scope_amount, revenue_amount, revenue_source,
--   --        contract_total, contractor_cost_planned,
--   --        contractor_payout_paid, expenses_approved, labor_cost,
--   --        expected_profit, expected_margin_pct,
--   --        actual_profit, actual_margin_pct
--   --   from public.contract_profitability
--   --  order by contract_number;
--   -- Visibility (as each JWT): member/client/vendor JWT ->
--   --   select count(*) from public.contract_profitability;  -- 0
--   --   select count(*) from public.client_quotes;  -- client: own
--   --   sent-or-later only; member/vendor: 0
--   --   select contractor_cost_amount, original_budget_amount
--   --     from public.contracts_visible;  -- NULL for member/vendor/
--   --   client even on their own contract
--   -- Manager JWT: profitability rows only where owner_id = them;
--   -- quotes only where assigned_to/created_by = them.
--   -- Re-run this whole file: no errors, backfill fills nothing new,
--   -- quote numbers and totals unchanged.
-- End of 0032_quote_profit_tracking.sql
-- ============================================================================
