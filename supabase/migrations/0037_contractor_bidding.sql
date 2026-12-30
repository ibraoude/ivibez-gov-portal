-- ============================================================================
-- 0037_contractor_bidding.sql — Contractor bidding (bid opportunities,
-- invitations, sealed contractor bids, attachments, award).
--
-- Run AFTER 0036. Idempotent; safe to re-run. Run in ivibez-test first,
-- verify per-role (see Verify block at the end), then production.
-- Also appended verbatim to 0001_full_schema.sql.
--
-- Model / visibility (server-enforced, RLS + guards + views):
--   * Platform admin: everything. Org owner/admin: everything in their org.
--   * Manager: ONLY opportunities assigned to them (assigned_manager_id)
--     or linked to a contract they own (contracts.owner_id). A manager who
--     creates an opportunity without naming an assignee is auto-assigned,
--     so they never create a record they cannot see. Unassigned
--     opportunities are admin-only.
--   * Employee (profiles.role = 'member'), client, auditor, viewer:
--     NO access to any bidding table or view (bids are dollars).
--   * Contractor principal + active team members (role 'vendor', linked
--     via contractors.profile_id / contractor_team_members): NO select on
--     the base tables at all. They read only the contractor-safe views
--     (bid_opportunities_contractor, contractor_bids_mine,
--     bid_attachments_visible) and write only through the RPCs
--     (submit_contractor_bid, withdraw_contractor_bid,
--     respond_bid_invitation, register_bid_attachment,
--     delete_bid_attachment). They therefore never see target_cost_amount,
--     internal_notes, the linked contract/request/proposal, the client,
--     profit, or any other contractor's bid, price, or existence.
--   * Eligibility to bid: contractor status = 'active', same org as the
--     opportunity, opportunity status = 'open', deadline in the future,
--     and (visibility = 'open_network' OR an invitation in
--     invited/viewed state). One active bid (submitted/shortlisted/
--     awarded) per contractor per opportunity; resubmitting edits it.
--   * Award is RPC-only (award_contractor_bid): creates the
--     contractor_assignments row with amount = payout_amount = bid price,
--     sets contracts.contractor_id / contractor_cost_amount when a
--     contract is linked, rejects the other active bids, and is
--     idempotent (re-awarding the same bid returns the same assignment).
--   * Attachments live in the private 'bid-attachments' bucket.
--     Paths: {org_id}/{opportunity_id}/opportunity/{file}          (staff docs)
--            {org_id}/{opportunity_id}/bids/{contractor_id}/{file} (bid docs)
--   * Notifications (public.notifications) are written by triggers:
--     opportunity opened / invitation / closed / cancelled, bid received /
--     revised / withdrawn, shortlisted / rejected / awarded. No dollar
--     values in notification text. Staff link /bid-opportunities/{id}, contractor
--     link /vendor/bids/{id} (UI must serve those routes).
--
-- Needs: organizations, profiles, contractors, contractor_team_members,
-- contracts, service_requests, proposals, contractor_assignments,
-- notifications, audit_logs, contract_activity; helpers
-- is_platform_admin(), is_org_admin(), current_org_id(),
-- current_role_name(), set_updated_at(). All recursion-prone lookups go
-- through SECURITY DEFINER helpers (owner bypasses RLS), so no policy
-- subqueries its own table.
-- First line sanity: this file starts with a SQL comment, not code.
-- ============================================================================


-- ============================================================================
-- 1. Tables
-- ============================================================================

create table if not exists public.bid_opportunities (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  contract_id uuid references public.contracts(id) on delete set null,
  service_request_id uuid references public.service_requests(id)
    on delete set null,
  proposal_id uuid references public.proposals(id) on delete set null,
  title text not null check (btrim(title) <> ''),
  scope text,
  location text,
  trade text,
  visibility text not null default 'invite_only'
    check (visibility in ('invite_only','open_network')),
  status text not null default 'draft'
    check (status in ('draft','open','closed','awarded','cancelled')),
  bid_deadline timestamptz,
  start_date date,
  end_date date,
  assigned_manager_id uuid references public.profiles(id) on delete set null,
  created_by uuid,
  -- INTERNAL ONLY: never exposed to contractors/employees (no base-table
  -- access, absent from every contractor view).
  target_cost_amount numeric(14,2)
    check (target_cost_amount is null or target_cost_amount >= 0),
  internal_notes text,
  awarded_bid_id uuid,  -- FK added below, after contractor_bids exists
  awarded_at timestamptz,
  awarded_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint bid_opportunities_dates_check
    check (start_date is null or end_date is null or end_date >= start_date),
  constraint bid_opportunities_open_deadline_check
    check (status <> 'open' or bid_deadline is not null),
  constraint bid_opportunities_awarded_check
    check (status <> 'awarded' or awarded_bid_id is not null)
);

create table if not exists public.bid_invitations (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  opportunity_id uuid not null references public.bid_opportunities(id)
    on delete cascade,
  contractor_id uuid not null references public.contractors(id)
    on delete cascade,
  status text not null default 'invited'
    check (status in ('invited','viewed','declined','revoked')),
  message text,  -- shown to the invited contractor
  invited_by uuid,
  invited_at timestamptz not null default now(),
  responded_at timestamptz,
  decline_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint bid_invitations_unique unique (opportunity_id, contractor_id)
);

create table if not exists public.contractor_bids (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  opportunity_id uuid not null references public.bid_opportunities(id)
    on delete cascade,
  contractor_id uuid not null references public.contractors(id)
    on delete cascade,
  price_amount numeric(14,2) not null check (price_amount > 0),
  timeline_text text,
  estimated_start_date date,
  estimated_duration_days integer
    check (estimated_duration_days is null or estimated_duration_days > 0),
  estimated_completion_date date,
  proposal_text text,
  inclusions text,
  exclusions text,
  status text not null default 'submitted'
    check (status in ('submitted','shortlisted','awarded','rejected',
                      'withdrawn')),
  submitted_by uuid,
  submitted_at timestamptz not null default now(),
  last_revised_at timestamptz,
  withdrawn_at timestamptz,
  decided_at timestamptz,
  decided_by uuid,
  decision_note text,  -- INTERNAL ONLY, absent from contractor views
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint contractor_bids_dates_check
    check (estimated_start_date is null
           or estimated_completion_date is null
           or estimated_completion_date >= estimated_start_date)
);

-- One ACTIVE bid per contractor per opportunity. Withdrawn/rejected bids
-- stay as history and do not block a fresh bid before the deadline.
create unique index if not exists idx_contractor_bids_one_active
  on public.contractor_bids (opportunity_id, contractor_id)
  where status in ('submitted','shortlisted','awarded');

create table if not exists public.bid_attachments (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  opportunity_id uuid not null references public.bid_opportunities(id)
    on delete cascade,
  -- bid_id null + contractor_id null  = staff opportunity document.
  -- bid_id null + contractor_id set   = contractor's pending bid document
  --                                     (uploaded before/without a bid;
  --                                     submit_contractor_bid links it).
  -- bid_id set                        = document on that bid.
  bid_id uuid references public.contractor_bids(id) on delete cascade,
  contractor_id uuid references public.contractors(id) on delete cascade,
  file_name text not null check (btrim(file_name) <> ''),
  storage_bucket text not null default 'bid-attachments'
    check (storage_bucket = 'bid-attachments'),
  storage_path text not null unique,
  mime_type text,
  size_bytes bigint
    check (size_bytes is null or (size_bytes >= 0
                                  and size_bytes <= 26214400)),
  -- Opportunity documents only: false = staff-internal, never shown to
  -- contractors. Bid documents are always own-company + staff only.
  contractor_visible boolean not null default true,
  uploaded_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint bid_attachments_owner_check
    check (bid_id is null or contractor_id is not null)
);

-- awarded_bid_id FK (deferred: contractor_bids did not exist above).
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'bid_opportunities_awarded_bid_id_fkey'
                    and conrelid = 'public.bid_opportunities'::regclass) then
    alter table public.bid_opportunities
      add constraint bid_opportunities_awarded_bid_id_fkey
      foreign key (awarded_bid_id) references public.contractor_bids(id)
      on delete set null;
  end if;
end $$;

-- Award traceability / idempotency on the assignment the award creates.
alter table public.contractor_assignments
  add column if not exists bid_opportunity_id uuid,
  add column if not exists contractor_bid_id uuid;
do $$
begin
  if to_regclass('public.contractor_assignments') is not null then
    if not exists (select 1 from pg_constraint
                    where conname =
                      'contractor_assignments_bid_opportunity_id_fkey'
                      and conrelid =
                        'public.contractor_assignments'::regclass) then
      alter table public.contractor_assignments
        add constraint contractor_assignments_bid_opportunity_id_fkey
        foreign key (bid_opportunity_id)
        references public.bid_opportunities(id) on delete set null;
    end if;
    if not exists (select 1 from pg_constraint
                    where conname =
                      'contractor_assignments_contractor_bid_id_fkey'
                      and conrelid =
                        'public.contractor_assignments'::regclass) then
      alter table public.contractor_assignments
        add constraint contractor_assignments_contractor_bid_id_fkey
        foreign key (contractor_bid_id)
        references public.contractor_bids(id) on delete set null;
    end if;
  end if;
end $$;
create unique index if not exists idx_contractor_assignments_bid_unique
  on public.contractor_assignments (contractor_bid_id)
  where contractor_bid_id is not null;

create index if not exists idx_bid_opportunities_org_status
  on public.bid_opportunities (org_id, status, bid_deadline);
create index if not exists idx_bid_opportunities_manager
  on public.bid_opportunities (assigned_manager_id, status);
create index if not exists idx_bid_opportunities_contract
  on public.bid_opportunities (contract_id) where contract_id is not null;
create index if not exists idx_bid_opportunities_request
  on public.bid_opportunities (service_request_id)
  where service_request_id is not null;
create index if not exists idx_bid_opportunities_proposal
  on public.bid_opportunities (proposal_id) where proposal_id is not null;
