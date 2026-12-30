-- 0038_gaps_batch.sql — iVIbeZ gaps: MSA/SOW e-sign, reviews, recurring billing, compliance/insurance, time clock, retention, push, health/backups
-- Run in ivibez-test FIRST. Idempotent. Depends on 0017/0020/0021/0032/0033/0034/0035/0037.
-- CORRECTION (2026-12-30): section B.2 reconciles contract_invoice_schedule
-- with the table 0033 already created (original run failed 42703:
-- column "scheduled_date" does not exist). Re-run this WHOLE corrected
-- file; no cleanup/drop needed, earlier sections are idempotent.

-- ===== A: client MSA/SOW + reviews =====
-- ============================================================================
-- Part A (gaps batch): Client MSA/SOW e-sign + client satisfaction/review.
-- FRAGMENT for parent to append into the next migration (0038+). Idempotent:
-- safe to re-run. Run in ivibez-test first, then production.
--
-- Tables:
--   client_agreement_templates  editable MSA/SOW text (content only;
--                               branding/formatting locked in
--                               lib/client-agreements/pdf.ts)
--   client_agreements           one sent MSA/SOW snapshot per client/
--                               contract; admin (iVIbeZ) signs FIRST,
--                               client countersigns via signed link
--                               (/client-agreement/<token>, no login) or
--                               the client portal. Raw token only in the
--                               emailed URL; SHA-256 hash stored (same
--                               pattern as lib/access-links/token.ts and
--                               contractor_agreements 0021/0022).
--   client_review_requests      one satisfaction/review request per
--                               completed contract / paid invoice; asked
--                               of EVERY client the same way (no gating
--                               on expected rating). Signed link
--                               (/review/<token>) + client portal.
--   client_reviews              the submitted star rating/comment.
--                               Public display ONLY when the client
--                               consented AND an admin approved; never
--                               invented/seeded by this migration.
--   client_documents            + client_agreement_id (final signed copy
--                               filed to client documents, one per
--                               agreement).
--
-- Visibility (RLS below, mirrored server-side in the API routes):
--   platform admin / org owner-admin : all rows in the org
--   manager                          : assigned_to = them only
--   member (employee)                : none (MSA/SOW can carry dollars)
--   client                           : own rows only
--                                      (client_profile_id = auth.uid()
--                                      or verified profile email match)
--   contractor (vendor/roster/team)  : none, ever (0037 isolation) —
--                                      is_contractor_login() excluded in
--                                      every policy, even as "the client"
--   anon                             : none. Public reviews are served by
--                                      GET /api/client-reviews/public
--                                      (service role, safe columns only),
--                                      so no anon policy can leak emails.
-- Writes go through the API routes (service role, own auth checks); the
-- authenticated insert/update/delete policies are admin/assigned-manager
-- cleanup paths only, so a client/contractor login can never forge a
-- signature or a review directly via PostgREST.
-- Depends on helpers from earlier migrations: is_platform_admin(),
-- is_org_admin(), current_org_id(), current_role_name(),
-- is_contractor_login() (0035), set_updated_at().
-- ============================================================================

-- ============================ Templates =====================================

create table if not exists public.client_agreement_templates (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  doc_kind text not null check (doc_kind in ('msa','sow')),
  title text not null,
  body text not null check (btrim(body) <> ''),
  version integer not null default 1,
  prime_signer_name text,               -- suggested iVIbeZ signer (prefill)
  prime_signer_title text,
  updated_by uuid,
  created_at timestamptz default now() not null,
  updated_at timestamptz default now() not null,
  constraint client_agreement_templates_org_kind_key unique (org_id, doc_kind)
);

alter table public.client_agreement_templates enable row level security;
revoke all on public.client_agreement_templates from anon, public;
grant select, insert, update, delete
  on public.client_agreement_templates to authenticated;
grant all on public.client_agreement_templates to service_role;

drop policy if exists client_agreement_templates_select
  on public.client_agreement_templates;
create policy client_agreement_templates_select
  on public.client_agreement_templates for select to authenticated
  using (not public.is_contractor_login()
         and (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin())));
drop policy if exists client_agreement_templates_insert
  on public.client_agreement_templates;
create policy client_agreement_templates_insert
  on public.client_agreement_templates for insert to authenticated
  with check (not public.is_contractor_login()
              and (public.is_platform_admin()
                   or (org_id = public.current_org_id()
                       and public.is_org_admin())));
drop policy if exists client_agreement_templates_update
  on public.client_agreement_templates;
create policy client_agreement_templates_update
  on public.client_agreement_templates for update to authenticated
  using (not public.is_contractor_login()
         and (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin())))
  with check (not public.is_contractor_login()
              and (public.is_platform_admin()
                   or (org_id = public.current_org_id()
                       and public.is_org_admin())));
drop policy if exists client_agreement_templates_delete
  on public.client_agreement_templates;
create policy client_agreement_templates_delete
  on public.client_agreement_templates for delete to authenticated
  using (not public.is_contractor_login()
         and (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin())));

drop trigger if exists trg_client_agreement_templates_updated_at
  on public.client_agreement_templates;
create trigger trg_client_agreement_templates_updated_at
  before update on public.client_agreement_templates
  for each row execute function public.set_updated_at();

-- ============================ Sent MSA/SOW ==================================

create table if not exists public.client_agreements (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete cascade,
  contract_id uuid references public.contracts(id) on delete set null,
  crm_contact_id uuid references public.crm_contacts(id) on delete set null,
  client_profile_id uuid references public.profiles(id) on delete set null,
  template_id uuid references public.client_agreement_templates(id)
    on delete set null,
  doc_kind text not null default 'msa' check (doc_kind in ('msa','sow')),
  title text not null,
  body text not null,                   -- snapshot as sent (variables filled)
  -- Prefilled client/company/contract snapshot (shown in PDF parties box)
  client_company text,
  client_contact text,
  client_email text,
  client_phone text,
  contract_title text,
  contract_number text,
  status text not null default 'draft'
    check (status in ('draft','sent','signed','declined','revoked')),
  assigned_to uuid,                     -- manager scope (contract owner)
  -- iVIbeZ signature, stamped BEFORE the email goes out (admin signs first)
  prime_signer_name text,
  prime_signer_title text,
  prime_signer_email text,
  prime_signed_by uuid,
  prime_signed_at timestamptz,
  prime_signed_ip text,
  -- Client countersignature
  recipient_email text,
  sent_by uuid,
  sent_at timestamptz,
  signer_name text,                     -- typed full legal name
  signer_title text,
  signer_email text,
  signed_at timestamptz,
  signed_ip text,
  signed_user_agent text,
  decline_note text,
  token_hash text unique,               -- SHA-256 hex; raw token only in email
  token_expires_at timestamptz,
  -- Final fully-signed PDF filed into client documents
  final_document_id uuid references public.client_documents(id)
    on delete set null,
  final_storage_path text,
  final_filed_at timestamptz,
  created_by uuid,
  created_at timestamptz default now() not null,
  updated_at timestamptz default now() not null
);

-- Same columns for a pre-existing table (partial earlier run).
alter table public.client_agreements
  add column if not exists assigned_to uuid;
alter table public.client_agreements
  add column if not exists final_document_id uuid
    references public.client_documents(id) on delete set null;
alter table public.client_agreements
  add column if not exists final_storage_path text;
alter table public.client_agreements
  add column if not exists final_filed_at timestamptz;

create index if not exists idx_client_agreements_org_status
  on public.client_agreements(org_id, status, created_at desc);
create index if not exists idx_client_agreements_contract
  on public.client_agreements(contract_id, created_at desc)
  where contract_id is not null;
create index if not exists idx_client_agreements_crm
  on public.client_agreements(crm_contact_id, created_at desc)
  where crm_contact_id is not null;
create index if not exists idx_client_agreements_client_profile
  on public.client_agreements(client_profile_id, created_at desc)
  where client_profile_id is not null;
create index if not exists idx_client_agreements_recipient
  on public.client_agreements(lower(recipient_email))
  where recipient_email is not null;
create index if not exists idx_client_agreements_assigned
  on public.client_agreements(assigned_to, created_at desc)
  where assigned_to is not null;

comment on table public.client_agreements is
  'Client MSA/SOW e-sign: admin signs for iVIbeZ first, client countersigns via /client-agreement/<token> signed link (no login) or client portal. Body is a snapshot; token_hash is SHA-256 of the emailed token. Final signed PDF filed in client_documents (client_agreement_id).';

-- Final-copy link on client_documents: one filed copy per agreement.
alter table public.client_documents
  add column if not exists client_agreement_id uuid
    references public.client_agreements(id) on delete set null;
create unique index if not exists uq_client_documents_client_agreement
  on public.client_documents(client_agreement_id)
  where client_agreement_id is not null;

-- Guard: no send/countersign without the iVIbeZ signature first, and a
-- signed agreement is immutable except final-copy filing fields.
create or replace function public.client_agreement_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status in ('sent','signed')
     and (new.prime_signer_name is null or btrim(new.prime_signer_name) = ''
          or new.prime_signed_at is null) then
    raise exception 'client agreement cannot be sent before iVIbeZ signs first';
  end if;
  if tg_op = 'UPDATE' and old.status = 'signed' then
    if new.status <> 'signed'
       or new.body is distinct from old.body
       or new.title is distinct from old.title
       or new.signer_name is distinct from old.signer_name
       or new.signed_at is distinct from old.signed_at
       or new.prime_signer_name is distinct from old.prime_signer_name
       or new.prime_signed_at is distinct from old.prime_signed_at then
      raise exception 'a signed client agreement is immutable';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.client_agreement_guard() from public;

drop trigger if exists trg_client_agreements_guard
  on public.client_agreements;
create trigger trg_client_agreements_guard
  before insert or update on public.client_agreements
  for each row execute function public.client_agreement_guard();

alter table public.client_agreements enable row level security;
revoke all on public.client_agreements from anon, public;
grant select, insert, update, delete on public.client_agreements
  to authenticated;
grant all on public.client_agreements to service_role;

-- Own-client match: profile link, or the signed-in profile's email equals
-- the recipient/client email (claim parity). Contractor logins excluded
-- by the caller policies via is_contractor_login().
create or replace function public.is_own_client_email(p_email text)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_email is not null and auth.uid() is not null and exists (
    select 1 from public.profiles p
    where p.id = auth.uid()
      and p.email is not null and btrim(p.email) <> ''
      and lower(p.email) = lower(p_email)
      and coalesce(p.role, 'client') not in
          ('member','vendor','contractor','manager','auditor'))
$$;
revoke all on function public.is_own_client_email(text) from public;
grant execute on function public.is_own_client_email(text)
  to authenticated, service_role;

drop policy if exists client_agreements_select on public.client_agreements;
create policy client_agreements_select on public.client_agreements
  for select to authenticated
  using (not public.is_contractor_login()
         and (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin())
              or (org_id = public.current_org_id()
                  and public.current_role_name() = 'manager'
                  and assigned_to = auth.uid())
              or client_profile_id = auth.uid()
              or public.is_own_client_email(recipient_email)
              or public.is_own_client_email(client_email)));
