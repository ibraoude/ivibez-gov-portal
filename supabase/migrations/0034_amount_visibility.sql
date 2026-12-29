-- 0034_amount_visibility.sql — amount visibility enforcement.
--
-- Rule (Ibra, 2026-12-29): contractors and employees must not see the
-- entire amount. Only admin and the ASSIGNED manager see the full
-- contract total / client quote / budget / costs / profit.
-- Contractors see only the agreed payout for THEIR part
-- (agreed_payout_amount). Employees see no contract dollars.
-- Clients see their own quote/invoice amounts, never the internal
-- contract total, contractor cost/payout, budget snapshot or profit.
--
-- Leaks closed here (UI fixes ship in the same package):
--   1. contracts_visible.final_amount was unmasked for vendor/client
--      (and any manager, even unassigned via vendor/client row scope).
--      Now platform/org admin + assigned manager (owner_id) only.
--      contractor_cost_amount / original_budget_amount get the same
--      assigned-manager condition; client_email is masked for
--      contractor/member.
--   2. NEW contracts_visible.agreed_payout_amount (appended column):
--      admin/assigned manager = contract payment, else sum of
--      assignment payouts, else planned contractor cost.
--      Contractor = sum of THEIR assignment payouts, else their
--      contract payment, else planned contractor cost when no
--      assignments exist (sole-contractor contract). Everyone else
--      NULL. This is the only contract dollar a contractor sees.
--   3. Base contracts SELECT: vendor/client/contractor removed —
--      direct PostgREST could read final_amount/cost/budget columns.
--      They read contracts_visible (masked). Admin + assigned manager
--      keep base access (award panel, quote panel, invoices picker).
--      UPDATE policies unchanged (progress/completion flows), but the
--      guard trigger now blocks final_amount changes by anyone who is
--      not admin/assigned-manager (vendor could rewrite it blind).
--   4. can_access_contract_values(): vendor/client/contractor removed.
--      It gates contract_payments / contract_expense_submissions, so
--      clients could read contractor payouts and contractors could
--      read every payment/expense on the contract. Contractor keeps
--      own contract_payments via vendor_id = auth.uid().
--   5. contractor_assignments: assigned manager (contract owner) can
--      now read/update assignments on their contract (was creator
--      only, so profit/payout panels missed other-created rows).
--      Contractor still own rows only; employee none.
--   6. contract_scope_changes: base SELECT tightened to admin /
--      assigned manager / client-approved / own request. New
--      contract_scope_changes_visible view for progress UI: rows for
--      contractor/member-assigned/client-approved, with price_impact
--      masked unless admin, assigned manager or client (approved) —
--      own requester included — and contract_amount_before/after
--      admin/assigned manager only.
-- Idempotent; safe to re-run. Run in ivibez-test first, then deploy
-- the app package, smoke per role, then production.
-- First line sanity: this file starts with a SQL comment, not code.


-- ============================================================================
-- 1. contracts_visible: masked final_amount + agreed_payout_amount
-- ============================================================================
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
  case when public.is_platform_admin()
         or (c.org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and c.owner_id = auth.uid())))
         or c.client_id = auth.uid()
       then c.client_email end as client_email,
  c.client_approval_status,
  c.client_approved_at,
  c.client_approval_note,
  c.crm_contact_id,
  case when public.is_platform_admin()
         or (c.org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and c.owner_id = auth.uid())))
       then c.contractor_cost_amount end as contractor_cost_amount,
  c.client_quote_id,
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
    when public.is_contract_contractor(c.id)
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
   or c.client_id = auth.uid()
   or exists (select 1 from public.contractors ct
              where ct.id = c.contractor_id
                and ct.profile_id = auth.uid());


revoke all on public.contracts_visible from public, anon;
grant select, insert, update, delete
  on public.contracts_visible to authenticated, service_role;

comment on view public.contracts_visible is
  'Contract read/write path (0016/0024/0029/0030/0032 + 0034 amount visibility): final_amount/contractor_cost_amount/original_budget_amount only platform/org admin + assigned manager; agreed_payout_amount is the contractor''s own agreed payout (admin/assigned manager: total agreed payout); employee/client/contractor never see contract total, quote, budget or profit. INSTEAD OF trigger handles writes.';

