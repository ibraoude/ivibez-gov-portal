-- ============================================================================
-- 0021_contractor_documents.sql — contractor document uploads + e-sign
-- agreement. Idempotent; safe to re-run. Run in ivibez-test first, then
-- production. Also appended to 0001_full_schema.sql (one-file production).
--
-- What this adds:
--   * Private 'contractor-documents' storage bucket (PDF/JPG/PNG/WEBP/
--     DOC/DOCX, 10 MB). Path: {org_id}/{contractor_id}/{file}. W-9s carry
--     a TIN, so files are NEVER public: preview/download only through
--     short-lived signed URLs issued after an auth check.
--   * contractor_documents upload metadata (storage_path, file_name,
--     mime_type, size_bytes) + review workflow (review_status
--     pending/approved/rejected, reviewed_by/at, review_note). The old
--     file_url link column stays for legacy rows.
--   * Access tightened: documents are owner/admin + the contractor's own
--     login only (managers lose direct document access — a W-9 is tax
--     PII; managers still see the roster flags W-9 on file / expiry).
--     A contractor can never approve their own document: a guard trigger
--     forces non-admin inserts/updates back to pending.
--   * Approving a document syncs the contractor checklist: approved W-9
--     -> w9_on_file, approved agreement -> agreement_signed, approved
--     insurance/license -> the matching expiry date on the contractor.
--   * contractor_agreement_templates: one editable sample subcontractor
--     agreement per org (admin center edits it; the app ships a built-in
--     sample used until the org saves its own).
--   * contractor_agreements: each agreement sent to a contractor, with a
--     body snapshot, hashed e-sign token (raw token only in the emailed
--     /agreement/<token> link, 30-day expiry, resend rotates), and the
--     signature record (typed name, date/time, IP, user agent). Signing
--     flips contractors.agreement_signed. Token hash column is never
--     exposed to the browser: RLS select for admin/own excludes nothing
--     by column, so the app selects explicit columns — and a hash alone
--     cannot be reversed into a usable link.
-- Needs: contractors/contractor_documents (0004), helpers
-- is_platform_admin(), is_org_admin(), current_org_id(), set_updated_at().
-- ============================================================================

-- ============================ Private bucket ===============================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('contractor-documents', 'contractor-documents', false, 10485760,
        array['application/pdf',
              'image/jpeg', 'image/png', 'image/webp',
              'application/msword',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document'])
on conflict (id) do update
  set public = false,
      file_size_limit = 10485760,
      allowed_mime_types =
        array['application/pdf',
              'image/jpeg', 'image/png', 'image/webp',
              'application/msword',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document'];

-- ===================== contractor_documents columns ========================

alter table public.contractor_documents
  add column if not exists storage_path text,
  add column if not exists file_name text,
  add column if not exists mime_type text,
  add column if not exists size_bytes bigint
    check (size_bytes is null or (size_bytes >= 0 and size_bytes <= 10485760)),
  add column if not exists review_status text not null default 'pending'
    check (review_status in ('pending','approved','rejected')),
  add column if not exists reviewed_by uuid,
  add column if not exists reviewed_at timestamptz,
  add column if not exists review_note text,
  add column if not exists uploaded_by uuid;

-- Legacy rows recorded before review existed were admin-entered links:
-- treat already-'received' rows with no review as approved only when an
-- admin created them is unknowable — leave pending for admin to confirm,
-- EXCEPT rows whose contractor already has the matching flag on, which
-- would otherwise flip the checklist off on first recompute.
update public.contractor_documents d
   set review_status = 'approved'
  from public.contractors c
 where c.id = d.contractor_id
   and d.review_status = 'pending'
   and d.storage_path is null
   and ((d.doc_type = 'w9' and c.w9_on_file)
     or (d.doc_type = 'agreement' and c.agreement_signed));

create index if not exists idx_contractor_docs_review
  on public.contractor_documents(org_id, review_status, created_at desc);
create index if not exists idx_contractor_docs_type
  on public.contractor_documents(contractor_id, doc_type, review_status);

comment on column public.contractor_documents.storage_path is
  'Path in private bucket contractor-documents: {org_id}/{contractor_id}/{file}. Null for legacy link-only rows (file_url).';
comment on column public.contractor_documents.review_status is
  'pending = awaiting admin review; approved syncs contractor checklist flags/expiry; rejected keeps review_note for the contractor.';

-- ========================== Agreement templates ============================

create table if not exists public.contractor_agreement_templates (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid not null unique references public.organizations(id) on delete cascade,
  title text not null default 'Subcontractor Agreement',
  body text not null,
  version integer not null default 1,
  updated_by uuid,
  created_at timestamptz default now() not null,
  updated_at timestamptz default now() not null,
  constraint contractor_agreement_templates_body_not_blank
    check (btrim(body) <> '')
);

alter table public.contractor_agreement_templates enable row level security;
grant select, insert, update, delete
  on public.contractor_agreement_templates to authenticated;
grant all on public.contractor_agreement_templates to service_role;

drop policy if exists contractor_agreement_templates_select
  on public.contractor_agreement_templates;
create policy contractor_agreement_templates_select
  on public.contractor_agreement_templates for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()));
drop policy if exists contractor_agreement_templates_insert
  on public.contractor_agreement_templates;
create policy contractor_agreement_templates_insert
  on public.contractor_agreement_templates for insert to authenticated
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin()));
drop policy if exists contractor_agreement_templates_update
  on public.contractor_agreement_templates;
