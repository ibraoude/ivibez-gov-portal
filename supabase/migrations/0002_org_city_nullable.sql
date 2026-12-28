-- Fix: org creation failed null city. Run in TEST (and later prod) SQL editor.
alter table public.organizations alter column city drop not null;
alter table public.organizations alter column city set default 'Glen Burnie';
alter table public.organizations alter column country drop not null;
alter table public.organizations alter column country set default 'US';
alter table public.organizations alter column email drop not null;
alter table public.organizations alter column email set default '';
update public.organizations set city='Glen Burnie' where city is null or city='';
update public.organizations set state='MD' where state is null or state='';
update public.organizations set country='US' where country is null or country='';
-- Creator gets owner (fix any creator stuck as client)
update public.profiles p set role='owner'
from public.organizations o
where o.created_by=p.id and p.org_id=o.id and p.role='client';