-- Writes via API (service role). Direct authenticated writes: admin, or
-- assigned manager (resend/revoke cleanup) — never client/employee/
-- contractor, so signatures cannot be forged via PostgREST.
drop policy if exists client_agreements_insert on public.client_agreements;
create policy client_agreements_insert on public.client_agreements
  for insert to authenticated
  with check (not public.is_contractor_login()
              and (public.is_platform_admin()
                   or (org_id = public.current_org_id()
                       and public.is_org_admin())));
drop policy if exists client_agreements_update on public.client_agreements;
create policy client_agreements_update on public.client_agreements
  for update to authenticated
  using (not public.is_contractor_login()
         and (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin())
              or (org_id = public.current_org_id()
                  and public.current_role_name() = 'manager'
                  and assigned_to = auth.uid())))
  with check (not public.is_contractor_login()
              and (public.is_platform_admin()
                   or (org_id = public.current_org_id()
                       and public.is_org_admin())
                   or (org_id = public.current_org_id()
                       and public.current_role_name() = 'manager'
                       and assigned_to = auth.uid())));
drop policy if exists client_agreements_delete on public.client_agreements;
create policy client_agreements_delete on public.client_agreements
  for delete to authenticated
  using (not public.is_contractor_login()
         and (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin())));

drop trigger if exists trg_client_agreements_updated_at
  on public.client_agreements;
create trigger trg_client_agreements_updated_at
  before update on public.client_agreements
  for each row execute function public.set_updated_at();

-- ============================ Review requests ===============================

create table if not exists public.client_review_requests (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete cascade,
  contract_id uuid references public.contracts(id) on delete set null,
  invoice_id uuid references public.invoices(id) on delete set null,
  crm_contact_id uuid references public.crm_contacts(id) on delete set null,
  client_profile_id uuid references public.profiles(id) on delete set null,
  client_company text,
  client_contact text,
  client_email text,
  contract_title text,
  trigger_source text not null default 'manual'
    check (trigger_source in ('contract_completed','invoice_paid','manual')),
  status text not null default 'sent'
    check (status in ('sent','submitted','revoked')),
  assigned_to uuid,                     -- manager scope
  recipient_email text,
  requested_by uuid,                    -- null = cron/system
  requested_at timestamptz default now() not null,
  reminder_count integer not null default 0,
  last_reminder_at timestamptz,
  submitted_at timestamptz,
  token_hash text unique,               -- SHA-256 hex; raw token only in email
  token_expires_at timestamptz,
  created_at timestamptz default now() not null,
  updated_at timestamptz default now() not null,
  constraint client_review_requests_target_check
    check (contract_id is not null or invoice_id is not null
           or crm_contact_id is not null)
);

-- One live request per contract / per invoice (idempotent triggers: the
-- completion + paid-invoice paths and the cron scan can all fire safely;
-- a revoked request does not block a fresh ask).
create unique index if not exists uq_client_review_requests_contract
  on public.client_review_requests(contract_id)
  where contract_id is not null and status <> 'revoked';
create unique index if not exists uq_client_review_requests_invoice
  on public.client_review_requests(invoice_id)
  where invoice_id is not null and status <> 'revoked'
    and contract_id is null;
create index if not exists idx_client_review_requests_org_status
  on public.client_review_requests(org_id, status, created_at desc);
create index if not exists idx_client_review_requests_client_profile
  on public.client_review_requests(client_profile_id, created_at desc)
  where client_profile_id is not null;
create index if not exists idx_client_review_requests_recipient
  on public.client_review_requests(lower(recipient_email))
  where recipient_email is not null;
create index if not exists idx_client_review_requests_assigned
  on public.client_review_requests(assigned_to, created_at desc)
  where assigned_to is not null;

comment on table public.client_review_requests is
  'Satisfaction/review ask sent to EVERY client after contract completion / invoice paid (no gating). Signed link /review/<token> (no login) + client portal. One live request per contract/invoice.';

alter table public.client_review_requests enable row level security;
revoke all on public.client_review_requests from anon, public;
grant select, insert, update, delete on public.client_review_requests
  to authenticated;
grant all on public.client_review_requests to service_role;

drop policy if exists client_review_requests_select
  on public.client_review_requests;
create policy client_review_requests_select on public.client_review_requests
  for select to authenticated
  using (not public.is_contractor_login()
         and (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin())
              or (org_id = public.current_org_id()
                  and public.current_role_name() = 'manager'
                  and assigned_to = auth.uid())
              or client_profile_id = auth.uid()
              or public.is_own_client_email(recipient_email)
              or public.is_own_client_email(client_email)));
drop policy if exists client_review_requests_insert
  on public.client_review_requests;
create policy client_review_requests_insert on public.client_review_requests
  for insert to authenticated
  with check (not public.is_contractor_login()
              and (public.is_platform_admin()
                   or (org_id = public.current_org_id()
                       and public.is_org_admin())
                   or (org_id = public.current_org_id()
                       and public.current_role_name() = 'manager'
                       and assigned_to = auth.uid())));
drop policy if exists client_review_requests_update
  on public.client_review_requests;
create policy client_review_requests_update on public.client_review_requests
  for update to authenticated
  using (not public.is_contractor_login()
         and (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin())
              or (org_id = public.current_org_id()
                  and public.current_role_name() = 'manager'
                  and assigned_to = auth.uid())))
  with check (not public.is_contractor_login()
              and (public.is_platform_admin()
                   or (org_id = public.current_org_id()
                       and public.is_org_admin())
                   or (org_id = public.current_org_id()
                       and public.current_role_name() = 'manager'
                       and assigned_to = auth.uid())));
drop policy if exists client_review_requests_delete
  on public.client_review_requests;
create policy client_review_requests_delete on public.client_review_requests
  for delete to authenticated
  using (not public.is_contractor_login()
         and (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin())));

drop trigger if exists trg_client_review_requests_updated_at
  on public.client_review_requests;
create trigger trg_client_review_requests_updated_at
  before update on public.client_review_requests
  for each row execute function public.set_updated_at();

-- ============================ Submitted reviews =============================

create table if not exists public.client_reviews (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete cascade,
  request_id uuid references public.client_review_requests(id)
    on delete set null,
  contract_id uuid references public.contracts(id) on delete set null,
  invoice_id uuid references public.invoices(id) on delete set null,
  crm_contact_id uuid references public.crm_contacts(id) on delete set null,
  client_profile_id uuid references public.profiles(id) on delete set null,
  client_company text,
  client_contact text,
  client_email text,
  contract_title text,
  rating integer not null check (rating between 1 and 5),
  comment text,
  -- Public display: BOTH required. Consent is the client's choice at
  -- submit time; approval is an admin decision afterwards.
  public_consent boolean not null default false,
  public_approved boolean not null default false,
  public_approved_by uuid,
  public_approved_at timestamptz,
  display_name text,                    -- as shown publicly if approved
  assigned_to uuid,                     -- manager scope (from request)
  submitted_via text not null default 'signed_link'
    check (submitted_via in ('signed_link','portal')),
  submitted_ip text,
  submitted_user_agent text,
  created_at timestamptz default now() not null,
  updated_at timestamptz default now() not null
);

-- One review per request.
create unique index if not exists uq_client_reviews_request
  on public.client_reviews(request_id) where request_id is not null;
create index if not exists idx_client_reviews_org_created
  on public.client_reviews(org_id, created_at desc);
create index if not exists idx_client_reviews_public
  on public.client_reviews(public_approved_at desc)
  where public_approved and public_consent;
create index if not exists idx_client_reviews_client_profile
  on public.client_reviews(client_profile_id, created_at desc)
  where client_profile_id is not null;
create index if not exists idx_client_reviews_assigned
  on public.client_reviews(assigned_to, created_at desc)
  where assigned_to is not null;

comment on table public.client_reviews is
  'Client satisfaction reviews (1-5 stars + comment). Never seeded/invented. Public only when public_consent (client) AND public_approved (admin); served via /api/client-reviews/public with safe columns only.';

-- Guard: public approval is admin-only for direct authenticated writes
-- (service-role API enforces the same; auth.uid() is null there).
create or replace function public.client_review_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' and new.public_approved
     and auth.uid() is not null
     and not (public.is_platform_admin()
              or (new.org_id = public.current_org_id()
                  and public.is_org_admin())) then
    raise exception 'only an admin can approve a review for public display';
  end if;
  if tg_op = 'UPDATE'
     and new.public_approved is distinct from old.public_approved
     and auth.uid() is not null
     and not (public.is_platform_admin()
              or (new.org_id = public.current_org_id()
                  and public.is_org_admin())) then
    raise exception 'only an admin can approve a review for public display';
  end if;
  if new.public_approved and not new.public_consent then
    raise exception 'a review cannot be shown publicly without client consent';
  end if;
  return new;
end;
$$;
revoke all on function public.client_review_guard() from public;

drop trigger if exists trg_client_reviews_guard on public.client_reviews;
create trigger trg_client_reviews_guard
  before insert or update on public.client_reviews
  for each row execute function public.client_review_guard();

alter table public.client_reviews enable row level security;
revoke all on public.client_reviews from anon, public;
grant select, insert, update, delete on public.client_reviews
  to authenticated;
grant all on public.client_reviews to service_role;

drop policy if exists client_reviews_select on public.client_reviews;
create policy client_reviews_select on public.client_reviews
  for select to authenticated
  using (not public.is_contractor_login()
         and (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin())
              or (org_id = public.current_org_id()
                  and public.current_role_name() = 'manager'
                  and assigned_to = auth.uid())
              or client_profile_id = auth.uid()
              or public.is_own_client_email(client_email)));
-- Submits go through the API (service role, token/portal auth). Direct
-- authenticated writes: admin cleanup + assigned-manager note-level
-- updates only; approval additionally guarded by the trigger above.
drop policy if exists client_reviews_insert on public.client_reviews;
create policy client_reviews_insert on public.client_reviews
  for insert to authenticated
  with check (not public.is_contractor_login()
              and (public.is_platform_admin()
                   or (org_id = public.current_org_id()
                       and public.is_org_admin())));
drop policy if exists client_reviews_update on public.client_reviews;
create policy client_reviews_update on public.client_reviews
  for update to authenticated
  using (not public.is_contractor_login()
         and (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin())))
  with check (not public.is_contractor_login()
              and (public.is_platform_admin()
                   or (org_id = public.current_org_id()
                       and public.is_org_admin())));
drop policy if exists client_reviews_delete on public.client_reviews;
create policy client_reviews_delete on public.client_reviews
  for delete to authenticated
  using (not public.is_contractor_login()
         and (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin())));

drop trigger if exists trg_client_reviews_updated_at
  on public.client_reviews;
create trigger trg_client_reviews_updated_at
  before update on public.client_reviews
  for each row execute function public.set_updated_at();

