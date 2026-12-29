-- ============================================================================
-- 0026_scope_amount_request_link.sql
--   1. Approving a scope change ADDS its price_impact to the contract total
--      (contracts.final_amount), exactly once, with an audit trail.
--      Reject / withdraw change nothing. Double-approve is impossible:
--      terminal rows stay immutable (0025 guard), the amount is applied
--      inside the same BEFORE UPDATE that flips pending -> approved, and
--      amount_applied_at records that it happened.
--   2. Service requests get a real numeric budget (budget_amount) so a
--      contract linked to a client request can be tracked budget vs
--      contract amount vs contractor payout vs expenses vs profit
--      (Business Reports "Request budget & contract profit").
--   3. expenses.contract_id / contractor_assignments.contract_id so costs
--      can be attributed to a contract for that profit view.
-- Idempotent: safe to re-run. Run in ivibez-test first, then production.
-- INSTALL ORDER: after 0025_contract_progress.sql. Parent appends this
-- file to 0001_full_schema.sql.
--
-- VISIBILITY (unchanged rules, extended to the new columns):
--   budget_amount is masked to NULL for members/employees in
--   service_requests_visible (same as form_data) and the guard trigger
--   stops members changing it. Admin = all, manager = assigned only
--   (existing view WHERE), employee = no dollar values.
--   Scope-change amounts: decide-admin only can approve (0025); the
--   contract total moves only on that approval.
-- ============================================================================


-- ============================================================================
-- 1. Scope-change amount application columns
-- ============================================================================

alter table public.contract_scope_changes
  add column if not exists amount_applied_at timestamptz,
  add column if not exists contract_amount_before numeric,
  add column if not exists contract_amount_after numeric;

comment on column public.contract_scope_changes.amount_applied_at is
  'Set by trg_contract_scope_changes_guard when approval added price_impact to contracts.final_amount (0026). Null = never applied (pending/rejected/withdrawn, or approved before 0026).';


-- ============================================================================
-- 2. Guard trigger, extended: approval applies the amount + audits
-- ============================================================================
-- Same transitions as 0025, plus:
--   * INSERT: applied-fields forced null (client cannot fake them).
--   * pending -> approved (admin, or service-role/SQL approval): locks the
--     contract row, final_amount := coalesce(final_amount,0)+price_impact
--     (price_impact may be negative = credit; result may not go below 0),
--     stamps amount_applied_at/before/after on THIS row, and writes
--     contract_activity + audit_logs rows. All in one transaction with the
--     status flip, so it can never half-apply or apply twice: a second
--     approve attempt hits "terminal rows are immutable" (old.status is
--     already 'approved'), and concurrent approves serialize on the
--     scope-change row lock taken by the UPDATE itself.
--   * pending -> rejected/withdrawn: amount fields stay null, contract
--     total untouched.
--   * Editing a pending row cannot set the applied fields.
-- Scope changes approved BEFORE 0026 keep amount_applied_at null and are
-- NOT retro-applied (their price was never added; re-applying now would
-- silently change totals). Reports label them "approved before amount
-- tracking" via the null marker.

create or replace function public.contract_scope_changes_guard()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_is_admin boolean;
  v_before numeric;
  v_after numeric;
  v_contract_number text;
  v_org_id uuid;