-- ============================================================================
-- 2. can_access_contract_values: admin + assigned manager ONLY
-- ============================================================================
create or replace function public.can_access_contract_values(p_contract_id uuid)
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
revoke all on function public.can_access_contract_values(uuid) from public;
grant execute on function public.can_access_contract_values(uuid)
  to authenticated, service_role;

-- ============================================================================
-- 3. Base contracts SELECT: admin + assigned manager only
--    (vendor/client/contractor/employee use contracts_visible)
-- ============================================================================
drop policy if exists visibility_contracts_select on public.contracts;
create policy visibility_contracts_select on public.contracts
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and owner_id = auth.uid()))));

-- Guard: only admin / assigned manager may change any amount column.
create or replace function public.visibility_guard_contracts()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or public.is_platform_admin()
     or public.current_role_name() in ('owner','admin') then
    return new;
  end if;
  if new.owner_id is distinct from old.owner_id
     or new.vendor_id is distinct from old.vendor_id
     or new.client_id is distinct from old.client_id
     or new.org_id is distinct from old.org_id then
    raise exception 'only an owner/admin can change contract assignment'
      using errcode = '42501';
  end if;
  if not (public.current_role_name() = 'manager'
          and old.owner_id = auth.uid())
     and (new.final_amount is distinct from old.final_amount
          or new.contractor_cost_amount
               is distinct from old.contractor_cost_amount
          or new.original_budget_amount
               is distinct from old.original_budget_amount
          or new.client_quote_id is distinct from old.client_quote_id) then
    raise exception
      'only an owner/admin/assigned manager can change contract amounts'
      using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.visibility_guard_contracts() from public;
drop trigger if exists trg_visibility_guard_contracts on public.contracts;
create trigger trg_visibility_guard_contracts
  before update on public.contracts
  for each row execute function public.visibility_guard_contracts();

-- ============================================================================
-- 4. contractor_assignments: assigned manager reads/updates own-contract
--    assignments; contractor own only; employee none (unchanged insert)
-- ============================================================================
drop policy if exists visibility_contractor_assignments_select
  on public.contractor_assignments;
create policy visibility_contractor_assignments_select
  on public.contractor_assignments
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and (created_by = auth.uid()
                           or public.can_access_contract_values(contract_id)))))
         or exists (select 1 from public.contractors c
                     where c.id = contractor_id
                       and c.profile_id = auth.uid()));

drop policy if exists visibility_contractor_assignments_update
  on public.contractor_assignments;
create policy visibility_contractor_assignments_update
  on public.contractor_assignments
  for update to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and (created_by = auth.uid()
                           or public.can_access_contract_values(contract_id))))))
  with check (public.is_platform_admin()
         or (org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and (created_by = auth.uid()
                           or public.can_access_contract_values(contract_id))))));

-- contract_payments re-asserted with the fixed helper: admin/assigned
-- manager all on contract; contractor own payment only; client/employee none.
drop policy if exists visibility_contract_payments_select
  on public.contract_payments;
create policy visibility_contract_payments_select
  on public.contract_payments
  for select to authenticated
  using (public.can_access_contract_values(contract_id)
         or vendor_id = auth.uid());

-- ============================================================================
-- 5. Scope changes: base SELECT tightened + masked progress view
-- ============================================================================
drop policy if exists contract_scope_changes_select
  on public.contract_scope_changes;
create policy contract_scope_changes_select
  on public.contract_scope_changes
  for select to authenticated
  using (public.can_access_contract_values(contract_id)
         or requested_by = auth.uid()
         or (status = 'approved'
             and public.is_contract_client(contract_id)));