-- ============================================================================
-- Verification (run after, in ivibez-test first):
--   select table_name from information_schema.tables
--    where table_schema = 'public' and table_name in
--      ('client_agreement_templates','client_agreements',
--       'client_review_requests','client_reviews') order by 1;  -- 4 rows
--   select column_name from information_schema.columns
--    where table_schema = 'public' and table_name = 'client_documents'
--      and column_name = 'client_agreement_id';                 -- 1 row
--   select tablename, policyname from pg_policies
--    where schemaname = 'public' and tablename like 'client_%'
--    order by 1, 2;  -- select/insert/update/delete on each new table
--   -- As a contractor login: select count(*) from public.client_agreements;
--   --   -> 0. As anon: permission denied / 0 rows. As employee (member): 0.
-- End of Part A fragment.
-- ============================================================================

-- ===== B: recurring billing + compliance + insurance =====
-- ============================================================================
-- b-recurring-compliance.sql — iVIbeZ gaps batch, PART B fragment.
-- Parent agent: fold into the next migration (do NOT run as 0038 from
-- here; this fragment was authored standalone). Idempotent: safe to
-- re-run. Run in ivibez-test first, then production.
--
-- Adds:
--   1. contract_recurring_billing  — recurrence config, 1:1 with a
--      contract (weekly/biweekly/monthly/quarterly, amount, Net terms,
--      deposit, auto-send toggle). Deliberately NOT columns on
--      public.contracts: contracts rows are readable by the client /
--      vendor on the contract and (masked view) by employees, and RLS
--      cannot mask columns. A separate table keeps amounts admin +
--      assigned-manager only.
--   2. contract_invoice_schedule   — one row per period (deposit +
--      recurring), reconciled into the 0033 award-schedule table of
--      the same name (recurring_id IS NOT NULL = recurring row,
--      IS NULL = 0033 award-planned row; see section 2). Cron claims
--      due recurring rows only and creates DRAFT invoices.
--      generation_key is UNIQUE = idempotent generation: re-running
--      the cron, or two overlapping runs, can never double-invoice a
--      period.
--   3. invoice_reminder_events     — escalating payment reminders
--      (before / on / after due date), UNIQUE (invoice_id, stage) so
--      each stage emails at most once.
--   4. contractor_compliance_reminders — W-9 / agreement / insurance /
--      license expiry reminders at 30/14/7/0 days, UNIQUE
--      (contractor_id, kind, expiry_date, stage) = deduped. A renewed
--      document (new expiry_date) naturally gets a fresh set.
--      Plus contractors.w9_expiry_date / agreement_expiry_date so an
--      expiry can be tracked even when the approved document row has
--      no expiry_date (insurance/license columns already exist, 0004).
--   5. company_insurance_policies  — GL / auto / workers comp / bond
--      tracker (carrier, policy number, limits, expiry, certificate
--      in the PRIVATE 'company-insurance' bucket). ADMIN-ONLY: no
--      manager/client/contractor/employee access at all (policy
--      numbers + limits are not assigned-work data).
--   6. company_insurance_alerts    — expiry alert dedupe, UNIQUE
--      (policy_id, expiry_date, stage).
--
-- Needs: organizations/contracts/invoices/contractors (0001/0004/0017)
-- and helpers is_platform_admin() / is_org_admin() / current_org_id()
-- / current_role_name() (0015/0016), touch_updated_at() (0017).
--
-- ROLE MATRIX:
--   recurring billing + schedule : platform / org owner-admin all;
--     manager ONLY contracts assigned to them (contracts.owner_id =
--     auth.uid()); member/client/vendor/auditor/viewer NONE (amounts).
--     auto_send may only be flipped by owner/admin/platform — enforced
--     in the API and by the guard trigger below (direct PostgREST too).
--   invoice_reminder_events      : read follows the invoice (admin /
--     manager assigned); writes service-role (cron) only.
--   compliance reminders         : admin all; contractor own rows read;
--     writes service-role only. (Manager assigned view is served by
--     the API with a reduced field set; no direct table access —
--     0021 precedent: managers lost direct document access, W-9 = PII.)
--   insurance policies + alerts  : platform / org owner-admin ONLY.
--     Certificate bucket likewise admin-only; downloads go through
--     short-lived signed URLs issued by the API after an admin check.
--   anon                         : no grants anywhere.
-- ============================================================================


-- ============================================================================
-- 1. Recurring billing config (1:1 with contract)
-- ============================================================================

create table if not exists public.contract_recurring_billing (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  contract_id uuid not null unique
    references public.contracts(id) on delete cascade,
  enabled boolean not null default true,
  frequency text not null default 'monthly'
    check (frequency in ('weekly','biweekly','monthly','quarterly')),
  -- Amount per period, integer cents (0017 money convention).
  amount_cents bigint not null check (amount_cents > 0),
  description text not null default 'Recurring services'
    check (length(trim(description)) > 0),
  quantity numeric(12,3) not null default 1 check (quantity > 0),
  tax_rate_bps integer not null default 0
    check (tax_rate_bps >= 0 and tax_rate_bps <= 10000),
  discount_cents bigint not null default 0 check (discount_cents >= 0),
  currency text not null default 'usd' check (currency ~ '^[a-z]{3}$'),
  -- Net terms: due_date = issue_date + payment_terms_days (30 = Net 30).
  payment_terms_days integer not null default 30
    check (payment_terms_days in (0, 7, 14, 15, 30, 45, 60, 90)),
  start_date date not null default current_date,
  end_date date,
  next_invoice_date date,
  occurrences_total integer check (occurrences_total is null or occurrences_total > 0),
  -- Admin-only toggle (guard trigger + API): cron emails the invoice
  -- (signed pay link) right after generating it instead of leaving a
  -- draft for review. Default OFF.
  auto_send boolean not null default false,
  -- Deposit: 'none' | fixed cents | percent (basis points of one
  -- period amount, 5000 = 50%). Generated once as its own invoice.
  deposit_type text not null default 'none'
    check (deposit_type in ('none','fixed','percent')),
  deposit_amount_cents bigint check (deposit_amount_cents is null or deposit_amount_cents > 0),
  deposit_percent_bps integer
    check (deposit_percent_bps is null or (deposit_percent_bps > 0 and deposit_percent_bps <= 10000)),
  deposit_invoice_id uuid references public.invoices(id) on delete set null,
  -- Billing snapshot overrides; null = resolve from contract client /
  -- CRM contact at generation time (same inheritance as invoice create).
  billing_name text,
  billing_email text,
  billing_address text,
  notes text,  -- client-visible invoice notes template
  assigned_to uuid,  -- manager responsible (invoice assigned_to mirror)
  created_by uuid,
  created_at timestamptz default now() not null,
  updated_at timestamptz default now() not null,
  constraint contract_recurring_billing_dates
    check (end_date is null or end_date >= start_date),
  constraint contract_recurring_billing_deposit
    check ((deposit_type = 'none')
        or (deposit_type = 'fixed' and deposit_amount_cents is not null)
        or (deposit_type = 'percent' and deposit_percent_bps is not null))
);

create index if not exists idx_recurring_billing_due
  on public.contract_recurring_billing(next_invoice_date)
  where enabled;
create index if not exists idx_recurring_billing_org
  on public.contract_recurring_billing(org_id);

drop trigger if exists contract_recurring_billing_touch
  on public.contract_recurring_billing;
create trigger contract_recurring_billing_touch
  before update on public.contract_recurring_billing
  for each row execute function public.touch_updated_at();

-- auto_send is admin-only even via direct PostgREST: a manager who can
-- edit the rest of the row cannot flip (or clear) the toggle.
create or replace function public.guard_recurring_auto_send()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' and new.auto_send
     and not (public.is_platform_admin()
              or (new.org_id = public.current_org_id() and public.is_org_admin())) then
    raise exception 'auto_send can only be enabled by an owner/admin';
  end if;
  if tg_op = 'UPDATE' and new.auto_send is distinct from old.auto_send
     and not (public.is_platform_admin()
              or (new.org_id = public.current_org_id() and public.is_org_admin())) then
    raise exception 'auto_send can only be changed by an owner/admin';
  end if;
  return new;
end $$;

drop trigger if exists contract_recurring_billing_auto_send_guard
  on public.contract_recurring_billing;
create trigger contract_recurring_billing_auto_send_guard
  before insert or update on public.contract_recurring_billing
  for each row execute function public.guard_recurring_auto_send();


-- ============================================================================
-- 2. Invoice schedule rows (deposit + each recurring period)
--    RECONCILED with the 0033 award schedule — ONE table, two row kinds:
--      recurring_id IS NULL     = 0033 award-planned row (label,
--                                 seed_key, status draft/scheduled/
--                                 invoiced/paid/void; client reads own)
--      recurring_id IS NOT NULL = 0038 recurring row (kind deposit/
--                                 recurring, generation_key, status
--                                 scheduled/generated/skipped/
--                                 cancelled/failed; staff only)
--    0033 already created this table, so the CREATE below no-ops on a
--    real database (that no-op + an index on the then-missing
--    scheduled_date column was the original 42703 failure). The ALTERs
--    after it add whichever columns the existing shape lacks, backfill
--    legacy rows, and merge the check constraints into the union of
--    both vocabularies. Safe on: legacy 0033 table with seeded rows, a
--    fresh database, and a partial earlier run of this file.
-- ============================================================================

create table if not exists public.contract_invoice_schedule (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  contract_id uuid not null references public.contracts(id) on delete cascade,
  recurring_id uuid not null
    references public.contract_recurring_billing(id) on delete cascade,
  kind text not null default 'recurring'
    check (kind in ('deposit','recurring')),
  period_start date not null,
  period_end date,
  scheduled_date date not null,  -- issue date the cron generates on
  due_date date not null,
  amount_cents bigint not null check (amount_cents > 0),
  description text not null,
  status text not null default 'scheduled'
    check (status in ('scheduled','generated','skipped','cancelled','failed')),
  invoice_id uuid unique references public.invoices(id) on delete set null,
  -- Idempotency: one schedule row per contract/kind/period, ever.
  generation_key text not null unique,
  generated_at timestamptz,
  auto_sent_at timestamptz,
  error text,
  created_by uuid,
  created_at timestamptz default now() not null,
  updated_at timestamptz default now() not null
);

-- 0038 recurring columns onto a pre-existing 0033 table. All nullable:
-- legacy award rows have no recurring config / generation key, and
-- recurring_id IS NULL is exactly how the app tells the two apart.
alter table public.contract_invoice_schedule
  add column if not exists recurring_id uuid,
  add column if not exists kind text,
  add column if not exists scheduled_date date,
  add column if not exists description text,
  add column if not exists generation_key text,
  add column if not exists generated_at timestamptz,
  add column if not exists auto_sent_at timestamptz,
  add column if not exists error text;
-- 0033 award columns onto a fresh 0038-shaped table (same convergence
-- from the other direction).
alter table public.contract_invoice_schedule
  add column if not exists proposal_id uuid,
  add column if not exists label text,
  add column if not exists currency text default 'usd',
  add column if not exists sort_order integer default 0,
  add column if not exists seed_key text,
  add column if not exists notes text;

