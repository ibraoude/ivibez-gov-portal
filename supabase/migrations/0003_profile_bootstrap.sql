-- ============================================================================
-- 0003_profile_bootstrap.sql
-- Fix: "Your account is not attached to a workspace yet" loop.
--
-- ROOT CAUSE (not RLS): nothing ever created a public.profiles row.
--   * app/api/signup/route.ts creates the auth.users row only.
--   * The recreated schema had no handle_new_user trigger on auth.users
--     (the original production DB evidently had one; types can't show it).
--   * Every org-attach path (OrganizationOnboarding, /api/org/create,
--     NewOrganizationClient) does UPDATE profiles ... WHERE id = user.id,
--     which silently affects 0 rows when no profile exists -- no error,
--     page reloads, dashboard checkOrgMembership .single() errors ->
--     hasOrg=false -> onboarding again. Same for manual
--     "update profiles set org_id=..., role='owner'" in the SQL editor.
-- profiles SELECT policy (id = auth.uid() OR org_id = current_org_id()
-- OR is_platform_admin()) is correct and unchanged.
--
-- This file is idempotent. Run in ivibez-test now; it is also appended to
-- 0001_full_schema.sql so a later production run includes it.
-- ============================================================================

-- 1) Future signups: create the profile row automatically.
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
    case when new.raw_user_meta_data->>'role' in
           ('owner','admin','manager','member','client','vendor','auditor','viewer')
         then new.raw_user_meta_data->>'role' else 'vendor' end,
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

-- 2) Backfill profiles for auth users who signed up before the trigger.
insert into public.profiles (id, email, role, first_name, last_name, phone)
select u.id, lower(u.email),
       case when u.raw_user_meta_data->>'role' in
              ('owner','admin','manager','member','client','vendor','auditor','viewer')
            then u.raw_user_meta_data->>'role' else 'vendor' end,
       u.raw_user_meta_data->>'first_name',
       u.raw_user_meta_data->>'last_name',
       u.raw_user_meta_data->>'phone'
from auth.users u
where not exists (select 1 from public.profiles p where p.id = u.id)
on conflict (id) do nothing;

-- 3) Attach stranded org creators to the earliest org they created, as owner.
--    (This is the row the dashboard is looking for: profiles.org_id.)
update public.profiles p
set org_id = o.id, role = 'owner', company = coalesce(p.company, o.name)
from (
  select distinct on (created_by) id, name, created_by
  from public.organizations
  where created_by is not null
  order by created_by, created_at asc
) o
where o.created_by = p.id and p.org_id is null;

-- 4) Attach users whose membership request was already approved.
update public.profiles p
set org_id = m.org_id,
    role = case when p.role in ('viewer','vendor') or p.role is null
                then 'member' else p.role end
from (
  select distinct on (user_id) user_id, org_id
  from public.membership_requests
  where status = 'approved'
  order by user_id, requested_at asc
) m
where m.user_id = p.id and p.org_id is null;

-- 5) Privilege guard: allow a user with no org to attach as owner ONLY to an
--    organization they themselves created (the onboarding create-org flow).
--    Without this, a viewer/vendor profile update to role='owner' raises
--    'profile role/org change not permitted' even for their own new org.
create or replace function public.prevent_profile_privilege_escalation()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  caller_role text := public.current_role_name();
  caller_org  uuid := public.current_org_id();
begin
  if auth.uid() is null or public.is_platform_admin() then
    return new; -- service role / SQL editor / platform admin
  end if;
  if new.role is distinct from old.role or new.org_id is distinct from old.org_id then
    if caller_role in ('owner','admin','manager') and caller_org = old.org_id
       and (new.role <> 'owner' or caller_role = 'owner') then
      return new;
    end if;
    if auth.uid() = old.id and old.org_id is null
       and coalesce(new.role,'viewer') in ('client','viewer','member','vendor') then
      return new;
    end if;
    if auth.uid() = old.id and old.org_id is null and new.role = 'owner'
       and exists (select 1 from public.organizations o
                   where o.id = new.org_id and o.created_by = auth.uid()) then
      return new;
    end if;
    raise exception 'profile role/org change not permitted';
  end if;
  return new;
end $$;
-- trigger hardening_profiles_privilege_guard already points at this function.

-- 6) Verify (expect your email with role=owner and a non-null org_id):
-- select p.email, p.role, p.org_id, o.name
-- from public.profiles p left join public.organizations o on o.id = p.org_id;