create or replace view public.contract_scope_changes_visible as
select
  s.id,
  s.contract_id,
  s.org_id,
  s.requested_by,
  s.requested_by_name,
  s.title,
  s.description,
  s.reason,
  case when public.can_access_contract_values(s.contract_id)
         or (s.status = 'approved'
             and public.is_contract_client(s.contract_id))
       then s.price_impact end as price_impact,
  s.time_impact_days,
  s.status,
  s.decided_by,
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
where public.can_view_internal_contract_progress(s.contract_id)
   or (s.status = 'approved'
       and public.is_contract_client(s.contract_id));

revoke all on public.contract_scope_changes_visible from public, anon;
grant select on public.contract_scope_changes_visible
  to authenticated, service_role;

comment on view public.contract_scope_changes_visible is
  'Scope-change progress read path (0034): contractor/member-assigned/client-approved rows; price_impact masked unless admin/assigned manager/client-approved (own requester included: price_impact is the client price, not their payout); contract_amount_before/after admin/assigned manager only. Writes stay on the base table (insert/update policies unchanged).';

-- ============================================================================
-- 6. Expenses: manager sees/approves own + assigned-contract expenses
--    only (was org-wide approval exception — unassigned costs leaked
--    into manager reports/exports). Employee own rows unchanged.
-- ============================================================================
drop policy if exists visibility_expenses_select on public.expenses;
create policy visibility_expenses_select on public.expenses
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or profile_id = auth.uid()
         or public.is_own_employee(employee_id)
         or (org_id = public.current_org_id()
             and public.current_role_name() = 'manager'
             and public.can_access_contract_values(contract_id)));

drop policy if exists visibility_expenses_update on public.expenses;
create policy visibility_expenses_update on public.expenses
  for update to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or (org_id = public.current_org_id()
             and public.current_role_name() = 'manager'
             and public.can_access_contract_values(contract_id))
         or (status in ('draft','rejected')
             and (profile_id = auth.uid()
                  or public.is_own_employee(employee_id))))
  with check (public.is_platform_admin()
              or org_id = public.current_org_id());

-- Client documents: manager org-wide select removed (attachments may
-- carry pricing). Admin org-wide; manager/member only contracts
-- assigned to them; client only client_visible own documents.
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
             and (client_id = auth.uid()
                  or (client_email is not null
                      and lower(client_email) = lower(coalesce(
                        (select email from public.profiles
                          where id = auth.uid()), ''))))));

-- Storage contracts bucket: vendor/member contract access previously
-- reached every attachment (quote/budget files). For bucket
-- 'contracts', vendor/member now read only files they uploaded
-- (owner = auth.uid()); admin/assigned manager keep full access;
-- client still needs a client_visible document row (0031).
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
               and public.current_role_name() in ('vendor', 'member')
               and owner is distinct from auth.uid()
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

-- Data repair: completion approval used to create contract_payments
-- with amount = contract total, and the contractor can read their own
-- payment row. Where a planned contractor cost exists and differs,
-- the payment amount is the agreed payout, not the client total.
update public.contract_payments cp
   set amount = c.contractor_cost_amount
  from public.contracts c
 where c.id = cp.contract_id
   and c.contractor_cost_amount is not null
   and c.final_amount is not null
   and cp.amount = c.final_amount
   and c.contractor_cost_amount <> c.final_amount;


-- ============================================================================
-- 7. Activity history: amount rows masked for employee/contractor/client
-- ============================================================================
drop policy if exists visibility_contract_activity_select
  on public.contract_activity;
create policy visibility_contract_activity_select
  on public.contract_activity
  for select to authenticated
  using (public.can_access_contract_values(contract_id)
         or (actor_id = auth.uid()
             and not (coalesce(metadata, '{}'::jsonb)
                      ?| array['price_impact','contract_amount_before',
                               'contract_amount_after','final_amount',
                               'amount','total'])));

create or replace view public.contract_activity_visible as
select
  a.id,
  a.contract_id,
  a.activity_type,
  a.actor_id,
  a.actor_email,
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
where public.can_access_contract(a.contract_id)
   or a.actor_id = auth.uid();

revoke all on public.contract_activity_visible from public, anon;
grant select on public.contract_activity_visible
  to authenticated, service_role;

