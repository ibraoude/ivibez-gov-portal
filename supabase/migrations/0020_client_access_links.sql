-- ============================================================================
-- 0020_client_access_links.sql — signed-link parity for clients without an
-- account (same pattern as invoice_public_links in 0017, generalized).
-- Idempotent: safe to re-run. Run in ivibez-test first, then production.
-- Also appended to 0001_full_schema.sql so a fresh database gets it in
-- one run.
--
-- A client_access_links row is one live signed link for one resource
-- (service_request | contract | proposal | client_document) sent to one
-- recipient email. The raw token (32 random bytes, hex) exists only in
-- the emailed URL (/access/<token>); the database stores ONLY its
-- SHA-256 hex digest (token_hash) plus expiry/revocation. Issuing a new
-- link for the same (resource_type, resource_id, recipient_email)
-- rotates the row and kills the previous link.
--
-- recipient_email is stored lowercased by lib/access-links/token.ts, so
-- the unique triple is effectively case-insensitive.
--
-- The table has RLS enabled with NO policies and no anon/authenticated
-- grants: service-role only. Resolution happens server-side in
-- GET/POST /api/access/[token] after the token hash + expiry check, so
-- even a signed-in client can never read a token hash via PostgREST.
--
-- Also adds the client-facing columns the signed-link + claim flows
-- need (all nullable; null client_approval_status = no client decision
-- requested/recorded yet):
--   contracts:        client_email, client_approval_status/at/note
--   proposals:        client_email, client_name, client_profile_id,
--                     client_approval_status/at/note
--   client_documents: client_email
-- POST /api/access/claim links same-email rows to a verified account
-- (invoices.billing_email, service_requests.requester_email and these
-- new client_email columns), hence the lower(email) indexes below.
-- ============================================================================

-- ============================ Access links =================================

create table if not exists public.client_access_links (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete cascade,
  resource_type text not null
    check (resource_type in ('service_request','contract','proposal',
                             'client_document')),
  resource_id uuid not null,
  recipient_email text not null check (btrim(recipient_email) <> ''),
  token_hash text not null unique,  -- SHA-256 hex of the raw token
  expires_at timestamptz not null,
  revoked_at timestamptz,
  last_used_at timestamptz,
  created_by uuid,                  -- profiles.id of issuer, if known
  created_at timestamptz default now() not null,
  updated_at timestamptz default now() not null,
  constraint client_access_links_resource_recipient_key
    unique (resource_type, resource_id, recipient_email)
);

-- Same columns for a pre-existing table (partial earlier run).
alter table public.client_access_links
  add column if not exists org_id uuid
    references public.organizations(id) on delete cascade;
alter table public.client_access_links
  add column if not exists resource_type text;
alter table public.client_access_links
  add column if not exists resource_id uuid;
alter table public.client_access_links
  add column if not exists recipient_email text;
alter table public.client_access_links
  add column if not exists token_hash text;
alter table public.client_access_links
  add column if not exists expires_at timestamptz;
alter table public.client_access_links
  add column if not exists revoked_at timestamptz;
alter table public.client_access_links
  add column if not exists last_used_at timestamptz;
alter table public.client_access_links
  add column if not exists created_by uuid;
alter table public.client_access_links
  add column if not exists created_at timestamptz default now();
alter table public.client_access_links
  add column if not exists updated_at timestamptz default now();

