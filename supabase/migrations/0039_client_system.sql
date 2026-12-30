-- ============================================================================
-- 0039_client_system.sql — CLIENT SYSTEM (DB layer): client accounts with
-- no organization required, an OPTIONAL client company profile, scoped
-- client team members/invites, and company linking of existing client
-- records, all under strict RLS isolation.
--
-- Run in ivibez-test FIRST, then production. Idempotent and partial-run
-- safe: create-if-not-exists / add-column-if-not-exists / drop-policy-
-- if-exists throughout; re-running the whole file after a partial run
-- is the recovery path (no cleanup/drop needed). Depends on 0035
-- (contractor isolation + contractor team invites), 0036 (RLS recursion
-- fix pattern), 0037 (contractor bidding) and 0038 (client agreements/
-- reviews/recurring billing). Also appended to 0001_full_schema.sql so
-- a fresh database gets it in one run.
--
-- MODEL (why this shape): organizations is the iVIbeZ org; a client is
-- NOT an organization and needs none. A client login is a profiles row
-- with role 'client' and org_id NULL (signup below). The optional
-- company profile is public.client_companies — org_id there is the
-- iVIbeZ org the company does business with (staff scoping), NOT an
-- org the client belongs to; it may stay NULL until staff/API sets it.
-- Team membership is public.client_company_members with a SCOPED role
-- (principal/team_lead/team_member/billing/viewer); profiles.role stays
-- 'client' for every member, so no member can ever satisfy a staff
-- branch (owner/admin/manager/member) anywhere. One ACTIVE membership
-- per login (same rule as contractor teams, 0035): a login belongs to
-- at most one client company at a time, which keeps "whose records am
-- I looking at" unambiguous. Personal records (no client_company_id)
-- keep working exactly as before, own-login only.
--
-- ROLE MATRIX (enforced by public.client_can() + the policies below;
-- the API must mirror it, RLS is the net):
--   capability        principal team_lead team_member billing viewer
--   view records         yes       yes        yes       yes    yes
--   create request       yes       yes        yes        -      -
--   view quotes*         yes       yes        yes       yes     -
--   decide quotes        yes       yes         -         -      -
--   view contracts       yes       yes        yes       yes    yes
--   approve contract     yes        -          -         -      -
--   sign agreements      yes        -          -         -      -
--   view agreements*     yes       yes         -        yes     -
--   view invoices*       yes       yes         -        yes     -
--   view documents*      yes       yes        yes       yes    yes
--   upload documents     yes       yes        yes       yes     -
--   view progress*       yes       yes        yes       yes    yes
--   reviews view/submit  yes       yes        yes        -      -
--   view referrals       yes       yes         -        yes     -
--   manage company       yes       yes         -         -      -
--   manage team          yes       yes+        -         -      -
--   (* sent/client_visible rows only: draft quotes, draft invoices,
--    draft agreements and non-client_visible progress/documents are
--    never shown to any client role. + team_lead cannot remove or
--    demote the principal or another team_lead, and cannot archive
--    the company or change its org/principal/CRM link.)
--
-- ISOLATION (the point of this file):
--   * A client login sees only their own records and their own
--     company's records. Never another client/company, never the
--     contractor roster or a contractor's identity (contracts_visible
--     now masks vendor_id/contractor_id/source_proposal_id/
--     crm_contact_id for every client-side viewer), never internal
--     amounts/profit (final_amount, contractor_cost_amount,
--     original_budget_amount, agreed_payout_amount, contract_
--     profitability, scope contract_amount_before/after stay exactly
--     as masked as 0034/0035 left them; scope price_impact and the
--     invoice schedule narrow to billing-capable roles), never the
--     inbox (personal claimed rows only, unchanged), never proposals
--     as a company (proposals_client_visible stays personal-only),
--     never CRM, email log, expenses, timesheets or bid data.
--   * Contractor isolation (0035) is untouched and wins over client
--     identity: is_contractor_login() is excluded from every client
--     branch, staff/contractor profiles cannot become client team
--     members (guard trigger), and a client membership never grants
--     contractor or staff access.
--   * No RLS recursion: every cross-table check in a policy goes
--     through a SECURITY DEFINER helper (0036 pattern); no policy
--     contains a subquery against its own table.
--   * Writes that matter (invites, accept, role changes, linking)
--     go through the RPCs below or the service-role API after its own
--     authorization; direct PostgREST writes are fenced by RLS +
--     guard triggers so a client cannot link records to a company,
--     forge a membership, or escalate a role.
--
-- APP/API NOTES FOR THE PARENT (DB layer only; no UI in this package):
--   * Client signup: pass user_metadata account_type='client' (or
--     role='client') at auth signup; handle_new_user() then creates
--     role 'client', org_id NULL. Anything else keeps the existing
--     'vendor' default, so contractor signup is unchanged. The
--     current /api/signup hardcodes vendor — it must forward
--     account_type for the client flow. Existing org-less vendor/
--     viewer accounts can convert via claim_client_account() (refuses
--     staff and anyone contractor-linked).
--   * Company create: create_client_company(name, org_id, ...) RPC
--     (atomic company + principal membership + record linking), or
--     direct insert with created_by = principal_profile_id = auth.uid().
--   * Team invites: invite_client_team_member(company, email, role)
--     returns the raw token ONCE for the API to email (hash stored);
--     accept via accept_client_company_invitation(token) after the
--     invitee signs up/logs in with the invited email. Invitations
--     rows carry client_company_id + client_team_role, role='client';
--     org_id may be NULL for client-company invites only.
--   * Linking existing records: link_client_company_records(company)
--     links the principal's own records (profile-id matches only,
--     never bare email matches) and inherits company onto contract
--     children. New child rows inherit client_company_id from their
--     contract/request/quote/invoice automatically (guard trigger).
-- ============================================================================


-- ============================================================================
-- 1. Client signup/login with NO organization
-- ============================================================================
-- handle_new_user(): 0015 body, plus account_type. Only the exact
-- values account_type='client' or role='client' in user_metadata
-- produce a client profile; staff roles in metadata are ignored
-- (never owner/admin/manager/member from self-signup), and the
-- default stays 'vendor' so contractor signup is unchanged.
-- org_id is never set here: a client needs no organization.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_is_client boolean :=
    coalesce(new.raw_user_meta_data->>'account_type', '') = 'client'
    or coalesce(new.raw_user_meta_data->>'role', '') = 'client';
begin
  insert into public.profiles (
    id, email, role, first_name, last_name, full_name, phone, company,
    address_line1, address_line2, city, state, postal_code, country,
    country_code
  ) values (
    new.id,
    lower(new.email),
    case when v_is_client then 'client' else 'vendor' end,
    new.raw_user_meta_data->>'first_name',
    new.raw_user_meta_data->>'last_name',
    nullif(trim(coalesce(new.raw_user_meta_data->>'first_name','') || ' ' ||
                coalesce(new.raw_user_meta_data->>'last_name','')), ''),
    new.raw_user_meta_data->>'phone',
    nullif(btrim(coalesce(new.raw_user_meta_data->>'company', '')), ''),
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

-- Is the caller a genuine client-side login? (Not staff, not platform,
-- not a contractor login — contractor isolation wins dual identity.)
-- Role 'viewer'/NULL counts: pre-0039 org-less signups and claimed
-- records ride on those roles until claim promotes them to 'client'.
create or replace function public.is_client_login()
returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null
     and not public.is_platform_admin()
     and not public.is_contractor_login()
     and coalesce(public.current_role_name(), 'client')
         in ('client', 'viewer')
$$;

revoke all on function public.is_client_login() from public;
grant execute on function public.is_client_login()
  to authenticated, service_role;

comment on function public.is_client_login() is
  'Client system (0039): caller is a client-side login (role client/viewer, org not required), never staff/platform/contractor. Contractor isolation (0035) wins dual identity.';

-- Convert an existing org-less vendor/viewer account to a client
-- account (e.g. signed up before the client flow existed, or claimed
-- records by email). Refuses staff, org-attached profiles, and anyone
-- contractor-linked (roster row or active contractor team seat):
-- those identities are settled and must not silently flip.
create or replace function public.claim_client_account()
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text;
  v_org  uuid;
begin
  if auth.uid() is null then
    raise exception 'sign in required' using errcode = '42501';
  end if;
  select p.role, p.org_id into v_role, v_org
  from public.profiles p where p.id = auth.uid();
  if not found then
    raise exception 'no profile for this account' using errcode = 'P0002';
  end if;
  if v_role = 'client' then
    return 'client';  -- already a client account; idempotent
  end if;
  if coalesce(v_role, 'viewer') not in ('vendor', 'viewer')
     or v_org is not null
     or public.is_platform_admin()
     or exists (select 1 from public.contractors c
                 where c.profile_id = auth.uid())
     or exists (select 1 from public.contractor_team_members m
                 where m.profile_id = auth.uid() and m.status = 'active') then
    raise exception 'this account cannot become a client account'
      using errcode = '42501';
  end if;
  perform set_config('app.client_company_system', 'on', true);
  update public.profiles set role = 'client', updated_at = now()
  where id = auth.uid();
  perform set_config('app.client_company_system', 'off', true);
  return 'client';
end $$;

revoke all on function public.claim_client_account() from public;
grant execute on function public.claim_client_account()
  to authenticated, service_role;

comment on function public.claim_client_account() is
  'Client system (0039): org-less vendor/viewer login converts itself to role client (no org). Refuses staff/org-attached/contractor-linked accounts.';


-- ============================================================================
-- 2. client_companies: the OPTIONAL client company profile
-- ============================================================================
-- Deliberately NO internal-notes / margin / cost columns: the
-- principal can read this row and RLS cannot mask a column, so
-- anything internal about a client company lives in CRM (staff-only),
-- never here. crm_contact_id is a staff-side link only; it is masked
-- from client viewers by the guard-verified select policy shape
-- (clients read the row, so the API must not render crm_contact_id
-- to them — same convention as contract_invoice_schedule.notes).
create table if not exists public.client_companies (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete set null,
  name text not null check (btrim(name) <> ''),
  legal_name text,
  dba text,
  entity_type text check (entity_type is null or entity_type in
    ('individual','company','government','nonprofit','other')),
  industry text,
  website text,
  email text,
  phone text,
  address_line1 text,
  address_line2 text,
  city text,
  state text,
  postal_code text,
  country text,
  -- Billing contact snapshot (prefill for invoices/agreements).
  billing_name text,
  billing_email text,
  billing_address text,
  -- Public government identifiers only. No tax IDs / EINs here.
  uei text,
  cage_code text,
  logo_url text,
  status text not null default 'active'
    check (status in ('active','archived')),
  principal_profile_id uuid references public.profiles(id)
    on delete set null,
  crm_contact_id uuid references public.crm_contacts(id)
    on delete set null,
  created_by uuid references public.profiles(id) on delete set null,
  archived_at timestamptz,
  created_at timestamptz default now() not null,
  updated_at timestamptz default now() not null
);

comment on table public.client_companies is
  'Client system (0039): optional client company profile. org_id = the iVIbeZ org it does business with (staff scoping), not an org the client joins; may be NULL. No internal notes/margins by design (principal can read the row).';

-- One active company per principal login (mirrors one active
-- membership per login below).
create unique index if not exists uq_client_companies_active_principal
  on public.client_companies (principal_profile_id)
  where principal_profile_id is not null and status = 'active';
create index if not exists idx_client_companies_org_status
  on public.client_companies (org_id, status, created_at desc);
create index if not exists idx_client_companies_crm_contact
  on public.client_companies (crm_contact_id)
  where crm_contact_id is not null;
create index if not exists idx_client_companies_created_by
  on public.client_companies (created_by)
  where created_by is not null;

-- ============================================================================
-- 3. client_company_members: scoped team roles
-- ============================================================================
-- The principal ALSO has a membership row (team_role 'principal');
-- client_companies.principal_profile_id is the denormalized pointer.
-- status 'invited' rows are pending invites (profile_id may be null
-- until accept); only 'active' rows grant anything.
create table if not exists public.client_company_members (
  id uuid default gen_random_uuid() not null primary key,
  client_company_id uuid not null
    references public.client_companies(id) on delete cascade,
  org_id uuid references public.organizations(id) on delete set null,
  profile_id uuid references public.profiles(id) on delete set null,
  email text not null check (btrim(email) <> ''),
  display_name text,
  team_role text not null default 'team_member'
    check (team_role in
      ('principal','team_lead','team_member','billing','viewer')),
  status text not null default 'invited'
    check (status in ('invited','active','removed')),
  invited_by uuid references public.profiles(id) on delete set null,
  invitation_id uuid references public.invitations(id)
    on delete set null,
  joined_at timestamptz,
  removed_at timestamptz,
  removed_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz default now() not null,
  updated_at timestamptz default now() not null
);

comment on table public.client_company_members is
  'Client system (0039): scoped client team roles principal/team_lead/team_member/billing/viewer. profiles.role stays client for every member. One active membership per login; only active rows grant access.';

-- One active company per login; one live row per company+email; one
-- active principal per company.
create unique index if not exists uq_client_company_members_active_profile
  on public.client_company_members (profile_id)
  where profile_id is not null and status = 'active';
create unique index if not exists uq_client_company_members_live_email
  on public.client_company_members (client_company_id, lower(email))
  where status in ('invited','active');
create unique index if not exists uq_client_company_members_principal
  on public.client_company_members (client_company_id)
  where team_role = 'principal' and status = 'active';
create index if not exists idx_client_company_members_company
  on public.client_company_members (client_company_id, status);
create index if not exists idx_client_company_members_org
  on public.client_company_members (org_id, status);
create index if not exists idx_client_company_members_email
  on public.client_company_members (lower(email))
  where status in ('invited','active');


-- ============================================================================
-- 4. Helpers (ALL security definer: policies never subquery their own
--    table, so no RLS recursion — the 0036 lesson)
-- ============================================================================

-- The caller's scoped role in a company, or NULL. Principal pointer
-- counts even if the membership row is missing (repair tolerance for
-- a partial create); archived companies grant nothing.
create or replace function public.client_company_role(p_company_id uuid)
returns text
language sql stable security definer set search_path = public as $$
  select case
    when p_company_id is null or auth.uid() is null then null
    when public.is_contractor_login() then null
    else coalesce(
      (select m.team_role
         from public.client_company_members m
         join public.client_companies c on c.id = m.client_company_id
        where m.client_company_id = p_company_id
          and m.profile_id = auth.uid()
          and m.status = 'active'
          and c.status = 'active'
        limit 1),
      (select 'principal'
         from public.client_companies c
        where c.id = p_company_id
          and c.principal_profile_id = auth.uid()
          and c.status = 'active'
        limit 1))
  end
$$;

create or replace function public.is_client_company_member(
  p_company_id uuid,
  p_roles text[] default null)
returns boolean
language sql stable security definer set search_path = public as $$
  select public.client_company_role(p_company_id) is not null
     and (p_roles is null
          or public.client_company_role(p_company_id) = any (p_roles))
$$;

-- Capability matrix from the header, in one place. Unknown capability
-- or non-member = false (fail closed).
create or replace function public.client_can(
  p_company_id uuid,
  p_capability text)
returns boolean
language sql stable security definer set search_path = public as $$
  select case public.client_company_role(p_company_id)
    when 'principal' then p_capability in (
      'view_records','create_request','view_quotes','decide_quotes',
      'view_contracts','approve_contracts','sign_agreements',
      'view_agreements','view_billing','view_documents',
      'upload_documents','view_progress','view_reviews',
      'submit_review','view_referrals','manage_company','manage_team')
    when 'team_lead' then p_capability in (
      'view_records','create_request','view_quotes','decide_quotes',
      'view_contracts','view_agreements','view_billing',
      'view_documents','upload_documents','view_progress',
      'view_reviews','submit_review','view_referrals',
      'manage_company','manage_team')
    when 'team_member' then p_capability in (
      'view_records','create_request','view_quotes','view_contracts',
      'view_documents','upload_documents','view_progress',
      'view_reviews','submit_review')
    when 'billing' then p_capability in (
      'view_records','view_quotes','view_contracts','view_agreements',
      'view_billing','view_documents','upload_documents',
      'view_progress','view_referrals')
    when 'viewer' then p_capability in (
      'view_records','view_contracts','view_documents','view_progress')
    else false
  end
$$;

-- The caller's one active company (membership or principal pointer).
create or replace function public.my_client_company_id()
returns uuid
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select m.client_company_id
       from public.client_company_members m
       join public.client_companies c on c.id = m.client_company_id
      where m.profile_id = auth.uid()
        and m.status = 'active'
        and c.status = 'active'
      limit 1),
    (select c.id from public.client_companies c
      where c.principal_profile_id = auth.uid()
        and c.status = 'active'
      limit 1))