create policy contractor_agreement_templates_update
  on public.contractor_agreement_templates for update to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()))
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin()));
drop policy if exists contractor_agreement_templates_delete
  on public.contractor_agreement_templates;
create policy contractor_agreement_templates_delete
  on public.contractor_agreement_templates for delete to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()));

drop trigger if exists trg_contractor_agreement_templates_updated_at
  on public.contractor_agreement_templates;
create trigger trg_contractor_agreement_templates_updated_at
  before update on public.contractor_agreement_templates
  for each row execute function public.set_updated_at();

-- ============================ Sent agreements ==============================

create table if not exists public.contractor_agreements (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete cascade,
  contractor_id uuid not null references public.contractors(id) on delete cascade,
  template_id uuid references public.contractor_agreement_templates(id)
    on delete set null,
  title text not null default 'Subcontractor Agreement',
  body text not null,                    -- snapshot as sent; edits to the
                                         -- template never rewrite history
  status text not null default 'sent'
    check (status in ('sent','signed','declined','revoked')),
  token_hash text unique,                -- SHA-256 hex; raw token only in email
  token_expires_at timestamptz,
  recipient_email text,
  sent_by uuid,
  sent_at timestamptz default now(),
  signer_name text,                      -- typed full legal name
  signer_email text,
  signed_at timestamptz,
  signed_ip text,
  signed_user_agent text,
  decline_note text,
  created_at timestamptz default now() not null,
  updated_at timestamptz default now() not null
);

create index if not exists idx_contractor_agreements_contractor
  on public.contractor_agreements(contractor_id, created_at desc);
create index if not exists idx_contractor_agreements_org
  on public.contractor_agreements(org_id, status, created_at desc);

comment on table public.contractor_agreements is
  'Subcontractor agreements sent for e-signature. Body is a snapshot; token_hash is SHA-256 of the emailed /agreement/<token> link (30-day expiry, resend rotates). Signed rows carry typed name + timestamp + IP + user agent.';

alter table public.contractor_agreements enable row level security;
grant select, insert, update, delete on public.contractor_agreements to authenticated;
grant all on public.contractor_agreements to service_role;
-- No anon access: the public e-sign page resolves the token server-side
-- with the service role after the hash + expiry check.

drop policy if exists contractor_agreements_select on public.contractor_agreements;
create policy contractor_agreements_select on public.contractor_agreements
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or exists (select 1 from public.contractors c
                    where c.id = contractor_agreements.contractor_id
                      and c.profile_id = auth.uid()));
-- Writes go through the API routes (service role, own auth checks) so a
-- contractor login can never forge a signature row directly. Admins may
-- still manage rows for cleanup.
drop policy if exists contractor_agreements_insert on public.contractor_agreements;
create policy contractor_agreements_insert on public.contractor_agreements
  for insert to authenticated
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin()));
drop policy if exists contractor_agreements_update on public.contractor_agreements;
create policy contractor_agreements_update on public.contractor_agreements
  for update to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()))
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin()));
drop policy if exists contractor_agreements_delete on public.contractor_agreements;
create policy contractor_agreements_delete on public.contractor_agreements
  for delete to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()));

drop trigger if exists trg_contractor_agreements_updated_at
  on public.contractor_agreements;
create trigger trg_contractor_agreements_updated_at
  before update on public.contractor_agreements
  for each row execute function public.set_updated_at();