begin
  if tg_op = 'INSERT' then
    -- Applied fields are server-stamped on approval only.
    new.amount_applied_at := null;
    new.contract_amount_before := null;
    new.contract_amount_after := null;
    if auth.uid() is null or public.is_service_role() then
      return new;
    end if;
    if new.status <> 'pending' then
      raise exception 'scope change must start as pending'
        using errcode = '42501';
    end if;
    new.decided_by := null;
    new.decided_at := null;
    new.decision_note := null;
    return new;
  end if;

  -- UPDATE from here. Identity fields are immutable for everyone.
  if new.contract_id is distinct from old.contract_id
     or new.requested_by is distinct from old.requested_by then
    raise exception 'scope change contract/requester cannot be changed'
      using errcode = '42501';
  end if;

  -- Terminal rows are immutable, admins included. This is also the
  -- double-approve / double-apply prevention.
  if old.status <> 'pending' then
    raise exception 'scope change is % and can no longer be edited',
      old.status using errcode = '42501';
  end if;

  if auth.uid() is null or public.is_service_role() then
    -- Service-role / SQL-editor decision: same amount rules as admin.
    if new.status = 'approved' then
      new.decided_by := coalesce(new.decided_by, auth.uid());
      new.decided_at := coalesce(new.decided_at, now());
    end if;
  else
    v_is_admin := public.can_decide_scope_change(old.contract_id);
    if v_is_admin then
      if new.status in ('approved','rejected','withdrawn') then
        new.decided_by := auth.uid();
        new.decided_at := now();
      else
        new.decided_by := null;
        new.decided_at := null;
      end if;
    else
      if new.status not in ('pending','withdrawn') then
        raise exception
          'only an owner/admin can approve or reject a scope change'
          using errcode = '42501';
      end if;
      if new.decided_by is distinct from old.decided_by
         or new.decided_at is distinct from old.decided_at
         or new.decision_note is distinct from old.decision_note then
        raise exception 'decision fields are admin-only'
          using errcode = '42501';
      end if;
    end if;
  end if;

  if new.status = 'approved' and old.amount_applied_at is null then
    -- Apply exactly once, atomically with the approval.
    select c.final_amount, c.contract_number, c.org_id
      into v_before, v_contract_number, v_org_id
    from public.contracts c
    where c.id = old.contract_id
    for update;
    if not found then
      raise exception 'contract % not found', old.contract_id
        using errcode = '23503';
    end if;
    v_before := coalesce(v_before, 0);
    v_after := v_before + coalesce(new.price_impact, 0);
    if v_after < 0 then
      raise exception
        'approving this scope change would make the contract total negative (% + %)',
        v_before, coalesce(new.price_impact, 0)
        using errcode = '23514';
    end if;
    update public.contracts
    set final_amount = v_after,
        last_updated = now(),
        updated_at = now()
    where id = old.contract_id;
    new.amount_applied_at := now();
    new.contract_amount_before := v_before;
    new.contract_amount_after := v_after;

    -- Audit trail: contract timeline + system audit log.
    insert into public.contract_activity
      (contract_id, actor_id, activity_type, note, details, metadata)
    values (
      old.contract_id,
      auth.uid(),
      'scope_change_approved',
      'Scope change approved: ' || new.title,
      'Contract total ' || v_before::text || ' -> ' || v_after::text
        || ' (' || coalesce(new.price_impact, 0)::text || ')',
      jsonb_build_object(
        'scope_change_id', old.id,
        'price_impact', coalesce(new.price_impact, 0),
        'time_impact_days', coalesce(new.time_impact_days, 0),
        'contract_amount_before', v_before,
        'contract_amount_after', v_after,
        'contract_number', v_contract_number));
    insert into public.audit_logs
      (action, table_name, record_id, entity_type, entity_id,
       org_id, user_id, changed_by, changed_at, old_data, new_data, metadata)
    values (
      'scope_change_approved',
      'contract_scope_changes',
      old.id::text,
      'contract',
      old.contract_id::text,
      v_org_id,
      auth.uid(),
      auth.uid(),
      now(),
      jsonb_build_object('status', old.status,
                         'contract_final_amount', v_before),
      jsonb_build_object('status', 'approved',
                         'contract_final_amount', v_after),
      jsonb_build_object(
        'scope_change_id', old.id,
        'title', new.title,
        'price_impact', coalesce(new.price_impact, 0),
        'contract_number', v_contract_number));
  elsif new.status in ('rejected','withdrawn','pending') then
    -- No amount movement; applied fields can never be client-set.
    new.amount_applied_at := null;
    new.contract_amount_before := null;
    new.contract_amount_after := null;
  end if;
  return new;
end $$;

revoke all on function public.contract_scope_changes_guard() from public;

