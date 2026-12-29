-- ============================================================================
-- 0029_data_links_consistency.sql — CRM / request / contract / invoice /
-- documents / messages / notifications / emails / signed-link consistency.
-- Idempotent: safe to re-run. Run in ivibez-test first, then production.
-- Also appended to 0001_full_schema.sql so a fresh database gets it in
-- one run. Code tolerates this migration not being run yet (link
-- columns are written best-effort with stripped retries), but the
-- backfills and view columns below only exist after it runs.
--
-- What was missing:
--   * email_logs / notifications had no record link (subject text only)
--   * inbox_messages had no request/contract/proposal/invoice link,
--     no direction (staff replies were mailto, invisible), no profile
--   * service_requests / proposals / client_documents had no CRM link;
--     proposals had no service-request link; client_documents had no
--     proposal/request/invoice link; contracts lost the CRM link when
--     the source was a request/proposal (source_crm_contact_id only)
--   * crm_contacts had no login link (profile_id) for claim-on-login
--   * client_access_links had no claimed_by/at stamp
--   * *_visible views hid client_email / client approval (0020), so
--     admin UI could not see the client's decision or email
--   * clients could not read their own proposals (no RLS path)
-- Backfills only fill NULL links from an exact same-org email match or
-- an existing FK; nothing already linked is moved.
-- ============================================================================

-- ============================ Link columns =================================

alter table public.email_logs add column if not exists related_type text;
alter table public.email_logs add column if not exists related_id uuid;
alter table public.email_logs add column if not exists crm_contact_id uuid;
alter table public.email_logs add column if not exists recipient_profile_id uuid;

alter table public.notifications add column if not exists type text;
alter table public.notifications add column if not exists related_type text;
alter table public.notifications add column if not exists related_id uuid;
alter table public.notifications add column if not exists actor_id uuid;

alter table public.inbox_messages add column if not exists direction text
  not null default 'inbound';
alter table public.inbox_messages add column if not exists profile_id uuid;
alter table public.inbox_messages add column if not exists service_request_id uuid;
alter table public.inbox_messages add column if not exists contract_id uuid;
alter table public.inbox_messages add column if not exists proposal_id uuid;
alter table public.inbox_messages add column if not exists invoice_id uuid;
alter table public.inbox_messages add column if not exists client_document_id uuid;

alter table public.crm_contacts add column if not exists profile_id uuid;
alter table public.service_requests add column if not exists crm_contact_id uuid;
alter table public.proposals add column if not exists crm_contact_id uuid;
alter table public.proposals add column if not exists service_request_id uuid;
alter table public.contracts add column if not exists crm_contact_id uuid;
alter table public.client_documents add column if not exists crm_contact_id uuid;
alter table public.client_documents add column if not exists service_request_id uuid;
alter table public.client_documents add column if not exists proposal_id uuid;
alter table public.client_documents add column if not exists invoice_id uuid;
alter table public.client_access_links add column if not exists claimed_by uuid;
alter table public.client_access_links add column if not exists claimed_at timestamptz;

-- Foreign keys (add once; ON DELETE SET NULL keeps history rows).
do $$
declare
  fk record;
begin
  for fk in
    select * from (values
      ('email_logs', 'crm_contact_id', 'crm_contacts'),
      ('email_logs', 'recipient_profile_id', 'profiles'),
      ('notifications', 'actor_id', 'profiles'),
      ('inbox_messages', 'profile_id', 'profiles'),
      ('inbox_messages', 'service_request_id', 'service_requests'),
      ('inbox_messages', 'contract_id', 'contracts'),
      ('inbox_messages', 'proposal_id', 'proposals'),
      ('inbox_messages', 'invoice_id', 'invoices'),
      ('inbox_messages', 'client_document_id', 'client_documents'),
      ('crm_contacts', 'profile_id', 'profiles'),
      ('service_requests', 'crm_contact_id', 'crm_contacts'),
      ('proposals', 'crm_contact_id', 'crm_contacts'),
      ('proposals', 'service_request_id', 'service_requests'),
      ('contracts', 'crm_contact_id', 'crm_contacts'),
      ('client_documents', 'crm_contact_id', 'crm_contacts'),
      ('client_documents', 'service_request_id', 'service_requests'),
      ('client_documents', 'proposal_id', 'proposals'),
      ('client_documents', 'invoice_id', 'invoices'),
      ('client_access_links', 'claimed_by', 'profiles')
    ) as t(tbl, col, ref)
  loop
    if not exists (
      select 1 from pg_constraint
      where conname = fk.tbl || '_' || fk.col || '_fkey'
        and conrelid = ('public.' || fk.tbl)::regclass
    ) then
      execute format(
        'alter table public.%I add constraint %I foreign key (%I) '
        'references public.%I(id) on delete set null',
        fk.tbl, fk.tbl || '_' || fk.col || '_fkey', fk.col, fk.ref);
    end if;
  end loop;
