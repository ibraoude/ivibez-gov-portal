-- ============================================================================
-- 0017_invoices_stripe.sql
-- Invoicing backend: invoices + invoice_line_items + invoice_payments,
-- hashed signed-link tokens (invoice_public_links), Stripe webhook
-- idempotency (stripe_webhook_events). Idempotent: safe to re-run.
-- Run in ivibez-test first, then production. Also appended to
-- 0001_full_schema.sql (both copies) so a fresh database gets it in one run.
--
-- INSTALL ORDER: run AFTER 0016_visibility_roles.sql (relies on
-- is_platform_admin() / is_org_admin() / current_org_id() /
-- current_role_name() from 0015/0016).
--
-- ROLE MATRIX (profiles.role; platform admin = is_platform_admin()):
--   owner/admin/platform : all invoices in the org, read + write.
--   manager              : ONLY invoices assigned to them
--                          (invoices.assigned_to = auth.uid()), read + write.
--                          A manager insert must assign the invoice to
--                          themselves; they cannot reassign it away.
--   member (employee)    : NONE. No select, no write (dollar values).
--   client               : own invoices only (client_profile_id =
--                          auth.uid() and role = 'client'), SELECT only.
--                          Paying goes through the API (signed link or
--                          authenticated checkout), never a direct write.
--   vendor/auditor/viewer: none.
--   anon                 : no grants at all. The signed public link is
--                          resolved server-side with the service role after
--                          the token hash + expiry check in the API route.
--
-- SIGNED LINKS: the raw token (32 random bytes, hex) exists only in the
-- emailed URL. invoice_public_links stores ONLY its SHA-256 hex digest
-- plus expiry/revocation, and has NO authenticated/anon policies or
-- grants, so even a client reading their own invoice via RLS can never
-- see a token hash. One live link per invoice: sending/reminding rotates
-- the token, which kills the previous link.
--
-- MONEY: integer cents everywhere (no float rounding). Totals are
-- computed server-side by the API from line items; the check constraint
-- below keeps total = subtotal + tax - discount. amount_paid_cents and
-- paid/partially_paid status are maintained by trigger from
-- invoice_payments (status = 'succeeded'), so the webhook, a manual
-- payment insert, and a refund all reconcile the same way.
-- ============================================================================


-- ============================================================================
-- 1. Tables
-- ============================================================================

create sequence if not exists public.invoice_number_seq;

create table if not exists public.invoices (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  invoice_number text,  -- assigned by trigger when null: INV-YYYY-NNNNNN
  status text not null default 'draft'
    check (status in ('draft','sent','viewed','partially_paid','paid',
                      'overdue','void','uncollectible')),
  currency text not null default 'usd' check (currency ~ '^[a-z]{3}$'),

  -- Who it is for. client_profile_id links a portal account (client RLS);
  -- billing_* is the snapshot actually emailed, so invoices also work for
  -- contacts with no account. At least one of the two is required by API.
  client_profile_id uuid references public.profiles(id) on delete set null,
  crm_contact_id uuid references public.crm_contacts(id) on delete set null,
  contract_id uuid references public.contracts(id) on delete set null,
  service_request_id uuid references public.service_requests(id) on delete set null,
  proposal_id uuid references public.proposals(id) on delete set null,
  billing_name text,
  billing_email text,
  billing_address text,

  assigned_to uuid,  -- profiles.id of the manager responsible (manager RLS)
  created_by uuid,

  issue_date date not null default current_date,
  due_date date,
  sent_at timestamptz,
  viewed_at timestamptz,
  paid_at timestamptz,
  voided_at timestamptz,
  last_reminder_at timestamptz,
  reminder_count integer not null default 0 check (reminder_count >= 0),

  subtotal_cents bigint not null default 0 check (subtotal_cents >= 0),
  tax_rate_bps integer not null default 0
    check (tax_rate_bps >= 0 and tax_rate_bps <= 10000),
  tax_cents bigint not null default 0 check (tax_cents >= 0),
  discount_cents bigint not null default 0 check (discount_cents >= 0),
  total_cents bigint not null default 0 check (total_cents >= 0),
  amount_paid_cents bigint not null default 0 check (amount_paid_cents >= 0),
  balance_due_cents bigint generated always as
    (total_cents - amount_paid_cents) stored,

  notes text,  -- client-visible; there is deliberately no internal-notes
               -- column (RLS cannot mask a column from manager/client).
  stripe_customer_id text,
  stripe_checkout_session_id text,
  stripe_payment_intent_id text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz default now() not null,
  updated_at timestamptz default now() not null,

  constraint invoices_total_math check
    (total_cents = subtotal_cents + tax_cents - discount_cents),
  constraint invoices_discount_cap check
    (discount_cents <= subtotal_cents + tax_cents),
  constraint invoices_number_per_org unique (org_id, invoice_number)
);

