-- ============================================================================
-- 0006_portals_mobile.sql
-- iVIbeZ portals + mobile + org-admin-only organization creation.
-- Idempotent: safe to re-run. Also appended to 0001_full_schema.sql so
-- production can run ONE file.
--
-- Run order: 0001 (full) alone, OR 0006 alone on a DB that already has
-- 0001+0002+0003+0004+0005 (needs organizations, profiles, contracts,
-- invitations, audit_logs and the helpers current_org_id(),
-- current_role_name(), is_org_manager() [owner/admin/manager],
-- is_platform_admin(), is_service_role(), set_updated_at()).
--
-- What this enforces in the DB (not just the UI):
--   * Organizations can be INSERTed only by a platform admin. The old
--     hardening_organizations_insert policy let any signed-in user create
--     an org with created_by = themselves; that is replaced, and a guard
--     trigger blocks a signed-in non-platform-admin even if a future
--     policy change loosens RLS. Service-role API routes bypass RLS
--     (BYPASSRLS) and have no auth.uid(), so the trigger deliberately lets
--     service-role writes through -- app/api/org/create checks
--     isPlatformAdmin in route code, which is the gate for that path.
--   * Org owner/admin/manager may invite only member/manager/client/vendor
--     into their OWN org. Inviting owner/admin (or auditor/viewer), or
--     inviting into another org, needs a platform admin. Enforced in the
--     invitations INSERT/UPDATE policies plus a guard trigger for direct
--     signed-in writes; service-role invite routes bypass RLS, so route
--     code must apply the same rule (see report note).
--   * contractor_applications: the public can apply (anon INSERT, forced
--     pending, no reviewer fields), applicants read their own, org
--     managers review applications for their org, platform admin all.
--     An application with org_id null is visible ONLY to platform admin,
--     so the public apply form should set org_id to the receiving org.
--   * notifications: recipient reads/marks-read/deletes own; org managers
--     may notify people in their own org; platform admin anyone. Nobody
--     can insert a notification as/for themselves to spoof one.
--   * client_documents: no generic documents table existed (only
--     contract_completion_documents / contractor_documents), so this is
--     new. Client reads/uploads own; org managers manage org documents.
--   * Status changes on contractor_applications and invitations
--     (accepted_at / revoked_at transitions; invitations has no status
--     column) are written to audit_logs by trigger. The invitation token
--     is stripped from the audited row copy.
-- ============================================================================

-- is_org_admin() comes from 0004; restate it so 0006 is self-contained.
create or replace function public.is_org_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.current_role_name() in ('owner','admin'), false)
$$;
revoke all on function public.is_org_admin() from public;
grant execute on function public.is_org_admin() to authenticated, service_role;

-- ======================= Contractor applications ============================