$$;

create or replace function public.my_client_membership()
returns table (client_company_id uuid, team_role text, member_id uuid)
language sql stable security definer set search_path = public as $$
  select m.client_company_id, m.team_role, m.id
  from public.client_company_members m
  join public.client_companies c on c.id = m.client_company_id
  where m.profile_id = auth.uid()
    and m.status = 'active'
    and c.status = 'active'
  union all
  select c.id, 'principal', null
  from public.client_companies c
  where c.principal_profile_id = auth.uid()
    and c.status = 'active'
    and not exists (select 1 from public.client_company_members m2
                     where m2.profile_id = auth.uid()
                       and m2.status = 'active')
  limit 1
$$;

-- Manager scope for a client company: assigned to at least one linked
-- record (manager = assigned only, standing rule). Security definer
-- so the companies/members policies do not recurse into record RLS.
-- NOTE: defined here, but it reads client_company_id columns added in
-- section 5 — SQL function bodies are validated at creation, so the
-- real definition is created there; this placeholder is replaced.
create or replace function public.manager_can_see_client_company(
  p_company_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select false
$$;

revoke all on function public.client_company_role(uuid),
  public.is_client_company_member(uuid, text[]),
  public.client_can(uuid, text),
  public.my_client_company_id(),
  public.my_client_membership(),
  public.manager_can_see_client_company(uuid) from public;
grant execute on function public.client_company_role(uuid),
  public.is_client_company_member(uuid, text[]),
  public.client_can(uuid, text),
  public.my_client_company_id(),
  public.my_client_membership(),
  public.manager_can_see_client_company(uuid)
  to authenticated, service_role;

comment on function public.client_can(uuid, text) is
  'Client system (0039) capability matrix: principal/team_lead/team_member/billing/viewer. Fail-closed for non-members and unknown capabilities.';
comment on function public.my_client_company_id() is
  'Client system (0039): caller''s one active client company, or NULL. No organization required.';


-- ============================================================================
-- 5. Link existing records to a client company
-- ============================================================================
-- client_company_id on every client-facing record where company
-- sharing is sensible. NOT on proposals or inbox_messages (never
-- company-shared, see header), NOT on contract_progress_updates /
-- photos / milestones (they inherit through their contract and stay
-- client_visible-gated), NOT on notifications (personal).
-- contracts also gains client_user_id (the client login) alongside
-- the legacy client_id; the link guard in section 7 keeps the two in
-- sync so old and new code read the same client.
do $$
declare
  t text;
begin
  foreach t in array array[
    'service_requests','client_quotes','contracts','invoices',
    'client_documents','client_agreements','client_review_requests',
    'client_reviews','referrals','referral_partners',
    'client_access_links','crm_contacts']
  loop
    execute format(
      'alter table public.%I add column if not exists client_company_id uuid',
      t);
    if not exists (
      select 1 from pg_constraint
      where conname = t || '_client_company_id_fkey'
        and conrelid = ('public.' || t)::regclass
    ) then
      execute format(
        'alter table public.%I add constraint %I foreign key '
        || '(client_company_id) references public.client_companies(id) '
        || 'on delete set null',
        t, t || '_client_company_id_fkey');
    end if;
    execute format(
      'create index if not exists %I on public.%I (client_company_id) '
      || 'where client_company_id is not null',
      'idx_' || t || '_client_company', t);
  end loop;
end $$;

alter table public.contracts
  add column if not exists client_user_id uuid;
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'contracts_client_user_id_fkey'
      and conrelid = 'public.contracts'::regclass
  ) then
    alter table public.contracts
      add constraint contracts_client_user_id_fkey
      foreign key (client_user_id) references public.profiles(id)
      on delete set null;
  end if;
end $$;
create index if not exists idx_contracts_client_user
  on public.contracts (client_user_id)
  where client_user_id is not null;

comment on column public.contracts.client_user_id is
  'Client system (0039): client login for this contract, kept in sync with legacy client_id by trg_client_company_link_guard.';
comment on column public.contracts.client_company_id is
  'Client system (0039): client company this contract belongs to; its active team sees the contract per scoped role. NULL = personal client only.';

-- Backfill the sync pair once (idempotent; only fills NULLs).
update public.contracts set client_user_id = client_id
 where client_user_id is null and client_id is not null;
update public.contracts set client_id = client_user_id
 where client_id is null and client_user_id is not null;

