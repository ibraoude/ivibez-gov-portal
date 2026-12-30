-- ============================================================================
-- 0035_referral_contractor_isolation.sql — REFERRAL SECTION
-- (Contractor-isolation / team-invite sections, if any, are appended to
-- this file by their own packages; this section is self-contained and
-- idempotent. Also appended verbatim to 0001_full_schema.sql.)
--
-- Referral system:
--   * referral_partners — one row per referrer. `code` is the shareable
--     public code (link: /referral-form?ref=<code>). The signed status
--     link (/referral-status/<token>, no login) is stored ONLY as a
--     SHA-256 hash (status_token_hash) with an expiry, like
--     client_access_links (0020); issuing a new one rotates/kills the old.
--   * referrals — one row per referred person/property/service lead.
--     Status pipeline + separate reward tracking, and conversion links
--     to CRM (referee + referrer), Inbox, service request, seller lead,
--     quote (client_quotes), proposal and contract. Reverse link columns
--     (referral_id) are added to those tables below.
--   * referral_events — append-only pipeline/reward history.
--
-- Visibility (Ibra's standing rules):
--   * Platform admin: all. Org owner/admin: all in org.
--   * Manager: assigned referrals only (assigned_to = me) — including
--     reward amounts on those rows; a guard trigger stops a non-admin
--     changing reward fields, partner, code or org.
--   * Employee (member): assigned only, through referrals_visible,
--     which masks reward_amount / reward method+note and referee
--     email/phone. No base-table access.
--   * Client / contractor (vendor): only referrals where they are the
--     referrer (referral_partners.profile_id = me), through
--     referrals_visible (own reward visible; referee contact masked;
--     admin notes never exposed). No base-table access.
--   * Referrer without an account: signed status token only, resolved
--     server-side with the service role. The shareable `code` alone
--     never reads anything — it only attributes a new submission.
--   * anon: NO direct access at all. Public forms insert through the
--     API (service role) after captcha/honeypot/rate-limit checks.
-- Idempotent; safe to re-run. Run in ivibez-test first, then production.
-- First line sanity: this file starts with a SQL comment, not code.
-- ============================================================================

-- ============================ Tables ========================================

create table if not exists public.referral_partners (
  id uuid primary key default gen_random_uuid(),
  org_id uuid references public.organizations(id) on delete set null,
  -- Shareable public code, e.g. IVB-7K2QX9. Not a credential.
  code text not null,
  name text not null,
  email text not null,
  phone text,
  company text,
  -- Login link when the referrer has an account (client/contractor/
  -- staff). Set only from proven auth or a verified-email claim, never
  -- from a bare public-form email match.
  profile_id uuid references public.profiles(id) on delete set null,
  crm_contact_id uuid references public.crm_contacts(id) on delete set null,
  status text not null default 'active'
    check (status in ('active','paused')),
  -- Default reward for new referrals from this partner (seller referrals
  -- default to the published $500; admin can override per referral).
  default_reward_amount numeric(12,2) check (default_reward_amount is null
                                             or default_reward_amount >= 0),
  -- Signed status link: SHA-256 hex of the raw token + expiry.
  status_token_hash text,
  status_token_expires_at timestamptz,
  status_token_last_used_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Same columns for a pre-existing table (partial earlier run).
alter table public.referral_partners
  add column if not exists org_id uuid,
  add column if not exists code text,
  add column if not exists name text,
  add column if not exists email text,
  add column if not exists phone text,
  add column if not exists company text,
  add column if not exists profile_id uuid,
  add column if not exists crm_contact_id uuid,
  add column if not exists status text default 'active',
  add column if not exists default_reward_amount numeric(12,2),
  add column if not exists status_token_hash text,
  add column if not exists status_token_expires_at timestamptz,
  add column if not exists status_token_last_used_at timestamptz,
  add column if not exists created_at timestamptz default now(),
  add column if not exists updated_at timestamptz default now();

create unique index if not exists referral_partners_code_key
  on public.referral_partners (upper(code)) where code is not null;
create unique index if not exists referral_partners_org_email_key
  on public.referral_partners (org_id, lower(email)) where email is not null;
create unique index if not exists referral_partners_token_hash_key
  on public.referral_partners (status_token_hash)
  where status_token_hash is not null;
create index if not exists idx_referral_partners_profile
  on public.referral_partners(profile_id) where profile_id is not null;
create index if not exists idx_referral_partners_org
  on public.referral_partners(org_id, status);

create table if not exists public.referrals (
  id uuid primary key default gen_random_uuid(),
  org_id uuid references public.organizations(id) on delete set null,
  partner_id uuid references public.referral_partners(id) on delete set null,
  code_used text,
  referral_type text not null default 'seller'
    check (referral_type in ('seller','service','general')),
  source text not null default 'public_form'
    check (source in ('public_form','share_link','admin','signed_link')),
  -- Referrer snapshot (partner row is the record; snapshot survives edits).
  referrer_name text,
  referrer_email text,
  referrer_phone text,
  -- Referee (the person/property/business being referred).
  referee_name text not null,
  referee_email text,
  referee_phone text,
  referee_company text,
  service_interest text,
  property_address text,
  message text,
  consent_confirmed boolean not null default false,
  -- Pipeline.
  status text not null default 'new'
    check (status in ('new','contacted','qualified','quoted','converted',
                      'closed_won','closed_lost','rejected','duplicate')),
  assigned_to uuid references public.profiles(id) on delete set null,
  -- Conversion / record links.
  crm_contact_id uuid references public.crm_contacts(id) on delete set null,
  referrer_crm_contact_id uuid
    references public.crm_contacts(id) on delete set null,
  inbox_message_id uuid
    references public.inbox_messages(id) on delete set null,
  service_request_id uuid
    references public.service_requests(id) on delete set null,
  seller_lead_id uuid references public.seller_leads(id) on delete set null,
  quote_id uuid references public.client_quotes(id) on delete set null,
  proposal_id uuid references public.proposals(id) on delete set null,
  contract_id uuid references public.contracts(id) on delete set null,
  duplicate_of_id uuid references public.referrals(id) on delete set null,
  converted_at timestamptz,
  closed_at timestamptz,
  -- Reward tracking (admin-controlled; see guard trigger).
  reward_amount numeric(12,2) check (reward_amount is null
                                     or reward_amount >= 0),
  reward_status text not null default 'pending'
    check (reward_status in ('pending','approved','paid','void',
                             'not_eligible')),
  reward_paid_at timestamptz,
  reward_paid_by uuid references public.profiles(id) on delete set null,
  reward_method text,
  reward_note text,
  -- Internal only; never in referrals_visible / signed-link responses.
  admin_notes text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.referrals
  add column if not exists org_id uuid,
  add column if not exists partner_id uuid,
  add column if not exists code_used text,
  add column if not exists referral_type text default 'seller',
  add column if not exists source text default 'public_form',
  add column if not exists referrer_name text,
  add column if not exists referrer_email text,
  add column if not exists referrer_phone text,
  add column if not exists referee_name text,
  add column if not exists referee_email text,
  add column if not exists referee_phone text,
  add column if not exists referee_company text,
  add column if not exists service_interest text,
  add column if not exists property_address text,
  add column if not exists message text,
  add column if not exists consent_confirmed boolean default false,
  add column if not exists status text default 'new',
  add column if not exists assigned_to uuid,
  add column if not exists crm_contact_id uuid,
  add column if not exists referrer_crm_contact_id uuid,
  add column if not exists inbox_message_id uuid,
  add column if not exists service_request_id uuid,
  add column if not exists seller_lead_id uuid,
  add column if not exists quote_id uuid,
  add column if not exists proposal_id uuid,
  add column if not exists contract_id uuid,
  add column if not exists duplicate_of_id uuid,
  add column if not exists converted_at timestamptz,
  add column if not exists closed_at timestamptz,
  add column if not exists reward_amount numeric(12,2),
  add column if not exists reward_status text default 'pending',
  add column if not exists reward_paid_at timestamptz,
  add column if not exists reward_paid_by uuid,
  add column if not exists reward_method text,
  add column if not exists reward_note text,
  add column if not exists admin_notes text,
  add column if not exists created_by uuid,
  add column if not exists created_at timestamptz default now(),
  add column if not exists updated_at timestamptz default now();

create index if not exists idx_referrals_org_status
  on public.referrals(org_id, status, created_at desc);
create index if not exists idx_referrals_partner
  on public.referrals(partner_id, created_at desc);
create index if not exists idx_referrals_assigned
  on public.referrals(assigned_to, status) where assigned_to is not null;
create index if not exists idx_referrals_referee_email
  on public.referrals(org_id, lower(referee_email))
  where referee_email is not null;
create index if not exists idx_referrals_reward
  on public.referrals(org_id, reward_status)
  where reward_status in ('pending','approved');
create index if not exists idx_referrals_contract
  on public.referrals(contract_id) where contract_id is not null;
create index if not exists idx_referrals_quote
  on public.referrals(quote_id) where quote_id is not null;
create index if not exists idx_referrals_service_request
  on public.referrals(service_request_id)
  where service_request_id is not null;

create table if not exists public.referral_events (
  id uuid primary key default gen_random_uuid(),
  org_id uuid references public.organizations(id) on delete set null,
  referral_id uuid not null
    references public.referrals(id) on delete cascade,
  event_type text not null default 'note'
    check (event_type in ('created','status','reward','link','note',
                          'email','assignment')),
  from_status text,
  to_status text,
  note text,
  actor_id uuid references public.profiles(id) on delete set null,
  actor_email text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.referral_events
  add column if not exists org_id uuid,
  add column if not exists referral_id uuid,
  add column if not exists event_type text default 'note',
  add column if not exists from_status text,
  add column if not exists to_status text,
  add column if not exists note text,
  add column if not exists actor_id uuid,
  add column if not exists actor_email text,
  add column if not exists metadata jsonb default '{}'::jsonb,
  add column if not exists created_at timestamptz default now();

create index if not exists idx_referral_events_referral
  on public.referral_events(referral_id, created_at desc);

-- Reverse conversion links: the worked record points back at the
-- referral that produced it (CRM / Inbox / request / quote / proposal /
-- contract / seller lead). ON DELETE SET NULL keeps history rows.
alter table public.crm_contacts
  add column if not exists referral_id uuid;
alter table public.inbox_messages
  add column if not exists referral_id uuid;
alter table public.service_requests
  add column if not exists referral_id uuid;
alter table public.client_quotes
  add column if not exists referral_id uuid;
alter table public.proposals
  add column if not exists referral_id uuid;
alter table public.contracts
  add column if not exists referral_id uuid;
alter table public.seller_leads
  add column if not exists referral_id uuid;

do $$
declare
  fk record;
begin
  for fk in
    select * from (values
      ('crm_contacts', 'referral_id'),
      ('inbox_messages', 'referral_id'),
      ('service_requests', 'referral_id'),
      ('client_quotes', 'referral_id'),
      ('proposals', 'referral_id'),
      ('contracts', 'referral_id'),
      ('seller_leads', 'referral_id')
    ) as t(tbl, col)
  loop
    if not exists (
      select 1 from pg_constraint
      where conname = fk.tbl || '_' || fk.col || '_fkey'
        and conrelid = ('public.' || fk.tbl)::regclass
    ) then
      execute format(
        'alter table public.%I add constraint %I foreign key (%I) '
        'references public.referrals(id) on delete set null',
        fk.tbl, fk.tbl || '_' || fk.col || '_fkey', fk.col);
    end if;
    execute format(
      'create index if not exists %I on public.%I(%I) where %I is not null',
      'idx_' || fk.tbl || '_referral', fk.tbl, fk.col, fk.col);
  end loop;
end $$;

-- ============================ RLS ===========================================
-- Base tables: platform admin all; org owner/admin all in org; manager
-- assigned only (referrals + their events; partners read-only for an
-- assigned referral). Member/client/vendor get NO base access — they use
-- referrals_visible. anon gets nothing; public inserts are service-role
-- API only. Writes for manager are additionally fenced by the guard
-- trigger (reward/partner/org immutable for non-admins).

alter table public.referral_partners enable row level security;
alter table public.referrals enable row level security;
alter table public.referral_events enable row level security;

revoke all on public.referral_partners from public, anon;
revoke all on public.referrals from public, anon;
revoke all on public.referral_events from public, anon;
grant select, insert, update, delete
  on public.referral_partners, public.referrals, public.referral_events
  to authenticated;
grant all on public.referral_partners, public.referrals,
  public.referral_events to service_role;

drop policy if exists referral_partners_select on public.referral_partners;
create policy referral_partners_select on public.referral_partners
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or (org_id = public.current_org_id()
             and public.current_role_name() = 'manager'
             and exists (select 1 from public.referrals r
                          where r.partner_id = referral_partners.id
                            and r.assigned_to = auth.uid())));

drop policy if exists referral_partners_insert on public.referral_partners;
create policy referral_partners_insert on public.referral_partners
  for insert to authenticated
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id()
                  and public.is_org_admin()));

drop policy if exists referral_partners_update on public.referral_partners;
create policy referral_partners_update on public.referral_partners
  for update to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()))
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id()
                  and public.is_org_admin()));