-- Relax NOT NULLs that only one shape had. org_id stays nullable
-- (0033 legacy rows may have it null; the guard trigger stamps it from
-- the contract on every write, and the backfill below fills old rows).
-- label/recurring_id/kind/period_start/scheduled_date/due_date/
-- description/generation_key are each required by one feature and
-- absent in the other, so neither side may demand them table-wide;
-- the app + guard trigger fill them per row kind.
alter table public.contract_invoice_schedule
  alter column org_id drop not null,
  alter column recurring_id drop not null,
  alter column kind drop not null,
  alter column kind drop default,
  alter column label drop not null,
  alter column period_start drop not null,
  alter column scheduled_date drop not null,
  alter column due_date drop not null,
  alter column description drop not null,
  alter column generation_key drop not null,
  alter column currency set default 'usd',
  alter column sort_order set default 0,
  -- Converged default is the 0033 one ('draft' = planned, not yet
  -- issued). Recurring inserts set status='scheduled' explicitly and
  -- the guard trigger maps a recurring 'draft' to 'scheduled', so the
  -- cron vocabulary never depends on this default.
  alter column status set default 'draft',
  alter column amount_cents set default 0;

-- Backfills (null-only, so re-runs and live rows are untouched).
-- kind/generation_key deliberately stay NULL on legacy rows: kind null
-- + recurring_id null is the award-row marker, and a fabricated
-- generation_key would pollute the recurring idempotency namespace
-- (the unique index below treats NULLs as distinct).
update public.contract_invoice_schedule s
   set org_id = c.org_id
  from public.contracts c
 where c.id = s.contract_id and s.org_id is null;
update public.contract_invoice_schedule
   set description = label
 where description is null and label is not null;
update public.contract_invoice_schedule
   set label = description
 where (label is null or btrim(label) = '') and description is not null;
update public.contract_invoice_schedule
   set scheduled_date = coalesce(due_date, period_start)
 where scheduled_date is null;
update public.contract_invoice_schedule
   set currency = 'usd' where currency is null;
update public.contract_invoice_schedule
   set sort_order = 0 where sort_order is null;

-- Merge check constraints into the union of both vocabularies. The
-- existing constraint names may be auto-generated
-- (contract_invoice_schedule_status_check etc.), so find every check
-- mentioning the column and replace it with one named constraint.
-- amount_cents keeps >= 0 (0033 seed rows may be 0; recurring amounts
-- are validated > 0 in the API) — never tightened to the 0038 > 0.
do $$
declare
  r record;
  v_col text;
begin
  foreach v_col in array array['status','amount_cents','label','kind','currency']
  loop
    for r in
      select con.conname
        from pg_constraint con
        join pg_class rel on rel.oid = con.conrelid
        join pg_namespace nsp on nsp.oid = rel.relnamespace
       where nsp.nspname = 'public'
         and rel.relname = 'contract_invoice_schedule'
         and con.contype = 'c'
         and pg_get_constraintdef(con.oid) ~ ('\m' || v_col || '\M')
    loop
      execute format(
        'alter table public.contract_invoice_schedule drop constraint %I',
        r.conname);
    end loop;
  end loop;
end $$;

alter table public.contract_invoice_schedule
  add constraint contract_invoice_schedule_status_check
    check (status in ('draft','scheduled','invoiced','paid','void',
                      'generated','skipped','cancelled','failed')),
  add constraint contract_invoice_schedule_amount_cents_check
    check (amount_cents >= 0),
  add constraint contract_invoice_schedule_label_check
    check (label is null or btrim(label) <> ''),
  add constraint contract_invoice_schedule_kind_check
    check (kind is null or kind in ('deposit','recurring')),
  add constraint contract_invoice_schedule_currency_check
    check (currency ~ '^[a-z]{3}$');

-- Period sanity (0033 had it named; add on the fresh shape).
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'contract_invoice_schedule_period_check'
       and conrelid = 'public.contract_invoice_schedule'::regclass
  ) then
    alter table public.contract_invoice_schedule
      add constraint contract_invoice_schedule_period_check
        check (period_start is null or period_end is null
               or period_end >= period_start);
  end if;
end $$;

-- Foreign keys for the columns added by ALTER (guarded by the
-- auto-generated names the fresh CREATE would have used).
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'contract_invoice_schedule_recurring_id_fkey'
       and conrelid = 'public.contract_invoice_schedule'::regclass
  ) then
    alter table public.contract_invoice_schedule
      add constraint contract_invoice_schedule_recurring_id_fkey
        foreign key (recurring_id)
        references public.contract_recurring_billing(id)
        on delete cascade;
  end if;
  if not exists (
    select 1 from pg_constraint
     where conname = 'contract_invoice_schedule_proposal_id_fkey'
       and conrelid = 'public.contract_invoice_schedule'::regclass
  ) then
    alter table public.contract_invoice_schedule
      add constraint contract_invoice_schedule_proposal_id_fkey
        foreign key (proposal_id)
        references public.proposals(id)
        on delete set null;
  end if;
end $$;

-- generation_key uniqueness = recurring idempotency. FULL unique index
-- (not partial): PostgREST upsert onConflict='generation_key' needs a
-- plain unique index to infer; NULL generation_keys (award rows) are
-- distinct, so legacy rows never collide. Skipped when the fresh
-- CREATE's unique constraint already covers the column.
do $$
begin
  if not exists (
    select 1
      from pg_index i
      join pg_class rel on rel.oid = i.indrelid
      join pg_namespace nsp on nsp.oid = rel.relnamespace
     where nsp.nspname = 'public'
       and rel.relname = 'contract_invoice_schedule'
       and i.indisunique
       and i.indpred is null
       and i.indnatts = 1
       and (select a.attname from pg_attribute a
             where a.attrelid = rel.oid and a.attnum = i.indkey[0])
           = 'generation_key'
  ) then
    create unique index uq_invoice_schedule_generation_key
      on public.contract_invoice_schedule(generation_key);
  end if;
end $$;

-- One generated invoice per recurring row. Partial on recurring rows
-- only: legacy award rows may legitimately share an invoice_id in old
-- data, and a table-wide unique could fail this migration on them.
create unique index if not exists uq_invoice_schedule_recurring_invoice
  on public.contract_invoice_schedule(invoice_id)
  where invoice_id is not null and recurring_id is not null;

create index if not exists idx_invoice_schedule_due
  on public.contract_invoice_schedule(scheduled_date)
  where status = 'scheduled' and recurring_id is not null;
-- NOT idx_invoice_schedule_contract: 0033 already owns that name for
-- (contract_id, sort_order); reusing it would silently no-op.
create index if not exists idx_invoice_schedule_contract_scheduled
  on public.contract_invoice_schedule(contract_id, scheduled_date);
create index if not exists idx_invoice_schedule_recurring
  on public.contract_invoice_schedule(recurring_id, scheduled_date)
  where recurring_id is not null;
-- 0033 indexes, ensured on the fresh shape too (no-ops on legacy).
create unique index if not exists idx_invoice_schedule_seed_unique
  on public.contract_invoice_schedule(contract_id, seed_key)
  where seed_key is not null;
create index if not exists idx_invoice_schedule_contract
  on public.contract_invoice_schedule(contract_id, sort_order);
create index if not exists idx_invoice_schedule_org_due
  on public.contract_invoice_schedule(org_id, due_date)
  where status in ('draft','scheduled');
create index if not exists idx_invoice_schedule_invoice
  on public.contract_invoice_schedule(invoice_id)
  where invoice_id is not null;

comment on table public.contract_invoice_schedule is
  'Unified invoice schedule: recurring_id IS NULL = 0033 award-planned rows (label/seed_key, draft/scheduled/invoiced/paid/void, client reads own); recurring_id IS NOT NULL = 0038 recurring-billing rows (kind/generation_key, scheduled/generated/skipped/cancelled/failed, staff only, cron generates draft invoices). Admin/manager-owner manage; employee and contractor get nothing (dollars).';

-- Guard trigger: 0033 behaviour preserved (org stamped from contract,
-- only owner/admin/manager may update, linked invoice must belong to
-- the same contract) plus per-kind field reconciliation so neither
-- feature's inserts can fail on the other feature's columns.
create or replace function public.contract_invoice_schedule_guard()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  select c.org_id into new.org_id
    from public.contracts c where c.id = new.contract_id;
  new.updated_at := now();
  if tg_op = 'UPDATE'
     and auth.uid() is not null and not public.is_service_role()
     and not public.can_manage_contract_ops(old.contract_id) then
    raise exception
      'only an owner/admin/manager can change the invoice schedule'
      using errcode = '42501';
  end if;
  -- A linked invoice must belong to the same contract (or be unlinked
  -- to any contract); never point a schedule row at another
  -- contract's invoice.
  if new.invoice_id is not null and exists (
       select 1 from public.invoices i
       where i.id = new.invoice_id
         and i.contract_id is not null
         and i.contract_id is distinct from new.contract_id) then
    raise exception 'invoice belongs to a different contract'
      using errcode = '23514';
  end if;
  -- label (0033) and description (0038) mirror each other.
  if (new.label is null or btrim(new.label) = '')
     and new.description is not null then
    new.label := new.description;
  end if;
  if new.description is null and new.label is not null then
    new.description := new.label;
  end if;
  if new.scheduled_date is null then
    new.scheduled_date := coalesce(new.due_date, new.period_start);
  end if;
  if new.recurring_id is not null then
    if new.kind is null then
      new.kind := 'recurring';
    end if;
    -- Recurring vocabulary has no 'draft'; a recurring row landing on
    -- the converged table default means 'scheduled' (cron-eligible).
    if new.status is null or new.status = 'draft' then
      new.status := 'scheduled';
    end if;
  elsif new.status is null then
    new.status := 'draft';
  end if;
  return new;
end $$;
revoke all on function public.contract_invoice_schedule_guard()
  from public;
drop trigger if exists trg_invoice_schedule_guard
  on public.contract_invoice_schedule;
create trigger trg_invoice_schedule_guard
  before insert or update on public.contract_invoice_schedule
  for each row execute function public.contract_invoice_schedule_guard();

drop trigger if exists contract_invoice_schedule_touch
  on public.contract_invoice_schedule;
create trigger contract_invoice_schedule_touch
  before update on public.contract_invoice_schedule
  for each row execute function public.touch_updated_at();


-- ============================================================================
-- 3. Escalating payment-reminder dedupe
-- ============================================================================

create table if not exists public.invoice_reminder_events (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  -- before_7 | before_3 | due_today | after_3 | after_7 | after_14 |
  -- after_30 | after_45 | after_60 ... (lib/billing/payment-reminders)
  stage text not null,
  email_status text,  -- sent | failed | not_configured
  sent_at timestamptz default now() not null,
  constraint invoice_reminder_events_once unique (invoice_id, stage)
);

create index if not exists idx_invoice_reminder_events_invoice
  on public.invoice_reminder_events(invoice_id, sent_at desc);


-- ============================================================================
-- 4. Contractor compliance expiry reminders
-- ============================================================================

alter table public.contractors
  add column if not exists w9_expiry_date date,
  add column if not exists agreement_expiry_date date;