create index if not exists idx_bid_invitations_contractor
  on public.bid_invitations (contractor_id, status);
create index if not exists idx_bid_invitations_opportunity
  on public.bid_invitations (opportunity_id, status);
create index if not exists idx_contractor_bids_opportunity
  on public.contractor_bids (opportunity_id, status);
create index if not exists idx_contractor_bids_contractor
  on public.contractor_bids (contractor_id, status);
create index if not exists idx_bid_attachments_opportunity
  on public.bid_attachments (opportunity_id);
create index if not exists idx_bid_attachments_bid
  on public.bid_attachments (bid_id) where bid_id is not null;
create index if not exists idx_bid_attachments_contractor
  on public.bid_attachments (contractor_id) where contractor_id is not null;

comment on table public.bid_opportunities is
  'Contractor bid opportunities (0037). Admin all org, manager assigned/contract-owner only, employee/client none, contractor via bid_opportunities_contractor view only.';
comment on column public.bid_opportunities.target_cost_amount is
  'INTERNAL target cost. Admin/assigned manager only; never in contractor views.';
comment on column public.bid_opportunities.internal_notes is
  'INTERNAL notes. Admin/assigned manager only; never in contractor views.';
comment on table public.contractor_bids is
  'Sealed contractor bids (0037). Staff (admin/assigned manager) read base table; contractors read only their own company via contractor_bids_mine and write via submit/withdraw RPCs.';
comment on column public.contractor_bids.decision_note is
  'INTERNAL decision note. Never in contractor views.';
comment on table public.bid_attachments is
  'Bid/opportunity documents in private bucket bid-attachments (0037). Path {org}/{opportunity}/opportunity/{file} or {org}/{opportunity}/bids/{contractor}/{file}.';


-- ============================================================================
-- 2. Helpers (security definer: no RLS re-entry, no policy recursion)
-- ============================================================================

-- The contractor company the caller acts for: principal
-- (contractors.profile_id) first, else active team membership. Staff
-- roles (owner/admin/manager/member) and client/auditor never resolve to
-- a company, matching the 0035 contractor-isolation model: a staff login
-- cannot also act as a bidder.
create or replace function public.my_contractor_company_id()
returns uuid
language sql stable security definer set search_path = public as $$
  select case
    when auth.uid() is null then null
    when coalesce(public.current_role_name(), '') in
         ('owner','admin','super_admin','manager','member','client',
          'auditor') then null
    else coalesce(
      (select c.id from public.contractors c
        where c.profile_id = auth.uid()
        order by c.created_at asc, c.id asc limit 1),
      (select m.contractor_id from public.contractor_team_members m
        where m.profile_id = auth.uid() and m.status = 'active'
        order by m.created_at asc, m.id asc limit 1))
  end
$$;

