# Supabase schema — run order

## Fresh database (the normal path)

Run **one file only**:

1. `migrations/0001_full_schema.sql` — all-in-one: 29 tables, 352 columns,
   38 foreign keys, 98 indexes, 15 functions, RLS enabled on every table,
   117 policies. Paste it into the Supabase SQL editor of a **fresh/test
   project** (or `supabase db push` with this as the only migration).

That is the whole run order. There is no step 2.

- `reference/rls_hardening_original.sql` is the earlier RLS-only draft, kept
  for reference. **Do not run it** — its policies are already incorporated
  (adapted) into `0001_full_schema.sql`, and running it afterwards would
  overwrite the adaptations.
- `scripts/generate_full_schema.py` regenerates `0001_full_schema.sql` from
  `../types/database.ts`. Re-run it only if the types change, then review
  the diff before applying anything:
  `python3 supabase/scripts/generate_full_schema.py`

## Warnings

- **Fresh/test DB only.** This recreates structure, not data. Migrating
  production data is a separate, separately rehearsed job.
- **Back up first** if the target project holds anything. The script is
  idempotent on a database it built itself (safe to re-run), but
  `create table if not exists` will silently keep a pre-existing table with
  different columns — do not point it at a different existing schema.
- Assumes a Supabase project (`auth` schema, `anon` / `authenticated` /
  `service_role` roles, Postgres 14+). No extensions are required.
- **Service role bypasses RLS.** Routes using `SUPABASE_SERVICE_ROLE_KEY`
  ignore every policy; their safety is the validation in the route code.
- Storage buckets (e.g. `contracts`) need their own `storage.objects`
  policies — not covered here.
- `custom_access_token_hook` is a no-op placeholder so the RPC exists. Do
  not enable it as the project auth hook until its claims are designed.
- Anon INSERT is allowed only on `contact_submissions`, `seller_leads`, and
  (constrained: no user, unapproved, `pending`) `membership_requests`.
  Prefer a rate-limited service-role API route for public forms and drop
  the anon policies if you do. `gov_submissions` /
  `realestate_submissions` have no anon policy and need the service role.

## Verification queries

Run after applying `0001_full_schema.sql`; expected values in comments.

```sql
-- 29 tables, all with RLS on
select count(*) as tables,
       count(*) filter (where rowsecurity) as rls_enabled
from pg_tables where schemaname = 'public';            -- 29 | 29

-- 117 policies
select count(*) as policies
from pg_policies where schemaname = 'public';          -- 117

-- 38 foreign keys (37 from types/database.ts Relationships, de-duplicated,
-- + profiles.id -> auth.users)
select count(*) as foreign_keys
from pg_constraint c
join pg_namespace n on n.oid = c.connamespace
where n.nspname = 'public' and c.contype = 'f';       -- 38

-- 129 indexes total in pg_indexes = 98 created by the migration
-- + 31 backing PK/unique constraints
select count(*) as indexes
from pg_indexes where schemaname = 'public';           -- 129

-- 15 functions, 352 columns
select count(*) as functions
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public';                            -- 15
select count(*) as columns
from information_schema.columns
where table_schema = 'public';                         -- 352

-- Spot-check the anon surface: exactly these 3 anon policies
select tablename, policyname, cmd
from pg_policies
where schemaname = 'public' and 'anon' = any(roles)
order by tablename;
-- contact_submissions / seller_leads / membership_requests, INSERT only

-- Any leftover permissive policy not from this migration?
select tablename, policyname, cmd, qual, with_check
from pg_policies
where schemaname = 'public'
  and policyname not like 'hardening_%'
  and policyname not like 'public_%_insert_anon';
-- expect 0 rows on a fresh project
```

Then log in as each role (owner/admin/manager/member/client/vendor/auditor/
viewer + platform admin) and exercise: dashboard, contracts list/detail,
vendor contracts/payments, reports, invitations, members, onboarding
(org list + membership request), public forms, seller lead.

## First platform admin bootstrap

No users are seeded. After the first admin **signs up through the app**
(so their `auth.users` row exists), run this in the SQL editor, replacing
the placeholder email. It inserts into all three admin tables because
different routes check different ones (`is_platform_admin()` honours all
three); consolidate to one table later and tighten that function.

```sql
-- 1. Profile row (skip if signup already created one)
insert into public.profiles (id, email, role)
select id, email, 'owner' from auth.users
where email = 'you@example.com'
on conflict (id) do update set role = 'owner';

-- 2. Platform-admin tables
insert into public.platform_admins (user_id)
select id from auth.users where email = 'you@example.com'
on conflict (user_id) do nothing;

insert into public.app_admins (user_id)
select id from auth.users where email = 'you@example.com'
on conflict (user_id) do nothing;

-- admin_users has no PK, so guard against duplicates explicitly
insert into public.admin_users (user_id, role)
select id, 'admin' from auth.users u
where u.email = 'you@example.com'
  and not exists (select 1 from public.admin_users a
                  where a.user_id = u.id and a.org_id is null);

-- 3. Verify (expect 1 row from each)
select * from public.platform_admins;
select * from public.app_admins;
select * from public.admin_users;
```

## What was guessed

`types/database.ts` is the only source, so anything it cannot express is a
guess. The full list is in the header of `0001_full_schema.sql`; the short
version: uuid vs text for `*_id` columns (`tracking_id`, public-form
`submission_id`, audit `entity_id`/`record_id` are text), `timestamptz` for
all date-ish columns (some originals may have been `date`), `numeric` for
numbers except `revision_number` / `contract_count` / `bedrooms`, status and
role defaults, extra unique constraints, FK `ON DELETE` actions, no FKs on
user-ish columns that have no Relationship in the types, and reconstructed
`generate_tracking_id` / `report_checksum_sha256` /
`custom_access_token_hook` bodies. Status columns have no check constraints
(vocabularies unknown); only `profiles.role` / `invitations.role` are
checked. No `string[]` columns exist in the types, so no `text[]` columns
were created.

Policy adaptations vs the reference hardening file: anon insert on the
three public-form tables above; clients can read their own reports
(`client_id` / `generated_by`) and file service requests with no org;
vendors read their own payments but can no longer update them; assigned
vendor/submitter/uploader own-row access on contract child tables;
membership requests cannot be inserted pre-approved; platform admins can
insert into the submission/lead tables. `audit_logs` stays append-only for
authenticated users, including platform admins.