end $$;

create index if not exists idx_email_logs_related
  on public.email_logs(related_type, related_id);
create index if not exists idx_email_logs_crm
  on public.email_logs(crm_contact_id) where crm_contact_id is not null;
create index if not exists idx_notifications_related
  on public.notifications(related_type, related_id);
create index if not exists idx_inbox_service_request
  on public.inbox_messages(service_request_id) where service_request_id is not null;
create index if not exists idx_inbox_contract
  on public.inbox_messages(contract_id) where contract_id is not null;
create index if not exists idx_inbox_crm_created
  on public.inbox_messages(crm_contact_id, created_at desc)
  where crm_contact_id is not null;
create index if not exists idx_crm_contacts_profile
  on public.crm_contacts(profile_id) where profile_id is not null;
create index if not exists idx_crm_contacts_org_email
  on public.crm_contacts(org_id, lower(email)) where email is not null;
create index if not exists idx_service_requests_crm
  on public.service_requests(crm_contact_id) where crm_contact_id is not null;
create index if not exists idx_proposals_crm
  on public.proposals(crm_contact_id) where crm_contact_id is not null;
create index if not exists idx_contracts_crm
  on public.contracts(crm_contact_id) where crm_contact_id is not null;
create index if not exists idx_client_documents_crm
  on public.client_documents(crm_contact_id) where crm_contact_id is not null;
create index if not exists idx_client_documents_proposal
  on public.client_documents(proposal_id) where proposal_id is not null;
create index if not exists idx_client_documents_request
  on public.client_documents(service_request_id) where service_request_id is not null;

-- ============================ Backfills ====================================
-- Existing FK first, then exact same-org email match (oldest CRM row).

update public.contracts
   set crm_contact_id = source_crm_contact_id
 where crm_contact_id is null and source_crm_contact_id is not null;

update public.contracts c
   set crm_contact_id = r.crm_contact_id
  from public.service_requests r
 where c.crm_contact_id is null
   and r.crm_contact_id is not null
   and (c.service_request_id = r.id or c.source_request_id = r.id);

update public.invoices i
   set crm_contact_id = c.crm_contact_id
  from public.contracts c
 where i.crm_contact_id is null and i.contract_id = c.id
   and c.crm_contact_id is not null;

update public.client_documents d
   set crm_contact_id = c.crm_contact_id
  from public.contracts c
 where d.crm_contact_id is null and d.contract_id = c.id
   and c.crm_contact_id is not null;

-- CRM contact -> login, by exact email (same org, or profile org null).
update public.crm_contacts c
   set profile_id = p.id
  from public.profiles p
 where c.profile_id is null
   and c.email is not null and p.email is not null
   and lower(c.email) = lower(p.email)
   and (p.org_id is null or p.org_id = c.org_id);

-- Record -> CRM by exact same-org email.
update public.service_requests r
   set crm_contact_id = m.id
  from (select distinct on (org_id, lower(email)) id, org_id, lower(email) as em
          from public.crm_contacts where email is not null
         order by org_id, lower(email), created_at) m
 where r.crm_contact_id is null and r.org_id = m.org_id
   and r.requester_email is not null and lower(r.requester_email) = m.em;

update public.proposals p
   set crm_contact_id = m.id
  from (select distinct on (org_id, lower(email)) id, org_id, lower(email) as em
          from public.crm_contacts where email is not null
         order by org_id, lower(email), created_at) m
 where p.crm_contact_id is null and p.org_id = m.org_id
   and p.client_email is not null and lower(p.client_email) = m.em;

update public.contracts c
   set crm_contact_id = m.id
  from (select distinct on (org_id, lower(email)) id, org_id, lower(email) as em
          from public.crm_contacts where email is not null
         order by org_id, lower(email), created_at) m
 where c.crm_contact_id is null and c.org_id = m.org_id
   and c.client_email is not null and lower(c.client_email) = m.em;