drop policy if exists referral_partners_delete on public.referral_partners;
create policy referral_partners_delete on public.referral_partners
  for delete to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()));

drop policy if exists referrals_select on public.referrals;
create policy referrals_select on public.referrals
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and assigned_to = auth.uid()))));

drop policy if exists referrals_insert on public.referrals;
create policy referrals_insert on public.referrals
  for insert to authenticated
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id()
                  and (public.is_org_admin()
                       or (public.current_role_name() = 'manager'
                           and assigned_to = auth.uid()))));

drop policy if exists referrals_update on public.referrals;
create policy referrals_update on public.referrals
  for update to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and assigned_to = auth.uid()))))
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id()
                  and (public.is_org_admin()
                       or (public.current_role_name() = 'manager'
                           and assigned_to = auth.uid()))));

drop policy if exists referrals_delete on public.referrals;
create policy referrals_delete on public.referrals
  for delete to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()));

drop policy if exists referral_events_select on public.referral_events;
create policy referral_events_select on public.referral_events
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and exists (select 1 from public.referrals r
                                   where r.id = referral_events.referral_id
                                     and r.assigned_to = auth.uid())))));

drop policy if exists referral_events_insert on public.referral_events;
create policy referral_events_insert on public.referral_events
  for insert to authenticated
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id()
                  and (public.is_org_admin()
                       or (public.current_role_name() = 'manager'
                           and exists (select 1 from public.referrals r
                                        where r.id = referral_events.referral_id
                                          and r.assigned_to = auth.uid())))));

-- Events are history: no update/delete policies for authenticated
-- (service role / SQL editor only).

-- ====================== Masked view =========================================
-- Deliberately NOT security_invoker (same pattern as contracts_visible):
-- the view owner reads the base tables and the WHERE clause authorizes.
-- Reward dollars: admin, assigned manager, or the referrer themselves
-- (own referral) — never an employee, never another client/contractor.
-- Referee email/phone: admin + assigned manager only. admin_notes,
-- reward_note and the partner token hash are never exposed here.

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
       then r.reward_amount end as reward_amount,
  r.reward_status,
  r.reward_paid_at,
  r.created_at,
  r.updated_at
from public.referrals r
left join public.referral_partners p on p.id = r.partner_id
where public.is_platform_admin()
   or (r.org_id = public.current_org_id()
       and (public.is_org_admin()
            or (public.current_role_name() in ('manager','member')
                and r.assigned_to = auth.uid())))
   or p.profile_id = auth.uid();

revoke all on public.referrals_visible from public, anon;
grant select on public.referrals_visible to authenticated, service_role;

-- ====================== Guard triggers ======================================
-- updated_at stamps + non-admin immutability. Service role / SQL editor
-- (auth.uid() null) and platform/org admins bypass the locks, not stamps.

create or replace function public.referrals_guard()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_is_admin boolean;
begin
  v_is_admin := auth.uid() is null
                or public.is_service_role()
                or public.is_platform_admin()
                or (coalesce(new.org_id,
                             case when tg_op = 'UPDATE'
                                  then old.org_id end)
                      = public.current_org_id()
                    and public.is_org_admin());

  if tg_op = 'INSERT' then
    new.status := coalesce(new.status, 'new');
    new.reward_status := coalesce(new.reward_status, 'pending');
    new.created_at := coalesce(new.created_at, now());
    new.updated_at := coalesce(new.updated_at, now());
    if auth.uid() is not null and not v_is_admin then
      -- A manager creating a referral cannot preset a reward or
      -- attribute it to someone else's pipeline.
      new.reward_amount := null;
      new.reward_status := 'pending';
      new.reward_paid_at := null;
      new.reward_paid_by := null;
      new.created_by := auth.uid();
    end if;
    return new;
  end if;

  new.updated_at := now();
  if not v_is_admin then
    -- Manager (assigned) may work the pipeline and links, never the
    -- money, the attribution, or the org.
    new.org_id := old.org_id;
    new.partner_id := old.partner_id;
    new.code_used := old.code_used;
    new.reward_amount := old.reward_amount;
    new.reward_status := old.reward_status;
    new.reward_paid_at := old.reward_paid_at;
    new.reward_paid_by := old.reward_paid_by;
    new.reward_method := old.reward_method;
    new.reward_note := old.reward_note;
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;
  -- Conversion / closing stamps follow the pipeline.
  if new.status in ('converted','closed_won')
     and old.status not in ('converted','closed_won') then
    new.converted_at := coalesce(new.converted_at, now());
  end if;
  if new.status in ('closed_won','closed_lost','rejected','duplicate')
     and old.status not in ('closed_won','closed_lost','rejected',
                            'duplicate') then
    new.closed_at := coalesce(new.closed_at, now());
  end if;
  if new.reward_status = 'paid' and old.reward_status <> 'paid' then
    new.reward_paid_at := coalesce(new.reward_paid_at, now());
  end if;
  return new;
