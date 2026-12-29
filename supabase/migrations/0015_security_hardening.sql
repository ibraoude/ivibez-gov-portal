-- ============================================================================
-- 0015_security_hardening.sql
-- Security hardening M1-M8. Idempotent: safe to re-run. Run in ivibez-test
-- first, then production.
--
-- INSTALL ORDER (important, M7): deploy the app code that dual-reads
-- invitation tokens FIRST (lookup by token_hash = sha256(token) OR legacy
-- token; resend ROTATES the token because the plaintext is no longer
-- recoverable; accept/revoke clear token_hash too), THEN run this
-- migration. This migration hashes every stored plaintext invitation token
-- and nulls the plaintext column, so pre-0015 code that looks invitations
-- up by `token` alone will stop finding them the moment it runs.
--
--   M1 handle_new_user: role is hard-coded 'vendor'; signup metadata can
--      no longer self-assign owner/admin/etc. Existing profiles are NOT
--      auto-demoted (audit queries below, commented out).
--   M2 profiles privilege guard: rank-based. A non-platform caller cannot
--      change the role/org of a target whose rank is >= their own, and
--      cannot grant a role ranked >= their own (owner may grant admin;
--      admin may not grant admin; manager may grant only below manager;
--      nobody but platform/service grants owner). Self org-null low-role
--      attach and own-created-org owner attach are preserved.
--   M3 No email-based platform-admin seed in this file (UUID template
--      below, commented out). is_platform_admin() additionally requires a
--      confirmed email or phone on the auth user.
--   M4 inbox_messages policies are org-scoped (null-org rows: platform
--      admin only). The public form writes via the service role and sets
--      org_id to the operating org when one exists.
--   M5 All anon INSERT policies/grants on the public-form tables are
--      dropped/revoked; those forms must go through the rate-limited
--      service-role API routes.
--   M6 Private storage buckets contracts / contract-completion-files /
--      contract-deliverables + scoped storage.objects policies.
--   M7 invitations.token_hash (sha256 hex, unique), expires_at backfilled
--      + NOT NULL + 7-day default, plaintext tokens hashed then nulled,
--      guard trigger: expiry required, owner role forbidden, any
--      plaintext token written is hashed and nulled in the same write.
--   M8 invitations INSERT/UPDATE/DELETE: org owner/admin only (manager
--      direct invites are closed); granting 'admin' is owner/platform
--      only, enforced in RLS (insert) and the guard trigger (insert +
--      role-changing update).
--
-- APPEND NOTE (parent): append this file to 0001_full_schema.sql after
-- the 0014 section for the single-file production run, and neutralize the
-- email-based platform-admin seed in the appended 0010 section of that
-- copy (and in standalone 0010) before anyone re-runs it -- re-running an
-- unpatched 0001/0010 after 0015 would re-seed platform admin by email.
-- ============================================================================