-- Staff access from row values (usable in bid_opportunities policies
-- without querying bid_opportunities itself): platform admin, org
-- owner/admin, or the assigned manager / linked contract's owner manager.
create or replace function public.bid_can_manage_opportunity_values(
  p_org_id uuid, p_assigned_manager_id uuid, p_contract_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and (
    public.is_platform_admin()
    or (p_org_id = public.current_org_id() and public.is_org_admin())
    or (p_org_id = public.current_org_id()
        and public.current_role_name() = 'manager'
        and (p_assigned_manager_id = auth.uid()
             or exists (select 1 from public.contracts c
                         where c.id = p_contract_id
                           and c.org_id = p_org_id
                           and c.owner_id = auth.uid()))))
$$;

create or replace function public.bid_can_manage_opportunity(
  p_opportunity_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_opportunity_id is not null and exists (
    select 1 from public.bid_opportunities o
    where o.id = p_opportunity_id
      and public.bid_can_manage_opportunity_values(
            o.org_id, o.assigned_manager_id, o.contract_id))
$$;

create or replace function public.bid_is_opportunity_admin(
  p_opportunity_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_opportunity_id is not null and exists (
    select 1 from public.bid_opportunities o
    where o.id = p_opportunity_id
      and (public.is_platform_admin()
           or (o.org_id = public.current_org_id()
               and public.is_org_admin())))
$$;

-- May this contractor company SEE the opportunity (safe view)?
-- Open + eligible (open_network, or invited in any non-revoked state),
-- or invited / already bid and the opportunity has since closed, been
-- awarded, or been cancelled (so they can see the outcome). Draft: never.
create or replace function public.bid_contractor_can_view(
  p_opportunity_id uuid, p_contractor_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_opportunity_id is not null and p_contractor_id is not null
     and exists (
    select 1
      from public.bid_opportunities o
      join public.contractors c on c.id = p_contractor_id
     where o.id = p_opportunity_id
       and c.org_id = o.org_id
       -- Invited onboarding companies may view (not bid) so they can see
       -- what activation unlocks; inactive/suspended see nothing.
       and c.status in ('active','onboarding')
       and o.status in ('open','closed','awarded','cancelled')
       and (
         (o.status = 'open' and c.status = 'active'
          and (o.visibility = 'open_network'
               or exists (select 1 from public.bid_invitations i
                           where i.opportunity_id = o.id
                             and i.contractor_id = c.id
                             and i.status <> 'revoked')))
         or exists (select 1 from public.bid_invitations i
                     where i.opportunity_id = o.id
                       and i.contractor_id = c.id
                       and i.status <> 'revoked')
         or exists (select 1 from public.contractor_bids b
                     where b.opportunity_id = o.id
                       and b.contractor_id = c.id)))
$$;

-- May this contractor company BID (submit/edit/withdraw/attach) right now?
create or replace function public.bid_contractor_can_bid(
  p_opportunity_id uuid, p_contractor_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_opportunity_id is not null and p_contractor_id is not null
     and exists (
    select 1
      from public.bid_opportunities o
      join public.contractors c on c.id = p_contractor_id
     where o.id = p_opportunity_id
       and c.org_id = o.org_id
       and c.status = 'active'
       and o.status = 'open'
       and o.bid_deadline is not null
       and o.bid_deadline > now()
       and (o.visibility = 'open_network'
            or exists (select 1 from public.bid_invitations i
                        where i.opportunity_id = o.id
                          and i.contractor_id = c.id
                          and i.status in ('invited','viewed'))))
$$;

revoke all on function public.my_contractor_company_id(),
  public.bid_can_manage_opportunity_values(uuid, uuid, uuid),
  public.bid_can_manage_opportunity(uuid),
  public.bid_is_opportunity_admin(uuid),
  public.bid_contractor_can_view(uuid, uuid),
  public.bid_contractor_can_bid(uuid, uuid) from public;
grant execute on function public.my_contractor_company_id(),
  public.bid_can_manage_opportunity_values(uuid, uuid, uuid),
  public.bid_can_manage_opportunity(uuid),
  public.bid_is_opportunity_admin(uuid),
  public.bid_contractor_can_view(uuid, uuid),
  public.bid_contractor_can_bid(uuid, uuid)
  to authenticated, service_role;


-- ============================================================================
-- 3. Guards (actor + transition rules hold for EVERY writer; the
--    service role / auth.uid() null keeps structural checks only)
-- ============================================================================

create or replace function public.bid_opportunities_guard()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_awarding boolean :=
    coalesce(current_setting('app.bid_award', true), '') = 'on';
begin
  if tg_op = 'INSERT' then
    if new.created_by is null then new.created_by := auth.uid(); end if;
    -- A manager creating an opportunity owns it unless they named
    -- another assignee; otherwise they could not see their own record.
    if new.assigned_manager_id is null
       and public.current_role_name() = 'manager' then
      new.assigned_manager_id := auth.uid();
    end if;
    if auth.uid() is not null and new.status = 'awarded' then
      raise exception 'Award through award_contractor_bid(), not insert.'
        using errcode = '42501';
    end if;
    if new.status = 'open' and auth.uid() is not null
       and (new.bid_deadline is null or new.bid_deadline <= now()) then
      raise exception 'An open opportunity needs a future bid deadline.'
        using errcode = '23514';
    end if;
  else
    if new.org_id is distinct from old.org_id
       or new.created_by is distinct from old.created_by then
      raise exception 'Opportunity org/creator cannot change.'
        using errcode = '42501';
    end if;
    if old.awarded_bid_id is not null
       and new.awarded_bid_id is distinct from old.awarded_bid_id then
      raise exception 'The awarded bid cannot change.'
        using errcode = '42501';
    end if;
    -- Links freeze once bids exist or the opportunity is awarded, so an
    -- award can never be retargeted at another contract after bidding.
    if (new.contract_id is distinct from old.contract_id
        or new.service_request_id is distinct from old.service_request_id
        or new.proposal_id is distinct from old.proposal_id)
       and (old.status = 'awarded'
            or exists (select 1 from public.contractor_bids b
                        where b.opportunity_id = old.id
                          and b.status in ('submitted','shortlisted',
                                           'awarded'))) then
      raise exception
        'Contract/request/proposal links are locked once bids exist.'
        using errcode = '42501';
    end if;
    if auth.uid() is not null and new.status is distinct from old.status then
      if old.status in ('awarded','cancelled') then
        raise exception 'A % opportunity cannot change status.', old.status
          using errcode = '42501';
      end if;
      if new.status = 'awarded' and not v_awarding then
        raise exception 'Award through award_contractor_bid().'
          using errcode = '42501';
      end if;
      if not ((old.status = 'draft'
               and new.status in ('open','cancelled'))
              or (old.status = 'open'
                  and new.status in ('closed','cancelled','awarded'))
              or (old.status = 'closed'
                  and new.status in ('open','cancelled','awarded'))) then
        raise exception 'Invalid opportunity status change % -> %.',
          old.status, new.status using errcode = '23514';
      end if;
      if new.status = 'open'
         and (new.bid_deadline is null or new.bid_deadline <= now()) then
        raise exception 'An open opportunity needs a future bid deadline.'
          using errcode = '23514';
      end if;
    end if;
    -- Extending/shortening the deadline while open is fine; moving it
    -- into the past while staying open is not (close it instead).
    if auth.uid() is not null and new.status = 'open'
       and new.bid_deadline is distinct from old.bid_deadline
       and (new.bid_deadline is null or new.bid_deadline <= now()) then
      raise exception 'Bid deadline must stay in the future while open.'
        using errcode = '23514';
    end if;
  end if;

  -- Linked records and the assignee must belong to the same org, so a
  -- manager can never attach (or be assigned via) another org's record.
  if new.contract_id is not null and not exists (
       select 1 from public.contracts c
        where c.id = new.contract_id
          and (c.org_id is null or c.org_id = new.org_id)) then
    raise exception 'Linked contract belongs to another organization.'
      using errcode = '23514';
  end if;
  if new.service_request_id is not null and not exists (
       select 1 from public.service_requests r
        where r.id = new.service_request_id
          and (r.org_id is null or r.org_id = new.org_id)) then
    raise exception 'Linked service request belongs to another organization.'
      using errcode = '23514';
  end if;
  if new.proposal_id is not null and not exists (
       select 1 from public.proposals p
        where p.id = new.proposal_id and p.org_id = new.org_id) then
    raise exception 'Linked proposal belongs to another organization.'
      using errcode = '23514';
  end if;
  if new.assigned_manager_id is not null and not exists (
       select 1 from public.profiles p
        where p.id = new.assigned_manager_id
          and ((p.org_id = new.org_id
                and p.role in ('owner','admin','manager'))
               or exists (select 1 from public.platform_admins a
                           where a.user_id = p.id)
               or exists (select 1 from public.app_admins a
                           where a.user_id = p.id)
               or exists (select 1 from public.admin_users a
                           where a.user_id = p.id))) then
    raise exception
      'Assigned manager must be an owner/admin/manager of this organization.'
      using errcode = '23514';
  end if;
  return new;
end $$;
revoke all on function public.bid_opportunities_guard() from public;
drop trigger if exists trg_bid_opportunities_guard
  on public.bid_opportunities;
create trigger trg_bid_opportunities_guard
  before insert or update on public.bid_opportunities
  for each row execute function public.bid_opportunities_guard();
drop trigger if exists trg_bid_opportunities_updated_at
  on public.bid_opportunities;
create trigger trg_bid_opportunities_updated_at
  before update on public.bid_opportunities
  for each row execute function public.set_updated_at();


create or replace function public.bid_invitations_guard()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_opp public.bid_opportunities%rowtype;
  v_contractor_org uuid;
  v_is_contractor boolean;
begin
  select * into v_opp from public.bid_opportunities
   where id = new.opportunity_id;
  if not found then
    raise exception 'Bid opportunity not found.' using errcode = '23503';
  end if;
  new.org_id := v_opp.org_id;
  select org_id into v_contractor_org from public.contractors
   where id = new.contractor_id;
  if not found then
    raise exception 'Contractor not found.' using errcode = '23503';
  end if;
  if v_contractor_org is distinct from v_opp.org_id then
    raise exception 'Invited contractor belongs to another organization.'
      using errcode = '23514';
  end if;
  v_is_contractor := auth.uid() is not null
    and public.my_contractor_company_id() = new.contractor_id;

  if tg_op = 'INSERT' then
    if new.invited_by is null then new.invited_by := auth.uid(); end if;
    if v_is_contractor then
      raise exception 'Contractors cannot invite themselves.'
        using errcode = '42501';
    end if;
    if auth.uid() is not null then
      if new.status <> 'invited' then
        raise exception 'New invitations start as invited.'
          using errcode = '23514';
      end if;
      if v_opp.status not in ('draft','open') then
        raise exception 'Cannot invite contractors to a % opportunity.',
          v_opp.status using errcode = '42501';
      end if;
    end if;
    return new;
  end if;

  if new.opportunity_id is distinct from old.opportunity_id
     or new.contractor_id is distinct from old.contractor_id
     or new.invited_by is distinct from old.invited_by then
    raise exception 'Invitation opportunity/contractor cannot change.'
      using errcode = '42501';
  end if;
  if auth.uid() is null then return new; end if;

  if v_is_contractor then
    -- Contractor (via respond_bid_invitation RPC; no base-table RLS):
    -- only their own response, only while bidding is open.
    if new.message is distinct from old.message then
      raise exception 'Contractors cannot edit the invitation message.'
        using errcode = '42501';
    end if;
    if v_opp.status <> 'open' then
      raise exception 'This opportunity is no longer open.'
        using errcode = '42501';
    end if;
    if not ((old.status in ('invited','viewed','declined')
             and new.status in ('viewed','declined'))) then
      raise exception 'Invalid invitation response % -> %.',
        old.status, new.status using errcode = '23514';
    end if;
    new.responded_at := now();
    if new.status = 'viewed' then new.decline_reason := null; end if;
  else
    -- Staff: invite / revoke / re-invite only; never forge a response.
    if new.status is distinct from old.status
       and not ((old.status in ('invited','viewed','declined')
                 and new.status = 'revoked')
                or (old.status = 'revoked' and new.status = 'invited')) then
      raise exception 'Staff can only revoke or re-invite (got % -> %).',
        old.status, new.status using errcode = '23514';
    end if;
    if old.status = 'revoked' and new.status = 'invited' then
      if v_opp.status not in ('draft','open') then
        raise exception 'Cannot re-invite to a % opportunity.',
          v_opp.status using errcode = '42501';
      end if;
      new.invited_at := now();
      new.responded_at := null;
      new.decline_reason := null;
    end if;
  end if;
  return new;
end $$;
revoke all on function public.bid_invitations_guard() from public;
drop trigger if exists trg_bid_invitations_guard on public.bid_invitations;
create trigger trg_bid_invitations_guard
  before insert or update on public.bid_invitations
  for each row execute function public.bid_invitations_guard();
drop trigger if exists trg_bid_invitations_updated_at
  on public.bid_invitations;
create trigger trg_bid_invitations_updated_at
  before update on public.bid_invitations
  for each row execute function public.set_updated_at();


create or replace function public.contractor_bids_guard()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_opp public.bid_opportunities%rowtype;
  v_contractor_org uuid;
  v_is_contractor boolean;
  v_awarding boolean :=
    coalesce(current_setting('app.bid_award', true), '') = 'on';
begin
  select * into v_opp from public.bid_opportunities
   where id = new.opportunity_id;
  if not found then
    raise exception 'Bid opportunity not found.' using errcode = '23503';
  end if;
  new.org_id := v_opp.org_id;
  select org_id into v_contractor_org from public.contractors
   where id = new.contractor_id;
  if v_contractor_org is distinct from v_opp.org_id then
    raise exception 'Bidding contractor belongs to another organization.'
      using errcode = '23514';
  end if;
  v_is_contractor := auth.uid() is not null
    and public.my_contractor_company_id() = new.contractor_id;

  if tg_op = 'INSERT' then
    if auth.uid() is not null then
      -- Bids are submitted by the contractor company itself (RPC);
      -- staff cannot enter a bid on a contractor's behalf.
      if not v_is_contractor then
        raise exception
          'Bids can only be submitted by the contractor company.'
          using errcode = '42501';
      end if;
      if not public.bid_contractor_can_bid(new.opportunity_id,
                                           new.contractor_id) then
        raise exception
          'Bidding is not open for your company on this opportunity.'
          using errcode = '42501';
      end if;
      if new.status <> 'submitted' then
        raise exception 'New bids start as submitted.'
          using errcode = '23514';
      end if;
      new.submitted_by := auth.uid();
      new.submitted_at := now();
      new.decided_at := null;
      new.decided_by := null;
      new.decision_note := null;
      new.withdrawn_at := null;
    end if;
    return new;
  end if;

  if new.opportunity_id is distinct from old.opportunity_id
     or new.contractor_id is distinct from old.contractor_id
     or new.submitted_by is distinct from old.submitted_by
     or new.submitted_at is distinct from old.submitted_at then
    raise exception 'Bid opportunity/contractor/submitter cannot change.'
      using errcode = '42501';
  end if;
  if auth.uid() is null then return new; end if;

  if v_is_contractor then
    -- Edit or withdraw own bid, only while open and before deadline.
    if v_opp.status <> 'open' or v_opp.bid_deadline is null
       or v_opp.bid_deadline <= now() then
      raise exception 'The bid deadline has passed; bids are locked.'
        using errcode = '42501';
    end if;
    if old.status not in ('submitted','shortlisted') then
      raise exception 'A % bid cannot be edited or withdrawn.', old.status
        using errcode = '42501';
    end if;
    if new.decision_note is distinct from old.decision_note
       or new.decided_at is distinct from old.decided_at
       or new.decided_by is distinct from old.decided_by then
      raise exception 'Contractors cannot set decision fields.'
        using errcode = '42501';
    end if;
    if new.status = 'withdrawn' then
      new.withdrawn_at := now();
    elsif new.status = 'submitted' then
      -- Editing a shortlisted bid returns it to submitted for re-review.
      if new.price_amount is distinct from old.price_amount
         or new.timeline_text is distinct from old.timeline_text
         or new.estimated_start_date
              is distinct from old.estimated_start_date
         or new.estimated_duration_days
              is distinct from old.estimated_duration_days
         or new.estimated_completion_date
              is distinct from old.estimated_completion_date
         or new.proposal_text is distinct from old.proposal_text
         or new.inclusions is distinct from old.inclusions
         or new.exclusions is distinct from old.exclusions then
        if not public.bid_contractor_can_bid(new.opportunity_id,
                                             new.contractor_id) then
          raise exception
            'Bidding is not open for your company on this opportunity.'
            using errcode = '42501';
        end if;
        new.last_revised_at := now();
      end if;
    else
      raise exception 'Contractors can only edit or withdraw their bid.'
        using errcode = '42501';
    end if;
  else
    -- Staff: decision only. Bid terms are the contractor's and immutable.
    if new.price_amount is distinct from old.price_amount
       or new.timeline_text is distinct from old.timeline_text
       or new.estimated_start_date
            is distinct from old.estimated_start_date
       or new.estimated_duration_days
            is distinct from old.estimated_duration_days
       or new.estimated_completion_date
            is distinct from old.estimated_completion_date
       or new.proposal_text is distinct from old.proposal_text
       or new.inclusions is distinct from old.inclusions
       or new.exclusions is distinct from old.exclusions
       or new.withdrawn_at is distinct from old.withdrawn_at then
      raise exception 'Bid terms can only be changed by the contractor.'
        using errcode = '42501';
    end if;
    if new.status is distinct from old.status then
      if v_awarding then
        if not (old.status in ('submitted','shortlisted')
                and new.status in ('awarded','rejected')) then
          raise exception 'Invalid award transition % -> %.',
            old.status, new.status using errcode = '23514';
        end if;
      elsif not ((old.status = 'submitted'
                  and new.status in ('shortlisted','rejected'))
                 or (old.status = 'shortlisted'
                     and new.status in ('submitted','rejected'))) then
        raise exception
          'Invalid bid decision % -> % (award via award_contractor_bid).',
          old.status, new.status using errcode = '23514';
      end if;
      if new.status in ('awarded','rejected') then
        new.decided_at := now();
        new.decided_by := auth.uid();
      else
        new.decided_at := null;
        new.decided_by := null;
      end if;
    end if;
  end if;
  return new;
end $$;
revoke all on function public.contractor_bids_guard() from public;
drop trigger if exists trg_contractor_bids_guard on public.contractor_bids;
create trigger trg_contractor_bids_guard
  before insert or update on public.contractor_bids
  for each row execute function public.contractor_bids_guard();
drop trigger if exists trg_contractor_bids_updated_at
  on public.contractor_bids;
create trigger trg_contractor_bids_updated_at
  before update on public.contractor_bids
  for each row execute function public.set_updated_at();

-- Awarded bids are the award record; only platform admin / service role
-- may delete one.
create or replace function public.contractor_bids_delete_guard()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.status = 'awarded' and auth.uid() is not null
     and not public.is_platform_admin() then
    raise exception 'An awarded bid cannot be deleted.'
      using errcode = '42501';
  end if;
  return old;
end $$;
revoke all on function public.contractor_bids_delete_guard() from public;
drop trigger if exists trg_contractor_bids_delete_guard
  on public.contractor_bids;
create trigger trg_contractor_bids_delete_guard
  before delete on public.contractor_bids
  for each row execute function public.contractor_bids_delete_guard();


create or replace function public.bid_attachments_guard()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_opp public.bid_opportunities%rowtype;
  v_bid public.contractor_bids%rowtype;
  v_prefix text;
  v_is_contractor boolean;
begin
  select * into v_opp from public.bid_opportunities
   where id = new.opportunity_id;
  if not found then
    raise exception 'Bid opportunity not found.' using errcode = '23503';
  end if;
  new.org_id := v_opp.org_id;
  if new.bid_id is not null then
    select * into v_bid from public.contractor_bids where id = new.bid_id;
    if not found or v_bid.opportunity_id <> new.opportunity_id then
      raise exception 'Attachment bid does not belong to this opportunity.'
        using errcode = '23514';
    end if;
    new.contractor_id := v_bid.contractor_id;
  end if;
  if new.contractor_id is not null and not exists (
       select 1 from public.contractors c
        where c.id = new.contractor_id and c.org_id = v_opp.org_id) then
    raise exception 'Attachment contractor belongs to another organization.'
      using errcode = '23514';
  end if;
  -- Storage path must match the documented convention; the storage
  -- policies parse exactly this shape.
  v_prefix := v_opp.org_id::text || '/' || v_opp.id::text || '/'
    || case when new.contractor_id is null then 'opportunity/'
            else 'bids/' || new.contractor_id::text || '/' end;
  if new.storage_path not like v_prefix || '%'
     or length(new.storage_path) <= length(v_prefix) then
    raise exception 'Storage path must start with %', v_prefix
      using errcode = '23514';
  end if;
  v_is_contractor := auth.uid() is not null
    and new.contractor_id is not null
    and public.my_contractor_company_id() = new.contractor_id;

  if tg_op = 'INSERT' then
    if new.uploaded_by is null then new.uploaded_by := auth.uid(); end if;
    if auth.uid() is not null and not v_is_contractor
       and public.my_contractor_company_id() is not null then
      raise exception
        'Contractors can only attach documents to their own bid.'
        using errcode = '42501';
    end if;
    if v_is_contractor
       and not public.bid_contractor_can_bid(new.opportunity_id,
                                             new.contractor_id) then
      raise exception
        'Bidding is not open for your company on this opportunity.'
        using errcode = '42501';
    end if;
    return new;
  end if;

  if new.opportunity_id is distinct from old.opportunity_id
     or new.storage_path is distinct from old.storage_path
     or new.storage_bucket is distinct from old.storage_bucket
     or new.contractor_id is distinct from old.contractor_id
     or new.uploaded_by is distinct from old.uploaded_by then
    raise exception 'Attachment identity/path cannot change.'
      using errcode = '42501';
  end if;
  -- The one allowed re-link: submit_contractor_bid attaches the
  -- company's pending documents (bid_id null) to the submitted bid.
  if new.bid_id is distinct from old.bid_id
     and not (old.bid_id is null and new.bid_id is not null
              and v_is_contractor) then
    raise exception 'Attachment bid link cannot change.'
      using errcode = '42501';
  end if;
  if auth.uid() is not null
     and public.my_contractor_company_id() is not null then
    if not v_is_contractor then
      raise exception 'Contractors can only edit their own attachments.'
        using errcode = '42501';
    end if;
    if new.contractor_visible is distinct from old.contractor_visible then
      raise exception 'Contractors cannot change document visibility.'
        using errcode = '42501';
    end if;
    if not public.bid_contractor_can_bid(new.opportunity_id,
                                         new.contractor_id) then
      raise exception 'The bid deadline has passed; attachments are locked.'
        using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
revoke all on function public.bid_attachments_guard() from public;
drop trigger if exists trg_bid_attachments_guard on public.bid_attachments;
create trigger trg_bid_attachments_guard
  before insert or update on public.bid_attachments
  for each row execute function public.bid_attachments_guard();
drop trigger if exists trg_bid_attachments_updated_at
  on public.bid_attachments;
create trigger trg_bid_attachments_updated_at
  before update on public.bid_attachments
  for each row execute function public.set_updated_at();

create or replace function public.bid_attachments_delete_guard()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or public.is_platform_admin() then
    return old;
  end if;
  if public.my_contractor_company_id() is not null then
    if old.contractor_id is distinct from public.my_contractor_company_id()
       or not public.bid_contractor_can_bid(old.opportunity_id,
                                           old.contractor_id) then
      raise exception
        'Contractors can only delete their own bid documents before the deadline.'
        using errcode = '42501';
    end if;
  elsif old.bid_id is not null and exists (
          select 1 from public.contractor_bids b
           where b.id = old.bid_id and b.status = 'awarded') then
    raise exception 'Documents on the awarded bid cannot be deleted.'
      using errcode = '42501';
  end if;
  return old;
end $$;
revoke all on function public.bid_attachments_delete_guard() from public;
drop trigger if exists trg_bid_attachments_delete_guard
  on public.bid_attachments;
create trigger trg_bid_attachments_delete_guard
  before delete on public.bid_attachments
  for each row execute function public.bid_attachments_delete_guard();


-- ============================================================================
-- 4. RLS — base tables are staff-only (admin / assigned manager).
--    Contractors and employees match no policy: zero rows, writes denied.
-- ============================================================================

alter table public.bid_opportunities enable row level security;
alter table public.bid_invitations enable row level security;
alter table public.contractor_bids enable row level security;
alter table public.bid_attachments enable row level security;

revoke all on public.bid_opportunities, public.bid_invitations,
  public.contractor_bids, public.bid_attachments from public, anon;
grant select, insert, update, delete on public.bid_opportunities,
  public.bid_invitations, public.contractor_bids, public.bid_attachments
  to authenticated;
grant all on public.bid_opportunities, public.bid_invitations,
  public.contractor_bids, public.bid_attachments to service_role;

drop policy if exists bid_opportunities_select on public.bid_opportunities;
create policy bid_opportunities_select on public.bid_opportunities
  for select to authenticated
  using (public.bid_can_manage_opportunity_values(
           org_id, assigned_manager_id, contract_id));
drop policy if exists bid_opportunities_insert on public.bid_opportunities;
create policy bid_opportunities_insert on public.bid_opportunities
  for insert to authenticated
  with check (public.bid_can_manage_opportunity_values(
                org_id, assigned_manager_id, contract_id)
              -- manager creating unassigned: guard auto-assigns them
              or (org_id = public.current_org_id()
                  and public.current_role_name() = 'manager'
                  and assigned_manager_id is null));
drop policy if exists bid_opportunities_update on public.bid_opportunities;
create policy bid_opportunities_update on public.bid_opportunities
  for update to authenticated
  using (public.bid_can_manage_opportunity_values(
           org_id, assigned_manager_id, contract_id))
  with check (public.bid_can_manage_opportunity_values(
                org_id, assigned_manager_id, contract_id));
-- Delete: admin any; assigned manager only their own drafts.
drop policy if exists bid_opportunities_delete on public.bid_opportunities;
create policy bid_opportunities_delete on public.bid_opportunities
  for delete to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or (status = 'draft'
             and public.bid_can_manage_opportunity_values(
                   org_id, assigned_manager_id, contract_id)));

drop policy if exists bid_invitations_select on public.bid_invitations;
create policy bid_invitations_select on public.bid_invitations
  for select to authenticated
  using (public.bid_can_manage_opportunity(opportunity_id));
drop policy if exists bid_invitations_insert on public.bid_invitations;
create policy bid_invitations_insert on public.bid_invitations
  for insert to authenticated
  with check (public.bid_can_manage_opportunity(opportunity_id));
drop policy if exists bid_invitations_update on public.bid_invitations;
create policy bid_invitations_update on public.bid_invitations
  for update to authenticated
  using (public.bid_can_manage_opportunity(opportunity_id))
  with check (public.bid_can_manage_opportunity(opportunity_id));
drop policy if exists bid_invitations_delete on public.bid_invitations;
create policy bid_invitations_delete on public.bid_invitations
  for delete to authenticated
  using (public.bid_can_manage_opportunity(opportunity_id));

-- Staff read/decide bids here; contractor writes go through the RPCs
-- (security definer), so no contractor policy exists on this table.
drop policy if exists contractor_bids_select on public.contractor_bids;
create policy contractor_bids_select on public.contractor_bids
  for select to authenticated
  using (public.bid_can_manage_opportunity(opportunity_id));
drop policy if exists contractor_bids_insert on public.contractor_bids;
create policy contractor_bids_insert on public.contractor_bids
  for insert to authenticated
  with check (public.bid_can_manage_opportunity(opportunity_id));
drop policy if exists contractor_bids_update on public.contractor_bids;
create policy contractor_bids_update on public.contractor_bids
  for update to authenticated
  using (public.bid_can_manage_opportunity(opportunity_id))
  with check (public.bid_can_manage_opportunity(opportunity_id));
drop policy if exists contractor_bids_delete on public.contractor_bids;
create policy contractor_bids_delete on public.contractor_bids
  for delete to authenticated
  using (public.bid_is_opportunity_admin(opportunity_id));

drop policy if exists bid_attachments_select on public.bid_attachments;
create policy bid_attachments_select on public.bid_attachments
  for select to authenticated
  using (public.bid_can_manage_opportunity(opportunity_id));
drop policy if exists bid_attachments_insert on public.bid_attachments;
create policy bid_attachments_insert on public.bid_attachments
  for insert to authenticated
  with check (public.bid_can_manage_opportunity(opportunity_id));
drop policy if exists bid_attachments_update on public.bid_attachments;
create policy bid_attachments_update on public.bid_attachments
  for update to authenticated
  using (public.bid_can_manage_opportunity(opportunity_id))
  with check (public.bid_can_manage_opportunity(opportunity_id));
drop policy if exists bid_attachments_delete on public.bid_attachments;
create policy bid_attachments_delete on public.bid_attachments
  for delete to authenticated
  using (public.bid_can_manage_opportunity(opportunity_id));


-- ============================================================================
-- 5. Views (owner-run like contracts_visible; the WHERE clause is the
--    access control, column lists are the leak control)
-- ============================================================================

-- Contractor-safe opportunity list/detail. Deliberately absent:
-- target_cost_amount, internal_notes, contract/request/proposal ids,
-- assigned manager, creator, bid counts, every other contractor.
create or replace view public.bid_opportunities_contractor as
select
  o.id,
  o.org_id,
  o.title,
  o.scope,
  o.location,
  o.trade,
  o.visibility,
  o.status,
  o.bid_deadline,
  o.start_date,
  o.end_date,
  o.created_at,
  o.updated_at,
  mc.company_id as my_contractor_id,
  (inv.id is not null and inv.status <> 'revoked') as is_invited,
  inv.status as invitation_status,
  inv.message as invitation_message,
  inv.invited_at as invitation_invited_at,
  b.id as my_bid_id,
  b.status as my_bid_status,
  b.price_amount as my_bid_price_amount,
  b.submitted_at as my_bid_submitted_at,
  b.last_revised_at as my_bid_last_revised_at,
  public.bid_contractor_can_bid(o.id, mc.company_id) as can_bid,
  (o.bid_deadline is not null and o.bid_deadline <= now())
    as deadline_passed
from public.bid_opportunities o
cross join (select public.my_contractor_company_id() as company_id) mc
left join public.bid_invitations inv
  on inv.opportunity_id = o.id and inv.contractor_id = mc.company_id
-- Latest own bid in ANY status, so the outcome (rejected/withdrawn/
-- awarded) stays visible after the decision.
left join lateral (
  select b2.id, b2.status, b2.price_amount, b2.submitted_at,
         b2.last_revised_at
    from public.contractor_bids b2
   where b2.opportunity_id = o.id and b2.contractor_id = mc.company_id
   order by b2.created_at desc, b2.id desc
   limit 1
) b on true
where mc.company_id is not null
  and public.bid_contractor_can_view(o.id, mc.company_id);

revoke all on public.bid_opportunities_contractor from public, anon;
grant select on public.bid_opportunities_contractor
  to authenticated, service_role;
comment on view public.bid_opportunities_contractor is
  'Contractor-safe bid opportunities (0037): own company only, open_network or invited, no target/client/profit/other bids.';

-- Own company's bids, all statuses (history included). decision_note /
-- decided_by deliberately absent.
create or replace view public.contractor_bids_mine as
select
  b.id,
  b.org_id,
  b.opportunity_id,
  b.contractor_id,
  b.price_amount,
  b.timeline_text,
  b.estimated_start_date,
  b.estimated_duration_days,
  b.estimated_completion_date,
  b.proposal_text,
  b.inclusions,
  b.exclusions,
  b.status,
  b.submitted_by,
  b.submitted_at,
  b.last_revised_at,
  b.withdrawn_at,
  b.decided_at,
  b.created_at,
  b.updated_at,
  o.title as opportunity_title,
  o.status as opportunity_status,
  o.bid_deadline as opportunity_bid_deadline,
  o.location as opportunity_location,
  o.trade as opportunity_trade
from public.contractor_bids b
join public.bid_opportunities o on o.id = b.opportunity_id
where b.contractor_id = public.my_contractor_company_id();

revoke all on public.contractor_bids_mine from public, anon;
grant select on public.contractor_bids_mine to authenticated, service_role;
comment on view public.contractor_bids_mine is
  'Own-company bids only (0037). No other contractor''s bid is reachable; decision_note/decided_by excluded.';

-- Attachments both audiences may list. Staff (admin/assigned manager):
-- everything on opportunities they manage. Contractor: contractor-visible
-- opportunity documents on opportunities they can view, plus their own
-- company's bid/pending documents. Never another company's documents.
create or replace view public.bid_attachments_visible as
select
  a.id,
  a.org_id,
  a.opportunity_id,
  a.bid_id,
  a.contractor_id,
  a.file_name,
  a.storage_bucket,
  a.storage_path,
  a.mime_type,
  a.size_bytes,
  a.contractor_visible,
  (a.contractor_id is null) as is_opportunity_document,
  (a.contractor_id is not null
   and a.contractor_id = public.my_contractor_company_id()) as is_mine,
  a.created_at,
  a.updated_at
from public.bid_attachments a
where public.bid_can_manage_opportunity(a.opportunity_id)
   or (public.my_contractor_company_id() is not null
       and ((a.contractor_id is null and a.contractor_visible
             and public.bid_contractor_can_view(
                   a.opportunity_id,
                   public.my_contractor_company_id()))
            or a.contractor_id = public.my_contractor_company_id()));

revoke all on public.bid_attachments_visible from public, anon;
grant select on public.bid_attachments_visible
  to authenticated, service_role;
comment on view public.bid_attachments_visible is
  'Bid attachments (0037): staff manage-scope, contractor own + visible opportunity docs only. Download via signed URL on storage_path.';

-- Staff list with rollups (admin / assigned manager only; includes
-- internal target cost because the WHERE clause is staff-only).
create or replace view public.bid_opportunities_staff as
select
  o.id,
  o.org_id,
  o.contract_id,
  o.service_request_id,
  o.proposal_id,
  o.title,
  o.scope,
  o.location,
  o.trade,
  o.visibility,
  o.status,
  o.bid_deadline,
  o.start_date,
  o.end_date,
  o.assigned_manager_id,
  o.created_by,
  o.target_cost_amount,
  o.internal_notes,
  o.awarded_bid_id,
  o.awarded_at,
  o.awarded_by,
  o.created_at,
  o.updated_at,
  (select count(*) from public.bid_invitations i
    where i.opportunity_id = o.id and i.status <> 'revoked')
    as invitation_count,
  (select count(*) from public.contractor_bids b
    where b.opportunity_id = o.id
      and b.status in ('submitted','shortlisted','awarded'))
    as active_bid_count,
  (select count(*) from public.contractor_bids b
    where b.opportunity_id = o.id) as total_bid_count,
  (select min(b.price_amount) from public.contractor_bids b
    where b.opportunity_id = o.id
      and b.status in ('submitted','shortlisted','awarded'))
    as lowest_active_bid_amount,
  (select c.company_name from public.contractor_bids b
     join public.contractors c on c.id = b.contractor_id
    where b.id = o.awarded_bid_id) as awarded_company_name,
  (select b.price_amount from public.contractor_bids b
    where b.id = o.awarded_bid_id) as awarded_price_amount
from public.bid_opportunities o
where public.bid_can_manage_opportunity_values(
        o.org_id, o.assigned_manager_id, o.contract_id);

revoke all on public.bid_opportunities_staff from public, anon;
grant select on public.bid_opportunities_staff
  to authenticated, service_role;
comment on view public.bid_opportunities_staff is
  'Staff bid-opportunity list with counts (0037): admin all org, manager assigned/contract-owner only, includes internal target cost.';


-- ============================================================================
-- 6. RPCs (contractor writes + award; security definer, explicit checks)
-- ============================================================================

-- Submit or revise the caller-company's bid. One active bid: a second
-- call before the deadline edits it (and un-shortlists it for re-review).
-- Pending attachments (uploaded before the bid existed) are linked.
create or replace function public.submit_contractor_bid(
  p_opportunity_id uuid,
  p_price_amount numeric,
  p_timeline_text text default null,
  p_estimated_start_date date default null,
  p_estimated_duration_days integer default null,
  p_estimated_completion_date date default null,
  p_proposal_text text default null,
  p_inclusions text default null,
  p_exclusions text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_company uuid := public.my_contractor_company_id();
  v_opp public.bid_opportunities%rowtype;
  v_bid public.contractor_bids%rowtype;
  v_revised boolean := false;
begin
  if auth.uid() is null or v_company is null then
    raise exception 'Only a contractor company login can submit a bid.'
      using errcode = '42501';
  end if;
  if p_price_amount is null or p_price_amount <= 0 then
    raise exception 'Bid price must be greater than zero.'
      using errcode = '23514';
  end if;
  select * into v_opp from public.bid_opportunities
   where id = p_opportunity_id for update;
  if not found then
    raise exception 'Bid opportunity not found.' using errcode = 'P0002';
  end if;
  if not public.bid_contractor_can_bid(p_opportunity_id, v_company) then
    raise exception
      'Bidding is not open for your company on this opportunity (closed, past deadline, not invited, or contractor not active).'
      using errcode = '42501';
  end if;

  select * into v_bid from public.contractor_bids
   where opportunity_id = p_opportunity_id
     and contractor_id = v_company
     and status in ('submitted','shortlisted','awarded')
   for update;
  if found then
    if v_bid.status = 'awarded' then
      raise exception 'Your bid was awarded and can no longer change.'
        using errcode = '42501';
    end if;
    update public.contractor_bids set
      price_amount = p_price_amount,
      timeline_text = p_timeline_text,
      estimated_start_date = p_estimated_start_date,
      estimated_duration_days = p_estimated_duration_days,
      estimated_completion_date = p_estimated_completion_date,
      proposal_text = p_proposal_text,
      inclusions = p_inclusions,
      exclusions = p_exclusions,
      status = 'submitted'
    where id = v_bid.id
    returning * into v_bid;
    v_revised := true;
  else
    insert into public.contractor_bids
      (org_id, opportunity_id, contractor_id, price_amount, timeline_text,
       estimated_start_date, estimated_duration_days,
       estimated_completion_date, proposal_text, inclusions, exclusions)
    values
      (v_opp.org_id, p_opportunity_id, v_company, p_price_amount,
       p_timeline_text, p_estimated_start_date, p_estimated_duration_days,
       p_estimated_completion_date, p_proposal_text, p_inclusions,
       p_exclusions)
    returning * into v_bid;
  end if;

  update public.bid_attachments
     set bid_id = v_bid.id
   where opportunity_id = p_opportunity_id
     and contractor_id = v_company
     and bid_id is null;
  update public.bid_invitations
     set status = 'viewed'
   where opportunity_id = p_opportunity_id
     and contractor_id = v_company
     and status = 'invited';

  return jsonb_build_object(
    'bid_id', v_bid.id,
    'opportunity_id', v_bid.opportunity_id,
    'contractor_id', v_bid.contractor_id,
    'status', v_bid.status,
    'price_amount', v_bid.price_amount,
    'submitted_at', v_bid.submitted_at,
    'last_revised_at', v_bid.last_revised_at,
    'revised', v_revised);
end $$;

create or replace function public.withdraw_contractor_bid(
  p_opportunity_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_company uuid := public.my_contractor_company_id();
  v_opp public.bid_opportunities%rowtype;
  v_bid public.contractor_bids%rowtype;
begin
  if auth.uid() is null or v_company is null then
    raise exception 'Only a contractor company login can withdraw a bid.'
      using errcode = '42501';
  end if;
  select * into v_opp from public.bid_opportunities
   where id = p_opportunity_id for update;
  if not found then
    raise exception 'Bid opportunity not found.' using errcode = 'P0002';
  end if;
  if v_opp.status <> 'open' or v_opp.bid_deadline is null
     or v_opp.bid_deadline <= now() then
    raise exception 'The bid deadline has passed; bids are locked.'
      using errcode = '42501';
  end if;
  select * into v_bid from public.contractor_bids
   where opportunity_id = p_opportunity_id
     and contractor_id = v_company
     and status in ('submitted','shortlisted')
   for update;
  if not found then
    raise exception 'No active bid from your company on this opportunity.'
      using errcode = 'P0002';
  end if;
  update public.contractor_bids set status = 'withdrawn'
   where id = v_bid.id returning * into v_bid;
  return jsonb_build_object(
    'bid_id', v_bid.id, 'opportunity_id', v_bid.opportunity_id,
    'contractor_id', v_bid.contractor_id, 'status', v_bid.status,
    'withdrawn_at', v_bid.withdrawn_at);
end $$;

-- p_response: 'viewed' (acknowledge / un-decline) or 'declined'.
create or replace function public.respond_bid_invitation(
  p_opportunity_id uuid,
  p_response text,
  p_decline_reason text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_company uuid := public.my_contractor_company_id();
  v_inv public.bid_invitations%rowtype;
begin
  if auth.uid() is null or v_company is null then
    raise exception 'Only a contractor company login can respond.'
      using errcode = '42501';
  end if;
  if p_response not in ('viewed','declined') then
    raise exception 'Response must be viewed or declined.'
      using errcode = '23514';
  end if;
  perform 1 from public.bid_opportunities
   where id = p_opportunity_id for update;
  if not found then
    raise exception 'Bid opportunity not found.' using errcode = 'P0002';
  end if;
  select * into v_inv from public.bid_invitations
   where opportunity_id = p_opportunity_id
     and contractor_id = v_company
     and status <> 'revoked'
   for update;
  if not found then
    raise exception 'Your company was not invited to this opportunity.'
      using errcode = 'P0002';
  end if;
  update public.bid_invitations
     set status = p_response,
         decline_reason = case when p_response = 'declined'
                               then p_decline_reason end
   where id = v_inv.id returning * into v_inv;
  return jsonb_build_object(
    'invitation_id', v_inv.id, 'opportunity_id', v_inv.opportunity_id,
    'contractor_id', v_inv.contractor_id, 'status', v_inv.status,
    'responded_at', v_inv.responded_at);
end $$;

-- Register an already-uploaded storage object. Staff: opportunity
-- documents (p_bid_id null) or a document on a bid they manage.
-- Contractor: own bid document (p_bid_id own bid, or null = pending,
-- linked on submit). Re-registering the same path updates metadata.
create or replace function public.register_bid_attachment(
  p_opportunity_id uuid,
  p_bid_id uuid,
  p_file_name text,
  p_storage_path text,
  p_mime_type text default null,
  p_size_bytes bigint default null,
  p_contractor_visible boolean default true)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_company uuid := public.my_contractor_company_id();
  v_opp public.bid_opportunities%rowtype;
  v_existing public.bid_attachments%rowtype;
  v_row public.bid_attachments%rowtype;
  v_contractor_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Sign in required.' using errcode = '42501';
  end if;
  select * into v_opp from public.bid_opportunities
   where id = p_opportunity_id;
  if not found then
    raise exception 'Bid opportunity not found.' using errcode = 'P0002';
  end if;
  if v_company is not null then
    v_contractor_id := v_company;
    if p_bid_id is not null and not exists (
         select 1 from public.contractor_bids b
          where b.id = p_bid_id and b.contractor_id = v_company
            and b.opportunity_id = p_opportunity_id) then
      raise exception 'That bid does not belong to your company.'
        using errcode = '42501';
    end if;
    if not public.bid_contractor_can_bid(p_opportunity_id, v_company) then
      raise exception
        'Bidding is not open for your company on this opportunity.'
        using errcode = '42501';
    end if;
  elsif public.bid_can_manage_opportunity(p_opportunity_id) then
    if p_bid_id is not null then
      select contractor_id into v_contractor_id
        from public.contractor_bids
       where id = p_bid_id and opportunity_id = p_opportunity_id;
      if not found then
        raise exception 'Bid not found on this opportunity.'
          using errcode = 'P0002';
      end if;
    end if;
  else
    raise exception 'You cannot attach documents to this opportunity.'
      using errcode = '42501';
  end if;

  select * into v_existing from public.bid_attachments
   where storage_path = p_storage_path;
  if found and (v_existing.opportunity_id <> p_opportunity_id
                or v_existing.contractor_id is distinct from v_contractor_id) then
    raise exception 'That storage path is already registered elsewhere.'
      using errcode = '23505';
  end if;

  insert into public.bid_attachments
    (org_id, opportunity_id, bid_id, contractor_id, file_name,
     storage_path, mime_type, size_bytes, contractor_visible, uploaded_by)
  values
    (v_opp.org_id, p_opportunity_id, p_bid_id, v_contractor_id,
     p_file_name, p_storage_path, p_mime_type, p_size_bytes,
     coalesce(p_contractor_visible, true), auth.uid())
  on conflict (storage_path) do update set
    file_name = excluded.file_name,
    mime_type = excluded.mime_type,
    size_bytes = excluded.size_bytes,
    bid_id = coalesce(public.bid_attachments.bid_id, excluded.bid_id)
  returning * into v_row;

  return jsonb_build_object(
    'attachment_id', v_row.id, 'opportunity_id', v_row.opportunity_id,
    'bid_id', v_row.bid_id, 'contractor_id', v_row.contractor_id,
    'storage_bucket', v_row.storage_bucket,
    'storage_path', v_row.storage_path, 'file_name', v_row.file_name);
end $$;

-- Deletes the metadata row and returns the object to remove from storage
-- (UI/API deletes the object after this returns).
create or replace function public.delete_bid_attachment(
  p_attachment_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_company uuid := public.my_contractor_company_id();
  v_row public.bid_attachments%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Sign in required.' using errcode = '42501';
  end if;
  select * into v_row from public.bid_attachments
   where id = p_attachment_id for update;
  if not found then
    raise exception 'Attachment not found.' using errcode = 'P0002';
  end if;
  if v_company is not null then
    if v_row.contractor_id is distinct from v_company then
      raise exception 'Contractors can only delete their own documents.'
        using errcode = '42501';
    end if;
  elsif not public.bid_can_manage_opportunity(v_row.opportunity_id) then
    raise exception 'You cannot delete documents on this opportunity.'
      using errcode = '42501';
  end if;
  delete from public.bid_attachments where id = p_attachment_id;
  return jsonb_build_object(
    'attachment_id', v_row.id, 'storage_bucket', v_row.storage_bucket,
    'storage_path', v_row.storage_path, 'deleted', true);
end $$;

-- Award a bid. Admin / assigned manager (or service role). Idempotent:
-- awarding the already-awarded bid returns the existing assignment and
-- changes nothing. Awarding a different bid after award is an error.
create or replace function public.award_contractor_bid(p_bid_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_bid public.contractor_bids%rowtype;
  v_opp public.bid_opportunities%rowtype;
  v_assignment public.contractor_assignments%rowtype;
  v_contract_contractor uuid;
  v_already boolean := false;
begin
  select * into v_bid from public.contractor_bids where id = p_bid_id;
  if not found then
    raise exception 'Bid not found.' using errcode = 'P0002';
  end if;
  -- Lock opportunity first, then the bid (same order as submit/withdraw).
  select * into v_opp from public.bid_opportunities
   where id = v_bid.opportunity_id for update;
  select * into v_bid from public.contractor_bids
   where id = p_bid_id for update;

  if auth.uid() is not null
     and not public.bid_can_manage_opportunity(v_opp.id) then
    raise exception
      'Only an admin or the assigned manager can award this opportunity.'
      using errcode = '42501';
  end if;

  if v_opp.status = 'awarded' then
    if v_opp.awarded_bid_id is distinct from p_bid_id then
      raise exception 'This opportunity was already awarded to another bid.'
        using errcode = '42501';
    end if;
    select * into v_assignment from public.contractor_assignments
     where contractor_bid_id = p_bid_id;
    return jsonb_build_object(
      'opportunity_id', v_opp.id, 'bid_id', v_bid.id,
      'contractor_id', v_bid.contractor_id,
      'assignment_id', v_assignment.id,
      'contract_id', v_opp.contract_id,
      'price_amount', v_bid.price_amount, 'already_awarded', true);
  end if;
  if v_opp.status not in ('open','closed') then
    raise exception 'Cannot award a % opportunity.', v_opp.status
      using errcode = '42501';
  end if;
  if v_bid.status not in ('submitted','shortlisted') then
    raise exception 'Cannot award a % bid.', v_bid.status
      using errcode = '42501';
  end if;
  if v_opp.contract_id is not null then
    select contractor_id into v_contract_contractor
      from public.contracts where id = v_opp.contract_id for update;
    if v_contract_contractor is not null
       and v_contract_contractor <> v_bid.contractor_id then
      raise exception
        'The linked contract already has a different contractor assigned; clear it before awarding.'
        using errcode = '42501';
    end if;
  end if;

  perform set_config('app.bid_award', 'on', true);
  update public.contractor_bids
     set status = 'awarded'
   where id = v_bid.id returning * into v_bid;
  update public.contractor_bids
     set status = 'rejected'
   where opportunity_id = v_opp.id
     and id <> v_bid.id
     and status in ('submitted','shortlisted');
  update public.bid_opportunities
     set status = 'awarded', awarded_bid_id = v_bid.id,
         awarded_at = now(), awarded_by = auth.uid()
   where id = v_opp.id returning * into v_opp;
  perform set_config('app.bid_award', 'off', true);

  insert into public.contractor_assignments
    (org_id, contractor_id, contract_id, title, location, start_date,
     end_date, amount, payout_amount, payout_status, status, notes,
     created_by, bid_opportunity_id, contractor_bid_id)
  values
    (v_opp.org_id, v_bid.contractor_id, v_opp.contract_id, v_opp.title,
     v_opp.location,
     coalesce(v_bid.estimated_start_date, v_opp.start_date),
     v_opp.end_date, v_bid.price_amount, v_bid.price_amount,
     'unpaid', 'assigned',
     'Awarded via contractor bidding (0037).', auth.uid(),
     v_opp.id, v_bid.id)
  on conflict (contractor_bid_id) where contractor_bid_id is not null
  do nothing
  returning * into v_assignment;
  if v_assignment.id is null then
    select * into v_assignment from public.contractor_assignments
     where contractor_bid_id = v_bid.id;
    v_already := true;
  end if;

  if v_opp.contract_id is not null then
    update public.contracts
       set contractor_id = v_bid.contractor_id,
           contractor_cost_amount = v_bid.price_amount
     where id = v_opp.contract_id;
    insert into public.contract_activity
      (contract_id, actor_id, activity_type, note, details, metadata)
    values
      (v_opp.contract_id, auth.uid(), 'contractor_bid_awarded',
       'Contractor bid awarded',
       'Awarded through contractor bidding (0037).',
       jsonb_build_object('opportunity_id', v_opp.id, 'bid_id', v_bid.id,
                          'contractor_id', v_bid.contractor_id,
                          'assignment_id', v_assignment.id));
  end if;

  insert into public.audit_logs
    (record_id, table_name, org_id, user_id, action, entity_type,
     entity_id, metadata)
  values
    (v_opp.id::text, 'bid_opportunities', v_opp.org_id, auth.uid(),
     'contractor_bid_awarded', 'bid_opportunity', v_opp.id::text,
     jsonb_build_object('bid_id', v_bid.id,
                        'contractor_id', v_bid.contractor_id,
                        'assignment_id', v_assignment.id,
                        'contract_id', v_opp.contract_id,
                        'price_amount', v_bid.price_amount));

  return jsonb_build_object(
    'opportunity_id', v_opp.id, 'bid_id', v_bid.id,
    'contractor_id', v_bid.contractor_id,
    'assignment_id', v_assignment.id,
    'contract_id', v_opp.contract_id,
    'price_amount', v_bid.price_amount, 'already_awarded', v_already);
end $$;

revoke all on function public.submit_contractor_bid(
    uuid, numeric, text, date, integer, date, text, text, text),
  public.withdraw_contractor_bid(uuid),
  public.respond_bid_invitation(uuid, text, text),
  public.register_bid_attachment(uuid, uuid, text, text, text, bigint,
                                 boolean),
  public.delete_bid_attachment(uuid),
  public.award_contractor_bid(uuid) from public;
grant execute on function public.submit_contractor_bid(
    uuid, numeric, text, date, integer, date, text, text, text),
  public.withdraw_contractor_bid(uuid),
  public.respond_bid_invitation(uuid, text, text),
  public.register_bid_attachment(uuid, uuid, text, text, text, bigint,
                                 boolean),
  public.delete_bid_attachment(uuid),
  public.award_contractor_bid(uuid)
  to authenticated, service_role;


-- ============================================================================
-- 7. Notifications (trigger-written; no dollar values in text)
-- ============================================================================

create or replace function public.bid_notify(
  p_user_ids uuid[], p_org_id uuid, p_title text, p_body text,
  p_link text, p_type text, p_opportunity_id uuid)
returns void
language sql security definer set search_path = public as $$
  insert into public.notifications
    (user_id, org_id, title, body, link, is_read, type, related_type,
     related_id, actor_id)
  select distinct uid, p_org_id, p_title, p_body, p_link, false, p_type,
         'bid_opportunity', p_opportunity_id, auth.uid()
    from unnest(coalesce(p_user_ids, array[]::uuid[])) as uid
   where uid is not null
     and uid is distinct from auth.uid()
$$;
revoke all on function public.bid_notify(
  uuid[], uuid, text, text, text, text, uuid) from public;

-- Principal + active team logins of a contractor company.
create or replace function public.bid_contractor_recipients(
  p_contractor_id uuid)
returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct uid), array[]::uuid[])
    from (
      select c.profile_id as uid from public.contractors c
       where c.id = p_contractor_id
      union
      select m.profile_id from public.contractor_team_members m
       where m.contractor_id = p_contractor_id and m.status = 'active'
    ) recipients
   where uid is not null
$$;
revoke all on function public.bid_contractor_recipients(uuid) from public;

-- Assigned manager + org owner/admins.
create or replace function public.bid_staff_recipients(
  p_opportunity_id uuid)
returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct uid), array[]::uuid[])
    from (
      select o.assigned_manager_id as uid
        from public.bid_opportunities o where o.id = p_opportunity_id
      union
      select p.id from public.profiles p
        join public.bid_opportunities o on o.id = p_opportunity_id
       where p.org_id = o.org_id and p.role in ('owner','admin')
    ) recipients
   where uid is not null
$$;
revoke all on function public.bid_staff_recipients(uuid) from public;

create or replace function public.bid_opportunity_notify()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_recipients uuid[] := array[]::uuid[];
  v_contractor uuid;
begin
  if tg_op = 'UPDATE' and new.status is not distinct from old.status then
    return new;
  end if;
  if new.status = 'open' and (tg_op = 'INSERT' or old.status = 'draft') then
    -- Invited companies, plus every active company for open_network.
    for v_contractor in
      select distinct cid from (
        select i.contractor_id as cid from public.bid_invitations i
         where i.opportunity_id = new.id and i.status <> 'revoked'
        union
        select c.id from public.contractors c
         where new.visibility = 'open_network'
           and c.org_id = new.org_id and c.status = 'active'
      ) companies
    loop
      v_recipients := v_recipients
        || public.bid_contractor_recipients(v_contractor);
    end loop;
    perform public.bid_notify(
      v_recipients, new.org_id,
      'New bid opportunity: ' || new.title,
      'Bidding is open'
        || case when new.bid_deadline is not null
                then ' until ' || to_char(new.bid_deadline,
                                          'Mon DD, YYYY HH24:MI')
                else '' end || '.',
      '/vendor/bids/' || new.id, 'bid_opportunity_open', new.id);
  elsif new.status in ('closed','cancelled') then
    for v_contractor in
      select distinct cid from (
        select i.contractor_id as cid from public.bid_invitations i
         where i.opportunity_id = new.id and i.status <> 'revoked'
        union
        select b.contractor_id from public.contractor_bids b
         where b.opportunity_id = new.id
           and b.status in ('submitted','shortlisted')
      ) companies
    loop
      v_recipients := v_recipients
        || public.bid_contractor_recipients(v_contractor);
    end loop;
    perform public.bid_notify(
      v_recipients, new.org_id,
      case when new.status = 'closed'
           then 'Bidding closed: ' else 'Bid opportunity cancelled: ' end
        || new.title,
      case when new.status = 'closed'
           then 'Bidding has closed. You will be notified of the outcome.'
           else 'This bid opportunity was cancelled.' end,
      '/vendor/bids/' || new.id,
      'bid_opportunity_' || new.status, new.id);
  elsif new.status = 'awarded' then
    -- Winner/losers are notified by the bid trigger; staff here.
    perform public.bid_notify(
      public.bid_staff_recipients(new.id), new.org_id,
      'Bid awarded: ' || new.title,
      'The winning bid was awarded and the contractor assignment created.',
      '/bid-opportunities/' || new.id, 'bid_opportunity_awarded', new.id);
  end if;
  return new;
end $$;
revoke all on function public.bid_opportunity_notify() from public;
drop trigger if exists trg_bid_opportunity_notify
  on public.bid_opportunities;
create trigger trg_bid_opportunity_notify
  after insert or update of status on public.bid_opportunities
  for each row execute function public.bid_opportunity_notify();

create or replace function public.bid_invitation_notify()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_opp public.bid_opportunities%rowtype;
begin
  if not (tg_op = 'INSERT'
          or (old.status = 'revoked' and new.status = 'invited')) then
    return new;
  end if;
  select * into v_opp from public.bid_opportunities
   where id = new.opportunity_id;
  -- Draft opportunities notify on open instead (no double notice).
  if v_opp.status <> 'open' then return new; end if;
  perform public.bid_notify(
    public.bid_contractor_recipients(new.contractor_id), new.org_id,
    'You are invited to bid: ' || v_opp.title,
    'Bidding is open'
      || case when v_opp.bid_deadline is not null
              then ' until ' || to_char(v_opp.bid_deadline,
                                        'Mon DD, YYYY HH24:MI')
              else '' end || '.',
    '/vendor/bids/' || v_opp.id, 'bid_invitation', v_opp.id);
  return new;
end $$;
revoke all on function public.bid_invitation_notify() from public;
drop trigger if exists trg_bid_invitation_notify on public.bid_invitations;
create trigger trg_bid_invitation_notify
  after insert or update of status on public.bid_invitations
  for each row execute function public.bid_invitation_notify();

create or replace function public.contractor_bid_notify()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_title text;
  v_company text;
begin
  select title into v_title from public.bid_opportunities
   where id = new.opportunity_id;
  select company_name into v_company from public.contractors
   where id = new.contractor_id;
  if tg_op = 'INSERT' then
    perform public.bid_notify(
      public.bid_staff_recipients(new.opportunity_id), new.org_id,
      'New bid received: ' || coalesce(v_title, 'bid opportunity'),
      coalesce(v_company, 'A contractor') || ' submitted a bid.',
      '/bid-opportunities/' || new.opportunity_id, 'contractor_bid_submitted',
      new.opportunity_id);
  elsif new.status is distinct from old.status then
    if new.status in ('shortlisted','rejected','awarded') then
      perform public.bid_notify(
        public.bid_contractor_recipients(new.contractor_id), new.org_id,
        case new.status
          when 'shortlisted' then 'Your bid was shortlisted: '
          when 'awarded' then 'Your bid was awarded: '
          else 'Bid decision: ' end || coalesce(v_title, 'bid opportunity'),
        case new.status
          when 'shortlisted'
            then 'Your bid is on the shortlist. Final decision to follow.'
          when 'awarded'
            then 'Congratulations — your company won this work. '
                 || 'Your assignment is in your contractor portal.'
          else 'Your bid was not selected this time. '
               || 'Thank you for bidding.' end,
        '/vendor/bids/' || new.opportunity_id,
        'contractor_bid_' || new.status, new.opportunity_id);
    elsif new.status = 'withdrawn' then
      perform public.bid_notify(
        public.bid_staff_recipients(new.opportunity_id), new.org_id,
        'Bid withdrawn: ' || coalesce(v_title, 'bid opportunity'),
        coalesce(v_company, 'A contractor') || ' withdrew their bid.',
        '/bid-opportunities/' || new.opportunity_id, 'contractor_bid_withdrawn',
        new.opportunity_id);
    end if;
  elsif new.last_revised_at is distinct from old.last_revised_at
        and new.status = 'submitted' then
    perform public.bid_notify(
      public.bid_staff_recipients(new.opportunity_id), new.org_id,
      'Bid revised: ' || coalesce(v_title, 'bid opportunity'),
      coalesce(v_company, 'A contractor') || ' revised their bid.',
      '/bid-opportunities/' || new.opportunity_id, 'contractor_bid_revised',
      new.opportunity_id);
  end if;
  return new;
end $$;
revoke all on function public.contractor_bid_notify() from public;
drop trigger if exists trg_contractor_bid_notify on public.contractor_bids;
create trigger trg_contractor_bid_notify
  after insert or update on public.contractor_bids
  for each row execute function public.contractor_bid_notify();


-- ============================================================================
-- 8. Storage: private bucket + path-scoped policies
--    {org}/{opportunity}/opportunity/{file}
--    {org}/{opportunity}/bids/{contractor}/{file}
-- ============================================================================

insert into storage.buckets (id, name, public, file_size_limit,
                             allowed_mime_types)
values ('bid-attachments', 'bid-attachments', false, 26214400,
        array['application/pdf',
              'image/jpeg', 'image/png', 'image/webp',
              'application/msword',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              'application/vnd.ms-excel',
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              'text/plain', 'text/csv'])
on conflict (id) do update
  set public = false,
      file_size_limit = 26214400,
      allowed_mime_types =
        array['application/pdf',
              'image/jpeg', 'image/png', 'image/webp',
              'application/msword',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              'application/vnd.ms-excel',
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              'text/plain', 'text/csv'];

-- p_write=false: read (signed URL). p_write=true: upload/replace/delete.
-- Staff manage-scope: all. Contractor: read visible opportunity docs
-- (metadata row must exist and be contractor_visible, so internal docs
-- cannot be fetched by guessing a path) and own bid docs; write own bid
-- docs only while bidding is open for their company.
create or replace function public.bid_storage_can_access(
  p_name text, p_write boolean)
returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  v_parts text[] := string_to_array(coalesce(p_name, ''), '/');
  v_uuid_re text :=
    '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_org uuid;
  v_opp uuid;
  v_company uuid;
begin
  if auth.uid() is null or array_length(v_parts, 1) is null
     or array_length(v_parts, 1) < 4
     or v_parts[1] !~ v_uuid_re or v_parts[2] !~ v_uuid_re then
    return false;
  end if;
  v_org := v_parts[1]::uuid;
  v_opp := v_parts[2]::uuid;
  if not exists (select 1 from public.bid_opportunities o
                  where o.id = v_opp and o.org_id = v_org) then
    return false;
  end if;
  if public.bid_can_manage_opportunity(v_opp) then
    return true;
  end if;
  v_company := public.my_contractor_company_id();
  if v_company is null then
    return false;
  end if;
  if v_parts[3] = 'opportunity' then
    return not p_write
       and public.bid_contractor_can_view(v_opp, v_company)
       and exists (select 1 from public.bid_attachments a
                    where a.storage_path = p_name
                      and a.contractor_id is null
                      and a.contractor_visible);
  elsif v_parts[3] = 'bids' and array_length(v_parts, 1) >= 5
        and v_parts[4] ~ v_uuid_re then
    if v_parts[4]::uuid <> v_company then
      return false;
    end if;
    if p_write then
      return public.bid_contractor_can_bid(v_opp, v_company);
    end if;
    return public.bid_contractor_can_view(v_opp, v_company)
        or exists (select 1 from public.contractor_bids b
                    where b.opportunity_id = v_opp
                      and b.contractor_id = v_company);
  end if;
  return false;
end $$;
revoke all on function public.bid_storage_can_access(text, boolean)
  from public;
grant execute on function public.bid_storage_can_access(text, boolean)
  to authenticated, service_role;

drop policy if exists bid_attachments_storage_select on storage.objects;
create policy bid_attachments_storage_select on storage.objects
  for select to authenticated
  using (bucket_id = 'bid-attachments'
         and public.bid_storage_can_access(name, false));
drop policy if exists bid_attachments_storage_insert on storage.objects;
create policy bid_attachments_storage_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'bid-attachments'
              and public.bid_storage_can_access(name, true));
drop policy if exists bid_attachments_storage_update on storage.objects;
create policy bid_attachments_storage_update on storage.objects
  for update to authenticated
  using (bucket_id = 'bid-attachments'
         and public.bid_storage_can_access(name, true))
  with check (bucket_id = 'bid-attachments'
              and public.bid_storage_can_access(name, true));
drop policy if exists bid_attachments_storage_delete on storage.objects;
create policy bid_attachments_storage_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'bid-attachments'
         and public.bid_storage_can_access(name, true));


-- ============================================================================
-- Verify (run after, in ivibez-test first):
--   select id, public from storage.buckets where id = 'bid-attachments';
--     -- bid-attachments | false
--   -- As org admin: all org rows in bid_opportunities_staff.
--   -- As assigned manager: only assigned / own-contract opportunities;
--   --   as another manager or employee (member): 0 rows everywhere.
--   select count(*) from public.bid_opportunities;
--   select count(*) from public.contractor_bids;
--   -- As contractor principal/team JWT: base tables 0 rows;
--   --   bid_opportunities_contractor shows open_network + invited only,
--   --   with no target_cost_amount column; contractor_bids_mine own only.
--   select id, title, can_bid, my_bid_status
--     from public.bid_opportunities_contractor;
--   -- Submit + revise (one active bid), withdraw, resubmit:
--   select public.submit_contractor_bid('<opp-id>', 12500);
--   select public.withdraw_contractor_bid('<opp-id>');
--   -- Award twice as admin/assigned manager: second call
--   -- already_awarded=true, same assignment_id, one assignment row,
--   -- contract contractor_id/cost set, other active bids rejected.
--   select public.award_contractor_bid('<bid-id>');
-- End of 0037_contractor_bidding.sql
-- ============================================================================
