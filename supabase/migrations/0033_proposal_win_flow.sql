-- ============================================================================
-- 0033_proposal_win_flow.sql — proposal WIN conversion + LOST debrief +
-- delivery model (self-performed / subcontracted / mixed).
-- Idempotent: safe to re-run. Run in ivibez-test first, then production.
-- INSTALL ORDER: after 0032 (client_quotes, contracts.client_quote_id,
-- timesheets.contract_id, contract_profitability). Also appended to
-- 0001_full_schema.sql so a fresh database gets it in one run.
--
-- AUDIT FINDINGS BEFORE THIS MIGRATION (schema through 0032):
--   * proposals had NO award fields (number/date/base+options/period/
--     contracting officer/client contact/location/payment/invoicing/
--     compliance), NO contract_id/quote_id link (only crm_contact_id +
--     service_request_id from 0029, client_profile_id from 0020), and
--     NO lost-debrief fields (reason/competitor/prices/debrief/lessons/
--     follow-up/recompete). Marking a proposal 'won'/'lost' in the UI
--     created nothing and recorded nothing structured.
--   * contracts.source_proposal_id existed (0024) but with NO unique
--     guard: the contract-create API could create duplicate contracts
--     for one proposal, and nothing linked back to the proposal.
--   * client_quotes had contract/crm/request/client links (0032) but
--     NO proposal link, so a quote could not be traced to its proposal.
--   * No kickoff checklist, invoice schedule, or compliance-obligation
--     tables existed. contract_milestones (0025) had no seed key, so
--     seeded milestones could not be made retry-safe.
--   * No delivery model: nothing distinguished self-performed work
--     (own employee crew) from subcontracted/mixed work, there was no
--     employee-crew-to-contract assignment table, and nothing flagged
--     that a contractor is required only for subcontracted/mixed.
--     Labor cost DID already flow to contract_profitability (0032)
--     when timesheets.contract_id + employee_id are set and the
--     employee has an hourly employee_pay rate — but nothing assigned
--     crew to a contract or guarded cross-org timesheet attribution.
--   * invoices already link contract/proposal/crm/client (0017) and
--     are manager-assigned / client-own / employee-none; the schedule
--     table below mirrors that visibility and links the real invoice
--     once issued (schedule rows are drafts, never invoices).
--
-- WHAT THIS ADDS:
--   1. proposals award + lost-debrief + delivery_model columns and
--      contract_id / quote_id links (unique: one contract and one
--      converted quote per proposal). price_gap_amount / price_gap_pct
--      are GENERATED from our_price - winning_price, never hand-typed.
--   2. contracts.award_number + delivery_model, with GENERATED
--      contractor_required (subcontracted|mixed) and crew_required
--      (self_performed|mixed) flags. Unique partial index on
--      contracts(source_proposal_id): one contract per proposal.
--      PRE-CHECK before running on production (must return 0 rows;
--      if it returns rows, merge/renumber the duplicates first or
--      this file fails loudly at that index, by design):
--        select source_proposal_id, count(*) from public.contracts
--         where source_proposal_id is not null
--         group by 1 having count(*) > 1;
--   3. client_quotes.proposal_id (unique partial), contract_milestones
--      .seed_key (unique per contract) for retry-safe seeding.
--   4. New tables: contract_kickoff_checklist, contract_invoice_schedule,
--      contract_compliance_obligations, contract_employee_assignments
--      (employee crew). All org-stamped from the contract by trigger.
--   5. public.convert_proposal_win(proposal_id, award jsonb) — ONE
--      atomic, idempotent conversion (row-locked): CRM contact
--      create/link, client profile link ONLY for an existing confirmed
--      account matching the client email (never creates an account),
--      approved quote link or approved quote created from the award
--      amount, contract created once, milestones + kickoff checklist
--      (seeds differ by delivery model) + invoice-schedule drafts +
--      compliance obligations seeded with seed_keys, crew assignments,
--      contract_activity + audit_logs + in-app notifications (first
--      conversion only). Retries return the same ids with
--      already_converted = true and seed nothing twice.
--   6. public.record_proposal_loss(proposal_id, loss jsonb) — atomic,
--      idempotent lost debrief: fields persisted, CRM contact
--      create/link, ONE CRM follow-up task (updated, not duplicated,
--      on retry), one CRM activity note, notifications first time.
--      A converted/won proposal cannot be marked lost.
--   7. contract_delivery_summary view (admin/manager-owner only):
--      delivery model, required flags, active crew count, contractor
--      assignment presence, delivery_ready, labor hours/cost joined
--      from contract_profitability (0032).
--   8. proposals_visible appends the new columns with dollar masking
--      (award/base/options + winning/our/gap prices: owner/admin/
--      manager/platform only; member/employee sees NULL dollars) and
--      the INSTEAD OF write trigger is extended to match. Client
--      read path (proposals_client_visible, 0031) is UNCHANGED: no
--      award/lost/internal columns reach clients. Contractors have
--      no proposal access at all (unchanged).
--
-- VISIBILITY (standing rules, preserved):
--   admin (platform / org owner+admin) = all.
--   manager = assigned only (proposal/contract owner_id, or proposal
--             creator for win/lose; quote assigned/created per 0032).
--   employee (member) = assigned contract's kickoff/compliance rows
--             and own crew assignment; NO dollars anywhere (no invoice
--             schedule, no award/lost prices, no profitability).
--   client = own contract's client_visible kickoff/compliance rows
--            and own invoice schedule (amounts are their price);
--            never contractor cost/profit (0032, unchanged).
--   contractor/vendor = assigned contract's contractor_visible
--            kickoff/compliance rows only; NO invoice schedule (client
--            budget), NO crew roster, NO profit.
--
-- Helpers used (verified): is_platform_admin() (0015),
-- current_org_id()/current_role_name()/is_service_role() (0001),
-- is_org_admin() (0004/0015), is_contract_contractor()/
-- is_contract_client()/can_decide_scope_change() (0025),
-- set_updated_at() (0001).
-- ============================================================================


-- ============================================================================
-- 1. proposals: award + lost-debrief + delivery model + links
-- ============================================================================

alter table public.proposals
  add column if not exists award_number text,
  add column if not exists award_date date,
  add column if not exists award_amount numeric(14,2),
  add column if not exists base_period_amount numeric(14,2),
  add column if not exists options_amount numeric(14,2),
  add column if not exists option_years integer,
  add column if not exists period_start date,
  add column if not exists period_end date,
  add column if not exists contracting_officer_name text,
  add column if not exists contracting_officer_email text,
  add column if not exists contracting_officer_phone text,
  add column if not exists client_contact_name text,
  add column if not exists client_contact_email text,
  add column if not exists client_contact_phone text,
  add column if not exists place_of_performance text,
  add column if not exists payment_terms text,
  add column if not exists invoicing_terms text,
  add column if not exists invoicing_frequency text,
  add column if not exists compliance_notes text,
  add column if not exists delivery_model text,
  add column if not exists contract_id uuid,
  add column if not exists quote_id uuid,
  add column if not exists won_at timestamptz,
  add column if not exists won_by uuid,
  add column if not exists converted_at timestamptz,
  add column if not exists converted_by uuid,
  add column if not exists lost_reason_category text,
  add column if not exists lost_reason_detail text,
  add column if not exists competitor_name text,
  add column if not exists winning_price numeric(14,2),
  add column if not exists our_price numeric(14,2),
  add column if not exists debrief_requested_at date,
  add column if not exists debrief_received_at date,
  add column if not exists debrief_notes text,
  add column if not exists lessons_learned text,
  add column if not exists follow_up_date date,
  add column if not exists follow_up_owner_id uuid,
  add column if not exists recompete_date date,
  add column if not exists lost_at timestamptz,
  add column if not exists lost_by uuid,
  add column if not exists lost_crm_task_id uuid;

-- Generated price gap: our price minus winning price (positive = we
-- were higher). Never hand-entered, so it can never disagree.
alter table public.proposals
  add column if not exists price_gap_amount numeric(14,2)
    generated always as (
      case when our_price is not null and winning_price is not null
           then our_price - winning_price end) stored,
  add column if not exists price_gap_pct numeric(8,2)
    generated always as (
      case when our_price is not null and winning_price is not null
                and winning_price > 0
           then round((our_price - winning_price) / winning_price * 100, 2)
      end) stored;

do $$
begin
  if not exists (select 1 from pg_constraint
                 where conname = 'proposals_contract_id_fkey'
                   and conrelid = 'public.proposals'::regclass) then
    alter table public.proposals
      add constraint proposals_contract_id_fkey
      foreign key (contract_id) references public.contracts(id)
      on delete set null;
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'proposals_quote_id_fkey'
                   and conrelid = 'public.proposals'::regclass) then
    alter table public.proposals
      add constraint proposals_quote_id_fkey
      foreign key (quote_id) references public.client_quotes(id)
      on delete set null;
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'proposals_follow_up_owner_id_fkey'
                   and conrelid = 'public.proposals'::regclass) then
    alter table public.proposals
      add constraint proposals_follow_up_owner_id_fkey
      foreign key (follow_up_owner_id) references public.profiles(id)
      on delete set null;
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'proposals_lost_crm_task_id_fkey'
                   and conrelid = 'public.proposals'::regclass) then
    alter table public.proposals
      add constraint proposals_lost_crm_task_id_fkey
      foreign key (lost_crm_task_id) references public.crm_tasks(id)
      on delete set null;
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'proposals_award_amounts_check'
                   and conrelid = 'public.proposals'::regclass) then
    alter table public.proposals
      add constraint proposals_award_amounts_check
      check ((award_amount is null or award_amount >= 0)
         and (base_period_amount is null or base_period_amount >= 0)
         and (options_amount is null or options_amount >= 0)
         and (winning_price is null or winning_price >= 0)
         and (our_price is null or our_price >= 0)
         and (option_years is null
              or (option_years >= 0 and option_years <= 30)));
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'proposals_period_check'
                   and conrelid = 'public.proposals'::regclass) then
    alter table public.proposals
      add constraint proposals_period_check
      check (period_start is null or period_end is null
             or period_end >= period_start);
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'proposals_invoicing_frequency_check'
                   and conrelid = 'public.proposals'::regclass) then
    alter table public.proposals
      add constraint proposals_invoicing_frequency_check
      check (invoicing_frequency is null
             or invoicing_frequency in ('monthly','quarterly',
                                        'semiannual','annual',
                                        'milestone','other'));
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'proposals_delivery_model_check'
                   and conrelid = 'public.proposals'::regclass) then
    alter table public.proposals
      add constraint proposals_delivery_model_check
      check (delivery_model is null
             or delivery_model in ('self_performed','subcontracted',
                                   'mixed'));
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'proposals_lost_reason_category_check'
                   and conrelid = 'public.proposals'::regclass) then
    alter table public.proposals
      add constraint proposals_lost_reason_category_check
      check (lost_reason_category is null
             or lost_reason_category in ('price','technical',
                'past_performance','staffing','compliance','incumbent',
                'cancelled','other'));
  end if;
end $$;

-- One converted contract / one converted quote per proposal.
create unique index if not exists idx_proposals_contract_id_unique
  on public.proposals(contract_id) where contract_id is not null;
create unique index if not exists idx_proposals_quote_id_unique
  on public.proposals(quote_id) where quote_id is not null;
create index if not exists idx_proposals_award_number
  on public.proposals(org_id, award_number)
  where award_number is not null;
create index if not exists idx_proposals_recompete
  on public.proposals(org_id, recompete_date)
  where recompete_date is not null;
create index if not exists idx_proposals_follow_up
  on public.proposals(org_id, follow_up_date)
  where follow_up_date is not null;

comment on column public.proposals.award_amount is
  'Total awarded amount (0033). Mirrored to awarded_value by convert_proposal_win; base_period_amount + options_amount break it down when known.';
comment on column public.proposals.delivery_model is
  'self_performed (own employee crew, no contractor required) | subcontracted | mixed (0033). Copied to contracts.delivery_model on conversion.';
comment on column public.proposals.price_gap_amount is
  'GENERATED our_price - winning_price (0033 lost debrief). Positive = we priced higher than the winner.';
comment on column public.proposals.contract_id is
  'Contract created/linked by convert_proposal_win (0033). Unique; set only by the RPC (guard trigger), service role, or platform/org admin.';


-- ============================================================================
-- 2. contracts / client_quotes / contract_milestones link hardening
-- ============================================================================

alter table public.contracts
  add column if not exists award_number text,
  add column if not exists delivery_model text;

-- Required-flags are GENERATED from the model so they can never drift:
-- a contractor is required ONLY for subcontracted/mixed; an employee
-- crew is required ONLY for self_performed/mixed.
alter table public.contracts
  add column if not exists contractor_required boolean
    generated always as (
      coalesce(delivery_model in ('subcontracted','mixed'), false))
    stored,
  add column if not exists crew_required boolean
    generated always as (
      coalesce(delivery_model in ('self_performed','mixed'), false))
    stored;

do $$
begin
  if not exists (select 1 from pg_constraint
                 where conname = 'contracts_delivery_model_check'
                   and conrelid = 'public.contracts'::regclass) then
    alter table public.contracts
      add constraint contracts_delivery_model_check
      check (delivery_model is null
             or delivery_model in ('self_performed','subcontracted',
                                   'mixed'));
  end if;
end $$;

-- One contract per source proposal (see header pre-check). This is the
-- hard backstop behind the RPC row lock: even a direct insert cannot
-- create a second contract for the same proposal.
create unique index if not exists idx_contracts_source_proposal_unique
  on public.contracts(source_proposal_id)
  where source_proposal_id is not null;
create index if not exists idx_contracts_award_number
  on public.contracts(org_id, award_number)
  where award_number is not null;

alter table public.client_quotes
  add column if not exists proposal_id uuid;