drop trigger if exists trg_contract_scope_changes_guard
  on public.contract_scope_changes;
create trigger trg_contract_scope_changes_guard
  before insert or update on public.contract_scope_changes
  for each row execute function public.contract_scope_changes_guard();


-- ============================================================================
-- 3. Service-request budget (numeric) + visibility
-- ============================================================================
-- The public form stores a budget RANGE as text in form_data->>'budget'
-- ("$1,000–$10,000"). budget_amount is the exact client budget once known
-- (admin/manager sets it on the Requests page, or it is prefilled when a
-- contract is created from the request). Backfill only unambiguous exact
-- numbers from form_data; ranges stay null until a human sets the amount.

alter table public.service_requests
  add column if not exists budget_amount numeric;

do $$
begin
  if not exists (select 1 from pg_constraint
                 where conname = 'service_requests_budget_amount_check'
                   and conrelid = 'public.service_requests'::regclass) then
    alter table public.service_requests
      add constraint service_requests_budget_amount_check
      check (budget_amount is null or budget_amount >= 0);
  end if;
end $$;

update public.service_requests r
set budget_amount = (regexp_replace(r.form_data->>'budget', '[^0-9.]', '', 'g'))::numeric
where r.budget_amount is null
  and r.form_data->>'budget' ~ '^\$?[0-9][0-9,]*(\.[0-9]{1,2})?$';

-- View: same columns/order as 0016 plus budget_amount appended, masked
-- for members exactly like form_data.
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
  r.updated_at,
  case when public.current_role_name() = 'member'
         and not public.is_platform_admin()
       then null else r.budget_amount end as budget_amount
from public.service_requests r
where public.is_platform_admin()
   or (r.org_id = public.current_org_id() and public.is_org_admin())
   or (r.org_id = public.current_org_id()
       and public.current_role_name() in ('manager','member')
       and r.assigned_to = auth.uid())
   or r.submitted_by = auth.uid()
   or r.user_id = auth.uid()
   or r.client_id = auth.uid();

revoke all on public.service_requests_visible from public, anon;
grant select, insert, update, delete
  on public.service_requests_visible to authenticated, service_role;

-- Write trigger: 0016 body + budget_amount (member writes preserve it).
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
    insert into public.service_requests (id, org_id, assigned_to, submitted_by, user_id, client_id, requester_email, title, description, gov_type, gov_entity_type, gov_entity_name, solicitation_number, status, admin_status, awarded, tracking_id, form_data, created_at, updated_at, budget_amount)
    values (new.id, new.org_id, new.assigned_to, new.submitted_by, new.user_id, new.client_id, new.requester_email, new.title, new.description, new.gov_type, new.gov_entity_type, new.gov_entity_name, new.solicitation_number, new.status, new.admin_status, new.awarded, new.tracking_id, new.form_data, new.created_at, new.updated_at, case when public.is_platform_admin() or public.current_role_name() is distinct from 'member' then new.budget_amount else null end);
    select * into new from public.service_requests_visible where id = new.id;
    return new;
  elsif tg_op = 'UPDATE' then
    if not (public.is_platform_admin() or (old.org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() in ('manager','member') and old.assigned_to = auth.uid()))) or old.submitted_by = auth.uid() or old.user_id = auth.uid() or old.client_id = auth.uid()) then
      raise exception 'not permitted to update this service_requests row' using errcode = '42501';
    end if;
    update public.service_requests set org_id = new.org_id, assigned_to = new.assigned_to, submitted_by = new.submitted_by, user_id = new.user_id, client_id = new.client_id, requester_email = new.requester_email, title = new.title, description = new.description, gov_type = new.gov_type, gov_entity_type = new.gov_entity_type, gov_entity_name = new.gov_entity_name, solicitation_number = new.solicitation_number, status = new.status, admin_status = new.admin_status, awarded = new.awarded, tracking_id = new.tracking_id, form_data = case when public.is_platform_admin() or public.current_role_name() is distinct from 'member' then new.form_data else form_data end, created_at = new.created_at, updated_at = now(), budget_amount = case when public.is_platform_admin() or public.current_role_name() is distinct from 'member' then new.budget_amount else budget_amount end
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

