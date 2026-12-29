-- 0031 iVIbeZ ONE remaining fixes
-- Run in ivibez-test first, after 0029 and 0030. Idempotent sections A/B/C.

-- ============================================================================
-- 0031 section A — proposal client column exposure + contractor
-- internal_notes/notes column exposure.
-- (Section file for assembly into 0031_one_remaining_fixes.sql; other
-- sections may be concatenated around this one. Idempotent: safe to
-- re-run. Run in ivibez-test first, then production.)
--
-- PREREQUISITES: 0016 (visibility roles / *_visible views), 0020
-- (proposals client_* columns), 0028 (contractor_notes + internal_notes
-- column + internal-fields guard), 0029 (proposals_client_select +
-- proposals crm/service-request link columns), 0030 (latest
-- proposals_visible body, copied below with client clauses removed).
--
-- DEPLOY ORDER: app code and this section can land in either order.
--   * Client portal reads proposals_client_visible and falls back to
--     safe columns on the base table only while the view is missing
--     (pre-0031 the old row-scoped client policy still applies).
--   * Add-contractor / application-approve write internal remarks to
--     contractor_notes (exists since 0028) and fall back to the legacy
--     row notes column only if that table is missing (pre-0028).
--   * Signed-link proposal flow is untouched: /api/access/[token] uses
--     the service role (bypasses RLS) and already returns client-safe
--     fields only; approval writes stay service-role.
--
-- ----------------------------------------------------------------------------
-- A1. Proposals: clients must not reach internal columns via PostgREST.
--
-- Before: proposals_client_select (0029) let a client login SELECT its
-- own proposal rows from the base table — every column, including
-- notes, estimated_value, awarded_value, owner_id, created_by,
-- source_url, crm_contact_id, service_request_id. RLS is row-level, so
-- the app selecting only safe columns did not stop a direct PostgREST
-- query for the internal ones. proposals_visible (0030) also admitted
-- client-matched rows and unmasked estimated/awarded value for
-- client_profile_id matches.
--
-- After:
--   * proposals_client_select is dropped. Base-table SELECT is back to
--     visibility_proposals_select only: platform admin, org
--     owner/admin, manager assigned (owner_id). Member/employee has no
--     direct select (masked view), client/vendor none.
--   * public.proposals_client_visible is the only client read path:
--     own rows (client_profile_id = auth.uid() OR client_email matches
--     the caller's profile email — claim-on-login parity, same match
--     the dropped policy used), client-safe columns only, mirroring
--     the signed-link summary (title/agency/solicitation/status/due/
--     approval) plus created_at/updated_at for the portal list.
--     No notes, no values, no owner/creator, no CRM/request links,
--     no client_email/name. SELECT-only grant; client approval still
--     happens through the signed-link service route.
--   * proposals_visible is staff-only again: the client_profile_id /
--     client_email WHERE clauses and the client value-unmasking from
--     0030 are removed. Column list/order/types are byte-identical to
--     0030 so create-or-replace and the INSTEAD OF write trigger
--     (0029) keep working; staff masking is unchanged (values
--     owner/admin/manager/platform only, so member/employee still
--     sees NULL dollars; client_email NULL for member).
--   Views are deliberately NOT security_invoker (same as 0016): the
--   view owner reads the base table and the WHERE clause is the
--   authorization. anon/public get no grant.
--   Column-privilege revokes on proposals are NOT used: admin,
--   manager, member and client all share the `authenticated` DB role,
--   so column grants cannot distinguish them, and revoking table
--   SELECT to grant safe columns would break staff select('*') /
--   delete-by-id paths. Removing the client row policy + client-safe
--   view is the column protection.
-- ----------------------------------------------------------------------------

drop policy if exists proposals_client_select on public.proposals;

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
  and (p.client_profile_id = auth.uid()
       or (p.client_email is not null
           and btrim(p.client_email) <> ''
           and lower(p.client_email) = lower(coalesce(
             (select email from public.profiles where id = auth.uid()), ''))));

revoke all on public.proposals_client_visible from public, anon;
grant select on public.proposals_client_visible
  to authenticated, service_role;

comment on view public.proposals_client_visible is
  'Client-safe proposal read path (0031): own rows only (client_profile_id or profile-email match), signed-link summary columns only. No notes/estimated/awarded value/owner/CRM links. Base proposals has no client SELECT policy; staff use proposals_visible. Not security_invoker: WHERE clause is the authorization.';

-- Staff view: 0030 body minus client WHERE clauses and minus the
-- client_profile_id value unmasking. Everything else unchanged.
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
                and p.owner_id = auth.uid())));

revoke all on public.proposals_visible from public, anon;
grant select, insert, update, delete on public.proposals_visible
  to authenticated, service_role;

comment on view public.proposals_visible is
  'Staff proposal read/write path (0016/0029/0030, client clauses removed 0031): platform/org admin all, manager/member assigned only, values masked unless owner/admin/manager/platform, client_email masked for member. Clients use proposals_client_visible. INSTEAD OF trigger trg_proposals_visible_write (0029) handles writes.';