update public.invoices i
   set crm_contact_id = m.id
  from (select distinct on (org_id, lower(email)) id, org_id, lower(email) as em
          from public.crm_contacts where email is not null
         order by org_id, lower(email), created_at) m
 where i.crm_contact_id is null and i.org_id = m.org_id
   and i.billing_email is not null and lower(i.billing_email) = m.em;

update public.client_documents d
   set crm_contact_id = m.id
  from (select distinct on (org_id, lower(email)) id, org_id, lower(email) as em
          from public.crm_contacts where email is not null
         order by org_id, lower(email), created_at) m
 where d.crm_contact_id is null and d.org_id = m.org_id
   and d.client_email is not null and lower(d.client_email) = m.em;

-- Inbox -> CRM / profile by email; email log -> CRM by recipient.
update public.inbox_messages x
   set crm_contact_id = m.id
  from (select distinct on (org_id, lower(email)) id, org_id, lower(email) as em
          from public.crm_contacts where email is not null
         order by org_id, lower(email), created_at) m
 where x.crm_contact_id is null and x.org_id = m.org_id
   and lower(x.email) = m.em;

update public.inbox_messages x
   set profile_id = p.id
  from public.profiles p
 where x.profile_id is null and p.email is not null
   and lower(x.email) = lower(p.email);

update public.email_logs e
   set crm_contact_id = m.id
  from (select distinct on (org_id, lower(email)) id, org_id, lower(email) as em
          from public.crm_contacts where email is not null
         order by org_id, lower(email), created_at) m
 where e.crm_contact_id is null and e.organization_id = m.org_id
   and lower(e.recipient) = m.em;

-- Contract client_email from its request / CRM contact when missing.
update public.contracts c
   set client_email = r.requester_email
  from public.service_requests r
 where c.client_email is null and r.requester_email is not null
   and (c.service_request_id = r.id or c.source_request_id = r.id);

update public.contracts c
   set client_id = r.client_id
  from public.service_requests r
 where c.client_id is null and r.client_id is not null
   and (c.service_request_id = r.id or c.source_request_id = r.id);

-- ============================ Policies =====================================

-- Clients read their own proposals (claimed by profile or email).
-- Values stay masked in proposals_visible; base select is row-scoped
-- to the client the proposal was shared with.
drop policy if exists proposals_client_select on public.proposals;
create policy proposals_client_select on public.proposals
  for select to authenticated
  using (client_profile_id = auth.uid()
         or (client_email is not null
             and lower(client_email) = lower(coalesce(
               (select email from public.profiles where id = auth.uid()), ''))));

-- Client documents: also by shared email (pre-claim portal parity).
drop policy if exists client_documents_select on public.client_documents;
create policy client_documents_select on public.client_documents
  for select to authenticated
  using (public.is_platform_admin()
         or client_id = auth.uid()
         or (client_email is not null
             and lower(client_email) = lower(coalesce(
               (select email from public.profiles where id = auth.uid()), '')))
         or (org_id = public.current_org_id() and public.is_org_manager()));

-- Notifications guard: new link columns are staff/service-written too.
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
          or new.type is distinct from old.type
          or new.related_type is distinct from old.related_type
          or new.related_id is distinct from old.related_id
          or new.actor_id is distinct from old.actor_id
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

-- ============================ Views ========================================
-- Latest definitions (0016 / 0024 / 0026) + appended link columns.
-- Column order: existing columns unchanged, new columns last.

create or replace view public.crm_contacts_visible as
select
  c.id,
  c.org_id,
  c.kind,
  c.name,
  c.company,
  c.email,
  c.phone,
  c.source,
  c.status,
  c.service_interest,
  case when public.is_platform_admin()
         or public.current_role_name() in ('owner','admin','manager')
       then c.estimated_value end as estimated_value,
  c.owner_id,
  c.next_follow_up,
  c.last_contact_at,
  c.converted_at,
  c.created_by,
  c.created_at,
  c.updated_at,
  c.profile_id
from public.crm_contacts c
where public.is_platform_admin()
   or (c.org_id = public.current_org_id()
       and (public.is_org_admin()
            or (public.current_role_name() in ('manager','member')
                and c.owner_id = auth.uid())));

