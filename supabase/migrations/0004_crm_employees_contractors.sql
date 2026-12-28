-- ============================================================================
-- 0004_crm_employees_contractors.sql
-- iVIbeZ CRM + Employees + Contractors + Dashboard Inbox (SONED ONE patterns,
-- personalized for iVIbeZ). Idempotent: safe to re-run. Also appended to
-- 0001_full_schema.sql so production can run ONE file.
--
-- Run order: 0001 (full) alone, OR 0004 alone on a DB that already has
-- 0001+0002+0003. Depends on helpers from 0001: current_org_id(),
-- current_role_name(), is_org_manager() (owner/admin/manager),
-- is_platform_admin(), set_updated_at().
--
-- Pay-rate privacy: pay rates live in employee_pay, NOT on employees.
-- RLS is row-level and cannot hide a column, so the separate table is the
-- enforcement: only owner/admin (org) or platform admin can read/write it.
-- Managers and employees cannot see any pay rate, including their own.
-- ============================================================================

create or replace function public.is_org_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.current_role_name() in ('owner','admin'), false)
$$;
revoke all on function public.is_org_admin() from public;
grant execute on function public.is_org_admin() to authenticated, service_role;

-- ============================== CRM =========================================

create table if not exists public.crm_contacts (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete cascade,
  kind text not null default 'lead' check (kind in ('lead','client','contact')),
  name text not null,
  company text,
  email text,
  phone text,
  source text default 'manual',          -- website, referral, outreach, manual, ...
  status text not null default 'new'
    check (status in ('new','contacted','qualified','proposal','negotiation',
                      'won','lost','active','inactive')),
  service_interest text,
  estimated_value numeric(12,2),
  owner_id uuid,                          -- profiles.id of assignee
  next_follow_up date,
  last_contact_at timestamptz,
  converted_at timestamptz,               -- set when lead -> client
  created_by uuid,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create table if not exists public.crm_notes (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete cascade,
  contact_id uuid not null references public.crm_contacts(id) on delete cascade,
  author_id uuid,
  body text not null,
  created_at timestamptz default now()
);

create table if not exists public.crm_tasks (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete cascade,
  contact_id uuid references public.crm_contacts(id) on delete cascade,
  title text not null,
  due_date date,
  priority text default 'normal' check (priority in ('low','normal','high')),
  status text not null default 'open' check (status in ('open','done')),
  assigned_to uuid,
  created_by uuid,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- ============================ Employees =====================================

create table if not exists public.employees (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete cascade,
  profile_id uuid unique,                 -- auth user, if they have a login
  full_name text not null,
  email text,
  phone text,
  job_title text,
  role text default 'employee',           -- employee, lead, manager, admin
  employment_type text not null default '1099'
    check (employment_type in ('1099','W2')),
  status text not null default 'active' check (status in ('active','inactive')),
  start_date date,
  notes text,                             -- internal, managers only via RLS
  created_by uuid,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- Admin-only pay rates (see header). One row per employee.
create table if not exists public.employee_pay (
  employee_id uuid not null primary key
    references public.employees(id) on delete cascade,
  org_id uuid references public.organizations(id) on delete cascade,
  pay_rate numeric(12,2),
  pay_type text default 'hourly' check (pay_type in ('hourly','salary','per_job')),
  updated_by uuid,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create table if not exists public.timesheets (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete cascade,
  employee_id uuid references public.employees(id) on delete cascade,
  profile_id uuid,                        -- submitter auth user
  work_date date not null,
  hours numeric(6,2) not null check (hours >= 0 and hours <= 24),
  description text,
  status text not null default 'draft'
    check (status in ('draft','submitted','approved','rejected','paid')),
  submitted_at timestamptz,
  approved_by uuid,
  approved_at timestamptz,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create table if not exists public.employee_payments (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete cascade,
  employee_id uuid not null references public.employees(id) on delete cascade,
  period_start date,
  period_end date,
  hours numeric(8,2),
  gross_amount numeric(12,2),
  status text not null default 'pending' check (status in ('pending','paid')),
  method text,
  paid_at timestamptz,
  created_by uuid,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- ============================ Contractors ===================================

create table if not exists public.contractors (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete cascade,
  profile_id uuid unique,                 -- auth user, if they have a login
  company_name text not null,
  contact_name text,
  email text,
  phone text,
  trade text,                             -- services / specialties
  status text not null default 'onboarding'
    check (status in ('onboarding','active','inactive','suspended')),
  w9_on_file boolean default false,
  agreement_signed boolean default false,
  insurance_expiry date,
  license_expiry date,
  payout_method text,
  notes text,
  created_by uuid,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create table if not exists public.contractor_documents (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete cascade,
  contractor_id uuid not null references public.contractors(id) on delete cascade,
  doc_type text default 'other',          -- insurance, license, w9, agreement, cert, other
  title text not null,
  expiry_date date,
  file_url text,                          -- link; storage upload can come later
  status text default 'received' check (status in ('requested','received','expired','rejected')),
  created_by uuid,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create table if not exists public.contractor_assignments (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete cascade,
  contractor_id uuid not null references public.contractors(id) on delete cascade,
  crm_contact_id uuid references public.crm_contacts(id) on delete set null,
  title text not null,
  client_name text,
  location text,
  start_date date,
  end_date date,
  amount numeric(12,2),
  status text not null default 'assigned'
    check (status in ('assigned','in_progress','completed','cancelled')),
  payout_status text not null default 'unpaid'
    check (payout_status in ('unpaid','pending','paid')),
  payout_amount numeric(12,2),
  paid_at timestamptz,
  notes text,
  created_by uuid,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- ============================== Inbox =======================================
-- Public contact form lands here (dashboard /inbox). No mailto.
-- email_*_status: queued = saved, email not sent yet (Resend unset/failed
-- retry), sent, failed, not_configured.

create table if not exists public.inbox_messages (
  id uuid default gen_random_uuid() not null primary key,
  org_id uuid references public.organizations(id) on delete set null,
  name text not null,
  company text,
  email text not null,
  phone text,
  service text,
  subject text,
  message text not null,
  source_page text,
  status text not null default 'unread'
    check (status in ('unread','read','replied','archived')),
  email_notification_status text default 'queued'
    check (email_notification_status in ('queued','sent','failed','not_configured')),
  client_confirmation_status text default 'queued'
    check (client_confirmation_status in ('queued','sent','failed','not_configured')),
  crm_contact_id uuid references public.crm_contacts(id) on delete set null,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- ============================ Indexes =======================================

create index if not exists idx_crm_contacts_org on public.crm_contacts(org_id, kind, status);
create index if not exists idx_crm_contacts_email on public.crm_contacts(email);
create index if not exists idx_crm_notes_contact on public.crm_notes(contact_id, created_at desc);
create index if not exists idx_crm_tasks_org on public.crm_tasks(org_id, status, due_date);
create index if not exists idx_employees_org on public.employees(org_id, status);
create index if not exists idx_timesheets_emp on public.timesheets(employee_id, work_date desc);
create index if not exists idx_timesheets_org on public.timesheets(org_id, status);
create index if not exists idx_employee_payments_emp on public.employee_payments(employee_id, created_at desc);
create index if not exists idx_contractors_org on public.contractors(org_id, status);
create index if not exists idx_contractor_docs on public.contractor_documents(contractor_id, expiry_date);
create index if not exists idx_contractor_assignments on public.contractor_assignments(contractor_id, status, payout_status);
create index if not exists idx_inbox_status on public.inbox_messages(status, created_at desc);

-- updated_at triggers
do $$
declare t text;
begin
  foreach t in array array['crm_contacts','crm_tasks','employees','employee_pay',
    'timesheets','employee_payments','contractors','contractor_documents',
    'contractor_assignments','inbox_messages']
  loop
    execute format('drop trigger if exists trg_%s_updated_at on public.%I', t, t);
    execute format('create trigger trg_%s_updated_at before update on public.%I
                    for each row execute function public.set_updated_at()', t, t);
  end loop;
end $$;

-- ============================== RLS =========================================

alter table public.crm_contacts enable row level security;
alter table public.crm_notes enable row level security;
alter table public.crm_tasks enable row level security;
alter table public.employees enable row level security;
alter table public.employee_pay enable row level security;
alter table public.timesheets enable row level security;
alter table public.employee_payments enable row level security;
alter table public.contractors enable row level security;
alter table public.contractor_documents enable row level security;
alter table public.contractor_assignments enable row level security;
alter table public.inbox_messages enable row level security;

grant select, insert, update, delete on
  public.crm_contacts, public.crm_notes, public.crm_tasks,
  public.employees, public.employee_pay, public.timesheets,
  public.employee_payments, public.contractors,
  public.contractor_documents, public.contractor_assignments,
  public.inbox_messages
  to authenticated;
grant all on
  public.crm_contacts, public.crm_notes, public.crm_tasks,
  public.employees, public.employee_pay, public.timesheets,
  public.employee_payments, public.contractors,
  public.contractor_documents, public.contractor_assignments,
  public.inbox_messages
  to service_role;
-- Public contact form inserts via service-role API route; anon insert is a
-- fallback only, constrained to a fresh unread message.
grant insert on public.inbox_messages to anon;

-- CRM: managers full org access; members (employees) read/write org CRM,
-- no delete. Clients/vendors/auditors/viewers: no access.
drop policy if exists crm_contacts_select on public.crm_contacts;
create policy crm_contacts_select on public.crm_contacts for select to authenticated
  using (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.current_role_name() in ('owner','admin','manager','member')));
drop policy if exists crm_contacts_insert on public.crm_contacts;
create policy crm_contacts_insert on public.crm_contacts for insert to authenticated
  with check (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.current_role_name() in ('owner','admin','manager','member')));
drop policy if exists crm_contacts_update on public.crm_contacts;
create policy crm_contacts_update on public.crm_contacts for update to authenticated
  using (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.current_role_name() in ('owner','admin','manager','member')))
  with check (public.is_platform_admin() or org_id = public.current_org_id());
drop policy if exists crm_contacts_delete on public.crm_contacts;
create policy crm_contacts_delete on public.crm_contacts for delete to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_manager()));

drop policy if exists crm_notes_select on public.crm_notes;
create policy crm_notes_select on public.crm_notes for select to authenticated
  using (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.current_role_name() in ('owner','admin','manager','member')));
drop policy if exists crm_notes_insert on public.crm_notes;
create policy crm_notes_insert on public.crm_notes for insert to authenticated
  with check (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.current_role_name() in ('owner','admin','manager','member')));
drop policy if exists crm_notes_delete on public.crm_notes;
create policy crm_notes_delete on public.crm_notes for delete to authenticated
  using (public.is_platform_admin() or author_id = auth.uid() or
    (org_id = public.current_org_id() and public.is_org_manager()));

drop policy if exists crm_tasks_select on public.crm_tasks;
create policy crm_tasks_select on public.crm_tasks for select to authenticated
  using (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.current_role_name() in ('owner','admin','manager','member')));
drop policy if exists crm_tasks_insert on public.crm_tasks;
create policy crm_tasks_insert on public.crm_tasks for insert to authenticated
  with check (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.current_role_name() in ('owner','admin','manager','member')));
drop policy if exists crm_tasks_update on public.crm_tasks;
create policy crm_tasks_update on public.crm_tasks for update to authenticated
  using (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.current_role_name() in ('owner','admin','manager','member')))
  with check (public.is_platform_admin() or org_id = public.current_org_id());
drop policy if exists crm_tasks_delete on public.crm_tasks;
create policy crm_tasks_delete on public.crm_tasks for delete to authenticated
  using (public.is_platform_admin() or (org_id = public.current_org_id() and public.is_org_manager()));

-- Employees: managers see roster; only owner/admin create/edit/delete.
-- An employee with a login sees only their own row.
drop policy if exists employees_select on public.employees;
create policy employees_select on public.employees for select to authenticated
  using (public.is_platform_admin() or profile_id = auth.uid() or
    (org_id = public.current_org_id() and public.is_org_manager()));
drop policy if exists employees_insert on public.employees;
create policy employees_insert on public.employees for insert to authenticated
  with check (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.is_org_admin()));