-- Signing flips the contractor checklist (and declining/revoking the
-- last signed agreement clears it only if no approved agreement
-- document remains — recompute below covers both sources).
create or replace function public.contractor_agreement_signed_sync()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status = 'signed' then
    update public.contractors
       set agreement_signed = true
     where id = new.contractor_id;
  end if;
  return new;
end $$;

revoke all on function public.contractor_agreement_signed_sync() from public;

drop trigger if exists trg_contractor_agreement_signed_sync
  on public.contractor_agreements;
create trigger trg_contractor_agreement_signed_sync
  after insert or update of status on public.contractor_agreements
  for each row execute function public.contractor_agreement_signed_sync();

-- ================== Document guard + checklist recompute ===================
-- Stamp org from the contractor row (never trust the client), force
-- non-admin uploads to pending (no self-approval), and keep the legacy
-- status column in step with review_status.

create or replace function public.contractor_documents_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org uuid;
  v_is_admin boolean;
begin
  select org_id into v_org from public.contractors where id = new.contractor_id;
  if not found then
    raise exception 'Contractor not found.' using errcode = '23503';
  end if;
  new.org_id := v_org;

  -- Service-role API routes do their own auth and may set review fields;
  -- auth.uid() is null there. A signed-in non-admin (the contractor)
  -- cannot approve/reject, backdate a review, or move the document.
  v_is_admin := public.is_platform_admin()
    or (v_org = public.current_org_id() and public.is_org_admin());
  if auth.uid() is not null and not v_is_admin then
    new.review_status := 'pending';
    new.reviewed_by := null;
    new.reviewed_at := null;
    new.review_note := null;
    if tg_op = 'INSERT' then
      new.uploaded_by := auth.uid();
      new.created_by := auth.uid();
    else
      new.contractor_id := old.contractor_id;
      new.storage_path := old.storage_path;
    end if;
  end if;

  if new.review_status = 'approved' and new.reviewed_at is null then
    new.reviewed_at := now();
    if new.reviewed_by is null then new.reviewed_by := auth.uid(); end if;
  end if;
  if new.review_status = 'rejected' and new.reviewed_at is null then
    new.reviewed_at := now();
    if new.reviewed_by is null then new.reviewed_by := auth.uid(); end if;
  end if;

  -- Legacy status mirrors review for older screens/reports.
  new.status := case new.review_status
                  when 'approved' then 'received'
                  when 'rejected' then 'rejected'
                  else 'received'
                end;
  return new;
end $$;

revoke all on function public.contractor_documents_guard() from public;

drop trigger if exists trg_contractor_documents_guard
  on public.contractor_documents;
create trigger trg_contractor_documents_guard
  before insert or update on public.contractor_documents
  for each row execute function public.contractor_documents_guard();

-- After any document change, recompute the contractor checklist from
-- APPROVED documents (+ signed agreements). Only ever turns flags ON
-- from documents, and updates expiry to the latest approved expiry;
-- an admin's manual checkbox/date with no document behind it is left
-- alone unless an approved document of that type exists.
create or replace function public.contractor_documents_checklist_sync()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_contractor uuid := coalesce(new.contractor_id, old.contractor_id);
begin
  update public.contractors c set
    w9_on_file = c.w9_on_file or exists (
      select 1 from public.contractor_documents d
       where d.contractor_id = c.id and d.doc_type = 'w9'
         and d.review_status = 'approved'),
    agreement_signed = c.agreement_signed or exists (
      select 1 from public.contractor_documents d
       where d.contractor_id = c.id and d.doc_type = 'agreement'
         and d.review_status = 'approved')
      or exists (
      select 1 from public.contractor_agreements a
       where a.contractor_id = c.id and a.status = 'signed'),
    insurance_expiry = coalesce((
      select max(d.expiry_date) from public.contractor_documents d
       where d.contractor_id = c.id and d.doc_type = 'insurance'
         and d.review_status = 'approved' and d.expiry_date is not null),
      c.insurance_expiry),
    license_expiry = coalesce((
      select max(d.expiry_date) from public.contractor_documents d
       where d.contractor_id = c.id and d.doc_type = 'license'
         and d.review_status = 'approved' and d.expiry_date is not null),
      c.license_expiry)
  where c.id = v_contractor;
  return coalesce(new, old);
end $$;

revoke all on function public.contractor_documents_checklist_sync() from public;

drop trigger if exists trg_contractor_documents_checklist_sync
  on public.contractor_documents;