create or replace view public.proposals_visible as
select
  p.id,
  p.org_id,
  p.title,
  p.solicitation_number,
  p.agency,
  p.naics,
  p.due_at,
  p.questions_deadline,
  p.status,
  case when public.is_platform_admin()
         or public.current_role_name() in ('owner','admin','manager')
       then p.estimated_value end as estimated_value,
  case when public.is_platform_admin()
         or public.current_role_name() in ('owner','admin','manager')
       then p.awarded_value end as awarded_value,
  p.owner_id,
  p.submitted_at,
  p.decision_at,
  case when public.current_role_name() = 'client'
         and not public.is_platform_admin()
       then null else p.notes end as notes,
  p.source_url,
  p.created_by,
  p.created_at,
  p.updated_at,
  case when public.current_role_name() = 'member'
         and not public.is_platform_admin()
       then null else p.client_email end as client_email,
  p.client_name,
  p.client_profile_id,
  p.client_approval_status,
  p.client_approved_at,
  p.client_approval_note,
  p.crm_contact_id,
  p.service_request_id
from public.proposals p
where public.is_platform_admin()
   or (p.org_id = public.current_org_id()
       and (public.is_org_admin()
            or (public.current_role_name() in ('manager','member')
                and p.owner_id = auth.uid())))
   or p.client_profile_id = auth.uid()
   or (p.client_email is not null
       and lower(p.client_email) = lower(coalesce(
         (select email from public.profiles where id = auth.uid()), '')));

create or replace view public.contracts_visible as
select
  c.id,
  c.org_id,
  c.owner_id,
  c.vendor_id,
  c.client_id,
  c.service_request_id,
  c.source_request_id,
  c.source_type,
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
         or public.current_role_name()
              in ('owner','admin','manager','vendor','client')
       then c.final_amount end as final_amount,
  c.payment_status,
  c.approved_for_payment,
  c.deliverables_submitted,
  c.period_of_performance,
  c.period_start,
  c.period_end,
  c.submitted_at,
  c.awarded_at,
  c.awarded_by,
  c.approved_by,
  c.admin_reviewed_at,
  c.admin_reviewed_by,
  c.reviewed_at,
  c.owner_approved_at,
  c.owner_approved_by,
  c.paid_at,
  c.paid_by,
  c.last_updated,
  c.created_at,
  c.updated_at,
  c.entity_type,
  c.entity_name,
  c.location,
  c.payment_terms,
  c.source_crm_contact_id,
  c.source_proposal_id,
  c.contractor_id,
  case when public.current_role_name() = 'member'
         and not public.is_platform_admin()
       then null else c.client_email end as client_email,
  c.client_approval_status,
  c.client_approved_at,
  c.client_approval_note,
  c.crm_contact_id
from public.contracts c
where public.is_platform_admin()
   or (c.org_id = public.current_org_id() and public.is_org_admin())
   or (c.org_id = public.current_org_id()
       and public.current_role_name() in ('manager','member')
       and c.owner_id = auth.uid())
   or c.vendor_id = auth.uid()
   or c.client_id = auth.uid()
   or exists (select 1 from public.contractors ct
              where ct.id = c.contractor_id
                and ct.profile_id = auth.uid());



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
  case when public.current_role_name() = 'member'
         and not public.is_platform_admin()
       then '{}'::jsonb else r.form_data end as form_data,
  r.created_at,
  r.updated_at,
  case when public.current_role_name() = 'member'
         and not public.is_platform_admin()
       then null else r.budget_amount end as budget_amount,
  r.crm_contact_id
from public.service_requests r
where public.is_platform_admin()
   or (r.org_id = public.current_org_id() and public.is_org_admin())
   or (r.org_id = public.current_org_id()
       and public.current_role_name() in ('manager','member')
       and r.assigned_to = auth.uid())
   or r.submitted_by = auth.uid()
   or r.user_id = auth.uid()
   or r.client_id = auth.uid();


revoke all on public.crm_contacts_visible, public.proposals_visible,
  public.contracts_visible, public.service_requests_visible from public, anon;
grant select, insert, update, delete on public.crm_contacts_visible,
  public.proposals_visible, public.contracts_visible,
  public.service_requests_visible to authenticated, service_role;

-- ============================ Write triggers ===============================
-- Latest bodies + new columns. Client-approval columns are preserved
-- on view writes (only the signed-link service path changes them);
-- link columns are staff-writable, preserved for member/vendor/client.