create table if not exists public.invoice_line_items (
  id uuid default gen_random_uuid() not null primary key,
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  description text not null check (length(trim(description)) > 0),
  quantity numeric(12,3) not null default 1 check (quantity > 0),
  unit_amount_cents bigint not null check (unit_amount_cents >= 0),
  amount_cents bigint not null check (amount_cents >= 0),
  sort_order integer not null default 0,
  created_at timestamptz default now() not null,
  constraint invoice_line_items_amount_math check
    (amount_cents = round(quantity * unit_amount_cents)::bigint)
);

create table if not exists public.invoice_payments (
  id uuid default gen_random_uuid() not null primary key,
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  -- Positive = money in. A refund is its own row with status 'refunded'
  -- and a positive amount; the totals trigger subtracts it.
  amount_cents bigint not null check (amount_cents > 0),
  currency text not null default 'usd' check (currency ~ '^[a-z]{3}$'),
  status text not null default 'pending'
    check (status in ('pending','succeeded','failed','refunded')),
  method text not null default 'stripe'
    check (method in ('stripe','manual','check','ach','wire','cash','other')),
  stripe_checkout_session_id text,
  stripe_payment_intent_id text,
  stripe_charge_id text,
  stripe_event_id text,  -- webhook event that recorded this row (idempotency)
  receipt_url text,
  failure_reason text,
  recorded_by uuid,  -- null for webhook-recorded payments
  paid_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz default now() not null,
  updated_at timestamptz default now() not null
);

