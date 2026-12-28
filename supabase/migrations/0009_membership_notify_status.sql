-- 0009: membership request email notification status (admin-visible)
alter table public.membership_requests add column if not exists notify_status text;
alter table public.membership_requests add column if not exists notified_at timestamptz;
alter table public.membership_requests add column if not exists notify_recipients text;