end $$;

drop trigger if exists referrals_guard_trg on public.referrals;
create trigger referrals_guard_trg
  before insert or update on public.referrals
  for each row execute function public.referrals_guard();

create or replace function public.referral_partners_guard()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.created_at := coalesce(new.created_at, now());
    new.updated_at := coalesce(new.updated_at, now());
    new.email := lower(btrim(new.email));
    new.code := upper(btrim(new.code));
    return new;
  end if;
  new.updated_at := now();
  new.email := lower(btrim(new.email));
  new.code := upper(btrim(new.code));
  return new;
end $$;

drop trigger if exists referral_partners_guard_trg
  on public.referral_partners;
create trigger referral_partners_guard_trg
  before insert or update on public.referral_partners
  for each row execute function public.referral_partners_guard();

comment on table public.referral_partners is
  'Referrers (0035): shareable code + hashed signed status token. '
  'Anon has no access; public registration is service-role API only.';
comment on table public.referrals is
  'Referrals (0035): pipeline + reward + CRM/Inbox/request/quote/'
  'contract conversion links. Employee/client/contractor read only '
  'referrals_visible (masked); manager assigned only.';
comment on view public.referrals_visible is
  'Masked referrals (0035): reward dollars admin/assigned-manager/own '
  'referrer only, referee contact admin/assigned-manager only, no '
  'admin_notes. Not security_invoker; WHERE authorizes.';

-- Verify (read-only, ivibez-test after running):
--   select count(*) from public.referral_partners;   -- 0 on fresh DB
--   select column_name from information_schema.columns
--    where table_schema='public' and table_name='referrals_visible'
--      and column_name in ('reward_amount','admin_notes');
--    -- reward_amount only (admin_notes must be absent)
--   -- As anon: select count(*) from public.referrals;  -- permission denied
--   -- As employee (member) assigned: referrals_visible rows show
--   --   reward_amount NULL, referee_email NULL; base referrals = 0 rows.
--   -- As client/contractor who referred: own rows only, own reward shown.
--   -- As manager unassigned: 0 rows; assigned: row + reward, but an
--   --   UPDATE of reward_amount is silently reverted by the guard.
-- End of 0035 referral section.

