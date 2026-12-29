-- 0012_invite_tracking.sql
-- Organization-page Invite People: invitee name + delivery tracking.
-- Status is derived: pending (no accepted/revoked, not expired),
-- accepted (accepted_at), revoked (revoked_at), expired (expires_at past).
-- Every invite/resend email is also recorded in public.email_logs (0011)
-- via lib/email/send.ts sendRenderedEmail (templates team_invite /
-- team_invite_resend, token scrubbed from the stored preview).
-- Idempotent; safe to re-run. Run in ivibez-test first.

alter table public.invitations
  add column if not exists invitee_name text,
  add column if not exists resend_count integer not null default 0,
  add column if not exists last_resent_at timestamptz,
  add column if not exists last_email_status text;

comment on column public.invitations.invitee_name is
  'Optional display name entered by the inviter (Invite People modal).';
comment on column public.invitations.resend_count is
  'How many times the invitation email was re-sent from the app.';
comment on column public.invitations.last_email_status is
  'Last invite email result: sent | failed | not_configured (see email_logs).';

create index if not exists idx_invitations_org_pending
  on public.invitations (org_id, created_at desc)
  where accepted_at is null and revoked_at is null;