create table if not exists public.contractor_applications (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete set null,
  profile_id uuid,                        -- auth user, if they have a login
  company_name text not null check (btrim(company_name) <> ''),
  contact_name text not null check (btrim(contact_name) <> ''),
  email text not null check (btrim(email) <> ''),
  phone text,
  trade text,
  service_area text,
  license_info text,
  insurance_info text,
  experience text,
  website text,
  status text not null default 'pending'
    check (status in ('pending','approved','rejected')),
  reviewed_by uuid,
  reviewed_at timestamptz,
  notes text,                             -- reviewer notes (managers/platform)
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- Same columns for a pre-existing partial table.
alter table public.contractor_applications add column if not exists org_id uuid;
alter table public.contractor_applications add column if not exists profile_id uuid;
alter table public.contractor_applications add column if not exists company_name text;
alter table public.contractor_applications add column if not exists contact_name text;
alter table public.contractor_applications add column if not exists email text;
alter table public.contractor_applications add column if not exists phone text;
alter table public.contractor_applications add column if not exists trade text;
alter table public.contractor_applications add column if not exists service_area text;
alter table public.contractor_applications add column if not exists license_info text;
alter table public.contractor_applications add column if not exists insurance_info text;
alter table public.contractor_applications add column if not exists experience text;
alter table public.contractor_applications add column if not exists website text;
alter table public.contractor_applications add column if not exists status text default 'pending';
alter table public.contractor_applications add column if not exists reviewed_by uuid;
alter table public.contractor_applications add column if not exists reviewed_at timestamptz;
alter table public.contractor_applications add column if not exists notes text;
alter table public.contractor_applications add column if not exists created_at timestamptz default now();
alter table public.contractor_applications add column if not exists updated_at timestamptz default now();

do $$
begin
  if not exists (select 1 from pg_constraint
                 where conname = 'contractor_applications_status_check'
                   and conrelid = 'public.contractor_applications'::regclass) then
    alter table public.contractor_applications
      add constraint contractor_applications_status_check
      check (status in ('pending','approved','rejected'));
  end if;
end $$;

-- ============================ Notifications =================================

create table if not exists public.notifications (
  id uuid default gen_random_uuid() not null primary key,
  user_id uuid not null,                  -- recipient auth user / profile
  org_id uuid references public.organizations(id) on delete set null,
  title text not null check (btrim(title) <> ''),
  body text,
  link text,
  is_read boolean not null default false,
  created_at timestamptz default now()
);

alter table public.notifications add column if not exists user_id uuid;
alter table public.notifications add column if not exists org_id uuid;
alter table public.notifications add column if not exists title text;
alter table public.notifications add column if not exists body text;
alter table public.notifications add column if not exists link text;
alter table public.notifications add column if not exists is_read boolean default false;
alter table public.notifications add column if not exists created_at timestamptz default now();

-- ========================== Client documents ================================

create table if not exists public.client_documents (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete set null,
  client_id uuid,                         -- profiles.id of the client
  contract_id uuid references public.contracts(id) on delete set null,
  title text not null check (btrim(title) <> ''),
  file_url text,
  doc_type text,
  created_by uuid,
  created_at timestamptz default now()
);

alter table public.client_documents add column if not exists org_id uuid;
alter table public.client_documents add column if not exists client_id uuid;
alter table public.client_documents add column if not exists contract_id uuid;
alter table public.client_documents add column if not exists title text;
alter table public.client_documents add column if not exists file_url text;
alter table public.client_documents add column if not exists doc_type text;
alter table public.client_documents add column if not exists created_by uuid;
alter table public.client_documents add column if not exists created_at timestamptz default now();

-- =============================== Indexes ====================================

create index if not exists idx_contractor_applications_org_status
  on public.contractor_applications(org_id, status, created_at desc);
create index if not exists idx_contractor_applications_profile
  on public.contractor_applications(profile_id);
create index if not exists idx_contractor_applications_email
  on public.contractor_applications(lower(email));
create index if not exists idx_notifications_user_unread
  on public.notifications(user_id, is_read, created_at desc);
create index if not exists idx_notifications_org
  on public.notifications(org_id, created_at desc);
create index if not exists idx_client_documents_client
  on public.client_documents(client_id, created_at desc);
create index if not exists idx_client_documents_org
  on public.client_documents(org_id, created_at desc);
create index if not exists idx_client_documents_contract
  on public.client_documents(contract_id);

-- updated_at trigger
drop trigger if exists trg_contractor_applications_updated_at
  on public.contractor_applications;
create trigger trg_contractor_applications_updated_at
  before update on public.contractor_applications
  for each row execute function public.set_updated_at();

-- ==================== Organizations: platform-admin only ====================
-- Replaces the 0001 hardening policies. Insert: platform admin only (was:
-- any signed-in user with created_by = auth.uid()). Update: managers of
-- that org or platform admin (the old created_by escape hatch is gone, so
-- a creator who left the org can no longer edit it). Delete: org
-- owner/admin or platform admin -- deliberately narrower than "manager",
-- deleting a whole org is not a manager-level action.

drop policy if exists hardening_organizations_insert on public.organizations;
create policy hardening_organizations_insert on public.organizations
  for insert to authenticated
  with check (public.is_platform_admin());

drop policy if exists hardening_organizations_update on public.organizations;
create policy hardening_organizations_update on public.organizations
  for update to authenticated
  using ((id = public.current_org_id() and public.is_org_manager())
         or public.is_platform_admin())
  with check ((id = public.current_org_id() and public.is_org_manager())
              or public.is_platform_admin());

drop policy if exists hardening_organizations_delete on public.organizations;
create policy hardening_organizations_delete on public.organizations
  for delete to authenticated
  using ((id = public.current_org_id() and public.is_org_admin())
         or public.is_platform_admin());

-- Belt-and-braces: even if RLS is loosened later, a signed-in
-- non-platform-admin cannot insert an organization. Service-role writes
-- (auth.uid() is null / service_role claim) pass: they bypass RLS anyway
-- and the API route is responsible for checking isPlatformAdmin.
create or replace function public.organizations_insert_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null
     and not public.is_service_role()
     and not public.is_platform_admin() then
    raise exception 'Only platform admin can create organizations'
      using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists trg_organizations_insert_guard on public.organizations;
create trigger trg_organizations_insert_guard
  before insert on public.organizations
  for each row execute function public.organizations_insert_guard();

-- ================= Invitations: manager invite limits =======================
-- Replaces the 0001 hardening insert/update policies, which let any org
-- manager invite (or promote an invite to) ANY role, including owner.
-- Now: owner/admin/manager may invite member/manager/client/vendor into
-- their own org only; owner/admin/auditor/viewer invites and cross-org
-- invites are platform-admin only. Select/delete policies are unchanged.

drop policy if exists hardening_invitations_insert on public.invitations;
create policy hardening_invitations_insert on public.invitations
  for insert to authenticated
  with check (public.is_platform_admin()
    or (org_id = public.current_org_id()
        and public.is_org_manager()
        and invited_by = auth.uid()
        and role in ('member','manager','client','vendor')));

drop policy if exists hardening_invitations_update on public.invitations;
create policy hardening_invitations_update on public.invitations
  for update to authenticated
  using ((org_id = public.current_org_id() and public.is_org_manager())
         or public.is_platform_admin())
  with check (public.is_platform_admin()
    or (org_id = public.current_org_id()
        and public.is_org_manager()
        and role in ('member','manager','client','vendor')));

-- Belt-and-braces for direct signed-in writes (same service-role caveat
-- as organizations above: service-role invite routes must enforce this
-- rule in route code).
create or replace function public.invitations_role_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null
     and not public.is_service_role()
     and not public.is_platform_admin() then
    if new.org_id is distinct from public.current_org_id()
       or not public.is_org_manager()
       or new.role not in ('member','manager','client','vendor') then
      raise exception
        'Only platform admin can invite owner/admin/auditor/viewer or invite into another organization'
        using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists trg_invitations_role_guard on public.invitations;
create trigger trg_invitations_role_guard
  before insert or update of role, org_id on public.invitations
  for each row execute function public.invitations_role_guard();

-- ============================ Audit triggers ================================
-- audit_logs requires action, table_name and record_id (all NOT NULL);
-- the rest mirrors lib/audit/log-audit.ts plus old/new row copies.
-- SECURITY DEFINER so the audit insert is not blocked by audit_logs RLS
-- (e.g. an applicant-facing status change by a manager, or an invitation
-- accepted through a service-role route).

create or replace function public.audit_status_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_action text;
  v_org_id uuid;
begin
  if tg_table_name = 'contractor_applications' then
    if old.status is not distinct from new.status then
      return new;
    end if;
    v_action := 'contractor_application_status_changed';
    v_org_id := new.org_id;
  elsif tg_table_name = 'invitations' then
    -- No status column: accepted_at / revoked_at are the status.
    if old.accepted_at is not distinct from new.accepted_at
       and old.revoked_at is not distinct from new.revoked_at then
      return new;
    end if;
    v_action := case
      when new.revoked_at is not null
           and old.revoked_at is distinct from new.revoked_at
        then 'invitation_revoked'
      when new.accepted_at is not null
           and old.accepted_at is distinct from new.accepted_at
        then 'invitation_accepted'
      else 'invitation_status_changed'
    end;
    v_org_id := new.org_id;
  else
    return new;
  end if;

  insert into public.audit_logs (
    action, table_name, record_id, entity_type, entity_id,
    org_id, user_id, changed_by, changed_at, old_data, new_data, metadata
  ) values (
    v_action,
    tg_table_name,
    new.id::text,
    tg_table_name,
    new.id::text,
    v_org_id,
    auth.uid(),
    auth.uid(),
    now(),
    to_jsonb(old) - 'token',
    to_jsonb(new) - 'token',
    jsonb_build_object('source', '0006_audit_trigger')
  );
  return new;
end $$;

drop trigger if exists trg_contractor_applications_audit
  on public.contractor_applications;
create trigger trg_contractor_applications_audit
  after update of status on public.contractor_applications
  for each row execute function public.audit_status_change();

drop trigger if exists trg_invitations_audit on public.invitations;
create trigger trg_invitations_audit
  after update of accepted_at, revoked_at on public.invitations
  for each row execute function public.audit_status_change();

-- RLS is row-level, so without this a recipient could rewrite the title /
-- body / link of their own notification. Signed-in non-platform users may
-- change is_read only; service-role writes pass (route code is the gate).
create or replace function public.notifications_update_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null
     and not public.is_service_role()
     and not public.is_platform_admin()
     and (new.user_id is distinct from old.user_id
          or new.org_id is distinct from old.org_id
          or new.title is distinct from old.title
          or new.body is distinct from old.body
          or new.link is distinct from old.link
          or new.created_at is distinct from old.created_at) then
    raise exception 'Notifications can only be marked read or unread'
      using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists trg_notifications_update_guard on public.notifications;
create trigger trg_notifications_update_guard
  before update on public.notifications
  for each row execute function public.notifications_update_guard();

-- ================================ RLS =======================================

alter table public.contractor_applications enable row level security;
alter table public.notifications enable row level security;
alter table public.client_documents enable row level security;

grant select, insert, update, delete on
  public.contractor_applications, public.notifications,
  public.client_documents
  to authenticated;
grant all on
  public.contractor_applications, public.notifications,
  public.client_documents
  to service_role;
-- Public contractor application form: anon may only insert (policy below
-- forces a fresh pending application with no reviewer fields).
grant insert on public.contractor_applications to anon;
revoke all on public.notifications, public.client_documents from anon;

-- Contractor applications: anon apply; applicant own; managers review
-- their org's applications; platform admin all. Applicants cannot update
-- (no self-approval) -- status moves only via managers/platform.
drop policy if exists contractor_applications_insert_anon
  on public.contractor_applications;
create policy contractor_applications_insert_anon
  on public.contractor_applications for insert to anon
  with check (status = 'pending'
              and profile_id is null
              and reviewed_by is null
              and reviewed_at is null);

drop policy if exists contractor_applications_select
  on public.contractor_applications;
create policy contractor_applications_select
  on public.contractor_applications for select to authenticated
  using (public.is_platform_admin()
         or profile_id = auth.uid()
         or (org_id = public.current_org_id() and public.is_org_manager()));

drop policy if exists contractor_applications_insert
  on public.contractor_applications;
create policy contractor_applications_insert
  on public.contractor_applications for insert to authenticated
  with check (public.is_platform_admin()
    or (status = 'pending'
        and reviewed_by is null
        and reviewed_at is null
        and (profile_id = auth.uid() or profile_id is null))
    or (org_id = public.current_org_id() and public.is_org_manager()));

drop policy if exists contractor_applications_update
  on public.contractor_applications;
create policy contractor_applications_update
  on public.contractor_applications for update to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_manager()))
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id()
                  and public.is_org_manager()));

