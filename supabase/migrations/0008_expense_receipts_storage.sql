-- ============================================================================
-- 0008_expense_receipts_storage.sql
-- iVIbeZ storage uploads, three buckets + storage.objects RLS:
--   1. 'expense-receipts' (PRIVATE) + stronger >$75 receipt check.
--   2. 'org-logos' (PUBLIC read) -- fixes organization logo upload
--      failures (bucket/policies were never created; the directory page
--      also dropped logo_url on save, fixed in the app code).
--   3. 'employee-photos' (PRIVATE) + profiles.avatar_url column.
-- Idempotent: safe to re-run. Also appended to 0001_full_schema.sql so a
-- fresh database can run ONE file.
--
-- Run order: after 0001 (full) / 0005 (expenses table + helpers
-- current_org_id(), is_org_manager(), is_platform_admin()). Run this in
-- the Supabase SQL editor for EACH database (test first, then production).
-- Until it runs, receipt/logo/photo uploads fail with a bucket/policy
-- error; the pages say so instead of saving without the file.
--
-- How receipts are stored:
--   * Object path: {user_id}/{uuid}-{filename} in the PRIVATE bucket.
--   * expenses.receipt_url holds that storage PATH (not a public URL).
--     Legacy rows whose receipt_url starts with http(s):// keep working:
--     the page opens those links directly. New uploads store a path and
--     the page views them through a 60-minute signed URL
--     (createSignedUrl(path, 3600)).
--   * Bucket limits mirror the page: max 10 MB, images + PDF only.
--
-- Who can read a receipt (storage.objects SELECT):
--   * the owner, in their own {user_id}/ folder;
--   * an owner/admin/manager of the SAME org as the expense the receipt
--     is attached to (approval queue) -- matched through
--     expenses.receipt_url = object name, so a manager of another org
--     cannot read it;
--   * platform admin.
-- Insert/update/delete: owner folder only (platform admin may delete).
-- Nobody else, and no anon access: the bucket is private.
--
-- >$75 rule: expenses_receipt_over_75_check is tightened from 0005's
-- "required once it leaves draft" to "required whenever amount > 75",
-- matching the page (which blocks saving a draft over $75 without a
-- receipt). It is added NOT VALID so this migration still succeeds if
-- old drafts over $75 have no receipt yet; the check applies to every
-- new/updated row immediately. After fixing any such old rows (add a
-- receipt or delete the draft), finish with:
--   alter table public.expenses
--     validate constraint expenses_receipt_over_75_check;
-- ============================================================================

-- ============================ Private bucket ================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('expense-receipts', 'expense-receipts', false, 10485760,
        array['image/*', 'application/pdf'])
on conflict (id) do update
  set public = false,
      file_size_limit = 10485760,
      allowed_mime_types = array['image/*', 'application/pdf'];

-- ======================== storage.objects RLS ===============================
-- RLS is already enabled on storage.objects by Supabase; policies below are
-- scoped to this bucket only and do not touch other buckets' policies.

drop policy if exists expense_receipts_select on storage.objects;
create policy expense_receipts_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'expense-receipts'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or public.is_platform_admin()
      or (
        public.is_org_manager()
        and exists (
          select 1 from public.expenses e
          where e.receipt_url = storage.objects.name
            and e.org_id = public.current_org_id()
        )
      )
    )
  );

drop policy if exists expense_receipts_insert on storage.objects;
create policy expense_receipts_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'expense-receipts'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists expense_receipts_update on storage.objects;
create policy expense_receipts_update on storage.objects
  for update to authenticated
  using (
    bucket_id = 'expense-receipts'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'expense-receipts'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists expense_receipts_delete on storage.objects;
create policy expense_receipts_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'expense-receipts'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or public.is_platform_admin()
    )
  );

-- ===================== >$75 receipt check (DB) ==============================
-- receipt_url holds a storage path or a legacy http(s) link; either counts.
-- NOT VALID: see header. Re-running 0005 afterwards will not weaken this:
-- its do-block only adds the constraint when it does not already exist.

alter table public.expenses add column if not exists receipt_url text;

alter table public.expenses
  drop constraint if exists expenses_receipt_over_75_check;
alter table public.expenses
  add constraint expenses_receipt_over_75_check
  check (amount <= 75
         or (receipt_url is not null and btrim(receipt_url) <> ''))
  not valid;

-- ===================== Organization logos (public read) =====================
-- Logos are branding shown to clients/visitors, so the bucket is public
-- read and organizations.logo_url stores the public URL (getPublicUrl).
-- Object path: {org_id}/{uuid}-{filename}. Writes: platform admin (the
-- create-organization flow uploads before the creator's profile is
-- attached to the new org), or owner/admin/manager of that same org.
-- Limits mirror the app: PNG/JPG/WebP/SVG, max 2 MB.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('org-logos', 'org-logos', true, 2097152,
        array['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'])
