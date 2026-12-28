-- 0010_membership_admin_visibility.sql
-- Membership requests invisible in admin (2026-12-28).
--
-- Root causes fixed here + in code (app/api/membership-requests):
--  1. Admin page selected 0009 notify_* columns directly; before 0009
--     ran, the whole list query errored. Re-assert the columns here so
--     running 0010 alone is enough.
--  2. RLS select only shows a request to org managers of that exact org
--     or a platform admin. If the platform-admin rows were never created
--     in this database (test vs production), the owner saw nothing.
--     Register iedou@ivibezsolutions.com as platform admin (all three
--     legacy admin tables) when that auth user exists in this project.
--  3. Re-assert select/update policies (platform admin sees/decides all
--     orgs; org owner/admin/manager sees/decides own org).
--
-- Idempotent. Run in ivibez-test first, then production. Also appended
-- to the single 0001_full_schema.sql for fresh/production installs.

-- 1. Notify columns (same as 0009, safe to re-run)
alter table public.membership_requests add column if not exists notify_status text;
alter table public.membership_requests add column if not exists notified_at timestamptz;
alter table public.membership_requests add column if not exists notify_recipients text;

create index if not exists idx_membership_requests_pending
  on public.membership_requests (requested_at)
  where coalesce(status, 'pending') = 'pending';

-- 2. Register the platform admin if the auth user exists in this project
insert into public.platform_admins (user_id)
select id from auth.users where lower(email) = 'iedou@ivibezsolutions.com'
on conflict (user_id) do nothing;

insert into public.app_admins (user_id)
select id from auth.users where lower(email) = 'iedou@ivibezsolutions.com'
on conflict (user_id) do nothing;

insert into public.admin_users (user_id, role)
select u.id, 'platform_admin' from auth.users u
where lower(u.email) = 'iedou@ivibezsolutions.com'
  and not exists (select 1 from public.admin_users a where a.user_id = u.id);

-- Owner profile: full name + owner role when attached to an org.
-- (Does not move him between organizations; org attachment is separate.)
update public.profiles
set full_name = coalesce(nullif(btrim(full_name), ''), 'Ibrahim Edou'),
    first_name = coalesce(nullif(btrim(first_name), ''), 'Ibrahim'),
    last_name = coalesce(nullif(btrim(last_name), ''), 'Edou'),
    role = case when org_id is not null then 'owner' else role end
where lower(email) = 'iedou@ivibezsolutions.com';

-- 3. Re-assert RLS (same intent as 0001 hardening; safe to re-run)
alter table public.membership_requests enable row level security;

drop policy if exists hardening_membership_requests_select on public.membership_requests;
create policy hardening_membership_requests_select on public.membership_requests for select to authenticated
  using (user_id = auth.uid() or (org_id = public.current_org_id() and public.is_org_manager()) or public.is_platform_admin());

drop policy if exists hardening_membership_requests_update on public.membership_requests;
create policy hardening_membership_requests_update on public.membership_requests for update to authenticated
  using ((org_id = public.current_org_id() and public.is_org_manager()) or public.is_platform_admin())
  with check ((org_id = public.current_org_id() and public.is_org_manager()) or public.is_platform_admin());

-- Verify (read-only; check the output after running):
-- select count(*) as pending_requests from public.membership_requests
--   where coalesce(status,'pending') = 'pending';
-- select (select count(*) from public.platform_admins) as platform_admins,
--        (select count(*) from public.app_admins) as app_admins;