-- ----------------------------------------------------------------------------
-- A2. Contractors: internal_notes (0028) and legacy notes (0004) must
-- not be readable by the contractor's own login.
--
-- Before: both columns live on the contractors row, and
-- visibility_contractors_select (0016) lets the contractor select its
-- own row (profile_id, or profile-email match for the claim flow) —
-- so a direct PostgREST select returned internal_notes/notes even
-- though the portal never renders them. The 0028 guard trigger only
-- stopped non-admin WRITES. The add-contractor form also wrote its
-- "Internal notes" field into row notes, and application approval
-- wrote application detail lines there.
--
-- Why not column privileges: admin/manager/contractor all connect as
-- the `authenticated` DB role, so REVOKE SELECT (internal_notes)
-- cannot tell an admin from the contractor — and it is a no-op while
-- the table-level SELECT grant exists. Revoking table SELECT and
-- re-granting enumerated safe columns would break every staff
-- select('*') (roster, detail) and make each future column fail
-- closed in the app. Instead the data moves off the row:
--
-- After:
--   * Existing internal_notes/notes text is copied into
--     contractor_notes with visible_to_contractor = false. That
--     table's RLS (0028) is exactly the intended audience: platform/
--     org admin all, manager who created the contractor, contractor
--     only notes explicitly shared (visible = true), employee none.
--     Migrated notes appear in the profile Notes & Reviews tab.
--     Author is stamped as contractors.created_by (may be null;
--     admin can still edit/delete, a creating-manager author can too).
--   * The row columns are then nulled — only for rows whose text was
--     copied (or was already blank), so a failed copy never destroys
--     the only copy. Re-running is a no-op.
--   * The internal-fields guard trigger now forces
--     internal_notes/notes to NULL on every insert/update, for every
--     caller including service_role and platform admin: the columns
--     can never hold readable text again, even from old app code or a
--     direct PostgREST write. Internal remarks belong in
--     contractor_notes. compliance_reminder_last_sent_at keeps its
--     0028 admin/system-only write guard.
--   * App code (same change) writes add-contractor internal notes and
--     application-approval detail lines to contractor_notes unshared,
--     and no longer reads/writes the row columns.
--   Columns are kept (always NULL) rather than dropped so old app
--   builds and select('*') keep working during rollout; dropping them
--   can be a later cleanup once no deployed code references them.
-- ----------------------------------------------------------------------------

-- Re-assert columns so this section also works on a database that
-- somehow skipped 0028's internal_notes (contractor_notes itself is
-- still required from 0028 — the copy below fails loudly without it,
-- and the null-out only touches rows already copied or blank).
alter table public.contractors
  add column if not exists notes text,
  add column if not exists internal_notes text;

-- Copy legacy row notes into contractor_notes (unshared). Both columns
-- are preserved when both hold different text. Dedupe on
-- (contractor_id, body, visible = false) makes re-runs no-ops and
-- treats an identical pre-existing unshared note as already copied.
insert into public.contractor_notes
  (org_id, contractor_id, author_id, body, visible_to_contractor)
select
  c.org_id,
  c.id,
  c.created_by,
  combined.body,
  false
from public.contractors c
cross join lateral (
  select case
    when nullif(btrim(coalesce(c.internal_notes, '')), '') is not null
     and nullif(btrim(coalesce(c.notes, '')), '') is not null
     and btrim(c.internal_notes) <> btrim(c.notes)
      then btrim(c.internal_notes) || E'\n\n' || btrim(c.notes)
    else coalesce(nullif(btrim(coalesce(c.internal_notes, '')), ''),
                  nullif(btrim(coalesce(c.notes, '')), ''))
  end as body
) combined
where combined.body is not null
  and not exists (
    select 1 from public.contractor_notes n
    where n.contractor_id = c.id
      and n.visible_to_contractor = false
      and n.body = combined.body);

-- Null the row columns, but only where the text is safely copied (or
-- was blank): if the copy above could not run, the original text
-- stays put instead of being destroyed.
update public.contractors c
   set internal_notes = null,
       notes = null
 where (c.internal_notes is not null or c.notes is not null)
   and (
     (nullif(btrim(coalesce(c.internal_notes, '')), '') is null
      and nullif(btrim(coalesce(c.notes, '')), '') is null)
     or exists (
       select 1 from public.contractor_notes n
       where n.contractor_id = c.id
         and n.visible_to_contractor = false
         and n.body = case
           when nullif(btrim(coalesce(c.internal_notes, '')), '') is not null
            and nullif(btrim(coalesce(c.notes, '')), '') is not null
            and btrim(c.internal_notes) <> btrim(c.notes)
             then btrim(c.internal_notes) || E'\n\n' || btrim(c.notes)
           else coalesce(nullif(btrim(coalesce(c.internal_notes, '')), ''),
                         nullif(btrim(coalesce(c.notes, '')), ''))
         end));

-- Guard: row note columns can never hold text again (any caller);
-- compliance reminder stamp stays admin/system-written (0028 logic).
create or replace function public.contractors_internal_fields_guard()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := new.org_id;
begin
  -- 0031: internal remarks live in contractor_notes (unshared rows
  -- are admin/creating-manager only). The contractors row is
  -- selectable by the contractor's own login, so these columns are
  -- forced NULL unconditionally — including service_role writes.
  new.internal_notes := null;
  new.notes := null;
  if tg_op = 'UPDATE' and v_org is null then
    v_org := old.org_id;
  end if;
  if auth.uid() is null or public.is_service_role()
     or public.is_platform_admin()
     or (v_org = public.current_org_id()
         and public.is_org_admin()) then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.compliance_reminder_last_sent_at := null;
  else
    new.compliance_reminder_last_sent_at :=
      old.compliance_reminder_last_sent_at;
  end if;
  return new;
end $$;

revoke all on function public.contractors_internal_fields_guard() from public;

drop trigger if exists trg_contractors_internal_fields_guard
  on public.contractors;
create trigger trg_contractors_internal_fields_guard
  before insert or update on public.contractors
  for each row execute function public.contractors_internal_fields_guard();

comment on column public.contractors.internal_notes is
  'Deprecated (0031): always NULL, forced by trg_contractors_internal_fields_guard. Internal remarks live in contractor_notes with visible_to_contractor=false (admin + creating manager only); this row is selectable by the contractor own login.';
comment on column public.contractors.notes is
  'Deprecated legacy (0031): always NULL, forced by trg_contractors_internal_fields_guard. Former contents migrated to contractor_notes (unshared). Do not write internal remarks here — the contractor own login can select this row.';