on conflict (id) do update
  set public = true,
      file_size_limit = 2097152,
      allowed_mime_types =
        array['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];

drop policy if exists org_logos_select on storage.objects;
create policy org_logos_select on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'org-logos');

drop policy if exists org_logos_insert on storage.objects;
create policy org_logos_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'org-logos'
    and (
      public.is_platform_admin()
      or (
        (storage.foldername(name))[1] = public.current_org_id()::text
        and public.is_org_manager()
      )
    )
  );

drop policy if exists org_logos_update on storage.objects;
create policy org_logos_update on storage.objects
  for update to authenticated
  using (
    bucket_id = 'org-logos'
    and (
      public.is_platform_admin()
      or (
        (storage.foldername(name))[1] = public.current_org_id()::text
        and public.is_org_manager()
      )
    )
  )
  with check (
    bucket_id = 'org-logos'
    and (
      public.is_platform_admin()
      or (
        (storage.foldername(name))[1] = public.current_org_id()::text
        and public.is_org_manager()
      )
    )
  );

drop policy if exists org_logos_delete on storage.objects;
create policy org_logos_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'org-logos'
    and (
      public.is_platform_admin()
      or (
        (storage.foldername(name))[1] = public.current_org_id()::text
        and public.is_org_manager()
      )
    )
  );

-- ===================== Employee profile photos (private) ====================
-- Object path: {user_id}/{uuid}-{filename}; profiles.avatar_url stores
-- that PATH (legacy http(s) values display directly). Viewing uses a
-- 60-minute signed URL. Read: the owner, same-org colleagues (team /
-- employees lists, matched through the owner's profiles.org_id), or
-- platform admin. Insert/update/delete: owner folder only (platform
-- admin may delete). Limits mirror the app: images, max 5 MB.

alter table public.profiles add column if not exists avatar_url text;
-- Contractor company logo (public URL or http link), shown on the
-- contractor profile detail; initials avatar until one is set.
alter table public.contractors add column if not exists logo_url text;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('employee-photos', 'employee-photos', false, 5242880,
        array['image/*'])
on conflict (id) do update
  set public = false,
      file_size_limit = 5242880,
      allowed_mime_types = array['image/*'];

drop policy if exists employee_photos_select on storage.objects;
create policy employee_photos_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'employee-photos'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or public.is_platform_admin()
      or exists (
        select 1 from public.profiles p
        where p.id::text = (storage.foldername(storage.objects.name))[1]
          and p.org_id = public.current_org_id()
      )
    )
  );

drop policy if exists employee_photos_insert on storage.objects;
create policy employee_photos_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'employee-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists employee_photos_update on storage.objects;
create policy employee_photos_update on storage.objects
  for update to authenticated
  using (
    bucket_id = 'employee-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'employee-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists employee_photos_delete on storage.objects;
create policy employee_photos_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'employee-photos'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or public.is_platform_admin()
    )
  );

-- ================= My Profile: self-service guard ===========================
-- My Profile (/settings/profile) edits only the signed-in user's own
-- contact/photo/address fields. profiles UPDATE RLS already limits a
-- non-manager to their own row, but RLS is row-level: without this guard
-- a member/client/vendor could change their own role/org_id/email with a
-- direct API call and escalate. This trigger blocks role/org_id/email
-- changes on your OWN row unless you are platform admin. Managers
-- managing OTHER people in their org (Team/Users, membership approval
-- attaching a requester to the manager's org) still work; service-role
-- writes (auth.uid() null) pass, as they bypass RLS anyway.

create or replace function public.profiles_self_service_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or public.is_platform_admin() then
    return new;
  end if;
  -- Manager/admin managing someone else into/within their own org.
  if old.id <> auth.uid()
     and public.is_org_manager()
     and new.org_id = public.current_org_id() then
    return new;
  end if;
  if new.role is distinct from old.role
     or new.org_id is distinct from old.org_id
     or new.email is distinct from old.email then
    raise exception
      'Email, role and organization are managed by an admin and cannot be changed from My Profile.'
      using errcode = '42501';
  end if;
  return new;
end $$;

revoke all on function public.profiles_self_service_guard() from public;

drop trigger if exists trg_profiles_self_service_guard on public.profiles;
create trigger trg_profiles_self_service_guard
  before update on public.profiles
  for each row execute function public.profiles_self_service_guard();

-- ================= Owner display name seed ==================================
-- Show the actual full name (not the email prefix) for the owner account.
-- Only fills when every name field is empty, so a name edited later in
-- My Profile is never overwritten by re-running this migration. Note:
-- the profiles guard trigger above allows this because SQL-editor /
-- service-role writes have no auth.uid().

update public.profiles
set first_name = 'Ibrahim',
    last_name = 'Edou',
    full_name = 'Ibrahim Edou'
where lower(email) = 'iedou@ivibezsolutions.com'
  and coalesce(btrim(first_name), '') = ''
  and coalesce(btrim(last_name), '') = ''
  and coalesce(btrim(full_name), '') = '';

-- End of 0008_expense_receipts_storage.sql