drop policy if exists employees_update on public.employees;
create policy employees_update on public.employees for update to authenticated
  using (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.is_org_admin()))
  with check (public.is_platform_admin() or org_id = public.current_org_id());
drop policy if exists employees_delete on public.employees;
create policy employees_delete on public.employees for delete to authenticated
  using (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.is_org_admin()));

-- Pay rates: owner/admin ONLY. No manager, no employee self-read.
drop policy if exists employee_pay_select on public.employee_pay;
create policy employee_pay_select on public.employee_pay for select to authenticated
  using (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.is_org_admin()));
drop policy if exists employee_pay_insert on public.employee_pay;
create policy employee_pay_insert on public.employee_pay for insert to authenticated
  with check (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.is_org_admin()));
drop policy if exists employee_pay_update on public.employee_pay;
create policy employee_pay_update on public.employee_pay for update to authenticated
  using (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.is_org_admin()))
  with check (public.is_platform_admin() or org_id = public.current_org_id());
drop policy if exists employee_pay_delete on public.employee_pay;
create policy employee_pay_delete on public.employee_pay for delete to authenticated
  using (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.is_org_admin()));

-- Timesheets: employee own rows (draft/submitted editable by owner of row
-- until approved); managers approve/reject; admin delete.
drop policy if exists timesheets_select on public.timesheets;
create policy timesheets_select on public.timesheets for select to authenticated
  using (public.is_platform_admin() or profile_id = auth.uid() or
    (org_id = public.current_org_id() and public.is_org_manager()));
