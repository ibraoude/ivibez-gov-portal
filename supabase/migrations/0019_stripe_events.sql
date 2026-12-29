-- 0019_stripe_events.sql — Stripe webhook event log for the admin
-- Stripe status panel (Task B). Migration 0017 already created
-- public.stripe_webhook_events as a bare idempotency claim
-- (id, type, invoice_id, processed_at) with NO authenticated policies.
-- This migration extends that same table in place — it does not create
-- a second events table:
--   livemode     test vs live delivery, straight from the Stripe event
--   status       received -> processed | skipped | failed
--                (a 'failed' row is re-claimable by Stripe's retry;
--                processed/skipped rows ack duplicates without work)
--   received_at  when the delivery arrived (processed_at from 0017 is
--                kept and backfilled from; the webhook stamps both)
--   error        scrubbed failure message for status='failed'
-- Reads: platform admins see every event; org owner/admins see only
-- events tied to an invoice in their org (events with no invoice are
-- platform-only). Writes stay service-role only (the webhook) — there
-- is deliberately no insert/update/delete policy for authenticated.
-- Idempotent: safe to re-run. Run in ivibez-test first, then production.
-- The webhook code tolerates this migration not having run yet (it
-- falls back to the 0017 columns), so code and migration can ship in
-- either order; the status panel just shows less until 0019 runs.

-- Fresh-project safety: if 0017 was skipped this creates the full shape
-- (requires public.invoices, i.e. 0017's tables, for the FK).
create table if not exists public.stripe_webhook_events (
  id text not null primary key,  -- Stripe evt_... id (unique = idempotency)
  type text not null,
  livemode boolean,
  invoice_id uuid references public.invoices(id) on delete set null,
  status text not null default 'received'
    check (status in ('received','processed','skipped','failed')),
  received_at timestamptz default now() not null,
  processed_at timestamptz default now() not null,
  error text
);

alter table public.stripe_webhook_events
  add column if not exists livemode boolean;
alter table public.stripe_webhook_events
  add column if not exists status text not null default 'received';
alter table public.stripe_webhook_events
  add column if not exists received_at timestamptz default now() not null;
alter table public.stripe_webhook_events
  add column if not exists error text;

-- Rows claimed under 0017 were fully handled (the old code deleted the
-- claim on failure), so anything predating this migration counts as
-- processed, received when it was processed.
update public.stripe_webhook_events
set received_at = processed_at
where received_at > processed_at;
update public.stripe_webhook_events
set status = 'processed'
where status = 'received'
  and processed_at < now() - interval '1 minute';

-- Status check constraint (add once; re-runs skip it).
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'stripe_webhook_events_status_check'
      and conrelid = 'public.stripe_webhook_events'::regclass
  ) then
    alter table public.stripe_webhook_events
      add constraint stripe_webhook_events_status_check
      check (status in ('received','processed','skipped','failed'));
  end if;
end $$;

create index if not exists idx_stripe_webhook_events_received
  on public.stripe_webhook_events(received_at desc);
create index if not exists idx_stripe_webhook_events_invoice
  on public.stripe_webhook_events(invoice_id, received_at desc)
  where invoice_id is not null;

alter table public.stripe_webhook_events enable row level security;

-- Read-only for admins; service role (webhook) does all writes.
drop policy if exists stripe_webhook_events_select on public.stripe_webhook_events;
create policy stripe_webhook_events_select on public.stripe_webhook_events
  for select to authenticated
  using (public.is_platform_admin()
         or (public.is_org_admin()
             and invoice_id is not null
             and exists (select 1 from public.invoices i
                         where i.id = invoice_id
                           and i.org_id = public.current_org_id())));

revoke all on public.stripe_webhook_events from anon, public;
grant select on public.stripe_webhook_events to authenticated;
grant all on public.stripe_webhook_events to service_role;

-- ============================================================================
-- Verification (run after, in ivibez-test first):
--   select column_name from information_schema.columns
--    where table_schema = 'public' and table_name = 'stripe_webhook_events'
--    order by ordinal_position;
--     -- id, type, invoice_id, processed_at, livemode, status,
--     -- received_at, error
--   select status, count(*) from public.stripe_webhook_events group by 1;
--   -- As an org admin: only events for own-org invoices are visible.
--   -- As a manager/member/client: select returns 0 rows.
-- End of 0019_stripe_events.sql
-- ============================================================================
