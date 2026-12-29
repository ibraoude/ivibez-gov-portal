-- ============================================================================
-- 0028_contractor_system.sql — contractor system upgrade: richer contractor
-- profile fields, assignment priority/progress, internal contractor notes,
-- contractor reviews, activity tracking, and a compliance view.
-- Idempotent: safe to re-run. Run in ivibez-test FIRST, then production.
-- Take a backup / confirm PITR before running in production.
-- Also appended to 0001_full_schema.sql (one-file production schema).
--
-- INSTALL ORDER: after 0027. Needs contractors / contractor_assignments /
-- contractor_documents (0004), is_platform_admin() / is_org_admin() /
-- current_org_id() / current_role_name() / is_service_role() /
-- set_updated_at() (0001/0015), can_access_contractor() (0016), and
-- contractor_documents.review_status (0021, only for one guarded index —
-- that index is skipped with a NOTICE if 0021 has not run).
-- Degrade-safe: app code selects * and treats every new column/table as
-- optional, so deploying the app before this migration does not break;
-- the new fields simply read as missing until 0028 runs.
--
-- WHAT CHANGES:
--   * contractors: service_area, website, crew_size, years_experience,
--     specialties, internal_notes, compliance_reminder_last_sent_at,
--     last_activity_at.
--   * contractor_assignments: priority (low/normal/high/urgent, default
--     normal), progress_percentage (0-100, default 0).
--   * contractor_notes: internal notes per contractor, optionally
--     visible to that contractor.
--   * contractor_reviews: 1-5 star reviews (overall + optional
--     quality/timeliness/communication), optionally tied to a contract.
--   * Touch trigger: assignment/document insert or update stamps
--     contractors.last_activity_at + updated_at.
--   * contractor_compliance view (security_invoker): roster compliance
--     flags + insurance/license expiry states.
--
-- VISIBILITY / RLS (consistent with 0016 + 0021, checked 2026-12-29):
--   Contractors roster (0016): platform admin all; owner/admin org-wide;
--   manager ONLY contractors they created (created_by = auth.uid()) —
--   managers are NOT org-wide on contractors; contractor own row
--   (profile_id, or profile-email match for the claim flow); employee
--   (member) none. Notes/reviews reuse exactly that manager scope via
--   can_manager_access_contractor(); they do not widen it.
--   Documents (0021) stay owner/admin + contractor's own login only —
--   managers remain excluded (W-9 tax PII). This migration does not
--   touch document policies.
--   contractor_notes:
--     select  platform/owner/admin all; manager who created the
--             contractor; the contractor themselves ONLY rows with
--             visible_to_contractor = true; employees none.
--     insert  platform/owner/admin or that manager, author_id pinned
--             to auth.uid() (defaults to auth.uid() when omitted).
--     update/ author (within manager scope) or platform/owner/admin.
--     delete  A manager cannot edit/delete another author's note; the
--             contractor can never edit/delete notes, visible or not.
--   contractor_reviews:
--     select  platform/owner/admin; manager who created the contractor;
--             the contractor themselves (reviews about them, comment
--             included); employees none.
--     insert  platform/owner/admin or that manager, created_by pinned
--             to auth.uid().
--     update/ author (within manager scope) or platform/owner/admin.
--     delete
--   org_id on notes/reviews is always stamped from the contractor row
--   by trigger; a client-supplied org_id is overwritten, never trusted.
--   service_role bypasses RLS as elsewhere; service-role API routes
--   must do their own authorization.
--
-- WARNING — internal_notes read exposure: it lives on the contractors
-- row, and RLS is row-level, not column-level. Anyone who can select
-- the contractor row (owner/admin, the manager who created them, and
-- the contractor's own login / email-match claim) can read
-- internal_notes through a direct PostgREST select, even if the app
-- never renders it to them. A guard trigger below stops non-admins
-- WRITING internal_notes / compliance_reminder_last_sent_at, but it
-- cannot stop reading. Do not put anything in internal_notes that the
-- contractor or their creating manager must never see; use
-- contractor_notes with visible_to_contractor = false for truly
-- internal remarks (that table's RLS does hide them from the
-- contractor). The app must also strip internal_notes from any
-- contractor-portal response.
-- ============================================================================


-- ============================================================================
-- 1. contractors: profile / compliance / activity columns
-- ============================================================================

alter table public.contractors
  add column if not exists service_area text,
  add column if not exists website text,
  add column if not exists crew_size integer
    check (crew_size is null or crew_size >= 0),
  add column if not exists years_experience integer
    check (years_experience is null or years_experience >= 0),
  add column if not exists specialties text,
  add column if not exists internal_notes text,
  add column if not exists compliance_reminder_last_sent_at timestamptz,
  add column if not exists last_activity_at timestamptz;

comment on column public.contractors.service_area is
  'Free-text service area (states/counties/radius) for matching work.';
comment on column public.contractors.specialties is
  'Free-text specialties; trade remains the primary category.';
comment on column public.contractors.internal_notes is
  'Admin working notes. READABLE by anyone who can select the contractor row (incl. the contractor own login) — RLS has no column level. Keep sensitive remarks in contractor_notes (visible_to_contractor=false). Writes are admin-only via trg_contractors_internal_fields_guard.';
comment on column public.contractors.compliance_reminder_last_sent_at is
  'When the last W-9/agreement/insurance reminder was sent; admin/system-written only.';
comment on column public.contractors.last_activity_at is
  'Stamped by trigger on contractor_assignments / contractor_documents insert or update.';


-- ============================================================================
-- 2. contractor_assignments: priority + progress
-- ============================================================================

alter table public.contractor_assignments
  add column if not exists priority text not null default 'normal'
    check (priority in ('low','normal','high','urgent')),
  add column if not exists progress_percentage numeric not null default 0
    check (progress_percentage >= 0 and progress_percentage <= 100);

-- Backfill only matters if a partial earlier run created the columns
-- nullable; on a clean run both updates match zero rows.
update public.contractor_assignments
   set priority = 'normal' where priority is null;
update public.contractor_assignments
   set progress_percentage = 0 where progress_percentage is null;

comment on column public.contractor_assignments.priority is
  'low | normal | high | urgent (default normal).';
comment on column public.contractor_assignments.progress_percentage is
  'Assignment completion 0-100, maintained by admin/manager (contractors have no update policy on assignments).';


-- ============================================================================
-- 3. Authorization helpers (SECURITY DEFINER, mirroring 0016)
-- ============================================================================
-- can_access_contractor() (0016) = admin OR manager-creator OR self.
-- Notes/reviews need those three audiences separately (a contractor
-- must not see internal notes; a manager must not act org-wide), so
-- split it here. Keep in sync with visibility_contractors_* (0016):
-- manager scope is contractors.created_by = auth.uid() in the same org,
-- NOT org-wide.

create or replace function public.can_admin_contractor(p_contractor_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_contractor_id is not null and auth.uid() is not null and exists (
    select 1 from public.contractors c
    where c.id = p_contractor_id
      and (public.is_platform_admin()
           or (c.org_id = public.current_org_id()
               and public.is_org_admin())))
$$;

create or replace function public.can_manager_access_contractor(
  p_contractor_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_contractor_id is not null and auth.uid() is not null and exists (
    select 1 from public.contractors c
    where c.id = p_contractor_id
      and c.org_id = public.current_org_id()
      and public.current_role_name() = 'manager'
      and c.created_by = auth.uid())
$$;

-- The contractor's own login. Deliberately profile_id only, NOT the
-- email-match claim clause from the roster select policy: notes and
-- reviews open up once the login is actually linked (0023 backfills
-- the link), not merely because a profile shares the email.
create or replace function public.is_contractor_self(p_contractor_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_contractor_id is not null and auth.uid() is not null and exists (
    select 1 from public.contractors c
    where c.id = p_contractor_id
      and c.profile_id = auth.uid())
$$;

revoke all on function public.can_admin_contractor(uuid),
  public.can_manager_access_contractor(uuid),
  public.is_contractor_self(uuid)
  from public;
grant execute on function public.can_admin_contractor(uuid),
  public.can_manager_access_contractor(uuid),
  public.is_contractor_self(uuid)
  to authenticated, service_role;


-- ============================================================================
-- 4. contractor_notes
-- ============================================================================

create table if not exists public.contractor_notes (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete cascade,
  contractor_id uuid not null
    references public.contractors(id) on delete cascade,
  author_id uuid default auth.uid(),
  body text not null
    constraint contractor_notes_body_not_blank check (btrim(body) <> ''),
  visible_to_contractor boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Partial-run repair (0025 pattern): no-ops on a clean create.
alter table public.contractor_notes
  add column if not exists org_id uuid,
  add column if not exists author_id uuid,
  add column if not exists visible_to_contractor boolean not null default false,
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists updated_at timestamptz not null default now();

comment on table public.contractor_notes is
  'Internal notes on a contractor. visible_to_contractor=false (default) hides the note from the contractor; true shows it in their portal. Manager scope = manager who created the contractor (0016), not org-wide.';


-- ============================================================================
-- 5. contractor_reviews
-- ============================================================================

create table if not exists public.contractor_reviews (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete cascade,
  contractor_id uuid not null
    references public.contractors(id) on delete cascade,
  contract_id uuid references public.contracts(id) on delete set null,
  rating integer not null
    constraint contractor_reviews_rating_check
    check (rating >= 1 and rating <= 5),
  quality integer
    constraint contractor_reviews_quality_check
    check (quality is null or (quality >= 1 and quality <= 5)),
  timeliness integer
    constraint contractor_reviews_timeliness_check
    check (timeliness is null or (timeliness >= 1 and timeliness <= 5)),
  communication integer
    constraint contractor_reviews_communication_check
    check (communication is null
           or (communication >= 1 and communication <= 5)),
  comment text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.contractor_reviews
  add column if not exists org_id uuid,
  add column if not exists contract_id uuid,
  add column if not exists quality integer,
  add column if not exists timeliness integer,
  add column if not exists communication integer,
  add column if not exists comment text,
  add column if not exists created_by uuid,
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists updated_at timestamptz not null default now();

do $$
begin
  if not exists (select 1 from pg_constraint
                 where conname = 'contractor_reviews_contract_id_fkey'
                   and conrelid = 'public.contractor_reviews'::regclass) then
    alter table public.contractor_reviews
      add constraint contractor_reviews_contract_id_fkey
      foreign key (contract_id)
      references public.contracts(id) on delete set null;
  end if;
end $$;

comment on table public.contractor_reviews is
  '1-5 star reviews of a contractor (overall rating required; quality/timeliness/communication optional), optionally tied to a contract. The contractor can read reviews about themselves, comment included.';


-- ============================================================================
-- 6. Stamp/guard trigger for notes + reviews
-- ============================================================================
-- org_id always comes from the contractor row, never the client.
-- author/created_by defaults to the caller and is immutable after
-- insert; contractor_id is immutable too (move = delete + re-add, so
-- the audit trail stays honest). A review's contract, when given, must
-- belong to the same org as the contractor. Service role / SQL editor
-- (auth.uid() null) may still set author/created_by explicitly for
-- imports, but org stamping and the contract-org check always run.

create or replace function public.contractor_child_stamp_org()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid;
  v_contract_org uuid;
begin
  select org_id into v_org
  from public.contractors where id = new.contractor_id;
  if not found then
    raise exception 'Contractor not found.' using errcode = '23503';
  end if;
  new.org_id := v_org;

  if tg_op = 'INSERT' then
    if tg_table_name = 'contractor_notes' then
      new.author_id := coalesce(new.author_id, auth.uid());
    else
      new.created_by := coalesce(new.created_by, auth.uid());
    end if;
  else
    new.contractor_id := old.contractor_id;
    if tg_table_name = 'contractor_notes' then
      new.author_id := old.author_id;
    else
      new.created_by := old.created_by;
    end if;
  end if;

  -- Nested IFs, not AND: contractor_notes rows have no contract_id
  -- field, and plpgsql resolves new.contract_id even when the
  -- tg_table_name test is false (42703, caught in pglite testing).
  if tg_table_name = 'contractor_reviews' then
    if new.contract_id is not null then
      select org_id into v_contract_org
      from public.contracts where id = new.contract_id;
      if not found then
        raise exception 'Contract not found.' using errcode = '23503';
      end if;
      if v_org is not null and v_contract_org is not null
         and v_contract_org <> v_org then
        raise exception 'contract belongs to a different organization'
          using errcode = '42501';
      end if;
    end if;
  end if;
  return new;
end $$;

revoke all on function public.contractor_child_stamp_org() from public;

drop trigger if exists trg_contractor_notes_stamp_org
  on public.contractor_notes;
create trigger trg_contractor_notes_stamp_org
  before insert or update on public.contractor_notes
  for each row execute function public.contractor_child_stamp_org();

drop trigger if exists trg_contractor_reviews_stamp_org
  on public.contractor_reviews;
create trigger trg_contractor_reviews_stamp_org
  before insert or update on public.contractor_reviews
  for each row execute function public.contractor_child_stamp_org();

drop trigger if exists trg_contractor_notes_updated_at
  on public.contractor_notes;
create trigger trg_contractor_notes_updated_at
  before update on public.contractor_notes
  for each row execute function public.set_updated_at();

drop trigger if exists trg_contractor_reviews_updated_at
  on public.contractor_reviews;
create trigger trg_contractor_reviews_updated_at
  before update on public.contractor_reviews
  for each row execute function public.set_updated_at();


-- ============================================================================
-- 7. RLS: contractor_notes + contractor_reviews
-- ============================================================================

alter table public.contractor_notes enable row level security;
alter table public.contractor_reviews enable row level security;

revoke all on public.contractor_notes, public.contractor_reviews
  from public, anon;
grant select, insert, update, delete
  on public.contractor_notes, public.contractor_reviews
  to authenticated;
grant all on public.contractor_notes, public.contractor_reviews
  to service_role;

-- ---- notes -----------------------------------------------------------------
drop policy if exists contractor_notes_select on public.contractor_notes;
create policy contractor_notes_select on public.contractor_notes
  for select to authenticated
  using (public.can_admin_contractor(contractor_id)
         or public.can_manager_access_contractor(contractor_id)
         or (visible_to_contractor
             and public.is_contractor_self(contractor_id)));

drop policy if exists contractor_notes_insert on public.contractor_notes;
create policy contractor_notes_insert on public.contractor_notes
  for insert to authenticated
  with check ((public.can_admin_contractor(contractor_id)
               or public.can_manager_access_contractor(contractor_id))
              and author_id = auth.uid());

drop policy if exists contractor_notes_update on public.contractor_notes;
create policy contractor_notes_update on public.contractor_notes
  for update to authenticated
  using (public.can_admin_contractor(contractor_id)
         or (author_id = auth.uid()
             and public.can_manager_access_contractor(contractor_id)))
  with check (public.can_admin_contractor(contractor_id)
              or (author_id = auth.uid()
                  and public.can_manager_access_contractor(contractor_id)));

drop policy if exists contractor_notes_delete on public.contractor_notes;
create policy contractor_notes_delete on public.contractor_notes
  for delete to authenticated
  using (public.can_admin_contractor(contractor_id)
         or (author_id = auth.uid()
             and public.can_manager_access_contractor(contractor_id)));

-- ---- reviews ---------------------------------------------------------------
drop policy if exists contractor_reviews_select on public.contractor_reviews;
create policy contractor_reviews_select on public.contractor_reviews
  for select to authenticated
  using (public.can_admin_contractor(contractor_id)
         or public.can_manager_access_contractor(contractor_id)
         or public.is_contractor_self(contractor_id));

drop policy if exists contractor_reviews_insert on public.contractor_reviews;
create policy contractor_reviews_insert on public.contractor_reviews
  for insert to authenticated
  with check ((public.can_admin_contractor(contractor_id)
               or public.can_manager_access_contractor(contractor_id))
              and created_by = auth.uid());

drop policy if exists contractor_reviews_update on public.contractor_reviews;
create policy contractor_reviews_update on public.contractor_reviews
  for update to authenticated
  using (public.can_admin_contractor(contractor_id)
         or (created_by = auth.uid()
             and public.can_manager_access_contractor(contractor_id)))
  with check (public.can_admin_contractor(contractor_id)
              or (created_by = auth.uid()
                  and public.can_manager_access_contractor(contractor_id)));

drop policy if exists contractor_reviews_delete on public.contractor_reviews;
create policy contractor_reviews_delete on public.contractor_reviews
  for delete to authenticated
  using (public.can_admin_contractor(contractor_id)
         or (created_by = auth.uid()
             and public.can_manager_access_contractor(contractor_id)));


-- ============================================================================
-- 8. Indexes
-- ============================================================================

-- idx_contractors_org (org_id, status) already exists from 0004;
-- re-asserted under its existing name so this is a no-op where present
-- instead of building a duplicate index under a new name.
create index if not exists idx_contractors_org
  on public.contractors(org_id, status);
create index if not exists idx_contractors_email
  on public.contractors(email);
create index if not exists idx_contractor_assignments_contractor_payout
  on public.contractor_assignments(contractor_id, payout_status);
create index if not exists idx_contractor_notes_contractor
  on public.contractor_notes(contractor_id, created_at desc);
create index if not exists idx_contractor_notes_org
  on public.contractor_notes(org_id, created_at desc);
create index if not exists idx_contractor_reviews_contractor
  on public.contractor_reviews(contractor_id, created_at desc);
create index if not exists idx_contractor_reviews_org
  on public.contractor_reviews(org_id, created_at desc);
create index if not exists idx_contractor_reviews_contract
  on public.contractor_reviews(contract_id)
  where contract_id is not null;

-- Documents compliance index needs review_status (0021). Guarded so a
-- database that has not run 0021 yet skips it instead of failing the
-- whole migration; re-running 0028 after 0021 creates it.
do $$
begin
  if to_regclass('public.contractor_documents') is not null
     and exists (select 1 from information_schema.columns
                 where table_schema = 'public'
                   and table_name = 'contractor_documents'
                   and column_name = 'review_status')
     and exists (select 1 from information_schema.columns
                 where table_schema = 'public'
                   and table_name = 'contractor_documents'
                   and column_name = 'expiry_date') then
    execute 'create index if not exists '
         || 'idx_contractor_docs_contractor_review_expiry '
         || 'on public.contractor_documents'
         || '(contractor_id, review_status, expiry_date)';
  else
    raise notice '0028: contractor_documents.review_status/expiry_date '
      'missing (0021 not run?) — skipping '
      'idx_contractor_docs_contractor_review_expiry';
  end if;
end $$;


-- ============================================================================
-- 9. Activity touch + internal-fields write guard
-- ============================================================================

-- Assignment/document activity stamps the contractor. Notes/reviews
-- deliberately do NOT touch: an internal note about a contractor is
-- not contractor activity. SECURITY DEFINER so a contractor uploading
-- their own document (0021) can stamp their row without an update
-- policy on the full roster row. Both old and new contractor are
-- stamped if an assignment/document is reassigned.
create or replace function public.contractor_touch_activity()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.contractors
     set last_activity_at = now(),
         updated_at = now()
   where id in (new.contractor_id,
                case when tg_op = 'UPDATE' then old.contractor_id end);
  return new;
end $$;

revoke all on function public.contractor_touch_activity() from public;

do $$
begin
  if to_regclass('public.contractor_assignments') is not null then
    execute 'drop trigger if exists trg_contractor_assignments_touch_activity '
         || 'on public.contractor_assignments';
    execute 'create trigger trg_contractor_assignments_touch_activity '
         || 'after insert or update on public.contractor_assignments '
         || 'for each row execute function public.contractor_touch_activity()';
  else
    raise notice '0028: contractor_assignments missing — touch trigger skipped';
  end if;
  if to_regclass('public.contractor_documents') is not null then
    execute 'drop trigger if exists trg_contractor_documents_touch_activity '
         || 'on public.contractor_documents';
    execute 'create trigger trg_contractor_documents_touch_activity '
         || 'after insert or update on public.contractor_documents '
         || 'for each row execute function public.contractor_touch_activity()';
  else
    raise notice '0028: contractor_documents missing — touch trigger skipped';
  end if;
end $$;

-- internal_notes / compliance_reminder_last_sent_at are admin-written
-- only. The roster update policy (0016) lets a contractor update their
-- own row and a manager update contractors they created; without this
-- guard either could rewrite internal notes or fake a reminder stamp.
-- Non-admin writes to those two columns are silently reverted (insert:
-- nulled), matching the 0021 document-guard style. The pre-existing
-- trg_contractors_self_approve (0006) still guards status / W-9 /
-- agreement / expiry fields and is untouched. last_activity_at is
-- system-stamped by the touch trigger above and not guarded here.
create or replace function public.contractors_internal_fields_guard()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := new.org_id;
begin
  if tg_op = 'UPDATE' and v_org is null then
    v_org := old.org_id;
  end if;
  if auth.uid() is null or public.is_service_role()
     or public.is_platform_admin()
     or (v_org = public.current_org_id()
         and public.is_org_admin()) then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.internal_notes := null;
    new.compliance_reminder_last_sent_at := null;
  else
    new.internal_notes := old.internal_notes;
    new.compliance_reminder_last_sent_at :=
      old.compliance_reminder_last_sent_at;
  end if;
  return new;
end $$;

revoke all on function public.contractors_internal_fields_guard() from public;

drop trigger if exists trg_contractors_internal_fields_guard
  on public.contractors;
create trigger trg_contractors_internal_fields_guard
  before insert or update on public.contractors
  for each row execute function public.contractors_internal_fields_guard();


-- ============================================================================
-- 10. contractor_compliance view (security_invoker)
-- ============================================================================
-- Safe with RLS because security_invoker = true: the caller's own
-- contractors policies apply, so admin sees the org roster, a manager
-- only contractors they created, a contractor only themselves, and an
-- employee nothing — exactly the roster visibility, no wider.
-- Deliberately built from contractors columns ONLY (the roster flags
-- managers already see per 0021). It does NOT join
-- contractor_documents: documents are admin+own only since 0021, so a
-- manager's document counts would silently read as zero and look like
-- "nothing pending". Pending-document counts belong in admin/own
-- queries against contractor_documents directly.
-- internal_notes is excluded. Expiry states match the app
-- (contractor-system.tsx): none / expired / expiring_30d / ok.
-- is_compliant mirrors the app's critical readiness items: W-9 on
-- file + agreement signed + insurance recorded and not expired
-- (license is not critical there, so it is not required here).
-- Requires PostgreSQL 15+ for security_invoker (Supabase is 15+);
-- skipped with a NOTICE on older servers instead of failing.

do $$
begin
  if current_setting('server_version_num')::integer >= 150000 then
    execute $view$
      create or replace view public.contractor_compliance
      with (security_invoker = true) as
      select
        c.id as contractor_id,
        c.org_id,
        c.company_name,
        c.status,
        c.w9_on_file,
        c.agreement_signed,
        c.insurance_expiry,
        case
          when c.insurance_expiry is null then 'none'
          when c.insurance_expiry < current_date then 'expired'
          when c.insurance_expiry < current_date + 30
            then 'expiring_30d'
          else 'ok'
        end as insurance_state,
        case when c.insurance_expiry is null then null
             else c.insurance_expiry - current_date end
          as insurance_days_until,
        c.license_expiry,
        case
          when c.license_expiry is null then 'none'
          when c.license_expiry < current_date then 'expired'
          when c.license_expiry < current_date + 30
            then 'expiring_30d'
          else 'ok'
        end as license_state,
        case when c.license_expiry is null then null
             else c.license_expiry - current_date end
          as license_days_until,
        (coalesce(c.w9_on_file, false)
         and coalesce(c.agreement_signed, false)
         and c.insurance_expiry is not null
         and c.insurance_expiry >= current_date) as is_compliant,
        c.compliance_reminder_last_sent_at,
        c.last_activity_at
      from public.contractors c
    $view$;
    execute 'revoke all on public.contractor_compliance from public, anon';
    execute 'grant select on public.contractor_compliance '
         || 'to authenticated, service_role';
    execute $comment$
      comment on view public.contractor_compliance is
        'Roster compliance flags + insurance/license expiry states (none/expired/expiring_30d/ok). security_invoker: caller RLS on contractors applies. No document join (0021 manager exclusion would undercount) and no internal_notes.'
    $comment$;
  else
    raise notice '0028: PostgreSQL < 15 — contractor_compliance view '
      'skipped (security_invoker unavailable)';
  end if;
end $$;


-- ============================================================================
-- Verification (run after, in ivibez-test first):
--   -- new columns (expect 8 contractor + 2 assignment rows):
--   select table_name, column_name, data_type, column_default
--     from information_schema.columns
--    where table_schema = 'public'
--      and ((table_name = 'contractors' and column_name in
--            ('service_area','website','crew_size','years_experience',
--             'specialties','internal_notes',
--             'compliance_reminder_last_sent_at','last_activity_at'))
--        or (table_name = 'contractor_assignments' and column_name in
--            ('priority','progress_percentage')))
--    order by table_name, column_name;
--   -- tables + RLS on (expect both true):
--   select relname, relrowsecurity from pg_class
--    where relname in ('contractor_notes','contractor_reviews');
--   -- policies (expect 4 per table: select/insert/update/delete):
--   select tablename, policyname, cmd from pg_policies
--    where schemaname = 'public'
--      and tablename in ('contractor_notes','contractor_reviews')
--    order by tablename, cmd;
--   -- indexes:
--   select indexname from pg_indexes
--    where schemaname = 'public'
--      and indexname in ('idx_contractors_org','idx_contractors_email',
--        'idx_contractor_assignments_contractor_payout',
--        'idx_contractor_docs_contractor_review_expiry',
--        'idx_contractor_notes_contractor','idx_contractor_reviews_contractor')
--    order by indexname;
--   -- triggers:
--   select tgname, tgrelid::regclass from pg_trigger
--    where not tgisinternal
--      and tgname in ('trg_contractor_notes_stamp_org',
--        'trg_contractor_reviews_stamp_org',
--        'trg_contractor_assignments_touch_activity',
--        'trg_contractor_documents_touch_activity',
--        'trg_contractors_internal_fields_guard')
--    order by tgname;
--   -- compliance view is invoker + readable:
--   select relname, reloptions from pg_class
--    where relname = 'contractor_compliance';
--     -- reloptions contains security_invoker=true
--   select contractor_id, company_name, insurance_state, is_compliant
--     from public.contractor_compliance limit 5;
--   -- touch + defaults (transaction, roll back; use a real
--   -- contractor id; service role bypasses RLS, triggers still run):
--   -- begin;
--   -- insert into public.contractor_assignments (contractor_id, title)
--   -- values ('<contractor-uuid>', 'test 0028')
--   -- returning priority, progress_percentage;  -- normal | 0
--   -- select last_activity_at from public.contractors
--   --  where id = '<contractor-uuid>';  -- just now
--   -- insert into public.contractor_notes (contractor_id, body)
--   -- values ('<contractor-uuid>', 'test note')
--   -- returning org_id, visible_to_contractor;
--   --   -- org_id = contractor's org, visible = false
--   -- rollback;
--   -- RLS spot-checks via the app/API (not SQL editor, which bypasses):
--   -- as the contractor login: internal note invisible, visible note
--   -- shown, own reviews shown, cannot insert a note/review, cannot
--   -- change internal_notes on own row (value silently unchanged).
--   -- as a manager who did NOT create the contractor: notes/reviews
--   -- return zero rows. As the creating manager: can add a note and
--   -- a review, cannot edit another author's note. As an employee
--   -- (member): zero rows everywhere.
--   -- Re-run this whole file: no errors, no duplicate anything.
-- End of 0028_contractor_system.sql
-- ============================================================================