-- Manager scope, real definition now that link columns exist:
-- assigned to a linked contract/request/quote/invoice/agreement/
-- review/referral of this company. Employee (member) gets nothing.
create or replace function public.manager_can_see_client_company(
  p_company_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_company_id is not null
     and auth.uid() is not null
     and public.current_role_name() = 'manager'
     and (exists (select 1 from public.contracts c
                   where c.client_company_id = p_company_id
                     and c.owner_id = auth.uid())
          or exists (select 1 from public.service_requests r
                      where r.client_company_id = p_company_id
                        and r.assigned_to = auth.uid())
          or exists (select 1 from public.client_quotes q
                      where q.client_company_id = p_company_id
                        and q.assigned_to = auth.uid())
          or exists (select 1 from public.invoices i
                      where i.client_company_id = p_company_id
                        and i.assigned_to = auth.uid())
          or exists (select 1 from public.client_agreements a
                      where a.client_company_id = p_company_id
                        and a.assigned_to = auth.uid())
          or exists (select 1 from public.client_review_requests rr
                      where rr.client_company_id = p_company_id
                        and rr.assigned_to = auth.uid())
          or exists (select 1 from public.referrals rf
                      where rf.client_company_id = p_company_id
                        and rf.assigned_to = auth.uid()))
$$;

revoke all on function public.manager_can_see_client_company(uuid)
  from public;
grant execute on function public.manager_can_see_client_company(uuid)
  to authenticated, service_role;


-- ============================================================================
-- 6. Guards: client_companies + client_company_members
-- ============================================================================

-- Company guard: normalize emails; non-admin client writers
-- (principal/team_lead via RLS) cannot move the company to another
-- org, change the principal, relink CRM, or (team_lead) archive it.
-- Service role / SQL editor (auth.uid() null) and platform/org admins
-- bypass the locks, not the stamps.
create or replace function public.client_companies_guard()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_is_admin boolean;
begin
  new.email := nullif(lower(btrim(coalesce(new.email, ''))), '');
  new.billing_email :=
    nullif(lower(btrim(coalesce(new.billing_email, ''))), '');
  if tg_op = 'INSERT' then
    new.created_at := coalesce(new.created_at, now());
    new.updated_at := coalesce(new.updated_at, now());
    new.created_by := coalesce(new.created_by, auth.uid());
    return new;
  end if;
  new.updated_at := now();
  if new.status = 'archived' and old.status <> 'archived' then
    new.archived_at := coalesce(new.archived_at, now());
  elsif new.status = 'active' then
    new.archived_at := null;
  end if;
  v_is_admin := auth.uid() is null
    or public.is_service_role()
    or public.is_platform_admin()
    or (coalesce(new.org_id, old.org_id) = public.current_org_id()
        and public.is_org_admin());
  if not v_is_admin then
    if new.org_id is distinct from old.org_id
       or new.principal_profile_id is distinct from old.principal_profile_id
       or new.crm_contact_id is distinct from old.crm_contact_id
       or new.created_by is distinct from old.created_by
       or new.created_at is distinct from old.created_at then
      raise exception
        'only an admin can change company org, principal, or CRM link'
        using errcode = '42501';
    end if;
    if new.status is distinct from old.status
       and public.client_company_role(old.id) is distinct from 'principal' then
      raise exception 'only the principal can archive or restore the company'
        using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

revoke all on function public.client_companies_guard() from public;
drop trigger if exists trg_client_companies_guard
  on public.client_companies;
create trigger trg_client_companies_guard
  before insert or update on public.client_companies
  for each row execute function public.client_companies_guard();

-- After a company is created with a principal, make sure the
-- principal membership row exists (any creation path: RPC, direct
-- insert, admin). Skips silently when the profile is not yet
-- client-eligible (e.g. admin pre-created the company for a
-- vendor-role signup); accept/claim + link RPCs repair it later.
create or replace function public.client_companies_principal_membership()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_email text;
  v_role  text;
  v_org   uuid;
begin
  if new.principal_profile_id is null then
    return new;
  end if;
  select p.email, p.role, p.org_id into v_email, v_role, v_org
  from public.profiles p where p.id = new.principal_profile_id;
  if v_email is null
     or coalesce(v_role, 'client') not in ('client', 'viewer')
     or (v_org is not null and v_org is distinct from new.org_id) then
    return new;
  end if;
  insert into public.client_company_members (
    client_company_id, org_id, profile_id, email, team_role, status,
    invited_by, joined_at)
  values (
    new.id, new.org_id, new.principal_profile_id, lower(v_email),
    'principal', 'active', new.created_by, now())
  on conflict do nothing;
  return new;
end $$;

revoke all on function public.client_companies_principal_membership()
  from public;
drop trigger if exists trg_client_companies_principal_membership
  on public.client_companies;
create trigger trg_client_companies_principal_membership
  after insert on public.client_companies
  for each row
  execute function public.client_companies_principal_membership();

-- Member guard, enforced for EVERY writer (service role included):
-- org follows the company, email normalized, an active member's
-- profile must be a client-side login (role client/viewer, org NULL
-- or the company org), never staff and never contractor-linked, and
-- the principal pointer and principal membership must agree.
create or replace function public.client_company_members_guard()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_company_org uuid;
  v_principal   uuid;
  v_status      text;
begin
  select c.org_id, c.principal_profile_id, c.status
    into v_company_org, v_principal, v_status
  from public.client_companies c
  where c.id = new.client_company_id;
  if not found then
    raise exception 'client company not found' using errcode = '23503';
  end if;
  new.org_id := v_company_org;
  new.email := lower(btrim(new.email));
  if tg_op = 'INSERT' then
    new.created_at := coalesce(new.created_at, now());
    new.updated_at := coalesce(new.updated_at, now());
  else
    new.updated_at := now();
    new.created_at := old.created_at;
    if new.client_company_id is distinct from old.client_company_id then
      raise exception 'a membership cannot move to another company'
        using errcode = '42501';
    end if;
  end if;
  if new.status = 'active' then
    new.joined_at := coalesce(new.joined_at, now());
    new.removed_at := null;
    new.removed_by := null;
  elsif new.status = 'removed' then
    new.removed_at := coalesce(new.removed_at, now());
  end if;
  if new.team_role = 'principal' and new.status = 'active'
     and v_principal is not null
     and new.profile_id is distinct from v_principal then
    raise exception
      'principal membership must match the company principal'
      using errcode = '42501';
  end if;
  if new.profile_id is not null and new.status = 'active' then
    if not exists (
      select 1 from public.profiles p
      where p.id = new.profile_id
        and coalesce(p.role, 'client') in ('client', 'viewer')
        and (p.org_id is null or p.org_id = v_company_org)
    ) then
      raise exception
        'client team member profile must be a client account'
        using errcode = '42501';
    end if;
    if exists (select 1 from public.contractors c
                where c.profile_id = new.profile_id)
       or exists (select 1 from public.contractor_team_members m
                   where m.profile_id = new.profile_id
                     and m.status = 'active') then
      raise exception
        'a contractor login cannot be a client team member'
        using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

revoke all on function public.client_company_members_guard() from public;
drop trigger if exists trg_client_company_members_guard
  on public.client_company_members;
create trigger trg_client_company_members_guard
  before insert or update on public.client_company_members
  for each row execute function public.client_company_members_guard();

-- Last-principal protection: an active company always keeps an active
-- principal. Archiving the company first (or deleting it, cascade)
-- is the way out; demoting/removing/deleting the last principal
-- while the company is active is refused for every writer.
create or replace function public.client_company_members_principal_guard()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.team_role = 'principal' and old.status = 'active'
     and (tg_op = 'DELETE'
          or new.team_role <> 'principal'
          or new.status <> 'active')
     and exists (select 1 from public.client_companies c
                  where c.id = old.client_company_id
                    and c.status = 'active')
     and not exists (select 1 from public.client_company_members m
                      where m.client_company_id = old.client_company_id
                        and m.id <> old.id
                        and m.team_role = 'principal'
                        and m.status = 'active') then
    raise exception
      'archive the company before removing its last principal'
      using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end $$;

revoke all on function
  public.client_company_members_principal_guard() from public;
drop trigger if exists trg_client_company_members_principal_guard
  on public.client_company_members;
create trigger trg_client_company_members_principal_guard
  before update or delete on public.client_company_members
  for each row
  execute function public.client_company_members_principal_guard();


-- Keep member org_id in step when an admin moves a company between
-- iVIbeZ orgs (staff scoping only; client access keys on membership).
create or replace function public.client_companies_org_sync()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.org_id is distinct from old.org_id then
    update public.client_company_members
       set org_id = new.org_id
     where client_company_id = new.id
       and org_id is distinct from new.org_id;
  end if;
  return new;
end $$;

revoke all on function public.client_companies_org_sync() from public;
drop trigger if exists trg_client_companies_org_sync
  on public.client_companies;
create trigger trg_client_companies_org_sync
  after update of org_id on public.client_companies
  for each row execute function public.client_companies_org_sync();


-- ============================================================================
-- 7. Link guard on every client_company_id table
-- ============================================================================
-- One generic BEFORE trigger (attached per table below):
--   * Inheritance: a child row with no company inherits it from its
--     contract / service request / quote / invoice, so team visibility
--     follows the parent record instead of silently orphaning.
--   * Org consistency for EVERY writer: a record and its company
--     must belong to the same iVIbeZ org when both are set; a record
--     with no org adopts the company's org.
--   * Link changes are admin/service only: a signed-in non-admin
--     (client, manager, employee, contractor) cannot set, move, or
--     clear client_company_id directly — linking goes through
--     link_client_company_records() or the service-role API. The one
--     exception is a client creating their OWN service request /
--     document for their own company (create_request /
--     upload_documents capability), which is the portal happy path.
--   * contracts only: client_user_id <-> client_id stay in sync.
-- Field access goes through to_jsonb(NEW) so one function serves
-- tables with different FK shapes without plpgsql field errors.
create or replace function public.client_company_link_guard()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_row       jsonb := to_jsonb(new);
  v_old       jsonb := case when tg_op = 'UPDATE'
                            then to_jsonb(old) else '{}'::jsonb end;
  v_company   uuid := nullif(v_row->>'client_company_id', '')::uuid;
  v_old_co    uuid := nullif(v_old->>'client_company_id', '')::uuid;
  v_org       uuid := nullif(v_row->>'org_id', '')::uuid;
  v_co_org    uuid;
  v_parent_co uuid;
  v_is_admin  boolean;
begin
  -- Inheritance from parent record (only fills a NULL link).
  if v_company is null then
    if nullif(v_row->>'contract_id', '') is not null then
      select c.client_company_id into v_parent_co
      from public.contracts c
      where c.id = (v_row->>'contract_id')::uuid;
    end if;
    if v_parent_co is null
       and nullif(v_row->>'service_request_id', '') is not null then
      select r.client_company_id into v_parent_co
      from public.service_requests r
      where r.id = (v_row->>'service_request_id')::uuid;
    end if;
    if v_parent_co is null
       and nullif(v_row->>'quote_id', '') is not null then
      select q.client_company_id into v_parent_co
      from public.client_quotes q
      where q.id = (v_row->>'quote_id')::uuid;
    end if;
    if v_parent_co is null
       and nullif(v_row->>'invoice_id', '') is not null then
      select i.client_company_id into v_parent_co
      from public.invoices i
      where i.id = (v_row->>'invoice_id')::uuid;
    end if;
    v_company := v_parent_co;
  end if;

  -- contracts: keep client_user_id and legacy client_id in sync.
  if tg_table_name = 'contracts' then
    if nullif(v_row->>'client_user_id', '') is null
       and nullif(v_row->>'client_id', '') is not null then
      v_row := jsonb_set(v_row, '{client_user_id}',
                         to_jsonb(v_row->>'client_id'));
    elsif nullif(v_row->>'client_id', '') is null
       and nullif(v_row->>'client_user_id', '') is not null then
      v_row := jsonb_set(v_row, '{client_id}',
                         to_jsonb(v_row->>'client_user_id'));
    elsif nullif(v_row->>'client_id', '') is not null
       and nullif(v_row->>'client_user_id', '') is not null
       and v_row->>'client_id' <> v_row->>'client_user_id' then
      raise exception
        'contracts client_id and client_user_id must be the same client'
        using errcode = '42501';
    end if;
  end if;

  if v_company is not null then
    select c.org_id into v_co_org
    from public.client_companies c where c.id = v_company;
    if not found then
      raise exception 'client company not found' using errcode = '23503';
    end if;
    if v_org is not null and v_co_org is not null
       and v_org <> v_co_org then
      raise exception
        'record organization does not match the client company organization'
        using errcode = '42501';
    end if;
    if v_org is null and v_co_org is not null then
      v_org := v_co_org;
      v_row := jsonb_set(v_row, '{org_id}', to_jsonb(v_co_org::text));
    end if;
  end if;

  -- Who may change the link itself? The GUC branch is the validated
  -- RPC path (section 8): it still requires manage_company on the
  -- target company, so even a leaked GUC cannot link foreign records.
  v_is_admin := auth.uid() is null
    or public.is_service_role()
    or public.is_platform_admin()
    or (coalesce(v_org, nullif(v_old->>'org_id', '')::uuid)
          = public.current_org_id()
        and public.is_org_admin())
    or (coalesce(current_setting('app.client_company_system', true), '')
          = 'on'
        and v_company is not null
        and public.client_can(v_company, 'manage_company'));
  if not v_is_admin
     and v_company is distinct from v_old_co
     and not (tg_op = 'INSERT'
              and tg_table_name in ('service_requests', 'client_documents')
              and v_company is not null
              and public.client_can(v_company,
                    case tg_table_name
                      when 'service_requests' then 'create_request'
                      else 'upload_documents' end)
              and coalesce(nullif(v_row->>'submitted_by', '')::uuid,
                           nullif(v_row->>'client_id', '')::uuid,
                           nullif(v_row->>'created_by', '')::uuid)
                    = auth.uid()) then
    raise exception
      'only an admin can link a record to a client company'
      using errcode = '42501';
  end if;

  v_row := jsonb_set(v_row, '{client_company_id}',
                     coalesce(to_jsonb(v_company::text), 'null'::jsonb));
  -- Generated columns must not round-trip through NEW.
  v_row := v_row - 'balance_due_cents';
  new := jsonb_populate_record(new, v_row);
  return new;
end $$;

revoke all on function public.client_company_link_guard() from public;

do $$
declare
  t text;
begin
  foreach t in array array[
    'service_requests','client_quotes','contracts','invoices',
    'client_documents','client_agreements','client_review_requests',
    'client_reviews','referrals','referral_partners',
    'client_access_links','crm_contacts']
  loop
    execute format(
      'drop trigger if exists trg_client_company_link_guard on public.%I',
      t);
    execute format(
      'create trigger trg_client_company_link_guard '
      || 'before insert or update on public.%I '
      || 'for each row execute function public.client_company_link_guard()',
      t);
  end loop;
end $$;


-- ============================================================================
-- 8. RPCs: create company, link records, team invites
-- ============================================================================
-- The 'app.client_company_system' GUC is set transaction-locally by
-- these SECURITY DEFINER RPCs AFTER they validate the caller, so the
-- guard triggers can tell a validated system action (accept invite,
-- link records) from a direct PostgREST write. PostgREST callers
-- cannot set arbitrary GUCs, so this is not a client-reachable flag.

-- Internal linker (no grants; only definer RPCs below call it).
-- Profile-id matches only — never bare email matches, so a shared
-- inbox cannot pull another person's records into a company.
create or replace function public.client_company_link_records_internal(
  p_company_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_principal uuid;
  v_org       uuid;
  v_counts    jsonb := '{}'::jsonb;
  v_n         integer;
  v_i         integer;
begin
  select c.principal_profile_id, c.org_id into v_principal, v_org
  from public.client_companies c where c.id = p_company_id;
  if not found then
    raise exception 'client company not found' using errcode = 'P0002';
  end if;
  perform set_config('app.client_company_system', 'on', true);

  update public.service_requests set client_company_id = p_company_id
   where client_company_id is null and v_principal is not null
     and (client_id = v_principal or user_id = v_principal)
     and (org_id is null or v_org is null or org_id = v_org);
  get diagnostics v_n = row_count;
  v_counts := v_counts || jsonb_build_object('service_requests', v_n);

  update public.contracts set client_company_id = p_company_id
   where client_company_id is null and v_principal is not null
     and (client_id = v_principal or client_user_id = v_principal)
     and (org_id is null or v_org is null or org_id = v_org);
  get diagnostics v_n = row_count;
  v_counts := v_counts || jsonb_build_object('contracts', v_n);

  update public.client_quotes set client_company_id = p_company_id
   where client_company_id is null and v_principal is not null
     and client_id = v_principal
     and (org_id is null or v_org is null or org_id = v_org);
  get diagnostics v_n = row_count;
  v_counts := v_counts || jsonb_build_object('client_quotes', v_n);

  update public.invoices set client_company_id = p_company_id
   where client_company_id is null and v_principal is not null
     and client_profile_id = v_principal
     and (v_org is null or org_id = v_org);
  get diagnostics v_n = row_count;
  v_counts := v_counts || jsonb_build_object('invoices', v_n);

  update public.client_documents set client_company_id = p_company_id
   where client_company_id is null and v_principal is not null
     and client_id = v_principal
     and (org_id is null or v_org is null or org_id = v_org);
  get diagnostics v_n = row_count;
  v_counts := v_counts || jsonb_build_object('client_documents', v_n);

  update public.client_agreements set client_company_id = p_company_id
   where client_company_id is null and v_principal is not null
     and client_profile_id = v_principal
     and (org_id is null or v_org is null or org_id = v_org);
  get diagnostics v_n = row_count;
  v_counts := v_counts || jsonb_build_object('client_agreements', v_n);

  update public.client_review_requests
     set client_company_id = p_company_id
   where client_company_id is null and v_principal is not null
     and client_profile_id = v_principal
     and (org_id is null or v_org is null or org_id = v_org);
  get diagnostics v_n = row_count;
  v_counts := v_counts
    || jsonb_build_object('client_review_requests', v_n);

  update public.client_reviews set client_company_id = p_company_id
   where client_company_id is null and v_principal is not null
     and client_profile_id = v_principal
     and (org_id is null or v_org is null or org_id = v_org);
  get diagnostics v_n = row_count;
  v_counts := v_counts || jsonb_build_object('client_reviews', v_n);

  update public.referral_partners set client_company_id = p_company_id
   where client_company_id is null and v_principal is not null
     and profile_id = v_principal
     and (org_id is null or v_org is null or org_id = v_org);
  get diagnostics v_n = row_count;
  v_counts := v_counts || jsonb_build_object('referral_partners', v_n);

  update public.referrals r set client_company_id = p_company_id
   where r.client_company_id is null
     and exists (select 1 from public.referral_partners p
                  where p.id = r.partner_id
                    and p.client_company_id = p_company_id)
     and (r.org_id is null or v_org is null or r.org_id = v_org);
  get diagnostics v_n = row_count;
  v_counts := v_counts || jsonb_build_object('referrals', v_n);

  update public.crm_contacts set client_company_id = p_company_id
   where client_company_id is null and v_principal is not null
     and profile_id = v_principal
     and (org_id is null or v_org is null or org_id = v_org);
  get diagnostics v_n = row_count;
  v_counts := v_counts || jsonb_build_object('crm_contacts', v_n);

  update public.client_access_links set client_company_id = p_company_id
   where client_company_id is null and v_principal is not null
     and claimed_by = v_principal
     and (org_id is null or v_org is null or org_id = v_org);
  get diagnostics v_n = row_count;
  v_counts := v_counts
    || jsonb_build_object('client_access_links', v_n);

  -- Inheritance pass: children of now-linked parents follow. Three
  -- rounds cover contract -> invoice -> review-request chains.
  for v_i in 1..3 loop
    update public.client_quotes q set client_company_id = p_company_id
     where q.client_company_id is null
       and (exists (select 1 from public.contracts c
                     where c.id = q.contract_id
                       and c.client_company_id = p_company_id)
            or exists (select 1 from public.service_requests r
                        where r.id = q.service_request_id
                          and r.client_company_id = p_company_id));
    update public.invoices i set client_company_id = p_company_id
     where i.client_company_id is null
       and (exists (select 1 from public.contracts c
                     where c.id = i.contract_id
                       and c.client_company_id = p_company_id)
            or exists (select 1 from public.service_requests r
                        where r.id = i.service_request_id
                          and r.client_company_id = p_company_id));
    update public.client_documents d set client_company_id = p_company_id
     where d.client_company_id is null
       and (exists (select 1 from public.contracts c
                     where c.id = d.contract_id
                       and c.client_company_id = p_company_id)
            or exists (select 1 from public.service_requests r
                        where r.id = d.service_request_id
                          and r.client_company_id = p_company_id)
            or exists (select 1 from public.invoices i
                        where i.id = d.invoice_id
                          and i.client_company_id = p_company_id));
    update public.client_agreements a set client_company_id = p_company_id
     where a.client_company_id is null
       and exists (select 1 from public.contracts c
                    where c.id = a.contract_id
                      and c.client_company_id = p_company_id);
    update public.client_review_requests rr
       set client_company_id = p_company_id
     where rr.client_company_id is null
       and (exists (select 1 from public.contracts c
                     where c.id = rr.contract_id
                       and c.client_company_id = p_company_id)
            or exists (select 1 from public.invoices i
                        where i.id = rr.invoice_id
                          and i.client_company_id = p_company_id));
    update public.client_reviews rv set client_company_id = p_company_id
     where rv.client_company_id is null
       and (exists (select 1 from public.contracts c
                     where c.id = rv.contract_id
                       and c.client_company_id = p_company_id)
            or exists (select 1 from public.invoices i
                        where i.id = rv.invoice_id
                          and i.client_company_id = p_company_id));
    update public.referrals rf set client_company_id = p_company_id
     where rf.client_company_id is null
       and (exists (select 1 from public.contracts c
                     where c.id = rf.contract_id
                       and c.client_company_id = p_company_id)
            or exists (select 1 from public.service_requests r
                        where r.id = rf.service_request_id
                          and r.client_company_id = p_company_id)
            or exists (select 1 from public.client_quotes q
                        where q.id = rf.quote_id
                          and q.client_company_id = p_company_id));
  end loop;

  perform set_config('app.client_company_system', 'off', true);
  return v_counts;
end $$;

revoke all on function
  public.client_company_link_records_internal(uuid) from public;

-- Public linker: principal/team_lead of the company, or admin.
create or replace function public.link_client_company_records(
  p_company_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null and not public.is_service_role() then
    raise exception 'sign in required' using errcode = '42501';
  end if;
  if not (public.is_service_role()
          or public.is_platform_admin()
          or public.client_can(p_company_id, 'manage_company')
          or exists (select 1 from public.client_companies c
                      where c.id = p_company_id
                        and c.org_id = public.current_org_id()
                        and public.is_org_admin())) then
    raise exception 'not permitted to link records for this company'
      using errcode = '42501';
  end if;
  return public.client_company_link_records_internal(p_company_id);
end $$;

revoke all on function public.link_client_company_records(uuid)
  from public;
grant execute on function public.link_client_company_records(uuid)
  to authenticated, service_role;

comment on function public.link_client_company_records(uuid) is
  'Client system (0039): link the principal''s own records (profile-id matches only) + contract children to the company. Returns per-table counts.';


-- Self-service company creation: caller becomes principal. No org
-- required (p_org_id NULL is fine; staff/API can set it later).
-- Promotes an org-less vendor/viewer signup to role 'client';
-- refuses staff and contractor-linked accounts.
create or replace function public.create_client_company(
  p_name text,
  p_org_id uuid default null,
  p_legal_name text default null,
  p_entity_type text default null,
  p_email text default null,
  p_phone text default null,
  p_website text default null,
  p_address_line1 text default null,
  p_city text default null,
  p_state text default null,
  p_postal_code text default null,
  p_country text default null,
  p_billing_email text default null)
returns public.client_companies
language plpgsql security definer set search_path = public as $$
declare
  v_profile public.profiles%rowtype;
  v_company public.client_companies%rowtype;
  v_email   text;
begin
  if auth.uid() is null then
    raise exception 'sign in required' using errcode = '42501';
  end if;
  if p_name is null or btrim(p_name) = '' then
    raise exception 'company name is required' using errcode = '23502';
  end if;
  select * into v_profile from public.profiles where id = auth.uid();
  if not found then
    raise exception 'no profile for this account' using errcode = 'P0002';
  end if;
  if public.is_platform_admin()
     or coalesce(v_profile.role, 'viewer')
        not in ('client', 'viewer', 'vendor')
     or (v_profile.org_id is not null
         and v_profile.org_id is distinct from p_org_id)
     or exists (select 1 from public.contractors c
                 where c.profile_id = auth.uid())
     or exists (select 1 from public.contractor_team_members m
                 where m.profile_id = auth.uid()
                   and m.status = 'active') then
    raise exception 'this account cannot create a client company'
      using errcode = '42501';
  end if;
  if public.my_client_company_id() is not null then
    raise exception 'this account already belongs to a client company'
      using errcode = '23505';
  end if;

  perform set_config('app.client_company_system', 'on', true);
  if coalesce(v_profile.role, 'viewer') <> 'client' then
    update public.profiles set role = 'client', updated_at = now()
    where id = auth.uid();
  end if;

  insert into public.client_companies (
    org_id, name, legal_name, entity_type, email, phone, website,
    address_line1, city, state, postal_code, country, billing_email,
    principal_profile_id, created_by)
  values (
    p_org_id, btrim(p_name), p_legal_name, p_entity_type, p_email,
    p_phone, p_website, p_address_line1, p_city, p_state,
    p_postal_code, p_country, p_billing_email, auth.uid(), auth.uid())
  returning * into v_company;

  -- Principal membership (after-insert trigger usually made it;
  -- this covers a profile with no email on file).
  v_email := coalesce(nullif(lower(btrim(coalesce(v_profile.email, ''))), ''),
                      (select lower(u.email) from auth.users u
                        where u.id = auth.uid()));
  if v_email is not null then
    insert into public.client_company_members (
      client_company_id, org_id, profile_id, email, display_name,
      team_role, status, invited_by, joined_at)
    values (
      v_company.id, v_company.org_id, auth.uid(), v_email,
      v_profile.full_name, 'principal', 'active', auth.uid(), now())
    on conflict do nothing;
  end if;

  perform public.client_company_link_records_internal(v_company.id);
  perform set_config('app.client_company_system', 'off', true);
  select * into v_company from public.client_companies
   where id = v_company.id;
  return v_company;
end $$;

revoke all on function public.create_client_company(
  text, uuid, text, text, text, text, text, text, text, text, text,
  text, text) from public;
grant execute on function public.create_client_company(
  text, uuid, text, text, text, text, text, text, text, text, text,
  text, text) to authenticated, service_role;

comment on function public.create_client_company(
  text, uuid, text, text, text, text, text, text, text, text, text,
  text, text) is
  'Client system (0039): caller creates their client company as principal (no org required), becomes role client, own records link automatically.';

-- Invite a teammate. Returns the raw token ONCE so the API can email
-- the accept link; only its SHA-256 hash is stored (invitations
-- guard). Principal may invite any non-principal role; team_lead may
-- invite team_member/billing/viewer only.
create or replace function public.invite_client_team_member(
  p_company_id uuid,
  p_email text,
  p_team_role text default 'team_member',
  p_display_name text default null)
returns table (invitation_id uuid, member_id uuid, token text,
               expires_at timestamptz)
language plpgsql security definer set search_path = public as $$
declare
  v_company public.client_companies%rowtype;
  v_email   text := lower(btrim(coalesce(p_email, '')));
  v_token   text := replace(gen_random_uuid()::text, '-', '')
                    || replace(gen_random_uuid()::text, '-', '');
  v_invite  uuid;
  v_member  uuid;
  v_expires timestamptz := now() + interval '7 days';
begin
  if auth.uid() is null then
    raise exception 'sign in required' using errcode = '42501';
  end if;
  if not public.client_can(p_company_id, 'manage_team') then
    raise exception 'not permitted to invite team members'
      using errcode = '42501';
  end if;
  if p_team_role not in ('team_lead','team_member','billing','viewer') then
    raise exception 'invalid client team role' using errcode = '22023';
  end if;
  if public.client_company_role(p_company_id) = 'team_lead'
     and p_team_role = 'team_lead' then
    raise exception 'only the principal can invite a team lead'
      using errcode = '42501';
  end if;
  if v_email = '' or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'a valid email is required' using errcode = '22023';
  end if;
  select * into v_company from public.client_companies
   where id = p_company_id and status = 'active';
  if not found then
    raise exception 'client company not found' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.client_company_members m
              where m.client_company_id = p_company_id
                and lower(m.email) = v_email
                and m.status = 'active') then
    raise exception 'this email is already an active team member'
      using errcode = '23505';
  end if;
  -- A staff or contractor account cannot be invited into a client
  -- team (isolation); they would be refused again at accept. A plain
  -- vendor-role signup with no contractor link is fine: that is the
  -- default signup state and accept converts it to client.
  if exists (select 1 from public.profiles p
              where lower(coalesce(p.email, '')) = v_email
                and (coalesce(p.role, 'client') in
                       ('owner','admin','manager','member')
                     or exists (select 1 from public.contractors c
                                 where c.profile_id = p.id)
                     or exists (select 1
                                  from public.contractor_team_members m
                                 where m.profile_id = p.id
                                   and m.status = 'active'))) then
    raise exception
      'this email belongs to a staff or contractor account'
      using errcode = '42501';
  end if;

  perform set_config('app.client_company_system', 'on', true);
  insert into public.invitations (
    email, org_id, role, invited_by, expires_at, token,
    invitee_name, client_company_id, client_team_role)
  values (
    v_email, v_company.org_id, 'client', auth.uid(), v_expires,
    v_token, p_display_name, p_company_id, p_team_role)
  returning id into v_invite;

  select m.id into v_member
  from public.client_company_members m
  where m.client_company_id = p_company_id
    and lower(m.email) = v_email
    and m.status = 'invited'
  limit 1;
  if v_member is null then
    insert into public.client_company_members (
      client_company_id, org_id, email, display_name, team_role,
      status, invited_by, invitation_id)
    values (
      p_company_id, v_company.org_id, v_email, p_display_name,
      p_team_role, 'invited', auth.uid(), v_invite)
    returning id into v_member;
  else
    update public.client_company_members
       set team_role = p_team_role,
           display_name = coalesce(p_display_name, display_name),
           invited_by = auth.uid(),
           invitation_id = v_invite
     where id = v_member;
  end if;
  perform set_config('app.client_company_system', 'off', true);

  return query select v_invite, v_member, v_token, v_expires;
end $$;

revoke all on function
  public.invite_client_team_member(uuid, text, text, text) from public;
grant execute on function
  public.invite_client_team_member(uuid, text, text, text)
  to authenticated, service_role;

comment on function
  public.invite_client_team_member(uuid, text, text, text) is
  'Client system (0039): principal/team_lead invites a teammate; raw token returned once for the API email, hash stored.';

-- Accept a team invite after signup/login with the invited email.
-- Token (signed link) or invitation id (signed-in invitee) — email
-- must match either way, so a forwarded link cannot be claimed by a
-- different account.
create or replace function public.accept_client_company_invitation(
  p_token text default null,
  p_invitation_id uuid default null)
returns public.client_company_members
language plpgsql security definer set search_path = public as $$
declare
  v_invite  public.invitations%rowtype;
  v_profile public.profiles%rowtype;
  v_member  public.client_company_members%rowtype;
  v_email   text;
begin
  if auth.uid() is null then
    raise exception 'sign in required' using errcode = '42501';
  end if;
  if p_token is null and p_invitation_id is null then
    raise exception 'invitation token or id is required'
      using errcode = '22023';
  end if;
  select * into v_profile from public.profiles where id = auth.uid();
  if not found then
    raise exception 'no profile for this account' using errcode = 'P0002';
  end if;
  v_email := coalesce(
    nullif(lower(btrim(coalesce(v_profile.email, ''))), ''),
    (select lower(u.email) from auth.users u where u.id = auth.uid()));

  select * into v_invite from public.invitations i
  where i.client_company_id is not null
    and i.accepted_at is null
    and i.revoked_at is null
    and i.expires_at > now()
    and ((p_token is not null
          and i.token_hash = encode(
                sha256(convert_to(p_token, 'UTF8')), 'hex'))
         or (p_invitation_id is not null and i.id = p_invitation_id))
  limit 1;
  if not found then
    raise exception 'invitation is invalid or expired'
      using errcode = 'P0002';
  end if;
  if lower(v_invite.email) is distinct from v_email then
    raise exception 'this invitation was sent to a different email'
      using errcode = '42501';
  end if;
  if public.is_platform_admin()
     or coalesce(v_profile.role, 'viewer')
        not in ('client', 'viewer', 'vendor')
     or exists (select 1 from public.contractors c
                 where c.profile_id = auth.uid())
     or exists (select 1 from public.contractor_team_members m
                 where m.profile_id = auth.uid()
                   and m.status = 'active') then
    raise exception 'this account cannot join a client team'
      using errcode = '42501';
  end if;
  if public.my_client_company_id() is not null
     and public.my_client_company_id()
         is distinct from v_invite.client_company_id then
    raise exception 'this account already belongs to a client company'
      using errcode = '23505';
  end if;

  perform set_config('app.client_company_system', 'on', true);
  if coalesce(v_profile.role, 'viewer') <> 'client' then
    update public.profiles set role = 'client', updated_at = now()
    where id = auth.uid();
  end if;

  select * into v_member from public.client_company_members m
  where m.client_company_id = v_invite.client_company_id
    and (m.invitation_id = v_invite.id
         or lower(m.email) = v_email)
    and m.status in ('invited', 'active')
  order by case when m.status = 'active' then 0 else 1 end
  limit 1;
  if found then
    update public.client_company_members
       set profile_id = auth.uid(),
           status = 'active',
           team_role = case when status = 'active' then team_role
                            else v_invite.client_team_role end,
           invitation_id = v_invite.id,
           joined_at = coalesce(joined_at, now())
     where id = v_member.id
    returning * into v_member;
  else
    insert into public.client_company_members (
      client_company_id, org_id, profile_id, email, display_name,
      team_role, status, invited_by, invitation_id, joined_at)
    values (
      v_invite.client_company_id, v_invite.org_id, auth.uid(), v_email,
      v_invite.invitee_name, v_invite.client_team_role, 'active',
      v_invite.invited_by, v_invite.id, now())
    returning * into v_member;
  end if;

  update public.invitations set accepted_at = now()
  where id = v_invite.id;
  perform set_config('app.client_company_system', 'off', true);
  return v_member;
end $$;

revoke all on function
  public.accept_client_company_invitation(text, uuid) from public;
grant execute on function
  public.accept_client_company_invitation(text, uuid)
  to authenticated, service_role;

comment on function
  public.accept_client_company_invitation(text, uuid) is
  'Client system (0039): signed-in invitee (email must match) joins the client company with the invited scoped role; profile becomes role client, no org required.';

-- Remove a teammate (or revoke a pending invite row). Principal is
-- protected; team_lead cannot remove a team_lead.
create or replace function public.remove_client_team_member(
  p_member_id uuid)
returns public.client_company_members
language plpgsql security definer set search_path = public as $$
declare
  v_member public.client_company_members%rowtype;
begin
  select * into v_member from public.client_company_members
   where id = p_member_id;
  if not found then
    raise exception 'team member not found' using errcode = 'P0002';
  end if;
  if not public.client_can(v_member.client_company_id, 'manage_team') then
    raise exception 'not permitted to manage this team'
      using errcode = '42501';
  end if;
  if v_member.team_role = 'principal' then
    raise exception 'the principal cannot be removed'
      using errcode = '42501';
  end if;
  if public.client_company_role(v_member.client_company_id) = 'team_lead'
     and v_member.team_role = 'team_lead' then
    raise exception 'only the principal can remove a team lead'
      using errcode = '42501';
  end if;
  perform set_config('app.client_company_system', 'on', true);
  update public.client_company_members
     set status = 'removed', removed_at = now(),
         removed_by = auth.uid()
   where id = p_member_id
  returning * into v_member;
  if v_member.invitation_id is not null then
    update public.invitations set revoked_at = now()
     where id = v_member.invitation_id
       and accepted_at is null and revoked_at is null;
  end if;
  perform set_config('app.client_company_system', 'off', true);
  return v_member;
end $$;

revoke all on function public.remove_client_team_member(uuid)
  from public;
grant execute on function public.remove_client_team_member(uuid)
  to authenticated, service_role;

-- Change a teammate's scoped role. Principal role is never granted
-- or removed here (principal transfer is an admin action).
create or replace function public.set_client_team_member_role(
  p_member_id uuid,
  p_team_role text)
returns public.client_company_members
language plpgsql security definer set search_path = public as $$
declare
  v_member public.client_company_members%rowtype;
begin
  if p_team_role not in ('team_lead','team_member','billing','viewer') then
    raise exception 'invalid client team role' using errcode = '22023';
  end if;
  select * into v_member from public.client_company_members
   where id = p_member_id;
  if not found then
    raise exception 'team member not found' using errcode = 'P0002';
  end if;
  if not public.client_can(v_member.client_company_id, 'manage_team') then
    raise exception 'not permitted to manage this team'
      using errcode = '42501';
  end if;
  if v_member.team_role = 'principal' then
    raise exception 'the principal role cannot be changed here'
      using errcode = '42501';
  end if;
  if public.client_company_role(v_member.client_company_id) = 'team_lead'
     and (v_member.team_role = 'team_lead' or p_team_role = 'team_lead') then
    raise exception 'only the principal can manage team leads'
      using errcode = '42501';
  end if;
  perform set_config('app.client_company_system', 'on', true);
  update public.client_company_members
     set team_role = p_team_role
   where id = p_member_id
  returning * into v_member;
  perform set_config('app.client_company_system', 'off', true);
  return v_member;
end $$;

revoke all on function public.set_client_team_member_role(uuid, text)
  from public;
grant execute on function public.set_client_team_member_role(uuid, text)
  to authenticated, service_role;


-- ============================================================================
-- 9. Invitations: client team invites
-- ============================================================================
-- Same table/pattern as contractor team invites (0035): role is
-- always 'client', the scoped role rides in client_team_role, and
-- org_id is the company's iVIbeZ org — which may be NULL, so the
-- NOT NULL on invitations.org_id is relaxed for client-company
-- invites ONLY (check constraint below; every other invite shape
-- still requires an org).
alter table public.invitations
  add column if not exists client_company_id uuid
    references public.client_companies(id) on delete cascade,
  add column if not exists client_team_role text;

alter table public.invitations alter column org_id drop not null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'invitations_client_team_role_check'
      and conrelid = 'public.invitations'::regclass
  ) then
    alter table public.invitations
      add constraint invitations_client_team_role_check
      check (client_team_role is null
             or client_team_role in
               ('team_lead','team_member','billing','viewer'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'invitations_client_team_shape_check'
      and conrelid = 'public.invitations'::regclass
  ) then
    -- Client team role only on client invites; client invites are
    -- role 'client' and never contractor invites.
    alter table public.invitations
      add constraint invitations_client_team_shape_check
      check ((client_company_id is null and client_team_role is null)
             or (client_company_id is not null
                 and client_team_role in
                   ('team_lead','team_member','billing','viewer')
                 and role = 'client'
                 and contractor_id is null));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'invitations_org_required_check'
      and conrelid = 'public.invitations'::regclass
  ) then
    alter table public.invitations
      add constraint invitations_org_required_check
      check (org_id is not null or client_company_id is not null);
  end if;
end $$;

comment on column public.invitations.client_company_id is
  'Client system (0039): client company being joined. Null = ordinary org/contractor invitation. On accept a client_company_members row activates; no org membership is created.';
comment on column public.invitations.client_team_role is
  'Client system (0039): scoped team role for client team invites. Profile role is always client; principal is never invitable.';

create index if not exists idx_invitations_client_company
  on public.invitations (client_company_id, created_at desc)
  where client_company_id is not null;

-- invitations_role_guard(): 0035 body + client-team block. Shape is
-- enforced for EVERY writer (service role included); direct signed-in
-- writes by a principal/team_lead managing their own team are allowed
-- (RLS policies in section 10 scope them to their company), and the
-- validated accept RPC passes via the system GUC.
create or replace function public.invitations_role_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_contractor_org uuid;
  v_principal uuid;
  v_company_org uuid;
  v_system boolean :=
    coalesce(current_setting('app.client_company_system', true), '')
      = 'on';
begin
  -- Expiry is mandatory. Fill a missing one (7 days) instead of failing
  -- legacy inserts; refuse an already-expired pending invite.
  if new.expires_at is null then
    new.expires_at := now() + interval '7 days';
  end if;
  if new.accepted_at is null and new.revoked_at is null
     and new.expires_at <= now()
     and (tg_op = 'INSERT'
          or new.expires_at is distinct from old.expires_at) then
    raise exception 'invitation expires_at must be in the future'
      using errcode = '22007';
  end if;

  -- 'owner' is never invitable, by anyone (platform/service included).
  if new.role = 'owner'
     and (tg_op = 'INSERT' or old.role is distinct from 'owner') then
    raise exception 'owner role cannot be granted by invitation'
      using errcode = '42501';
  end if;

  -- 0035 contractor team invite shape (unchanged).
  if new.contractor_id is not null then
    if new.role is distinct from 'vendor' then
      raise exception 'contractor team invitations can only grant the vendor role'
        using errcode = '42501';
    end if;
    if new.contractor_team_role is null
       or new.contractor_team_role not in ('team_member','team_lead') then
      raise exception 'contractor team invitations require team_role team_member or team_lead'
        using errcode = '42501';
    end if;
    select c.org_id, c.profile_id into v_contractor_org, v_principal
    from public.contractors c
    where c.id = new.contractor_id;
    if v_contractor_org is null then
      raise exception 'contractor team invitation: contractor has no organization'
        using errcode = '23503';
    end if;
    if new.org_id is distinct from v_contractor_org then
      raise exception 'contractor team invitation org_id must match the contractor organization'
        using errcode = '42501';
    end if;
    if tg_op = 'INSERT' or new.contractor_id is distinct from old.contractor_id
       or new.invited_by is distinct from old.invited_by then
      if new.invited_by is distinct from v_principal
         and not exists (
           select 1 from public.profiles p
           where p.id = new.invited_by
             and p.org_id = new.org_id
             and p.role in ('owner','admin'))
         and not exists (
           select 1 from public.platform_admins pa where pa.user_id = new.invited_by)
         and not exists (
           select 1 from public.app_admins aa where aa.user_id = new.invited_by)
         and not exists (
           select 1 from public.admin_users au where au.user_id = new.invited_by) then
        raise exception 'contractor team invitations must be sent by the contractor principal or an organization admin'
          using errcode = '42501';
      end if;
    end if;
  elsif new.contractor_team_role is not null then
    raise exception 'contractor_team_role requires contractor_id'
      using errcode = '42501';
  end if;

  -- 0039 client team invite shape, enforced for EVERY writer:
  -- client-only role, scoped-role allowlist (never principal), org
  -- follows the company, inviter is a principal/team_lead of that
  -- company or an org/platform admin inviting on its behalf.
  if new.client_company_id is not null then
    if new.role is distinct from 'client' then
      raise exception 'client team invitations can only grant the client role'
        using errcode = '42501';
    end if;
    if new.client_team_role is null
       or new.client_team_role not in
            ('team_lead','team_member','billing','viewer') then
      raise exception 'client team invitations require a scoped team role'
        using errcode = '42501';
    end if;
    select c.org_id into v_company_org
    from public.client_companies c
    where c.id = new.client_company_id;
    if not found then
      raise exception 'client team invitation: company not found'
        using errcode = '23503';
    end if;
    if new.org_id is distinct from v_company_org then
      raise exception 'client team invitation org_id must match the client company organization'
        using errcode = '42501';
    end if;
    if tg_op = 'INSERT'
       or new.client_company_id is distinct from old.client_company_id
       or new.invited_by is distinct from old.invited_by then
      if not exists (
           select 1 from public.client_company_members m
           where m.client_company_id = new.client_company_id
             and m.profile_id = new.invited_by
             and m.status = 'active'
             and m.team_role in ('principal','team_lead'))
         and not exists (
           select 1 from public.client_companies c2
           where c2.id = new.client_company_id
             and c2.principal_profile_id = new.invited_by)
         and not exists (
           select 1 from public.profiles p
           where p.id = new.invited_by
             and p.org_id = new.org_id
             and p.role in ('owner','admin'))
         and not exists (
           select 1 from public.platform_admins pa where pa.user_id = new.invited_by)
         and not exists (
           select 1 from public.app_admins aa where aa.user_id = new.invited_by)
         and not exists (
           select 1 from public.admin_users au where au.user_id = new.invited_by) then
        raise exception 'client team invitations must be sent by the company principal/team lead or an organization admin'
          using errcode = '42501';
      end if;
    end if;
  elsif new.client_team_role is not null then
    raise exception 'client_team_role requires client_company_id'
      using errcode = '42501';
  end if;

  -- Token hygiene: hash any plaintext token in the same write and null
  -- it; burn both columns once the invite is accepted or revoked.
  if new.token is not null
     and (tg_op = 'INSERT' or new.token is distinct from old.token) then
    new.token_hash := encode(sha256(convert_to(new.token, 'UTF8')), 'hex');
    new.token := null;
  end if;
  if new.accepted_at is not null or new.revoked_at is not null then
    new.token := null;
    new.token_hash := null;
  elsif tg_op = 'INSERT' and new.token is null and new.token_hash is null then
    raise exception 'invitation token required'
      using errcode = '23502';
  end if;

  -- Authorization for direct signed-in writes. Service role / SQL
  -- editor (auth.uid() null), platform admin, the validated client
  -- RPCs (system GUC), and a principal/team_lead managing their own
  -- company's invites bypass the org-admin rule; everyone else keeps
  -- the 0035 rule exactly.
  if auth.uid() is not null
     and not public.is_service_role()
     and not public.is_platform_admin()
     and not v_system
     and not (new.client_company_id is not null
              and public.client_can(new.client_company_id, 'manage_team')
              and (tg_op = 'INSERT'
                   and new.invited_by = auth.uid()
                   or tg_op = 'UPDATE'
                   and new.invited_by is not distinct from old.invited_by
                   and new.client_company_id
                       is not distinct from old.client_company_id)) then
    if not public.is_org_admin()
       or new.org_id is distinct from public.current_org_id()
       or (tg_op = 'UPDATE'
           and old.org_id is distinct from public.current_org_id()) then
      raise exception
        'Only the organization owner or an admin can manage invitations'
        using errcode = '42501';
    end if;
    if tg_op = 'INSERT' and new.invited_by is distinct from auth.uid() then
      raise exception 'invited_by must be the inviting user'
        using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' and new.invited_by is distinct from old.invited_by then
      raise exception 'invited_by cannot be changed'
        using errcode = '42501';
    end if;
    if new.role = 'admin'
       and public.current_role_name() is distinct from 'owner'
       and (tg_op = 'INSERT' or old.role is distinct from 'admin') then
      raise exception 'Only an owner can invite an admin'
        using errcode = '42501';
    end if;
  end if;

  return new;
end $$;

drop trigger if exists trg_invitations_role_guard on public.invitations;
create trigger trg_invitations_role_guard
  before insert or update on public.invitations
  for each row execute function public.invitations_role_guard();

-- Profile privilege guard: 0030 body + one narrow exemption — the
-- validated client RPCs (system GUC) may flip vendor/viewer -> client
-- without changing org. Every other rule is byte-for-byte 0030.
create or replace function public.prevent_profile_privilege_escalation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  caller_role text    := public.current_role_name();
  caller_org  uuid    := public.current_org_id();
  caller_rank integer := public.profile_role_rank(caller_role);
  old_rank    integer := public.profile_role_rank(old.role);
  new_rank    integer := public.profile_role_rank(new.role);
  auth_email  text;
begin
  if auth.uid() is null or public.is_platform_admin() then
    return new; -- service role / SQL editor / platform admin
  end if;

  -- 0039: validated client-system RPC (accept invite / create
  -- company) converting the caller's own account to client.
  if coalesce(current_setting('app.client_company_system', true), '')
       = 'on'
     and auth.uid() = old.id
     and new.role = 'client'
     and coalesce(old.role, 'viewer') in ('vendor', 'viewer', 'client')
     and new.org_id is not distinct from old.org_id then
    return new;
  end if;

  -- Email is an identity key (claim-by-email, invitee/applicant
  -- email-match policies): a non-platform caller may only set it to
  -- their verified auth email.
  if new.email is distinct from old.email then
    select u.email into auth_email from auth.users u where u.id = new.id;
    if auth_email is null
       or lower(coalesce(new.email, '')) <> lower(auth_email) then
      raise exception 'profile email must match the account email'
        using errcode = '42501';
    end if;
  end if;

  if new.role is not distinct from old.role
     and new.org_id is not distinct from old.org_id then
    return new; -- not a privilege change
  end if;

  if auth.uid() = old.id and old.org_id is null then
    -- Low-role self change ONLY while staying org-less. Attaching to
    -- an org (any role, incl. member/client/vendor) goes through
    -- invitation acceptance or membership approval (service role).
    if new.org_id is null
       and coalesce(new.role, 'viewer') in ('client','viewer','vendor') then
      return new;
    end if;
    if new.role = 'owner'
       and exists (select 1 from public.organizations o
                   where o.id = new.org_id and o.created_by = auth.uid()) then
      return new;
    end if;
  end if;

  if auth.uid() = old.id then
    raise exception 'profile role/org change not permitted'
      using errcode = '42501';
  end if;

  if caller_rank < 60 or caller_org is null then
    raise exception 'profile role/org change not permitted'
      using errcode = '42501';
  end if;

  if old_rank >= caller_rank or new_rank >= caller_rank then
    raise exception 'profile role/org change not permitted'
      using errcode = '42501';
  end if;

  if new.org_id is not null then
    if new.org_id is distinct from caller_org
       or (old.org_id is not null and old.org_id is distinct from caller_org) then
      raise exception 'profile role/org change not permitted'
        using errcode = '42501';
    end if;
  else
    if old.org_id is distinct from caller_org or new_rank > 20 then
      raise exception 'profile role/org change not permitted'
        using errcode = '42501';
    end if;
  end if;

  return new;
end $$;


-- ============================================================================
-- 10. RLS: client_companies, client_company_members, invitations,
--     organizations discovery
-- ============================================================================
alter table public.client_companies enable row level security;
alter table public.client_company_members enable row level security;
revoke all on public.client_companies from anon, public;
revoke all on public.client_company_members from anon, public;
grant select, insert, update, delete on public.client_companies
  to authenticated;
grant select, insert, update, delete on public.client_company_members
  to authenticated;
grant all on public.client_companies to service_role;
grant all on public.client_company_members to service_role;

-- Companies: platform all; org owner/admin own org; manager only a
-- company they have an assigned record for; active team members
-- their own company; principal even when archived (to restore it).
-- Employee/other clients/contractors: nothing.
drop policy if exists client_companies_select on public.client_companies;
create policy client_companies_select on public.client_companies
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or public.manager_can_see_client_company(id)
         or public.client_company_role(id) is not null
         or principal_profile_id = auth.uid());

