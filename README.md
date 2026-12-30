# iVIbeZ Solutions — Website + Company Portal

Public marketing website and authenticated back-office portal for
iVIbeZ Solutions LLC (government contracting: facility/janitorial,
paper supplies, secure data destruction, professional services).

- **Repo:** GitHub `ibraoude/ivibez-gov-portal` — this project only.
  Never push this code to `iedousoned` or any SONED repository, and
  never mix SONED code, env vars, or Supabase projects into this one.
- **Stack:** Next.js 16 (App Router) + React 19 + Tailwind CSS 4,
  Supabase (Postgres, Auth, RLS, Storage), Vercel hosting,
  Resend (email), Upstash Redis (rate limiting), reCAPTCHA v3,
  Google Maps / RentCast (property tools).

## Architecture

| Area | Where | Notes |
|---|---|---|
| Public site | `app/page.tsx`, `app/(public)/`, `app/components/public/`, service/NAICS pages | Marketing pages, contact/seller forms, capability statement PDF in `public/` |
| Back office | `app/(protected)/` | Dashboard, contracts, requests, awards, reports, payments, members, invitations, vendor area, settings. Shell: `ClientShell.tsx` (role-aware nav) |
| API routes | `app/api/**` | All mutations. Authenticated routes go through `lib/security/secure-route.ts` (Bearer token verified server-side, profile + org + role checks, rate limit, optional reCAPTCHA, user-scoped RLS client). Public routes are rate-limited + captcha/honeypot where applicable |
| Auth gate | `proxy.ts` | Defence-in-depth redirect for back-office prefixes; not a substitute for API/RLS checks |
| Permissions | `lib/permissions/roles.ts` | Roles: owner, admin, manager, member, client, auditor, viewer, vendor. Nav visibility per role; server enforces |
| Supabase clients | `lib/supabase/` | `client.ts` browser (anon), `server.ts`/`user.ts` user-scoped (RLS), `service.ts` **server-only service role** (bypasses RLS — only after route-level auth/validation, queries scoped explicitly) |
| Security helpers | `lib/security/` | Rate limiting, reCAPTCHA verify, validation/upload allowlists, safe logging |
| Database | `supabase/migrations/` | SQL only, run manually per environment (see below) |

Security posture, per-route auth table, and open items: `SECURITY-AUDIT.md`.
Read it before changing auth, RLS, or API routes.

## Local development

```bash
npm install
cp .env.example .env.local   # fill in TEST project values only
npm run dev                  # http://localhost:3000
npm run lint
npx tsc --noEmit
```

`.env.example` lists every variable name the code reads. Never commit
real values; `.env*` is git-ignored except `.env.example`.

## Test vs production Supabase — never mix

Two separate Supabase projects, two separate sets of keys:

| | Supabase project | Vercel environment | Branch |
|---|---|---|---|
| Test | test project | **Preview** | `test` (and feature branches) |
| Production | production project | **Production** | `main` |

Rules:

- Preview deployments must only ever contain **test** Supabase URL/keys
  (and test Resend/Upstash/reCAPTCHA keys where practical). Production
  values go in Production scope only — never "All Environments" for
  `SUPABASE_SERVICE_ROLE_KEY` or other secrets.
- Local `.env.local` uses the **test** project. Never point local dev
  at production data.
- Run every migration on the test project first, verify, then run the
  identical file on production.
- Test emails/invites only to addresses you control.

## Database setup / fresh schema

For a fresh Supabase project, run SQL in this order in the Supabase
SQL editor (or `supabase db push` if the CLI is linked to that project):

1. `supabase/migrations/0001_full_schema.sql` — all-in-one fresh schema:
   29 tables, functions, indexes, RLS enabled + policies. Read its header
   first. Fresh/test DB only; production data migration is separate and
   needs a backup + inventory of existing `pg_policies` first. Storage
   bucket policies are not covered — check separately.
2. Any later migrations in numeric order. See `supabase/README.md`.

Migrations are `.sql` files only, idempotent where practical, and are
never run automatically by the app or by Vercel.

