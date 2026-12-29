-- ============================================================================
-- 0025_contract_progress.sql — contract progress tracking: progress updates
-- (with photos), milestones, and scope-change requests per contract.
-- Idempotent: safe to re-run. Run in ivibez-test first, then production.
--
-- INSTALL ORDER: run AFTER 0024_contract_form.sql (uses
-- contracts.contractor_id; re-asserted below so this file also works on a
-- database that skipped 0024, and 0024 later no-ops on that column).
-- Relies on is_platform_admin() / is_org_admin() / current_org_id() /
-- current_role_name() / is_service_role() / set_updated_at() from
-- 0001/0004/0015/0016. Parent appends this file to 0001_full_schema.sql.
--
-- WHAT CHANGES:
--   * New tables contract_progress_updates, contract_progress_photos,
--     contract_milestones, contract_scope_changes, all FK'd to contracts
--     ON DELETE CASCADE, org_id stamped from the contract by trigger
--     (client-supplied org_id is always overwritten).
--   * Private storage bucket 'contract-progress' (10 MB, jpeg/png/webp/
--     heic/heif). Object path convention: {contract_id}/... — the first
--     folder segment MUST be the contract uuid; storage policies parse
--     and authorize on it. No UPDATE policy on objects (no rename/
--     overwrite; upload under a fresh name, storage_path is unique).
--   * contracts.progress_percentage is synced by trigger to the
--     percent_complete of the latest update that carries one (by
--     update_date desc, created_at desc); 0 when no update carries a
--     percent. A text-only update (percent NULL) therefore does not
--     reset progress. Direct writes to progress_percentage still work
--     but are overwritten on the next progress-update insert/update/
--     delete for that contract.
--
-- VISIBILITY / ROLE MATRIX (auth.uid() identities on the contract):
--   internal viewer = platform admin, OR owner/admin of the contract's
--     org (is_org_admin + same org), OR manager/member assigned as
--     contracts.owner_id, OR the contract's contractor (vendor_id =
--     auth.uid(), or contractors.profile_id = auth.uid() via
--     contracts.contractor_id).
--   client          = contracts.client_id = auth.uid(). Sees ONLY
--     client_visible updates/photos/milestones, and scope changes only
--     once status = 'approved'. A user who is both internal and client
--     gets the internal view.
--   can_post        = platform admin, org owner/admin, MANAGER assigned
--     as owner_id (member-assigned can view but not post), contractor.
--     Posts updates/photos/milestones/scope-change requests.
--   decide-admin    = platform admin or org owner/admin ONLY. Decides
--     scope changes; deletes milestones/scope changes; edits/deletes
--     other people's updates and photos.
--   Scope changes: insert always 'pending' with requested_by =
--     auth.uid(). While pending the requester may edit or withdraw
--     (pending -> withdrawn); only a decide-admin may approve/reject
--     (decided_by/decided_at stamped by trigger, client values ignored).
--     Terminal rows (approved/rejected/withdrawn) are immutable for
--     every authenticated user, admins included — corrections go
--     through service_role / SQL editor, which bypass the guard.
--   Milestones: completed_at/completed_by stamped when status becomes
--     'done', cleared when it leaves 'done'.
--   service_role bypasses RLS and the scope-change guard as elsewhere;
--   service-role API routes must do their own authorization.
-- ============================================================================


-- ============================================================================
-- 0. Dependency re-assert: contracts.contractor_id (from 0024)
-- ============================================================================

alter table public.contracts
  add column if not exists contractor_id uuid;

do $$
begin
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

create index if not exists idx_contracts_contractor_id
  on public.contracts(contractor_id);


-- ============================================================================
-- 1. Tables
-- ============================================================================

