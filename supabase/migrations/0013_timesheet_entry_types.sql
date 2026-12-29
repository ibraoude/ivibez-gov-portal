-- 0013_timesheet_entry_types.sql
-- Timesheet entry types: Work / Holiday / PTO / Sick / Unpaid / Other.
--   * entry_type column (existing rows become 'work'), tracked/filtered/
--     reported by type in admin (Employees page).
--   * Future-date rule enforced in the DB guard trigger, not just the UI:
--     only PTO/Holiday may be future-dated, at most 14 days (2 weeks)
--     ahead of today (America/New_York). Work/Sick/Unpaid/Other hours can
--     never be entered for a future date.
--   * PTO/Holiday may be submitted any day (advance approval); weeks with
--     work entries still submit only on Saturday ET. No-self-approval and
--     identity-field rules from 0005 are preserved verbatim below.
-- Idempotent; safe to re-run. Run in ivibez-test first. Also appended to
-- 0001_full_schema.sql so production can run ONE file.

alter table public.timesheets
  add column if not exists entry_type text not null default 'work';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'timesheets_entry_type_check'
      and conrelid = 'public.timesheets'::regclass
  ) then
    alter table public.timesheets
      add constraint timesheets_entry_type_check
      check (entry_type in ('work','holiday','pto','sick','unpaid','other'));
  end if;
end $$;

comment on column public.timesheets.entry_type is
  'work | holiday | pto | sick | unpaid | other. Only pto/holiday may be future-dated, max 14 days ahead (guard trigger).';

create index if not exists idx_timesheets_entry_type
  on public.timesheets(org_id, entry_type, work_date desc);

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

  -- Entry-type future-date rule (0013): only PTO/Holiday may be entered
  -- ahead, at most 14 days past today (ET). Work/Sick/Unpaid/Other hours
  -- can never be future-dated. Applies on insert and whenever the date or
  -- type changes, so an approved future PTO row can still be paid later.
  if tg_op = 'INSERT'
     or new.work_date is distinct from old.work_date
     or new.entry_type is distinct from old.entry_type then
    if new.work_date > (now() at time zone 'America/New_York')::date then
      if new.entry_type not in ('pto','holiday') then
        raise exception
          'Future dates are only for PTO or Holiday entries. Work hours cannot be entered ahead.'
          using errcode = '23514';
      end if;
      if new.work_date > (now() at time zone 'America/New_York')::date + 14 then
        raise exception
          'PTO/Holiday can be entered at most 2 weeks (14 days) ahead.'
          using errcode = '23514';
      end if;
    end if;
  end if;

  -- Saturday-only submit (draft/rejected -> submitted, or insert submitted).
  -- PTO/Holiday requests are exempt so they can be submitted and approved
  -- ahead of the leave date; work weeks still submit on Saturday.
  if new.status = 'submitted'
     and new.entry_type not in ('pto','holiday')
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

  -- Leave submitted ahead: stamp submitted_at; approval due the Tuesday
  -- after the leave week's Saturday, 12:00 PM ET (same cadence as work).
  if new.status = 'submitted'
     and new.entry_type in ('pto','holiday')
     and (tg_op = 'INSERT' or v_old_status in ('draft','rejected')) then
    v_et_now := now() at time zone 'America/New_York';
    new.submitted_at := now();
    new.approval_due_at :=
      (date_trunc('day', new.work_date::timestamp)
        - extract(dow from new.work_date::timestamp) * interval '1 day'
        + interval '9 days' + interval '12 hours')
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

revoke all on function public.timesheets_guard() from public;

drop trigger if exists trg_timesheets_guard on public.timesheets;
create trigger trg_timesheets_guard
  before insert or update on public.timesheets
  for each row execute function public.timesheets_guard();