drop policy if exists timesheets_insert on public.timesheets;
create policy timesheets_insert on public.timesheets for insert to authenticated
  with check (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.is_org_manager()) or
    (profile_id = auth.uid() and org_id = public.current_org_id()));
drop policy if exists timesheets_update on public.timesheets;
create policy timesheets_update on public.timesheets for update to authenticated
  using (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.is_org_manager()) or
    (profile_id = auth.uid() and status in ('draft','submitted','rejected')))
  with check (public.is_platform_admin() or org_id = public.current_org_id());
drop policy if exists timesheets_delete on public.timesheets;
create policy timesheets_delete on public.timesheets for delete to authenticated
  using (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.is_org_admin()) or
    (profile_id = auth.uid() and status = 'draft'));

-- Employee payments: owner/admin manage; employee reads own.
drop policy if exists employee_payments_select on public.employee_payments;
create policy employee_payments_select on public.employee_payments for select to authenticated
  using (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.is_org_admin()) or
    exists (select 1 from public.employees e
            where e.id = employee_payments.employee_id and e.profile_id = auth.uid()));
drop policy if exists employee_payments_insert on public.employee_payments;
create policy employee_payments_insert on public.employee_payments for insert to authenticated
  with check (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.is_org_admin()));
drop policy if exists employee_payments_update on public.employee_payments;
create policy employee_payments_update on public.employee_payments for update to authenticated
  using (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.is_org_admin()))
  with check (public.is_platform_admin() or org_id = public.current_org_id());