drop policy if exists client_companies_insert on public.client_companies;
create policy client_companies_insert on public.client_companies
  for insert to authenticated
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id()
                  and public.is_org_admin())
              or (public.is_client_login()
                  and principal_profile_id = auth.uid()
                  and created_by = auth.uid()
                  and public.my_client_company_id() is null));

drop policy if exists client_companies_update on public.client_companies;
create policy client_companies_update on public.client_companies
  for update to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or public.client_can(id, 'manage_company')
         or principal_profile_id = auth.uid())
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id()
                  and public.is_org_admin())
              or public.client_can(id, 'manage_company')
              or principal_profile_id = auth.uid());

drop policy if exists client_companies_delete on public.client_companies;
create policy client_companies_delete on public.client_companies
  for delete to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()));

-- Members/roster: platform; org owner/admin; manager with an
-- assigned record for the company; principal/team_lead (manage_team)
-- see the roster; every member sees their own row. Other roles do
-- not enumerate teammates' emails. Direct writes admin-only: team
-- changes go through the RPCs (or service-role API).
drop policy if exists client_company_members_select
  on public.client_company_members;
create policy client_company_members_select
  on public.client_company_members
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or public.manager_can_see_client_company(client_company_id)
         or public.client_can(client_company_id, 'manage_team')
         or profile_id = auth.uid());