do $$
begin
  if not exists (select 1 from pg_constraint
                 where conname = 'client_quotes_proposal_id_fkey'
                   and conrelid = 'public.client_quotes'::regclass) then
    alter table public.client_quotes
      add constraint client_quotes_proposal_id_fkey
      foreign key (proposal_id) references public.proposals(id)
      on delete set null;
  end if;
end $$;

create unique index if not exists idx_client_quotes_proposal_unique
  on public.client_quotes(proposal_id) where proposal_id is not null;

alter table public.contract_milestones
  add column if not exists seed_key text;

create unique index if not exists idx_contract_milestones_seed_unique
  on public.contract_milestones(contract_id, seed_key)
  where contract_id is not null and seed_key is not null;

comment on column public.contracts.contractor_required is
  'GENERATED (0033): true only when delivery_model is subcontracted/mixed. Self-performed contracts never require a contractor.';
comment on column public.contracts.crew_required is
  'GENERATED (0033): true only when delivery_model is self_performed/mixed.';
comment on column public.client_quotes.proposal_id is
  'Proposal this quote priced / was created from on win conversion (0033). Unique: one converted quote per proposal.';


-- ============================================================================
-- 3. New tables: kickoff checklist / invoice schedule / compliance
--    obligations / employee crew assignments
-- ============================================================================
-- Common shape: org_id is stamped from the contract by guard trigger
-- (client-supplied org_id is overwritten), seed_key makes RPC seeding
-- retry-safe (unique per contract), proposal_id records provenance.