-- ===== SECTION 2: CONTRACTOR TEAM INVITES (was drafted as 0036) =====
-- 0036_contractor_team_invites.sql — contractor team invites.
--
-- NOTE FOR PARENT / MERGE: written as 0036 while another agent owns
-- 0035; renumber if needed. Nothing here depends on 0035. If 0035 (or
-- a later file) also replaces public.invitations_role_guard(), merge
-- the contractor-team block below into that version instead of
-- overwriting it. Do NOT append this to 0001 by hand — parent merges.
--
-- Org model (why this shape): organizations is the iVIbeZ org;
-- profiles.org_id + profiles.role attach a login to it ("vendor" =
-- contractor login). A contractor COMPANY is a public.contractors row
-- (org_id = the iVIbeZ org) linked to exactly one login via the unique
-- contractors.profile_id (the principal). There is no per-contractor
-- organization, and a plain vendor invitation creates a NEW
-- contractors row — a separate company. So a team invite reuses
-- invitations with contractor_id set:
--   * org_id       = the inviting contractor's org (forced server-side)
--   * role         = 'vendor' always (never admin/owner/manager/
--                    member/client/auditor/viewer/platform)
--   * contractor_team_role = 'team_member' | 'team_lead' (label inside
--                    the company; team_lead grants no extra platform
--                    rights — only the principal manages invites)
-- On accept (lib/invitations/apply.ts) the invitee gets a
-- contractor_team_members row for that company and NO new contractors
-- row; they land on /vendor/team.
--
-- Enforcement layers:
--   1. API (app/api/contractor-team/*): inviter must be role vendor +
--      principal of the contractor record; org/contractor derived
--      from that record; client-supplied org/contractor ignored.
--   2. invitations_role_guard() below: ANY writer (service role
--      included) creating/updating a contractor_id invite must keep
--      role='vendor', team_role in the allowlist, org = contractor's
--      org, and invited_by = that contractor's principal login (or an
--      org owner/admin / platform admin inviting on their behalf).
--   3. RLS: invitations writes stay owner/admin-only for direct
--      PostgREST (0015 M8 unchanged); the principal gains SELECT on
--      their own company's team invites only. contractor_team_members
--      is readable by the principal, active teammates of the same
--      company, org owner/admin and platform; direct writes are
--      owner/admin/platform only (app writes via service role after
--      its own authorization). A team member may SELECT their own
--      company's contractors row (portal company identity) — no other
--      contractor, and no write access to it.
-- Idempotent; safe to re-run. Run in ivibez-test first, then deploy
-- the app package, smoke as principal + team member, then production.
-- First line sanity: this file starts with a SQL comment, not code.


-- ============================================================================
-- 1. invitations: contractor team columns
-- ============================================================================
alter table public.invitations
  add column if not exists contractor_id uuid
    references public.contractors(id) on delete cascade,
  add column if not exists contractor_team_role text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'invitations_contractor_team_role_check'
      and conrelid = 'public.invitations'::regclass
  ) then
    alter table public.invitations
      add constraint invitations_contractor_team_role_check
      check (contractor_team_role is null
             or contractor_team_role in ('team_member','team_lead'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'invitations_contractor_team_shape_check'
      and conrelid = 'public.invitations'::regclass
  ) then
    -- Team role only on team invites, and team invites are vendor-only.
    alter table public.invitations
      add constraint invitations_contractor_team_shape_check
      check ((contractor_id is null and contractor_team_role is null)
             or (contractor_id is not null
                 and contractor_team_role in ('team_member','team_lead')
                 and role = 'vendor'));
  end if;
end $$;

comment on column public.invitations.contractor_id is
  'Contractor team invite (0036): company being joined. Null = ordinary org invitation. On accept no new contractors row is created; see contractor_team_members.';
comment on column public.invitations.contractor_team_role is
  'Scoped team role for contractor team invites: team_member | team_lead. Profile role is always vendor.';

create index if not exists idx_invitations_contractor
  on public.invitations (contractor_id, created_at desc)
  where contractor_id is not null;


-- ============================================================================
-- 2. contractor_team_members
-- ============================================================================
create table if not exists public.contractor_team_members (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  contractor_id uuid not null references public.contractors(id) on delete cascade,
  profile_id uuid references public.profiles(id) on delete set null,
  email text not null,
  team_role text not null default 'team_member'
    check (team_role in ('team_member','team_lead')),
  status text not null default 'active'
    check (status in ('active','removed')),
  invited_by uuid,
  invitation_id uuid references public.invitations(id) on delete set null,
  joined_at timestamptz,
  created_at timestamptz default now() not null,
  updated_at timestamptz default now() not null
);

comment on table public.contractor_team_members is
  'Logins that belong to a contractor company as team members (0036). The principal login stays on contractors.profile_id and is not duplicated here. One active membership per login.';

-- One active company per login; one active row per company+email.
create unique index if not exists uq_contractor_team_members_active_profile
  on public.contractor_team_members (profile_id)
  where profile_id is not null and status = 'active';
create unique index if not exists uq_contractor_team_members_active_email
  on public.contractor_team_members (contractor_id, lower(email))
  where status = 'active';
create index if not exists idx_contractor_team_members_contractor
  on public.contractor_team_members (contractor_id, status);
create index if not exists idx_contractor_team_members_org
  on public.contractor_team_members (org_id, status);

drop trigger if exists trg_contractor_team_members_updated_at
  on public.contractor_team_members;
create trigger trg_contractor_team_members_updated_at
  before update on public.contractor_team_members
  for each row execute function public.set_updated_at();


-- ============================================================================
-- 3. Helpers (security definer so RLS policies do not recurse)
-- ============================================================================
create or replace function public.is_contractor_principal(p_contractor_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_contractor_id is not null and auth.uid() is not null and exists (
    select 1 from public.contractors c
    where c.id = p_contractor_id
      and c.profile_id = auth.uid())
$$;

create or replace function public.is_contractor_team_member(p_contractor_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_contractor_id is not null and auth.uid() is not null and exists (
    select 1 from public.contractor_team_members m
    where m.contractor_id = p_contractor_id
      and m.profile_id = auth.uid()
      and m.status = 'active')
$$;

revoke all on function public.is_contractor_principal(uuid),
  public.is_contractor_team_member(uuid) from public;
grant execute on function public.is_contractor_principal(uuid),
  public.is_contractor_team_member(uuid) to authenticated, service_role;


-- ============================================================================
-- 4. contractor_team_members guard: org/profile consistency for any writer
-- ============================================================================
create or replace function public.contractor_team_members_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_contractor_org uuid;
  v_principal uuid;
begin
  select c.org_id, c.profile_id into v_contractor_org, v_principal
  from public.contractors c
  where c.id = new.contractor_id;
  if v_contractor_org is null then
    raise exception 'contractor team member: contractor has no organization'
      using errcode = '23503';
  end if;
  if new.org_id is distinct from v_contractor_org then
    raise exception 'contractor team member org_id must match the contractor organization'
      using errcode = '42501';
  end if;
  -- The principal is not also a team member of their own (or any)
  -- company via this table.
  if new.profile_id is not null and new.status = 'active'
     and exists (select 1 from public.contractors c
                 where c.profile_id = new.profile_id) then
    raise exception 'a contractor principal login cannot be a team member'
      using errcode = '42501';
  end if;
  -- An active member's profile must be a vendor in the same org.
  if new.profile_id is not null and new.status = 'active' and not exists (
    select 1 from public.profiles p
    where p.id = new.profile_id
      and p.org_id = new.org_id
      and p.role = 'vendor'
  ) then
    raise exception 'contractor team member profile must be a vendor in the same organization'
      using errcode = '42501';
  end if;
  new.email := lower(btrim(new.email));
  return new;
end $$;

revoke all on function public.contractor_team_members_guard() from public;
drop trigger if exists trg_contractor_team_members_guard
  on public.contractor_team_members;
create trigger trg_contractor_team_members_guard
  before insert or update on public.contractor_team_members
  for each row execute function public.contractor_team_members_guard();


-- ============================================================================
-- 5. RLS: contractor_team_members + scoped reads elsewhere
-- ============================================================================
alter table public.contractor_team_members enable row level security;
grant select, insert, update, delete on public.contractor_team_members
  to authenticated;
grant all on public.contractor_team_members to service_role;

drop policy if exists contractor_team_members_select on public.contractor_team_members;
create policy contractor_team_members_select on public.contractor_team_members
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or public.is_contractor_principal(contractor_id)
         or public.is_contractor_team_member(contractor_id));

-- Direct writes: org owner/admin or platform only. The app's team
-- invite/accept writes use the service role after API authorization;
-- a vendor login cannot insert itself (or anyone) via PostgREST.
drop policy if exists contractor_team_members_insert on public.contractor_team_members;
create policy contractor_team_members_insert on public.contractor_team_members
  for insert to authenticated
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin()));

drop policy if exists contractor_team_members_update on public.contractor_team_members;
create policy contractor_team_members_update on public.contractor_team_members
  for update to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()))
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin()));

drop policy if exists contractor_team_members_delete on public.contractor_team_members;
create policy contractor_team_members_delete on public.contractor_team_members
  for delete to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()));

-- Principal reads their own company's team invites (incl. pending).
-- Additive permissive policy; 0030 hardening_invitations_select and
-- invitations_select_invitee are unchanged. No vendor write policy:
-- create/resend/revoke go through the API.
drop policy if exists invitations_select_contractor_principal on public.invitations;
create policy invitations_select_contractor_principal on public.invitations
  for select to authenticated
  using (contractor_id is not null
         and public.is_contractor_principal(contractor_id));

-- Team member reads their own company's contractors row (company
-- identity in the portal). Additive; visibility_contractors_* (0016)
-- unchanged, and no update policy is added for team members.
drop policy if exists contractors_select_team_member on public.contractors;
create policy contractors_select_team_member on public.contractors
  for select to authenticated
  using (public.is_contractor_team_member(id));


-- ============================================================================
-- 6. invitations_role_guard(): 0015 version + contractor-team block
--    (block marked 0036; merge it if another migration rewrites this)
-- ============================================================================
create or replace function public.invitations_role_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_contractor_org uuid;
  v_principal uuid;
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
  -- Legacy owner-role rows can still be revoked/expired untouched.
  if new.role = 'owner'
     and (tg_op = 'INSERT' or old.role is distinct from 'owner') then
    raise exception 'owner role cannot be granted by invitation'
      using errcode = '42501';
  end if;

  -- 0036 contractor team invite shape, enforced for EVERY writer
  -- (service role included): vendor-only, team-role allowlist, org is
  -- the contractor's org, and the inviter is that contractor's
  -- principal login — or an org owner/admin / platform admin inviting
  -- on the company's behalf. This is what stops a team invite from
  -- being pointed at another company/org or escalated to a staff role
  -- even if an API check is bypassed or buggy. Resend/revoke/accept
  -- updates keep contractor_id/invited_by unchanged and pass through.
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

  -- Authorization for direct signed-in writes. Service role / SQL editor
  -- (auth.uid() null) and platform admin bypass; their routes enforce
  -- the same rules in code. NOTE: a vendor principal still cannot write
  -- invitations directly (not org admin) — team invites go through
  -- /api/contractor-team, which uses the service role after checking
  -- the caller is the principal. The 0036 block above still binds it.
  if auth.uid() is not null
     and not public.is_service_role()
     and not public.is_platform_admin() then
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
    -- Granting 'admin' (insert, or promoting an invite to admin) is
    -- owner-only. Admins may invite/revoke/resend below admin, and may
    -- resend/revoke an existing admin invite without changing its role.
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


-- ============================================================================
-- Verify (read-only; run by hand after applying)
-- ============================================================================
-- select column_name from information_schema.columns
-- where table_schema = 'public' and table_name = 'invitations'
--   and column_name in ('contractor_id','contractor_team_role');
-- select count(*) from public.contractor_team_members;  -- 0 at first
-- select policyname, cmd from pg_policies
-- where schemaname = 'public'
--   and tablename in ('contractor_team_members','invitations','contractors')
-- order by tablename, policyname;
-- As a vendor principal JWT: select count(*) from contractor_team_members
--   -- only own company; insert into invitations (...) must fail (RLS).
-- As a team-member JWT: select company_name from contractors
--   -- only own company row; other contractors invisible.

-- ===== SECTION 3: CONTRACTOR ISOLATION (was drafted as 0037) =====
-- ============================================================================
-- 0037_contractor_isolation.sql — CONTRACTOR ISOLATION section.
-- (Parent renumbers/merges with 0035 referral + 0036 contractor team
-- invites; run AFTER 0034, 0035 and 0036. Do not append to 0001 by
-- hand — parent merges. Idempotent; safe to re-run. Run in
-- ivibez-test first, smoke as contractor/client/manager/employee,
-- then production.)
--
-- Rule: a contractor login sees ONLY their own contract, assignments,
-- documents, payouts and progress (+ profile/team). Never:
--   * other contractors/companies or anything related to them,
--   * admin messages/inbox — even when their contract is linked to a
--     service request/message/proposal/invoice,
--   * proposals (no "shared with you" anywhere in the contractor
--     portal; proposals_client_visible now excludes contractors),
--   * quotes, invoices, service requests, CRM, client documents,
--     reports — even when the same person/email is also recorded as
--     the client on those rows (dual identity resolves to contractor
--     isolation, not client access).
-- Staff accounts (owner/admin/manager/member, platform admin) are
-- NOT contractor-isolated even with a contractor roster row: admin
-- all / manager assigned / employee no dollars still govern them.
--
-- Who is a contractor login (public.is_contractor_login, mirrors
-- lib/contractors/isolation.ts): non-staff, non-platform-admin, and
-- role vendor/contractor, OR a contractors roster row linked to the
-- login or matching its email, OR an active contractor_team_members
-- row (0036) for the login/email.
--
-- Existing claimed links (inbox profile_id, client_id, ...) are NOT
-- deleted; access through them is revoked by the policies/views
-- below. App-layer fixes ship in the same package (nav/route
-- allowlist, global search staff-only, claim no longer claims
-- inbox/CRM/client records for contractors, signed client links
-- never issued/resolved for contractor emails, notifications
-- filtered).
-- First line sanity: this file starts with a SQL comment, not code.
-- ============================================================================


-- ============================================================================
-- 1. Helpers
-- ============================================================================
create or replace function public.is_contractor_login()
returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null
     and not public.is_platform_admin()
     and coalesce(public.current_role_name(), '') not in
         ('owner','admin','super_admin','manager','member')
     and (
       coalesce(public.current_role_name(), '') in ('vendor','contractor')
       or exists (select 1 from public.contractors ct
                   where ct.profile_id = auth.uid())
       or exists (select 1 from public.contractors ct
                   join public.profiles p on p.id = auth.uid()
                   where ct.email is not null and btrim(ct.email) <> ''
                     and lower(ct.email) = lower(coalesce(p.email, '')))
       or exists (select 1 from public.contractor_team_members m
                   where m.status = 'active'
                     and m.profile_id = auth.uid())
       or exists (select 1 from public.contractor_team_members m
                   join public.profiles p on p.id = auth.uid()
                   where m.status = 'active'
                     and lower(m.email) = lower(coalesce(p.email, '')))
     )
$$;

-- Is this profile a staff login (for shared-contract authorship
-- checks: a contractor may see staff-authored progress/milestones/
-- documents on their own contract, never another contractor's)?
create or replace function public.is_staff_profile(p_profile_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_profile_id is not null and (
    exists (select 1 from public.profiles p
             where p.id = p_profile_id
               and p.role in ('owner','admin','super_admin','manager','member'))
    or exists (select 1 from public.platform_admins a
                where a.user_id = p_profile_id)
    or exists (select 1 from public.app_admins a
                where a.user_id = p_profile_id)
    or exists (select 1 from public.admin_users a
                where a.user_id = p_profile_id))
$$;

-- Contractor authorship gate for shared-contract subrecords: for a
-- contractor login, only rows authored by themselves, staff, or
-- nobody (system/admin-seeded) are visible.
create or replace function public.contractor_may_see_author(p_author_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select not public.is_contractor_login()
      or p_author_id is null
      or p_author_id = auth.uid()
      or public.is_staff_profile(p_author_id)
$$;

revoke all on function public.is_contractor_login(),
  public.is_staff_profile(uuid),
  public.contractor_may_see_author(uuid) from public;
grant execute on function public.is_contractor_login(),
  public.is_staff_profile(uuid),
  public.contractor_may_see_author(uuid)
  to authenticated, service_role;

-- The contract's contractor now includes an active team member of
-- the contract's contractor company (0036), so a team login sees
-- its own company's contract/progress — and nothing else changes:
-- payouts/documents/assignments stay principal-only (their policies
-- key on contractors.profile_id), and agreed_payout_amount below is
-- principal/vendor only.
create or replace function public.is_contract_contractor(p_contract_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_contract_id is not null and auth.uid() is not null and exists (
    select 1 from public.contracts c
    where c.id = p_contract_id
      and (c.vendor_id = auth.uid()
           or exists (select 1 from public.contractors ct
                      where ct.id = c.contractor_id
                        and ct.profile_id = auth.uid())
           or exists (select 1 from public.contractor_team_members m
                      where m.contractor_id = c.contractor_id
                        and m.profile_id = auth.uid()
                        and m.status = 'active')))
$$;

-- A contractor is never "the client" for access purposes, even when
-- contracts.client_id points at their login. This closes client
-- progress/milestones/scope price impact/kickoff/invoice-schedule
-- access for dual-identity contractors in one place.
create or replace function public.is_contract_client(p_contract_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_contract_id is not null and auth.uid() is not null
     and not public.is_contractor_login()
     and exists (
       select 1 from public.contracts c
       where c.id = p_contract_id
         and c.client_id = auth.uid())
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
           or (c.client_id = auth.uid()
               and not public.is_contractor_login())
           or public.is_contract_contractor(c.id)))
$$;

create or replace function public.can_access_service_request(p_request_id uuid)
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
           or (not public.is_contractor_login()
               and coalesce(public.current_role_name(), 'client')
                   not in ('member','vendor','contractor','manager','auditor')
               and (r.submitted_by = auth.uid()
                    or r.user_id = auth.uid()
                    or r.client_id = auth.uid()))))
$$;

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
               and not public.is_contractor_login())))
$$;

revoke all on function public.is_contract_contractor(uuid),
  public.is_contract_client(uuid),
  public.can_access_contract(uuid),
  public.can_access_service_request(uuid),
  public.can_access_invoice(uuid) from public;
grant execute on function public.is_contract_contractor(uuid),
  public.is_contract_client(uuid),
  public.can_access_contract(uuid),
  public.can_access_service_request(uuid),
  public.can_access_invoice(uuid) to authenticated, service_role;


-- ============================================================================
-- 2. contracts_visible: no client branch for contractors; related
--    record ids / client identity / other-contractor ids masked.
--    Column order/types identical to 0034 (create-or-replace safe).
-- ============================================================================
create or replace view public.contracts_visible as
select
  c.id,
  c.org_id,
  case when public.is_contractor_login() then null
       else c.owner_id end as owner_id,
  case when public.is_contractor_login()
            and c.vendor_id is distinct from auth.uid()
       then null else c.vendor_id end as vendor_id,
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
       else c.source_crm_contact_id end as source_crm_contact_id,
  case when public.is_contractor_login() then null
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
       then null else c.contractor_id end as contractor_id,
  case when public.is_platform_admin()
         or (c.org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and c.owner_id = auth.uid())))
         or (c.client_id = auth.uid()
             and not public.is_contractor_login())
       then c.client_email end as client_email,
  case when public.is_contractor_login() then null
       else c.client_approval_status end as client_approval_status,
  case when public.is_contractor_login() then null
       else c.client_approved_at end as client_approved_at,
  case when public.is_contractor_login() then null
       else c.client_approval_note end as client_approval_note,
  case when public.is_contractor_login() then null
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
    -- Agreed payout: the contractor PRINCIPAL / vendor login only.
    -- A team member sees the contract and progress, not the
    -- company's agreed payout.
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
  end as agreed_payout_amount
from public.contracts c
where public.is_platform_admin()
   or (c.org_id = public.current_org_id() and public.is_org_admin())
   or (c.org_id = public.current_org_id()
       and public.current_role_name() in ('manager','member')
       and c.owner_id = auth.uid())
   or c.vendor_id = auth.uid()
   or (c.client_id = auth.uid()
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
  'Contract read/write path (0034 amounts + 0037 contractor isolation): final_amount/contractor_cost_amount/original_budget_amount only platform/org admin + assigned manager; agreed_payout_amount is the contractor principal/vendor own agreed payout; a contractor login never enters via client_id and never sees client identity/email, proposal/request/CRM/quote links, owner or another contractor''s ids. INSTEAD OF trigger handles writes.';


-- ============================================================================
-- 3. Proposals: contractors never see proposals, shared or otherwise
-- ============================================================================
create or replace view public.proposals_client_visible as
select
  p.id,
  p.title,
  p.agency,
  p.solicitation_number,
  p.status,
  p.due_at,
  p.client_approval_status,
  p.client_approved_at,
  p.created_at,
  p.updated_at
from public.proposals p
where auth.uid() is not null
  and not public.is_contractor_login()
  and (p.client_profile_id = auth.uid()
       or (p.client_email is not null
           and btrim(p.client_email) <> ''
           and lower(p.client_email) = lower(coalesce(
             (select email from public.profiles where id = auth.uid()), ''))));

revoke all on public.proposals_client_visible from public, anon;
grant select on public.proposals_client_visible
  to authenticated, service_role;

comment on view public.proposals_client_visible is
  'Client-safe proposal read path (0031 + 0037 contractor isolation): genuine clients only, own rows, summary columns only. Contractor logins get zero rows even when recorded as the proposal client.';


-- ============================================================================
-- 4. Inbox: a claimed profile link never gives a contractor (or any
--    non-manager) admin messages. Admin all; assigned manager only
--    for messages linked to their records (0034); genuine client
--    own claimed rows.
-- ============================================================================
drop policy if exists visibility_inbox_messages_select
  on public.inbox_messages;
create policy visibility_inbox_messages_select
  on public.inbox_messages
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or (profile_id = auth.uid()
             and not public.is_contractor_login()
             and coalesce(public.current_role_name(), 'client')
                 not in ('member','vendor','contractor','auditor'))
         or (org_id = public.current_org_id()
             and public.current_role_name() = 'manager'
             and (public.can_access_contract_values(contract_id)
                  or exists (select 1 from public.service_requests r
                              where r.id = service_request_id
                                and r.assigned_to = auth.uid())
                  or exists (select 1 from public.proposals pr
                              where pr.id = proposal_id
                                and pr.owner_id = auth.uid())
                  or exists (select 1 from public.invoices i
                              where i.id = invoice_id
                                and i.assigned_to = auth.uid())
                  or exists (select 1 from public.crm_contacts cc
                              where cc.id = crm_contact_id
                                and cc.owner_id = auth.uid())
                  or exists (select 1 from public.seller_leads sl
                              where sl.id = seller_lead_id
                                and sl.assigned_to = auth.uid()))));


-- ============================================================================
-- 5. Service requests: view WHERE own/client branch closed to
--    contractors (and aligned with the 0034 base policy for
--    member/manager/auditor). Column order/types identical to 0034.
-- ============================================================================
drop policy if exists visibility_service_requests_select
  on public.service_requests;
create policy visibility_service_requests_select
  on public.service_requests
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and assigned_to = auth.uid())))
         or (not public.is_contractor_login()
             and coalesce(public.current_role_name(), 'client')
                 not in ('member','vendor','contractor','manager','auditor')
             and (submitted_by = auth.uid()
                  or user_id = auth.uid()
                  or client_id = auth.uid())));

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
         or (not public.is_contractor_login()
             and coalesce(public.current_role_name(), 'client')
                 not in ('member','vendor','contractor','manager','auditor')
             and (r.submitted_by = auth.uid()
                  or r.user_id = auth.uid()
                  or r.client_id = auth.uid()))
       then r.budget_amount end as budget_amount,
  r.crm_contact_id
from public.service_requests r
where public.is_platform_admin()
   or (r.org_id = public.current_org_id() and public.is_org_admin())
   or (r.org_id = public.current_org_id()
       and public.current_role_name() in ('manager', 'member')
       and r.assigned_to = auth.uid())
   or (not public.is_contractor_login()
       and coalesce(public.current_role_name(), 'client')
           not in ('member','vendor','contractor','manager','auditor')
       and (r.submitted_by = auth.uid()
            or r.user_id = auth.uid()
            or r.client_id = auth.uid()));

revoke all on public.service_requests_visible from public, anon;
grant select, insert, update, delete
  on public.service_requests_visible to authenticated, service_role;


-- ============================================================================
-- 6. Quotes / invoices / client documents / reports / deals:
--    client branch closed to contractor logins (0034 only excluded
--    the vendor ROLE; a roster/team contractor with role client
--    slipped through).
-- ============================================================================
drop policy if exists invoices_select on public.invoices;
create policy invoices_select on public.invoices
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or (org_id = public.current_org_id()
             and public.current_role_name() = 'manager'
             and (assigned_to = auth.uid()
                  or public.can_access_contract_values(contract_id)))
         or (client_profile_id = auth.uid()
             and not public.is_contractor_login()
             and coalesce(public.current_role_name(), 'client')
                 not in ('member','vendor','contractor','manager','auditor')));

drop policy if exists client_quotes_select on public.client_quotes;
create policy client_quotes_select on public.client_quotes
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and (assigned_to = auth.uid()
                           or public.can_access_contract_values(contract_id)
                           or exists (select 1
                                        from public.service_requests r
                                       where r.id = service_request_id
                                         and r.assigned_to = auth.uid())))))
         or (status in ('sent','approved','declined','expired','converted')
             and not public.is_contractor_login()
             and coalesce(public.current_role_name(), 'client')
                 not in ('member','vendor','contractor','manager','auditor')
             and (client_id = auth.uid()
                  or (client_email is not null
                      and btrim(client_email) <> ''
                      and lower(client_email) = lower(coalesce(
                        (select p.email from public.profiles p
                          where p.id = auth.uid()), ''))))));

drop policy if exists client_documents_select on public.client_documents;
drop policy if exists visibility_client_documents_select
  on public.client_documents;
create policy client_documents_select on public.client_documents
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or (public.current_role_name() in ('manager', 'member')
             and public.can_access_contract(contract_id))
         or (client_visible
             and not public.is_contractor_login()
             and (client_id = auth.uid()
                  or (client_email is not null
                      and lower(client_email) = lower(coalesce(
                        (select email from public.profiles
                          where id = auth.uid()), ''))))));

-- Client-document writes: a contractor cannot create/edit/delete
-- client documents through the client branch either.
drop policy if exists visibility_client_documents_insert
  on public.client_documents;
create policy visibility_client_documents_insert
  on public.client_documents
  for insert to authenticated
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin())
              or (public.current_role_name() in ('manager','member')
                  and created_by = auth.uid()
                  and public.can_access_contract(contract_id))
              or (not public.is_contractor_login()
                  and client_id = auth.uid() and created_by = auth.uid()
                  and (org_id is null
                       or org_id = public.current_org_id())));

drop policy if exists visibility_client_documents_update
  on public.client_documents;
create policy visibility_client_documents_update
  on public.client_documents
  for update to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or (public.current_role_name() in ('manager','member')
             and public.can_access_contract(contract_id))
         or (not public.is_contractor_login()
             and client_id = auth.uid() and created_by = auth.uid()))
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin())
              or (public.current_role_name() in ('manager','member')
                  and public.can_access_contract(contract_id))
              or (not public.is_contractor_login()
                  and client_id = auth.uid() and created_by = auth.uid()
                  and (org_id is null
                       or org_id = public.current_org_id())));

drop policy if exists visibility_client_documents_delete
  on public.client_documents;
create policy visibility_client_documents_delete
  on public.client_documents
  for delete to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or (not public.is_contractor_login()
             and client_id = auth.uid() and created_by = auth.uid()));

drop policy if exists visibility_reports_select on public.reports;
create policy visibility_reports_select on public.reports
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or (org_id = public.current_org_id()
             and public.current_role_name() in ('manager','auditor')
             and generated_by = auth.uid())
         or (client_id = auth.uid()
             and not public.is_contractor_login()));

drop policy if exists visibility_deals_select on public.deals;
create policy visibility_deals_select on public.deals
  for select to authenticated
  using (public.is_platform_admin()
         or (user_id = auth.uid()
             and not public.is_contractor_login()));
drop policy if exists visibility_deals_insert on public.deals;
create policy visibility_deals_insert on public.deals
  for insert to authenticated
  with check (public.is_platform_admin()
              or (user_id = auth.uid()
                  and not public.is_contractor_login()));
drop policy if exists visibility_deals_update on public.deals;
create policy visibility_deals_update on public.deals
  for update to authenticated
  using (public.is_platform_admin()
         or (user_id = auth.uid()
             and not public.is_contractor_login()))
  with check (public.is_platform_admin()
              or (user_id = auth.uid()
                  and not public.is_contractor_login()));
drop policy if exists visibility_deals_delete on public.deals;
create policy visibility_deals_delete on public.deals
  for delete to authenticated
  using (public.is_platform_admin()
         or (user_id = auth.uid()
             and not public.is_contractor_login()));


-- ============================================================================
-- 7. Organizations: org-less discovery must not let a contractor
--    enumerate companies. Own org / platform unchanged. (A genuine
--    client still on the default vendor role loses discovery until
--    claim promotes them to client — see app claim fix.)
-- ============================================================================
drop policy if exists hardening_organizations_select
  on public.organizations;
create policy hardening_organizations_select on public.organizations
  for select to authenticated
  using (public.is_platform_admin()
         or id = public.current_org_id()
         or (public.current_org_id() is null
             and not public.is_contractor_login()));


-- ============================================================================
-- 8. Contractors roster: email match shows at most ONE row — the
--    earliest UNCLAIMED record for that email, and only when the
--    login has no linked roster row and no team membership. Two
--    companies sharing a contact email no longer see each other.
--    (contractors_select_team_member from 0036 is untouched: a team
--    member still sees only their own company.)
-- ============================================================================
-- Email-claim branch lives in a SECURITY DEFINER helper: subqueries
-- against contractors inside its own SELECT policy recurse infinitely
-- ("infinite recursion detected in policy for relation contractors").
-- Fixed in place here and as standalone migration 0036 for databases
-- that already ran the original 0035.
create or replace function public.contractor_email_claim_visible(
  p_contractor_id uuid,
  p_profile_id uuid,
  p_email text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null
     and p_profile_id is null
     and lower(coalesce(p_email, '')) <> ''
     and lower(coalesce(p_email, '')) = lower(coalesce(
           (select p.email from public.profiles p
             where p.id = auth.uid()), ''))
     and not exists (select 1 from public.contractors mine
                      where mine.profile_id = auth.uid())
     and not exists (select 1
                       from public.contractor_team_members m
                      where m.profile_id = auth.uid()
                        and m.status = 'active')
     and p_contractor_id = (select c2.id from public.contractors c2
                             where c2.profile_id is null
                               and lower(coalesce(c2.email, '')) =
                                   lower(coalesce(
                                     (select p2.email from public.profiles p2
                                       where p2.id = auth.uid()), ''))
                             order by c2.created_at asc, c2.id asc
                             limit 1)
$$;

revoke all on function
  public.contractor_email_claim_visible(uuid, uuid, text) from public;
grant execute on function
  public.contractor_email_claim_visible(uuid, uuid, text)
  to authenticated, service_role;

drop policy if exists visibility_contractors_select on public.contractors;
create policy visibility_contractors_select on public.contractors
  for select to authenticated
  using (public.is_platform_admin()
         or profile_id = auth.uid()
         or (org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and created_by = auth.uid())))
         or public.contractor_email_claim_visible(id, profile_id, email));


-- ============================================================================
-- 9. Notifications: old proposal/invoice/quote/request/inbox rows
--    are invisible to a contractor recipient (mirrors
--    contractorNotificationAllowed in lib/permissions/roles.ts;
--    createNotifications drops new ones). Own contract/assignment/
--    payout/document/agreement/referral notifications still show.
-- ============================================================================
drop policy if exists notifications_select on public.notifications;
create policy notifications_select on public.notifications
  for select to authenticated
  using (public.is_platform_admin()
         or (user_id = auth.uid()
             and (not public.is_contractor_login()
                  or (
                    coalesce(type,'') not like '%\_access\_link' escape '\'
                    and coalesce(type,'') !~ '^(proposal|invoice|quote|service_request|inbox|client_document|document_shared|crm|seller|membership|timesheet|expense|payment_received)'
                    and (related_type is null
                         or related_type in ('contract','contractor',
                              'contractor_assignment','contract_payment',
                              'vendor_payment','contractor_document',
                              'contractor_agreement','referral',
                              'referral_partner'))
                    and (link is null
                         or link ~ '^/(contractor|vendor|notifications|settings/profile|referrals?)(/|$|\?|#)'
                         or (related_type = 'contract'
                             and (link like '/contracts/%'
                                  or link = '/client'
                                  or link like '/client/%')))
                    and (related_type is not null
                         or (coalesce(title,'') || ' ' || coalesce(body,''))
                            !~* '\m(proposal|invoice|quote|inbox|service request|client document)\M')
                  ))));


-- ============================================================================
-- 10. Shared-contract subrecords: on a contract with several
--     contractors, each contractor sees only their own + staff +
--     system rows — never another contractor's progress, photos,
--     milestones, scope requests, completion files or activity.
--     Staff/client visibility unchanged (client via is_contract_client,
--     which now excludes contractors).
-- ============================================================================
drop policy if exists contract_progress_updates_select
  on public.contract_progress_updates;
create policy contract_progress_updates_select
  on public.contract_progress_updates
  for select to authenticated
  using ((public.can_view_internal_contract_progress(contract_id)
          and public.contractor_may_see_author(author_id))
         or (client_visible
             and public.is_contract_client(contract_id)));

create or replace function public.can_view_contract_progress_update(
  p_update_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_update_id is not null and exists (
    select 1 from public.contract_progress_updates u
    where u.id = p_update_id
      and ((public.can_view_internal_contract_progress(u.contract_id)
            and public.contractor_may_see_author(u.author_id))
           or (u.client_visible
               and public.is_contract_client(u.contract_id))))
$$;
revoke all on function public.can_view_contract_progress_update(uuid)
  from public;
grant execute on function public.can_view_contract_progress_update(uuid)
  to authenticated, service_role;

drop policy if exists contract_milestones_select
  on public.contract_milestones;
create policy contract_milestones_select
  on public.contract_milestones
  for select to authenticated
  using ((public.can_view_internal_contract_progress(contract_id)
          and public.contractor_may_see_author(created_by))
         or (client_visible
             and public.is_contract_client(contract_id)));

-- Scope changes: base rows already own/values/client-approved; the
-- progress view now applies the same authorship gate and masks the
-- requester/decider identity for contractors.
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
             and public.is_contract_client(s.contract_id))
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
  'Scope-change progress read path (0034 amounts + 0037 contractor isolation): a contractor sees only own/staff/system scope rows on their contract, price_impact masked unless admin/assigned manager/client-approved, contract_amount_before/after admin/assigned manager only.';

-- Completion documents / submissions / deliverables.
drop policy if exists visibility_contract_completion_documents_select
  on public.contract_completion_documents;
create policy visibility_contract_completion_documents_select
  on public.contract_completion_documents
  for select to authenticated
  using ((public.can_access_contract(contract_id)
          and public.contractor_may_see_author(uploaded_by))
         or uploaded_by = auth.uid());
drop policy if exists visibility_contract_completion_documents_insert
  on public.contract_completion_documents;
create policy visibility_contract_completion_documents_insert
  on public.contract_completion_documents
  for insert to authenticated
  with check ((public.can_access_contract(contract_id)
               and (not public.is_contractor_login()
                    or uploaded_by = auth.uid()))
              or uploaded_by = auth.uid());
drop policy if exists visibility_contract_completion_documents_update
  on public.contract_completion_documents;
create policy visibility_contract_completion_documents_update
  on public.contract_completion_documents
  for update to authenticated
  using ((public.can_access_contract(contract_id)
          and public.contractor_may_see_author(uploaded_by))
         or uploaded_by = auth.uid())
  with check ((public.can_access_contract(contract_id)
               and (not public.is_contractor_login()
                    or uploaded_by = auth.uid()))
              or uploaded_by = auth.uid());

drop policy if exists visibility_contract_completion_submissions_select
  on public.contract_completion_submissions;
create policy visibility_contract_completion_submissions_select
  on public.contract_completion_submissions
  for select to authenticated
  using ((public.can_access_contract(contract_id)
          and public.contractor_may_see_author(submitted_by))
         or submitted_by = auth.uid());
drop policy if exists visibility_contract_completion_submissions_insert
  on public.contract_completion_submissions;
create policy visibility_contract_completion_submissions_insert
  on public.contract_completion_submissions
  for insert to authenticated
  with check ((public.can_access_contract(contract_id)
               and (not public.is_contractor_login()
                    or submitted_by = auth.uid()))
              or submitted_by = auth.uid());
drop policy if exists visibility_contract_completion_submissions_update
  on public.contract_completion_submissions;
create policy visibility_contract_completion_submissions_update
  on public.contract_completion_submissions
  for update to authenticated
  using ((public.can_access_contract(contract_id)
          and public.contractor_may_see_author(submitted_by))
         or submitted_by = auth.uid())
  with check ((public.can_access_contract(contract_id)
               and (not public.is_contractor_login()
                    or submitted_by = auth.uid()))
              or submitted_by = auth.uid());

drop policy if exists visibility_contract_deliverables_select
  on public.contract_deliverables;
create policy visibility_contract_deliverables_select
  on public.contract_deliverables
  for select to authenticated
  using ((public.can_access_contract(contract_id)
          and public.contractor_may_see_author(uploaded_by))
         or uploaded_by = auth.uid());
drop policy if exists visibility_contract_deliverables_insert
  on public.contract_deliverables;
create policy visibility_contract_deliverables_insert
  on public.contract_deliverables
  for insert to authenticated
  with check ((public.can_access_contract(contract_id)
               and (not public.is_contractor_login()
                    or uploaded_by = auth.uid()))
              or uploaded_by = auth.uid());
drop policy if exists visibility_contract_deliverables_update
  on public.contract_deliverables;
create policy visibility_contract_deliverables_update
  on public.contract_deliverables
  for update to authenticated
  using ((public.can_access_contract(contract_id)
          and public.contractor_may_see_author(uploaded_by))
         or uploaded_by = auth.uid())
  with check ((public.can_access_contract(contract_id)
               and (not public.is_contractor_login()
                    or uploaded_by = auth.uid()))
              or uploaded_by = auth.uid());

-- Activity: contractor sees own/staff/system activity only, and
-- never another person's email. Amount masking from 0034 kept.
create or replace view public.contract_activity_visible as
select
  a.id,
  a.contract_id,
  a.activity_type,
  case when public.contractor_may_see_author(a.actor_id)
       then a.actor_id end as actor_id,
  case when public.can_access_contract_values(a.contract_id)
            or a.actor_id = auth.uid()
       then a.actor_email end as actor_email,
  case when public.can_access_contract_values(a.contract_id)
       then a.note end as note,
  case when public.can_access_contract_values(a.contract_id)
       then a.details end as details,
  case when public.can_access_contract_values(a.contract_id)
       then a.metadata
       else coalesce(a.metadata, '{}'::jsonb)
            - 'price_impact' - 'contract_amount_before'
            - 'contract_amount_after' - 'final_amount'
            - 'amount' - 'total' - 'budget' - 'profit'
  end as metadata,
  a.created_at
from public.contract_activity a
where (public.can_access_contract(a.contract_id)
       and public.contractor_may_see_author(a.actor_id))
   or a.actor_id = auth.uid();

revoke all on public.contract_activity_visible from public, anon;
grant select on public.contract_activity_visible
  to authenticated, service_role;

-- Kickoff / compliance: contractor-visible rows assigned to another
-- contractor are hidden. (proposal_id on an allowed row remains a
-- bare uuid — RLS cannot mask columns; see residual risk note.)
drop policy if exists kickoff_checklist_select
  on public.contract_kickoff_checklist;
create policy kickoff_checklist_select
  on public.contract_kickoff_checklist
  for select to authenticated
  using (public.is_contract_staff(contract_id)
         or (contractor_visible
             and public.is_contract_contractor(contract_id)
             and public.contractor_may_see_author(assigned_to))
         or (client_visible
             and public.is_contract_client(contract_id)));
drop policy if exists kickoff_checklist_update
  on public.contract_kickoff_checklist;
create policy kickoff_checklist_update
  on public.contract_kickoff_checklist
  for update to authenticated
  using (public.can_manage_contract_ops(contract_id)
         or public.is_contract_staff(contract_id)
         or (contractor_visible
             and public.is_contract_contractor(contract_id)
             and public.contractor_may_see_author(assigned_to)))
  with check (public.can_manage_contract_ops(contract_id)
         or public.is_contract_staff(contract_id)
         or (contractor_visible
             and public.is_contract_contractor(contract_id)
             and public.contractor_may_see_author(assigned_to)));

drop policy if exists compliance_obligations_select
  on public.contract_compliance_obligations;
create policy compliance_obligations_select
  on public.contract_compliance_obligations
  for select to authenticated
  using (public.is_contract_staff(contract_id)
         or (contractor_visible
             and public.is_contract_contractor(contract_id)
             and public.contractor_may_see_author(assigned_to))
         or (client_visible
             and public.is_contract_client(contract_id)));
drop policy if exists compliance_obligations_update
  on public.contract_compliance_obligations;
create policy compliance_obligations_update
  on public.contract_compliance_obligations
  for update to authenticated
  using (public.can_manage_contract_ops(contract_id)
         or public.is_contract_staff(contract_id)
         or (contractor_visible
             and public.is_contract_contractor(contract_id)
             and public.contractor_may_see_author(assigned_to)))
  with check (public.can_manage_contract_ops(contract_id)
         or public.is_contract_staff(contract_id)
         or (contractor_visible
             and public.is_contract_contractor(contract_id)
             and public.contractor_may_see_author(assigned_to)));


-- ============================================================================
-- 11. Storage: contract files only for the contract's own
--     contractor (principal/team/vendor), staff assigned/admin, or
--     a genuine client. The old "any same-org vendor/client may
--     write into any contract path" clause is removed. Completion/
--     deliverable/progress files of another contractor are hidden.
-- ============================================================================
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
              or (c.client_id = auth.uid()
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

drop policy if exists contract_files_select on storage.objects;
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
                    or public.current_role_name() in ('vendor','member'))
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
               and public.current_role_name() = 'client'
               and not exists (
                 select 1
                 from public.client_documents d
                 where d.storage_bucket = 'contracts'
                   and d.storage_path = name
                   and d.client_visible
                   and (d.client_id = auth.uid()
                        or (d.client_email is not null
                            and lower(d.client_email) = lower(coalesce(
                              (select email from public.profiles
                                where id = auth.uid()), ''))))
               )
             )))
  );

drop policy if exists contract_progress_storage_select on storage.objects;
create policy contract_progress_storage_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'contract-progress'
    and (
      (public.can_view_internal_contract_progress(
        public.contract_progress_storage_contract_id(name))
       and public.contractor_may_see_author(owner))
      or exists (
        select 1
        from public.contract_progress_photos p
        join public.contract_progress_updates u on u.id = p.update_id
        where p.storage_path in (name, 'contract-progress/' || name)
          and u.client_visible
          and public.is_contract_client(p.contract_id))
    )
  );


-- ============================================================================
-- 12. Dual employee/contractor: employee surfaces (timesheet/
--     expenses) are closed to a contractor login; staff hats and
--     manager approval branches unchanged.
-- ============================================================================
drop policy if exists visibility_timesheets_select on public.timesheets;
create policy visibility_timesheets_select on public.timesheets
  for select to authenticated
  using (public.is_platform_admin()
         or (profile_id = auth.uid()
             and not public.is_contractor_login())
         or (org_id = public.current_org_id()
             and public.is_org_manager()));
drop policy if exists visibility_timesheets_insert on public.timesheets;
create policy visibility_timesheets_insert on public.timesheets
  for insert to authenticated
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id()
                  and public.is_org_manager())
              or (profile_id = auth.uid()
                  and org_id = public.current_org_id()
                  and not public.is_contractor_login()));
drop policy if exists visibility_timesheets_update on public.timesheets;
create policy visibility_timesheets_update on public.timesheets
  for update to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id()
             and public.is_org_manager())
         or (profile_id = auth.uid()
             and status in ('draft','submitted','rejected')
             and not public.is_contractor_login()))
  with check (public.is_platform_admin()
              or org_id = public.current_org_id());
drop policy if exists visibility_timesheets_delete on public.timesheets;
create policy visibility_timesheets_delete on public.timesheets
  for delete to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or (profile_id = auth.uid() and status = 'draft'
             and not public.is_contractor_login()));

drop policy if exists visibility_expenses_select on public.expenses;
create policy visibility_expenses_select on public.expenses
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or (not public.is_contractor_login()
             and (profile_id = auth.uid()
                  or public.is_own_employee(employee_id)))
         or (org_id = public.current_org_id()
             and public.current_role_name() = 'manager'
             and public.can_access_contract_values(contract_id)));
drop policy if exists visibility_expenses_insert on public.expenses;
create policy visibility_expenses_insert on public.expenses
  for insert to authenticated
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id()
                  and not public.is_contractor_login()
                  and (profile_id = auth.uid()
                       or public.is_own_employee(employee_id))));
drop policy if exists visibility_expenses_update on public.expenses;
create policy visibility_expenses_update on public.expenses
  for update to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or (org_id = public.current_org_id()
             and public.current_role_name() = 'manager'
             and public.can_access_contract_values(contract_id))
         or (status in ('draft','rejected')
             and not public.is_contractor_login()
             and (profile_id = auth.uid()
                  or public.is_own_employee(employee_id))))
  with check (public.is_platform_admin()
              or org_id = public.current_org_id());
drop policy if exists visibility_expenses_delete on public.expenses;
create policy visibility_expenses_delete on public.expenses
  for delete to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or (status = 'draft'
             and not public.is_contractor_login()
             and (profile_id = auth.uid()
                  or public.is_own_employee(employee_id))));

-- Verify (read-only, ivibez-test after running; contractor JWT):
--   select public.is_contractor_login();              -- true
--   select count(*) from public.proposals_client_visible;  -- 0
--   select count(*) from public.inbox_messages;       -- 0
--   select count(*) from public.service_requests_visible;  -- 0
--   select count(*) from public.service_requests;     -- 0
--   select count(*) from public.invoices;             -- 0
--   select count(*) from public.client_quotes;        -- 0
--   select count(*) from public.client_documents;     -- 0
--   select count(*) from public.crm_contacts_visible; -- 0
--   select count(*) from public.contractors;          -- 1 (own company)
--   select count(*) from public.organizations;        -- own org only
--   -- own contract only, masked links/identity, own payout:
--   select contract_number, client_id, client_email,
--          source_proposal_id, service_request_id, crm_contact_id,
--          final_amount, agreed_payout_amount
--     from public.contracts_visible;
--   -- NULL, NULL, NULL, NULL, NULL, NULL, NULL, own agreed payout
--   -- notifications: no proposal/invoice/quote/request/inbox rows.
--   select type, related_type, link from public.notifications;
-- As genuine client JWT: own proposals/requests/invoices/documents
-- still visible; as assigned manager: assigned records + amounts;
-- as employee: assigned contract, no dollars, no inbox/proposals.
-- End of 0037_contractor_isolation.sql