drop policy if exists contractor_applications_delete
  on public.contractor_applications;
create policy contractor_applications_delete
  on public.contractor_applications for delete to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()));

-- Notifications: recipient own read/mark-read/delete; managers notify
-- members of their own org; platform admin anyone. No self-insert.
drop policy if exists notifications_select on public.notifications;
create policy notifications_select on public.notifications
  for select to authenticated
  using (user_id = auth.uid() or public.is_platform_admin());

drop policy if exists notifications_insert on public.notifications;
create policy notifications_insert on public.notifications
  for insert to authenticated
  with check (public.is_platform_admin()
    or (public.is_org_manager()
        and (org_id is null or org_id = public.current_org_id())
        and exists (select 1 from public.profiles p
                    where p.id = notifications.user_id
                      and p.org_id = public.current_org_id())));

drop policy if exists notifications_update on public.notifications;
create policy notifications_update on public.notifications
  for update to authenticated
  using (user_id = auth.uid() or public.is_platform_admin())
  with check (user_id = auth.uid() or public.is_platform_admin());

drop policy if exists notifications_delete on public.notifications;
create policy notifications_delete on public.notifications
  for delete to authenticated
  using (user_id = auth.uid() or public.is_platform_admin());

-- Client documents: client own read/upload; managers manage their org's
-- documents; platform admin all.
drop policy if exists client_documents_select on public.client_documents;
create policy client_documents_select on public.client_documents
  for select to authenticated
  using (public.is_platform_admin()
         or client_id = auth.uid()
         or (org_id = public.current_org_id() and public.is_org_manager()));