create table if not exists public.contract_progress_updates (
  id uuid default gen_random_uuid() not null primary key,
  contract_id uuid not null
    references public.contracts(id) on delete cascade,
  org_id uuid references public.organizations(id) on delete cascade,
  author_id uuid,
  author_name text,
  update_date date not null default current_date,
  summary text not null,
  percent_complete numeric
    constraint contract_progress_updates_percent_check
    check (percent_complete is null
           or (percent_complete >= 0 and percent_complete <= 100)),
  hours_worked numeric
    constraint contract_progress_updates_hours_check
    check (hours_worked is null or hours_worked >= 0),
  crew_count integer
    constraint contract_progress_updates_crew_check
    check (crew_count is null or crew_count >= 0),
  issues text,
  next_steps text,
  client_visible boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.contract_progress_photos (
  id uuid default gen_random_uuid() not null primary key,
  update_id uuid not null
    references public.contract_progress_updates(id) on delete cascade,
  contract_id uuid not null
    references public.contracts(id) on delete cascade,
  org_id uuid references public.organizations(id) on delete cascade,
  storage_path text not null unique,
  file_name text,
  mime_type text,
  size_bytes bigint
    constraint contract_progress_photos_size_check
    check (size_bytes is null or size_bytes >= 0),
  caption text,
  uploaded_by uuid,
  created_at timestamptz not null default now()
);

-- contract_milestones ALREADY EXISTS from 0001 as a legacy
-- service-request table: (completed, completed_at, id, request_id,
-- title) with NO contract_id. A plain "create table if not exists"
-- therefore no-ops and the contract_id index below failed with
-- ERROR 42703. Fix: create (fresh DBs only), then ALTER ... ADD COLUMN
-- IF NOT EXISTS for every progress column, so this runs on both the
-- legacy table and a fresh one, and after a partial failed run.
-- contract_id stays NULLABLE: legacy request_id rows keep working
-- under their 0016 visibility_* policies; new progress rows always
-- carry contract_id (RLS insert requires can_post(contract_id),
-- which is false for NULL).
create table if not exists public.contract_milestones (
  id uuid default gen_random_uuid() not null primary key,
  request_id uuid,
  completed boolean default false,
  completed_at timestamptz,
  title text not null
);

alter table public.contract_milestones
  add column if not exists contract_id uuid,
  add column if not exists org_id uuid,
  add column if not exists description text,
  add column if not exists due_date date,
  add column if not exists status text not null default 'pending',
  add column if not exists sort_order integer not null default 0,
  add column if not exists completed_by uuid,
  add column if not exists client_visible boolean not null default true,
  add column if not exists created_by uuid,
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists updated_at timestamptz not null default now();

do $$
begin
  if not exists (select 1 from pg_constraint
                 where conname = 'contract_milestones_contract_id_fkey'
                   and conrelid = 'public.contract_milestones'::regclass) then
    alter table public.contract_milestones
      add constraint contract_milestones_contract_id_fkey
      foreign key (contract_id)
      references public.contracts(id) on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'contract_milestones_org_id_fkey'
                   and conrelid = 'public.contract_milestones'::regclass) then
    alter table public.contract_milestones
      add constraint contract_milestones_org_id_fkey
      foreign key (org_id)
      references public.organizations(id) on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'contract_milestones_status_check'
                   and conrelid = 'public.contract_milestones'::regclass) then
    alter table public.contract_milestones
      add constraint contract_milestones_status_check
      check (status in ('pending','in_progress','done','blocked'));
  end if;
end $$;

-- Backfill legacy rows: completed=true -> status 'done'.
update public.contract_milestones
set status = 'done'
where completed is true and status = 'pending';