create table if not exists public.contract_kickoff_checklist (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete cascade,
  contract_id uuid not null
    references public.contracts(id) on delete cascade,
  proposal_id uuid
    references public.proposals(id) on delete set null,
  title text not null check (btrim(title) <> ''),
  description text,
  category text not null default 'kickoff'
    check (category in ('kickoff','staffing','subcontractor',
                        'compliance','invoicing','access','equipment',
                        'other')),
  status text not null default 'pending'
    check (status in ('pending','in_progress','done','blocked','na')),
  due_date date,
  assigned_to uuid references public.profiles(id) on delete set null,
  sort_order integer not null default 0,
  seed_key text,
  client_visible boolean not null default false,
  contractor_visible boolean not null default false,
  completed_at timestamptz,
  completed_by uuid,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.contract_invoice_schedule (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete cascade,
  contract_id uuid not null
    references public.contracts(id) on delete cascade,
  proposal_id uuid
    references public.proposals(id) on delete set null,
  label text not null check (btrim(label) <> ''),
  period_start date,
  period_end date,
  due_date date,
  -- Integer cents, same money convention as invoices (0017).
  amount_cents bigint not null default 0 check (amount_cents >= 0),
  currency text not null default 'usd' check (currency ~ '^[a-z]{3}$'),
  status text not null default 'draft'
    check (status in ('draft','scheduled','invoiced','paid','void')),
  invoice_id uuid references public.invoices(id) on delete set null,
  sort_order integer not null default 0,
  seed_key text,
  notes text,  -- internal; client/contractor never read this table's
               -- notes (contractor has no access at all; see RLS note)
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint contract_invoice_schedule_period_check
    check (period_start is null or period_end is null
           or period_end >= period_start)
);

create table if not exists public.contract_compliance_obligations (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete cascade,
  contract_id uuid not null
    references public.contracts(id) on delete cascade,
  proposal_id uuid
    references public.proposals(id) on delete set null,
  title text not null check (btrim(title) <> ''),
  description text,
  obligation_type text not null default 'reporting'
    check (obligation_type in ('reporting','insurance','license',
                               'certification','audit','invoicing',
                               'other')),
  frequency text not null default 'once'
    check (frequency in ('once','monthly','quarterly','semiannual',
                         'annual','ongoing','other')),
  due_date date,
  next_due_date date,
  status text not null default 'pending'
    check (status in ('pending','in_progress','done','blocked','na')),
  assigned_to uuid references public.profiles(id) on delete set null,
  sort_order integer not null default 0,
  seed_key text,
  client_visible boolean not null default false,
  contractor_visible boolean not null default false,
  completed_at timestamptz,
  completed_by uuid,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Employee crew on a contract (self_performed / mixed delivery).
-- Labor dollars still flow through timesheets.contract_id (0032) x
-- employee_pay hourly rate into contract_profitability; this table is
-- WHO is assigned, never pay rates (employee_pay stays admin-only).
create table if not exists public.contract_employee_assignments (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete cascade,
  contract_id uuid not null
    references public.contracts(id) on delete cascade,
  employee_id uuid not null
    references public.employees(id) on delete cascade,
  role_on_contract text not null default 'crew'
    check (role_on_contract in ('crew_lead','crew','supervisor',
                                'other')),
  status text not null default 'assigned'
    check (status in ('assigned','active','completed','removed')),
  start_date date,
  end_date date,
  scheduled_hours numeric(8,2)
    check (scheduled_hours is null or scheduled_hours >= 0),
  notes text,  -- internal staff only (RLS below)
  assigned_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint contract_employee_assignments_period_check
    check (start_date is null or end_date is null
           or end_date >= start_date)
);

-- Same columns for a pre-existing table (partial earlier run).
alter table public.contract_kickoff_checklist
  add column if not exists org_id uuid,
  add column if not exists proposal_id uuid,
  add column if not exists description text,
  add column if not exists category text default 'kickoff',
  add column if not exists status text default 'pending',
  add column if not exists due_date date,
  add column if not exists assigned_to uuid,
  add column if not exists sort_order integer default 0,
  add column if not exists seed_key text,
  add column if not exists client_visible boolean default false,
  add column if not exists contractor_visible boolean default false,
  add column if not exists completed_at timestamptz,
  add column if not exists completed_by uuid,
  add column if not exists created_by uuid,
  add column if not exists created_at timestamptz default now(),
  add column if not exists updated_at timestamptz default now();
alter table public.contract_invoice_schedule
  add column if not exists org_id uuid,
  add column if not exists proposal_id uuid,
  add column if not exists period_start date,
  add column if not exists period_end date,
  add column if not exists due_date date,
  add column if not exists amount_cents bigint default 0,
  add column if not exists currency text default 'usd',
  add column if not exists status text default 'draft',
  add column if not exists invoice_id uuid,
  add column if not exists sort_order integer default 0,
  add column if not exists seed_key text,
  add column if not exists notes text,
  add column if not exists created_by uuid,
  add column if not exists created_at timestamptz default now(),
  add column if not exists updated_at timestamptz default now();
alter table public.contract_compliance_obligations
  add column if not exists org_id uuid,
  add column if not exists proposal_id uuid,
  add column if not exists description text,
  add column if not exists obligation_type text default 'reporting',
  add column if not exists frequency text default 'once',
  add column if not exists due_date date,
  add column if not exists next_due_date date,
  add column if not exists status text default 'pending',
  add column if not exists assigned_to uuid,
  add column if not exists sort_order integer default 0,
  add column if not exists seed_key text,
  add column if not exists client_visible boolean default false,
  add column if not exists contractor_visible boolean default false,
  add column if not exists completed_at timestamptz,
  add column if not exists completed_by uuid,
  add column if not exists created_by uuid,
  add column if not exists created_at timestamptz default now(),
  add column if not exists updated_at timestamptz default now();
alter table public.contract_employee_assignments
  add column if not exists org_id uuid,
  add column if not exists role_on_contract text default 'crew',
  add column if not exists status text default 'assigned',
  add column if not exists start_date date,
  add column if not exists end_date date,
  add column if not exists scheduled_hours numeric(8,2),
  add column if not exists notes text,
  add column if not exists assigned_by uuid,
  add column if not exists created_at timestamptz default now(),
  add column if not exists updated_at timestamptz default now();

create unique index if not exists idx_kickoff_seed_unique
  on public.contract_kickoff_checklist(contract_id, seed_key)
  where seed_key is not null;
create index if not exists idx_kickoff_contract_status
  on public.contract_kickoff_checklist(contract_id, status, sort_order);
create index if not exists idx_kickoff_org_due
  on public.contract_kickoff_checklist(org_id, due_date)
  where status in ('pending','in_progress','blocked');

create unique index if not exists idx_invoice_schedule_seed_unique
  on public.contract_invoice_schedule(contract_id, seed_key)
  where seed_key is not null;
create index if not exists idx_invoice_schedule_contract
  on public.contract_invoice_schedule(contract_id, sort_order);
create index if not exists idx_invoice_schedule_org_due
  on public.contract_invoice_schedule(org_id, due_date)
  where status in ('draft','scheduled');
create index if not exists idx_invoice_schedule_invoice
  on public.contract_invoice_schedule(invoice_id)
  where invoice_id is not null;

create unique index if not exists idx_compliance_seed_unique
  on public.contract_compliance_obligations(contract_id, seed_key)
  where seed_key is not null;
create index if not exists idx_compliance_contract_status
  on public.contract_compliance_obligations(contract_id, status,
                                            sort_order);
create index if not exists idx_compliance_org_next_due
  on public.contract_compliance_obligations(org_id, next_due_date)
  where status in ('pending','in_progress','blocked');

-- One live crew assignment per employee per contract.
create unique index if not exists idx_crew_assignment_live_unique
  on public.contract_employee_assignments(contract_id, employee_id)
  where status in ('assigned','active');
create index if not exists idx_crew_assignment_contract
  on public.contract_employee_assignments(contract_id, status);
create index if not exists idx_crew_assignment_employee
  on public.contract_employee_assignments(employee_id, status);

comment on table public.contract_kickoff_checklist is
  'Contract kickoff checklist (0033), seeded by convert_proposal_win with delivery-model-specific items. Staff all/assigned; client/contractor only rows flagged visible to them.';
comment on table public.contract_invoice_schedule is
  'Draft invoice schedule (0033): planned billing periods/amounts in cents, seeded on win. Rows are NOT invoices; invoice_id links the real invoice once issued. Admin/manager-owner/client-own only — employee and contractor get nothing (dollars).';
comment on table public.contract_compliance_obligations is
  'Compliance/reporting obligations per contract (0033), seeded on win. Staff all/assigned; client/contractor only flagged rows.';
comment on table public.contract_employee_assignments is
  'Employee crew assigned to a contract (0033, self_performed/mixed). No pay data here; labor cost flows via timesheets.contract_id x employee_pay into contract_profitability (0032).';


-- ============================================================================
-- 4. Access helpers for the new tables
-- ============================================================================

-- Internal staff on a contract: platform admin, org owner/admin, or
-- manager/member assigned as contracts.owner_id. Client and
-- contractor are NOT staff (their access is flag-gated per row).
create or replace function public.is_contract_staff(p_contract_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_contract_id is not null and auth.uid() is not null and exists (
    select 1 from public.contracts c
    where c.id = p_contract_id
      and (public.is_platform_admin()
           or (c.org_id = public.current_org_id()
               and public.is_org_admin())
           or (c.org_id = public.current_org_id()
               and public.current_role_name() in ('manager','member')
               and c.owner_id = auth.uid())))
$$;

-- Who may manage ops rows (kickoff/schedule/compliance/crew):
-- platform/org admin, or the manager who owns the contract.
-- Member-assigned and contractor get status-only updates via the
-- guard triggers, never full edits.
create or replace function public.can_manage_contract_ops(
  p_contract_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_contract_id is not null and auth.uid() is not null and exists (
    select 1 from public.contracts c
    where c.id = p_contract_id
      and (public.is_platform_admin()
           or (c.org_id = public.current_org_id()
               and public.is_org_admin())
           or (c.org_id = public.current_org_id()
               and public.current_role_name() = 'manager'
               and c.owner_id = auth.uid())))
$$;

revoke all on function public.is_contract_staff(uuid),
  public.can_manage_contract_ops(uuid) from public;
grant execute on function public.is_contract_staff(uuid),
  public.can_manage_contract_ops(uuid) to authenticated, service_role;


-- ============================================================================
-- 5. RLS + guard triggers for the new tables
-- ============================================================================

alter table public.contract_kickoff_checklist
  enable row level security;
alter table public.contract_invoice_schedule
  enable row level security;
alter table public.contract_compliance_obligations
  enable row level security;
alter table public.contract_employee_assignments
  enable row level security;

revoke all on public.contract_kickoff_checklist,
  public.contract_invoice_schedule,
  public.contract_compliance_obligations,
  public.contract_employee_assignments from public, anon;
grant select, insert, update, delete
  on public.contract_kickoff_checklist,
     public.contract_invoice_schedule,
     public.contract_compliance_obligations,
     public.contract_employee_assignments to authenticated;
grant all on public.contract_kickoff_checklist,
  public.contract_invoice_schedule,
  public.contract_compliance_obligations,
  public.contract_employee_assignments to service_role;

-- ---- kickoff checklist -----------------------------------------------------
-- Staff: all rows. Contractor: contractor_visible rows on their
-- contract. Client: client_visible rows on their contract.
drop policy if exists kickoff_checklist_select
  on public.contract_kickoff_checklist;
create policy kickoff_checklist_select
  on public.contract_kickoff_checklist
  for select to authenticated
  using (public.is_contract_staff(contract_id)
         or (contractor_visible
             and public.is_contract_contractor(contract_id))
         or (client_visible
             and public.is_contract_client(contract_id)));

drop policy if exists kickoff_checklist_insert
  on public.contract_kickoff_checklist;
create policy kickoff_checklist_insert
  on public.contract_kickoff_checklist
  for insert to authenticated
  with check (public.can_manage_contract_ops(contract_id));

-- Update: managers/admins full; member-owner and contractor (visible
-- rows) status-only, enforced column-by-column in the guard trigger.
drop policy if exists kickoff_checklist_update
  on public.contract_kickoff_checklist;
create policy kickoff_checklist_update
  on public.contract_kickoff_checklist
  for update to authenticated
  using (public.can_manage_contract_ops(contract_id)
         or public.is_contract_staff(contract_id)
         or (contractor_visible
             and public.is_contract_contractor(contract_id)))
  with check (public.can_manage_contract_ops(contract_id)
         or public.is_contract_staff(contract_id)
         or (contractor_visible
             and public.is_contract_contractor(contract_id)));

drop policy if exists kickoff_checklist_delete
  on public.contract_kickoff_checklist;
create policy kickoff_checklist_delete
  on public.contract_kickoff_checklist
  for delete to authenticated
  using (public.can_decide_scope_change(contract_id));

-- ---- compliance obligations (same shape as kickoff) ------------------------
drop policy if exists compliance_obligations_select
  on public.contract_compliance_obligations;
create policy compliance_obligations_select
  on public.contract_compliance_obligations
  for select to authenticated
  using (public.is_contract_staff(contract_id)
         or (contractor_visible
             and public.is_contract_contractor(contract_id))
         or (client_visible
             and public.is_contract_client(contract_id)));

drop policy if exists compliance_obligations_insert
  on public.contract_compliance_obligations;
create policy compliance_obligations_insert
  on public.contract_compliance_obligations
  for insert to authenticated
  with check (public.can_manage_contract_ops(contract_id));

drop policy if exists compliance_obligations_update
  on public.contract_compliance_obligations;
create policy compliance_obligations_update
  on public.contract_compliance_obligations
  for update to authenticated
  using (public.can_manage_contract_ops(contract_id)
         or public.is_contract_staff(contract_id)
         or (contractor_visible
             and public.is_contract_contractor(contract_id)))
  with check (public.can_manage_contract_ops(contract_id)
         or public.is_contract_staff(contract_id)
         or (contractor_visible
             and public.is_contract_contractor(contract_id)));

drop policy if exists compliance_obligations_delete
  on public.contract_compliance_obligations;
create policy compliance_obligations_delete
  on public.contract_compliance_obligations
  for delete to authenticated
  using (public.can_decide_scope_change(contract_id));

-- ---- invoice schedule (dollars: admin / manager-owner / client-own) --------
-- Employee/member: nothing. Contractor: nothing (client budget).
-- Client reads own schedule; notes column is internal — clients get
-- rows via this policy, so API/UI must not render notes to clients
-- (same convention as invoices.notes being client-visible by design;
-- here notes may hold internal billing remarks, hence staff-only
-- rendering is a documented UI rule, and amounts are the client's
-- own price either way).
drop policy if exists invoice_schedule_select
  on public.contract_invoice_schedule;
create policy invoice_schedule_select
  on public.contract_invoice_schedule
  for select to authenticated
  using (public.can_manage_contract_ops(contract_id)
         or public.is_contract_client(contract_id));

drop policy if exists invoice_schedule_insert
  on public.contract_invoice_schedule;
create policy invoice_schedule_insert
  on public.contract_invoice_schedule
  for insert to authenticated
  with check (public.can_manage_contract_ops(contract_id));

drop policy if exists invoice_schedule_update
  on public.contract_invoice_schedule;
create policy invoice_schedule_update
  on public.contract_invoice_schedule
  for update to authenticated
  using (public.can_manage_contract_ops(contract_id))
  with check (public.can_manage_contract_ops(contract_id));

drop policy if exists invoice_schedule_delete
  on public.contract_invoice_schedule;
create policy invoice_schedule_delete
  on public.contract_invoice_schedule
  for delete to authenticated
  using (public.can_decide_scope_change(contract_id));

-- ---- employee crew assignments ---------------------------------------------
-- Admin / manager-owner manage; member-owner reads; the assigned
-- employee reads their own assignment. Client/contractor: nothing.
drop policy if exists crew_assignments_select
  on public.contract_employee_assignments;
create policy crew_assignments_select
  on public.contract_employee_assignments
  for select to authenticated
  using (public.is_contract_staff(contract_id)
         or exists (select 1 from public.employees e
                    where e.id = employee_id
                      and e.profile_id = auth.uid()));

drop policy if exists crew_assignments_insert
  on public.contract_employee_assignments;
create policy crew_assignments_insert
  on public.contract_employee_assignments
  for insert to authenticated
  with check (public.can_manage_contract_ops(contract_id));

drop policy if exists crew_assignments_update
  on public.contract_employee_assignments;
create policy crew_assignments_update
  on public.contract_employee_assignments
  for update to authenticated
  using (public.can_manage_contract_ops(contract_id))
  with check (public.can_manage_contract_ops(contract_id));

drop policy if exists crew_assignments_delete
  on public.contract_employee_assignments;
create policy crew_assignments_delete
  on public.contract_employee_assignments
  for delete to authenticated
  using (public.can_decide_scope_change(contract_id));

-- ---- guard triggers ---------------------------------------------------------
-- org_id always stamped from the contract; completed_* stamped on
-- done; non-managers (member-owner / contractor) may change ONLY
-- status (+ completed stamps the trigger writes) on kickoff/compliance.

create or replace function public.contract_kickoff_checklist_guard()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  select c.org_id into new.org_id
    from public.contracts c where c.id = new.contract_id;
  new.updated_at := now();
  if tg_op = 'UPDATE' then
    if auth.uid() is not null and not public.is_service_role()
       and not public.can_manage_contract_ops(old.contract_id) then
      if new.contract_id is distinct from old.contract_id
         or new.proposal_id is distinct from old.proposal_id
         or new.title is distinct from old.title
         or new.description is distinct from old.description
         or new.category is distinct from old.category
         or new.due_date is distinct from old.due_date
         or new.assigned_to is distinct from old.assigned_to
         or new.sort_order is distinct from old.sort_order
         or new.seed_key is distinct from old.seed_key
         or new.client_visible is distinct from old.client_visible
         or new.contractor_visible is distinct from old.contractor_visible
         or new.created_by is distinct from old.created_by then
        raise exception
          'only an owner/admin/manager can edit kickoff item details; you can update its status'
          using errcode = '42501';
      end if;
    end if;
  end if;
  if new.status = 'done' then
    new.completed_at := coalesce(
      case when tg_op = 'UPDATE' and old.status = 'done'
           then old.completed_at end,
      new.completed_at, now());
    new.completed_by := coalesce(
      case when tg_op = 'UPDATE' and old.status = 'done'
           then old.completed_by end,
      auth.uid(), new.completed_by);
  else
    new.completed_at := null;
    new.completed_by := null;
  end if;
  return new;
end $$;
revoke all on function public.contract_kickoff_checklist_guard()
  from public;
drop trigger if exists trg_kickoff_checklist_guard
  on public.contract_kickoff_checklist;
create trigger trg_kickoff_checklist_guard
  before insert or update on public.contract_kickoff_checklist
  for each row execute function public.contract_kickoff_checklist_guard();

create or replace function public.contract_compliance_obligations_guard()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  select c.org_id into new.org_id
    from public.contracts c where c.id = new.contract_id;
  new.updated_at := now();
  if tg_op = 'UPDATE' then
    if auth.uid() is not null and not public.is_service_role()
       and not public.can_manage_contract_ops(old.contract_id) then
      if new.contract_id is distinct from old.contract_id
         or new.proposal_id is distinct from old.proposal_id
         or new.title is distinct from old.title
         or new.description is distinct from old.description
         or new.obligation_type is distinct from old.obligation_type
         or new.frequency is distinct from old.frequency
         or new.due_date is distinct from old.due_date
         or new.assigned_to is distinct from old.assigned_to
         or new.sort_order is distinct from old.sort_order
         or new.seed_key is distinct from old.seed_key
         or new.client_visible is distinct from old.client_visible
         or new.contractor_visible is distinct from old.contractor_visible
         or new.created_by is distinct from old.created_by then
        raise exception
          'only an owner/admin/manager can edit compliance obligation details; you can update its status'
          using errcode = '42501';
      end if;
      -- next_due_date may move forward when a recurring obligation is
      -- completed; that is the one scheduling field non-managers own.
    end if;
  end if;
  if new.status = 'done' then
    new.completed_at := coalesce(
      case when tg_op = 'UPDATE' and old.status = 'done'
           then old.completed_at end,
      new.completed_at, now());
    new.completed_by := coalesce(
      case when tg_op = 'UPDATE' and old.status = 'done'
           then old.completed_by end,
      auth.uid(), new.completed_by);
  else
    new.completed_at := null;
    new.completed_by := null;
  end if;
  new.next_due_date := coalesce(new.next_due_date, new.due_date);
  return new;
end $$;
revoke all on function public.contract_compliance_obligations_guard()
  from public;
drop trigger if exists trg_compliance_obligations_guard
  on public.contract_compliance_obligations;
create trigger trg_compliance_obligations_guard
  before insert or update on public.contract_compliance_obligations
  for each row
  execute function public.contract_compliance_obligations_guard();

create or replace function public.contract_invoice_schedule_guard()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  select c.org_id into new.org_id
    from public.contracts c where c.id = new.contract_id;
  new.updated_at := now();
  if tg_op = 'UPDATE'
     and auth.uid() is not null and not public.is_service_role()
     and not public.can_manage_contract_ops(old.contract_id) then
    raise exception
      'only an owner/admin/manager can change the invoice schedule'
      using errcode = '42501';
  end if;
  -- A linked invoice must belong to the same contract (or be unlinked
  -- to any contract); never point a schedule row at another
  -- contract's invoice.
  if new.invoice_id is not null and exists (
       select 1 from public.invoices i
       where i.id = new.invoice_id
         and i.contract_id is not null
         and i.contract_id is distinct from new.contract_id) then
    raise exception 'invoice belongs to a different contract'
      using errcode = '23514';
  end if;
  return new;
end $$;
revoke all on function public.contract_invoice_schedule_guard()
  from public;
drop trigger if exists trg_invoice_schedule_guard
  on public.contract_invoice_schedule;
create trigger trg_invoice_schedule_guard
  before insert or update on public.contract_invoice_schedule
  for each row execute function public.contract_invoice_schedule_guard();

create or replace function public.contract_employee_assignments_guard()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_contract_org uuid;
  v_employee_org uuid;
begin
  select c.org_id into v_contract_org
    from public.contracts c where c.id = new.contract_id;
  select e.org_id into v_employee_org
    from public.employees e where e.id = new.employee_id;
  new.org_id := v_contract_org;
  new.updated_at := now();
  if v_employee_org is not null and v_contract_org is not null
     and v_employee_org is distinct from v_contract_org then
    raise exception 'employee belongs to a different organization'
      using errcode = '23514';
  end if;
  if tg_op = 'UPDATE'
     and auth.uid() is not null and not public.is_service_role()
     and not public.can_manage_contract_ops(old.contract_id) then
    raise exception
      'only an owner/admin/manager can change crew assignments'
      using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.contract_employee_assignments_guard()
  from public;
drop trigger if exists trg_crew_assignments_guard
  on public.contract_employee_assignments;
create trigger trg_crew_assignments_guard
  before insert or update on public.contract_employee_assignments
  for each row
  execute function public.contract_employee_assignments_guard();

-- Timesheet -> contract attribution must stay inside one org, so
-- labor cost can never be attributed across organizations in
-- contract_profitability (0032). Separate trigger: the 0005/0013
-- timesheet guard is untouched.
create or replace function public.timesheets_contract_link_guard()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_contract_org uuid;
begin
  if new.contract_id is not null then
    select c.org_id into v_contract_org
      from public.contracts c where c.id = new.contract_id;
    if not found then
      raise exception 'contract % not found', new.contract_id
        using errcode = '23503';
    end if;
    if new.org_id is not null and v_contract_org is not null
       and new.org_id is distinct from v_contract_org then
      raise exception
        'timesheet contract belongs to a different organization'
        using errcode = '23514';
    end if;
    new.org_id := coalesce(new.org_id, v_contract_org);
  end if;
  return new;
end $$;
revoke all on function public.timesheets_contract_link_guard()
  from public;
drop trigger if exists trg_timesheets_contract_link_guard
  on public.timesheets;
create trigger trg_timesheets_contract_link_guard
  before insert or update of contract_id, org_id on public.timesheets
  for each row execute function public.timesheets_contract_link_guard();


-- ============================================================================
-- 6. proposals guard + proposals_visible / write-trigger extension
-- ============================================================================
-- Conversion link/stamp fields are written ONLY by the win/lose RPCs
-- (which set a transaction-local GUC), the service role, or a
-- platform/org admin correcting data. A manager marking a proposal
-- won/lost by hand cannot forge a contract/quote link or stamps.

create or replace function public.proposals_award_link_guard()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_privileged boolean;
begin
  v_privileged := auth.uid() is null
    or public.is_service_role()
    or public.is_platform_admin()
    or coalesce(current_setting('ivibez.proposal_flow', true), '') = '1'
    or (coalesce(new.org_id,
                 case when tg_op = 'UPDATE' then old.org_id end)
          = public.current_org_id()
        and public.is_org_admin());
  if v_privileged then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.contract_id is not null or new.quote_id is not null
       or new.converted_at is not null or new.lost_crm_task_id is not null
    then
      raise exception
        'proposal conversion links are set by the win/lose flow only'
        using errcode = '42501';
    end if;
    return new;
  end if;
  if new.contract_id is distinct from old.contract_id
     or new.quote_id is distinct from old.quote_id
     or new.converted_at is distinct from old.converted_at
     or new.converted_by is distinct from old.converted_by
     or new.won_at is distinct from old.won_at
     or new.won_by is distinct from old.won_by
     or new.lost_at is distinct from old.lost_at
     or new.lost_by is distinct from old.lost_by
     or new.lost_crm_task_id is distinct from old.lost_crm_task_id then
    raise exception
      'proposal conversion links/stamps are set by the win/lose flow only'
      using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.proposals_award_link_guard() from public;
drop trigger if exists trg_proposals_award_link_guard
  on public.proposals;
create trigger trg_proposals_award_link_guard
  before insert or update on public.proposals
  for each row execute function public.proposals_award_link_guard();

-- Staff view: exact 0031 body/order, award + lost + delivery columns
-- APPENDED. Dollar columns masked unless owner/admin/manager/platform
-- (member/employee sees NULL); officer/client-contact emails masked
-- for member, same as client_email. Clients never reach this view
-- (0031) and proposals_client_visible is unchanged.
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
  p.service_request_id,
  p.award_number,
  p.award_date,
  case when public.is_platform_admin()
         or public.current_role_name() in ('owner','admin','manager')
       then p.award_amount end as award_amount,
  case when public.is_platform_admin()
         or public.current_role_name() in ('owner','admin','manager')
       then p.base_period_amount end as base_period_amount,
  case when public.is_platform_admin()
         or public.current_role_name() in ('owner','admin','manager')
       then p.options_amount end as options_amount,
  p.option_years,
  p.period_start,
  p.period_end,
  p.contracting_officer_name,
  case when public.current_role_name() = 'member'
         and not public.is_platform_admin()
       then null else p.contracting_officer_email
  end as contracting_officer_email,
  p.contracting_officer_phone,
  p.client_contact_name,
  case when public.current_role_name() = 'member'
         and not public.is_platform_admin()
       then null else p.client_contact_email end as client_contact_email,
  p.client_contact_phone,
  p.place_of_performance,
  p.payment_terms,
  p.invoicing_terms,
  p.invoicing_frequency,
  p.compliance_notes,
  p.delivery_model,
  p.contract_id,
  p.quote_id,
  p.won_at,
  p.won_by,
  p.converted_at,
  p.converted_by,
  p.lost_reason_category,
  p.lost_reason_detail,
  p.competitor_name,
  case when public.is_platform_admin()
         or public.current_role_name() in ('owner','admin','manager')
       then p.winning_price end as winning_price,
  case when public.is_platform_admin()
         or public.current_role_name() in ('owner','admin','manager')
       then p.our_price end as our_price,
  case when public.is_platform_admin()
         or public.current_role_name() in ('owner','admin','manager')
       then p.price_gap_amount end as price_gap_amount,
  case when public.is_platform_admin()
         or public.current_role_name() in ('owner','admin','manager')
       then p.price_gap_pct end as price_gap_pct,
  p.debrief_requested_at,
  p.debrief_received_at,
  p.debrief_notes,
  p.lessons_learned,
  p.follow_up_date,
  p.follow_up_owner_id,
  p.recompete_date,
  p.lost_at,
  p.lost_by,
  p.lost_crm_task_id
from public.proposals p
where public.is_platform_admin()
   or (p.org_id = public.current_org_id()
       and (public.is_org_admin()
            or (public.current_role_name() in ('manager','member')
                and p.owner_id = auth.uid())));

revoke all on public.proposals_visible from public, anon;
grant select, insert, update, delete on public.proposals_visible
  to authenticated, service_role;

comment on view public.proposals_visible is
  'Staff proposal read/write path (0016/0029/0030/0031 + 0033 award/lost/delivery columns appended, dollars masked unless owner/admin/manager/platform, officer/client emails masked for member). Clients use proposals_client_visible. INSTEAD OF trigger trg_proposals_visible_write handles writes.';

-- Write-through: 0029 body + appended columns. Award/lost detail
-- fields are owner/admin/manager-writable (member writes preserve
-- stored values, never wipe with the masked NULLs they were shown);
-- conversion links/stamps are preserved for everyone except
-- platform/org admin (the RPCs write the base table directly).
create or replace function public.visibility_proposals_visible_write()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_staff boolean := public.is_platform_admin()
    or public.current_role_name() in ('owner','admin','manager');
  v_admin boolean := public.is_platform_admin()
    or (coalesce(new.org_id,
                 case when tg_op = 'UPDATE' then old.org_id end)
          = public.current_org_id()
        and public.is_org_admin());
begin
  if tg_op = 'INSERT' then
    if not (public.is_platform_admin() or (new.org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() in ('manager','member') and new.owner_id = auth.uid())))) then
      raise exception 'not permitted to insert into proposals' using errcode = '42501';
    end if;
    new.id := coalesce(new.id, gen_random_uuid());
    new.status := coalesce(new.status, 'draft');
    new.created_at := coalesce(new.created_at, now());
    new.updated_at := coalesce(new.updated_at, now());
    insert into public.proposals (id, org_id, title, solicitation_number, agency, naics, due_at, questions_deadline, status, estimated_value, awarded_value, owner_id, submitted_at, decision_at, notes, source_url, created_by, created_at, updated_at, client_email, client_name, client_profile_id, client_approval_status, client_approval_note, crm_contact_id, service_request_id, award_number, award_date, award_amount, base_period_amount, options_amount, option_years, period_start, period_end, contracting_officer_name, contracting_officer_email, contracting_officer_phone, client_contact_name, client_contact_email, client_contact_phone, place_of_performance, payment_terms, invoicing_terms, invoicing_frequency, compliance_notes, delivery_model, contract_id, quote_id, lost_reason_category, lost_reason_detail, competitor_name, winning_price, our_price, debrief_requested_at, debrief_received_at, debrief_notes, lessons_learned, follow_up_date, follow_up_owner_id, recompete_date)
    values (new.id, new.org_id, new.title, new.solicitation_number, new.agency, new.naics, new.due_at, new.questions_deadline, new.status,
      case when v_staff then new.estimated_value else null end,
      case when v_staff then new.awarded_value else null end,
      new.owner_id, new.submitted_at, new.decision_at, new.notes, new.source_url, new.created_by, new.created_at, new.updated_at,
      case when v_staff then new.client_email else null end,
      case when v_staff then new.client_name else null end,
      case when v_staff then new.client_profile_id else null end,
      null, null,
      case when v_staff then new.crm_contact_id else null end,
      case when v_staff then new.service_request_id else null end,
      case when v_staff then new.award_number else null end,
      case when v_staff then new.award_date else null end,
      case when v_staff then new.award_amount else null end,
      case when v_staff then new.base_period_amount else null end,
      case when v_staff then new.options_amount else null end,
      case when v_staff then new.option_years else null end,
      case when v_staff then new.period_start else null end,
      case when v_staff then new.period_end else null end,
      case when v_staff then new.contracting_officer_name else null end,
      case when v_staff then new.contracting_officer_email else null end,
      case when v_staff then new.contracting_officer_phone else null end,
      case when v_staff then new.client_contact_name else null end,
      case when v_staff then new.client_contact_email else null end,
      case when v_staff then new.client_contact_phone else null end,
      case when v_staff then new.place_of_performance else null end,
      case when v_staff then new.payment_terms else null end,
      case when v_staff then new.invoicing_terms else null end,
      case when v_staff then new.invoicing_frequency else null end,
      case when v_staff then new.compliance_notes else null end,
      case when v_staff then new.delivery_model else null end,
      case when v_admin then new.contract_id else null end,
      case when v_admin then new.quote_id else null end,
      case when v_staff then new.lost_reason_category else null end,
      case when v_staff then new.lost_reason_detail else null end,
      case when v_staff then new.competitor_name else null end,
      case when v_staff then new.winning_price else null end,
      case when v_staff then new.our_price else null end,
      case when v_staff then new.debrief_requested_at else null end,
      case when v_staff then new.debrief_received_at else null end,
      case when v_staff then new.debrief_notes else null end,
      case when v_staff then new.lessons_learned else null end,
      case when v_staff then new.follow_up_date else null end,
      case when v_staff then new.follow_up_owner_id else null end,
      case when v_staff then new.recompete_date else null end);
    select * into new from public.proposals_visible where id = new.id;
    return new;
  elsif tg_op = 'UPDATE' then
    if not (public.is_platform_admin() or (old.org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() in ('manager','member') and old.owner_id = auth.uid())))) then
      raise exception 'not permitted to update this proposals row' using errcode = '42501';
    end if;
    update public.proposals set org_id = new.org_id, title = new.title, solicitation_number = new.solicitation_number, agency = new.agency, naics = new.naics, due_at = new.due_at, questions_deadline = new.questions_deadline, status = new.status,
      estimated_value = case when v_staff then new.estimated_value else estimated_value end,
      awarded_value = case when v_staff then new.awarded_value else awarded_value end,
      owner_id = new.owner_id, submitted_at = new.submitted_at, decision_at = new.decision_at,
      notes = case when public.current_role_name() = 'client' and not public.is_platform_admin() then notes else new.notes end,
      source_url = new.source_url, created_by = new.created_by, created_at = new.created_at, updated_at = now(),
      client_email = case when v_staff then new.client_email else client_email end,
      client_name = case when v_staff then new.client_name else client_name end,
      client_profile_id = case when v_staff then new.client_profile_id else client_profile_id end,
      client_approval_status = client_approval_status,
      client_approved_at = client_approved_at,
      client_approval_note = client_approval_note,
      crm_contact_id = case when v_staff then new.crm_contact_id else crm_contact_id end,
      service_request_id = case when v_staff then new.service_request_id else service_request_id end,
      award_number = case when v_staff then new.award_number else award_number end,
      award_date = case when v_staff then new.award_date else award_date end,
      award_amount = case when v_staff then new.award_amount else award_amount end,
      base_period_amount = case when v_staff then new.base_period_amount else base_period_amount end,
      options_amount = case when v_staff then new.options_amount else options_amount end,
      option_years = case when v_staff then new.option_years else option_years end,
      period_start = case when v_staff then new.period_start else period_start end,
      period_end = case when v_staff then new.period_end else period_end end,
      contracting_officer_name = case when v_staff then new.contracting_officer_name else contracting_officer_name end,
      contracting_officer_email = case when v_staff then new.contracting_officer_email else contracting_officer_email end,
      contracting_officer_phone = case when v_staff then new.contracting_officer_phone else contracting_officer_phone end,
      client_contact_name = case when v_staff then new.client_contact_name else client_contact_name end,
      client_contact_email = case when v_staff then new.client_contact_email else client_contact_email end,
      client_contact_phone = case when v_staff then new.client_contact_phone else client_contact_phone end,
      place_of_performance = case when v_staff then new.place_of_performance else place_of_performance end,
      payment_terms = case when v_staff then new.payment_terms else payment_terms end,
      invoicing_terms = case when v_staff then new.invoicing_terms else invoicing_terms end,
      invoicing_frequency = case when v_staff then new.invoicing_frequency else invoicing_frequency end,
      compliance_notes = case when v_staff then new.compliance_notes else compliance_notes end,
      delivery_model = case when v_staff then new.delivery_model else delivery_model end,
      contract_id = case when v_admin then new.contract_id else contract_id end,
      quote_id = case when v_admin then new.quote_id else quote_id end,
      lost_reason_category = case when v_staff then new.lost_reason_category else lost_reason_category end,
      lost_reason_detail = case when v_staff then new.lost_reason_detail else lost_reason_detail end,
      competitor_name = case when v_staff then new.competitor_name else competitor_name end,
      winning_price = case when v_staff then new.winning_price else winning_price end,
      our_price = case when v_staff then new.our_price else our_price end,
      debrief_requested_at = case when v_staff then new.debrief_requested_at else debrief_requested_at end,
      debrief_received_at = case when v_staff then new.debrief_received_at else debrief_received_at end,
      debrief_notes = case when v_staff then new.debrief_notes else debrief_notes end,
      lessons_learned = case when v_staff then new.lessons_learned else lessons_learned end,
      follow_up_date = case when v_staff then new.follow_up_date else follow_up_date end,
      follow_up_owner_id = case when v_staff then new.follow_up_owner_id else follow_up_owner_id end,
      recompete_date = case when v_staff then new.recompete_date else recompete_date end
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
revoke all on function public.visibility_proposals_visible_write()
  from public;