create or replace function public.visibility_crm_contacts_visible_write()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if not (public.is_platform_admin() or (new.org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() in ('manager','member') and new.owner_id = auth.uid())))) then
      raise exception 'not permitted to insert into crm_contacts' using errcode = '42501';
    end if;
    new.id := coalesce(new.id, gen_random_uuid());
    new.kind := coalesce(new.kind, 'lead');
    new.source := coalesce(new.source, 'manual');
    new.status := coalesce(new.status, 'new');
    new.created_at := coalesce(new.created_at, now());
    new.updated_at := coalesce(new.updated_at, now());
    insert into public.crm_contacts (id, org_id, kind, name, company, email, phone, source, status, service_interest, estimated_value, owner_id, next_follow_up, last_contact_at, converted_at, created_by, created_at, updated_at, profile_id)
    values (new.id, new.org_id, new.kind, new.name, new.company, new.email, new.phone, new.source, new.status, new.service_interest, case when public.is_platform_admin() or public.current_role_name() in ('owner','admin','manager') then new.estimated_value else null end, new.owner_id, new.next_follow_up, new.last_contact_at, new.converted_at, new.created_by, new.created_at, new.updated_at, case when public.is_platform_admin() or public.is_org_admin() then new.profile_id else null end);
    select * into new from public.crm_contacts_visible where id = new.id;
    return new;
  elsif tg_op = 'UPDATE' then
    if not (public.is_platform_admin() or (old.org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() in ('manager','member') and old.owner_id = auth.uid())))) then
      raise exception 'not permitted to update this crm_contacts row' using errcode = '42501';
    end if;
    update public.crm_contacts set org_id = new.org_id, kind = new.kind, name = new.name, company = new.company, email = new.email, phone = new.phone, source = new.source, status = new.status, service_interest = new.service_interest, estimated_value = case when public.is_platform_admin() or public.current_role_name() in ('owner','admin','manager') then new.estimated_value else estimated_value end, owner_id = new.owner_id, next_follow_up = new.next_follow_up, last_contact_at = new.last_contact_at, converted_at = new.converted_at, created_by = new.created_by, created_at = new.created_at, updated_at = now(), profile_id = case when public.is_platform_admin() or public.is_org_admin() then new.profile_id else profile_id end
    where id = old.id;
    select * into new from public.crm_contacts_visible where id = old.id;
    return new;
  else
    if not (public.is_platform_admin() or (old.org_id = public.current_org_id() and public.is_org_admin())) then
      raise exception 'only an owner/admin can delete from crm_contacts' using errcode = '42501';
    end if;
    delete from public.crm_contacts where id = old.id;
    return old;
  end if;
end $$;
revoke all on function public.visibility_crm_contacts_visible_write() from public;
drop trigger if exists trg_crm_contacts_visible_write on public.crm_contacts_visible;
create trigger trg_crm_contacts_visible_write
  instead of insert or update or delete on public.crm_contacts_visible
  for each row execute function public.visibility_crm_contacts_visible_write();

