-- ============================================================================
-- 0027_scope_backfill_link_fix.sql
-- Backfill: scope changes that were APPROVED before 0026 was installed
-- (or while its guard trigger was missing) never had price_impact added
-- to contracts.final_amount, and amount_applied_at stayed null -- so the
-- Budget & profit panel showed "Approved scope changes $0.00" and the
-- contract total never moved (e.g. IVB-2026-000001: $5,600 + approved
-- $250 chair stayed $5,600 instead of $5,850).
--
-- This migration applies every approved-but-unapplied scope change to its
-- contract total exactly once, in decision order, with the same stamps
-- and audit rows the 0026 trigger writes on a fresh approval.
--
-- Safety / idempotency:
--   * Only rows with status='approved' AND amount_applied_at IS NULL are
--     touched. Re-running finds none and changes nothing.
--   * Scope rows and their contract rows are locked (FOR UPDATE) inside
--     one transaction, so a concurrent approval cannot double-apply.
--   * The 0026 guard trigger (terminal rows immutable) is disabled only
--     for the stamp update inside this transaction, then re-enabled.
--     If anything fails, the whole migration rolls back, trigger included.
--   * A credit that would drive a contract total below 0 is skipped and
--     reported via RAISE NOTICE -- never silently forced. Fix that
--     contract's amount by hand, then re-run this file.
--   * contract_activity + audit_logs rows are written when those tables
--     exist, matching the 0026 approval audit.
-- Run in ivibez-test first, then production. Install order: after 0026.
-- Parent appends this file to 0001_full_schema.sql.
-- ============================================================================

-- Columns exist if 0026 ran; add them anyway so this file also repairs a
-- database where the approval happened before 0026 entirely. (The 0026
-- guard trigger itself still must be installed for FUTURE approvals --
-- run 0026 first if it has not run.)
alter table public.contract_scope_changes
  add column if not exists amount_applied_at timestamptz,
  add column if not exists contract_amount_before numeric,
  add column if not exists contract_amount_after numeric;

do $$
declare
  sc record;
  v_before numeric;
  v_after numeric;
  v_contract_number text;
  v_org_id uuid;
  v_applied integer := 0;
  v_skipped integer := 0;
  v_has_activity boolean := to_regclass('public.contract_activity') is not null;
  v_has_audit boolean := to_regclass('public.audit_logs') is not null;
begin
  -- Terminal-row immutability would block stamping amount_applied_at on
  -- already-approved rows. Disable the guard for this transaction only;
  -- the row locks below provide the exactly-once guarantee instead.
  if exists (
    select 1 from pg_trigger
    where tgname = 'trg_contract_scope_changes_guard'
      and tgrelid = 'public.contract_scope_changes'::regclass
      and not tgisinternal
  ) then
    execute 'alter table public.contract_scope_changes '
         || 'disable trigger trg_contract_scope_changes_guard';
  end if;

  for sc in
    select s.id, s.contract_id, s.title, s.price_impact,
           s.time_impact_days, s.decided_at
    from public.contract_scope_changes s
    where s.status = 'approved'
      and s.amount_applied_at is null
    order by s.decided_at nulls last, s.created_at, s.id
    for update of s
  loop
    select c.final_amount, c.contract_number, c.org_id
      into v_before, v_contract_number, v_org_id
    from public.contracts c
    where c.id = sc.contract_id
    for update;

    if not found then
      v_skipped := v_skipped + 1;
      raise notice '0027 backfill: scope change % skipped, contract % not found',
        sc.id, sc.contract_id;
      continue;
    end if;

    v_before := coalesce(v_before, 0);
    v_after := v_before + coalesce(sc.price_impact, 0);

    if v_after < 0 then
      v_skipped := v_skipped + 1;
      raise notice '0027 backfill: scope change % skipped, % + % would make contract % negative',
        sc.id, v_before, coalesce(sc.price_impact, 0), v_contract_number;
      continue;
    end if;

    update public.contracts
    set final_amount = v_after,
        last_updated = now(),
        updated_at = now()
    where id = sc.contract_id;

    update public.contract_scope_changes
    set amount_applied_at = now(),
        contract_amount_before = v_before,
        contract_amount_after = v_after
    where id = sc.id
      and amount_applied_at is null;

    if v_has_activity then
      insert into public.contract_activity
        (contract_id, actor_id, activity_type, note, details, metadata)
      values (
        sc.contract_id,
        null,
        'scope_change_approved',
        'Scope change approved (amount backfilled by 0027): ' || sc.title,
        'Contract total ' || v_before::text || ' -> ' || v_after::text
          || ' (' || coalesce(sc.price_impact, 0)::text || ')',
        jsonb_build_object(
          'scope_change_id', sc.id,
          'price_impact', coalesce(sc.price_impact, 0),
          'time_impact_days', coalesce(sc.time_impact_days, 0),
          'contract_amount_before', v_before,
          'contract_amount_after', v_after,
          'contract_number', v_contract_number,
          'backfilled_by', '0027_scope_backfill_link_fix'));
    end if;

    if v_has_audit then
      insert into public.audit_logs
        (action, table_name, record_id, entity_type, entity_id,
         org_id, user_id, changed_by, changed_at, old_data, new_data, metadata)
      values (
        'scope_change_amount_backfilled',
        'contract_scope_changes',
        sc.id::text,
        'contract',
        sc.contract_id::text,
        v_org_id,
        null,
        null,
        now(),
        jsonb_build_object('status', 'approved',
                           'contract_final_amount', v_before),
        jsonb_build_object('status', 'approved',
                           'contract_final_amount', v_after),
        jsonb_build_object(
          'scope_change_id', sc.id,
          'title', sc.title,
          'price_impact', coalesce(sc.price_impact, 0),
          'contract_number', v_contract_number,
          'backfilled_by', '0027_scope_backfill_link_fix'));
    end if;

    v_applied := v_applied + 1;
    raise notice '0027 backfill: contract % total % -> % (scope change %)',
      v_contract_number, v_before, v_after, sc.id;
  end loop;

  if exists (
    select 1 from pg_trigger
    where tgname = 'trg_contract_scope_changes_guard'
      and tgrelid = 'public.contract_scope_changes'::regclass
      and not tgisinternal
  ) then
    execute 'alter table public.contract_scope_changes '
         || 'enable trigger trg_contract_scope_changes_guard';
  end if;

  raise notice '0027 backfill complete: % applied, % skipped',
    v_applied, v_skipped;
end $$;

-- ============================================================================
-- Verification (run after, in ivibez-test first):
--   -- No approved scope change should remain unapplied (except any the
--   -- NOTICE log said was skipped for a negative total):
--   select count(*) from public.contract_scope_changes
--    where status = 'approved' and amount_applied_at is null;  -- expect 0
--   -- The chair example:
--   select contract_number, final_amount from public.contracts
--    where contract_number = 'IVB-2026-000001';  -- expect 5850
--   select title, price_impact, amount_applied_at,
--          contract_amount_before, contract_amount_after
--     from public.contract_scope_changes
--    where status = 'approved'
--    order by decided_at;  -- 250.00, stamped, 5600 -> 5850
--   -- Re-run this whole file: NOTICE "0 applied", totals unchanged.
-- End of 0027_scope_backfill_link_fix.sql
-- ============================================================================