create table if not exists public.contract_scope_changes (
  id uuid default gen_random_uuid() not null primary key,
  contract_id uuid not null
    references public.contracts(id) on delete cascade,
  org_id uuid references public.organizations(id) on delete cascade,
  requested_by uuid,
  requested_by_name text,
  title text not null,
  description text,
  reason text,
  price_impact numeric not null default 0,
  time_impact_days integer not null default 0,
  status text not null default 'pending'
    constraint contract_scope_changes_status_check
    check (status in ('pending','approved','rejected','withdrawn')),
  decided_by uuid,
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_contract_progress_updates_contract
  on public.contract_progress_updates
     (contract_id, update_date desc, created_at desc);
create index if not exists idx_contract_progress_updates_org
  on public.contract_progress_updates(org_id);
create index if not exists idx_contract_progress_updates_author
  on public.contract_progress_updates(author_id);
create index if not exists idx_contract_progress_photos_update
  on public.contract_progress_photos(update_id);
create index if not exists idx_contract_progress_photos_contract
  on public.contract_progress_photos(contract_id);
create index if not exists idx_contract_progress_photos_org
  on public.contract_progress_photos(org_id);
create index if not exists idx_contract_milestones_contract
  on public.contract_milestones(contract_id, sort_order, due_date);
create index if not exists idx_contract_milestones_org
  on public.contract_milestones(org_id);
create index if not exists idx_contract_scope_changes_contract
  on public.contract_scope_changes(contract_id, status, created_at desc);
create index if not exists idx_contract_scope_changes_org
  on public.contract_scope_changes(org_id);
create index if not exists idx_contract_scope_changes_requested_by
  on public.contract_scope_changes(requested_by);


-- ============================================================================
-- 2. Authorization helpers (SECURITY DEFINER)
-- ============================================================================
-- SECURITY DEFINER so policies do not recurse through RLS on contracts /
-- contractors / profiles; the role/org/assignment logic inside IS the
-- authorization. Keep in sync with the contracts_visible WHERE clause
-- (0016/0024), plus contractor access which 0024 added to the view.

-- The contract's contractor: legacy vendor_id login, or the contractors
-- roster row linked by contracts.contractor_id whose login is auth.uid().
create or replace function public.is_contract_contractor(p_contract_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_contract_id is not null and auth.uid() is not null and exists (
    select 1 from public.contracts c
    where c.id = p_contract_id
      and (c.vendor_id = auth.uid()
           or exists (select 1 from public.contractors ct
                      where ct.id = c.contractor_id
                        and ct.profile_id = auth.uid())))
$$;

create or replace function public.is_contract_client(p_contract_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_contract_id is not null and auth.uid() is not null and exists (
    select 1 from public.contracts c
    where c.id = p_contract_id
      and c.client_id = auth.uid())
$$;

-- Internal viewers see everything, including client_visible = false rows.
-- Member-assigned (owner_id) included; client NOT included.
create or replace function public.can_view_internal_contract_progress(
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
               and public.current_role_name() in ('manager','member')
               and c.owner_id = auth.uid())
           or public.is_contract_contractor(c.id)))
$$;

-- Anyone with any progress access, client included. Row-level
-- client_visible / approved filtering is applied by each table's policy
-- on top of this; do not use this alone to expose a row to a client.
create or replace function public.can_view_contract_progress(
  p_contract_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select public.can_view_internal_contract_progress(p_contract_id)
      or public.is_contract_client(p_contract_id)
$$;

-- Who may post updates/photos/milestones/scope-change requests.
-- Member-assigned and client excluded.
create or replace function public.can_post_contract_progress(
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
               and c.owner_id = auth.uid())
           or public.is_contract_contractor(c.id)))
$$;