-- ============================================================================
-- Verification (read-only; run after, in ivibez-test first):
--   -- Policies on proposals: expect visibility_* only, no
--   -- proposals_client_select.
--   select policyname, cmd from pg_policies
--    where schemaname = 'public' and tablename = 'proposals'
--    order by policyname;
--   -- No row notes left behind:
--   select count(*) from public.contractors
--    where internal_notes is not null or notes is not null;  -- expect 0
--   -- Migrated notes present (spot-check a contractor that had notes):
--   select contractor_id, visible_to_contractor, left(body, 80)
--     from public.contractor_notes order by created_at desc limit 5;
--   -- Via the app/API with real JWTs (SQL editor bypasses RLS):
--   --   as a client login: select * from proposals;            -> 0 rows
--   --   as a client login: select * from proposals_visible;    -> 0 rows
--   --     (unless that login is also assigned staff on the row)
--   --   as a client login: select * from proposals_client_visible;
--   --     -> own proposals, summary columns only, no values/notes
--   --   as admin: proposals_visible still shows values + notes;
--   --     as assigned member: values NULL, client_email NULL;
--   --     as assigned manager: values shown; unassigned manager: 0 rows
--   --   as the contractor login:
--   --     select internal_notes, notes from contractors
--   --      where profile_id = auth.uid();                      -> NULL, NULL
--   --     update contractors set internal_notes = 'x'
--   --      where profile_id = auth.uid() returning internal_notes;
--   --                                                            -> NULL
--   --     select * from contractor_notes
--   --      where visible_to_contractor = false;                -> 0 rows
--   --   signed-link proposal email still opens, shows summary +
--   --   files, approve/decline still records client_approval_*.
--   -- Re-run this section: no errors, no duplicate migrated notes.
-- End of 0031 section A
-- ============================================================================

-- ============================================================================
-- 0031 SECTION B — seller-lead / public-form primary-row links +
-- client-portal request inbox/CRM linking.
-- (Section file for assembly into 0031; idempotent, safe to re-run.
--  Run in ivibez-test first, then production. Requires 0029 + 0030.)
--
-- What was missing (consistency report, remaining items):
--   * seller_leads / contact_submissions / gov_submissions /
--     realestate_submissions / contractor_applications rows had no
--     org / CRM / inbox / login link: recordWebsiteLead created the
--     inbox + CRM rows alongside them, but nothing pointed back, and
--     claim-on-login never claimed the primary row.
--   * inbox_messages had no FK to those primary rows (only to
--     service_request/contract/proposal/invoice/client_document).
--   * A claimed client could not read their own inbox messages
--     (manager-only RLS), so the client portal Messages section was
--     always empty.
-- App side (same change): recordWebsiteLead back-links the primary
-- row; claim.ts claims these tables by verified email;
-- POST /api/client/service-request creates request + linked inbox
-- message + CRM lead/contact. Code tolerates this section not being
-- run yet (link writes are best-effort with stripped retries), but
-- the links/backfills below only exist after it runs.
--
-- Visibility: linking only. RLS on the primary tables is NOT widened
-- to the claimant — seller_leads carries internal valuation fields
-- (lead_score, suggested_offer, estimated_profit); the client sees
-- their submission through the claimed inbox message / CRM contact.
-- ============================================================================

-- ============================ Link columns =================================

alter table public.seller_leads            add column if not exists org_id uuid;
alter table public.seller_leads            add column if not exists crm_contact_id uuid;
alter table public.seller_leads            add column if not exists inbox_message_id uuid;
alter table public.seller_leads            add column if not exists profile_id uuid;

alter table public.contact_submissions     add column if not exists org_id uuid;
alter table public.contact_submissions     add column if not exists crm_contact_id uuid;
alter table public.contact_submissions     add column if not exists inbox_message_id uuid;
alter table public.contact_submissions     add column if not exists profile_id uuid;

alter table public.gov_submissions         add column if not exists org_id uuid;
alter table public.gov_submissions         add column if not exists crm_contact_id uuid;
alter table public.gov_submissions         add column if not exists inbox_message_id uuid;
alter table public.gov_submissions         add column if not exists profile_id uuid;

alter table public.realestate_submissions  add column if not exists org_id uuid;
alter table public.realestate_submissions  add column if not exists crm_contact_id uuid;
alter table public.realestate_submissions  add column if not exists inbox_message_id uuid;
alter table public.realestate_submissions  add column if not exists profile_id uuid;

-- contractor_applications already has org_id + profile_id (0006).
alter table public.contractor_applications add column if not exists crm_contact_id uuid;
alter table public.contractor_applications add column if not exists inbox_message_id uuid;

alter table public.inbox_messages add column if not exists seller_lead_id uuid;
alter table public.inbox_messages add column if not exists contact_submission_id uuid;
alter table public.inbox_messages add column if not exists gov_submission_id uuid;
alter table public.inbox_messages add column if not exists realestate_submission_id uuid;
alter table public.inbox_messages add column if not exists contractor_application_id uuid;

-- Foreign keys (add once; ON DELETE SET NULL keeps history rows).
do $$
declare
  fk record;