-- ============================================================================
-- M1. handle_new_user: never trust role from signup metadata
-- ============================================================================
-- raw_user_meta_data is fully attacker-controlled at signup; honouring
-- ->>'role' let anyone register straight into 'owner'. The profile always
-- starts as 'vendor' with no org; elevation happens only through an
-- invitation, membership approval, own-org creation, or platform admin.
-- Display/contact metadata is still copied (it grants nothing).

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (
    id, email, role, first_name, last_name, full_name, phone,
    address_line1, address_line2, city, state, postal_code, country, country_code
  ) values (
    new.id,
    lower(new.email),
    'vendor',
    new.raw_user_meta_data->>'first_name',
    new.raw_user_meta_data->>'last_name',
    nullif(trim(coalesce(new.raw_user_meta_data->>'first_name','') || ' ' ||
                coalesce(new.raw_user_meta_data->>'last_name','')), ''),
    new.raw_user_meta_data->>'phone',
    new.raw_user_meta_data->>'address_line1',
    new.raw_user_meta_data->>'address_line2',
    new.raw_user_meta_data->>'city',
    new.raw_user_meta_data->>'state',
    new.raw_user_meta_data->>'postal_code',
    new.raw_user_meta_data->>'country',
    new.raw_user_meta_data->>'country_code'
  )
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- AUDIT ONLY -- existing profiles are deliberately NOT auto-demoted by
-- this migration (a metadata-minted 'owner' and a legitimate org owner
-- look identical in the row). Review by hand, then demote manually if
-- needed. Suspicious first: owner/admin with no org and no platform row.
--
-- select p.id, p.email, p.role, p.org_id, p.created_at
-- from public.profiles p
-- where p.role in ('owner','admin')
--   and p.org_id is null
--   and not exists (select 1 from public.platform_admins a where a.user_id = p.id)
--   and not exists (select 1 from public.app_admins      a where a.user_id = p.id)
--   and not exists (select 1 from public.admin_users     a where a.user_id = p.id)
-- order by p.created_at;
--
-- Broader review: every owner/admin, with org + platform flags.
--
-- select p.email, p.role, o.name as org_name, p.created_at,
--        exists (select 1 from public.platform_admins a where a.user_id = p.id)
--          or exists (select 1 from public.app_admins  a where a.user_id = p.id)
--          or exists (select 1 from public.admin_users a where a.user_id = p.id)
--          as is_platform_admin
-- from public.profiles p
-- left join public.organizations o on o.id = p.org_id
-- where p.role in ('owner','admin')
-- order by p.role, p.created_at;


-- ============================================================================
-- M2. profiles privilege guard: rank-based
-- ============================================================================
-- Ranks: owner 100, admin 80, manager 60, member 40,
--        client/vendor/auditor/viewer (and null/unknown) 20.
-- Non-platform, non-service callers:
--   * self: only the two pre-existing exceptions -- org-null attach at a
--     low role (client/viewer/member/vendor), or org-null attach as
--     owner of an organization the caller themselves created. Any other
--     self role/org change is refused (including owner/admin demoting or
--     removing themselves; that is a platform/service action now).
--   * others: caller must be manager+ in an org; the target's current
--     rank must be below the caller's (so manager cannot touch
--     manager/admin/owner, admin cannot touch admin/owner, owner cannot
--     touch another owner); the granted rank must be below the caller's
--     (owner->admin ok, admin->admin no, manager->manager no, owner
--     grant is platform/service only); the target must end up in the
--     caller's org (coming from no org or the caller's org -- never
--     pulled out of another org), or be removed from the caller's org
--     down to a low role (org_id null, rank 20).

create or replace function public.profile_role_rank(p_role text)
returns integer
language sql
immutable
set search_path = public
as $$
  select case p_role
           when 'owner'   then 100
           when 'admin'   then 80
           when 'manager' then 60
           when 'member'  then 40
           else 20  -- client, vendor, auditor, viewer, null, unknown
         end
$$;
revoke all on function public.profile_role_rank(text) from public;
grant execute on function public.profile_role_rank(text)
  to authenticated, service_role;

create or replace function public.prevent_profile_privilege_escalation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  caller_role text    := public.current_role_name();
  caller_org  uuid    := public.current_org_id();
  caller_rank integer := public.profile_role_rank(caller_role);
  old_rank    integer := public.profile_role_rank(old.role);
  new_rank    integer := public.profile_role_rank(new.role);
