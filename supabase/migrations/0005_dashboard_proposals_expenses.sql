-- ============================================================================
-- 0005_dashboard_proposals_expenses.sql
-- iVIbeZ dashboard: proposal pipeline + employee expenses + weekly timesheet
-- cycle (Saturday submit / Tuesday-noon approval, America/New_York) +
-- no-self-approval. Idempotent: safe to re-run. Also appended to
-- 0001_full_schema.sql so production can run ONE file.
--
-- Run order: 0001 (full) alone, OR 0005 alone on a DB that already has
-- 0001+0002+0003+0004 (needs organizations, employees, timesheets and the
-- helpers current_org_id(), current_role_name(), is_org_manager(),
-- is_org_admin(), is_platform_admin(), set_updated_at()).
--
-- Rules enforced in the DB (not just the UI):
--   * Expense over $75 needs a receipt once it leaves draft:
--     status = 'draft' OR amount <= 75 OR receipt_url is not null.
--   * Nobody approves/reimburses their own timesheet or expense
--     (approved_by / reimbursed_by must differ from the submitter, and the
--     signed-in user cannot move their own row to approved/paid/reimbursed
--     even by naming someone else as approver).
--   * Timesheets move draft/rejected -> submitted only on Saturday
--     America/New_York; approval_due_at is set to the following Tuesday
--     12:00 PM America/New_York. NOTE: this also blocks test/import inserts
--     of already-submitted timesheets on other days -- insert as draft, or
--     submit on Saturday.
--   * Expense approve/reject needs owner/admin/manager; reimburse needs
--     owner/admin (platform admin exempt). Service-role API routes bypass
--     RLS and have no auth.uid(), so a route doing these transitions must
--     check the caller's role itself; the approved_by <> submitter data
--     check still applies to service-role writes.
-- Pay-rate privacy is unchanged: employee_pay stays owner/admin only (0004).
-- ============================================================================

-- ============================= Proposals ====================================

