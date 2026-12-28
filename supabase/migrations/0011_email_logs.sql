-- 0011_email_logs.sql
-- Email Log (like SONED email_log): every sendRenderedEmail attempt
-- (lib/email/send.ts) is recorded here via the service-role client —
-- sent, failed, and not_configured (RESEND_API_KEY unset) alike —
-- with the rendered HTML/text bodies so an admin can preview exactly
-- what was sent (System -> Email Log). Secrets are scrubbed from the
-- stored copy in code before insert (invite tokens, passwords, API
-- keys never land here); the email actually sent is untouched.
--
-- Auth emails (confirm signup, password reset, verification resend)
-- are sent directly by Supabase Auth, not by this app, so they do
-- NOT appear here and their bodies cannot be logged. The Email Log
-- page says so; check Supabase Dashboard -> Authentication -> Logs
-- (and Resend) for those.
--
-- Access: platform admins read everything; an organization
-- owner/admin reads only rows for their own organization
-- (organization_id = their profile org). Public-lead emails have
-- organization_id null and are platform-admin only. Inserts are
-- service-role only (the sender); no authenticated insert/update/
-- delete policy exists.
--
-- Idempotent. Run in ivibez-test first, then production. Also
-- appended to the single 0001_full_schema.sql for fresh installs.

create table if not exists public.email_logs (
  id uuid primary key default gen_random_uuid(),
  recipient text not null,
  subject text not null default '',
  template text not null default 'unknown',
  status text not null default 'failed'
    constraint email_logs_status_check
    check (status in ('sent', 'failed', 'not_configured')),
  provider_message_id text,
  error text,
  body_html text,
  body_text text,
  reply_to text,
  sent_by uuid,
  sent_by_email text,
  organization_id uuid
    references public.organizations (id) on delete set null,
  created_at timestamptz not null default now()
);

-- Re-assert every column so a partial/older table converges.
alter table public.email_logs add column if not exists recipient text;
alter table public.email_logs add column if not exists subject text;
alter table public.email_logs add column if not exists template text;
alter table public.email_logs add column if not exists status text;
alter table public.email_logs add column if not exists provider_message_id text;
alter table public.email_logs add column if not exists error text;
alter table public.email_logs add column if not exists body_html text;
alter table public.email_logs add column if not exists body_text text;
alter table public.email_logs add column if not exists reply_to text;
alter table public.email_logs add column if not exists sent_by uuid;
alter table public.email_logs add column if not exists sent_by_email text;
alter table public.email_logs add column if not exists organization_id uuid;
alter table public.email_logs add column if not exists created_at timestamptz default now();

create index if not exists idx_email_logs_created_at
  on public.email_logs (created_at desc);
create index if not exists idx_email_logs_recipient
  on public.email_logs (lower(recipient));
create index if not exists idx_email_logs_status_created
  on public.email_logs (status, created_at desc);
create index if not exists idx_email_logs_template_created
  on public.email_logs (template, created_at desc);
create index if not exists idx_email_logs_organization_created
  on public.email_logs (organization_id, created_at desc);

alter table public.email_logs enable row level security;

-- Read: platform admin (all) or org owner/admin (own org only).
-- current_role_name() / current_org_id() / is_platform_admin() are
-- SECURITY DEFINER helpers from 0001, so this does not recurse.
drop policy if exists email_logs_select_admin on public.email_logs;
create policy email_logs_select_admin on public.email_logs
  for select to authenticated
  using (
    public.is_platform_admin()
    or (
      organization_id is not null
      and organization_id = public.current_org_id()
      and public.current_role_name() in ('owner', 'admin')
    )
  );

-- Insert: service role only. (Supabase service_role also bypasses
-- RLS; this policy documents/enforces intent for any other path.)
drop policy if exists email_logs_insert_service_role on public.email_logs;
create policy email_logs_insert_service_role on public.email_logs
  for insert to service_role
  with check (true);

-- No update/delete policies: the log is append-only for everyone
-- except the service role (which bypasses RLS by design).

-- Verify (read-only; check the output after running):
-- select status, count(*) from public.email_logs group by status;
-- select recipient, template, status, created_at
--   from public.email_logs order by created_at desc limit 5;
