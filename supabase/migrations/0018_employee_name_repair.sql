-- 0018: repair employee/profile names stored as the email prefix
-- (e.g. full_name 'iedou' for iedou@ivibezsolutions.com -> Ibrahim Edou).
-- Idempotent. Run in ivibez-test first, then production.

-- Linked employee rows: take the real name from the profile.
update public.employees e
set full_name = coalesce(
      nullif(trim(concat_ws(' ', p.first_name, p.last_name)), ''),
      nullif(trim(p.full_name), ''),
      e.full_name)
from public.profiles p
where e.profile_id = p.id
  and e.email is not null
  and lower(trim(e.full_name)) = lower(split_part(e.email, '@', 1))
  and coalesce(nullif(trim(concat_ws(' ', p.first_name, p.last_name)), ''),
               nullif(trim(p.full_name), '')) is not null
  and lower(coalesce(nullif(trim(concat_ws(' ', p.first_name, p.last_name)), ''),
                     nullif(trim(p.full_name), '')))
      <> lower(split_part(e.email, '@', 1));

-- Known owner record (profile name may also be the prefix).
update public.profiles
set first_name = coalesce(nullif(trim(first_name), ''), 'Ibrahim'),
    last_name  = coalesce(nullif(trim(last_name), ''), 'Edou'),
    full_name  = 'Ibrahim Edou'
where lower(email) = 'iedou@ivibezsolutions.com'
  and (full_name is null or trim(full_name) = ''
       or lower(trim(full_name)) = 'iedou');

update public.employees
set full_name = 'Ibrahim Edou'
where lower(coalesce(email, '')) = 'iedou@ivibezsolutions.com'
  and lower(trim(full_name)) = 'iedou';