-- One live signed link per invoice. Service-role only (see grants below).
create table if not exists public.invoice_public_links (
  invoice_id uuid not null primary key
    references public.invoices(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  token_hash text not null unique,  -- SHA-256 hex of the raw token
  expires_at timestamptz not null,
  revoked_at timestamptz,
  last_used_at timestamptz,
  created_at timestamptz default now() not null,
  updated_at timestamptz default now() not null
);

-- Stripe webhook idempotency: insert-first on the event id; a duplicate
-- delivery conflicts and is acknowledged without re-processing.
create table if not exists public.stripe_webhook_events (
  id text not null primary key,  -- Stripe evt_... id
  type text not null,
  invoice_id uuid references public.invoices(id) on delete set null,
  processed_at timestamptz default now() not null
);

create index if not exists idx_invoices_org_status
  on public.invoices(org_id, status);
create index if not exists idx_invoices_assigned_to
  on public.invoices(assigned_to);
create index if not exists idx_invoices_client_profile
  on public.invoices(client_profile_id);
create index if not exists idx_invoices_due_date
  on public.invoices(due_date) where status in ('sent','viewed','partially_paid','overdue');
create index if not exists idx_invoice_line_items_invoice
  on public.invoice_line_items(invoice_id, sort_order);
create index if not exists idx_invoice_payments_invoice
  on public.invoice_payments(invoice_id, created_at desc);
create unique index if not exists idx_invoice_payments_stripe_event
  on public.invoice_payments(stripe_event_id) where stripe_event_id is not null;
create unique index if not exists idx_invoice_payments_stripe_session
  on public.invoice_payments(stripe_checkout_session_id)
  where stripe_checkout_session_id is not null and status = 'succeeded';


-- ============================================================================
-- 2. Triggers: invoice number, updated_at, payment reconciliation
-- ============================================================================

create or replace function public.assign_invoice_number()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.invoice_number is null or trim(new.invoice_number) = '' then
    new.invoice_number :=
      'INV-' || to_char(coalesce(new.issue_date, current_date), 'YYYY')
      || '-' || lpad(nextval('public.invoice_number_seq')::text, 6, '0');
  end if;
  return new;
end $$;

drop trigger if exists invoices_assign_number on public.invoices;
create trigger invoices_assign_number
  before insert on public.invoices
  for each row execute function public.assign_invoice_number();

create or replace function public.touch_updated_at()
returns trigger language plpgsql set search_path = public as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists invoices_touch on public.invoices;
create trigger invoices_touch
  before update on public.invoices
  for each row execute function public.touch_updated_at();
drop trigger if exists invoice_payments_touch on public.invoice_payments;
create trigger invoice_payments_touch
  before update on public.invoice_payments
  for each row execute function public.touch_updated_at();
drop trigger if exists invoice_public_links_touch on public.invoice_public_links;
create trigger invoice_public_links_touch
  before update on public.invoice_public_links
  for each row execute function public.touch_updated_at();

-- Recompute amount_paid_cents / paid_at / status from payments.
-- Never touches draft/void/uncollectible invoices' status.
create or replace function public.reconcile_invoice_payments()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_invoice_id uuid := coalesce(new.invoice_id, old.invoice_id);
  v_paid bigint;
begin
  select coalesce(sum(case when status = 'succeeded' then amount_cents
                           when status = 'refunded'  then -amount_cents
                           else 0 end), 0)
    into v_paid
    from public.invoice_payments
   where invoice_id = v_invoice_id;
  v_paid := greatest(v_paid, 0);

  update public.invoices i
     set amount_paid_cents = v_paid,
         paid_at = case when v_paid >= i.total_cents and i.total_cents > 0
                        then coalesce(i.paid_at, now()) else null end,
         status = case
           when i.status in ('draft','void','uncollectible') then i.status
           when v_paid >= i.total_cents and i.total_cents > 0 then 'paid'
           when v_paid > 0 then 'partially_paid'
           when i.due_date is not null and i.due_date < current_date
                and i.sent_at is not null then 'overdue'
           when i.sent_at is not null then 'sent'
           else i.status end
   where i.id = v_invoice_id;
  return coalesce(new, old);
end $$;

drop trigger if exists invoice_payments_reconcile on public.invoice_payments;
create trigger invoice_payments_reconcile
  after insert or update or delete on public.invoice_payments
  for each row execute function public.reconcile_invoice_payments();


-- ============================================================================
-- 3. RLS helpers (SECURITY DEFINER, same pattern as 0016 section 2)
-- ============================================================================

-- Read: platform, org owner/admin, manager assigned, client own.
-- Member/vendor/auditor/viewer: false. (Employee = none, by design.)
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
           or (public.current_role_name() = 'client'
               and i.client_profile_id = auth.uid())))
$$;

-- Write: platform, org owner/admin, manager assigned. Client never writes.
create or replace function public.can_manage_invoice(p_invoice_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select p_invoice_id is not null and exists (
    select 1 from public.invoices i
    where i.id = p_invoice_id
      and (public.is_platform_admin()
           or (i.org_id = public.current_org_id() and public.is_org_admin())
           or (i.org_id = public.current_org_id()
               and public.current_role_name() = 'manager'
               and i.assigned_to = auth.uid())))
$$;

revoke all on function public.can_access_invoice(uuid),
  public.can_manage_invoice(uuid) from public;
grant execute on function public.can_access_invoice(uuid),
  public.can_manage_invoice(uuid) to authenticated, service_role;


-- ============================================================================
-- 4. RLS policies + grants
-- ============================================================================

alter table public.invoices enable row level security;
alter table public.invoice_line_items enable row level security;
alter table public.invoice_payments enable row level security;
alter table public.invoice_public_links enable row level security;
alter table public.stripe_webhook_events enable row level security;

-- invoices: admin all / manager assigned / employee none / client own read.
drop policy if exists invoices_select on public.invoices;
create policy invoices_select on public.invoices
  for select to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin())
         or (org_id = public.current_org_id()
             and public.current_role_name() = 'manager'
             and assigned_to = auth.uid())
         or (public.current_role_name() = 'client'
             and client_profile_id = auth.uid()));