drop policy if exists employee_payments_delete on public.employee_payments;
create policy employee_payments_delete on public.employee_payments for delete to authenticated
  using (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.is_org_admin()));

-- Contractors: managers manage org roster; contractor with login sees own.
drop policy if exists contractors_select on public.contractors;
create policy contractors_select on public.contractors for select to authenticated
  using (public.is_platform_admin() or profile_id = auth.uid() or
    (org_id = public.current_org_id() and public.is_org_manager()));
drop policy if exists contractors_insert on public.contractors;
create policy contractors_insert on public.contractors for insert to authenticated
  with check (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.is_org_manager()));
drop policy if exists contractors_update on public.contractors;
create policy contractors_update on public.contractors for update to authenticated
  using (public.is_platform_admin() or profile_id = auth.uid() or
    (org_id = public.current_org_id() and public.is_org_manager()))
  with check (public.is_platform_admin() or org_id = public.current_org_id()
    or profile_id = auth.uid());
drop policy if exists contractors_delete on public.contractors;
create policy contractors_delete on public.contractors for delete to authenticated
  using (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.is_org_admin()));

drop policy if exists contractor_documents_select on public.contractor_documents;
create policy contractor_documents_select on public.contractor_documents for select to authenticated
  using (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.is_org_manager()) or
    exists (select 1 from public.contractors c
            where c.id = contractor_documents.contractor_id and c.profile_id = auth.uid()));