-- Other contractors' identity: own row / admin / assigned manager only.
drop policy if exists visibility_contract_vendors_select
  on public.contract_vendors;
create policy visibility_contract_vendors_select
  on public.contract_vendors
  for select to authenticated
  using (public.can_access_contract_values(contract_id)
         or vendor_id = auth.uid());

-- ============================================================================
-- 8. Inbox: manager only messages linked to assigned records
-- ============================================================================
drop policy if exists visibility_inbox_messages_select
  on public.inbox_messages;
create policy visibility_inbox_messages_select
  on public.inbox_messages
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or profile_id = auth.uid()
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
-- 9. Invoices/quotes: assigned-manager via contract too; creator grant
--    removed; staff/contractor dual-client clause closed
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
             and coalesce(public.current_role_name(), 'client')
                 not in ('member', 'vendor', 'manager', 'auditor')));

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
             and coalesce(public.current_role_name(), 'client')
                 not in ('member', 'vendor', 'manager', 'auditor')
             and (client_id = auth.uid()
                  or (client_email is not null
                      and btrim(client_email) <> ''
                      and lower(client_email) = lower(coalesce(
                        (select p.email from public.profiles p
                          where p.id = auth.uid()), ''))))));

-- Assignments: creator-manager keeps only unlinked assignments;
-- contract-linked payouts follow contract assignment.
drop policy if exists visibility_contractor_assignments_select
  on public.contractor_assignments;
create policy visibility_contractor_assignments_select
  on public.contractor_assignments
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and ((contract_id is null and created_by = auth.uid())
                           or public.can_access_contract_values(contract_id)))))
         or exists (select 1 from public.contractors c
                     where c.id = contractor_id
                       and c.profile_id = auth.uid()));

drop policy if exists visibility_contractor_assignments_update
  on public.contractor_assignments;
create policy visibility_contractor_assignments_update
  on public.contractor_assignments
  for update to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and ((contract_id is null and created_by = auth.uid())
                           or public.can_access_contract_values(contract_id))))))
  with check (public.is_platform_admin()
         or (org_id = public.current_org_id()
             and (public.is_org_admin()
                  or (public.current_role_name() = 'manager'
                      and ((contract_id is null and created_by = auth.uid())
                           or public.can_access_contract_values(contract_id))))));

-- ============================================================================
-- 10. Service requests: employee/contractor never see budget/form dollars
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
         or (coalesce(public.current_role_name(), 'client')
               not in ('member', 'vendor', 'manager', 'auditor')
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
         or (coalesce(public.current_role_name(), 'client')
               not in ('member', 'vendor', 'manager', 'auditor')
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
         or (coalesce(public.current_role_name(), 'client')
               not in ('member', 'vendor', 'manager', 'auditor')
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
   or r.submitted_by = auth.uid()
   or r.user_id = auth.uid()
   or r.client_id = auth.uid();

revoke all on public.service_requests_visible from public, anon;
grant select, insert, update, delete
  on public.service_requests_visible to authenticated, service_role;

-- Verify (read-only, ivibez-test after running):
--   select column_name from information_schema.columns
--    where table_schema='public' and table_name='contracts_visible'
--      and column_name='agreed_payout_amount';  -- 1 row
--   -- As contractor JWT on own contract:
--   --   select final_amount, contractor_cost_amount,
--   --          original_budget_amount, agreed_payout_amount
--   --     from contracts_visible;  -- NULL, NULL, NULL, own payout
--   --   select count(*) from contracts;  -- 0
--   --   select count(*) from client_quotes;  -- 0
--   --   select count(*) from contract_profitability;  -- 0
--   -- As employee (member) JWT assigned to a contract:
--   --   select final_amount, agreed_payout_amount
--   --     from contracts_visible;  -- NULL, NULL
--   -- As assigned manager JWT: all amounts present on own contract,
--   --   contract absent entirely for unassigned contracts.
--   -- As client JWT: final_amount NULL, agreed_payout_amount NULL;
--   --   own quote/invoice amounts still visible in their portals.
-- End of 0034_amount_visibility.sql