create table if not exists public.proposals (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete cascade,
  title text not null,
  solicitation_number text,
  agency text,
  naics text,
  due_at timestamptz,
  questions_deadline timestamptz,
  status text not null default 'draft'
    check (status in ('draft','in_review','submitted','won','lost',
                      'no_bid','withdrawn')),
  estimated_value numeric(14,2) check (estimated_value is null or estimated_value >= 0),
  awarded_value numeric(14,2) check (awarded_value is null or awarded_value >= 0),
  owner_id uuid,                          -- profiles.id of assignee
  submitted_at timestamptz,
  decision_at timestamptz,                -- won/lost/no_bid/withdrawn
  notes text,                             -- internal only (RLS below)
  source_url text,
  created_by uuid,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- ============================== Expenses ====================================
-- employee_id is set-null (not cascade) so reimbursement history survives
-- removing someone from the roster; profile_id keeps who submitted it.

create table if not exists public.expenses (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete cascade,
  employee_id uuid references public.employees(id) on delete set null,
  profile_id uuid,                        -- submitter auth user
  expense_date date not null default current_date,
  category text,
  vendor text,
  amount numeric(12,2) not null check (amount > 0),
  description text,
  receipt_url text,
  status text not null default 'draft'
    check (status in ('draft','submitted','approved','rejected','reimbursed')),
  submitted_at timestamptz,
  approved_by uuid,
  approved_at timestamptz,
  reimbursed_by uuid,
  reimbursed_at timestamptz,
  rejection_reason text,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  constraint expenses_receipt_over_75_check
    check (status = 'draft' or amount <= 75
           or (receipt_url is not null and btrim(receipt_url) <> ''))
);

-- Same receipt rule for a pre-existing expenses table (partial earlier run).
-- Fails if existing non-draft rows over $75 have no receipt: fix those rows
-- (add receipt_url or move back to draft) and re-run.
do $$
begin
  if not exists (select 1 from pg_constraint
                 where conname = 'expenses_receipt_over_75_check'
                   and conrelid = 'public.expenses'::regclass) then
    alter table public.expenses
      add constraint expenses_receipt_over_75_check
      check (status = 'draft' or amount <= 75
             or (receipt_url is not null and btrim(receipt_url) <> ''));
  end if;
end $$;

-- ===================== Timesheets: weekly cycle =============================

alter table public.timesheets add column if not exists week_start date;
alter table public.timesheets add column if not exists approval_due_at timestamptz;
alter table public.timesheets add column if not exists rejection_reason text;

-- ================== Employees: admin-also-employee link =====================
-- One employees row per login (profile_id unique, from 0004) is what makes
-- the dual role work: the same profile keeps its org role (owner/admin/...)
-- and additionally has an employee row for timesheets/expenses/pay. Ensure
-- the column + uniqueness exist even if 0004's table pre-dated them, without
-- adding a duplicate unique index when 0004 already created one.

alter table public.employees add column if not exists profile_id uuid;

do $$
begin
  if not exists (
    select 1
    from pg_index i
    join pg_class t on t.oid = i.indrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public' and t.relname = 'employees'
      and i.indisunique
      and pg_get_indexdef(i.indexrelid) like '%(profile_id)%'
  ) then
    create unique index idx_employees_profile_unique
      on public.employees(profile_id) where profile_id is not null;
  end if;
end $$;

-- ============================ Indexes =======================================

create index if not exists idx_proposals_org_status_due
  on public.proposals(org_id, status, due_at);
create index if not exists idx_proposals_owner on public.proposals(owner_id, status);
create index if not exists idx_proposals_solicitation
  on public.proposals(solicitation_number);
create index if not exists idx_expenses_org_status
  on public.expenses(org_id, status, expense_date desc);
create index if not exists idx_expenses_employee
  on public.expenses(employee_id, expense_date desc);
create index if not exists idx_expenses_profile
  on public.expenses(profile_id, status);
create index if not exists idx_timesheets_week
  on public.timesheets(org_id, week_start, status);
create index if not exists idx_timesheets_approval_due
  on public.timesheets(approval_due_at) where status = 'submitted';

-- updated_at triggers
do $$
declare t text;
begin
  foreach t in array array['proposals','expenses']
  loop
    execute format('drop trigger if exists trg_%s_updated_at on public.%I', t, t);
    execute format('create trigger trg_%s_updated_at before update on public.%I
                    for each row execute function public.set_updated_at()', t, t);
  end loop;
end $$;

-- ========================= Guard trigger functions ==========================
-- Submitter = profile_id, falling back to the linked employee's profile, so
-- the rule holds even when a row was created with only employee_id set.

create or replace function public.timesheets_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_submitter uuid;
  v_old_submitter uuid;
  v_old_status text;
  v_old_approved_by uuid;
  v_et_now timestamp;
begin
  -- CASE-guarded so OLD is never dereferenced on INSERT.
  v_old_status := case when tg_op = 'UPDATE' then old.status end;
  v_old_approved_by := case when tg_op = 'UPDATE' then old.approved_by end;
  v_submitter := coalesce(new.profile_id,
    (select e.profile_id from public.employees e where e.id = new.employee_id));
  if tg_op = 'UPDATE' then
    v_old_submitter := coalesce(old.profile_id,
      (select e.profile_id from public.employees e where e.id = old.employee_id));
    -- Identity fields are manager-only to change, so a submitter cannot
    -- reassign the row to someone else and then approve it themselves.
    if auth.uid() is not null and not public.is_platform_admin()
       and not public.is_org_manager()
       and (new.profile_id is distinct from old.profile_id
            or new.employee_id is distinct from old.employee_id
            or new.org_id is distinct from old.org_id) then
      raise exception 'Only an owner/admin/manager can change whose timesheet this is.'
        using errcode = '42501';
    end if;
  end if;

  -- Saturday-only submit (draft/rejected -> submitted, or insert submitted).
  if new.status = 'submitted'
     and (tg_op = 'INSERT' or v_old_status in ('draft','rejected')) then
    v_et_now := now() at time zone 'America/New_York';
    if extract(dow from v_et_now) <> 6 then  -- 0=Sun .. 6=Sat
      raise exception
        'Timesheets can only be submitted on Saturday (America/New_York). Save as draft and submit Saturday.'
        using errcode = '23514';
    end if;
    new.submitted_at := now();
    -- Following Tuesday 12:00 PM ET (Saturday + 3 days, DST-safe wall time).
    new.approval_due_at :=
      (date_trunc('day', v_et_now) + interval '3 days' + interval '12 hours')
        at time zone 'America/New_York';
  end if;

  -- No self-approval: approver must differ from submitter, and the signed-in
  -- user cannot approve/pay their own row under someone else's name.
  if new.status in ('approved','paid')
     and (tg_op = 'INSERT' or v_old_status is distinct from new.status
          or v_old_approved_by is distinct from new.approved_by) then
    if (v_submitter is not null
        and (new.approved_by = v_submitter or auth.uid() = v_submitter))
       or (v_old_submitter is not null
        and (new.approved_by = v_old_submitter or auth.uid() = v_old_submitter)) then
      raise exception 'You cannot approve your own timesheet. Another admin/manager must approve it.'
        using errcode = '42501';
    end if;
    if new.approved_at is null then
      new.approved_at := now();
    end if;
  end if;

  return new;
end $$;

create or replace function public.expenses_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_submitter uuid;
  v_old_submitter uuid;
  v_old_status text;
  v_old_approved_by uuid;
  v_old_reimbursed_by uuid;
  v_entering boolean;
begin
  v_old_status := case when tg_op = 'UPDATE' then old.status end;
  v_old_approved_by := case when tg_op = 'UPDATE' then old.approved_by end;
  v_old_reimbursed_by := case when tg_op = 'UPDATE' then old.reimbursed_by end;
  v_submitter := coalesce(new.profile_id,
    (select e.profile_id from public.employees e where e.id = new.employee_id));
  if tg_op = 'UPDATE' then
    v_old_submitter := coalesce(old.profile_id,
      (select e.profile_id from public.employees e where e.id = old.employee_id));
    if auth.uid() is not null and not public.is_platform_admin()
       and not public.is_org_manager()
       and (new.profile_id is distinct from old.profile_id
            or new.employee_id is distinct from old.employee_id
            or new.org_id is distinct from old.org_id) then
      raise exception 'Only an owner/admin/manager can change whose expense this is.'
        using errcode = '42501';
    end if;
  end if;

  if new.status = 'submitted'
     and (tg_op = 'INSERT' or v_old_status in ('draft','rejected')) then
    new.submitted_at := coalesce(new.submitted_at, now());
    if tg_op = 'UPDATE' and v_old_status = 'rejected' then
      new.submitted_at := now();  -- resubmission restarts the clock
    end if;
  end if;

  -- Approve/reject: manager+ only, never the submitter.
  v_entering := new.status in ('approved','rejected')
    and (tg_op = 'INSERT' or v_old_status is distinct from new.status
         or v_old_approved_by is distinct from new.approved_by);
  if v_entering then
    if (v_submitter is not null
        and (new.approved_by = v_submitter or auth.uid() = v_submitter))
       or (v_old_submitter is not null
        and (new.approved_by = v_old_submitter or auth.uid() = v_old_submitter)) then
      raise exception 'You cannot approve your own expense. Another admin/manager must approve it.'
        using errcode = '42501';
    end if;
    if auth.uid() is not null and not public.is_platform_admin()
       and not public.is_org_manager() then
      raise exception 'Only an owner/admin/manager can approve or reject expenses.'
        using errcode = '42501';
    end if;
    if new.status = 'approved' and new.approved_at is null then
      new.approved_at := now();
    end if;
  end if;

  -- Reimburse: owner/admin only, never the submitter.
  v_entering := new.status = 'reimbursed'
    and (tg_op = 'INSERT' or v_old_status is distinct from new.status
         or v_old_reimbursed_by is distinct from new.reimbursed_by);
  if v_entering then
    if (v_submitter is not null
        and (new.reimbursed_by = v_submitter or auth.uid() = v_submitter))
       or (v_old_submitter is not null
        and (new.reimbursed_by = v_old_submitter or auth.uid() = v_old_submitter)) then
      raise exception 'You cannot reimburse your own expense. Another admin must reimburse it.'
        using errcode = '42501';
    end if;
    if auth.uid() is not null and not public.is_platform_admin()
       and not public.is_org_admin() then
      raise exception 'Only an owner/admin can mark expenses reimbursed.'
        using errcode = '42501';
    end if;
    if new.reimbursed_at is null then
      new.reimbursed_at := now();
    end if;
  end if;

  return new;
end $$;

create or replace function public.proposals_stamp()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_old_status text;
begin
  v_old_status := case when tg_op = 'UPDATE' then old.status end;
  if new.status = 'submitted'
     and (tg_op = 'INSERT' or v_old_status is distinct from new.status) then
    new.submitted_at := coalesce(new.submitted_at, now());
  end if;
  if new.status in ('won','lost','no_bid','withdrawn')
     and (tg_op = 'INSERT' or v_old_status is distinct from new.status) then
    new.decision_at := coalesce(new.decision_at, now());
  end if;
  return new;
end $$;

revoke all on function public.timesheets_guard(), public.expenses_guard(),
  public.proposals_stamp() from public;

drop trigger if exists trg_timesheets_guard on public.timesheets;
create trigger trg_timesheets_guard
  before insert or update on public.timesheets
  for each row execute function public.timesheets_guard();

drop trigger if exists trg_expenses_guard on public.expenses;
create trigger trg_expenses_guard
  before insert or update on public.expenses
  for each row execute function public.expenses_guard();

drop trigger if exists trg_proposals_stamp on public.proposals;
create trigger trg_proposals_stamp
  before insert or update on public.proposals
  for each row execute function public.proposals_stamp();

-- ============================== RLS =========================================

alter table public.proposals enable row level security;
alter table public.expenses enable row level security;

grant select, insert, update, delete on public.proposals, public.expenses
  to authenticated;
grant all on public.proposals, public.expenses to service_role;
-- No anon access: proposals/expenses are internal.

-- Proposals: org owner/admin/manager/member read+write; manager+ delete.
-- Clients/vendors/auditors/viewers: no access.
drop policy if exists proposals_select on public.proposals;
create policy proposals_select on public.proposals for select to authenticated
  using (public.is_platform_admin() or
    (org_id = public.current_org_id()
     and public.current_role_name() in ('owner','admin','manager','member')));
drop policy if exists proposals_insert on public.proposals;
create policy proposals_insert on public.proposals for insert to authenticated
  with check (public.is_platform_admin() or
    (org_id = public.current_org_id()
     and public.current_role_name() in ('owner','admin','manager','member')));
drop policy if exists proposals_update on public.proposals;
create policy proposals_update on public.proposals for update to authenticated
  using (public.is_platform_admin() or
    (org_id = public.current_org_id()
     and public.current_role_name() in ('owner','admin','manager','member')))
  with check (public.is_platform_admin() or org_id = public.current_org_id());
drop policy if exists proposals_delete on public.proposals;
create policy proposals_delete on public.proposals for delete to authenticated
  using (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.is_org_manager()));

-- Expenses: own rows (by profile_id or linked employee profile); managers
-- read/approve org rows; owner/admin delete. Own edits only while
-- draft/rejected -- once submitted the row is locked for the submitter.
-- Approve/reject/reimburse role + no-self rules: expenses_guard() above.
drop policy if exists expenses_select on public.expenses;
create policy expenses_select on public.expenses for select to authenticated
  using (public.is_platform_admin() or profile_id = auth.uid()
    or exists (select 1 from public.employees e
               where e.id = expenses.employee_id and e.profile_id = auth.uid())
    or (org_id = public.current_org_id() and public.is_org_manager()));
drop policy if exists expenses_insert on public.expenses;
create policy expenses_insert on public.expenses for insert to authenticated
  with check (public.is_platform_admin() or
    (org_id = public.current_org_id()
     and (profile_id = auth.uid()
          or exists (select 1 from public.employees e
                     where e.id = expenses.employee_id
                       and e.profile_id = auth.uid()))));
drop policy if exists expenses_update on public.expenses;
create policy expenses_update on public.expenses for update to authenticated
  using (public.is_platform_admin()
    or (org_id = public.current_org_id() and public.is_org_manager())
    or (status in ('draft','rejected')
        and (profile_id = auth.uid()
             or exists (select 1 from public.employees e
                        where e.id = expenses.employee_id
                          and e.profile_id = auth.uid()))))
  with check (public.is_platform_admin() or org_id = public.current_org_id());
drop policy if exists expenses_delete on public.expenses;
create policy expenses_delete on public.expenses for delete to authenticated
  using (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.is_org_admin())
    or (status = 'draft'
        and (profile_id = auth.uid()
             or exists (select 1 from public.employees e
                        where e.id = expenses.employee_id
                          and e.profile_id = auth.uid()))));

-- End of 0005_dashboard_proposals_expenses.sql
