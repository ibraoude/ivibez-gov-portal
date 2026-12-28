-- 0007: government entity fields on public service requests
alter table public.service_requests add column if not exists gov_entity_type text;
alter table public.service_requests add column if not exists gov_entity_name text;
alter table public.service_requests add column if not exists solicitation_number text;
alter table public.service_requests drop constraint if exists service_requests_gov_entity_type_check;
alter table public.service_requests add constraint service_requests_gov_entity_type_check
  check (gov_entity_type is null or gov_entity_type in
    ('Federal agency','State','County','City / Municipality','School district',
     'Public authority / utility','Military installation','Other'));
create index if not exists idx_service_requests_gov_entity_type on public.service_requests(gov_entity_type);
create index if not exists idx_service_requests_solicitation on public.service_requests(solicitation_number);