drop policy if exists client_documents_insert on public.client_documents;
create policy client_documents_insert on public.client_documents
  for insert to authenticated
  with check (public.is_platform_admin()
    or (org_id = public.current_org_id() and public.is_org_manager())
    or (client_id = auth.uid()
        and created_by = auth.uid()
        and (org_id is null or org_id = public.current_org_id())));

drop policy if exists client_documents_update on public.client_documents;
create policy client_documents_update on public.client_documents
  for update to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_manager())
         or (client_id = auth.uid() and created_by = auth.uid()))
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id()
                  and public.is_org_manager())
              or (client_id = auth.uid() and created_by = auth.uid()
                  and (org_id is null
                       or org_id = public.current_org_id())));

drop policy if exists client_documents_delete on public.client_documents;
create policy client_documents_delete on public.client_documents
  for delete to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_manager())
         or (client_id = auth.uid() and created_by = auth.uid()));

-- End of 0006_portals_mobile.sql

-- 0006b portal read policies + public service requests (appended)
alter table public.service_requests alter column submitted_by drop not null;
drop policy if exists hardening_contract_payments_select on public.contract_payments;
create policy hardening_contract_payments_select on public.contract_payments for select to authenticated
  using (vendor_id = auth.uid() or public.is_platform_admin()
    or exists (select 1 from public.contracts c where c.id = contract_id
      and (c.client_id = auth.uid() or (c.org_id = public.current_org_id() and public.is_org_manager()))));