begin
  for fk in
    select * from (values
      ('seller_leads', 'org_id', 'organizations'),
      ('seller_leads', 'crm_contact_id', 'crm_contacts'),
      ('seller_leads', 'inbox_message_id', 'inbox_messages'),
      ('seller_leads', 'profile_id', 'profiles'),
      ('contact_submissions', 'org_id', 'organizations'),
      ('contact_submissions', 'crm_contact_id', 'crm_contacts'),
      ('contact_submissions', 'inbox_message_id', 'inbox_messages'),
      ('contact_submissions', 'profile_id', 'profiles'),
      ('gov_submissions', 'org_id', 'organizations'),
      ('gov_submissions', 'crm_contact_id', 'crm_contacts'),
      ('gov_submissions', 'inbox_message_id', 'inbox_messages'),
      ('gov_submissions', 'profile_id', 'profiles'),
      ('realestate_submissions', 'org_id', 'organizations'),
      ('realestate_submissions', 'crm_contact_id', 'crm_contacts'),
      ('realestate_submissions', 'inbox_message_id', 'inbox_messages'),
      ('realestate_submissions', 'profile_id', 'profiles'),
      ('contractor_applications', 'org_id', 'organizations'),
      ('contractor_applications', 'crm_contact_id', 'crm_contacts'),
      ('contractor_applications', 'inbox_message_id', 'inbox_messages'),
      ('contractor_applications', 'profile_id', 'profiles'),
      ('inbox_messages', 'seller_lead_id', 'seller_leads'),
      ('inbox_messages', 'contact_submission_id', 'contact_submissions'),
      ('inbox_messages', 'gov_submission_id', 'gov_submissions'),
      ('inbox_messages', 'realestate_submission_id', 'realestate_submissions'),
      ('inbox_messages', 'contractor_application_id', 'contractor_applications')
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

create index if not exists idx_seller_leads_crm
  on public.seller_leads(crm_contact_id) where crm_contact_id is not null;
create index if not exists idx_seller_leads_inbox
  on public.seller_leads(inbox_message_id) where inbox_message_id is not null;
create index if not exists idx_seller_leads_profile
  on public.seller_leads(profile_id) where profile_id is not null;
create index if not exists idx_contact_submissions_crm
  on public.contact_submissions(crm_contact_id) where crm_contact_id is not null;
create index if not exists idx_contact_submissions_profile
  on public.contact_submissions(profile_id) where profile_id is not null;
create index if not exists idx_gov_submissions_crm
  on public.gov_submissions(crm_contact_id) where crm_contact_id is not null;
create index if not exists idx_gov_submissions_profile
  on public.gov_submissions(profile_id) where profile_id is not null;
create index if not exists idx_realestate_submissions_crm
  on public.realestate_submissions(crm_contact_id) where crm_contact_id is not null;
create index if not exists idx_realestate_submissions_profile
  on public.realestate_submissions(profile_id) where profile_id is not null;
create index if not exists idx_contractor_applications_crm
  on public.contractor_applications(crm_contact_id) where crm_contact_id is not null;
create index if not exists idx_inbox_seller_lead
  on public.inbox_messages(seller_lead_id) where seller_lead_id is not null;
create index if not exists idx_inbox_contact_submission
  on public.inbox_messages(contact_submission_id) where contact_submission_id is not null;
create index if not exists idx_inbox_gov_submission
  on public.inbox_messages(gov_submission_id) where gov_submission_id is not null;
create index if not exists idx_inbox_realestate_submission
  on public.inbox_messages(realestate_submission_id) where realestate_submission_id is not null;
create index if not exists idx_inbox_contractor_application
  on public.inbox_messages(contractor_application_id) where contractor_application_id is not null;

-- ============================ Backfills ====================================
-- Only fill NULL links; nothing already linked is moved.

-- Org: the operating org (oldest), same heuristic the app uses for
-- public forms, which have no org context.
update public.seller_leads set org_id = o.id
  from (select id from public.organizations order by created_at limit 1) o
 where org_id is null;
update public.contact_submissions set org_id = o.id
  from (select id from public.organizations order by created_at limit 1) o
 where org_id is null;
update public.gov_submissions set org_id = o.id
  from (select id from public.organizations order by created_at limit 1) o
 where org_id is null;
update public.realestate_submissions set org_id = o.id
  from (select id from public.organizations order by created_at limit 1) o
 where org_id is null;
update public.contractor_applications set org_id = o.id
  from (select id from public.organizations order by created_at limit 1) o
 where org_id is null;

-- CRM contact by exact same-org email (oldest CRM row), as in 0029.
update public.seller_leads t set crm_contact_id = m.id
  from (select distinct on (org_id, lower(email)) id, org_id, lower(email) as em
          from public.crm_contacts where email is not null and email <> ''
         order by org_id, lower(email), created_at) m
 where t.crm_contact_id is null and t.org_id = m.org_id
   and t.email is not null and t.email <> '' and lower(t.email) = m.em;
update public.contact_submissions t set crm_contact_id = m.id
  from (select distinct on (org_id, lower(email)) id, org_id, lower(email) as em
          from public.crm_contacts where email is not null and email <> ''
         order by org_id, lower(email), created_at) m
 where t.crm_contact_id is null and t.org_id = m.org_id
   and t.email is not null and t.email <> '' and lower(t.email) = m.em;
update public.gov_submissions t set crm_contact_id = m.id
  from (select distinct on (org_id, lower(email)) id, org_id, lower(email) as em
          from public.crm_contacts where email is not null and email <> ''
         order by org_id, lower(email), created_at) m
 where t.crm_contact_id is null and t.org_id = m.org_id
   and t.email is not null and t.email <> '' and lower(t.email) = m.em;
update public.realestate_submissions t set crm_contact_id = m.id
  from (select distinct on (org_id, lower(email)) id, org_id, lower(email) as em
          from public.crm_contacts where email is not null and email <> ''
         order by org_id, lower(email), created_at) m
 where t.crm_contact_id is null and t.org_id = m.org_id
   and t.email is not null and t.email <> '' and lower(t.email) = m.em;
update public.contractor_applications t set crm_contact_id = m.id
  from (select distinct on (org_id, lower(email)) id, org_id, lower(email) as em
          from public.crm_contacts where email is not null and email <> ''
         order by org_id, lower(email), created_at) m
 where t.crm_contact_id is null and t.org_id = m.org_id
   and t.email is not null and t.email <> '' and lower(t.email) = m.em;

-- Login claim backfill: VERIFIED auth email only (same rule as
-- claim.ts; an unverified signup must not claim someone's lead).
update public.seller_leads t set profile_id = p.id
  from auth.users u join public.profiles p on p.id = u.id
 where t.profile_id is null and u.email_confirmed_at is not null
   and t.email is not null and t.email <> ''
   and lower(t.email) = lower(u.email);
update public.contact_submissions t set profile_id = p.id
  from auth.users u join public.profiles p on p.id = u.id
 where t.profile_id is null and u.email_confirmed_at is not null
   and t.email is not null and t.email <> ''
   and lower(t.email) = lower(u.email);
update public.gov_submissions t set profile_id = p.id
  from auth.users u join public.profiles p on p.id = u.id
 where t.profile_id is null and u.email_confirmed_at is not null
   and t.email is not null and t.email <> ''
   and lower(t.email) = lower(u.email);
update public.realestate_submissions t set profile_id = p.id
  from auth.users u join public.profiles p on p.id = u.id
 where t.profile_id is null and u.email_confirmed_at is not null
   and t.email is not null and t.email <> ''
   and lower(t.email) = lower(u.email);
update public.contractor_applications t set profile_id = p.id
  from auth.users u join public.profiles p on p.id = u.id
 where t.profile_id is null and u.email_confirmed_at is not null
   and t.email is not null and t.email <> ''
   and lower(t.email) = lower(u.email);

-- Inbox message: the one recordWebsiteLead filed for this submission —
-- same email, the form's fixed subject, created just after the primary
-- row (nearest within 15 minutes, not already linked to a primary of
-- the same type). Historical approximation; new submissions link by id.
update public.seller_leads t set inbox_message_id = (
    select i.id from public.inbox_messages i
     where lower(i.email) = lower(t.email)
       and i.subject = 'Seller lead' and i.seller_lead_id is null
       and i.created_at >= t.created_at - interval '1 minute'
       and i.created_at <= t.created_at + interval '15 minutes'
     order by abs(extract(epoch from (i.created_at - t.created_at)))
     limit 1)
 where t.inbox_message_id is null and t.email is not null and t.email <> ''
   and t.created_at is not null;
update public.contact_submissions t set inbox_message_id = (
    select i.id from public.inbox_messages i
     where lower(i.email) = lower(t.email)
       and i.subject = 'Contact form submission'
       and i.contact_submission_id is null
       and i.created_at >= t.created_at - interval '1 minute'
       and i.created_at <= t.created_at + interval '15 minutes'
     order by abs(extract(epoch from (i.created_at - t.created_at)))
     limit 1)
 where t.inbox_message_id is null and t.email is not null and t.email <> ''
   and t.created_at is not null;
update public.gov_submissions t set inbox_message_id = (
    select i.id from public.inbox_messages i
     where lower(i.email) = lower(t.email)
       and i.subject = 'Government inquiry' and i.gov_submission_id is null
       and i.created_at >= t.created_at - interval '1 minute'
       and i.created_at <= t.created_at + interval '15 minutes'
     order by abs(extract(epoch from (i.created_at - t.created_at)))
     limit 1)
 where t.inbox_message_id is null and t.email is not null and t.email <> ''
   and t.created_at is not null;
update public.realestate_submissions t set inbox_message_id = (
    select i.id from public.inbox_messages i
     where lower(i.email) = lower(t.email)
       and i.subject = 'Real estate inquiry'
       and i.realestate_submission_id is null
       and i.created_at >= t.created_at - interval '1 minute'
       and i.created_at <= t.created_at + interval '15 minutes'
     order by abs(extract(epoch from (i.created_at - t.created_at)))
     limit 1)
 where t.inbox_message_id is null and t.email is not null and t.email <> ''
   and t.created_at is not null;
update public.contractor_applications t set inbox_message_id = (
    select i.id from public.inbox_messages i
     where lower(i.email) = lower(t.email)
       and i.subject = 'New contractor application'
       and i.contractor_application_id is null
       and i.created_at >= t.created_at - interval '1 minute'
       and i.created_at <= t.created_at + interval '15 minutes'
     order by abs(extract(epoch from (i.created_at - t.created_at)))
     limit 1)
 where t.inbox_message_id is null and t.email is not null and t.email <> ''
   and t.created_at is not null;

-- Reverse direction + propagate CRM/profile across the new link.
update public.inbox_messages i set seller_lead_id = t.id
  from public.seller_leads t
 where i.seller_lead_id is null and t.inbox_message_id = i.id;
update public.inbox_messages i set contact_submission_id = t.id
  from public.contact_submissions t
 where i.contact_submission_id is null and t.inbox_message_id = i.id;
update public.inbox_messages i set gov_submission_id = t.id
  from public.gov_submissions t
 where i.gov_submission_id is null and t.inbox_message_id = i.id;
update public.inbox_messages i set realestate_submission_id = t.id
  from public.realestate_submissions t
 where i.realestate_submission_id is null and t.inbox_message_id = i.id;
update public.inbox_messages i set contractor_application_id = t.id
  from public.contractor_applications t
 where i.contractor_application_id is null and t.inbox_message_id = i.id;

-- Primary CRM from its inbox message when the email match above missed
-- (e.g. CRM row created under a different org), and inbox profile from
-- the primary's verified claim so the client sees the message.
update public.seller_leads t set crm_contact_id = i.crm_contact_id
  from public.inbox_messages i
 where t.crm_contact_id is null and t.inbox_message_id = i.id
   and i.crm_contact_id is not null;
update public.contact_submissions t set crm_contact_id = i.crm_contact_id
  from public.inbox_messages i
 where t.crm_contact_id is null and t.inbox_message_id = i.id
   and i.crm_contact_id is not null;
update public.gov_submissions t set crm_contact_id = i.crm_contact_id
  from public.inbox_messages i
 where t.crm_contact_id is null and t.inbox_message_id = i.id
   and i.crm_contact_id is not null;
update public.realestate_submissions t set crm_contact_id = i.crm_contact_id
  from public.inbox_messages i
 where t.crm_contact_id is null and t.inbox_message_id = i.id
   and i.crm_contact_id is not null;
update public.contractor_applications t set crm_contact_id = i.crm_contact_id
  from public.inbox_messages i
 where t.crm_contact_id is null and t.inbox_message_id = i.id
   and i.crm_contact_id is not null;

update public.inbox_messages i set profile_id = t.profile_id
  from public.seller_leads t
 where i.profile_id is null and t.inbox_message_id = i.id
   and t.profile_id is not null;
update public.inbox_messages i set profile_id = t.profile_id
  from public.contact_submissions t
 where i.profile_id is null and t.inbox_message_id = i.id
   and t.profile_id is not null;
update public.inbox_messages i set profile_id = t.profile_id
  from public.gov_submissions t
 where i.profile_id is null and t.inbox_message_id = i.id
   and t.profile_id is not null;
update public.inbox_messages i set profile_id = t.profile_id
  from public.realestate_submissions t
 where i.profile_id is null and t.inbox_message_id = i.id
   and t.profile_id is not null;
update public.inbox_messages i set profile_id = t.profile_id
  from public.contractor_applications t
 where i.profile_id is null and t.inbox_message_id = i.id
   and t.profile_id is not null;

-- ============================ View / RLS ===================================

-- seller_leads_visible: 0016 body + link columns appended (column
-- order of existing columns unchanged, so CREATE OR REPLACE is safe).
create or replace view public.seller_leads_visible as
select
  s.id,
  s.assigned_to,
  s.first_name,
  s.last_name,
  s.email,
  s.cell_phone,
  s.work_phone,
  s.property_address,
  s.city,
  s.state,
  s.zip,
  s.bedrooms,
  s.bathrooms,
  s.property_sqft,
  s.lot_sqft,
  s.foundation,
  s.mechanical,
  s.structural,
  s.motivation,
  s.sell_timeline,
  s.lead_source,
  s.lead_score,
  s.deal_notes,
  s.property_api_source,
  s.property_api_payload,
  case when public.current_role_name() = 'member'
         and not public.is_platform_admin()
       then null else s.asking_price end as asking_price,
  case when public.current_role_name() = 'member'
         and not public.is_platform_admin()
       then null else s.estimated_arv end as estimated_arv,
  case when public.current_role_name() = 'member'
         and not public.is_platform_admin()
       then null else s.estimated_profit end as estimated_profit,
  case when public.current_role_name() = 'member'
         and not public.is_platform_admin()
       then null else s.estimated_repairs end as estimated_repairs,
  case when public.current_role_name() = 'member'
         and not public.is_platform_admin()
       then null else s.insurance_amount end as insurance_amount,
  case when public.current_role_name() = 'member'
         and not public.is_platform_admin()
       then null else s.mortgage_payment end as mortgage_payment,
  case when public.current_role_name() = 'member'
         and not public.is_platform_admin()
       then null else s.suggested_offer end as suggested_offer,
  case when public.current_role_name() = 'member'
         and not public.is_platform_admin()
       then null else s.tax_amount end as tax_amount,
  s.created_at,
  s.org_id,
  s.crm_contact_id,
  s.inbox_message_id,
  s.profile_id
from public.seller_leads s
where public.is_platform_admin()
   or public.current_role_name() in ('owner','admin')
   or (public.current_role_name() = 'manager'
       and s.assigned_to = auth.uid());

revoke all on public.seller_leads_visible from public, anon;
grant select on public.seller_leads_visible to authenticated, service_role;

-- Inbox: staff triage unchanged, plus the claimed owner reads their
-- own messages (client portal Messages). Insert/update/delete stay
-- manager+ (0016) — clients do not write inbox rows directly.
drop policy if exists visibility_inbox_messages_select on public.inbox_messages;
create policy visibility_inbox_messages_select on public.inbox_messages
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_manager())
         or profile_id = auth.uid());