drop policy if exists invoices_insert on public.invoices;
create policy invoices_insert on public.invoices
  for insert to authenticated
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin())
              or (org_id = public.current_org_id()
                  and public.current_role_name() = 'manager'
                  and assigned_to = auth.uid()));

drop policy if exists invoices_update on public.invoices;
create policy invoices_update on public.invoices
  for update to authenticated
  using (public.can_manage_invoice(id))
  with check (public.is_platform_admin()
              or (org_id = public.current_org_id() and public.is_org_admin())
              or (org_id = public.current_org_id()
                  and public.current_role_name() = 'manager'
                  and assigned_to = auth.uid()));

-- Delete: platform / org owner-admin only (managers void instead).
drop policy if exists invoices_delete on public.invoices;
create policy invoices_delete on public.invoices
  for delete to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()));

-- Line items + payments follow the parent invoice.
drop policy if exists invoice_line_items_select on public.invoice_line_items;
create policy invoice_line_items_select on public.invoice_line_items
  for select to authenticated
  using (public.can_access_invoice(invoice_id));
drop policy if exists invoice_line_items_insert on public.invoice_line_items;
create policy invoice_line_items_insert on public.invoice_line_items
  for insert to authenticated
  with check (public.can_manage_invoice(invoice_id)
              and org_id = (select i.org_id from public.invoices i
                             where i.id = invoice_id));
drop policy if exists invoice_line_items_update on public.invoice_line_items;
create policy invoice_line_items_update on public.invoice_line_items
  for update to authenticated
  using (public.can_manage_invoice(invoice_id))
  with check (public.can_manage_invoice(invoice_id));
drop policy if exists invoice_line_items_delete on public.invoice_line_items;
create policy invoice_line_items_delete on public.invoice_line_items
  for delete to authenticated
  using (public.can_manage_invoice(invoice_id));

drop policy if exists invoice_payments_select on public.invoice_payments;
create policy invoice_payments_select on public.invoice_payments
  for select to authenticated
  using (public.can_access_invoice(invoice_id));
drop policy if exists invoice_payments_insert on public.invoice_payments;
create policy invoice_payments_insert on public.invoice_payments
  for insert to authenticated
  with check (public.can_manage_invoice(invoice_id)
              and org_id = (select i.org_id from public.invoices i
                             where i.id = invoice_id));
drop policy if exists invoice_payments_update on public.invoice_payments;
create policy invoice_payments_update on public.invoice_payments
  for update to authenticated
  using (public.can_manage_invoice(invoice_id))
  with check (public.can_manage_invoice(invoice_id));
-- Payment rows are financial history: delete is platform/org-admin only.
drop policy if exists invoice_payments_delete on public.invoice_payments;
create policy invoice_payments_delete on public.invoice_payments
  for delete to authenticated
  using (public.is_platform_admin()
         or (org_id = public.current_org_id() and public.is_org_admin()));

-- invoice_public_links + stripe_webhook_events: NO policies for
-- authenticated/anon on purpose. Service role (API routes) only.
revoke all on public.invoices, public.invoice_line_items,
  public.invoice_payments, public.invoice_public_links,
  public.stripe_webhook_events from anon, public;
grant select, insert, update, delete
  on public.invoices, public.invoice_line_items, public.invoice_payments
  to authenticated;
grant all on public.invoices, public.invoice_line_items,
  public.invoice_payments, public.invoice_public_links,
  public.stripe_webhook_events to service_role;
grant usage, select on sequence public.invoice_number_seq
  to authenticated, service_role;

-- ============================================================================
-- Verification (run after, in ivibez-test first):
-- select tablename, policyname, cmd from pg_policies
--  where schemaname = 'public' and tablename like 'invoice%'
--  order by tablename, policyname;
--   -- invoices/line_items/payments: 4 policies each;
--   -- invoice_public_links: NONE (service-role only, intended).
-- Role spot check via app/PostgREST JWTs (SQL editor bypasses RLS):
--   member : select count(*) from public.invoices;              -- 0
--   manager: select count(*) from public.invoices
--             where assigned_to is distinct from auth.uid();    -- 0
--   client : select count(*) from public.invoices
--             where client_profile_id is distinct from auth.uid(); -- 0
-- End of 0017_invoices_stripe.sql
-- ============================================================================