begin
  if auth.uid() is null or public.is_platform_admin() then
    return new; -- service role / SQL editor / platform admin
  end if;

  if new.role is not distinct from old.role
     and new.org_id is not distinct from old.org_id then
    return new; -- not a privilege change
  end if;

  -- Pre-existing self-attach exceptions (unchanged rules).
  if auth.uid() = old.id and old.org_id is null then
    if coalesce(new.role, 'viewer') in ('client','viewer','member','vendor') then
      return new;
    end if;
    if new.role = 'owner'
       and exists (select 1 from public.organizations o
                   where o.id = new.org_id and o.created_by = auth.uid()) then
      return new;
    end if;
  end if;

  if auth.uid() = old.id then
    raise exception 'profile role/org change not permitted'
      using errcode = '42501';
  end if;

  if caller_rank < 60 or caller_org is null then
    raise exception 'profile role/org change not permitted'
      using errcode = '42501';
  end if;

  -- Cannot touch a target at or above your own rank (no demoting,
  -- removing, or moving peers/superiors), and cannot grant at or above
  -- your own rank (owner may grant admin; nobody here grants owner).
  if old_rank >= caller_rank or new_rank >= caller_rank then
    raise exception 'profile role/org change not permitted'
      using errcode = '42501';
  end if;

  if new.org_id is not null then
    -- Into the caller's org only, from no org or the caller's org.
    if new.org_id is distinct from caller_org
       or (old.org_id is not null and old.org_id is distinct from caller_org) then
      raise exception 'profile role/org change not permitted'
        using errcode = '42501';
    end if;
  else
    -- Removal: only out of the caller's org, down to a low role.
    if old.org_id is distinct from caller_org or new_rank > 20 then
      raise exception 'profile role/org change not permitted'
        using errcode = '42501';
    end if;
  end if;

  return new;
end $$;

drop trigger if exists hardening_profiles_privilege_guard on public.profiles;
create trigger hardening_profiles_privilege_guard
  before update on public.profiles
  for each row execute function public.prevent_profile_privilege_escalation();


-- ============================================================================
-- M3. Platform admin: no email seed; confirmed identity required
-- ============================================================================
-- The old seed (0010, also appended into 0001) granted platform admin to
-- whoever held a given email address in auth.users -- dangerous if that
-- address is ever registered by someone else first, or re-registered.
-- This file contains NO insert keyed by email. Seed by verified UUID
-- only, manually, after confirming the user in the Supabase dashboard:
--
--   insert into public.platform_admins (user_id)
--   values ('00000000-0000-0000-0000-000000000000')  -- verified auth.users.id
--   on conflict (user_id) do nothing;
--   insert into public.app_admins (user_id)
--   values ('00000000-0000-0000-0000-000000000000')
--   on conflict (user_id) do nothing;
--   insert into public.admin_users (user_id, role)
--   select '00000000-0000-0000-0000-000000000000'::uuid, 'platform_admin'
--   where not exists (select 1 from public.admin_users
--                     where user_id = '00000000-0000-0000-0000-000000000000');
--
-- is_platform_admin() keeps honouring all three legacy admin tables, but
-- now also requires the auth user to have a confirmed email or phone.
-- Users created with email_confirm: true (admin API), OAuth users, and
-- phone-OTP users all satisfy this. PREFLIGHT before running: anyone
-- listed here with both timestamps null loses platform-admin access (not
-- login) until confirmed in the dashboard -- confirm them first.
--
-- select u.id, u.email, u.email_confirmed_at, u.phone_confirmed_at
-- from auth.users u
-- where exists (select 1 from public.platform_admins a where a.user_id = u.id)
--    or exists (select 1 from public.app_admins      a where a.user_id = u.id)
--    or exists (select 1 from public.admin_users     a where a.user_id = u.id);

create or replace function public.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null
     and exists (select 1 from auth.users u
                 where u.id = auth.uid()
                   and (u.email_confirmed_at is not null
                        or u.phone_confirmed_at is not null))
     and (exists (select 1 from public.admin_users     where user_id = auth.uid())
          or exists (select 1 from public.platform_admins where user_id = auth.uid())
          or exists (select 1 from public.app_admins   where user_id = auth.uid()))
$$;
revoke all on function public.is_platform_admin() from public;
grant execute on function public.is_platform_admin()
  to authenticated, service_role;

-- Re-asserted (same definitions as 0001/0004) so M4/M8 below do not
-- depend on which earlier files a given database has run.
create or replace function public.is_org_manager()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.current_role_name() in ('owner','admin','manager'), false)
$$;
create or replace function public.is_org_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.current_role_name() in ('owner','admin'), false)
$$;
revoke all on function public.is_org_manager(), public.is_org_admin() from public;
grant execute on function public.is_org_manager(), public.is_org_admin()
  to authenticated, service_role;