-- Seller-lead guard (0016) + link columns: an assigned manager may
-- work the lead but may not re-point its org/CRM/inbox/login links.
create or replace function public.visibility_guard_seller_leads()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or public.is_platform_admin()
     or public.current_role_name() in ('owner','admin') then
    return new;
  end if;
  if new.assigned_to is distinct from old.assigned_to then
    raise exception 'only an owner/admin can reassign this seller lead'
      using errcode = '42501';
  end if;
  if new.org_id is distinct from old.org_id
     or new.crm_contact_id is distinct from old.crm_contact_id
     or new.inbox_message_id is distinct from old.inbox_message_id
     or new.profile_id is distinct from old.profile_id then
    raise exception 'only an owner/admin can change seller lead links'
      using errcode = '42501';
  end if;
  if public.current_role_name() = 'member'
     and (new.asking_price is distinct from old.asking_price
          or new.estimated_arv is distinct from old.estimated_arv
          or new.estimated_profit is distinct from old.estimated_profit
          or new.estimated_repairs is distinct from old.estimated_repairs
          or new.insurance_amount is distinct from old.insurance_amount
          or new.mortgage_payment is distinct from old.mortgage_payment
          or new.suggested_offer is distinct from old.suggested_offer
          or new.tax_amount is distinct from old.tax_amount) then
    raise exception 'employees cannot change seller lead values'
      using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.visibility_guard_seller_leads() from public;