drop policy if exists client_company_members_insert
  on public.client_company_members;
create policy client_company_members_insert
  on public.client_company_members
  for insert to authenticated
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id()
                  and public.is_org_admin()));

drop policy if exists client_company_members_update
  on public.client_company_members;
create policy client_company_members_update
  on public.client_company_members
  for update to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()))
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id()
                  and public.is_org_admin()));

drop policy if exists client_company_members_delete
  on public.client_company_members;
create policy client_company_members_delete
  on public.client_company_members
  for delete to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()));

-- Client team invites: principal/team_lead read + create + revoke/
-- resend their own company's invites directly; the guard trigger
-- fences shape/inviter. Invitee own-email select already exists
-- (invitations_select_invitee); org admin/platform unchanged.
drop policy if exists invitations_select_client_team
  on public.invitations;
create policy invitations_select_client_team on public.invitations
  for select to authenticated
  using (client_company_id is not null
         and public.client_can(client_company_id, 'manage_team'));

drop policy if exists invitations_insert_client_team
  on public.invitations;
create policy invitations_insert_client_team on public.invitations
  for insert to authenticated
  with check (client_company_id is not null
              and role = 'client'
              and invited_by = auth.uid()
              and public.client_can(client_company_id, 'manage_team'));

drop policy if exists invitations_update_client_team
  on public.invitations;
create policy invitations_update_client_team on public.invitations
  for update to authenticated
  using (client_company_id is not null
         and public.client_can(client_company_id, 'manage_team'))
  with check (client_company_id is not null
              and role = 'client'
              and public.client_can(client_company_id, 'manage_team'));

