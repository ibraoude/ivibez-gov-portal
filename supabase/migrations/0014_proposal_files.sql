-- 0014_proposal_files.sql
-- Submitted-proposal files: multiple Word / Excel / PDF files per proposal,
-- stored in the PRIVATE 'proposal-files' bucket, listed with view/download
-- on the Proposals page. Searching a proposal (title / solicitation /
-- agency / NAICS / file name) surfaces its files.
--   * Same file name on the same proposal REPLACES the old file, never
--     duplicates: unique (proposal_id, file_name_key) where file_name_key
--     is lower(trimmed file name), and the storage path is deterministic
--     {org_id}/{proposal_id}/{sanitized-name} uploaded with upsert.
--   * Admin only: platform admin, or owner/admin of the proposal's org.
--     Managers/members/clients/vendors get no rows and no objects (RLS on
--     both public.proposal_files and storage.objects).
--   * Limits mirror the page: Word (.doc/.docx), Excel (.xls/.xlsx),
--     PDF (.pdf), max 25 MB per file.
-- Idempotent; safe to re-run. Run in ivibez-test first. Also appended to
-- 0001_full_schema.sql so production can run ONE file.
-- Needs: proposals (0005), helpers current_org_id(), is_org_admin(),
-- is_platform_admin(), set_updated_at().

-- ============================ Private bucket ===============================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('proposal-files', 'proposal-files', false, 26214400,
        array['application/pdf',
              'application/msword',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              'application/vnd.ms-excel',
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'])
on conflict (id) do update
  set public = false,
      file_size_limit = 26214400,
      allowed_mime_types =
        array['application/pdf',
              'application/msword',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              'application/vnd.ms-excel',
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'];

-- ============================ Metadata table ===============================

create table if not exists public.proposal_files (
  id uuid default gen_random_uuid() not null primary key,
  proposal_id uuid not null references public.proposals(id) on delete cascade,
  org_id uuid references public.organizations(id) on delete cascade,
  file_name text not null,               -- original name as uploaded
  file_name_key text not null,           -- lower(trim(file_name)), stamped
  storage_path text not null unique,     -- {org_id}/{proposal_id}/{name}
  mime_type text,
  size_bytes bigint check (size_bytes is null or size_bytes >= 0),
  uploaded_by uuid,                      -- profiles.id / auth user
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  constraint proposal_files_name_not_blank
    check (btrim(file_name) <> ''),
  constraint proposal_files_type_check
    check (lower(file_name) ~ '\.(pdf|doc|docx|xls|xlsx)$'),
  constraint proposal_files_size_check
    check (size_bytes is null or size_bytes <= 26214400)
);

-- No duplicates: one row per file name per proposal (case-insensitive).
create unique index if not exists idx_proposal_files_unique_name
  on public.proposal_files(proposal_id, file_name_key);
create index if not exists idx_proposal_files_proposal
  on public.proposal_files(proposal_id, file_name_key);
create index if not exists idx_proposal_files_org
  on public.proposal_files(org_id, created_at desc);

comment on table public.proposal_files is
  'Submitted proposal documents (Word/Excel/PDF) in private bucket proposal-files. Same name per proposal replaces (unique proposal_id+file_name_key). Admin only.';
comment on column public.proposal_files.storage_path is
  'Deterministic path {org_id}/{proposal_id}/{sanitized-file-name}; re-upload upserts the same object. View/download via signed URL.';

-- Stamp org from the proposal + normalized name key, whatever the client
-- sent, so a row can never point at another org's proposal.
create or replace function public.proposal_files_stamp()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org uuid;
begin
  select org_id into v_org from public.proposals where id = new.proposal_id;
  if not found then
    raise exception 'Proposal not found.' using errcode = '23503';
  end if;
  new.org_id := v_org;
  new.file_name := btrim(new.file_name);
  new.file_name_key := lower(btrim(new.file_name));
  if tg_op = 'INSERT' and new.uploaded_by is null then
    new.uploaded_by := auth.uid();
  end if;
  return new;
end $$;

revoke all on function public.proposal_files_stamp() from public;

drop trigger if exists trg_proposal_files_stamp on public.proposal_files;
create trigger trg_proposal_files_stamp
  before insert or update on public.proposal_files
  for each row execute function public.proposal_files_stamp();

drop trigger if exists trg_proposal_files_updated_at on public.proposal_files;
create trigger trg_proposal_files_updated_at
  before update on public.proposal_files
  for each row execute function public.set_updated_at();

-- ================================= RLS =====================================
-- Admin only: platform admin, or owner/admin of the file's org.

alter table public.proposal_files enable row level security;

grant select, insert, update, delete on public.proposal_files to authenticated;
grant all on public.proposal_files to service_role;
-- No anon access.

drop policy if exists proposal_files_select on public.proposal_files;
create policy proposal_files_select on public.proposal_files
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()));

drop policy if exists proposal_files_insert on public.proposal_files;
create policy proposal_files_insert on public.proposal_files
  for insert to authenticated
  with check (public.is_platform_admin()
              or exists (select 1 from public.proposals p
                         where p.id = proposal_id
                           and p.org_id = public.current_org_id()
                           and public.is_org_admin()));

drop policy if exists proposal_files_update on public.proposal_files;
create policy proposal_files_update on public.proposal_files
  for update to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()))
  with check (public.is_platform_admin()
              or exists (select 1 from public.proposals p
                         where p.id = proposal_id
                           and p.org_id = public.current_org_id()
                           and public.is_org_admin()));

drop policy if exists proposal_files_delete on public.proposal_files;
create policy proposal_files_delete on public.proposal_files
  for delete to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()));

-- ======================== storage.objects RLS ==============================
-- Path {org_id}/{proposal_id}/{file}: only that org's owner/admin (or
-- platform admin) may read/write/delete. Bucket is private; the page
-- views/downloads through 60-minute signed URLs.

drop policy if exists proposal_files_storage_select on storage.objects;
create policy proposal_files_storage_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'proposal-files'
    and (public.is_platform_admin()
         or ((storage.foldername(name))[1] = public.current_org_id()::text
             and public.is_org_admin()))
  );

drop policy if exists proposal_files_storage_insert on storage.objects;
create policy proposal_files_storage_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'proposal-files'
    and (public.is_platform_admin()
         or ((storage.foldername(name))[1] = public.current_org_id()::text
             and public.is_org_admin()))
  );

drop policy if exists proposal_files_storage_update on storage.objects;
create policy proposal_files_storage_update on storage.objects
  for update to authenticated
  using (
    bucket_id = 'proposal-files'
    and (public.is_platform_admin()
         or ((storage.foldername(name))[1] = public.current_org_id()::text
             and public.is_org_admin()))
  )
  with check (
    bucket_id = 'proposal-files'
    and (public.is_platform_admin()
         or ((storage.foldername(name))[1] = public.current_org_id()::text
             and public.is_org_admin()))
  );

drop policy if exists proposal_files_storage_delete on storage.objects;
create policy proposal_files_storage_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'proposal-files'
    and (public.is_platform_admin()
         or ((storage.foldername(name))[1] = public.current_org_id()::text
             and public.is_org_admin()))
  );

-- End of 0014_proposal_files.sql