drop trigger if exists trg_visibility_guard_seller_leads on public.seller_leads;
create trigger trg_visibility_guard_seller_leads
  before update on public.seller_leads
  for each row execute function public.visibility_guard_seller_leads();

-- ============================ Verification (manual) ========================
-- select count(*) filter (where crm_contact_id is not null) as crm_linked,
--        count(*) filter (where inbox_message_id is not null) as inbox_linked,
--        count(*) filter (where profile_id is not null) as claimed,
--        count(*) as total
--   from public.seller_leads;
-- (repeat for contact_submissions / gov_submissions /
--  realestate_submissions / contractor_applications)
-- select count(*) from public.inbox_messages
--  where seller_lead_id is not null
--     or contact_submission_id is not null
--     or gov_submission_id is not null
--     or realestate_submission_id is not null
--     or contractor_application_id is not null;

-- ============================================================================
-- 0031 section C — invitation/membership Email Log links + contract
-- attachment client documents with controlled visibility.
-- Idempotent: safe to re-run. Run in ivibez-test first, then production.
-- Assumes 0011 (email_logs), 0016 (visibility helpers/policies),
-- 0020 (client_email), 0029 (related_* / crm links). The related_*
-- columns are re-asserted below so this section also stands alone.
--
-- 1. Invitation / membership emails are now written with
--    related_type/related_id (app code); historical rows are
--    backfilled here ONLY where the match is unambiguous (exactly
--    one candidate) — ambiguous rows stay unlinked rather than
--    pointing at the wrong invitation/request.
-- 2. Contract attachments (private `contracts` bucket) auto-create
--    client_documents rows in app code. New columns:
--      client_visible  boolean, DEFAULT FALSE (safe default: hidden
--                      until an owner/admin marks it visible)
--      storage_bucket / storage_path  the attachment file; file_url
--                      stays null and a signed URL is minted at
--                      read time (portal download route / signed
--                      link loader), never stored.
--    Rows that already existed when the column is first added were
--    deliberately shared, so they are backfilled client_visible =
--    true exactly once (guarded by the column-exists check, so a
--    re-run can never re-show a document an admin hid).
--    Existing storage objects are backfilled as HIDDEN rows.
-- 3. Enforcement: client RLS branches require client_visible, a
--    guard trigger stops non-admins flipping the flag (or pointing
--    a row at a bucket file) via direct PostgREST, and the storage
--    select policy no longer lets a contract's client read every
--    attachment in the bucket — only files an admin marked visible.
-- ============================================================================