-- ============================================================================
-- M4. inbox_messages: org-scoped policies
-- ============================================================================
-- Before: any org's manager could read/triage every org's inbox (select
-- had no org check in 0004; 0006b added org scope but also an
-- email-match clause letting any signed-in user read rows addressed to
-- their profile email). Now: platform admin, or manager+ of the row's
-- own org; delete stays owner/admin of the row's org. Rows with
-- org_id null (public form before any org exists) are platform-only.
-- The public form itself is unaffected: it inserts via the service role
-- (bypasses RLS) and sets org_id to the operating org when one exists.

alter table public.inbox_messages enable row level security;

drop policy if exists inbox_messages_select on public.inbox_messages;
create policy inbox_messages_select on public.inbox_messages
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_manager()));

drop policy if exists inbox_messages_insert_auth on public.inbox_messages;
create policy inbox_messages_insert_auth on public.inbox_messages
  for insert to authenticated
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_manager()));

drop policy if exists inbox_messages_update on public.inbox_messages;
create policy inbox_messages_update on public.inbox_messages
  for update to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_manager()))
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_manager()));

drop policy if exists inbox_messages_delete on public.inbox_messages;
create policy inbox_messages_delete on public.inbox_messages
  for delete to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()));


-- ============================================================================
-- M5. Remove anon INSERT from every public-form table
-- ============================================================================
-- Every anon policy found in the migrations is dropped by name below.
-- Public submissions must go through the rate-limited, validated
-- service-role API routes; direct anon inserts bypass all of that.
-- (service_requests never had an anon policy in the migrations; its
-- grant is revoked anyway. The one remaining anon policy in the schema,
-- org_logos_select on storage.objects, is intentional public branding
-- read and is not touched.)

drop policy if exists public_contact_submissions_insert_anon
  on public.contact_submissions;
drop policy if exists public_seller_leads_insert_anon
  on public.seller_leads;
drop policy if exists public_membership_requests_insert_anon
  on public.membership_requests;
drop policy if exists inbox_messages_insert_anon
  on public.inbox_messages;
drop policy if exists contractor_applications_insert_anon
  on public.contractor_applications;
-- No anon policy exists for service_requests; named here for completeness
-- in case a live database picked one up outside the migrations.
drop policy if exists service_requests_insert_anon
  on public.service_requests;
drop policy if exists public_service_requests_insert_anon
  on public.service_requests;
drop policy if exists hardening_service_requests_insert_anon
  on public.service_requests;

revoke insert on public.contact_submissions   from anon;
revoke insert on public.seller_leads          from anon;
revoke insert on public.membership_requests   from anon;
revoke insert on public.inbox_messages        from anon;
revoke insert on public.contractor_applications from anon;
revoke insert on public.service_requests      from anon;


-- ============================================================================
-- M6. Contract storage buckets: private + scoped policies
-- ============================================================================
-- Object paths in the app today (none of them is uniformly org-prefixed):
--   contracts:                 {org_id}/{contract_id}/{ts}_{file}
--                              (app/api/contracts/create + [id] PUT)
--   contract-completion-files: contracts/{contract_id}/{submission_id}/{ts}.{ext}
--                              (vendor completion page; signed-URL read on
--                              the completion-review page)
--   contract-deliverables:     {contract_id}/{ts}-{file}
--                              (components/contracts/DeliverablesSection)
-- So scoping uses the contract id embedded in the path (segment 2 for
-- contracts/completion, segment 1 for deliverables) resolved against
-- public.contracts, plus the object owner, plus an org-prefix clause for
-- the contracts bucket. Access mirrors the contracts table policies:
-- same-org owner/admin/manager/member, or the contract's vendor/client/
-- owner. Same-org vendor/client may also upload (completion/deliverable
-- submission), matching their contracts-table reach. Update/delete:
-- object owner, platform admin, or owner/admin of the contract's org.
-- Insert requires the uploader to own the new object (owner null-or-self,
-- so a client cannot plant objects owned by someone else) and a working
-- role (auditor/viewer cannot upload).
--
-- NOTE: policies are permissive (OR-ed). If a live database has extra
-- dashboard-created policies on storage.objects covering these buckets,
-- they still apply -- audit with the query at the end of this file and
-- drop anything broader.