### First admin bootstrap

There is no self-service "make me admin" path (by design):

1. Create the user in Supabase Auth (dashboard → Authentication → Add
   user), or sign up through the app on the test project first.
2. Ensure a `profiles` row exists for that user id.
3. In the SQL editor, grant platform admin, e.g.
   `insert into admin_users (user_id) values ('<auth-user-uuid>');`
   (confirm the exact admin table in use — see `SECURITY-AUDIT.md`,
   three admin tables exist historically; `admin_users` is what
   `secureRoute` and the shell check).
4. Set the profile `role` to `owner` and attach the correct `org_id`
   if the admin also belongs to an organization.
5. Sign in and verify: dashboard loads, owner nav shows, an invite can
   be sent and accepted by a second test account.

## Deployment (Vercel)

1. Push to `ibraoude/ivibez-gov-portal` on the `test` branch.
2. Vercel builds a **Preview** deployment with test env vars. Verify:
   public pages, login, dashboard by role, invite create/accept,
   a public form submission, and that Preview is hitting the test
   Supabase project (check data lands there, not production).
3. Merge `test` → `main`. Vercel deploys **Production** with production
   env vars.
4. Smoke-test production the same way before announcing anything.

Env var changes in Vercel require a redeploy to take effect.

## DNS cutover (Squarespace → Vercel)

- The Squarespace site stays live and untouched until the Vercel
  production deployment is verified end-to-end (pages, forms, login,
  email sending). Do not cancel Squarespace before cutover + a
  verification window.
- At cutover, change **only** the website records Vercel specifies
  (apex `A` and `www` `CNAME`, exact values from the Vercel domain
  screen — do not guess them).
- **Preserve all Microsoft 365 email records exactly as they are:**
  `MX`, SPF (`TXT`), DKIM (`CNAME`s), and DMARC (`TXT`). Deleting or
  altering these breaks company email. Also keep any verification
  `TXT` records (Google, Microsoft, Resend DKIM/SPF for sending
  subdomains).
- Lower TTLs a day ahead if possible; after cutover verify the site,
  `www` redirect, HTTPS certificate, and that email still sends/receives.

## Secrets & key rotation

- No secrets in the repo, in chat, or in screenshots. Values live only
  in Vercel env settings, Supabase/Google/Resend/Upstash dashboards,
  and local `.env.local`.
- `NEXT_PUBLIC_*` values are public by design (anon key, Maps browser
  key, reCAPTCHA site key) — protect them with RLS and referrer/API
  restrictions, not secrecy.
- If a server secret (`SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`,
  `RECAPTCHA_SECRET_KEY`, `RENTCAST_API_KEY`, `GOOGLE_MAPS_SERVER_KEY`,
  `REPORT_SIGNATURE_SECRET`, Upstash token) is ever exposed: rotate it
  in the provider dashboard first, update Vercel (Preview and/or
  Production as applicable), redeploy, then verify the old value no
  longer works. Rotating the Supabase service-role key does not affect
  user sessions; rotating `REPORT_SIGNATURE_SECRET` invalidates
  previously signed report links.
- Rotate on a schedule and whenever someone with access leaves.

## Contractor team invites (0036)

A contractor company's principal login (role `vendor`, linked via
`contractors.profile_id`) can invite team members into **its own
company only** from Contractor Portal → My Team (`/vendor/team`,
API `/api/contractor-team`). There is no per-contractor organization:
`organizations` is the iVIbeZ org, so a team invite is an
`invitations` row with `contractor_id` set, `org_id` = the
contractor's org, profile role forced to `vendor`, and scoped
`contractor_team_role` (`team_member` | `team_lead` — a label only;
only the principal manages invites). Accepting creates a
`contractor_team_members` row, **not** a new contractor company, and
lands on `/vendor/team`. Server API + the 0036 guard trigger enforce
principal-only, own-company-only, and the role allowlist; invite
emails are recorded in the Email Log. Run
`supabase/migrations/0036_contractor_team_invites.sql` in ivibez-test
first (parent may renumber/merge; do not edit 0035 for this).