-- ================= 1. Email Log related links ===============================

alter table public.email_logs add column if not exists related_type text;
alter table public.email_logs add column if not exists related_id uuid;
alter table public.email_logs add column if not exists crm_contact_id uuid;
alter table public.email_logs add column if not exists recipient_profile_id uuid;

create index if not exists idx_email_logs_related
  on public.email_logs (related_type, related_id);

-- Historical team-invite mail -> its invitation (unique match only:
-- same recipient + org, invitation created no later than the email).
update public.email_logs e
set related_type = 'invitation',
    related_id = (
      select i.id
      from public.invitations i
      where lower(i.email) = lower(e.recipient)
        and (e.organization_id is null or i.org_id = e.organization_id)
        and i.created_at <= e.created_at + interval '1 minute'
    )
where e.related_id is null
  and e.template in ('team_invite', 'team_invite_resend')
  and (
    select count(*)
    from public.invitations i2
    where lower(i2.email) = lower(e.recipient)
      and (e.organization_id is null or i2.org_id = e.organization_id)
      and i2.created_at <= e.created_at + interval '1 minute'
  ) = 1;

-- Historical membership-approved mail -> its request (recipient is
-- the requester; unique match only). Also stamps the profile link.
update public.email_logs e
set related_type = 'membership_request',
    related_id = (
      select r.id
      from public.membership_requests r
      join public.profiles p on p.id = r.user_id
      where lower(p.email) = lower(e.recipient)
        and (e.organization_id is null or r.org_id = e.organization_id)
        and r.requested_at <= e.created_at + interval '1 minute'
    ),
    recipient_profile_id = coalesce(e.recipient_profile_id, (
      select r.user_id
      from public.membership_requests r
      join public.profiles p on p.id = r.user_id
      where lower(p.email) = lower(e.recipient)
        and (e.organization_id is null or r.org_id = e.organization_id)
        and r.requested_at <= e.created_at + interval '1 minute'
    ))
where e.related_id is null
  and e.template = 'membership_approved'
  and (
    select count(*)
    from public.membership_requests r2
    join public.profiles p2 on p2.id = r2.user_id
    where lower(p2.email) = lower(e.recipient)
      and (e.organization_id is null or r2.org_id = e.organization_id)
      and r2.requested_at <= e.created_at + interval '1 minute'
  ) = 1;

-- Historical membership-request admin alerts: recipient is an admin,
-- so match on org + timing only, and only when exactly one request
-- was made in that org in the day before the email.
update public.email_logs e
set related_type = 'membership_request',
    related_id = (
      select r.id
      from public.membership_requests r
      where r.org_id = e.organization_id
        and r.requested_at <= e.created_at + interval '1 minute'
        and r.requested_at >= e.created_at - interval '1 day'
    )
where e.related_id is null
  and e.template = 'membership_request_admin'
  and e.organization_id is not null
  and (
    select count(*)
    from public.membership_requests r2
    where r2.org_id = e.organization_id
      and r2.requested_at <= e.created_at + interval '1 minute'
      and r2.requested_at >= e.created_at - interval '1 day'
  ) = 1;

-- ================= 2. client_documents visibility ===========================

-- Add client_visible exactly once; pre-existing rows were shared
-- deliberately, so they start visible. New rows default hidden.
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'client_documents'
      and column_name = 'client_visible'
  ) then
    alter table public.client_documents
      add column client_visible boolean not null default false;
    update public.client_documents set client_visible = true;
  end if;
end $$;

alter table public.client_documents
  add column if not exists storage_bucket text;
alter table public.client_documents
  add column if not exists storage_path text;

-- Re-assert the safe default / nullability on every run.
update public.client_documents set client_visible = false
 where client_visible is null;