comment on column public.contractors.w9_expiry_date is
  'Optional W-9 expiry/refresh date tracked for compliance reminders (Part B). Null = no expiry tracked; the approved w9 document expiry_date is also honoured.';
comment on column public.contractors.agreement_expiry_date is
  'Optional subcontractor-agreement expiry/renewal date for compliance reminders (Part B). Null = no expiry tracked; the approved agreement document expiry_date is also honoured.';

create table if not exists public.contractor_compliance_reminders (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete cascade,
  contractor_id uuid not null references public.contractors(id) on delete cascade,
  kind text not null
    check (kind in ('w9','agreement','insurance','license','cert')),
  expiry_date date not null,
  stage text not null check (stage in ('30','14','7','0')),
  contractor_email_status text,  -- sent | failed | not_configured | no_email
  admin_email_status text,
  sent_at timestamptz default now() not null,
  constraint contractor_compliance_reminders_once
    unique (contractor_id, kind, expiry_date, stage)
);

create index if not exists idx_compliance_reminders_contractor
  on public.contractor_compliance_reminders(contractor_id, sent_at desc);


-- ============================================================================
-- 5. Company insurance / bonding tracker (admin-only)
-- ============================================================================

create table if not exists public.company_insurance_policies (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  policy_type text not null
    check (policy_type in ('general_liability','auto','workers_comp',
                           'bond','professional_liability','umbrella','other')),
  carrier text not null check (length(trim(carrier)) > 0),
  policy_number text,  -- admin-only table; never in capability summary
  -- Limits as entered (cents). each_occurrence / aggregate are the two
  -- numbers capability statements quote; other limits go in notes.
  each_occurrence_cents bigint check (each_occurrence_cents is null or each_occurrence_cents >= 0),
  aggregate_cents bigint check (aggregate_cents is null or aggregate_cents >= 0),
  deductible_cents bigint check (deductible_cents is null or deductible_cents >= 0),
  premium_cents bigint check (premium_cents is null or premium_cents >= 0),
  effective_date date,
  expiry_date date,
  status text not null default 'active'
    check (status in ('active','expired','cancelled','pending')),
  agent_name text,
  agent_email text,
  agent_phone text,
  -- Certificate of insurance in the private bucket below:
  -- {org_id}/{policy_id}/{file}. Never a public URL.
  certificate_path text,
  certificate_file_name text,
  certificate_mime_type text,
  certificate_size_bytes bigint
    check (certificate_size_bytes is null
           or (certificate_size_bytes >= 0 and certificate_size_bytes <= 10485760)),
  notes text,  -- admin-only internal notes
  created_by uuid,
  created_at timestamptz default now() not null,
  updated_at timestamptz default now() not null,
  constraint company_insurance_policies_dates
    check (expiry_date is null or effective_date is null
           or expiry_date >= effective_date)
);

create index if not exists idx_company_insurance_org_expiry
  on public.company_insurance_policies(org_id, expiry_date)
  where status = 'active';

drop trigger if exists company_insurance_policies_touch
  on public.company_insurance_policies;
create trigger company_insurance_policies_touch
  before update on public.company_insurance_policies
  for each row execute function public.touch_updated_at();

create table if not exists public.company_insurance_alerts (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  policy_id uuid not null
    references public.company_insurance_policies(id) on delete cascade,
  expiry_date date not null,
  stage text not null check (stage in ('60','30','14','7','0')),
  email_status text,
  sent_at timestamptz default now() not null,
  constraint company_insurance_alerts_once
    unique (policy_id, expiry_date, stage)
);

-- Private certificate bucket (PDF/JPG/PNG/WEBP/DOC/DOCX, 10 MB) —
-- same shape as contractor-documents (0021). public = false, always.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('company-insurance', 'company-insurance', false, 10485760,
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


-- ============================================================================
-- 6. RLS helpers + policies + grants
-- ============================================================================

-- Recurring amounts: platform / org admin / manager the contract is
-- assigned to (contracts.owner_id). Member, client and vendor are
-- excluded even on their own contract — amounts are staff-only here.
create or replace function public.can_access_recurring_billing(p_contract_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_contract_id is not null and exists (
    select 1 from public.contracts c
    where c.id = p_contract_id
      and (public.is_platform_admin()
           or (c.org_id = public.current_org_id() and public.is_org_admin())
           or (c.org_id = public.current_org_id()
               and public.current_role_name() = 'manager'
               and c.owner_id = auth.uid())))
$$;

revoke all on function public.can_access_recurring_billing(uuid) from public;
grant execute on function public.can_access_recurring_billing(uuid)
  to authenticated, service_role;

alter table public.contract_recurring_billing enable row level security;
alter table public.contract_invoice_schedule enable row level security;
alter table public.invoice_reminder_events enable row level security;
alter table public.contractor_compliance_reminders enable row level security;
alter table public.company_insurance_policies enable row level security;
alter table public.company_insurance_alerts enable row level security;

-- Recurring config: read/write follow the contract assignment;
-- delete admin-only (managers disable instead).
drop policy if exists contract_recurring_billing_select on public.contract_recurring_billing;
create policy contract_recurring_billing_select on public.contract_recurring_billing
  for select to authenticated
  using (public.can_access_recurring_billing(contract_id)
         and (public.is_platform_admin() or org_id = public.current_org_id()));
drop policy if exists contract_recurring_billing_insert on public.contract_recurring_billing;
create policy contract_recurring_billing_insert on public.contract_recurring_billing
  for insert to authenticated
  with check (public.can_access_recurring_billing(contract_id)
              and (public.is_platform_admin() or org_id = public.current_org_id()));
drop policy if exists contract_recurring_billing_update on public.contract_recurring_billing;
create policy contract_recurring_billing_update on public.contract_recurring_billing
  for update to authenticated
  using (public.can_access_recurring_billing(contract_id))
  with check (public.can_access_recurring_billing(contract_id)
              and (public.is_platform_admin() or org_id = public.current_org_id()));
drop policy if exists contract_recurring_billing_delete on public.contract_recurring_billing;
create policy contract_recurring_billing_delete on public.contract_recurring_billing
  for delete to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()));

-- Schedule rows (unified 0033+0038 table): ONE policy set. The 0033
-- policies were named invoice_schedule_* and the original 0038 draft
-- added contract_invoice_schedule_* alongside them — permissive
-- policies OR together, which would have let the client read
-- recurring rows (error/generation internals) too. Drop both naming
-- sets and recreate: admin all, manager assigned-contract only,
-- client reads OWN award-planned rows only (recurring_id IS NULL),
-- employee/contractor nothing. Generation itself is cron / API
-- (service role); these policies are the direct-PostgREST net.
drop policy if exists invoice_schedule_select on public.contract_invoice_schedule;
drop policy if exists invoice_schedule_insert on public.contract_invoice_schedule;
drop policy if exists invoice_schedule_update on public.contract_invoice_schedule;
drop policy if exists invoice_schedule_delete on public.contract_invoice_schedule;
drop policy if exists contract_invoice_schedule_select on public.contract_invoice_schedule;
create policy contract_invoice_schedule_select on public.contract_invoice_schedule
  for select to authenticated
  using (public.can_manage_contract_ops(contract_id)
         or (recurring_id is null
             and public.is_contract_client(contract_id)));
drop policy if exists contract_invoice_schedule_insert on public.contract_invoice_schedule;
create policy contract_invoice_schedule_insert on public.contract_invoice_schedule
  for insert to authenticated
  with check (public.can_manage_contract_ops(contract_id));
drop policy if exists contract_invoice_schedule_update on public.contract_invoice_schedule;
create policy contract_invoice_schedule_update on public.contract_invoice_schedule
  for update to authenticated
  using (public.can_manage_contract_ops(contract_id))
  with check (public.can_manage_contract_ops(contract_id));
drop policy if exists contract_invoice_schedule_delete on public.contract_invoice_schedule;
create policy contract_invoice_schedule_delete on public.contract_invoice_schedule
  for delete to authenticated
  using (public.can_decide_scope_change(contract_id));

-- Reminder events: read follows invoice manage scope (0017 helper:
-- admin / manager assigned; client excluded — reminder cadence is
-- internal). No authenticated writes: cron service role only.
drop policy if exists invoice_reminder_events_select on public.invoice_reminder_events;
create policy invoice_reminder_events_select on public.invoice_reminder_events
  for select to authenticated
  using (public.can_manage_invoice(invoice_id));

-- Compliance reminders: admin all; contractor reads ONLY their own
-- (profile link or login email match, same identity rule as 0021).
-- No authenticated writes: cron service role only.
drop policy if exists contractor_compliance_reminders_select
  on public.contractor_compliance_reminders;
create policy contractor_compliance_reminders_select
  on public.contractor_compliance_reminders
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or exists (
           select 1 from public.contractors c
           where c.id = contractor_compliance_reminders.contractor_id
             and (c.profile_id = auth.uid()
                  or (c.email is not null
                      and lower(c.email) = lower(coalesce(
                        (select p.email from public.profiles p
                          where p.id = auth.uid()), ''))))));

-- Insurance: ADMIN-ONLY, every verb. No manager-assigned view.
drop policy if exists company_insurance_policies_select on public.company_insurance_policies;
create policy company_insurance_policies_select on public.company_insurance_policies
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()));
drop policy if exists company_insurance_policies_insert on public.company_insurance_policies;
create policy company_insurance_policies_insert on public.company_insurance_policies
  for insert to authenticated
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin()));
drop policy if exists company_insurance_policies_update on public.company_insurance_policies;
create policy company_insurance_policies_update on public.company_insurance_policies
  for update to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()))
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin()));
drop policy if exists company_insurance_policies_delete on public.company_insurance_policies;
create policy company_insurance_policies_delete on public.company_insurance_policies
  for delete to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()));

drop policy if exists company_insurance_alerts_select on public.company_insurance_alerts;
create policy company_insurance_alerts_select on public.company_insurance_alerts
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()));
-- alerts: no authenticated writes (cron service role only).

-- Certificate storage: admin-only, path {org_id}/{policy_id}/{file}.
drop policy if exists company_insurance_storage_select on storage.objects;
create policy company_insurance_storage_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'company-insurance'
    and (public.is_platform_admin()
         or ((storage.foldername(name))[1] = public.current_org_id()::text
             and public.is_org_admin()))
  );
drop policy if exists company_insurance_storage_insert on storage.objects;
create policy company_insurance_storage_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'company-insurance'
    and (public.is_platform_admin()
         or ((storage.foldername(name))[1] = public.current_org_id()::text
             and public.is_org_admin()))
  );
drop policy if exists company_insurance_storage_update on storage.objects;
create policy company_insurance_storage_update on storage.objects
  for update to authenticated
  using (
    bucket_id = 'company-insurance'
    and (public.is_platform_admin()
         or ((storage.foldername(name))[1] = public.current_org_id()::text
             and public.is_org_admin()))
  )
  with check (
    bucket_id = 'company-insurance'
    and (public.is_platform_admin()
         or ((storage.foldername(name))[1] = public.current_org_id()::text
             and public.is_org_admin()))
  );