drop policy if exists inbox_messages_select on public.inbox_messages;
create policy inbox_messages_select on public.inbox_messages for select to authenticated
  using (public.is_platform_admin()
    or (org_id = public.current_org_id() and public.is_org_manager())
    or lower(email) = lower(coalesce((select email from public.profiles where id = auth.uid()), '')));
drop policy if exists invitations_select_invitee on public.invitations;
create policy invitations_select_invitee on public.invitations for select to authenticated
  using (lower(email) = lower(coalesce((select email from public.profiles where id = auth.uid()), '')));
drop policy if exists contractors_select on public.contractors;
create policy contractors_select on public.contractors for select to authenticated
  using (public.is_platform_admin() or profile_id = auth.uid()
    or lower(coalesce(email,'')) = lower(coalesce((select email from public.profiles where id = auth.uid()), ''))
    or (org_id = public.current_org_id() and public.is_org_manager()));
create or replace function public.prevent_contractor_self_approve()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_platform_admin()
     and not (old.org_id = public.current_org_id() and public.is_org_manager()) then
    if new.status is distinct from old.status or new.w9_on_file is distinct from old.w9_on_file
       or new.agreement_signed is distinct from old.agreement_signed
       or new.insurance_expiry is distinct from old.insurance_expiry
       or new.license_expiry is distinct from old.license_expiry
       or new.org_id is distinct from old.org_id then
      raise exception 'contractor compliance fields are admin-managed';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists trg_contractors_self_approve on public.contractors;
create trigger trg_contractors_self_approve before update on public.contractors
  for each row execute function public.prevent_contractor_self_approve();