-- Constraints for a pre-existing table that lacks them (add once).
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'client_access_links_resource_type_check'
      and conrelid = 'public.client_access_links'::regclass
  ) then
    alter table public.client_access_links
      add constraint client_access_links_resource_type_check
      check (resource_type in ('service_request','contract','proposal',
                               'client_document'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'client_access_links_resource_recipient_key'
      and conrelid = 'public.client_access_links'::regclass
  ) then
    alter table public.client_access_links
      add constraint client_access_links_resource_recipient_key
      unique (resource_type, resource_id, recipient_email);
  end if;
end $$;

create index if not exists idx_client_access_links_resource
  on public.client_access_links(resource_type, resource_id);
create index if not exists idx_client_access_links_recipient
  on public.client_access_links(lower(recipient_email));
create index if not exists idx_client_access_links_org
  on public.client_access_links(org_id) where org_id is not null;
create index if not exists idx_client_access_links_expires
  on public.client_access_links(expires_at) where revoked_at is null;

drop trigger if exists trg_client_access_links_updated_at
  on public.client_access_links;
create trigger trg_client_access_links_updated_at
  before update on public.client_access_links
  for each row execute function public.set_updated_at();

-- Service-role only: RLS on, deliberately NO policies for
-- anon/authenticated (same as invoice_public_links).
alter table public.client_access_links enable row level security;
revoke all on public.client_access_links from anon, authenticated, public;
grant all on public.client_access_links to service_role;

-- ==================== Client columns on resources ==========================

alter table public.contracts
  add column if not exists client_email text;
alter table public.contracts
  add column if not exists client_approval_status text;
alter table public.contracts
  add column if not exists client_approved_at timestamptz;
alter table public.contracts
  add column if not exists client_approval_note text;

alter table public.proposals
  add column if not exists client_email text;
alter table public.proposals
  add column if not exists client_name text;
alter table public.proposals
  add column if not exists client_profile_id uuid
    references public.profiles(id) on delete set null;
alter table public.proposals
  add column if not exists client_approval_status text;
alter table public.proposals
  add column if not exists client_approved_at timestamptz;
alter table public.proposals
  add column if not exists client_approval_note text;

alter table public.client_documents
  add column if not exists client_email text;

-- Approval status vocabulary (null = no decision yet). Add once;
-- fails if existing rows hold other values — fix those rows and re-run.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'contracts_client_approval_status_check'
      and conrelid = 'public.contracts'::regclass
  ) then
    alter table public.contracts
      add constraint contracts_client_approval_status_check
      check (client_approval_status is null
             or client_approval_status in ('pending','approved','declined'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'proposals_client_approval_status_check'
      and conrelid = 'public.proposals'::regclass
  ) then
    alter table public.proposals
      add constraint proposals_client_approval_status_check
      check (client_approval_status is null
             or client_approval_status in ('pending','approved','declined'));
  end if;
end $$;

-- Same-email claim lookups (POST /api/access/claim) + recipient lookups.
create index if not exists idx_contracts_client_email
  on public.contracts(lower(client_email)) where client_email is not null;
create index if not exists idx_proposals_client_email
  on public.proposals(lower(client_email)) where client_email is not null;
create index if not exists idx_proposals_client_profile
  on public.proposals(client_profile_id) where client_profile_id is not null;
create index if not exists idx_client_documents_client_email
  on public.client_documents(lower(client_email))
  where client_email is not null;
create index if not exists idx_service_requests_requester_email
  on public.service_requests(lower(requester_email))
  where requester_email is not null;
create index if not exists idx_invoices_billing_email
  on public.invoices(lower(billing_email)) where billing_email is not null;

-- ============================================================================
-- Verification (run after, in ivibez-test first):
--   select column_name from information_schema.columns
--    where table_schema = 'public' and table_name = 'client_access_links'
--    order by ordinal_position;
--     -- id, org_id, resource_type, resource_id, recipient_email,
--     -- token_hash, expires_at, revoked_at, last_used_at, created_by,
--     -- created_at, updated_at
--   select policyname from pg_policies
--    where schemaname = 'public' and tablename = 'client_access_links';
--     -- (no rows: service-role only, intended)
--   select column_name from information_schema.columns
--    where table_schema = 'public'
--      and table_name in ('contracts','proposals','client_documents')
--      and column_name like 'client_%'
--    order by table_name, column_name;
-- End of 0020_client_access_links.sql
-- ============================================================================