alter table public.client_documents
  alter column client_visible set default false;
alter table public.client_documents
  alter column client_visible set not null;

comment on column public.client_documents.client_visible is
  '0031: true only when an owner/admin marked this document visible to the client. Contract attachments auto-create false.';
comment on column public.client_documents.storage_path is
  '0031: private-bucket object path for contract attachments (file_url null; signed URL minted at read time).';

-- One document row per stored file (NULL paths — shared http docs —
-- never collide). App registration upserts on this key.
create unique index if not exists uq_client_documents_storage_object
  on public.client_documents (storage_bucket, storage_path);
create index if not exists idx_client_documents_contract_visible
  on public.client_documents (contract_id, client_visible);

-- Backfill existing contract attachments as HIDDEN document rows.
-- Path shape: <org_id>/<contract_id>/<ts>_<name> in bucket
-- 'contracts'. The contract row is authoritative for org/client.
do $$
begin
  if to_regclass('storage.objects') is not null then
    execute $sql$
      insert into public.client_documents
        (org_id, client_id, client_email, crm_contact_id, contract_id,
         title, file_url, doc_type, created_by,
         client_visible, storage_bucket, storage_path)
      select
        c.org_id,
        c.client_id,
        c.client_email,
        coalesce(c.crm_contact_id, c.source_crm_contact_id),
        c.id,
        left(regexp_replace(split_part(o.name, '/', 3), '^[0-9]+_', ''), 300),
        null,
        'contract attachment',
        null,
        false,
        'contracts',
        o.name
      from storage.objects o
      join public.contracts c
        on c.id::text = split_part(o.name, '/', 2)
      where o.bucket_id = 'contracts'
        and split_part(o.name, '/', 2) ~
            '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        and split_part(o.name, '/', 3) <> ''
      on conflict (storage_bucket, storage_path) do nothing
    $sql$;
  end if;
end $$;

-- ================= 3. Enforcement ===========================================

-- Select: staff branches preserved from 0016/0029 (both old select
-- policies are dropped — policies OR together, so leaving either
-- would keep the un-gated client branch alive); the client branch
-- now requires client_visible.
alter table public.client_documents enable row level security;
revoke all on public.client_documents from anon;
drop policy if exists client_documents_select on public.client_documents;
drop policy if exists visibility_client_documents_select on public.client_documents;
create policy client_documents_select on public.client_documents
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_manager())
         or (public.current_role_name() in ('manager', 'member')
             and public.can_access_contract(contract_id))
         or (client_visible
             and (client_id = auth.uid()
                  or (client_email is not null
                      and lower(client_email) = lower(coalesce(
                        (select email from public.profiles
                          where id = auth.uid()), ''))))));

-- Guard: only service role / platform admin / org owner-admin may
-- set or change client_visible, and only staff on the contract may
-- point a row at a bucket file. Stops a manager/client flipping
-- visibility (or claiming someone else's attachment) through a
-- direct PostgREST write that bypasses the admin toggle API.
create or replace function public.client_documents_visibility_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  is_admin boolean;
  is_contract_staff boolean;
begin
  if auth.uid() is null or public.is_service_role() then
    return new; -- service-role API routes enforce this in code
  end if;
  is_admin := public.is_platform_admin()
    or (new.org_id = public.current_org_id() and public.is_org_admin());
  if is_admin then
    return new;
  end if;
  if (tg_op = 'INSERT' and new.client_visible)
     or (tg_op = 'UPDATE'
         and new.client_visible is distinct from old.client_visible) then
    raise exception 'Only an owner or admin can change client visibility'
      using errcode = '42501';
  end if;
  is_contract_staff :=
    public.current_role_name() in ('manager', 'member')
    and public.can_access_contract(new.contract_id);
  if not is_contract_staff
     and ((tg_op = 'INSERT' and new.storage_path is not null)
          or (tg_op = 'UPDATE'
              and (new.storage_path is distinct from old.storage_path
                   or new.storage_bucket is distinct from old.storage_bucket))) then
    raise exception 'Only contract staff can attach stored files to a document'
      using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.client_documents_visibility_guard() from public;

drop trigger if exists trg_client_documents_visibility_guard
  on public.client_documents;
create trigger trg_client_documents_visibility_guard
  before insert or update on public.client_documents
  for each row execute function public.client_documents_visibility_guard();

-- Storage: a contract's client previously matched
-- can_access_contract_file for EVERY file in the contracts bucket,
-- bypassing document visibility entirely. For the 'contracts'
-- bucket, a client-role caller now needs a client_visible document
-- row for that exact object. Staff/vendor/completion/deliverable
-- access is unchanged from 0016.
drop policy if exists contract_files_select on storage.objects;
create policy contract_files_select on storage.objects
  for select to authenticated
  using (
    bucket_id in ('contracts', 'contract-completion-files', 'contract-deliverables')
    and (public.is_platform_admin()
         or owner = auth.uid()
         or ((storage.foldername(name))[1] = public.current_org_id()::text
             and public.is_org_admin())
         or (public.can_access_contract_file(
               public.contract_id_from_storage_path(bucket_id, name), false)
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

-- ================= Verification (run after, ivibez-test first) ==============
--   select template, related_type, count(*) from public.email_logs
--    where template in ('team_invite','team_invite_resend',
--                       'membership_approved','membership_request_admin')
--    group by 1, 2 order by 1, 2;
--     -- related_type set except genuinely ambiguous historical rows
--   select client_visible, count(*) from public.client_documents
--    group by 1;
--     -- pre-0031 shared docs true; backfilled attachments false
--   select count(*) from public.client_documents
--    where storage_path is not null and client_visible;
--     -- 0 until an admin marks an attachment visible
--   select policyname from pg_policies
--    where schemaname = 'public' and tablename = 'client_documents';
-- End of 0031 section C
-- ============================================================================