-- Platform admin or the contract org's owner/admin ONLY. Decides scope
-- changes and is the "admin" for edit/delete of other people's rows.
create or replace function public.can_decide_scope_change(
  p_contract_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_contract_id is not null and auth.uid() is not null and exists (
    select 1 from public.contracts c
    where c.id = p_contract_id
      and (public.is_platform_admin()
           or (c.org_id = public.current_org_id()
               and public.is_org_admin())))
$$;

-- Photo visibility follows the parent update: internal viewers always,
-- the client only when the parent update is client_visible.
create or replace function public.can_view_contract_progress_update(
  p_update_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_update_id is not null and exists (
    select 1 from public.contract_progress_updates u
    where u.id = p_update_id
      and (public.can_view_internal_contract_progress(u.contract_id)
           or (u.client_visible
               and public.is_contract_client(u.contract_id))))
$$;

-- First folder segment of a storage object name as a contract uuid, or
-- NULL when it is not uuid-shaped (regex-guarded cast, never raises).
create or replace function public.contract_progress_storage_contract_id(
  p_object_name text)
returns uuid
language sql immutable set search_path = public as $$
  select case
    when (storage.foldername(p_object_name))[1]
         ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    then ((storage.foldername(p_object_name))[1])::uuid
  end
$$;

revoke all on function public.is_contract_contractor(uuid),
  public.is_contract_client(uuid),
  public.can_view_internal_contract_progress(uuid),
  public.can_view_contract_progress(uuid),
  public.can_post_contract_progress(uuid),
  public.can_decide_scope_change(uuid),
  public.can_view_contract_progress_update(uuid),
  public.contract_progress_storage_contract_id(text)
  from public;
grant execute on function public.is_contract_contractor(uuid),
  public.is_contract_client(uuid),
  public.can_view_internal_contract_progress(uuid),
  public.can_view_contract_progress(uuid),
  public.can_post_contract_progress(uuid),
  public.can_decide_scope_change(uuid),
  public.can_view_contract_progress_update(uuid),
  public.contract_progress_storage_contract_id(text)
  to authenticated, service_role;


-- ============================================================================
-- 3. Triggers: org stamp, milestone completion stamp, scope-change guard,
--    contracts.progress_percentage sync, updated_at
-- ============================================================================

-- org_id always comes from the contract, never from the client. Photos
-- additionally derive contract_id from the parent update, so a photo can
-- never point at a different contract than its update.
create or replace function public.contract_progress_stamp_org()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_org_id uuid;
  v_contract_id uuid;
begin
  if tg_table_name = 'contract_progress_photos' then
    select u.contract_id into v_contract_id
    from public.contract_progress_updates u
    where u.id = new.update_id;
    if v_contract_id is null then
      raise exception 'progress update % not found', new.update_id
        using errcode = '23503';
    end if;
    new.contract_id := v_contract_id;
    -- Belt-and-braces with the RLS policies: the derived contract (not
    -- any client-supplied contract_id) is what the writer must be able
    -- to post to. Service role / SQL editor bypass.
    if auth.uid() is not null and not public.is_service_role()
       and not public.can_post_contract_progress(v_contract_id) then
      raise exception 'not permitted to add photos to this contract'
        using errcode = '42501';
    end if;
  end if;
  if new.contract_id is null then
    -- Legacy request_id milestone (pre-0025): no contract to stamp.
    return new;
  end if;
  select c.org_id into v_org_id
  from public.contracts c
  where c.id = new.contract_id;
  if not found then
    raise exception 'contract % not found', new.contract_id
      using errcode = '23503';
  end if;
  new.org_id := v_org_id;
  return new;
end $$;

revoke all on function public.contract_progress_stamp_org() from public;

drop trigger if exists trg_contract_progress_updates_org_stamp
  on public.contract_progress_updates;
create trigger trg_contract_progress_updates_org_stamp
  before insert or update on public.contract_progress_updates
  for each row execute function public.contract_progress_stamp_org();

drop trigger if exists trg_contract_progress_photos_org_stamp
  on public.contract_progress_photos;
create trigger trg_contract_progress_photos_org_stamp
  before insert or update on public.contract_progress_photos
  for each row execute function public.contract_progress_stamp_org();

drop trigger if exists trg_contract_milestones_org_stamp
  on public.contract_milestones;
create trigger trg_contract_milestones_org_stamp
  before insert or update on public.contract_milestones
  for each row execute function public.contract_progress_stamp_org();

drop trigger if exists trg_contract_scope_changes_org_stamp
  on public.contract_scope_changes;
create trigger trg_contract_scope_changes_org_stamp
  before insert or update on public.contract_scope_changes
  for each row execute function public.contract_progress_stamp_org();

-- Milestone completion stamp + created_by hygiene. Authenticated writes
-- always stamp the caller; service_role/SQL (auth.uid() null) may supply
-- completed_by/completed_at explicitly (imports, corrections).
create or replace function public.contract_milestones_stamp_completion()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := coalesce(new.created_by, auth.uid());
    if new.status = 'done' then
      if auth.uid() is not null then
        new.completed_at := now();
        new.completed_by := auth.uid();
      else
        new.completed_at := coalesce(new.completed_at, now());
      end if;
    else
      new.completed_at := null;
      new.completed_by := null;
    end if;
  else
    new.created_by := old.created_by;
    if new.status = 'done' and old.status <> 'done' then
      new.completed_at := now();
      new.completed_by := coalesce(auth.uid(), new.completed_by);
    elsif new.status <> 'done' then
      new.completed_at := null;
      new.completed_by := null;
    else
      -- Already done and staying done: keep the original stamp.
      new.completed_at := old.completed_at;
      new.completed_by := old.completed_by;
    end if;
  end if;
  -- Keep the legacy boolean in step with status.
  new.completed := (new.status = 'done');
  return new;
end $$;

revoke all on function public.contract_milestones_stamp_completion()
  from public;

drop trigger if exists trg_contract_milestones_completion_stamp
  on public.contract_milestones;
create trigger trg_contract_milestones_completion_stamp
  before insert or update on public.contract_milestones
  for each row
  execute function public.contract_milestones_stamp_completion();

-- Scope-change guard. RLS decides WHO may attempt a write; this decides
-- WHAT transitions are legal, so a direct PostgREST call cannot approve
-- its own request or rewrite a decided row. Service role / SQL editor
-- (auth.uid() null or service_role claim) bypass, as in 0015.
create or replace function public.contract_scope_changes_guard()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_is_admin boolean;
begin
  if auth.uid() is null or public.is_service_role() then
    return new;
  end if;

  if tg_op = 'INSERT' then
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

  -- Terminal rows are immutable, admins included.
  if old.status <> 'pending' then
    raise exception 'scope change is % and can no longer be edited',
      old.status using errcode = '42501';
  end if;

  v_is_admin := public.can_decide_scope_change(old.contract_id);

  if v_is_admin then
    if new.status in ('approved','rejected','withdrawn') then
      -- Decision stamp is the server's, never the client's.
      new.decided_by := auth.uid();
      new.decided_at := now();
    else
      -- Still pending: no decision fields yet.
      new.decided_by := null;
      new.decided_at := null;
    end if;
  else
    -- Requester (contractor/manager who can post; RLS already checked
    -- requested_by = auth.uid()): edit while pending, or withdraw.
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
  return new;
end $$;

revoke all on function public.contract_scope_changes_guard() from public;

drop trigger if exists trg_contract_scope_changes_guard
  on public.contract_scope_changes;
create trigger trg_contract_scope_changes_guard
  before insert or update on public.contract_scope_changes
  for each row execute function public.contract_scope_changes_guard();

-- Keep contracts.progress_percentage in step with the latest update
-- that carries a percent (update_date desc, created_at desc); 0 when
-- none does. SECURITY DEFINER so a contractor's insert can update the
-- contract row they could not update directly. The IS DISTINCT guard
-- avoids bumping contracts.updated_at when nothing changed; when the
-- contract itself is being deleted (cascade), the UPDATE matches no
-- visible row and is a no-op.
create or replace function public.contract_progress_sync_percentage()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_contract_id uuid;
  v_percent numeric;
begin
  for v_contract_id in
    select distinct cid from (
      select case when tg_op <> 'INSERT' then old.contract_id end as cid
      union all
      select case when tg_op <> 'DELETE' then new.contract_id end
    ) s where cid is not null
  loop
    select u.percent_complete into v_percent
    from public.contract_progress_updates u
    where u.contract_id = v_contract_id
      and u.percent_complete is not null
    order by u.update_date desc, u.created_at desc
    limit 1;
    update public.contracts
    set progress_percentage = coalesce(v_percent, 0)
    where id = v_contract_id
      and progress_percentage is distinct from coalesce(v_percent, 0);
  end loop;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end $$;

revoke all on function public.contract_progress_sync_percentage()
  from public;

drop trigger if exists trg_contract_progress_updates_sync_percentage
  on public.contract_progress_updates;
create trigger trg_contract_progress_updates_sync_percentage
  after insert or update or delete on public.contract_progress_updates
  for each row
  execute function public.contract_progress_sync_percentage();

drop trigger if exists trg_contract_progress_updates_updated_at
  on public.contract_progress_updates;
create trigger trg_contract_progress_updates_updated_at
  before update on public.contract_progress_updates
  for each row execute function public.set_updated_at();

drop trigger if exists trg_contract_milestones_updated_at
  on public.contract_milestones;
create trigger trg_contract_milestones_updated_at
  before update on public.contract_milestones
  for each row execute function public.set_updated_at();

drop trigger if exists trg_contract_scope_changes_updated_at
  on public.contract_scope_changes;
create trigger trg_contract_scope_changes_updated_at
  before update on public.contract_scope_changes
  for each row execute function public.set_updated_at();


-- ============================================================================
-- 4. RLS
-- ============================================================================

alter table public.contract_progress_updates enable row level security;
alter table public.contract_progress_photos enable row level security;
alter table public.contract_milestones enable row level security;
alter table public.contract_scope_changes enable row level security;

-- ---- progress updates ------------------------------------------------------
-- Client sees client_visible rows only; internal viewers see all.
drop policy if exists contract_progress_updates_select
  on public.contract_progress_updates;
create policy contract_progress_updates_select
  on public.contract_progress_updates
  for select to authenticated
  using (public.can_view_internal_contract_progress(contract_id)
         or (client_visible
             and public.is_contract_client(contract_id)));

drop policy if exists contract_progress_updates_insert
  on public.contract_progress_updates;
create policy contract_progress_updates_insert
  on public.contract_progress_updates
  for insert to authenticated
  with check (public.can_post_contract_progress(contract_id)
              and author_id = auth.uid());

-- Author or decide-admin. The WITH CHECK keeps author_id pinned: an
-- author cannot reassign the row, and a non-admin author who lost
-- can_post access to the (possibly changed) contract cannot write.
drop policy if exists contract_progress_updates_update
  on public.contract_progress_updates;
create policy contract_progress_updates_update
  on public.contract_progress_updates
  for update to authenticated
  using (author_id = auth.uid()
         or public.can_decide_scope_change(contract_id))
  with check (public.can_decide_scope_change(contract_id)
              or (author_id = auth.uid()
                  and public.can_post_contract_progress(contract_id)));

drop policy if exists contract_progress_updates_delete
  on public.contract_progress_updates;
create policy contract_progress_updates_delete
  on public.contract_progress_updates
  for delete to authenticated
  using (author_id = auth.uid()
         or public.can_decide_scope_change(contract_id));

-- ---- progress photos -------------------------------------------------------
drop policy if exists contract_progress_photos_select
  on public.contract_progress_photos;
create policy contract_progress_photos_select
  on public.contract_progress_photos
  for select to authenticated
  using (public.can_view_contract_progress_update(update_id));

drop policy if exists contract_progress_photos_insert
  on public.contract_progress_photos;
create policy contract_progress_photos_insert
  on public.contract_progress_photos
  for insert to authenticated
  with check (public.can_post_contract_progress(contract_id)
              and uploaded_by = auth.uid());

-- Caption edits etc.: uploader or decide-admin, uploader pinned.
drop policy if exists contract_progress_photos_update
  on public.contract_progress_photos;
create policy contract_progress_photos_update
  on public.contract_progress_photos
  for update to authenticated
  using (uploaded_by = auth.uid()
         or public.can_decide_scope_change(contract_id))
  with check (public.can_decide_scope_change(contract_id)
              or (uploaded_by = auth.uid()
                  and public.can_post_contract_progress(contract_id)));

drop policy if exists contract_progress_photos_delete
  on public.contract_progress_photos;
create policy contract_progress_photos_delete
  on public.contract_progress_photos
  for delete to authenticated
  using (uploaded_by = auth.uid()
         or public.can_decide_scope_change(contract_id));

-- ---- milestones ------------------------------------------------------------
drop policy if exists contract_milestones_select
  on public.contract_milestones;
create policy contract_milestones_select
  on public.contract_milestones
  for select to authenticated
  using (public.can_view_internal_contract_progress(contract_id)
         or (client_visible
             and public.is_contract_client(contract_id)));

drop policy if exists contract_milestones_insert
  on public.contract_milestones;
create policy contract_milestones_insert
  on public.contract_milestones
  for insert to authenticated
  with check (public.can_post_contract_progress(contract_id));

drop policy if exists contract_milestones_update
  on public.contract_milestones;
create policy contract_milestones_update
  on public.contract_milestones
  for update to authenticated
  using (public.can_post_contract_progress(contract_id))
  with check (public.can_post_contract_progress(contract_id));

drop policy if exists contract_milestones_delete
  on public.contract_milestones;
create policy contract_milestones_delete
  on public.contract_milestones
  for delete to authenticated
  using (public.can_decide_scope_change(contract_id));

-- ---- scope changes ---------------------------------------------------------
-- can_post = admin / manager-owner / contractor. Client: approved only.
drop policy if exists contract_scope_changes_select
  on public.contract_scope_changes;
create policy contract_scope_changes_select
  on public.contract_scope_changes
  for select to authenticated
  using (public.can_post_contract_progress(contract_id)
         or (status = 'approved'
             and public.is_contract_client(contract_id)));

drop policy if exists contract_scope_changes_insert
  on public.contract_scope_changes;
create policy contract_scope_changes_insert
  on public.contract_scope_changes
  for insert to authenticated
  with check (public.can_post_contract_progress(contract_id)
              and requested_by = auth.uid()
              and status = 'pending');

-- Decide-admin decides; requester edits/withdraws own pending row.
-- Legal transitions are enforced by trg_contract_scope_changes_guard.
drop policy if exists contract_scope_changes_update
  on public.contract_scope_changes;
create policy contract_scope_changes_update
  on public.contract_scope_changes
  for update to authenticated
  using (public.can_decide_scope_change(contract_id)
         or (requested_by = auth.uid()
             and status = 'pending'
             and public.can_post_contract_progress(contract_id)))
  with check (public.can_decide_scope_change(contract_id)
              or (requested_by = auth.uid()
                  and status in ('pending','withdrawn')
                  and public.can_post_contract_progress(contract_id)));

drop policy if exists contract_scope_changes_delete
  on public.contract_scope_changes;
create policy contract_scope_changes_delete
  on public.contract_scope_changes
  for delete to authenticated
  using (public.can_decide_scope_change(contract_id));


-- ============================================================================
-- 5. Grants
-- ============================================================================

revoke all on public.contract_progress_updates,
  public.contract_progress_photos,
  public.contract_milestones,
  public.contract_scope_changes
  from public, anon;
grant select, insert, update, delete
  on public.contract_progress_updates,
     public.contract_progress_photos,
     public.contract_milestones,
     public.contract_scope_changes
  to authenticated;
grant all
  on public.contract_progress_updates,
     public.contract_progress_photos,
     public.contract_milestones,
     public.contract_scope_changes
  to service_role;


-- ============================================================================
-- 6. Storage bucket + object policies
-- ============================================================================
-- Private, 10 MB, images only (heic/heif for iPhone photos). Path:
-- {contract_id}/{...}. Select mirrors table visibility: internal
-- viewers any object under the contract folder; the client only an
-- object whose photo row hangs off a client_visible update (so knowing
-- a path is not enough). Insert: can_post. Delete: the uploader
-- (storage.objects.owner) or a decide-admin, mirroring the photo row.

insert into storage.buckets (id, name, public, file_size_limit,
                             allowed_mime_types)
values ('contract-progress', 'contract-progress', false, 10485760,
        array['image/jpeg', 'image/png', 'image/webp',
              'image/heic', 'image/heif'])
on conflict (id) do update
  set public = false,
      file_size_limit = 10485760,
      allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp',
                                 'image/heic', 'image/heif'];

drop policy if exists contract_progress_storage_select on storage.objects;
create policy contract_progress_storage_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'contract-progress'
    and (
      public.can_view_internal_contract_progress(
        public.contract_progress_storage_contract_id(name))
      or exists (
        select 1
        from public.contract_progress_photos p
        join public.contract_progress_updates u on u.id = p.update_id
        where p.storage_path in (name, 'contract-progress/' || name)
          and u.client_visible
          and public.is_contract_client(p.contract_id))
    )
  );