-- Organizations discovery: an org-less login may list orgs only
-- while onboarding (0035 rule, contractor excluded). A client who
-- already belongs to a company sees that company's iVIbeZ org and
-- no longer enumerates every organization.
drop policy if exists hardening_organizations_select
  on public.organizations;
create policy hardening_organizations_select on public.organizations
  for select to authenticated
  using (public.is_platform_admin()
         or id = public.current_org_id()
         or id = (select c.org_id from public.client_companies c
                   where c.id = public.my_client_company_id())
         or (public.current_org_id() is null
             and not public.is_contractor_login()
             and public.my_client_company_id() is null));


-- ============================================================================
-- 11. Central helpers: company-aware client access
-- ============================================================================
-- Extending these four helpers is what carries company access into
-- contract progress/photos/milestones/kickoff/compliance/completion
-- documents/activity/storage (all keyed on is_contract_client /
-- can_access_contract / can_view_contract_progress_update) without
-- touching each policy. Contractor exclusion is preserved in every
-- client branch. API routes must still check client_can() for
-- WRITES (approve/sign/decide): these helpers answer "may see".

-- The contract's client: personal login (client_id or the new
-- client_user_id) or any active team member of its client company.
-- Progress/milestone/kickoff/compliance policies additionally
-- require client_visible, so internal contractor progress reports
-- stay hidden from every client role.
create or replace function public.is_contract_client(p_contract_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_contract_id is not null and auth.uid() is not null
     and not public.is_contractor_login()
     and exists (
       select 1 from public.contracts c
       where c.id = p_contract_id
         and (c.client_id = auth.uid()
              or c.client_user_id = auth.uid()
              or public.client_can(c.client_company_id,
                                   'view_contracts')))
$$;

-- Billing-capable client for a contract: personal client, or
-- principal/team_lead/billing of its company. Gates the invoice
-- schedule and approved scope-change price_impact (client price,
-- but still money — team_member/viewer do not see it).
create or replace function public.client_can_view_contract_billing(
  p_contract_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_contract_id is not null and auth.uid() is not null
     and not public.is_contractor_login()
     and exists (
       select 1 from public.contracts c
       where c.id = p_contract_id
         and (c.client_id = auth.uid()
              or c.client_user_id = auth.uid()
              or public.client_can(c.client_company_id,
                                   'view_billing')))
$$;

create or replace function public.can_access_contract(p_contract_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_contract_id is not null and exists (
    select 1 from public.contracts c
    where c.id = p_contract_id
      and (public.is_platform_admin()
           or (c.org_id = public.current_org_id() and public.is_org_admin())
           or (c.org_id = public.current_org_id()
               and public.current_role_name() in ('manager','member')
               and c.owner_id = auth.uid())
           or c.vendor_id = auth.uid()
           or ((c.client_id = auth.uid()
                or c.client_user_id = auth.uid()
                or public.client_can(c.client_company_id,
                                     'view_contracts'))
               and not public.is_contractor_login())
           or public.is_contract_contractor(c.id)))
$$;

-- Invoice access: personal client unchanged; company access is
-- billing-capable roles only and never for draft/void invoices
-- (line items/payments follow this helper, so they inherit both).
create or replace function public.can_access_invoice(p_invoice_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_invoice_id is not null and exists (
    select 1 from public.invoices i
    where i.id = p_invoice_id
      and (public.is_platform_admin()
           or (i.org_id = public.current_org_id() and public.is_org_admin())
           or (i.org_id = public.current_org_id()
               and public.current_role_name() = 'manager'
               and i.assigned_to = auth.uid())
           or (i.client_profile_id = auth.uid()
               and not public.is_contractor_login())
           or (i.status in ('sent','viewed','partially_paid','paid',
                            'overdue','uncollectible')
               and public.client_can(i.client_company_id,
                                     'view_billing'))))
$$;

create or replace function public.can_access_service_request(
  p_request_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_request_id is not null and exists (
    select 1 from public.service_requests r
    where r.id = p_request_id
      and (public.is_platform_admin()
           or (r.org_id = public.current_org_id() and public.is_org_admin())
           or (r.org_id = public.current_org_id()
               and public.current_role_name() in ('manager','member')
               and r.assigned_to = auth.uid())
           or public.client_can(r.client_company_id, 'view_records')
           or (not public.is_contractor_login()
               and coalesce(public.current_role_name(), 'client')
                   not in ('member','vendor','contractor','manager','auditor')
               and (r.submitted_by = auth.uid()
                    or r.user_id = auth.uid()
                    or r.client_id = auth.uid()))))
$$;

revoke all on function public.is_contract_client(uuid),
  public.client_can_view_contract_billing(uuid),
  public.can_access_contract(uuid),
  public.can_access_invoice(uuid),
  public.can_access_service_request(uuid) from public;
grant execute on function public.is_contract_client(uuid),
  public.client_can_view_contract_billing(uuid),
  public.can_access_contract(uuid),
  public.can_access_invoice(uuid),
  public.can_access_service_request(uuid)
  to authenticated, service_role;

comment on function public.is_contract_client(uuid) is
  'Client system (0039): personal client login or active client-company team member (any scoped role); contractor logins never. Client-visible gating lives in the progress/milestone policies.';
comment on function public.client_can_view_contract_billing(uuid) is
  'Client system (0039): personal client or principal/team_lead/billing of the contract''s client company. Gates invoice schedule + scope price_impact.';


-- ============================================================================
-- 12. Record policies: company-scoped reads (additive) + masked views
-- ============================================================================
-- Additive permissive policies: existing staff/personal branches are
-- untouched; each policy below adds ONLY the company branch with its
-- capability + status/visibility gate. Views are replaced where
-- masking or the WHERE clause must learn about companies (column
-- order preserved, new columns appended — create-or-replace safe).

-- ---- Service requests ------------------------------------------------------
drop policy if exists client_company_service_requests_select
  on public.service_requests;
create policy client_company_service_requests_select
  on public.service_requests
  for select to authenticated
  using (public.client_can(client_company_id, 'view_records'));

-- Client team creates requests for their company directly (portal);
-- link guard pins company + creator. Viewer/billing cannot create.
drop policy if exists client_company_service_requests_insert
  on public.service_requests;
create policy client_company_service_requests_insert
  on public.service_requests
  for insert to authenticated
  with check (client_company_id is not null
              and public.client_can(client_company_id, 'create_request')
              and submitted_by = auth.uid()
              and assigned_to is null);

create or replace view public.service_requests_visible as
select
  r.id,
  r.org_id,
  r.assigned_to,
  r.submitted_by,
  r.user_id,
  r.client_id,
  r.requester_email,
  r.title,
  r.description,
  r.gov_type,
  r.gov_entity_type,
  r.gov_entity_name,
  r.solicitation_number,
  r.status,
  r.admin_status,
  r.awarded,
  r.tracking_id,
  case when public.is_platform_admin()
         or (r.org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and r.assigned_to = auth.uid())))
         or public.client_can(r.client_company_id, 'view_records')
         or (not public.is_contractor_login()
             and coalesce(public.current_role_name(), 'client')
                 not in ('member','vendor','contractor','manager','auditor')
             and (r.submitted_by = auth.uid()
                  or r.user_id = auth.uid()
                  or r.client_id = auth.uid()))
       then r.form_data else '{}'::jsonb end as form_data,
  r.created_at,
  r.updated_at,
  case when public.is_platform_admin()
         or (r.org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and r.assigned_to = auth.uid())))
         or public.client_can(r.client_company_id, 'view_quotes')
         or (not public.is_contractor_login()
             and coalesce(public.current_role_name(), 'client')
                 not in ('member','vendor','contractor','manager','auditor')
             and (r.submitted_by = auth.uid()
                  or r.user_id = auth.uid()
                  or r.client_id = auth.uid()))
       then r.budget_amount end as budget_amount,
  r.crm_contact_id,
  r.client_company_id
from public.service_requests r
where public.is_platform_admin()
   or (r.org_id = public.current_org_id() and public.is_org_admin())
   or (r.org_id = public.current_org_id()
       and public.current_role_name() in ('manager', 'member')
       and r.assigned_to = auth.uid())
   or public.client_can(r.client_company_id, 'view_records')
   or (not public.is_contractor_login()
       and coalesce(public.current_role_name(), 'client')
           not in ('member','vendor','contractor','manager','auditor')
       and (r.submitted_by = auth.uid()
            or r.user_id = auth.uid()
            or r.client_id = auth.uid()));

revoke all on public.service_requests_visible from public, anon;
grant select, insert, update, delete
  on public.service_requests_visible to authenticated, service_role;

comment on view public.service_requests_visible is
  'Service request read/write path (0035 + 0039 client company): team members see own-company requests; form_data for view_records, budget_amount only view_quotes roles (not viewer); employee/contractor masking unchanged. INSTEAD OF trigger handles writes.';

-- Write-through: 0029 body + client_company_id appended. A client
-- team member may insert for their own company (create_request);
-- company link itself is preserved for non-admin writers (never
-- wiped by a masked/partial view update), admin/service set it.
create or replace function public.visibility_service_requests_visible_write()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if not (public.is_platform_admin()
            or (new.org_id = public.current_org_id()
                and (public.is_org_admin()
                     or (public.current_role_name() = 'manager'
                         and new.assigned_to = auth.uid())))
            or (new.submitted_by = auth.uid()
                and new.assigned_to is null
                and (new.org_id is null
                     or new.org_id = public.current_org_id()))
            or (new.client_company_id is not null
                and new.submitted_by = auth.uid()
                and new.assigned_to is null
                and public.client_can(new.client_company_id,
                                      'create_request'))) then
      raise exception 'not permitted to insert into service_requests'
        using errcode = '42501';
    end if;
    new.id := coalesce(new.id, gen_random_uuid());
    new.status := coalesce(new.status, 'pending');
    new.awarded := coalesce(new.awarded, false);
    new.form_data := coalesce(new.form_data, '{}'::jsonb);
    new.created_at := coalesce(new.created_at, now());
    new.updated_at := coalesce(new.updated_at, now());
    insert into public.service_requests (
      id, org_id, assigned_to, submitted_by, user_id, client_id,
      requester_email, title, description, gov_type, gov_entity_type,
      gov_entity_name, solicitation_number, status, admin_status,
      awarded, tracking_id, form_data, created_at, updated_at,
      budget_amount, crm_contact_id, client_company_id)
    values (
      new.id, new.org_id, new.assigned_to, new.submitted_by,
      new.user_id, new.client_id, new.requester_email, new.title,
      new.description, new.gov_type, new.gov_entity_type,
      new.gov_entity_name, new.solicitation_number, new.status,
      new.admin_status, new.awarded, new.tracking_id, new.form_data,
      new.created_at, new.updated_at,
      case when public.is_platform_admin()
                or public.current_role_name() is distinct from 'member'
           then new.budget_amount end,
      case when public.is_platform_admin()
                or public.current_role_name()
                   in ('owner','admin','manager')
           then new.crm_contact_id end,
      new.client_company_id);
    select * into new from public.service_requests_visible
     where id = new.id;
    return new;
  elsif tg_op = 'UPDATE' then
    if not (public.is_platform_admin()
            or (old.org_id = public.current_org_id()
                and (public.is_org_admin()
                     or (public.current_role_name()
                           in ('manager','member')
                         and old.assigned_to = auth.uid())))
            or old.submitted_by = auth.uid()
            or old.user_id = auth.uid()
            or old.client_id = auth.uid()) then
      raise exception 'not permitted to update this service_requests row'
        using errcode = '42501';
    end if;
    update public.service_requests set
      org_id = new.org_id,
      assigned_to = new.assigned_to,
      submitted_by = new.submitted_by,
      user_id = new.user_id,
      client_id = new.client_id,
      requester_email = new.requester_email,
      title = new.title,
      description = new.description,
      gov_type = new.gov_type,
      gov_entity_type = new.gov_entity_type,
      gov_entity_name = new.gov_entity_name,
      solicitation_number = new.solicitation_number,
      status = new.status,
      admin_status = new.admin_status,
      awarded = new.awarded,
      tracking_id = new.tracking_id,
      form_data = case when public.is_platform_admin()
                            or public.current_role_name()
                               is distinct from 'member'
                       then new.form_data else form_data end,
      created_at = new.created_at,
      updated_at = now(),
      budget_amount = case when public.is_platform_admin()
                                or public.current_role_name()
                                   is distinct from 'member'
                           then new.budget_amount
                           else budget_amount end,
      crm_contact_id = case when public.is_platform_admin()
                                 or public.current_role_name()
                                    in ('owner','admin','manager')
                            then new.crm_contact_id
                            else crm_contact_id end,
      client_company_id = case when public.is_platform_admin()
                                    or public.is_org_admin()
                               then new.client_company_id
                               else client_company_id end
    where id = old.id;
    select * into new from public.service_requests_visible
     where id = old.id;
    return new;
  else
    if not (public.is_platform_admin()
            or (old.org_id = public.current_org_id()
                and public.is_org_admin())) then
      raise exception 'only an owner/admin can delete from service_requests'
        using errcode = '42501';
    end if;
    delete from public.service_requests where id = old.id;
    return old;
  end if;
end $$;

revoke all on function
  public.visibility_service_requests_visible_write() from public;
drop trigger if exists trg_service_requests_visible_write
  on public.service_requests_visible;
create trigger trg_service_requests_visible_write
  instead of insert or update or delete
  on public.service_requests_visible
  for each row
  execute function public.visibility_service_requests_visible_write();

-- ---- Client quotes ---------------------------------------------------------
-- Sent-or-later only, view_quotes roles (viewer never). amount is the
-- client price; no cost/profit column exists on this table.
drop policy if exists client_company_client_quotes_select
  on public.client_quotes;
create policy client_company_client_quotes_select
  on public.client_quotes
  for select to authenticated
  using (status in ('sent','approved','declined','expired','converted')
         and public.client_can(client_company_id, 'view_quotes'));

-- ---- Invoices --------------------------------------------------------------
-- Billing-capable roles, sent-or-later only. Line items/payments
-- follow can_access_invoice (section 11, same gates).
drop policy if exists client_company_invoices_select on public.invoices;
create policy client_company_invoices_select on public.invoices
  for select to authenticated
  using (status in ('sent','viewed','partially_paid','paid','overdue',
                    'uncollectible')
         and public.client_can(client_company_id, 'view_billing'));

-- ---- Client documents ------------------------------------------------------
-- Company members see client_visible company documents; the uploader
-- also sees their own company upload before staff share it back.
-- Upload roles may add documents for their company (client_visible
-- stays staff-controlled by the 0031 guard); own uploads editable.
drop policy if exists client_company_client_documents_select
  on public.client_documents;
create policy client_company_client_documents_select
  on public.client_documents
  for select to authenticated
  using (public.client_can(client_company_id, 'view_documents')
         and (client_visible or created_by = auth.uid()));

drop policy if exists client_company_client_documents_insert
  on public.client_documents;
create policy client_company_client_documents_insert
  on public.client_documents
  for insert to authenticated
  with check (client_company_id is not null
              and public.client_can(client_company_id,
                                    'upload_documents')
              and created_by = auth.uid()
              and not client_visible);

drop policy if exists client_company_client_documents_update
  on public.client_documents;
create policy client_company_client_documents_update
  on public.client_documents
  for update to authenticated
  using (created_by = auth.uid()
         and public.client_can(client_company_id, 'upload_documents'))
  with check (created_by = auth.uid()
              and public.client_can(client_company_id,
                                    'upload_documents'));

drop policy if exists client_company_client_documents_delete
  on public.client_documents;
create policy client_company_client_documents_delete
  on public.client_documents
  for delete to authenticated
  using (created_by = auth.uid()
         and public.client_can(client_company_id, 'upload_documents'));


-- ---- Client agreements / reviews -------------------------------------------
-- Agreements: principal/team_lead/billing, never drafts (signing is
-- principal-only in the API; direct writes stay admin/manager).
drop policy if exists client_company_client_agreements_select
  on public.client_agreements;
create policy client_company_client_agreements_select
  on public.client_agreements
  for select to authenticated
  using (status in ('sent','signed','declined','revoked')
         and public.client_can(client_company_id, 'view_agreements'));

-- Review requests/reviews: principal/team_lead/team_member.
drop policy if exists client_company_client_review_requests_select
  on public.client_review_requests;
create policy client_company_client_review_requests_select
  on public.client_review_requests
  for select to authenticated
  using (public.client_can(client_company_id, 'view_reviews'));

drop policy if exists client_company_client_reviews_select
  on public.client_reviews;
create policy client_company_client_reviews_select
  on public.client_reviews
  for select to authenticated
  using (public.client_can(client_company_id, 'view_reviews'));

-- ---- Referrals (masked view) -----------------------------------------------
-- Base referrals stay staff-only. The view gains the company branch:
-- principal/team_lead/billing see their company's referrals and the
-- reward (their money); referee email/phone stay staff-only and
-- admin_notes/reward_note/token hash stay out of the view entirely.
create or replace view public.referrals_visible as
select
  r.id,
  r.org_id,
  r.partner_id,
  r.code_used,
  r.referral_type,
  r.source,
  r.referrer_name,
  case when public.is_platform_admin()
         or (r.org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and r.assigned_to = auth.uid())))
         or p.profile_id = auth.uid()
         or public.client_can(r.client_company_id, 'view_referrals')
       then r.referrer_email end as referrer_email,
  r.referee_name,
  case when public.is_platform_admin()
         or (r.org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and r.assigned_to = auth.uid())))
       then r.referee_email end as referee_email,
  case when public.is_platform_admin()
         or (r.org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and r.assigned_to = auth.uid())))
       then r.referee_phone end as referee_phone,
  r.referee_company,
  r.service_interest,
  r.property_address,
  r.status,
  r.assigned_to,
  r.crm_contact_id,
  r.inbox_message_id,
  r.service_request_id,
  r.seller_lead_id,
  r.quote_id,
  r.proposal_id,
  r.contract_id,
  r.converted_at,
  r.closed_at,
  case when public.is_platform_admin()
         or (r.org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and r.assigned_to = auth.uid())))
         or p.profile_id = auth.uid()
         or public.client_can(r.client_company_id, 'view_referrals')
       then r.reward_amount end as reward_amount,
  r.reward_status,
  r.reward_paid_at,
  r.created_at,
  r.updated_at,
  r.client_company_id