drop trigger if exists trg_proposals_visible_write
  on public.proposals_visible;
create trigger trg_proposals_visible_write
  instead of insert or update or delete on public.proposals_visible
  for each row execute function public.visibility_proposals_visible_write();


-- ============================================================================
-- 7. contract_delivery_summary: delivery model + readiness + labor
-- ============================================================================
-- Admin / manager-owner only (it carries labor dollars via
-- contract_profitability). delivery_ready means the required
-- delivery party is in place: crew for self_performed, a contractor
-- (contracts.contractor_id or a live contractor_assignment) for
-- subcontracted, both for mixed. NULL model = not ready (unknown).
-- Labor hours/cost come from contract_profitability (0032):
-- approved/paid WORK timesheets with contract_id set, hours x hourly
-- employee_pay rate. Crew assignment alone does not create labor
-- cost — crew must log time against the contract.

create or replace view public.contract_delivery_summary as
select
  c.id as contract_id,
  c.org_id,
  c.contract_number,
  c.title,
  c.status,
  c.owner_id,
  c.delivery_model,
  c.contractor_required,
  c.crew_required,
  c.contractor_id,
  coalesce(crew.active_crew_count, 0) as active_crew_count,
  coalesce(ca.contractor_assignment_count, 0)
    as contractor_assignment_count,
  (c.contractor_id is not null
   or coalesce(ca.contractor_assignment_count, 0) > 0)
    as has_contractor,
  case c.delivery_model
    when 'self_performed' then coalesce(crew.active_crew_count, 0) > 0
    when 'subcontracted' then c.contractor_id is not null
      or coalesce(ca.contractor_assignment_count, 0) > 0
    when 'mixed' then coalesce(crew.active_crew_count, 0) > 0
      and (c.contractor_id is not null
           or coalesce(ca.contractor_assignment_count, 0) > 0)
    else false
  end as delivery_ready,
  p.labor_hours,
  p.labor_cost,
  p.labor_unrated_hours,
  p.revenue_amount,
  p.expected_profit,
  p.actual_profit
from public.contracts c
left join lateral (
  select count(*) as active_crew_count
  from public.contract_employee_assignments a
  where a.contract_id = c.id and a.status in ('assigned','active')
) crew on true
left join lateral (
  select count(*) as contractor_assignment_count
  from public.contractor_assignments a
  where a.contract_id = c.id and a.status <> 'cancelled'
) ca on true
left join public.contract_profitability p
  on p.contract_id = c.id