drop policy if exists contractor_documents_insert on public.contractor_documents;
create policy contractor_documents_insert on public.contractor_documents for insert to authenticated
  with check (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.is_org_manager()) or
    exists (select 1 from public.contractors c
            where c.id = contractor_documents.contractor_id and c.profile_id = auth.uid()));
drop policy if exists contractor_documents_update on public.contractor_documents;
create policy contractor_documents_update on public.contractor_documents for update to authenticated
  using (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.is_org_manager()))
  with check (public.is_platform_admin() or org_id = public.current_org_id());
drop policy if exists contractor_documents_delete on public.contractor_documents;
create policy contractor_documents_delete on public.contractor_documents for delete to authenticated
  using (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.is_org_manager()));

drop policy if exists contractor_assignments_select on public.contractor_assignments;
create policy contractor_assignments_select on public.contractor_assignments for select to authenticated
  using (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.is_org_manager()) or
    exists (select 1 from public.contractors c
            where c.id = contractor_assignments.contractor_id and c.profile_id = auth.uid()));
drop policy if exists contractor_assignments_insert on public.contractor_assignments;
create policy contractor_assignments_insert on public.contractor_assignments for insert to authenticated
  with check (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.is_org_manager()));
drop policy if exists contractor_assignments_update on public.contractor_assignments;
create policy contractor_assignments_update on public.contractor_assignments for update to authenticated
  using (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.is_org_manager()))
  with check (public.is_platform_admin() or org_id = public.current_org_id());
drop policy if exists contractor_assignments_delete on public.contractor_assignments;
create policy contractor_assignments_delete on public.contractor_assignments for delete to authenticated
  using (public.is_platform_admin() or
    (org_id = public.current_org_id() and public.is_org_admin()));

-- Inbox: managers read/triage; admin delete; anon constrained insert fallback.
drop policy if exists inbox_messages_select on public.inbox_messages;
create policy inbox_messages_select on public.inbox_messages for select to authenticated
  using (public.is_platform_admin() or public.is_org_manager());
drop policy if exists inbox_messages_insert_auth on public.inbox_messages;
create policy inbox_messages_insert_auth on public.inbox_messages for insert to authenticated
  with check (public.is_platform_admin() or public.is_org_manager());
drop policy if exists inbox_messages_insert_anon on public.inbox_messages;
create policy inbox_messages_insert_anon on public.inbox_messages for insert to anon
  with check (status = 'unread' and email_notification_status = 'queued'
    and client_confirmation_status = 'queued' and crm_contact_id is null);
drop policy if exists inbox_messages_update on public.inbox_messages;
create policy inbox_messages_update on public.inbox_messages for update to authenticated
  using (public.is_platform_admin() or public.is_org_manager())
  with check (public.is_platform_admin() or public.is_org_manager());
drop policy if exists inbox_messages_delete on public.inbox_messages;
create policy inbox_messages_delete on public.inbox_messages for delete to authenticated
  using (public.is_platform_admin() or public.is_org_admin());

-- End of 0004_crm_employees_contractors.sql