create or replace function public.visibility_proposals_visible_write()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if not (public.is_platform_admin() or (new.org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() in ('manager','member') and new.owner_id = auth.uid())))) then
      raise exception 'not permitted to insert into proposals' using errcode = '42501';
    end if;
    new.id := coalesce(new.id, gen_random_uuid());
    new.status := coalesce(new.status, 'draft');
    new.created_at := coalesce(new.created_at, now());
    new.updated_at := coalesce(new.updated_at, now());
    insert into public.proposals (id, org_id, title, solicitation_number, agency, naics, due_at, questions_deadline, status, estimated_value, awarded_value, owner_id, submitted_at, decision_at, notes, source_url, created_by, created_at, updated_at, client_email, client_name, client_profile_id, client_approval_status, client_approved_at, client_approval_note, crm_contact_id, service_request_id)
    values (new.id, new.org_id, new.title, new.solicitation_number, new.agency, new.naics, new.due_at, new.questions_deadline, new.status, case when public.is_platform_admin() or public.current_role_name() in ('owner','admin','manager') then new.estimated_value else null end, case when public.is_platform_admin() or public.current_role_name() in ('owner','admin','manager') then new.awarded_value else null end, new.owner_id, new.submitted_at, new.decision_at, new.notes, new.source_url, new.created_by, new.created_at, new.updated_at, new.client_email, new.client_name, new.client_profile_id, new.client_approval_status, new.client_approved_at, new.client_approval_note, new.crm_contact_id, new.service_request_id);
    select * into new from public.proposals_visible where id = new.id;
    return new;
  elsif tg_op = 'UPDATE' then
    if not (public.is_platform_admin() or (old.org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() in ('manager','member') and old.owner_id = auth.uid())))) then
      raise exception 'not permitted to update this proposals row' using errcode = '42501';
    end if;
    update public.proposals set org_id = new.org_id, title = new.title, solicitation_number = new.solicitation_number, agency = new.agency, naics = new.naics, due_at = new.due_at, questions_deadline = new.questions_deadline, status = new.status, estimated_value = case when public.is_platform_admin() or public.current_role_name() in ('owner','admin','manager') then new.estimated_value else estimated_value end, awarded_value = case when public.is_platform_admin() or public.current_role_name() in ('owner','admin','manager') then new.awarded_value else awarded_value end, owner_id = new.owner_id, submitted_at = new.submitted_at, decision_at = new.decision_at, notes = case when public.current_role_name() = 'client' and not public.is_platform_admin() then notes else new.notes end, source_url = new.source_url, created_by = new.created_by, created_at = new.created_at, updated_at = now(),
    client_email = case when public.current_role_name() in ('owner','admin','manager') or public.is_platform_admin() then new.client_email else client_email end,
    client_name = case when public.current_role_name() in ('owner','admin','manager') or public.is_platform_admin() then new.client_name else client_name end,
    client_profile_id = case when public.current_role_name() in ('owner','admin','manager') or public.is_platform_admin() then new.client_profile_id else client_profile_id end,
    client_approval_status = client_approval_status,
    client_approved_at = client_approved_at,
    client_approval_note = client_approval_note,
    crm_contact_id = case when public.current_role_name() in ('owner','admin','manager') or public.is_platform_admin() then new.crm_contact_id else crm_contact_id end,
    service_request_id = case when public.current_role_name() in ('owner','admin','manager') or public.is_platform_admin() then new.service_request_id else service_request_id end
    where id = old.id;
    select * into new from public.proposals_visible where id = old.id;
    return new;
  else
    if not (public.is_platform_admin() or (old.org_id = public.current_org_id() and public.is_org_admin())) then
      raise exception 'only an owner/admin can delete from proposals' using errcode = '42501';
    end if;
    delete from public.proposals where id = old.id;
    return old;
  end if;
end $$;
revoke all on function public.visibility_proposals_visible_write() from public;
drop trigger if exists trg_proposals_visible_write on public.proposals_visible;
create trigger trg_proposals_visible_write
  instead of insert or update or delete on public.proposals_visible
  for each row execute function public.visibility_proposals_visible_write();