where public.is_platform_admin()
   or (c.org_id = public.current_org_id() and public.is_org_admin())
   or (c.org_id = public.current_org_id()
       and public.current_role_name() = 'manager'
       and c.owner_id = auth.uid());

revoke all on public.contract_delivery_summary from public, anon;
grant select on public.contract_delivery_summary
  to authenticated, service_role;

comment on view public.contract_delivery_summary is
  'Delivery model/readiness per contract (0033): contractor_required only subcontracted/mixed, crew_required only self_performed/mixed, delivery_ready when the required party is assigned. Labor/profit joined from contract_profitability (0032). Platform/org admin + manager-owner only; employee/client/contractor get zero rows.';


-- ============================================================================
-- 8. convert_proposal_win: atomic idempotent award conversion
-- ============================================================================
-- Called by POST /api/proposals/[id]/win with the caller's JWT
-- (auth.uid() preserved). SECURITY DEFINER so the multi-table write
-- is one transaction under the proposal row lock; authorization is
-- re-checked inside (platform admin / org owner+admin / manager who
-- owns or created the proposal; service role with actor_id).
-- p_award keys (all optional except an amount must resolve):
--   award_number, award_date, award_amount, base_period_amount,
--   options_amount, option_years, period_start, period_end,
--   contracting_officer_name/email/phone, client_contact_name/
--   email/phone, place_of_performance, payment_terms,
--   invoicing_terms, invoicing_frequency, compliance_notes,
--   delivery_model (default self_performed), entity_type,
--   description/scope, crm_contact_id, quote_id, contractor_id,
--   crew_employee_ids[], crew_lead_employee_id,
--   kickoff_items[{title,description,category,due_date,
--                  client_visible,contractor_visible}],
--   compliance_obligations[{title,description,obligation_type,
--                           frequency,due_date,client_visible,
--                           contractor_visible}],
--   milestones[{title,description,due_date,client_visible}]
-- Amount resolution: award_amount -> stored award_amount ->
-- awarded_value -> base+options -> linked quote amount. Contract
-- final_amount is set from it ONCE at creation; a retry never
-- rewrites the contract total (scope changes own it after that).

