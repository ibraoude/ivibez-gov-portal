-- 0023: repair contractor portal-login links.
-- Records created before the contractor signed up were found in the
-- portal by email fallback but contractors.profile_id stayed null, so
-- admin showed "Portal login: Not linked yet" while they were logged in.
-- Backfill: link each unclaimed contractor to the profile with the same
-- email, only when that profile is not already linked to another
-- contractor and it is the earliest unclaimed record for that email.
-- Idempotent; safe to re-run. Run in ivibez-test first, then production.
with candidates as (
  select distinct on (lower(c.email))
    c.id as contractor_id, p.id as profile_id
  from public.contractors c
  join public.profiles p
    on lower(p.email) = lower(c.email)
  where c.profile_id is null
    and c.email is not null
    and not exists (
      select 1 from public.contractors other
      where other.profile_id = p.id
    )
  order by lower(c.email), c.created_at asc
)
update public.contractors c
set profile_id = candidates.profile_id, updated_at = now()
from candidates
where c.id = candidates.contractor_id
  and c.profile_id is null;

-- Attach org to newly linked vendor profiles that have none; never
-- downgrade owner/admin/manager/member roles.
update public.profiles p
set org_id = c.org_id
from public.contractors c
where c.profile_id = p.id
  and p.org_id is null
  and c.org_id is not null;

update public.profiles p
set role = 'vendor'
from public.contractors c
where c.profile_id = p.id
  and (p.role is null or p.role in ('viewer', 'client'));