drop policy if exists contract_progress_storage_insert on storage.objects;
create policy contract_progress_storage_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'contract-progress'
    and public.can_post_contract_progress(
          public.contract_progress_storage_contract_id(name))
  );

drop policy if exists contract_progress_storage_delete on storage.objects;
create policy contract_progress_storage_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'contract-progress'
    and (owner = auth.uid()
         or public.can_decide_scope_change(
              public.contract_progress_storage_contract_id(name)))
  );


-- ============================================================================
-- Verification (run after, in ivibez-test first):
--   -- tables + RLS on:
--   select relname, relrowsecurity from pg_class
--    where relname in ('contract_progress_updates',
--      'contract_progress_photos','contract_milestones',
--      'contract_scope_changes');
--   -- policies (expect 4 per table):
--   select tablename, policyname, cmd from pg_policies
--    where tablename like 'contract\_%'
--      and tablename <> 'contracts'
--    order by tablename, cmd;
--   -- bucket private with limits:
--   select id, public, file_size_limit, allowed_mime_types
--     from storage.buckets where id = 'contract-progress';
--   -- storage policies (expect select/insert/delete):
--   select policyname, cmd from pg_policies
--    where schemaname = 'storage' and tablename = 'objects'
--      and policyname like 'contract_progress%';
--   -- helpers exist:
--   select proname from pg_proc
--    where proname in ('is_contract_contractor','is_contract_client',
--      'can_view_internal_contract_progress',
--      'can_view_contract_progress','can_post_contract_progress',
--      'can_decide_scope_change','can_view_contract_progress_update',
--      'contract_progress_storage_contract_id')
--    order by proname;
--   -- progress sync + org stamp (transaction, roll back; use a real
--   -- contract id; service role bypasses RLS but triggers still run):
--   -- begin;
--   -- insert into public.contract_progress_updates
--   --   (contract_id, summary, percent_complete)
--   -- values ('<contract-uuid>', 'test 0025', 40)
--   -- returning org_id;  -- org_id = the contract's org_id
--   -- select progress_percentage from public.contracts
--   --  where id = '<contract-uuid>';  -- 40
--   -- insert into public.contract_progress_updates
--   --   (contract_id, summary)  -- text-only: progress stays 40
--   -- values ('<contract-uuid>', 'note only');
--   -- delete from public.contract_progress_updates
--   --  where contract_id = '<contract-uuid>' and summary = 'test 0025';
--   -- select progress_percentage from public.contracts
--   --  where id = '<contract-uuid>';  -- back to previous latest, or 0
--   -- rollback;
--   -- scope-change guard, as the requesting contractor via the app/API
--   -- (not SQL editor, which bypasses): approving own request must
--   -- fail with 'only an owner/admin can approve or reject...';
--   -- withdrawing own pending request must succeed; editing it after
--   -- withdrawal must fail. As org admin: approve stamps
--   -- decided_by/decided_at; a second edit must fail as terminal.
--   -- client check via app/API: client_visible = false update, its
--   -- photos, a client_visible = false milestone, and a pending scope
--   -- change are all invisible to contracts.client_id; flipping the
--   -- update/milestone to client_visible and approving the scope
--   -- change makes exactly those rows visible.
-- End of 0025_contract_progress.sql
-- ============================================================================