insert into storage.buckets (id, name, public)
values ('contracts', 'contracts', false),
       ('contract-completion-files', 'contract-completion-files', false),
       ('contract-deliverables', 'contract-deliverables', false)
on conflict (id) do update set public = false;
-- Existing size/MIME limits (if any were set in the dashboard) are left
-- untouched; only public=false is forced.

-- Contract id embedded in an object path, or null if the segment is not
-- a UUID (legacy/foreign paths then fall back to owner/platform only).
create or replace function public.contract_id_from_storage_path(
  p_bucket text, p_name text)
returns uuid
language sql
stable
set search_path = public
as $$
  select case
           when seg ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
             then seg::uuid
         end
  from (select case p_bucket
                 when 'contract-deliverables'     then (storage.foldername(p_name))[1]
                 when 'contracts'                 then (storage.foldername(p_name))[2]
                 when 'contract-completion-files' then (storage.foldername(p_name))[2]
               end as seg) s
$$;

-- Caller may read (p_write=false) or upload to (p_write=true) files of
-- this contract. SECURITY DEFINER so the contracts lookup is not itself
-- filtered by contracts RLS (the check here is the authorization).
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
                  and public.current_role_name()
                      in ('owner','admin','manager','member'))
              or (p_write
                  and c.org_id = public.current_org_id()
                  and public.current_role_name() in ('vendor','client')))
     )
$$;

create or replace function public.can_admin_contract_file(p_contract_id uuid)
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
         and c.org_id = public.current_org_id()
         and public.is_org_admin()
     )
$$;

revoke all on function public.contract_id_from_storage_path(text, text),
                      public.can_access_contract_file(uuid, boolean),
                      public.can_admin_contract_file(uuid)
  from public;
grant execute on function public.contract_id_from_storage_path(text, text),
                         public.can_access_contract_file(uuid, boolean),
                         public.can_admin_contract_file(uuid)
  to authenticated, service_role;

drop policy if exists contract_files_select on storage.objects;
create policy contract_files_select on storage.objects
  for select to authenticated
  using (
    bucket_id in ('contracts','contract-completion-files','contract-deliverables')
    and (public.is_platform_admin()
         or owner = auth.uid()
         or ((storage.foldername(name))[1] = public.current_org_id()::text
             and public.is_org_manager())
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
                   and public.current_role_name()
                       in ('owner','admin','manager','member'))
                  or public.can_access_contract_file(
                       public.contract_id_from_storage_path(bucket_id, name),
                       true))))
  );

drop policy if exists contract_files_update on storage.objects;
create policy contract_files_update on storage.objects
  for update to authenticated
  using (
    bucket_id in ('contracts','contract-completion-files','contract-deliverables')
    and (public.is_platform_admin()
         or owner = auth.uid()
         or ((storage.foldername(name))[1] = public.current_org_id()::text
             and public.is_org_admin())
         or public.can_admin_contract_file(
              public.contract_id_from_storage_path(bucket_id, name)))
  )
  with check (
    bucket_id in ('contracts','contract-completion-files','contract-deliverables')
    and (public.is_platform_admin()
         or owner is null or owner = auth.uid()
         or ((storage.foldername(name))[1] = public.current_org_id()::text
             and public.is_org_admin())
         or public.can_admin_contract_file(
              public.contract_id_from_storage_path(bucket_id, name)))
  );