from public.referrals r
left join public.referral_partners p on p.id = r.partner_id
where public.is_platform_admin()
   or (r.org_id = public.current_org_id()
       and (public.is_org_admin()
            or (public.current_role_name() in ('manager','member')
                and r.assigned_to = auth.uid())))
   or p.profile_id = auth.uid()
   or public.client_can(r.client_company_id, 'view_referrals');

revoke all on public.referrals_visible from public, anon;
grant select on public.referrals_visible to authenticated, service_role;

comment on view public.referrals_visible is
  'Masked referrals (0035 + 0039 client company): reward dollars admin/assigned-manager/own referrer/company principal-team_lead-billing only, referee contact admin/assigned-manager only, no admin_notes. Not security_invoker; WHERE authorizes.';

-- ---- Scope changes: price only for billing-capable clients ------------------
-- Base SELECT narrows from is_contract_client to billing-capable
-- (the base row carries price_impact); team_member/viewer read the
-- masked view. Requester keeps own rows. Staff branches unchanged.
drop policy if exists contract_scope_changes_select
  on public.contract_scope_changes;
create policy contract_scope_changes_select
  on public.contract_scope_changes
  for select to authenticated
  using (public.can_access_contract_values(contract_id)
         or requested_by = auth.uid()
         or (status = 'approved'
             and public.client_can_view_contract_billing(contract_id)));

create or replace view public.contract_scope_changes_visible as
select
  s.id,
  s.contract_id,
  s.org_id,
  case when public.contractor_may_see_author(s.requested_by)
       then s.requested_by end as requested_by,
  case when public.contractor_may_see_author(s.requested_by)
       then s.requested_by_name end as requested_by_name,
  s.title,
  s.description,
  s.reason,
  case when public.can_access_contract_values(s.contract_id)
         or (s.status = 'approved'
             and public.client_can_view_contract_billing(s.contract_id))
       then s.price_impact end as price_impact,
  s.time_impact_days,
  s.status,
  case when public.contractor_may_see_author(s.decided_by)
       then s.decided_by end as decided_by,
  s.decided_at,
  s.decision_note,
  s.created_at,
  s.updated_at,
  s.amount_applied_at,
  case when public.can_access_contract_values(s.contract_id)
       then s.contract_amount_before end as contract_amount_before,
  case when public.can_access_contract_values(s.contract_id)
       then s.contract_amount_after end as contract_amount_after
from public.contract_scope_changes s
where (public.can_view_internal_contract_progress(s.contract_id)
       and public.contractor_may_see_author(s.requested_by))
   or (s.status = 'approved'
       and public.is_contract_client(s.contract_id));

revoke all on public.contract_scope_changes_visible from public, anon;
grant select on public.contract_scope_changes_visible
  to authenticated, service_role;

comment on view public.contract_scope_changes_visible is
  'Scope-change progress read path (0035 + 0039): approved rows for the contract client/company team; price_impact only admin/assigned manager/billing-capable client; contract_amount_before/after admin/assigned manager only.';

-- ---- Invoice schedule: billing-capable clients only -------------------------
-- 0038 policy with is_contract_client narrowed to billing-capable:
-- team_member/viewer no longer read schedule amounts. Award-planned
-- rows only (recurring_id IS NULL), exactly as 0038.
drop policy if exists contract_invoice_schedule_select
  on public.contract_invoice_schedule;
create policy contract_invoice_schedule_select
  on public.contract_invoice_schedule
  for select to authenticated
  using (public.can_manage_contract_ops(contract_id)
         or (recurring_id is null
             and public.client_can_view_contract_billing(contract_id)));


-- ---- Contracts (masked view) ------------------------------------------------
-- 0035 body + company branch. Client-side viewers (personal client
-- or company team) never see vendor_id/contractor_id (contractor
-- identity), source_proposal_id (proposals), or CRM links; amounts
-- keep the exact 0034/0035 masking (final_amount admin/assigned
-- manager only, cost/budget admin/assigned manager, agreed payout
-- contractor principal only). client_email narrows to billing-
-- capable company roles. New columns appended at the end.
create or replace view public.contracts_visible as
select
  c.id,
  c.org_id,
  case when public.is_contractor_login() then null
       else c.owner_id end as owner_id,
  case when public.is_contractor_login()
            and c.vendor_id is distinct from auth.uid()
       then null
       when not public.is_contractor_login()
            and not public.is_platform_admin()
            and coalesce(public.current_role_name(), 'client')
                not in ('owner','admin','manager','member')
       then null
       else c.vendor_id end as vendor_id,
  case when public.is_contractor_login() then null
       else c.client_id end as client_id,
  case when public.is_contractor_login() then null
       else c.service_request_id end as service_request_id,
  case when public.is_contractor_login() then null
       else c.source_request_id end as source_request_id,
  case when public.is_contractor_login() then null
       else c.source_type end as source_type,
  c.contract_number,
  c.tracking_id,
  c.title,
  c.description,
  c.contract_description,
  c.gov_type,
  c.status,
  c.admin_status,
  c.completion_status,
  c.progress_percentage,
  case when public.is_platform_admin()
         or (c.org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and c.owner_id = auth.uid())))
       then c.final_amount end as final_amount,
  c.payment_status,
  c.approved_for_payment,
  c.deliverables_submitted,
  c.period_of_performance,
  c.period_start,
  c.period_end,
  c.submitted_at,
  c.awarded_at,
  case when public.is_contractor_login()
            and c.awarded_by is distinct from auth.uid()
       then null else c.awarded_by end as awarded_by,
  case when public.is_contractor_login()
            and c.approved_by is distinct from auth.uid()
       then null else c.approved_by end as approved_by,
  c.admin_reviewed_at,
  case when public.is_contractor_login()
            and c.admin_reviewed_by is distinct from auth.uid()
       then null else c.admin_reviewed_by end as admin_reviewed_by,
  c.reviewed_at,
  c.owner_approved_at,
  case when public.is_contractor_login()
            and c.owner_approved_by is distinct from auth.uid()
       then null else c.owner_approved_by end as owner_approved_by,
  c.paid_at,
  case when public.is_contractor_login()
            and c.paid_by is distinct from auth.uid()
       then null else c.paid_by end as paid_by,
  c.last_updated,
  c.created_at,
  c.updated_at,
  c.entity_type,
  c.entity_name,
  c.location,
  c.payment_terms,
  case when public.is_contractor_login() then null
       when not public.is_platform_admin()
            and coalesce(public.current_role_name(), 'client')
                not in ('owner','admin','manager','member')
       then null
       else c.source_crm_contact_id end as source_crm_contact_id,
  case when public.is_contractor_login() then null
       when not public.is_platform_admin()
            and coalesce(public.current_role_name(), 'client')
                not in ('owner','admin','manager','member')
       then null
       else c.source_proposal_id end as source_proposal_id,
  case when public.is_contractor_login()
            and not exists (select 1 from public.contractors ct
                             where ct.id = c.contractor_id
                               and ct.profile_id = auth.uid())
            and not exists (select 1
                              from public.contractor_team_members m
                             where m.contractor_id = c.contractor_id
                               and m.profile_id = auth.uid()
                               and m.status = 'active')
       then null
       when not public.is_contractor_login()
            and not public.is_platform_admin()
            and coalesce(public.current_role_name(), 'client')
                not in ('owner','admin','manager','member')
       then null
       else c.contractor_id end as contractor_id,
  case when public.is_platform_admin()
         or (c.org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and c.owner_id = auth.uid())))
         or ((c.client_id = auth.uid()
              or c.client_user_id = auth.uid()
              or public.client_can(c.client_company_id, 'view_billing'))
             and not public.is_contractor_login())
       then c.client_email end as client_email,
  case when public.is_contractor_login() then null
       else c.client_approval_status end as client_approval_status,
  case when public.is_contractor_login() then null
       else c.client_approved_at end as client_approved_at,
  case when public.is_contractor_login() then null
       else c.client_approval_note end as client_approval_note,
  case when public.is_contractor_login() then null
       when not public.is_platform_admin()
            and coalesce(public.current_role_name(), 'client')
                not in ('owner','admin','manager','member')
       then null
       else c.crm_contact_id end as crm_contact_id,
  case when public.is_platform_admin()
         or (c.org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and c.owner_id = auth.uid())))
       then c.contractor_cost_amount end as contractor_cost_amount,
  case when public.is_contractor_login() then null
       else c.client_quote_id end as client_quote_id,
  case when public.is_platform_admin()
         or (c.org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and c.owner_id = auth.uid())))
       then c.original_budget_amount end as original_budget_amount,
  case
    when public.is_platform_admin()
         or (c.org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and c.owner_id = auth.uid())))
    then coalesce(
      (select cp.amount from public.contract_payments cp
        where cp.contract_id = c.id limit 1),
      (select sum(coalesce(a.payout_amount, a.amount, 0))
         from public.contractor_assignments a
        where a.contract_id = c.id and a.status <> 'cancelled'),
      c.contractor_cost_amount)
    when c.vendor_id = auth.uid()
         or exists (select 1 from public.contractors ct
                     where ct.id = c.contractor_id
                       and ct.profile_id = auth.uid())
    then coalesce(
      (select sum(coalesce(a.payout_amount, a.amount, 0))
         from public.contractor_assignments a
         join public.contractors ct on ct.id = a.contractor_id
        where a.contract_id = c.id and a.status <> 'cancelled'
          and ct.profile_id = auth.uid()),
      (select cp.amount from public.contract_payments cp
        where cp.contract_id = c.id and cp.vendor_id = auth.uid()
        limit 1),
      case when not exists (
             select 1 from public.contractor_assignments a2
              where a2.contract_id = c.id and a2.status <> 'cancelled')
           then c.contractor_cost_amount end)
  end as agreed_payout_amount,
  c.client_company_id,
  c.client_user_id
from public.contracts c
where public.is_platform_admin()
   or (c.org_id = public.current_org_id() and public.is_org_admin())
   or (c.org_id = public.current_org_id()
       and public.current_role_name() in ('manager','member')
       and c.owner_id = auth.uid())
   or c.vendor_id = auth.uid()
   or ((c.client_id = auth.uid()
        or c.client_user_id = auth.uid()
        or public.client_can(c.client_company_id, 'view_contracts'))
       and not public.is_contractor_login())
   or exists (select 1 from public.contractors ct
              where ct.id = c.contractor_id
                and ct.profile_id = auth.uid())
   or exists (select 1 from public.contractor_team_members m
              where m.contractor_id = c.contractor_id
                and m.profile_id = auth.uid()
                and m.status = 'active');

revoke all on public.contracts_visible from public, anon;
grant select, insert, update, delete
  on public.contracts_visible to authenticated, service_role;

comment on view public.contracts_visible is
  'Contract read/write path (0035 + 0039 client company): team members see own-company contracts; final_amount/cost/budget admin+assigned manager only, agreed payout contractor principal only; client-side viewers never see vendor/contractor/proposal/CRM ids. INSTEAD OF trigger handles writes.';