-- Guard: members cannot change budget_amount on the base table either
-- (0016 guard body + that one check).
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
  if public.current_role_name() = 'member'
     and new.form_data is distinct from old.form_data then
    raise exception 'employees cannot change form_data'
      using errcode = '42501';
  end if;
  if public.current_role_name() = 'member'
     and new.budget_amount is distinct from old.budget_amount then
    raise exception 'employees cannot change budget_amount'
      using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.visibility_guard_service_requests() from public;
drop trigger if exists trg_visibility_guard_service_requests
  on public.service_requests;
create trigger trg_visibility_guard_service_requests
  before update on public.service_requests
  for each row execute function public.visibility_guard_service_requests();


-- ============================================================================
-- 4. Cost attribution: expenses + contractor assignments -> contract
-- ============================================================================
-- Nullable, ON DELETE SET NULL (cost history survives a contract delete).
-- Existing rows stay unlinked; link them from the Expenses / Contractors
-- pages. Reports count only approved/reimbursed expenses and paid
-- payouts, so linking a draft expense changes nothing until approved.

alter table public.expenses
  add column if not exists contract_id uuid;
alter table public.contractor_assignments
  add column if not exists contract_id uuid;

do $$
begin
  if not exists (select 1 from pg_constraint
                 where conname = 'expenses_contract_id_fkey'
                   and conrelid = 'public.expenses'::regclass) then
    alter table public.expenses
      add constraint expenses_contract_id_fkey
      foreign key (contract_id)
      references public.contracts(id) on delete set null;
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'contractor_assignments_contract_id_fkey'
                   and conrelid = 'public.contractor_assignments'::regclass) then
    alter table public.contractor_assignments
      add constraint contractor_assignments_contract_id_fkey
      foreign key (contract_id)
      references public.contracts(id) on delete set null;
  end if;
end $$;

create index if not exists idx_expenses_contract_id
  on public.expenses(contract_id);
create index if not exists idx_contractor_assignments_contract_id
  on public.contractor_assignments(contract_id);
create index if not exists idx_contracts_service_request_id
  on public.contracts(service_request_id);
create index if not exists idx_contracts_source_request_id
  on public.contracts(source_request_id);


-- ============================================================================
-- Verification (run after, in ivibez-test first):
--   select column_name from information_schema.columns
--    where table_schema='public'
--      and ((table_name='contract_scope_changes'
--            and column_name in ('amount_applied_at',
--              'contract_amount_before','contract_amount_after'))
--        or (table_name='service_requests'
--            and column_name='budget_amount')
--        or (table_name in ('expenses','contractor_assignments')
--            and column_name='contract_id'))
--    order by table_name, column_name;  -- expect 6 rows
--   -- approve flow (transaction, roll back; real pending scope id):
--   -- begin;
--   -- select final_amount from public.contracts where id='<contract>';
--   -- update public.contract_scope_changes set status='approved'
--   --  where id='<pending-scope-change>';
--   -- select final_amount from public.contracts where id='<contract>';
--   --   -- increased by exactly price_impact, once
--   -- select amount_applied_at, contract_amount_before,
--   --        contract_amount_after from public.contract_scope_changes
--   --  where id='<pending-scope-change>';
--   -- update public.contract_scope_changes set status='approved'
--   --  where id='<pending-scope-change>';
--   --   -- ERROR: scope change is approved and can no longer be edited
--   -- rollback;
--   -- reject flow: same with status='rejected' -> final_amount unchanged,
--   -- amount_applied_at stays null.
--   -- budget backfill sanity:
--   -- select count(*) filter (where budget_amount is not null) as exact,
--   --        count(*) filter (where budget_amount is null
--   --          and form_data ? 'budget') as range_only
--   --   from public.service_requests;
-- End of 0026_scope_amount_request_link.sql
-- ============================================================================