drop policy if exists contract_files_delete on storage.objects;
create policy contract_files_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id in ('contracts','contract-completion-files','contract-deliverables')
    and (public.is_platform_admin()
         or owner = auth.uid()
         or ((storage.foldername(name))[1] = public.current_org_id()::text
             and public.is_org_admin())
         or public.can_admin_contract_file(
              public.contract_id_from_storage_path(bucket_id, name)))
  );


-- ============================================================================
-- M7. invitations: hashed tokens + mandatory expiry
-- ============================================================================
-- token_hash = lower hex sha256 of the plaintext token (the value the
-- app computes for lookup; core sha256() -- identical output to
-- pgcrypto digest(token,'sha256'), without depending on which schema
-- pgcrypto lives in). Plaintext is hashed, then nulled, and the guard
-- trigger in M8 keeps it that way for every future write, so a database
-- leak no longer hands out live invite links. Resend must rotate the
-- token (generate a new one, store its hash) -- the old plaintext is
-- unrecoverable by design.

alter table public.invitations add column if not exists token_hash text;

-- Expiry: pending invites with no expiry get a fresh 7 days; terminal
-- rows get their terminal/creation time so NOT NULL can be set without
-- resurrecting them.
update public.invitations
set expires_at = now() + interval '7 days'
where expires_at is null
  and accepted_at is null
  and revoked_at is null;

update public.invitations
set expires_at = coalesce(accepted_at, revoked_at, created_at, now())
where expires_at is null;

-- Hash then null every stored plaintext token. (If token_hash was
-- already written by dual-write code it is kept as-is.)
update public.invitations
set token_hash = encode(sha256(convert_to(token, 'UTF8')), 'hex')
where token is not null
  and token_hash is null;

update public.invitations
set token = null
where token is not null;

create unique index if not exists idx_invitations_token_hash
  on public.invitations (token_hash)
  where token_hash is not null;

alter table public.invitations
  alter column expires_at set default (now() + interval '7 days');
alter table public.invitations
  alter column expires_at set not null;

comment on column public.invitations.token_hash is
  'sha256 hex of the invitation token. Lookup by hash; plaintext is never stored (0015).';
comment on column public.invitations.token is
  'Legacy plaintext token. Always null after 0015: the guard trigger hashes and nulls any value written here.';
comment on column public.invitations.expires_at is
  'Invitation expiry, required (0015). Defaults to 7 days from creation.';


-- ============================================================================
-- M8. invitations: owner/admin only; admin grant is owner/platform only
-- ============================================================================
-- Before (0006): any org manager could directly insert/update invitations
-- for member/manager/client/vendor. Now direct writes are org
-- owner/admin only, in both RLS and the guard trigger (the trigger also
-- covers role-changing updates, which RLS WITH CHECK cannot compare
-- against the old row). Service-role routes bypass RLS but not the
-- trigger's owner-role/expiry/token rules; their own authorization must
-- mirror owner/admin + owner-only-admin-grant (create route already
-- does). Manager flows that inserted invitations directly (team page,
-- contractor-application approval) now need owner/admin -- app code
-- must stop offering them to managers.
-- Select policies are unchanged (org managers + invitee-by-email +
-- platform); only the hash is visible there now, never a live token.

alter table public.invitations enable row level security;

drop policy if exists hardening_invitations_insert on public.invitations;
create policy hardening_invitations_insert on public.invitations
  for insert to authenticated
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id()
                  and public.is_org_admin()
                  and invited_by = auth.uid()
                  and role <> 'owner'
                  and (role <> 'admin'
                       or public.current_role_name() = 'owner')));

drop policy if exists hardening_invitations_update on public.invitations;
create policy hardening_invitations_update on public.invitations
  for update to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()))
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id()
                  and public.is_org_admin()
                  and role <> 'owner'));
-- (Granting 'admin' via update is stopped by the guard trigger, which
-- can see the old role; an admin resending/revoking an existing admin
-- invite, role unchanged, stays allowed.)

drop policy if exists hardening_invitations_delete on public.invitations;
create policy hardening_invitations_delete on public.invitations
  for delete to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()));