create or replace function public.visibility_contracts_visible_write()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if not (public.is_platform_admin() or (new.org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() = 'manager' and new.owner_id = auth.uid())))) then
      raise exception 'not permitted to insert into contracts' using errcode = '42501';
    end if;
    new.id := coalesce(new.id, gen_random_uuid());
    new.status := coalesce(new.status, 'draft');
    new.payment_status := coalesce(new.payment_status, 'pending');
    new.approved_for_payment := coalesce(new.approved_for_payment, false);
    new.deliverables_submitted := coalesce(new.deliverables_submitted, false);
    new.progress_percentage := coalesce(new.progress_percentage, 0);
    new.submitted_at := coalesce(new.submitted_at, now());
    new.last_updated := coalesce(new.last_updated, now());
    new.created_at := coalesce(new.created_at, now());
    new.updated_at := coalesce(new.updated_at, now());
    insert into public.contracts (id, org_id, owner_id, vendor_id, client_id, service_request_id, source_request_id, source_type, contract_number, tracking_id, title, description, contract_description, gov_type, status, admin_status, completion_status, progress_percentage, final_amount, payment_status, approved_for_payment, deliverables_submitted, period_of_performance, period_start, period_end, submitted_at, awarded_at, awarded_by, approved_by, admin_reviewed_at, admin_reviewed_by, reviewed_at, owner_approved_at, owner_approved_by, paid_at, paid_by, last_updated, created_at, updated_at, entity_type, entity_name, location, payment_terms, source_crm_contact_id, source_proposal_id, contractor_id, client_email, client_approval_status, client_approved_at, client_approval_note, crm_contact_id)
    values (new.id, new.org_id, new.owner_id, new.vendor_id, new.client_id, new.service_request_id, new.source_request_id, new.source_type, new.contract_number, new.tracking_id, new.title, new.description, new.contract_description, new.gov_type, new.status, new.admin_status, new.completion_status, new.progress_percentage, new.final_amount, new.payment_status, new.approved_for_payment, new.deliverables_submitted, new.period_of_performance, new.period_start, new.period_end, new.submitted_at, new.awarded_at, new.awarded_by, new.approved_by, new.admin_reviewed_at, new.admin_reviewed_by, new.reviewed_at, new.owner_approved_at, new.owner_approved_by, new.paid_at, new.paid_by, new.last_updated, new.created_at, new.updated_at, new.entity_type, new.entity_name, new.location, new.payment_terms, new.source_crm_contact_id, new.source_proposal_id, new.contractor_id, new.client_email, new.client_approval_status, new.client_approved_at, new.client_approval_note, new.crm_contact_id);
    select * into new from public.contracts_visible where id = new.id;
    return new;
  elsif tg_op = 'UPDATE' then
    if not (public.is_platform_admin() or (old.org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() in ('manager','member') and old.owner_id = auth.uid()))) or (public.current_role_name() = 'vendor' and old.vendor_id = auth.uid())) then
      raise exception 'not permitted to update this contracts row' using errcode = '42501';
    end if;
    update public.contracts set org_id = new.org_id, owner_id = new.owner_id, vendor_id = new.vendor_id, client_id = new.client_id, service_request_id = new.service_request_id, source_request_id = new.source_request_id, source_type = new.source_type, contract_number = new.contract_number, tracking_id = new.tracking_id, title = new.title, description = new.description, contract_description = new.contract_description, gov_type = new.gov_type, status = new.status, admin_status = new.admin_status, completion_status = new.completion_status, progress_percentage = new.progress_percentage, final_amount = case when public.is_platform_admin() or public.current_role_name() in ('owner','admin','manager','vendor','client') then new.final_amount else final_amount end, payment_status = new.payment_status, approved_for_payment = new.approved_for_payment, deliverables_submitted = new.deliverables_submitted, period_of_performance = new.period_of_performance, period_start = new.period_start, period_end = new.period_end, submitted_at = new.submitted_at, awarded_at = new.awarded_at, awarded_by = new.awarded_by, approved_by = new.approved_by, admin_reviewed_at = new.admin_reviewed_at, admin_reviewed_by = new.admin_reviewed_by, reviewed_at = new.reviewed_at, owner_approved_at = new.owner_approved_at, owner_approved_by = new.owner_approved_by, paid_at = new.paid_at, paid_by = new.paid_by, last_updated = now(), created_at = new.created_at, updated_at = now(), entity_type = new.entity_type, entity_name = new.entity_name, location = new.location, payment_terms = new.payment_terms, source_crm_contact_id = new.source_crm_contact_id, source_proposal_id = new.source_proposal_id, contractor_id = new.contractor_id,
    client_email = case when public.current_role_name() in ('owner','admin','manager') or public.is_platform_admin() then new.client_email else client_email end,
    client_approval_status = client_approval_status,
    client_approved_at = client_approved_at,
    client_approval_note = client_approval_note,
    crm_contact_id = case when public.current_role_name() in ('owner','admin','manager') or public.is_platform_admin() then new.crm_contact_id else crm_contact_id end
    where id = old.id;
    select * into new from public.contracts_visible where id = old.id;
    return new;
  else
    if not (public.is_platform_admin() or (old.org_id = public.current_org_id() and public.is_org_admin())) then
      raise exception 'only an owner/admin can delete from contracts' using errcode = '42501';
    end if;
    delete from public.contracts where id = old.id;
    return old;
  end if;
end $$;


revoke all on function public.visibility_contracts_visible_write() from public;
drop trigger if exists trg_contracts_visible_write on public.contracts_visible;
create trigger trg_contracts_visible_write
  instead of insert or update or delete on public.contracts_visible
  for each row execute function public.visibility_contracts_visible_write();