create or replace function public.convert_proposal_win(
  p_proposal_id uuid,
  p_award jsonb default '{}'::jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_actor uuid := auth.uid();
  v_award jsonb := coalesce(p_award, '{}'::jsonb);
  prop public.proposals%rowtype;
  v_contract public.contracts%rowtype;
  v_quote public.client_quotes%rowtype;
  v_first_conversion boolean;
  v_already boolean := false;
  v_created_contract boolean := false;
  v_created_quote boolean := false;
  v_created_crm boolean := false;
  v_amount numeric(14,2);
  v_base numeric(14,2);
  v_options numeric(14,2);
  v_delivery text;
  v_client_email text;
  v_client_name text;
  v_client_profile uuid;
  v_crm_id uuid;
  v_quote_id uuid;
  v_contractor_id uuid;
  v_vendor_id uuid;
  v_owner uuid;
  v_tracking text;
  v_anchor date;
  v_start date;
  v_end date;
  v_freq text;
  v_months_step integer;
  v_periods integer;
  v_total_cents bigint;
  v_per_cents bigint;
  v_i integer;
  v_p_start date;
  v_p_end date;
  v_n integer;
  v_milestones integer := 0;
  v_kickoff integer := 0;
  v_schedule integer := 0;
  v_compliance integer := 0;
  v_crew integer := 0;
  v_item jsonb;
  v_idx integer;
begin
  if v_actor is null and public.is_service_role() then
    v_actor := nullif(v_award ->> 'actor_id', '')::uuid;
  end if;
  if v_actor is null and not public.is_service_role() then
    raise exception 'authentication required' using errcode = '42501';
  end if;
  perform set_config('ivibez.proposal_flow', '1', true);

  select * into prop from public.proposals
   where id = p_proposal_id for update;
  if not found then
    raise exception 'proposal not found' using errcode = 'P0002';
  end if;
  if prop.org_id is null then
    raise exception 'proposal has no organization'
      using errcode = '23514';
  end if;
  if not (public.is_service_role()
          or public.is_platform_admin()
          or (prop.org_id = public.current_org_id()
              and public.is_org_admin())
          or (prop.org_id = public.current_org_id()
              and public.current_role_name() = 'manager'
              and (prop.owner_id = v_actor
                   or prop.created_by = v_actor))) then
    raise exception
      'only an owner/admin or the assigned manager can convert this proposal'
      using errcode = '42501';
  end if;

  v_first_conversion := prop.converted_at is null;

  -- Merge award fields: provided non-null values win, stored values
  -- are the fallback, so a bare retry with {} still converts.
  prop.award_number := coalesce(
    nullif(btrim(v_award ->> 'award_number'), ''), prop.award_number);
  prop.award_date := coalesce(
    nullif(v_award ->> 'award_date', '')::date, prop.award_date,
    current_date);
  v_base := coalesce(
    nullif(v_award ->> 'base_period_amount', '')::numeric,
    prop.base_period_amount);
  v_options := coalesce(
    nullif(v_award ->> 'options_amount', '')::numeric,
    prop.options_amount);
  v_amount := coalesce(
    nullif(v_award ->> 'award_amount', '')::numeric,
    prop.award_amount, prop.awarded_value,
    case when v_base is not null or v_options is not null
         then coalesce(v_base, 0) + coalesce(v_options, 0) end);
  prop.option_years := coalesce(
    nullif(v_award ->> 'option_years', '')::integer, prop.option_years);
  v_start := coalesce(nullif(v_award ->> 'period_start', '')::date,
                      prop.period_start);
  v_end := coalesce(nullif(v_award ->> 'period_end', '')::date,
                    prop.period_end);
  if v_start is not null and v_end is not null and v_end < v_start then
    raise exception 'period_end must be on or after period_start'
      using errcode = '23514';
  end if;
  prop.contracting_officer_name := coalesce(
    nullif(btrim(v_award ->> 'contracting_officer_name'), ''),
    prop.contracting_officer_name);
  prop.contracting_officer_email := coalesce(
    lower(nullif(btrim(v_award ->> 'contracting_officer_email'), '')),
    prop.contracting_officer_email);
  prop.contracting_officer_phone := coalesce(
    nullif(btrim(v_award ->> 'contracting_officer_phone'), ''),
    prop.contracting_officer_phone);
  prop.client_contact_name := coalesce(
    nullif(btrim(v_award ->> 'client_contact_name'), ''),
    prop.client_contact_name, prop.client_name);
  prop.client_contact_email := coalesce(
    lower(nullif(btrim(v_award ->> 'client_contact_email'), '')),
    prop.client_contact_email, lower(prop.client_email));
  prop.client_contact_phone := coalesce(
    nullif(btrim(v_award ->> 'client_contact_phone'), ''),
    prop.client_contact_phone);
  prop.place_of_performance := coalesce(
    nullif(btrim(v_award ->> 'place_of_performance'), ''),
    nullif(btrim(v_award ->> 'location'), ''),
    prop.place_of_performance);
  prop.payment_terms := coalesce(
    nullif(btrim(v_award ->> 'payment_terms'), ''), prop.payment_terms);
  prop.invoicing_terms := coalesce(
    nullif(btrim(v_award ->> 'invoicing_terms'), ''),
    prop.invoicing_terms);
  v_freq := coalesce(
    nullif(btrim(v_award ->> 'invoicing_frequency'), ''),
    prop.invoicing_frequency, 'monthly');
  if v_freq not in ('monthly','quarterly','semiannual','annual',
                    'milestone','other') then
    raise exception 'invalid invoicing_frequency %', v_freq
      using errcode = '23514';
  end if;
  prop.compliance_notes := coalesce(
    nullif(btrim(v_award ->> 'compliance_notes'), ''),
    prop.compliance_notes);
  v_delivery := coalesce(
    nullif(btrim(v_award ->> 'delivery_model'), ''),
    prop.delivery_model, 'self_performed');
  if v_delivery not in ('self_performed','subcontracted','mixed') then
    raise exception 'invalid delivery_model %', v_delivery
      using errcode = '23514';
  end if;
  if v_amount is not null and v_amount < 0 then
    raise exception 'award_amount cannot be negative'
      using errcode = '23514';
  end if;
  -- A still-null amount may resolve from the linked approved quote
  -- below; the required-amount check runs after quote resolution.
  v_anchor := coalesce(v_start, prop.award_date, current_date);
  v_owner := coalesce(prop.owner_id, v_actor);
  v_client_email := prop.client_contact_email;
  v_client_name := coalesce(prop.client_contact_name, prop.client_name,
                            prop.agency);

  -- Client profile: link ONLY an existing account whose email is
  -- confirmed (auth.users) and whose role is client/viewer. Staff
  -- accounts are never linked as the client, and no account is
  -- ever created here — an unlinked client claims access later via
  -- the signed-link / claim flow (0020/0029).
  v_client_profile := prop.client_profile_id;
  if v_client_profile is null and v_client_email is not null then
    select p.id into v_client_profile
    from public.profiles p
    join auth.users u on u.id = p.id
    where lower(p.email) = v_client_email
      and coalesce(p.role, 'client') in ('client','viewer')
      and (p.org_id is null or p.org_id = prop.org_id)
      and (u.email_confirmed_at is not null
           or u.phone_confirmed_at is not null)
    order by p.created_at
    limit 1;
  end if;

  -- CRM contact: explicit id (validated) -> proposal link -> exact
  -- same-org email match (advisory-locked so concurrent conversions
  -- for the same client cannot duplicate) -> create as client/won.
  v_crm_id := coalesce(nullif(v_award ->> 'crm_contact_id', '')::uuid,
                       prop.crm_contact_id);
  if v_crm_id is not null and not exists (
       select 1 from public.crm_contacts c
       where c.id = v_crm_id and c.org_id = prop.org_id) then
    raise exception 'crm_contact_id is not in this organization'
      using errcode = '23514';
  end if;
  if v_crm_id is null and v_client_email is not null then
    perform pg_advisory_xact_lock(
      hashtext(prop.org_id::text || ':' || v_client_email));
    select c.id into v_crm_id
    from public.crm_contacts c
    where c.org_id = prop.org_id
      and c.email is not null and lower(c.email) = v_client_email
    order by c.created_at
    limit 1;
  end if;
  if v_crm_id is null then
    insert into public.crm_contacts
      (org_id, kind, name, company, email, phone, source, status,
       service_interest, estimated_value, owner_id, profile_id,
       converted_at, last_contact_at, created_by)
    values
      (prop.org_id, 'client',
       coalesce(v_client_name, prop.title), prop.agency,
       v_client_email, prop.client_contact_phone,
       'proposal_win', 'won', prop.title, v_amount, v_owner,
       v_client_profile, now(), now(), v_actor)
    returning id into v_crm_id;
    v_created_crm := true;
  else
    update public.crm_contacts c set
      kind = 'client',
      status = case when c.status in ('new','contacted','qualified',
                                      'proposal','negotiation','lost')
                    then 'won' else c.status end,
      company = coalesce(c.company, prop.agency),
      email = coalesce(c.email, v_client_email),
      phone = coalesce(c.phone, prop.client_contact_phone),
      profile_id = coalesce(c.profile_id, v_client_profile),
      owner_id = coalesce(c.owner_id, v_owner),
      converted_at = coalesce(c.converted_at, now()),
      last_contact_at = now(),
      updated_at = now()
    where c.id = v_crm_id;
  end if;

  -- Quote: explicit id must be approved/converted (a draft/sent
  -- quote is never silently "approved" here) -> proposal-linked
  -- quote -> create an approved quote from the award amount.
  v_quote_id := coalesce(nullif(v_award ->> 'quote_id', '')::uuid,
                         prop.quote_id);
  if v_quote_id is not null then
    select * into v_quote from public.client_quotes
     where id = v_quote_id for update;
    if not found or v_quote.org_id is distinct from prop.org_id then
      raise exception 'quote_id is not in this organization'
        using errcode = '23514';
    end if;
    if v_quote.proposal_id is not null
       and v_quote.proposal_id is distinct from prop.id then
      raise exception 'quote is already linked to another proposal'
        using errcode = '23514';
    end if;
    if v_quote.status not in ('approved','converted') then
      raise exception
        'quote % is %; only an approved quote can convert (approve it first or omit quote_id)',
        v_quote.quote_number, v_quote.status
        using errcode = '23514';
    end if;
  else
    select * into v_quote from public.client_quotes
     where proposal_id = prop.id for update;
    if found then
      if v_quote.status not in ('approved','converted') then
        raise exception
          'quote % linked to this proposal is %; approve it first or unlink it',
          v_quote.quote_number, v_quote.status
          using errcode = '23514';
      end if;
      v_quote_id := v_quote.id;
    end if;
  end if;
  if v_quote_id is null then
    if v_amount is null then
      raise exception
        'award_amount is required (or set awarded_value / base+options / link an approved quote)'
        using errcode = '23514';
    end if;
    insert into public.client_quotes
      (org_id, service_request_id, crm_contact_id, client_id,
       client_email, client_name, title, scope, amount, status,
       decided_at, decision_note, created_by, assigned_to,
       proposal_id)
    values
      (prop.org_id, prop.service_request_id, v_crm_id,
       v_client_profile, v_client_email, v_client_name, prop.title,
       coalesce(nullif(btrim(v_award ->> 'scope'), ''),
                nullif(btrim(v_award ->> 'description'), '')),
       v_amount, 'approved', now(),
       'Created from proposal award conversion (0033).',
       v_actor, v_owner, prop.id)
    returning * into v_quote;
    v_quote_id := v_quote.id;
    v_created_quote := true;
  end if;
  v_amount := coalesce(v_amount, v_quote.amount);
  if coalesce(v_amount, -1) < 0 then
    raise exception
      'award_amount is required (or set awarded_value / base+options / link an approved quote)'
      using errcode = '23514';
  end if;

  -- Contractor (subcontracted/mixed): optional at win time — the
  -- generated contractor_required flag + kickoff item track that it
  -- is still owed; conversion is never blocked waiting on a sub.
  v_contractor_id :=
    nullif(v_award ->> 'contractor_id', '')::uuid;
  if v_contractor_id is not null then
    select ct.profile_id into v_vendor_id
    from public.contractors ct
    where ct.id = v_contractor_id and ct.org_id = prop.org_id;
    if not found then
      raise exception 'contractor_id is not in this organization'
        using errcode = '23514';
    end if;
  end if;

  -- Contract: existing link wins (retry / manually created), else
  -- create once. The proposal row lock + unique indexes make a
  -- duplicate impossible even under concurrent retries.
  select * into v_contract from public.contracts
   where id = prop.contract_id
      or source_proposal_id = prop.id
   order by (id = prop.contract_id) desc
   limit 1
   for update;
  if found then
    v_already := true;
    if v_contract.status in ('cancelled','closed','terminated') then
      raise exception 'linked contract % is %; reopen it before converting',
        v_contract.contract_number, v_contract.status
        using errcode = '23514';
    end if;
    update public.contracts c set
      source_proposal_id = coalesce(c.source_proposal_id, prop.id),
      crm_contact_id = coalesce(c.crm_contact_id, v_crm_id),
      source_crm_contact_id =
        coalesce(c.source_crm_contact_id, v_crm_id),
      client_id = coalesce(c.client_id, v_client_profile),
      client_email = coalesce(c.client_email, v_client_email),
      client_quote_id = coalesce(c.client_quote_id, v_quote_id),
      award_number = coalesce(c.award_number, prop.award_number),
      delivery_model = coalesce(
        nullif(btrim(v_award ->> 'delivery_model'), ''),
        c.delivery_model, v_delivery),
      contractor_id = coalesce(c.contractor_id, v_contractor_id),
      vendor_id = coalesce(c.vendor_id, v_vendor_id),
      location = coalesce(c.location, prop.place_of_performance),
      payment_terms = coalesce(c.payment_terms, prop.payment_terms),
      period_start = coalesce(c.period_start,
                              v_start::timestamptz),
      period_end = coalesce(c.period_end, v_end::timestamptz),
      final_amount = coalesce(c.final_amount, v_amount),
      updated_at = now(), last_updated = now()
    where c.id = v_contract.id
    returning * into v_contract;
  else
    loop
      v_tracking := 'CON-' || to_char(now(), 'YYYY') || '-'
        || upper(substr(md5(random()::text || clock_timestamp()::text),
                        1, 6));
      exit when not exists (select 1 from public.contracts
                            where tracking_id = v_tracking);
    end loop;
    insert into public.contracts
      (org_id, contract_number, tracking_id, source_type,
       source_proposal_id, service_request_id, source_request_id,
       crm_contact_id, source_crm_contact_id, client_id, client_email,
       client_quote_id, owner_id, contractor_id, vendor_id,
       entity_type, gov_type, entity_name, location, payment_terms,
       title, description, status, admin_status, final_amount,
       period_start, period_end, period_of_performance,
       awarded_at, awarded_by, award_number, delivery_model,
       progress_percentage, payment_status, submitted_at,
       last_updated, created_at, updated_at)
    values
      (prop.org_id, null, v_tracking, 'proposal',
       prop.id, prop.service_request_id, prop.service_request_id,
       v_crm_id, v_crm_id, v_client_profile, v_client_email,
       v_quote_id, v_owner, v_contractor_id, v_vendor_id,
       nullif(btrim(v_award ->> 'entity_type'), ''),
       nullif(btrim(v_award ->> 'entity_type'), ''),
       prop.agency, prop.place_of_performance, prop.payment_terms,
       prop.title,
       coalesce(nullif(btrim(v_award ->> 'description'), ''),
                nullif(btrim(v_award ->> 'scope'), '')),
       'active', 'awarded', v_amount,
       v_start::timestamptz, v_end::timestamptz,
       case when v_start is not null
            then v_start::text || ' to '
                 || coalesce(v_end::text, 'TBD')
                 || case when coalesce(prop.option_years, 0) > 0
                         then ' (+ ' || prop.option_years
                              || ' option year(s))' else '' end
            end,
       prop.award_date::timestamptz, v_actor, prop.award_number,
       v_delivery, 0, 'pending', now(), now(), now(), now())
    returning * into v_contract;
    v_created_contract := true;
  end if;

  -- Quote <-> contract/proposal links; approved -> converted.
  update public.client_quotes q set
    contract_id = coalesce(q.contract_id, v_contract.id),
    proposal_id = coalesce(q.proposal_id, prop.id),
    crm_contact_id = coalesce(q.crm_contact_id, v_crm_id),
    client_id = coalesce(q.client_id, v_client_profile),
    status = case when q.status = 'approved'
                  then 'converted' else q.status end,
    updated_at = now()
  where q.id = v_quote_id
  returning * into v_quote;

  -- Employee crew (self_performed/mixed; harmless if supplied for
  -- subcontracted — assignments are explicit, never invented).
  if jsonb_typeof(v_award -> 'crew_employee_ids') = 'array' then
    insert into public.contract_employee_assignments
      (org_id, contract_id, employee_id, role_on_contract, status,
       start_date, end_date, assigned_by)
    select prop.org_id, v_contract.id, e.id,
           case when e.id = nullif(
                  v_award ->> 'crew_lead_employee_id', '')::uuid
                then 'crew_lead' else 'crew' end,
           'assigned', v_start, v_end, v_actor
    from jsonb_array_elements_text(v_award -> 'crew_employee_ids') x
    join public.employees e
      on e.id = x::uuid and e.org_id = prop.org_id
    on conflict (contract_id, employee_id)
      where status in ('assigned','active') do nothing;
    get diagnostics v_crew = row_count;
    if exists (
      select 1
      from jsonb_array_elements_text(v_award -> 'crew_employee_ids') x
      where not exists (select 1 from public.employees e
                        where e.id = x::uuid
                          and e.org_id = prop.org_id)) then
      raise exception
        'crew_employee_ids contains an employee outside this organization'
        using errcode = '23514';
    end if;
  end if;

  -- Milestones (seed-keyed; client sees kickoff/closeout only).
  insert into public.contract_milestones
    (contract_id, org_id, title, description, due_date, status,
     sort_order, client_visible, created_by, seed_key)
  values
    (v_contract.id, prop.org_id, 'Kickoff meeting',
     'Confirm scope, schedule, contacts and access with the client.',
     v_anchor + 7, 'pending', 10, true, v_actor, 'win_kickoff'),
    (v_contract.id, prop.org_id, 'Transition / staffing complete',
     case v_delivery
       when 'self_performed'
         then 'Employee crew assigned, scheduled and briefed.'
       when 'subcontracted'
         then 'Subcontract executed and subcontractor mobilized.'
       else 'Employee crew and subcontractor both mobilized.' end,
     v_anchor + 14, 'pending', 20, false, v_actor, 'win_transition'),
    (v_contract.id, prop.org_id, 'First invoice sent',
     'First billing period invoiced per the invoice schedule.',
     v_anchor + 30, 'pending', 30, false, v_actor,
     'win_first_invoice')
  on conflict (contract_id, seed_key)
    where contract_id is not null and seed_key is not null
    do nothing;
  get diagnostics v_n = row_count;
  v_milestones := v_milestones + v_n;
  if v_end is not null then
    insert into public.contract_milestones
      (contract_id, org_id, title, description, due_date, status,
       sort_order, client_visible, created_by, seed_key)
    values
      (v_contract.id, prop.org_id, 'Option / renewal review',
       'Decide on option exercise / recompete positioning before the period ends.',
       greatest(v_end - 90, v_anchor), 'pending', 40, false,
       v_actor, 'win_option_review'),
      (v_contract.id, prop.org_id, 'Period end / closeout',
       'Final deliverables, final invoice and closeout records.',
       v_end, 'pending', 50, true, v_actor, 'win_closeout')
    on conflict (contract_id, seed_key)
      where contract_id is not null and seed_key is not null
      do nothing;
    get diagnostics v_n = row_count;
    v_milestones := v_milestones + v_n;
  end if;
  if jsonb_typeof(v_award -> 'milestones') = 'array' then
    v_idx := 0;
    for v_item in select * from jsonb_array_elements(
                    v_award -> 'milestones') loop
      v_idx := v_idx + 1;
      if v_idx > 50 then
        raise exception 'too many milestones (max 50)'
          using errcode = '23514';
      end if;
      insert into public.contract_milestones
        (contract_id, org_id, title, description, due_date, status,
         sort_order, client_visible, created_by, seed_key)
      values
        (v_contract.id, prop.org_id,
         coalesce(nullif(btrim(v_item ->> 'title'), ''), 'Milestone'),
         nullif(btrim(v_item ->> 'description'), ''),
         nullif(v_item ->> 'due_date', '')::date,
         'pending', 100 + v_idx,
         coalesce((v_item ->> 'client_visible')::boolean, false),
         v_actor, 'win_custom_milestone_' || v_idx)
      on conflict (contract_id, seed_key)
        where contract_id is not null and seed_key is not null
        do nothing;
      get diagnostics v_n = row_count;
      v_milestones := v_milestones + v_n;
    end loop;
  end if;

  -- Kickoff checklist: common items + delivery-model items.
  insert into public.contract_kickoff_checklist
    (org_id, contract_id, proposal_id, title, description, category,
     due_date, assigned_to, sort_order, seed_key, client_visible,
     contractor_visible, created_by)
  values
    (prop.org_id, v_contract.id, prop.id,
     'Confirm award documents filed',
     'Signed award/contract, scope and terms filed on the contract record.',
     'kickoff', v_anchor + 3, v_owner, 10, 'win_award_docs',
     false, false, v_actor),
    (prop.org_id, v_contract.id, prop.id,
     'Introduce team to client contact',
     'Confirm contracting officer / client contact, meeting cadence and escalation path.',
     'kickoff', v_anchor + 7, v_owner, 20, 'win_client_intro',
     true, false, v_actor),
    (prop.org_id, v_contract.id, prop.id,
     'Confirm site access and schedule',
     'Place of performance, hours, access/badging and start date confirmed.',
     'access', v_anchor + 7, v_owner, 30, 'win_site_access',
     false, v_delivery <> 'self_performed', v_actor),
    (prop.org_id, v_contract.id, prop.id,
     'Set up invoicing',
     'Billing contact, invoicing terms/frequency and invoice schedule confirmed.',
     'invoicing', v_anchor + 14, v_owner, 40, 'win_invoicing_setup',
     false, false, v_actor),
    (prop.org_id, v_contract.id, prop.id,
     'Confirm insurance and compliance requirements',
     'Certificates, licenses and reporting obligations verified against the award.',
     'compliance', v_anchor + 14, v_owner, 50, 'win_compliance_check',
     false, v_delivery <> 'self_performed', v_actor)
  on conflict (contract_id, seed_key) where seed_key is not null
    do nothing;
  get diagnostics v_n = row_count;
  v_kickoff := v_kickoff + v_n;

  if v_delivery in ('self_performed','mixed') then
    insert into public.contract_kickoff_checklist
      (org_id, contract_id, proposal_id, title, description,
       category, due_date, assigned_to, sort_order, seed_key,
       client_visible, contractor_visible, created_by)
    values
      (prop.org_id, v_contract.id, prop.id,
       'Assign employee crew and crew lead',
       'Crew assignments recorded on the contract; no contractor required for self-performed work.',
       'staffing', v_anchor + 7, v_owner, 60, 'win_crew_assign',
       false, false, v_actor),
      (prop.org_id, v_contract.id, prop.id,
       'Verify crew documents and training',
       'Employee eligibility, certifications and safety training current.',
       'staffing', v_anchor + 14, v_owner, 70, 'win_crew_docs',
       false, false, v_actor),
      (prop.org_id, v_contract.id, prop.id,
       'Set up crew schedule and timesheet coding',
       'Crew logs time against this contract so labor cost flows to profitability.',
       'staffing', v_anchor + 14, v_owner, 80, 'win_crew_timesheets',
       false, false, v_actor),
      (prop.org_id, v_contract.id, prop.id,
       'Stage equipment and supplies',
       'Equipment, materials and supplies ready for day one.',
       'equipment', v_anchor + 14, v_owner, 90, 'win_equipment',
       false, false, v_actor)
    on conflict (contract_id, seed_key) where seed_key is not null
      do nothing;
    get diagnostics v_n = row_count;
    v_kickoff := v_kickoff + v_n;
  end if;

  if v_delivery in ('subcontracted','mixed') then
    insert into public.contract_kickoff_checklist
      (org_id, contract_id, proposal_id, title, description,
       category, due_date, assigned_to, sort_order, seed_key,
       client_visible, contractor_visible, created_by)
    values
      (prop.org_id, v_contract.id, prop.id,
       'Execute subcontract agreement',
       'Signed subcontract with scope, price and period; contractor assignment recorded.',
       'subcontractor', v_anchor + 10, v_owner, 60,
       'win_subcontract', false, true, v_actor),
      (prop.org_id, v_contract.id, prop.id,
       'Verify subcontractor W-9, insurance and licenses',
       'W-9 on file, insurance/license current through the period.',
       'subcontractor', v_anchor + 14, v_owner, 70,
       'win_sub_docs', false, true, v_actor),
      (prop.org_id, v_contract.id, prop.id,
       'Subcontractor kickoff and QA plan',
       'Schedule, quality checks, reporting and escalation agreed with the subcontractor.',
       'subcontractor', v_anchor + 14, v_owner, 80,
       'win_sub_kickoff', false, true, v_actor)
    on conflict (contract_id, seed_key) where seed_key is not null
      do nothing;
    get diagnostics v_n = row_count;
    v_kickoff := v_kickoff + v_n;
  end if;

  if jsonb_typeof(v_award -> 'kickoff_items') = 'array' then
    v_idx := 0;
    for v_item in select * from jsonb_array_elements(
                    v_award -> 'kickoff_items') loop
      v_idx := v_idx + 1;
      if v_idx > 50 then
        raise exception 'too many kickoff_items (max 50)'
          using errcode = '23514';
      end if;
      insert into public.contract_kickoff_checklist
        (org_id, contract_id, proposal_id, title, description,
         category, due_date, assigned_to, sort_order, seed_key,
         client_visible, contractor_visible, created_by)
      values
        (prop.org_id, v_contract.id, prop.id,
         coalesce(nullif(btrim(v_item ->> 'title'), ''),
                  'Kickoff item'),
         nullif(btrim(v_item ->> 'description'), ''),
         case when v_item ->> 'category' in
                ('kickoff','staffing','subcontractor','compliance',
                 'invoicing','access','equipment','other')
              then v_item ->> 'category' else 'other' end,
         nullif(v_item ->> 'due_date', '')::date,
         v_owner, 100 + v_idx, 'win_custom_kickoff_' || v_idx,
         coalesce((v_item ->> 'client_visible')::boolean, false),
         coalesce((v_item ->> 'contractor_visible')::boolean, false),
         v_actor)
      on conflict (contract_id, seed_key) where seed_key is not null
        do nothing;
      get diagnostics v_n = row_count;
      v_kickoff := v_kickoff + v_n;
    end loop;
  end if;

  -- Invoice schedule drafts. With a full period and a periodic
  -- frequency, split the award amount evenly across periods
  -- (remainder cents on the last row, capped at 60 periods);
  -- otherwise one draft row for the full amount. Drafts only —
  -- issuing real invoices stays in the invoices flow (0017).
  v_months_step := case v_freq
    when 'monthly' then 1 when 'quarterly' then 3
    when 'semiannual' then 6 when 'annual' then 12 else null end;
  if v_months_step is not null and v_start is not null
     and v_end is not null and v_end > v_start then
    v_periods := least(60, greatest(1,
      ceil(((extract(year from v_end) - extract(year from v_start)) * 12
            + extract(month from v_end)
            - extract(month from v_start)
            + case when extract(day from v_end)
                        >= extract(day from v_start)
                   then 1 else 0 end)::numeric
           / v_months_step)::integer));
    v_total_cents := round(v_amount * 100)::bigint;
    v_per_cents := v_total_cents / v_periods;
    for v_i in 1..v_periods loop
      v_p_start := (v_start
        + ((v_i - 1) * v_months_step || ' months')::interval)::date;
      v_p_end := least(v_end,
        (v_start + (v_i * v_months_step || ' months')::interval)::date
        - 1);
      insert into public.contract_invoice_schedule
        (org_id, contract_id, proposal_id, label, period_start,
         period_end, due_date, amount_cents, status, sort_order,
         seed_key, notes, created_by)
      values
        (prop.org_id, v_contract.id, prop.id,
         'Invoice — ' || to_char(v_p_start, 'Mon YYYY'),
         v_p_start, v_p_end, v_p_end,
         case when v_i = v_periods
              then v_total_cents - v_per_cents * (v_periods - 1)
              else v_per_cents end,
         'draft', v_i, 'win_schedule_' || v_i,
         'Seeded on proposal win (0033); confirm amount/dates before issuing.',
         v_actor)
      on conflict (contract_id, seed_key) where seed_key is not null
        do nothing;
      get diagnostics v_n = row_count;
      v_schedule := v_schedule + v_n;
    end loop;
  else
    insert into public.contract_invoice_schedule
      (org_id, contract_id, proposal_id, label, period_start,
       period_end, due_date, amount_cents, status, sort_order,
       seed_key, notes, created_by)
    values
      (prop.org_id, v_contract.id, prop.id,
       'Award amount (schedule TBD)', v_start, v_end,
       coalesce(v_start, prop.award_date) + 30,
       round(v_amount * 100)::bigint, 'draft', 1, 'win_schedule_1',
       'Seeded on proposal win (0033); set the real billing schedule before issuing.',
       v_actor)
    on conflict (contract_id, seed_key) where seed_key is not null
      do nothing;
    get diagnostics v_n = row_count;
    v_schedule := v_schedule + v_n;
  end if;

  -- Compliance / reporting obligations.
  insert into public.contract_compliance_obligations
    (org_id, contract_id, proposal_id, title, description,
     obligation_type, frequency, due_date, next_due_date,
     assigned_to, sort_order, seed_key, client_visible,
     contractor_visible, created_by)
  values
    (prop.org_id, v_contract.id, prop.id,
     'Performance reporting',
     coalesce(prop.compliance_notes,
              'Submit required performance/status reports for this award.'),
     'reporting',
     case when v_freq in ('monthly','quarterly','semiannual','annual')
          then v_freq else 'monthly' end,
     v_anchor + 30, v_anchor + 30, v_owner, 10, 'win_reporting',
     false, v_delivery <> 'self_performed', v_actor),
    (prop.org_id, v_contract.id, prop.id,
     'Insurance / license currency check',
     'Confirm insurance and licenses stay current through the period of performance.',
     'insurance', 'annual', v_anchor + 30, v_anchor + 30,
     v_owner, 20, 'win_insurance_check',
     false, v_delivery <> 'self_performed', v_actor),
    (prop.org_id, v_contract.id, prop.id,
     'Closeout records',
     'Retain contract, invoicing and compliance records per award terms.',
     'other', 'once', v_end, v_end, v_owner, 40, 'win_closeout_records',
     false, false, v_actor)
  on conflict (contract_id, seed_key) where seed_key is not null
    do nothing;
  get diagnostics v_n = row_count;
  v_compliance := v_compliance + v_n;
  if coalesce(v_options, 0) > 0 or coalesce(prop.option_years, 0) > 0 then
    insert into public.contract_compliance_obligations
      (org_id, contract_id, proposal_id, title, description,
       obligation_type, frequency, due_date, next_due_date,
       assigned_to, sort_order, seed_key, client_visible,
       contractor_visible, created_by)
    values
      (prop.org_id, v_contract.id, prop.id,
       'Option-year exercise tracking',
       'Track option exercise notices/deadlines and confirm pricing for option periods.',
       'other', 'annual',
       coalesce(v_end - 90, v_anchor + 275),
       coalesce(v_end - 90, v_anchor + 275),
       v_owner, 30, 'win_option_tracking', false, false, v_actor)
    on conflict (contract_id, seed_key) where seed_key is not null
      do nothing;
    get diagnostics v_n = row_count;
    v_compliance := v_compliance + v_n;
  end if;
  if jsonb_typeof(v_award -> 'compliance_obligations') = 'array' then
    v_idx := 0;
    for v_item in select * from jsonb_array_elements(
                    v_award -> 'compliance_obligations') loop
      v_idx := v_idx + 1;
      if v_idx > 50 then
        raise exception 'too many compliance_obligations (max 50)'
          using errcode = '23514';
      end if;
      insert into public.contract_compliance_obligations
        (org_id, contract_id, proposal_id, title, description,
         obligation_type, frequency, due_date, next_due_date,
         assigned_to, sort_order, seed_key, client_visible,
         contractor_visible, created_by)
      values
        (prop.org_id, v_contract.id, prop.id,
         coalesce(nullif(btrim(v_item ->> 'title'), ''),
                  'Compliance obligation'),
         nullif(btrim(v_item ->> 'description'), ''),
         case when v_item ->> 'obligation_type' in
                ('reporting','insurance','license','certification',
                 'audit','invoicing','other')
              then v_item ->> 'obligation_type' else 'other' end,
         case when v_item ->> 'frequency' in
                ('once','monthly','quarterly','semiannual','annual',
                 'ongoing','other')
              then v_item ->> 'frequency' else 'once' end,
         nullif(v_item ->> 'due_date', '')::date,
         nullif(v_item ->> 'due_date', '')::date,
         v_owner, 100 + v_idx, 'win_custom_compliance_' || v_idx,
         coalesce((v_item ->> 'client_visible')::boolean, false),
         coalesce((v_item ->> 'contractor_visible')::boolean, false),
         v_actor)
      on conflict (contract_id, seed_key) where seed_key is not null
        do nothing;
      get diagnostics v_n = row_count;
      v_compliance := v_compliance + v_n;
    end loop;
  end if;

  -- Proposal: won + award fields + links (stamps first time only).
  update public.proposals p set
    status = 'won',
    decision_at = coalesce(p.decision_at, now()),
    awarded_value = v_amount,
    award_number = prop.award_number,
    award_date = prop.award_date,
    award_amount = v_amount,
    base_period_amount = v_base,
    options_amount = v_options,
    option_years = prop.option_years,
    period_start = v_start,
    period_end = v_end,
    contracting_officer_name = prop.contracting_officer_name,
    contracting_officer_email = prop.contracting_officer_email,
    contracting_officer_phone = prop.contracting_officer_phone,
    client_contact_name = prop.client_contact_name,
    client_contact_email = prop.client_contact_email,
    client_contact_phone = prop.client_contact_phone,
    client_email = coalesce(p.client_email, v_client_email),
    client_name = coalesce(p.client_name, v_client_name),
    client_profile_id = coalesce(p.client_profile_id,
                                 v_client_profile),
    place_of_performance = prop.place_of_performance,
    payment_terms = prop.payment_terms,
    invoicing_terms = prop.invoicing_terms,
    invoicing_frequency = v_freq,
    compliance_notes = prop.compliance_notes,
    delivery_model = v_delivery,
    contract_id = v_contract.id,
    quote_id = v_quote_id,
    crm_contact_id = coalesce(p.crm_contact_id, v_crm_id),
    won_at = coalesce(p.won_at, now()),
    won_by = coalesce(p.won_by, v_actor),
    converted_at = coalesce(p.converted_at, now()),
    converted_by = coalesce(p.converted_by, v_actor),
    updated_at = now()
  where p.id = prop.id;

  -- Activity + audit + notifications, first conversion only (retry
  -- must not re-notify). No dollar values in notification text.
  if v_first_conversion then
    insert into public.contract_activity
      (contract_id, actor_id, activity_type, note, details, metadata)
    values
      (v_contract.id, v_actor, 'contract_created',
       'Proposal won — converted to contract',
       'Proposal "' || prop.title || '" converted (0033).',
       jsonb_build_object('proposal_id', prop.id,
                          'award_number', prop.award_number,
                          'delivery_model', v_delivery,
                          'quote_id', v_quote_id,
                          'crm_contact_id', v_crm_id));
    insert into public.audit_logs
      (record_id, table_name, org_id, user_id, action, entity_type,
       entity_id, metadata)
    values
      (v_contract.id::text, 'contracts', prop.org_id, v_actor,
       'proposal_won_converted', 'proposal', prop.id::text,
       jsonb_build_object('contract_id', v_contract.id,
                          'contract_number',
                            v_contract.contract_number,
                          'award_number', prop.award_number,
                          'delivery_model', v_delivery,
                          'quote_id', v_quote_id,
                          'crm_contact_id', v_crm_id,
                          'created_contract', v_created_contract));
    insert into public.notifications
      (user_id, org_id, title, body, link, is_read, type,
       related_type, related_id, actor_id)
    select distinct uid, prop.org_id,
           'Proposal won: ' || prop.title,
           'Converted to contract '
             || coalesce(v_contract.contract_number, '')
             || '. Kickoff checklist, milestones, invoice schedule '
             || 'and compliance obligations are seeded.',
           '/contracts/' || v_contract.id, false,
           'proposal_won', 'contract', v_contract.id, v_actor
    from (
      select p2.id as uid from public.profiles p2
       where p2.org_id = prop.org_id
         and p2.role in ('owner','admin')
      union select v_owner
      union select v_client_profile
    ) recipients
    where uid is not null and uid is distinct from v_actor;
  end if;

  return jsonb_build_object(
    'proposal_id', prop.id,
    'status', 'won',
    'already_converted', v_already or not v_first_conversion,
    'created_contract', v_created_contract,
    'created_quote', v_created_quote,
    'created_crm_contact', v_created_crm,
    'contract_id', v_contract.id,
    'contract_number', v_contract.contract_number,
    'tracking_id', v_contract.tracking_id,
    'quote_id', v_quote_id,
    'quote_number', v_quote.quote_number,
    'crm_contact_id', v_crm_id,
    'client_profile_id', v_client_profile,
    'delivery_model', v_delivery,
    'contractor_required',
      v_delivery in ('subcontracted','mixed'),
    'crew_required', v_delivery in ('self_performed','mixed'),
    'award_amount', v_amount,
    'milestones_seeded', v_milestones,
    'kickoff_items_seeded', v_kickoff,
    'invoice_schedule_rows_seeded', v_schedule,
    'compliance_obligations_seeded', v_compliance,
    'crew_assignments_created', v_crew);
end $$;

revoke all on function public.convert_proposal_win(uuid, jsonb)
  from public, anon;
grant execute on function public.convert_proposal_win(uuid, jsonb)
  to authenticated, service_role;

comment on function public.convert_proposal_win(uuid, jsonb) is
  'Atomic idempotent proposal-win conversion (0033): CRM + verified client profile link + approved quote + contract once + milestones/kickoff (by delivery model)/invoice schedule/compliance/crew seeds. Admin or assigned manager only; retries return the same ids.';


-- ============================================================================
-- 9. record_proposal_loss: atomic idempotent lost debrief
-- ============================================================================
-- Called by POST /api/proposals/[id]/lose. Same authorization as
-- convert_proposal_win. Persists the debrief, creates/links the CRM
-- contact, maintains ONE CRM follow-up task (retry updates it) and
-- ONE CRM activity note, notifies admins/owner first time only.
-- A converted proposal (contract exists) cannot be marked lost.
-- p_loss keys: lost_reason_category, lost_reason_detail,
--   competitor_name, winning_price, our_price,
--   debrief_requested_at, debrief_received_at, debrief_notes,
--   lessons_learned, follow_up_date, follow_up_owner_id,
--   recompete_date, crm_contact_id, client_contact_name/email/phone

create or replace function public.record_proposal_loss(
  p_proposal_id uuid,
  p_loss jsonb default '{}'::jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_actor uuid := auth.uid();
  v_loss jsonb := coalesce(p_loss, '{}'::jsonb);
  prop public.proposals%rowtype;
  v_first_loss boolean;
  v_crm_id uuid;
  v_client_email text;
  v_follow_owner uuid;
  v_follow_date date;
  v_task_id uuid;
  v_created_task boolean := false;
  v_created_crm boolean := false;
begin
  if v_actor is null and public.is_service_role() then
    v_actor := nullif(v_loss ->> 'actor_id', '')::uuid;
  end if;
  if v_actor is null and not public.is_service_role() then
    raise exception 'authentication required' using errcode = '42501';
  end if;
  perform set_config('ivibez.proposal_flow', '1', true);

  select * into prop from public.proposals
   where id = p_proposal_id for update;
  if not found then
    raise exception 'proposal not found' using errcode = 'P0002';
  end if;
  if prop.org_id is null then
    raise exception 'proposal has no organization'
      using errcode = '23514';
  end if;
  if not (public.is_service_role()
          or public.is_platform_admin()
          or (prop.org_id = public.current_org_id()
              and public.is_org_admin())
          or (prop.org_id = public.current_org_id()
              and public.current_role_name() = 'manager'
              and (prop.owner_id = v_actor
                   or prop.created_by = v_actor))) then
    raise exception
      'only an owner/admin or the assigned manager can record this loss'
      using errcode = '42501';
  end if;
  if prop.contract_id is not null or prop.converted_at is not null then
    raise exception
      'proposal already converted to a contract; it cannot be marked lost'
      using errcode = '23514';
  end if;

  v_first_loss := prop.lost_at is null;

  prop.lost_reason_category := coalesce(
    nullif(btrim(v_loss ->> 'lost_reason_category'), ''),
    prop.lost_reason_category);
  if prop.lost_reason_category is not null
     and prop.lost_reason_category not in
       ('price','technical','past_performance','staffing',
        'compliance','incumbent','cancelled','other') then
    raise exception 'invalid lost_reason_category %',
      prop.lost_reason_category using errcode = '23514';
  end if;
  prop.lost_reason_detail := coalesce(
    nullif(btrim(v_loss ->> 'lost_reason_detail'), ''),
    prop.lost_reason_detail);
  prop.competitor_name := coalesce(
    nullif(btrim(v_loss ->> 'competitor_name'), ''),
    nullif(btrim(v_loss ->> 'winner_name'), ''),
    prop.competitor_name);
  prop.winning_price := coalesce(
    nullif(v_loss ->> 'winning_price', '')::numeric,
    prop.winning_price);
  prop.our_price := coalesce(
    nullif(v_loss ->> 'our_price', '')::numeric,
    prop.our_price, prop.estimated_value);
  prop.debrief_requested_at := coalesce(
    nullif(v_loss ->> 'debrief_requested_at', '')::date,
    prop.debrief_requested_at);
  prop.debrief_received_at := coalesce(
    nullif(v_loss ->> 'debrief_received_at', '')::date,
    prop.debrief_received_at);
  if prop.debrief_requested_at is not null
     and prop.debrief_received_at is not null
     and prop.debrief_received_at < prop.debrief_requested_at then
    raise exception
      'debrief_received_at must be on or after debrief_requested_at'
      using errcode = '23514';
  end if;
  prop.debrief_notes := coalesce(
    nullif(btrim(v_loss ->> 'debrief_notes'), ''), prop.debrief_notes);
  prop.lessons_learned := coalesce(
    nullif(btrim(v_loss ->> 'lessons_learned'), ''),
    prop.lessons_learned);
  prop.follow_up_date := coalesce(
    nullif(v_loss ->> 'follow_up_date', '')::date, prop.follow_up_date);
  prop.recompete_date := coalesce(
    nullif(v_loss ->> 'recompete_date', '')::date, prop.recompete_date);
  v_follow_owner := coalesce(
    nullif(v_loss ->> 'follow_up_owner_id', '')::uuid,
    prop.follow_up_owner_id, prop.owner_id, v_actor);
  if v_follow_owner is not null and not exists (
       select 1 from public.profiles p
       where p.id = v_follow_owner
         and (p.org_id = prop.org_id or p.org_id is null)) then
    raise exception 'follow_up_owner_id is not in this organization'
      using errcode = '23514';
  end if;
  prop.client_contact_name := coalesce(
    nullif(btrim(v_loss ->> 'client_contact_name'), ''),
    prop.client_contact_name, prop.client_name);
  prop.client_contact_email := coalesce(
    lower(nullif(btrim(v_loss ->> 'client_contact_email'), '')),
    prop.client_contact_email, lower(prop.client_email));
  prop.client_contact_phone := coalesce(
    nullif(btrim(v_loss ->> 'client_contact_phone'), ''),
    prop.client_contact_phone);
  v_client_email := prop.client_contact_email;
  v_follow_date := coalesce(prop.follow_up_date,
    case when prop.recompete_date is not null
         then greatest(prop.recompete_date - 180, current_date + 7)
         end,
    current_date + 30);

  -- CRM contact: explicit -> proposal link -> email match -> create
  -- (kind contact, status lost; an existing active client keeps its
  -- status — losing one proposal does not lose the client).
  v_crm_id := coalesce(nullif(v_loss ->> 'crm_contact_id', '')::uuid,
                       prop.crm_contact_id);
  if v_crm_id is not null and not exists (
       select 1 from public.crm_contacts c
       where c.id = v_crm_id and c.org_id = prop.org_id) then
    raise exception 'crm_contact_id is not in this organization'
      using errcode = '23514';
  end if;
  if v_crm_id is null and v_client_email is not null then
    perform pg_advisory_xact_lock(
      hashtext(prop.org_id::text || ':' || v_client_email));
    select c.id into v_crm_id
    from public.crm_contacts c
    where c.org_id = prop.org_id
      and c.email is not null and lower(c.email) = v_client_email
    order by c.created_at
    limit 1;
  end if;
  if v_crm_id is null then
    insert into public.crm_contacts
      (org_id, kind, name, company, email, phone, source, status,
       service_interest, owner_id, next_follow_up, created_by)
    values
      (prop.org_id, 'contact',
       coalesce(prop.client_contact_name, prop.agency, prop.title),
       prop.agency, v_client_email, prop.client_contact_phone,
       'proposal_lost', 'lost', prop.title,
       coalesce(prop.owner_id, v_actor), v_follow_date, v_actor)
    returning id into v_crm_id;
    v_created_crm := true;
  else
    update public.crm_contacts c set
      status = case when c.kind = 'client' or c.status = 'active'
                    then c.status else 'lost' end,
      company = coalesce(c.company, prop.agency),
      email = coalesce(c.email, v_client_email),
      phone = coalesce(c.phone, prop.client_contact_phone),
      next_follow_up = coalesce(c.next_follow_up, v_follow_date),
      updated_at = now()
    where c.id = v_crm_id;
  end if;

  -- ONE follow-up task: retry updates the same open task.
  v_task_id := prop.lost_crm_task_id;
  if v_task_id is not null then
    update public.crm_tasks t set
      title = 'Proposal follow-up: ' || prop.title,
      due_date = v_follow_date,
      assigned_to = v_follow_owner,
      contact_id = coalesce(t.contact_id, v_crm_id),
      updated_at = now()
    where t.id = v_task_id and t.status = 'open';
    if not found then
      v_task_id := null;  -- completed/deleted: create a fresh one
    end if;
  end if;
  if v_task_id is null then
    insert into public.crm_tasks
      (org_id, contact_id, title, due_date, priority, status,
       assigned_to, created_by)
    values
      (prop.org_id, v_crm_id,
       'Proposal follow-up: ' || prop.title, v_follow_date,
       'normal', 'open', v_follow_owner, v_actor)
    returning id into v_task_id;
    v_created_task := true;
  end if;

  -- One CRM activity note (marker-checked so retries do not stack).
  insert into public.crm_notes (org_id, contact_id, author_id, body)
  select prop.org_id, v_crm_id, v_actor,
         '[proposal-loss:' || prop.id || '] Proposal lost: '
         || prop.title
         || coalesce(' — reason: ' || prop.lost_reason_category, '')
         || coalesce(' — winner: ' || prop.competitor_name, '')
         || coalesce(' — recompete: ' || prop.recompete_date::text,
                     '')
         || coalesce(E'\nLessons learned: ' || prop.lessons_learned,
                     '')
  where not exists (
    select 1 from public.crm_notes n
    where n.contact_id = v_crm_id
      and n.body like '[proposal-loss:' || prop.id || ']%');

  update public.proposals p set
    status = 'lost',
    decision_at = coalesce(p.decision_at, now()),
    lost_reason_category = prop.lost_reason_category,
    lost_reason_detail = prop.lost_reason_detail,
    competitor_name = prop.competitor_name,
    winning_price = prop.winning_price,
    our_price = prop.our_price,
    debrief_requested_at = prop.debrief_requested_at,
    debrief_received_at = prop.debrief_received_at,
    debrief_notes = prop.debrief_notes,
    lessons_learned = prop.lessons_learned,
    follow_up_date = v_follow_date,
    follow_up_owner_id = v_follow_owner,
    recompete_date = prop.recompete_date,
    client_contact_name = prop.client_contact_name,
    client_contact_email = prop.client_contact_email,
    client_contact_phone = prop.client_contact_phone,
    crm_contact_id = coalesce(p.crm_contact_id, v_crm_id),
    lost_crm_task_id = v_task_id,
    lost_at = coalesce(p.lost_at, now()),
    lost_by = coalesce(p.lost_by, v_actor),
    updated_at = now()
  where p.id = prop.id;

  if v_first_loss then
    insert into public.audit_logs
      (record_id, table_name, org_id, user_id, action, entity_type,
       entity_id, metadata)
    values
      (prop.id::text, 'proposals', prop.org_id, v_actor,
       'proposal_lost_recorded', 'proposal', prop.id::text,
       jsonb_build_object(
         'lost_reason_category', prop.lost_reason_category,
         'competitor_name', prop.competitor_name,
         'crm_contact_id', v_crm_id,
         'crm_task_id', v_task_id,
         'recompete_date', prop.recompete_date));
    insert into public.notifications
      (user_id, org_id, title, body, link, is_read, type,
       related_type, related_id, actor_id)
    select distinct uid, prop.org_id,
           'Proposal lost: ' || prop.title,
           'Debrief recorded. Follow-up task created'
             || coalesce(' for ' || v_follow_date::text, '') || '.',
           '/proposals', false,
           'proposal_lost', 'proposal', prop.id, v_actor
    from (
      select p2.id as uid from public.profiles p2
       where p2.org_id = prop.org_id
         and p2.role in ('owner','admin')
      union select prop.owner_id
      union select v_follow_owner
    ) recipients
    where uid is not null and uid is distinct from v_actor;
  end if;

  select price_gap_amount, price_gap_pct
    into prop.price_gap_amount, prop.price_gap_pct
  from public.proposals where id = prop.id;

  return jsonb_build_object(
    'proposal_id', prop.id,
    'status', 'lost',
    'already_recorded', not v_first_loss,
    'created_crm_contact', v_created_crm,
    'created_crm_task', v_created_task,
    'crm_contact_id', v_crm_id,
    'crm_task_id', v_task_id,
    'follow_up_date', v_follow_date,
    'follow_up_owner_id', v_follow_owner,
    'recompete_date', prop.recompete_date,
    'lost_reason_category', prop.lost_reason_category,
    'competitor_name', prop.competitor_name,
    'winning_price', prop.winning_price,
    'our_price', prop.our_price,
    'price_gap_amount', prop.price_gap_amount,
    'price_gap_pct', prop.price_gap_pct);
end $$;

revoke all on function public.record_proposal_loss(uuid, jsonb)
  from public, anon;
grant execute on function public.record_proposal_loss(uuid, jsonb)
  to authenticated, service_role;

comment on function public.record_proposal_loss(uuid, jsonb) is
  'Atomic idempotent proposal-loss debrief (0033): reason/competitor/prices (generated gap)/debrief dates/lessons/follow-up/recompete persisted, CRM contact + one follow-up task + one activity note. Admin or assigned manager only; converted proposals cannot be marked lost.';


-- ============================================================================
-- Verification (read-only; run after, in ivibez-test first):
--   select column_name from information_schema.columns
--    where table_schema = 'public' and table_name = 'proposals'
--      and (column_name like 'award_%' or column_name like 'lost_%'
--           or column_name in ('contract_id','quote_id',
--                              'delivery_model','competitor_name',
--                              'winning_price','our_price',
--                              'price_gap_amount','price_gap_pct',
--                              'recompete_date'))
--    order by column_name;
--   select tablename, policyname, cmd from pg_policies
--    where schemaname = 'public'
--      and tablename in ('contract_kickoff_checklist',
--                        'contract_invoice_schedule',
--                        'contract_compliance_obligations',
--                        'contract_employee_assignments')
--    order by tablename, cmd;  -- expect 4 policies per table
--   select proname from pg_proc
--    where proname in ('convert_proposal_win','record_proposal_loss',
--                      'is_contract_staff','can_manage_contract_ops');
--   -- Duplicate-contract guard (expect 0 rows):
--   select source_proposal_id, count(*) from public.contracts
--    where source_proposal_id is not null
--    group by 1 having count(*) > 1;
--   -- Visibility (as each JWT): member/client/vendor ->
--   --   select count(*) from contract_invoice_schedule; -- client: own
--   --     only; member/vendor: 0
--   --   select award_amount, winning_price from proposals_visible;
--   --     -- NULL for member; 0 rows for client/vendor
--   --   select count(*) from contract_delivery_summary;
--   --     -- 0 for member/client/vendor; manager: own contracts only
--   -- Re-run this whole file: no errors, no duplicate seeds.
-- End of 0033_proposal_win_flow.sql
-- ============================================================================