drop policy if exists company_insurance_storage_delete on storage.objects;
create policy company_insurance_storage_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'company-insurance'
    and (public.is_platform_admin()
         or ((storage.foldername(name))[1] = public.current_org_id()::text
             and public.is_org_admin()))
  );

revoke all on public.contract_recurring_billing,
  public.contract_invoice_schedule, public.invoice_reminder_events,
  public.contractor_compliance_reminders,
  public.company_insurance_policies, public.company_insurance_alerts
  from anon, public;
grant select, insert, update, delete
  on public.contract_recurring_billing, public.contract_invoice_schedule,
     public.company_insurance_policies
  to authenticated;
grant select on public.invoice_reminder_events,
  public.contractor_compliance_reminders, public.company_insurance_alerts
  to authenticated;
grant all on public.contract_recurring_billing,
  public.contract_invoice_schedule, public.invoice_reminder_events,
  public.contractor_compliance_reminders,
  public.company_insurance_policies, public.company_insurance_alerts
  to service_role;

-- ============================================================================
-- Verification (ivibez-test first):
-- select tablename, policyname, cmd from pg_policies
--  where schemaname = 'public' and tablename in
--    ('contract_recurring_billing','contract_invoice_schedule',
--     'invoice_reminder_events','contractor_compliance_reminders',
--     'company_insurance_policies','company_insurance_alerts')
--  order by tablename, policyname;
--   -- recurring/schedule/insurance: 4 each; reminder events,
--   -- compliance reminders, insurance alerts: SELECT only.
-- select id, public from storage.buckets where id = 'company-insurance';
--   -- company-insurance | false
-- Role spot checks (app/PostgREST JWTs; SQL editor bypasses RLS):
--   member/vendor/client: select count(*) from
--     public.contract_recurring_billing;                 -- 0
--   manager: select count(*) from public.contract_invoice_schedule s
--     where not public.can_access_recurring_billing(s.contract_id); -- 0
--   client: select count(*) from public.contract_invoice_schedule
--     where recurring_id is not null;  -- 0 (own award rows only)
--   select status, count(*) from public.contract_invoice_schedule
--     group by 1;  -- award draft/invoiced + recurring scheduled/...
--   manager/member/vendor/client: select count(*) from
--     public.company_insurance_policies;                 -- 0
-- End of b-recurring-compliance.sql
-- ============================================================================

-- ===== C: time clock + retention + push + health =====
-- ============================================================================
-- Part C gaps fragment: self-perform time tracking (feature-flagged OFF),
-- document retention / audit export support, PWA web-push subscriptions,
-- system-health cron runs / backup records / alert dedupe.
--
-- FRAGMENT ONLY: parent integrates this into the next migration (0038+).
-- Do NOT run standalone against production without the parent migration
-- wrapper. Idempotent: create table/index if not exists, add column if not
-- exists, drop policy/trigger if exists + recreate. Safe to re-run.
-- Test in ivibez-test first, then production.
--
-- Depends on existing helpers (0001/0016/0030/0033):
--   public.current_org_id(), public.current_role_name(),
--   public.is_platform_admin(), public.is_org_admin(),
--   public.can_manage_contract(uuid), public.is_own_employee(uuid),
--   public.contract_employee_assignments (0033),
--   public.timesheets.contract_id (0032).
--
-- Visibility model enforced here (API routes re-check the same rules;
-- service-role routes bypass RLS so their checks are load-bearing):
--   * owner/admin: everything in their org (+ platform admin: all orgs)
--   * manager: time segments/geofences only for contracts assigned to
--     them (contracts.owner_id = manager); no retention/system tables
--   * employee (member): own time segments + own push subscriptions;
--     no dollar columns exist on any table in this fragment
--   * client / vendor (contractor) / auditor / viewer: nothing here,
--     except auditor keeps existing audit_logs SELECT (0030) for export
-- ============================================================================

-- ============================================================================
-- 1. Time tracking settings (per org, OFF by default)
-- ============================================================================
-- Clock-in/out was previously brainstorming-only; it ships dark. No row =
-- disabled. An owner/admin must explicitly enable it per org (Settings ->
-- Time Tracking) before any employee can clock in. The guard trigger in
-- section 3 enforces this even for service-role API writes.