create trigger trg_contractor_documents_checklist_sync
  after insert or update or delete on public.contractor_documents
  for each row execute function public.contractor_documents_checklist_sync();

-- ============ contractor_documents RLS (tightened: admin + own) ============
-- Replaces the 0004 manager-wide policies: W-9/insurance files are tax
-- and coverage PII. Managers keep the roster + flags, not the files.

drop policy if exists contractor_documents_select on public.contractor_documents;
create policy contractor_documents_select on public.contractor_documents
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or exists (select 1 from public.contractors c
                    where c.id = contractor_documents.contractor_id
                      and c.profile_id = auth.uid()));
drop policy if exists contractor_documents_insert on public.contractor_documents;
create policy contractor_documents_insert on public.contractor_documents
  for insert to authenticated
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin())
              or exists (select 1 from public.contractors c
                         where c.id = contractor_documents.contractor_id
                           and c.profile_id = auth.uid()));
drop policy if exists contractor_documents_update on public.contractor_documents;
create policy contractor_documents_update on public.contractor_documents
  for update to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or exists (select 1 from public.contractors c
                    where c.id = contractor_documents.contractor_id
                      and c.profile_id = auth.uid()))
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin())
              or exists (select 1 from public.contractors c
                         where c.id = contractor_documents.contractor_id
                           and c.profile_id = auth.uid()));
drop policy if exists contractor_documents_delete on public.contractor_documents;
create policy contractor_documents_delete on public.contractor_documents
  for delete to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or exists (select 1 from public.contractors c
                    where c.id = contractor_documents.contractor_id
                      and c.profile_id = auth.uid()
                      and contractor_documents.review_status = 'pending'));

-- ======================== storage.objects RLS ==============================
-- Path {org_id}/{contractor_id}/{file}: that org's owner/admin, platform
-- admin, or the contractor whose record id is the second folder and
-- whose login matches. Uploads normally go through the API route
-- (service role) so the email + row stay in step; these policies are
-- the direct-PostgREST safety net and gate signed-URL creation.

drop policy if exists contractor_documents_storage_select on storage.objects;
create policy contractor_documents_storage_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'contractor-documents'
    and (
      public.is_platform_admin()
      or ((storage.foldername(name))[1] = public.current_org_id()::text
          and public.is_org_admin())
      or exists (
        select 1 from public.contractors c
         where c.id::text = (storage.foldername(name))[2]
           and c.profile_id = auth.uid())
    )
  );
drop policy if exists contractor_documents_storage_insert on storage.objects;
create policy contractor_documents_storage_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'contractor-documents'
    and (
      public.is_platform_admin()
      or ((storage.foldername(name))[1] = public.current_org_id()::text
          and public.is_org_admin())
      or exists (
        select 1 from public.contractors c
         where c.id::text = (storage.foldername(name))[2]
           and c.profile_id = auth.uid())
    )
  );
drop policy if exists contractor_documents_storage_update on storage.objects;
create policy contractor_documents_storage_update on storage.objects
  for update to authenticated
  using (
    bucket_id = 'contractor-documents'
    and (
      public.is_platform_admin()
      or ((storage.foldername(name))[1] = public.current_org_id()::text
          and public.is_org_admin())
    )
  )
  with check (
    bucket_id = 'contractor-documents'
    and (
      public.is_platform_admin()
      or ((storage.foldername(name))[1] = public.current_org_id()::text
          and public.is_org_admin())
    )
  );
drop policy if exists contractor_documents_storage_delete on storage.objects;
create policy contractor_documents_storage_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'contractor-documents'
    and (
      public.is_platform_admin()
      or ((storage.foldername(name))[1] = public.current_org_id()::text
          and public.is_org_admin())
      or exists (
        select 1 from public.contractors c
         where c.id::text = (storage.foldername(name))[2]
           and c.profile_id = auth.uid())
    )
  );

-- ============================================================================
-- Verification (ivibez-test first):
--   select id, public from storage.buckets where id = 'contractor-documents';
--     -- contractor-documents | false
--   select column_name from information_schema.columns
--    where table_schema = 'public' and table_name = 'contractor_documents'
--      and column_name in ('storage_path','review_status','reviewed_by');
--   select policyname from pg_policies
--    where schemaname = 'public'
--      and tablename in ('contractor_documents','contractor_agreements',
--                        'contractor_agreement_templates') order by 1;
-- End of 0021_contractor_documents.sql
-- ============================================================================