create or replace function public.invitations_role_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Expiry is mandatory. Fill a missing one (7 days) instead of failing
  -- legacy inserts; refuse an already-expired pending invite.
  if new.expires_at is null then
    new.expires_at := now() + interval '7 days';
  end if;
  if new.accepted_at is null and new.revoked_at is null
     and new.expires_at <= now()
     and (tg_op = 'INSERT'
          or new.expires_at is distinct from old.expires_at) then
    raise exception 'invitation expires_at must be in the future'
      using errcode = '22007';
  end if;

  -- 'owner' is never invitable, by anyone (platform/service included).
  -- Legacy owner-role rows can still be revoked/expired untouched.
  if new.role = 'owner'
     and (tg_op = 'INSERT' or old.role is distinct from 'owner') then
    raise exception 'owner role cannot be granted by invitation'
      using errcode = '42501';
  end if;

  -- Token hygiene: hash any plaintext token in the same write and null
  -- it; burn both columns once the invite is accepted or revoked.
  if new.token is not null
     and (tg_op = 'INSERT' or new.token is distinct from old.token) then
    new.token_hash := encode(sha256(convert_to(new.token, 'UTF8')), 'hex');
    new.token := null;
  end if;
  if new.accepted_at is not null or new.revoked_at is not null then
    new.token := null;
    new.token_hash := null;
  elsif tg_op = 'INSERT' and new.token is null and new.token_hash is null then
    raise exception 'invitation token required'
      using errcode = '23502';
  end if;

  -- Authorization for direct signed-in writes. Service role / SQL editor
  -- (auth.uid() null) and platform admin bypass; their routes enforce
  -- the same rules in code.
  if auth.uid() is not null
     and not public.is_service_role()
     and not public.is_platform_admin() then
    if not public.is_org_admin()
       or new.org_id is distinct from public.current_org_id()
       or (tg_op = 'UPDATE'
           and old.org_id is distinct from public.current_org_id()) then
      raise exception
        'Only the organization owner or an admin can manage invitations'
        using errcode = '42501';
    end if;
    if tg_op = 'INSERT' and new.invited_by is distinct from auth.uid() then
      raise exception 'invited_by must be the inviting user'
        using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' and new.invited_by is distinct from old.invited_by then
      raise exception 'invited_by cannot be changed'
        using errcode = '42501';
    end if;
    -- Granting 'admin' (insert, or promoting an invite to admin) is
    -- owner-only. Admins may invite/revoke/resend below admin, and may
    -- resend/revoke an existing admin invite without changing its role.
    if new.role = 'admin'
       and public.current_role_name() is distinct from 'owner'
       and (tg_op = 'INSERT' or old.role is distinct from 'admin') then
      raise exception 'Only an owner can invite an admin'
        using errcode = '42501';
    end if;
  end if;

  return new;
end $$;

-- Was: before insert or update of role, org_id. Now every write, so
-- token/expiry/terminal transitions are guarded too.
drop trigger if exists trg_invitations_role_guard on public.invitations;
create trigger trg_invitations_role_guard
  before insert or update on public.invitations
  for each row execute function public.invitations_role_guard();


-- ============================================================================
-- Verify (read-only; run by hand after applying)
-- ============================================================================
-- select count(*) as plaintext_tokens_left
-- from public.invitations where token is not null;            -- expect 0
-- select count(*) as missing_expiry
-- from public.invitations where expires_at is null;           -- expect 0
-- select id, public from storage.buckets
-- where id in ('contracts','contract-completion-files',
--              'contract-deliverables');                      -- public=false
-- select policyname, cmd, roles from pg_policies
-- where schemaname = 'public' and 'anon' = any (roles);       -- expect none
-- select policyname, cmd, qual, with_check from pg_policies
-- where schemaname = 'storage' and tablename = 'objects'
--   and (qual like '%contract%' or with_check like '%contract%');
--   -- expect only contract_files_*; drop any broader dashboard policy
--   -- covering these buckets, permissive policies are OR-ed.
--
-- End of 0015_security_hardening.sql