create table if not exists public.time_tracking_settings (
  org_id uuid not null primary key
    references public.organizations(id) on delete cascade,
  clock_enabled boolean not null default false,
  -- off: never check location; warn: record + require acknowledgement
  -- when outside the fence (default); enforce: hard-block outside.
  geofence_mode text not null default 'warn'
    check (geofence_mode in ('off','warn','enforce')),
  -- When true, clock in/out without browser coordinates is rejected
  -- (only meaningful when the contract has a geofence; see trigger).
  require_location boolean not null default false,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.time_tracking_settings is
  'Per-org self-perform clock in/out feature flag (Part C). clock_enabled defaults false; admin enables. geofence_mode warn = warn+acknowledge, enforce = hard block.';

-- ============================================================================
-- 2. Contract site geofences
-- ============================================================================
-- Separate table (not contracts columns) so site coordinates never ride
-- along in contracts_visible / client or contractor contract payloads.

create table if not exists public.contract_site_geofences (
  contract_id uuid not null primary key
    references public.contracts(id) on delete cascade,
  org_id uuid references public.organizations(id) on delete cascade,
  site_label text,
  latitude double precision not null
    check (latitude >= -90 and latitude <= 90),
  longitude double precision not null
    check (longitude >= -180 and longitude <= 180),
  radius_m integer not null default 200
    check (radius_m >= 25 and radius_m <= 5000),
  geofence_enabled boolean not null default true,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_contract_site_geofences_org
  on public.contract_site_geofences(org_id);

comment on table public.contract_site_geofences is
  'Optional job-site geofence per contract (Part C). Admin/manager-assigned read; employees never read coordinates directly (API returns label/radius + server-computed in/out).';

-- ============================================================================
-- 3. Time clock segments
-- ============================================================================
-- One row per clock-in -> clock-out segment against an assigned contract.
-- On clock-out the API writes draft timesheet row(s) (split by ET date,
-- entry_type=work, contract_id set) and links them via
-- time_clock_segment_timesheets. Saturday-submit / Tuesday-approval /
-- no-self-approval stay entirely in the existing timesheets guard (0013);
-- segments themselves are never submitted or approved.
-- No pay-rate / dollar columns anywhere here (employee-visible).

create table if not exists public.time_clock_segments (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete cascade,
  employee_id uuid not null
    references public.employees(id) on delete cascade,
  profile_id uuid not null,               -- employee login (profiles.id)
  contract_id uuid not null
    references public.contracts(id) on delete cascade,
  assignment_id uuid
    references public.contract_employee_assignments(id) on delete set null,
  clock_in_at timestamptz not null default now(),
  clock_out_at timestamptz,
  status text not null default 'open'
    check (status in ('open','closed','corrected','void')),
  source text not null default 'clock'
    check (source in ('clock','admin_correction')),
  clock_in_latitude double precision
    check (clock_in_latitude is null
           or (clock_in_latitude >= -90 and clock_in_latitude <= 90)),
  clock_in_longitude double precision
    check (clock_in_longitude is null
           or (clock_in_longitude >= -180 and clock_in_longitude <= 180)),
  clock_in_accuracy_m double precision
    check (clock_in_accuracy_m is null or clock_in_accuracy_m >= 0),
  clock_out_latitude double precision
    check (clock_out_latitude is null
           or (clock_out_latitude >= -90 and clock_out_latitude <= 90)),
  clock_out_longitude double precision
    check (clock_out_longitude is null
           or (clock_out_longitude >= -180 and clock_out_longitude <= 180)),
  clock_out_accuracy_m double precision
    check (clock_out_accuracy_m is null or clock_out_accuracy_m >= 0),
  -- in | out | unknown (no coords) | not_configured (no fence / mode off)
  clock_in_geofence_status text not null default 'unknown'
    check (clock_in_geofence_status in ('in','out','unknown','not_configured')),
  clock_in_distance_m double precision,
  clock_in_warning_acknowledged boolean not null default false,
  clock_out_geofence_status text
    check (clock_out_geofence_status is null
           or clock_out_geofence_status in ('in','out','unknown','not_configured')),
  clock_out_distance_m double precision,
  clock_out_warning_acknowledged boolean not null default false,
  note text,
  -- Admin correction audit (originals preserved on first correction).
  corrected_by uuid,
  corrected_at timestamptz,
  correction_reason text,
  original_clock_in_at timestamptz,
  original_clock_out_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint time_clock_segments_period_check
    check (clock_out_at is null or clock_out_at > clock_in_at),
  constraint time_clock_segments_open_check
    check (status <> 'open' or clock_out_at is null)
);

-- Same columns for a pre-existing table (partial earlier run).
alter table public.time_clock_segments
  add column if not exists assignment_id uuid,
  add column if not exists clock_in_warning_acknowledged boolean not null default false,
  add column if not exists clock_out_warning_acknowledged boolean not null default false,
  add column if not exists corrected_by uuid,
  add column if not exists corrected_at timestamptz,
  add column if not exists correction_reason text,
  add column if not exists original_clock_in_at timestamptz,
  add column if not exists original_clock_out_at timestamptz;

-- One open segment per employee, enforced in the DB (double clock-in race).
create unique index if not exists idx_time_clock_segments_one_open
  on public.time_clock_segments(employee_id)
  where status = 'open';
create index if not exists idx_time_clock_segments_org_in
  on public.time_clock_segments(org_id, clock_in_at desc);
create index if not exists idx_time_clock_segments_employee_in
  on public.time_clock_segments(employee_id, clock_in_at desc);
create index if not exists idx_time_clock_segments_contract_in
  on public.time_clock_segments(contract_id, clock_in_at desc);
create index if not exists idx_time_clock_segments_profile
  on public.time_clock_segments(profile_id, clock_in_at desc);

comment on table public.time_clock_segments is
  'Self-perform clock in/out segments (Part C, feature-flagged off by default). Closed segments feed draft timesheets; no dollar columns.';

-- Segment -> draft timesheet row(s) it created (split by ET date).
create table if not exists public.time_clock_segment_timesheets (
  segment_id uuid not null
    references public.time_clock_segments(id) on delete cascade,
  timesheet_id uuid not null
    references public.timesheets(id) on delete cascade,
  work_date date not null,
  hours numeric(6,2) not null check (hours > 0 and hours <= 24),
  created_at timestamptz not null default now(),
  primary key (segment_id, timesheet_id)
);

create index if not exists idx_time_clock_segment_timesheets_ts
  on public.time_clock_segment_timesheets(timesheet_id);

-- Haversine distance in metres.
create or replace function public.geo_distance_m(
  p_lat1 double precision, p_lng1 double precision,
  p_lat2 double precision, p_lng2 double precision)
returns double precision
language sql immutable as $$
  select 6371000.0 * 2 * asin(sqrt(
    power(sin(radians(p_lat2 - p_lat1) / 2), 2)
    + cos(radians(p_lat1)) * cos(radians(p_lat2))
      * power(sin(radians(p_lng2 - p_lng1) / 2), 2)))
$$;

revoke all on function public.geo_distance_m(double precision,double precision,double precision,double precision) from public;
grant execute on function public.geo_distance_m(double precision,double precision,double precision,double precision)
  to authenticated, service_role;

-- Guard: feature flag, assignment, geofence warn/enforce, employee
-- immutability. Runs for service-role writes too (auth.uid() is null
-- there, so actor checks are skipped but flag/assignment/geofence are not).
create or replace function public.time_clock_segments_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_settings public.time_tracking_settings%rowtype;
  v_fence public.contract_site_geofences%rowtype;
  v_has_settings boolean;
  v_has_fence boolean;
  v_is_admin boolean;
  v_et_today date := (now() at time zone 'America/New_York')::date;
begin
  new.updated_at := now();

  select * into v_settings from public.time_tracking_settings
   where org_id = new.org_id;
  v_has_settings := found;

  -- Feature flag: clock-sourced segments require the org opt-in.
  if tg_op = 'INSERT' and new.source = 'clock'
     and not (v_has_settings and v_settings.clock_enabled) then
    raise exception 'Time tracking is not enabled for this organization. An admin must enable it in Settings.'
      using errcode = '42501';
  end if;

  -- Assignment: employee must be assigned to the contract (assigned/active,
  -- within start/end dates), or be the contract owner (manager/admin
  -- self-performing their own contract).
  if tg_op = 'INSERT' and new.source = 'clock' then
    if not exists (
      select 1 from public.contract_employee_assignments a
       where a.contract_id = new.contract_id
         and a.employee_id = new.employee_id
         and a.status in ('assigned','active')
         and (a.start_date is null or a.start_date <= v_et_today)
         and (a.end_date is null or a.end_date >= v_et_today)
    ) and not exists (
      select 1 from public.contracts c
       where c.id = new.contract_id and c.owner_id = new.profile_id
    ) then
      raise exception 'You are not assigned to this contract.'
        using errcode = '42501';
    end if;
  end if;

  -- Geofence evaluation (clock source only; admin corrections keep the
  -- recorded statuses and are never blocked by location).
  if new.source = 'clock' then
    select * into v_fence from public.contract_site_geofences
     where contract_id = new.contract_id and geofence_enabled;
    v_has_fence := found;

    if tg_op = 'INSERT'
       or new.clock_in_latitude is distinct from old.clock_in_latitude
       or new.clock_in_longitude is distinct from old.clock_in_longitude then
      if not v_has_fence or not v_has_settings
         or v_settings.geofence_mode = 'off' then
        new.clock_in_geofence_status := 'not_configured';
        new.clock_in_distance_m := null;
      elsif new.clock_in_latitude is null or new.clock_in_longitude is null then
        if v_settings.require_location then
          raise exception 'Location is required to clock in on this contract. Allow location access and try again.'
            using errcode = '42501';
        end if;
        new.clock_in_geofence_status := 'unknown';
        new.clock_in_distance_m := null;
      else
        new.clock_in_distance_m := public.geo_distance_m(
          v_fence.latitude, v_fence.longitude,
          new.clock_in_latitude, new.clock_in_longitude);
        new.clock_in_geofence_status :=
          case when new.clock_in_distance_m <= v_fence.radius_m
               then 'in' else 'out' end;
        if new.clock_in_geofence_status = 'out' then
          if v_settings.geofence_mode = 'enforce' then
            raise exception 'You appear to be outside the job-site area for this contract. Clock-in is blocked by your admin''s geofence setting.'
              using errcode = '42501';
          elsif not new.clock_in_warning_acknowledged then
            raise exception 'GEOFENCE_WARNING: outside job-site area; acknowledgement required.'
              using errcode = '42501';
          end if;
        end if;
      end if;
    end if;

    if new.clock_out_at is not null
       and (tg_op = 'INSERT' or old.clock_out_at is null
            or new.clock_out_latitude is distinct from old.clock_out_latitude
            or new.clock_out_longitude is distinct from old.clock_out_longitude) then
      if not v_has_fence or not v_has_settings
         or v_settings.geofence_mode = 'off' then
        new.clock_out_geofence_status := 'not_configured';
        new.clock_out_distance_m := null;
      elsif new.clock_out_latitude is null or new.clock_out_longitude is null then
        if v_settings.require_location then
          raise exception 'Location is required to clock out on this contract. Allow location access and try again.'
            using errcode = '42501';
        end if;
        new.clock_out_geofence_status := 'unknown';
        new.clock_out_distance_m := null;
      else
        new.clock_out_distance_m := public.geo_distance_m(
          v_fence.latitude, v_fence.longitude,
          new.clock_out_latitude, new.clock_out_longitude);
        new.clock_out_geofence_status :=
          case when new.clock_out_distance_m <= v_fence.radius_m
               then 'in' else 'out' end;
        if new.clock_out_geofence_status = 'out' then
          if v_settings.geofence_mode = 'enforce' then
            raise exception 'You appear to be outside the job-site area for this contract. Clock-out is blocked by your admin''s geofence setting.'
              using errcode = '42501';
          elsif not new.clock_out_warning_acknowledged then
            raise exception 'GEOFENCE_WARNING: outside job-site area; acknowledgement required.'
              using errcode = '42501';
          end if;
        end if;
      end if;
    end if;
  end if;

  -- Direct authenticated writes (not service role): a non-admin may only
  -- close their own open segment; identity/clock-in fields are immutable.
  -- Admin time changes must carry a correction reason.
  if tg_op = 'UPDATE' and auth.uid() is not null then
    v_is_admin := public.is_platform_admin()
      or (new.org_id = public.current_org_id() and public.is_org_admin());
    if not v_is_admin then
      if old.profile_id <> auth.uid() or old.status <> 'open'
         or new.profile_id is distinct from old.profile_id
         or new.employee_id is distinct from old.employee_id
         or new.contract_id is distinct from old.contract_id
         or new.org_id is distinct from old.org_id
         or new.clock_in_at is distinct from old.clock_in_at
         or new.status not in ('open','closed') then
        raise exception 'Only an admin can correct a time segment.'
          using errcode = '42501';
      end if;
    elsif (new.clock_in_at is distinct from old.clock_in_at
           or new.clock_out_at is distinct from old.clock_out_at
           or new.status is distinct from old.status)
          and coalesce(btrim(new.correction_reason), '') = '' then
      raise exception 'A correction reason is required.'
        using errcode = '23514';
    end if;
  end if;

  return new;
end $$;

revoke all on function public.time_clock_segments_guard() from public;

drop trigger if exists trg_time_clock_segments_guard on public.time_clock_segments;
create trigger trg_time_clock_segments_guard
  before insert or update on public.time_clock_segments
  for each row execute function public.time_clock_segments_guard();

-- ============================================================================
-- 4. Document retention policies + archive/delete queue (admin only)
-- ============================================================================
-- Scan only QUEUES items; nothing is ever auto-archived or auto-deleted.
-- An admin approves each queue item, legal hold blocks execution, and
-- every execution is audit-logged by the API.

create table if not exists public.document_retention_policies (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid not null
    references public.organizations(id) on delete cascade,
  -- Source table the policy scans (allowlisted in lib/retention/sources.ts).
  source_table text not null check (source_table in (
    'contractor_documents','client_documents','proposal_files',
    'contractor_agreements','email_logs','audit_logs')),
  -- Document type within the source ('*' = all types in that source).
  doc_type text not null default '*',
  retention_days integer not null check (retention_days >= 30),
  action text not null default 'review'
    check (action in ('review','archive','delete')),
  enabled boolean not null default true,
  -- Policy-level legal hold: scan skips this doc type entirely.
  legal_hold boolean not null default false,
  legal_hold_reason text,
  notes text,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, source_table, doc_type)
);

create index if not exists idx_retention_policies_org
  on public.document_retention_policies(org_id, enabled);

comment on table public.document_retention_policies is
  'Retention policy per source table + doc type (Part C). Admin only. Scan queues items; execution is always a separate admin approval.';

create table if not exists public.document_retention_queue (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid not null
    references public.organizations(id) on delete cascade,
  policy_id uuid
    references public.document_retention_policies(id) on delete set null,
  source_table text not null,
  source_id text not null,
  doc_type text,
  title text,
  storage_bucket text,
  storage_path text,
  archive_bucket text,
  archive_path text,
  document_created_at timestamptz,
  eligible_at timestamptz,
  action text not null default 'review'
    check (action in ('review','archive','delete')),
  status text not null default 'pending'
    check (status in ('pending','approved','archived','deleted',
                      'skipped','failed')),
  legal_hold boolean not null default false,
  legal_hold_reason text,
  reviewed_by uuid,
  reviewed_at timestamptz,
  executed_by uuid,
  executed_at timestamptz,
  error text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- One queue row per document per action: re-scans never duplicate, and
  -- a skipped/archived/deleted item is never silently re-queued.
  unique (org_id, source_table, source_id, action)
);

create index if not exists idx_retention_queue_org_status
  on public.document_retention_queue(org_id, status, created_at desc);

comment on table public.document_retention_queue is
  'Archive/delete review queue (Part C). Admin only; legal_hold blocks execution; nothing auto-executes.';

-- Private archive bucket: archived files move here ({org_id}/{source}/...),
-- original object removed, source row storage pointer cleared by the API.
insert into storage.buckets (id, name, public)
values ('document-archive', 'document-archive', false)
on conflict (id) do update set public = false;

drop policy if exists document_archive_storage_select on storage.objects;
create policy document_archive_storage_select on storage.objects
  for select to authenticated
  using (bucket_id = 'document-archive'
         and (public.is_platform_admin()
              or ((storage.foldername(name))[1] = public.current_org_id()::text
                  and public.is_org_admin())));
drop policy if exists document_archive_storage_insert on storage.objects;
create policy document_archive_storage_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'document-archive'
         and (public.is_platform_admin()
              or ((storage.foldername(name))[1] = public.current_org_id()::text
                  and public.is_org_admin())));
drop policy if exists document_archive_storage_update on storage.objects;
create policy document_archive_storage_update on storage.objects
  for update to authenticated
  using (bucket_id = 'document-archive'
         and (public.is_platform_admin()
              or ((storage.foldername(name))[1] = public.current_org_id()::text
                  and public.is_org_admin())))
  with check (bucket_id = 'document-archive'
         and (public.is_platform_admin()
              or ((storage.foldername(name))[1] = public.current_org_id()::text
                  and public.is_org_admin())));
drop policy if exists document_archive_storage_delete on storage.objects;
create policy document_archive_storage_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'document-archive'
         and (public.is_platform_admin()
              or ((storage.foldername(name))[1] = public.current_org_id()::text
                  and public.is_org_admin())));

-- ============================================================================
-- 5. Web-push subscriptions (own rows only)
-- ============================================================================
-- Endpoint + keys are per-browser push credentials: treat like tokens.
-- Only the owner reads/writes them via RLS; the server sender uses the
-- service role and prunes endpoints the push service reports gone (410).