-- Write-through: 0032 body + appended columns, staff-gated like
-- crm_contact_id (non-staff view writes preserve stored links).
create or replace function public.visibility_contracts_visible_write()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if not (public.is_platform_admin()
            or (new.org_id = public.current_org_id()
                and (public.is_org_admin()
                     or (public.current_role_name() = 'manager'
                         and new.owner_id = auth.uid())))) then
      raise exception 'not permitted to insert into contracts'
        using errcode = '42501';
    end if;
    new.id := coalesce(new.id, gen_random_uuid());
    new.status := coalesce(new.status, 'draft');
    new.payment_status := coalesce(new.payment_status, 'pending');
    new.approved_for_payment := coalesce(new.approved_for_payment, false);
    new.deliverables_submitted :=
      coalesce(new.deliverables_submitted, false);
    new.progress_percentage := coalesce(new.progress_percentage, 0);
    new.submitted_at := coalesce(new.submitted_at, now());
    new.last_updated := coalesce(new.last_updated, now());
    new.created_at := coalesce(new.created_at, now());
    new.updated_at := coalesce(new.updated_at, now());
    insert into public.contracts (
      id, org_id, owner_id, vendor_id, client_id, service_request_id,
      source_request_id, source_type, contract_number, tracking_id,
      title, description, contract_description, gov_type, status,
      admin_status, completion_status, progress_percentage,
      final_amount, payment_status, approved_for_payment,
      deliverables_submitted, period_of_performance, period_start,
      period_end, submitted_at, awarded_at, awarded_by, approved_by,
      admin_reviewed_at, admin_reviewed_by, reviewed_at,
      owner_approved_at, owner_approved_by, paid_at, paid_by,
      last_updated, created_at, updated_at, entity_type, entity_name,
      location, payment_terms, source_crm_contact_id,
      source_proposal_id, contractor_id, client_email,
      client_approval_status, client_approved_at, client_approval_note,
      crm_contact_id, contractor_cost_amount, client_quote_id,
      original_budget_amount, client_company_id, client_user_id)
    values (
      new.id, new.org_id, new.owner_id, new.vendor_id, new.client_id,
      new.service_request_id, new.source_request_id, new.source_type,
      new.contract_number, new.tracking_id, new.title, new.description,
      new.contract_description, new.gov_type, new.status,
      new.admin_status, new.completion_status, new.progress_percentage,
      new.final_amount, new.payment_status, new.approved_for_payment,
      new.deliverables_submitted, new.period_of_performance,
      new.period_start, new.period_end, new.submitted_at,
      new.awarded_at, new.awarded_by, new.approved_by,
      new.admin_reviewed_at, new.admin_reviewed_by, new.reviewed_at,
      new.owner_approved_at, new.owner_approved_by, new.paid_at,
      new.paid_by, new.last_updated, new.created_at, new.updated_at,
      new.entity_type, new.entity_name, new.location,
      new.payment_terms, new.source_crm_contact_id,
      new.source_proposal_id, new.contractor_id, new.client_email,
      new.client_approval_status, new.client_approved_at,
      new.client_approval_note, new.crm_contact_id,
      case when public.is_platform_admin()
                or public.current_role_name()
                   in ('owner','admin','manager')
           then new.contractor_cost_amount end,
      case when public.is_platform_admin()
                or public.current_role_name()
                   in ('owner','admin','manager')
           then new.client_quote_id end,
      case when public.is_platform_admin()
                or public.current_role_name()
                   in ('owner','admin','manager')
           then new.original_budget_amount end,
      case when public.is_platform_admin()
                or public.current_role_name()
                   in ('owner','admin','manager')
           then new.client_company_id end,
      case when public.is_platform_admin()
                or public.current_role_name()
                   in ('owner','admin','manager')
           then new.client_user_id end);
    select * into new from public.contracts_visible where id = new.id;
    return new;
  elsif tg_op = 'UPDATE' then
    if not (public.is_platform_admin()
            or (old.org_id = public.current_org_id()
                and (public.is_org_admin()
                     or (public.current_role_name()
                           in ('manager','member')
                         and old.owner_id = auth.uid())))
            or (public.current_role_name() = 'vendor'
                and old.vendor_id = auth.uid())) then
      raise exception 'not permitted to update this contracts row'
        using errcode = '42501';
    end if;
    update public.contracts set
      org_id = new.org_id,
      owner_id = new.owner_id,
      vendor_id = new.vendor_id,
      client_id = new.client_id,
      service_request_id = new.service_request_id,
      source_request_id = new.source_request_id,
      source_type = new.source_type,
      contract_number = new.contract_number,
      tracking_id = new.tracking_id,
      title = new.title,
      description = new.description,
      contract_description = new.contract_description,
      gov_type = new.gov_type,
      status = new.status,
      admin_status = new.admin_status,
      completion_status = new.completion_status,
      progress_percentage = new.progress_percentage,
      final_amount = case when public.is_platform_admin()
                               or public.current_role_name()
                                  in ('owner','admin','manager',
                                      'vendor','client')
                          then new.final_amount
                          else final_amount end,
      payment_status = new.payment_status,
      approved_for_payment = new.approved_for_payment,
      deliverables_submitted = new.deliverables_submitted,
      period_of_performance = new.period_of_performance,
      period_start = new.period_start,
      period_end = new.period_end,
      submitted_at = new.submitted_at,
      awarded_at = new.awarded_at,
      awarded_by = new.awarded_by,
      approved_by = new.approved_by,
      admin_reviewed_at = new.admin_reviewed_at,
      admin_reviewed_by = new.admin_reviewed_by,
      reviewed_at = new.reviewed_at,
      owner_approved_at = new.owner_approved_at,
      owner_approved_by = new.owner_approved_by,
      paid_at = new.paid_at,
      paid_by = new.paid_by,
      last_updated = now(),
      created_at = new.created_at,
      updated_at = now(),
      entity_type = new.entity_type,
      entity_name = new.entity_name,
      location = new.location,
      payment_terms = new.payment_terms,
      source_crm_contact_id = new.source_crm_contact_id,
      source_proposal_id = new.source_proposal_id,
      contractor_id = new.contractor_id,
      client_email = case when public.current_role_name()
                               in ('owner','admin','manager')
                               or public.is_platform_admin()
                          then new.client_email else client_email end,
      client_approval_status = client_approval_status,
      client_approved_at = client_approved_at,
      client_approval_note = client_approval_note,
      crm_contact_id = case when public.current_role_name()
                                 in ('owner','admin','manager')
                                 or public.is_platform_admin()
                            then new.crm_contact_id
                            else crm_contact_id end,
      contractor_cost_amount = case when public.current_role_name()
                                         in ('owner','admin','manager')
                                         or public.is_platform_admin()
                                    then new.contractor_cost_amount
                                    else contractor_cost_amount end,
      client_quote_id = case when public.current_role_name()
                                  in ('owner','admin','manager')
                                  or public.is_platform_admin()
                             then new.client_quote_id
                             else client_quote_id end,
      original_budget_amount = case when public.current_role_name()
                                         in ('owner','admin','manager')
                                         or public.is_platform_admin()
                                    then new.original_budget_amount
                                    else original_budget_amount end,
      client_company_id = case when public.current_role_name()
                                    in ('owner','admin','manager')
                                    or public.is_platform_admin()
                               then new.client_company_id
                               else client_company_id end,
      client_user_id = case when public.current_role_name()
                                 in ('owner','admin','manager')
                                 or public.is_platform_admin()
                            then new.client_user_id
                            else client_user_id end
    where id = old.id;
    select * into new from public.contracts_visible where id = old.id;
    return new;
  else
    if not (public.is_platform_admin()
            or (old.org_id = public.current_org_id()
                and public.is_org_admin())) then
      raise exception 'only an owner/admin can delete from contracts'
        using errcode = '42501';
    end if;
    delete from public.contracts where id = old.id;
    return old;
  end if;
end $$;

revoke all on function public.visibility_contracts_visible_write()
  from public;
drop trigger if exists trg_contracts_visible_write
  on public.contracts_visible;
create trigger trg_contracts_visible_write
  instead of insert or update or delete on public.contracts_visible
  for each row execute function public.visibility_contracts_visible_write();


-- ---- Storage: contract files for the client team ----------------------------
-- can_access_contract_file gains the company branch; the storage
-- policy keeps the 0035 shape and extends the client_visible
-- document gate to company-linked documents, so a team member reads
-- a contracts-bucket file only when a client_visible document row
-- for their company (or themselves) points at it. Progress-bucket
-- policy already keys on is_contract_client + client_visible and
-- needs no change. Guarded so a database without the storage schema
-- (plain Postgres) still applies the rest of this file.
create or replace function public.can_access_contract_file(
  p_contract_id uuid, p_write boolean default false)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_contract_id is not null
     and exists (
       select 1 from public.contracts c
       where c.id = p_contract_id
         and (public.is_contract_contractor(c.id)
              or ((c.client_id = auth.uid()
                   or c.client_user_id = auth.uid()
                   or public.client_can(c.client_company_id,
                                        'view_documents'))
                  and not public.is_contractor_login())
              or (c.owner_id = auth.uid()
                  and public.current_role_name()
                      in ('owner','admin','super_admin','manager','member'))
              or (c.org_id = public.current_org_id()
                  and public.is_org_admin()))
     )
$$;
revoke all on function public.can_access_contract_file(uuid, boolean)
  from public;
grant execute on function public.can_access_contract_file(uuid, boolean)
  to authenticated, service_role;

do $$
begin
  if to_regclass('storage.objects') is null then
    raise notice 'storage.objects not present; skipping contract_files_select';
    return;
  end if;
  execute 'drop policy if exists contract_files_select on storage.objects';
  execute $pol$
    create policy contract_files_select on storage.objects
      for select to authenticated
      using (
        bucket_id in ('contracts', 'contract-completion-files',
                      'contract-deliverables')
        and (public.is_platform_admin()
             or owner = auth.uid()
             or ((storage.foldername(name))[1]
                   = public.current_org_id()::text
                 and public.is_org_admin())
             or (public.can_access_contract_file(
                   public.contract_id_from_storage_path(bucket_id, name),
                   false)
                 and not (
                   bucket_id = 'contracts'
                   and (public.is_contractor_login()
                        or public.current_role_name()
                           in ('vendor', 'member'))
                   and owner is distinct from auth.uid()
                 )
                 and not (
                   bucket_id in ('contract-completion-files',
                                 'contract-deliverables')
                   and public.is_contractor_login()
                   and owner is distinct from auth.uid()
                   and not public.is_staff_profile(owner)
                 )
                 and not (
                   bucket_id = 'contracts'
                   and public.current_role_name() in ('client', 'viewer')
                   and not exists (
                     select 1
                     from public.client_documents d
                     where d.storage_bucket = 'contracts'
                       and d.storage_path = name
                       and d.client_visible
                       and (d.client_id = auth.uid()
                            or public.client_can(d.client_company_id,
                                                 'view_documents')
                            or (d.client_email is not null
                                and lower(d.client_email)
                                    = lower(coalesce(
                                      (select email from public.profiles
                                        where id = auth.uid()), ''))))
                   )
                 )))
      )
  $pol$;
end $$;



-- ---- Draft tightening (personal client branch) ------------------------------
-- The company branches above never show drafts; the pre-0039 personal
-- branches did (a client could read their own draft invoice/MSA via
-- PostgREST even though the portal filters drafts out). Draft means
-- "not sent to the client yet" for every client identity. Staff
-- branches are byte-for-byte the 0035/0038 policies.
drop policy if exists invoices_select on public.invoices;
create policy invoices_select on public.invoices
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or (org_id = public.current_org_id()
             and public.current_role_name() = 'manager'
             and (assigned_to = auth.uid()
                  or public.can_access_contract_values(contract_id)))
         or (status in ('sent','viewed','partially_paid','paid',
                        'overdue','uncollectible')
             and client_profile_id = auth.uid()
             and not public.is_contractor_login()
             and coalesce(public.current_role_name(), 'client')
                 not in ('member','vendor','contractor','manager',
                         'auditor')));

create or replace function public.can_access_invoice(p_invoice_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_invoice_id is not null and exists (
    select 1 from public.invoices i
    where i.id = p_invoice_id
      and (public.is_platform_admin()
           or (i.org_id = public.current_org_id() and public.is_org_admin())
           or (i.org_id = public.current_org_id()
               and public.current_role_name() = 'manager'
               and i.assigned_to = auth.uid())
           or (i.status in ('sent','viewed','partially_paid','paid',
                            'overdue','uncollectible')
               and (i.client_profile_id = auth.uid()
                    or public.client_can(i.client_company_id,
                                         'view_billing'))
               and not public.is_contractor_login())))
$$;

revoke all on function public.can_access_invoice(uuid) from public;
grant execute on function public.can_access_invoice(uuid)
  to authenticated, service_role;

drop policy if exists client_agreements_select
  on public.client_agreements;
create policy client_agreements_select on public.client_agreements
  for select to authenticated
  using (not public.is_contractor_login()
         and (public.is_platform_admin()
              or (org_id = public.current_org_id()
                  and public.is_org_admin())
              or (org_id = public.current_org_id()
                  and public.current_role_name() = 'manager'
                  and assigned_to = auth.uid())
              or (status in ('sent','signed','declined','revoked')
                  and (client_profile_id = auth.uid()
                       or public.is_own_client_email(recipient_email)
                       or public.is_own_client_email(client_email)))));


-- ============================================================================
-- 13. Backfill: link principals' existing records (no-op on first run
--     when no companies exist yet; useful on re-run / repair)
-- ============================================================================
do $$
declare
  v_company uuid;
begin
  for v_company in
    select id from public.client_companies where status = 'active'
  loop
    perform public.client_company_link_records_internal(v_company);
  end loop;
end $$;




-- Self-service profile guard: 0008 body + the same narrow 0039
-- exemption (validated RPC flipping own vendor/viewer -> client,
-- org/email untouched). Both profile guards must agree or the
-- conversion RPCs would fail on whichever fires second.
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
  -- 0039: validated client-system RPC converting own account.
  if coalesce(current_setting('app.client_company_system', true), '')
       = 'on'
     and auth.uid() = old.id
     and new.role = 'client'
     and coalesce(old.role, 'viewer') in ('vendor', 'viewer', 'client')
     and new.org_id is not distinct from old.org_id
     and new.email is not distinct from old.email then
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


-- ============================================================================
-- Verification (run after, in ivibez-test first):
--   select tablename, rowsecurity from pg_tables
--    where schemaname = 'public'
--      and tablename in ('client_companies','client_company_members');
--     -- both rowsecurity = true
--   select table_name, column_name from information_schema.columns
--    where table_schema = 'public' and column_name = 'client_company_id'
--    order by 1;  -- 12 tables (section 5 list)
--   select public.is_client_login(), public.my_client_company_id();
--     -- as a client JWT: true, own company or NULL
--   -- As client principal JWT (company with linked records):
--   select count(*) from public.contracts_visible;      -- own company
--   select count(*) from public.service_requests_visible;
--   select count(*) from public.client_quotes;          -- sent+ only
--   select count(*) from public.invoices;               -- sent+ only
--   select count(*) from public.contract_progress_updates;
--     -- client_visible rows on own contracts only
--   select count(*) from public.proposals;              -- 0 (staff view)
--   select count(*) from public.inbox_messages;         -- own claimed only
--   select count(*) from public.contractors;            -- 0
--   select count(*) from public.contract_profitability; -- 0
--   select final_amount, contractor_cost_amount, contractor_id,
--          source_proposal_id from public.contracts_visible;
--     -- all NULL for every client role
--   -- As viewer JWT: invoices/client_quotes = 0 rows; contracts and
--   -- client_visible progress/documents visible.
--   -- As billing JWT: invoices visible; service_requests budget NULL.
--   -- As another company's client JWT: 0 rows everywhere above.
--   -- As contractor JWT: unchanged from 0035 verification (own
--   -- contract only, 0 client records) even if also a team invitee.
--   -- Recursion check: no policy qual contains a subquery on its own
--   -- table; helpers are security definer:
--   select proname, prosecdef from pg_proc
--    where pronamespace = 'public'::regnamespace
--      and proname like 'client\_%' escape '\';
-- End of 0039_client_system.sql
-- ============================================================================