create or replace function public.visibility_service_requests_visible_write()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if not (public.is_platform_admin() or (new.org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() = 'manager' and new.assigned_to = auth.uid()))) or (new.submitted_by = auth.uid() and new.assigned_to is null and (new.org_id is null or new.org_id = public.current_org_id()))) then
      raise exception 'not permitted to insert into service_requests' using errcode = '42501';
    end if;
    new.id := coalesce(new.id, gen_random_uuid());
    new.status := coalesce(new.status, 'pending');
    new.awarded := coalesce(new.awarded, false);
    new.form_data := coalesce(new.form_data, '{}'::jsonb);
    new.created_at := coalesce(new.created_at, now());
    new.updated_at := coalesce(new.updated_at, now());
    insert into public.service_requests (id, org_id, assigned_to, submitted_by, user_id, client_id, requester_email, title, description, gov_type, gov_entity_type, gov_entity_name, solicitation_number, status, admin_status, awarded, tracking_id, form_data, created_at, updated_at, budget_amount, crm_contact_id)
    values (new.id, new.org_id, new.assigned_to, new.submitted_by, new.user_id, new.client_id, new.requester_email, new.title, new.description, new.gov_type, new.gov_entity_type, new.gov_entity_name, new.solicitation_number, new.status, new.admin_status, new.awarded, new.tracking_id, new.form_data, new.created_at, new.updated_at, case when public.is_platform_admin() or public.current_role_name() is distinct from 'member' then new.budget_amount else null end, case when public.is_platform_admin() or public.current_role_name() in ('owner','admin','manager') then new.crm_contact_id else null end);
    select * into new from public.service_requests_visible where id = new.id;
    return new;
  elsif tg_op = 'UPDATE' then
    if not (public.is_platform_admin() or (old.org_id = public.current_org_id() and (public.is_org_admin() or (public.current_role_name() in ('manager','member') and old.assigned_to = auth.uid()))) or old.submitted_by = auth.uid() or old.user_id = auth.uid() or old.client_id = auth.uid()) then
      raise exception 'not permitted to update this service_requests row' using errcode = '42501';
    end if;
    update public.service_requests set org_id = new.org_id, assigned_to = new.assigned_to, submitted_by = new.submitted_by, user_id = new.user_id, client_id = new.client_id, requester_email = new.requester_email, title = new.title, description = new.description, gov_type = new.gov_type, gov_entity_type = new.gov_entity_type, gov_entity_name = new.gov_entity_name, solicitation_number = new.solicitation_number, status = new.status, admin_status = new.admin_status, awarded = new.awarded, tracking_id = new.tracking_id, form_data = case when public.is_platform_admin() or public.current_role_name() is distinct from 'member' then new.form_data else form_data end, created_at = new.created_at, updated_at = now(), budget_amount = case when public.is_platform_admin() or public.current_role_name() is distinct from 'member' then new.budget_amount else budget_amount end, crm_contact_id = case when public.is_platform_admin() or public.current_role_name() in ('owner','admin','manager') then new.crm_contact_id else crm_contact_id end
    where id = old.id;
    select * into new from public.service_requests_visible where id = old.id;
    return new;
  else
    if not (public.is_platform_admin() or (old.org_id = public.current_org_id() and public.is_org_admin())) then
      raise exception 'only an owner/admin can delete from service_requests' using errcode = '42501';
    end if;
    delete from public.service_requests where id = old.id;
    return old;
  end if;
end $$;

revoke all on function public.visibility_service_requests_visible_write() from public;
drop trigger if exists trg_service_requests_visible_write on public.service_requests_visible;
create trigger trg_service_requests_visible_write
  instead of insert or update or delete on public.service_requests_visible
  for each row execute function public.visibility_service_requests_visible_write();

-- ============================================================================
-- Verification (run after, in ivibez-test first):
--   select table_name, column_name from information_schema.columns
--    where table_schema = 'public'
--      and ((table_name = 'email_logs' and column_name like 'related%')
--        or (table_name = 'notifications' and column_name like 'related%')
--        or (table_name = 'inbox_messages' and column_name in
--            ('direction','service_request_id','contract_id'))
--        or (table_name in ('service_requests','proposals','contracts',
--            'client_documents') and column_name = 'crm_contact_id')
--        or (table_name = 'crm_contacts' and column_name = 'profile_id'))
--    order by table_name, column_name;
--   select count(*) filter (where crm_contact_id is not null) as linked,
--          count(*) as total from public.service_requests;
--   select count(*) filter (where profile_id is not null) as linked,
--          count(*) as total from public.crm_contacts;
--   -- Re-run this whole file: no errors, backfills fill nothing new.
-- End of 0029_data_links_consistency.sql
-- ============================================================================