create table if not exists public.push_subscriptions (
  id uuid default gen_random_uuid() not null primary key,
  user_id uuid not null,                  -- profiles.id / auth user
  org_id uuid references public.organizations(id) on delete set null,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  device_label text,
  is_active boolean not null default true,
  failure_count integer not null default 0,
  last_success_at timestamptz,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_push_subscriptions_user
  on public.push_subscriptions(user_id, is_active);

comment on table public.push_subscriptions is
  'Web-push subscriptions (Part C PWA). Own-row RLS only; endpoint/keys are credentials, never expose to other users.';

-- ============================================================================
-- 6. System health: cron runs, backup records, alert dedupe
-- ============================================================================

create table if not exists public.cron_runs (
  id uuid default gen_random_uuid() not null primary key,
  job_name text not null,
  status text not null default 'running'
    check (status in ('running','success','failed')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  details jsonb not null default '{}'::jsonb,
  error text,
  created_at timestamptz not null default now()
);

create index if not exists idx_cron_runs_job_started
  on public.cron_runs(job_name, started_at desc);

comment on table public.cron_runs is
  'Cron execution log (Part C system health). Written by cron routes via service role; admin-read.';

create table if not exists public.backup_records (
  id uuid default gen_random_uuid() not null primary key,
  -- Null = platform-level backup (whole Supabase project).
  org_id uuid references public.organizations(id) on delete set null,
  backup_type text not null default 'manual_export'
    check (backup_type in ('manual_export','pg_dump','supabase_managed',
                           'storage_export','other')),
  status text not null default 'completed'
    check (status in ('completed','failed','in_progress')),
  performed_at timestamptz not null default now(),
  performed_by uuid,
  size_bytes bigint check (size_bytes is null or size_bytes >= 0),
  -- Where it lives, in words only (e.g. "admin laptop, encrypted drive").
  -- NEVER store credentials, connection strings or signed URLs here.
  location_note text,
  notes text,
  next_due_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_backup_records_org_performed
  on public.backup_records(org_id, performed_at desc);

comment on table public.backup_records is
  'Manual backup log (Part C). Supabase free plan has no automated backups/PITR; admins record each manual export/pg_dump here. No secrets in location_note.';

create table if not exists public.health_alert_state (
  check_key text not null primary key,
  status text not null default 'ok' check (status in ('ok','failing')),
  -- Sorted failing check names; a changed signature re-alerts immediately,
  -- an unchanged one re-alerts at most every 24h (API-enforced).
  failure_signature text,
  last_checked_at timestamptz,
  last_alerted_at timestamptz,
  last_recovered_at timestamptz,
  details jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

comment on table public.health_alert_state is
  'Health-alert dedupe state (Part C). One row per check suite; service-role written, admin-read.';

-- ============================================================================
-- 7. RLS
-- ============================================================================

alter table public.time_tracking_settings enable row level security;
alter table public.contract_site_geofences enable row level security;
alter table public.time_clock_segments enable row level security;
alter table public.time_clock_segment_timesheets enable row level security;
alter table public.document_retention_policies enable row level security;
alter table public.document_retention_queue enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.cron_runs enable row level security;
alter table public.backup_records enable row level security;
alter table public.health_alert_state enable row level security;

revoke all on public.time_tracking_settings, public.contract_site_geofences,
  public.time_clock_segments, public.time_clock_segment_timesheets,
  public.document_retention_policies, public.document_retention_queue,
  public.push_subscriptions, public.cron_runs, public.backup_records,
  public.health_alert_state
  from public, anon;
grant select, insert, update, delete on
  public.time_tracking_settings, public.contract_site_geofences,
  public.time_clock_segments, public.time_clock_segment_timesheets,
  public.document_retention_policies, public.document_retention_queue,
  public.push_subscriptions, public.cron_runs, public.backup_records,
  public.health_alert_state
  to authenticated, service_role;

-- Settings: staff read own org (employee must see the flag), admin writes.
drop policy if exists gaps_time_settings_select on public.time_tracking_settings;
create policy gaps_time_settings_select on public.time_tracking_settings
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id()
             and public.current_role_name() in ('owner','admin','manager','member')));
drop policy if exists gaps_time_settings_insert on public.time_tracking_settings;
create policy gaps_time_settings_insert on public.time_tracking_settings
  for insert to authenticated
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin()));
drop policy if exists gaps_time_settings_update on public.time_tracking_settings;
create policy gaps_time_settings_update on public.time_tracking_settings
  for update to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()))
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin()));
drop policy if exists gaps_time_settings_delete on public.time_tracking_settings;
create policy gaps_time_settings_delete on public.time_tracking_settings
  for delete to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()));

-- Geofences: admin org-wide; manager only contracts assigned to them
-- (can_manage_contract = org admin or manager owner). Employees get
-- label/radius via the API, never coordinates. Writes admin only.
drop policy if exists gaps_geofences_select on public.contract_site_geofences;
create policy gaps_geofences_select on public.contract_site_geofences
  for select to authenticated
  using (public.can_manage_contract(contract_id));
drop policy if exists gaps_geofences_insert on public.contract_site_geofences;
create policy gaps_geofences_insert on public.contract_site_geofences
  for insert to authenticated
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin()));
drop policy if exists gaps_geofences_update on public.contract_site_geofences;
create policy gaps_geofences_update on public.contract_site_geofences
  for update to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()))
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin()));
drop policy if exists gaps_geofences_delete on public.contract_site_geofences;
create policy gaps_geofences_delete on public.contract_site_geofences
  for delete to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()));

-- Segments: employee own; manager assigned contracts only; admin org.
drop policy if exists gaps_segments_select on public.time_clock_segments;
create policy gaps_segments_select on public.time_clock_segments
  for select to authenticated
  using (public.is_platform_admin()
         or profile_id = auth.uid()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or (public.current_role_name() = 'manager'
             and public.can_manage_contract(contract_id)));
drop policy if exists gaps_segments_insert on public.time_clock_segments;
create policy gaps_segments_insert on public.time_clock_segments
  for insert to authenticated
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin())
              or (profile_id = auth.uid()
                  and org_id = public.current_org_id()
                  and public.current_role_name() in ('owner','admin','manager','member')
                  and public.is_own_employee(employee_id)));
drop policy if exists gaps_segments_update on public.time_clock_segments;
create policy gaps_segments_update on public.time_clock_segments
  for update to authenticated
  using (public.is_platform_admin()
         or profile_id = auth.uid()
         or (org_id = public.current_org_id() and public.is_org_admin()))
  with check (public.is_platform_admin()
              or org_id = public.current_org_id());
drop policy if exists gaps_segments_delete on public.time_clock_segments;
create policy gaps_segments_delete on public.time_clock_segments
  for delete to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()));

-- Segment->timesheet links follow the segment's visibility.
drop policy if exists gaps_segment_timesheets_select on public.time_clock_segment_timesheets;
create policy gaps_segment_timesheets_select on public.time_clock_segment_timesheets
  for select to authenticated
  using (exists (
    select 1 from public.time_clock_segments s
     where s.id = segment_id
       and (public.is_platform_admin()
            or s.profile_id = auth.uid()
            or (s.org_id = public.current_org_id() and public.is_org_admin())
            or (public.current_role_name() = 'manager'
                and public.can_manage_contract(s.contract_id)))));
drop policy if exists gaps_segment_timesheets_insert on public.time_clock_segment_timesheets;
create policy gaps_segment_timesheets_insert on public.time_clock_segment_timesheets
  for insert to authenticated
  with check (public.is_platform_admin()
              or exists (select 1 from public.time_clock_segments s
                          where s.id = segment_id
                            and s.org_id = public.current_org_id()
                            and public.is_org_admin()));
drop policy if exists gaps_segment_timesheets_delete on public.time_clock_segment_timesheets;
create policy gaps_segment_timesheets_delete on public.time_clock_segment_timesheets
  for delete to authenticated
  using (public.is_platform_admin()
         or exists (select 1 from public.time_clock_segments s
                     where s.id = segment_id
                       and s.org_id = public.current_org_id()
                       and public.is_org_admin()));

-- Retention: admin only, own org (platform: all). No manager/employee/
-- client/contractor/auditor access.
drop policy if exists gaps_retention_policies_all on public.document_retention_policies;
create policy gaps_retention_policies_all on public.document_retention_policies
  for all to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()))
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin()));
drop policy if exists gaps_retention_queue_all on public.document_retention_queue;
create policy gaps_retention_queue_all on public.document_retention_queue
  for all to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()))
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin()));

-- Push subscriptions: strictly own rows.
drop policy if exists gaps_push_subscriptions_all on public.push_subscriptions;
create policy gaps_push_subscriptions_all on public.push_subscriptions
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- Cron runs / health state: admin read (any org admin; platform-level
-- operational data), service-role writes only (no authenticated writes).
drop policy if exists gaps_cron_runs_select on public.cron_runs;
create policy gaps_cron_runs_select on public.cron_runs
  for select to authenticated
  using (public.is_platform_admin()
         or public.current_role_name() in ('owner','admin'));
drop policy if exists gaps_health_alert_state_select on public.health_alert_state;
create policy gaps_health_alert_state_select on public.health_alert_state
  for select to authenticated
  using (public.is_platform_admin()
         or public.current_role_name() in ('owner','admin'));

-- Backup records: admin own org + platform-level rows; platform all.
drop policy if exists gaps_backup_records_select on public.backup_records;
create policy gaps_backup_records_select on public.backup_records
  for select to authenticated
  using (public.is_platform_admin()
         or (public.current_role_name() in ('owner','admin')
             and (org_id is null or org_id = public.current_org_id())));
drop policy if exists gaps_backup_records_insert on public.backup_records;
create policy gaps_backup_records_insert on public.backup_records
  for insert to authenticated
  with check (public.is_platform_admin()
              or (public.is_org_admin()
                  and (org_id is null or org_id = public.current_org_id())));
drop policy if exists gaps_backup_records_update on public.backup_records;
create policy gaps_backup_records_update on public.backup_records
  for update to authenticated
  using (public.is_platform_admin()
         or (public.is_org_admin()
             and (org_id is null or org_id = public.current_org_id())))
  with check (public.is_platform_admin()
              or (public.is_org_admin()
                  and (org_id is null or org_id = public.current_org_id())));
drop policy if exists gaps_backup_records_delete on public.backup_records;
create policy gaps_backup_records_delete on public.backup_records
  for delete to authenticated
  using (public.is_platform_admin()
         or (public.is_org_admin()
             and (org_id is null or org_id = public.current_org_id())));

-- ============================================================================
-- Verification (ivibez-test first):
--   select org_id, clock_enabled, geofence_mode
--     from public.time_tracking_settings;  -- no rows / false = dark
--   select tablename, rowsecurity from pg_tables
--    where tablename in ('time_tracking_settings','contract_site_geofences',
--      'time_clock_segments','time_clock_segment_timesheets',
--      'document_retention_policies','document_retention_queue',
--      'push_subscriptions','cron_runs','backup_records',
--      'health_alert_state');              -- all rowsecurity = true
--   select id, public from storage.buckets where id = 'document-archive';
-- ============================================================================
