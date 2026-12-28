# Security Audit — ivibez-portal (Next.js 16 + Supabase)

Date: 2026-12-27. Scope owned/changed: `app/api/**`, `lib/**`, `next.config.ts`,
`.env.example`, `supabase/migrations/*.sql`, this file. NOT touched:
`app/page.tsx`, `app/layout.tsx`, public/protected pages, `proxy.ts`,
`.gitignore`, `types/database.ts`. No secret values were read or printed; no
`.env*` file exists in the repo copy audited (presence: none), so env
configuration in production is **unknown** — see Unknowns.

Verification: `npx tsc --noEmit` — no errors in `app/api/**`, `lib/**`, or
`next.config.ts` after fixes; 3 pre-existing errors remain in
`app/(protected)/settings/organizations/new/NewOrganizationClient.tsx`
(outside scope). No runtime/DB testing was possible (no env, no Supabase).

---

## Critical / high findings — FIXED in code

1. **`POST /api/seller-lead` mass assignment (service role).** The whole body
   was spread into `seller_leads` insert, so a caller could set `id`,
   `lead_score`, `suggested_offer`, `property_api_payload`, etc. Also captcha
   failure returned HTTP 200 and a missing score passed. Now: explicit
   text/number allowlist, email validation, proper status codes, rate limit
   (10/min/IP), shared captcha verifier.
2. **`POST /api/invitations/accept` ignored auth.** Callers send a Bearer
   token + captcha; the route checked neither — anyone with the link could
   burn the invite, and accepting never attached the user to the org. Now:
   rate limit, Bearer auth required, captcha verified when sent, signed-in
   email must match invited email, profile gets `org_id` + invited role
   (allowlisted), token cleared single-use, audit log. Also accepts both
   `{token}` and `{inviteToken}` (the two callers disagreed; `/accept` was
   broken).
3. **`POST /api/membership-request/notify` unauthenticated email relay.**
   Anyone could POST any `org_id`/`user_id` and email that org's owner, with
   the requester's profile name interpolated unescaped into HTML. Now: auth
   (Bearer, cookie-session fallback), `user_id` must be the caller, a pending
   `membership_requests` row must exist, HTML escaped, rate-limited.
   ⚠️ Existing callers send no `Authorization` header; if the cookie session
   isn't present the notification will 401 — add the header in
   `app/(protected)/dashboard/onboarding/page.tsx` and
   `app/components/OrganizationOnboarding.tsx` (outside this scope).
4. **Invite role privilege escalation.** `invitations/create` stored `role`
   verbatim — a manager could invite an `owner`. Now allowlisted
   (`admin|manager|member|client|auditor|viewer|vendor`, never `owner`), and
   only an owner/platform admin may grant `admin`. `expires_at` is now set
   (+7 days; the email promised it but it was never written) and extended on
   resend.
5. **Manager could remove owners.** `members/remove` blocked admins from
   removing owner/admin but not managers; also org-less profiles were
   removable by any org's manager. Hierarchy + same-org now enforced, update
   org-scoped.
6. **Report download open to any org member.** `reports/[id]/download` had
   `requiredRoles: []` — client/vendor/viewer could download the full locked
   snapshot (all contracts). Now `owner|admin|manager|auditor`, matching
   download-pdf. CSV formula-injection guard added.
7. **Owner excluded from own reports.** compliance-report / approve /
   download-pdf listed `admin|manager(|auditor)` but not `owner`. Added.
8. **Cross-org contract edit.** `contracts/[id]` PUT skipped the org check
   when `contracts.org_id` was null and didn't scope the update. Now strict
   org match (platform-admin excepted) + org-scoped update; status allowlist
   (`lib/contracts/status-flow.ts`); `client_id` UUID; amount validation;
   audit log added.
9. **Unauthenticated paid-API endpoints.** `evaluate-property` (Google Maps
   server key) and `property-lookup` (RentCast key, CORS `*`) had no auth and
   no rate limit. Kept public (no internal caller found; likely public
   real-estate funnel — **confirm**, see Unknowns) but rate-limited
   10/min/IP, input enums/bounds/lengths validated, CORS restricted to the
   forms allowlist, upstream error body no longer logged.
10. **Error-message leakage everywhere.** DB/auth `error.message` was returned
    to clients in ~15 routes, and `secureRoute` returned any thrown
    `e.message` as 500. Now generic messages; details go to server logs.
    User-facing validation uses the new `RouteError` (message + status) from
    `lib/security/secure-route.ts`.
11. **PostgREST filter injection in `audit/list`.** `actor` was interpolated
    into an `.or()` string; `action`/`entity_type` ilike wildcards unescaped.
    Now UUID/email-validated `eq` filters + escaped ilike.
12. **Invitation preview leaked revoked invites + logged tokens.** Revoked
    invitations previewed as valid; the token was `console.warn`-ed. Fixed;
    rate-limited.
13. **Signup enumeration + no password policy.** "Account already exists"
    confirmed registered emails; any password length accepted. Now generic
    failure message, valid email, password 10–200 chars, rate limit 5/min/IP,
    field caps. (Still `email_confirm: true` — see Remaining.)
14. **Forms submit hardening.** Public + service role + sends email to a
    caller-supplied address. Added rate limit, email validation, length caps
    on every field, HTML-escaping of `submissionId` in outbound mail, generic
    DB errors. Captcha + honeypot were already present.
15. **File uploads.** Contract create/update accepted any file type/size with
    `file.name` interpolated into the storage path (traversal/odd chars). Now
    extension allowlist (pdf/images/office/txt/csv), 10 MB/file, 10 files,
    sanitized names. ⚠️ If other document types are uploaded in practice,
    extend `ALLOWED_UPLOAD_EXT` in `lib/security/validate.ts`.
16. **`me/permissions` + `providers` queries ran unauthenticated.** The Bearer
    token was validated via `getUser(token)` but profile/admin queries used a
    cookie/anon client without the JWT. Now user-scoped client + rate limit.
    (`providers` is a byte-for-byte duplicate of `me/permissions` — delete one
    once callers are confirmed; none found in-repo for `providers`.)
17. **Rate limiter was a single point of failure.** `Redis.fromEnv()` ran at
    import time and throws if `UPSTASH_REDIS_REST_URL/TOKEN` are unset,
    taking down every `secureRoute` route. Now lazy: Upstash if configured,
    per-instance in-memory fallback otherwise, fail-open with a log line on
    limiter errors. `secureRoute` also rate-limits *before* captcha/auth and
    caps request bodies (1 MB JSON / 25 MB multipart by `Content-Length`).
18. **Service-role client guard.** `lib/supabase/service.ts` now throws in the
    browser, disables session persistence, and accepts `SUPABASE_URL` or
    `NEXT_PUBLIC_SUPABASE_URL`. All routes that inlined
    `SUPABASE_SERVICE_ROLE_KEY` now go through it (only remaining reference
    is inside that file).
19. **Audit logging gaps.** `logAudit` ignored insert errors and could throw
    after the main action succeeded; now best-effort, logs failures, redacts
    token/password/secret-shaped metadata keys. Audit rows added for
    contract create/update and compliance-report creation (previously none).
20. **Security headers** added in `next.config.ts`: nosniff, SAMEORIGIN
    framing, referrer policy, permissions policy, HSTS, `poweredByHeader`
    off. No CSP yet (see Remaining).
21. **Misc:** `invitations/revoke` hard-DELETEd the row (destroying audit
    trail) → soft-revoke, org-scoped. Resend email had a broken anchor.
    `org/create` silently moved the caller out of their current org → 409 if
    already in an org. Contract-number uniqueness check was global (cross-org
    existence leak) → org-scoped. `source_request_id` now verified same-org.
    `lib/permissions/roles.ts` crashed on unknown roles (`officer`,
    `super_admin`) → null/[] guards. `safe-logger` now recursive + redacts
    JWT-shaped strings. `lib/security/route-guard.ts` is a misnamed duplicate
    reCAPTCHA verifier (nothing imports it) — marked deprecated, not deleted.

## Per-route auth table (after fixes)

`secureRoute` = Bearer JWT verified server-side, profile loaded, org/role
checked, user-scoped (RLS) Supabase client, rate limit 20/min/IP/route,
captcha only where noted. Platform admins (see Unknowns) bypass org/role.

| Route | Auth | Roles / gate | Captcha | Rate limit | Service role | Audit |
|---|---|---|---|---|---|---|
| GET/POST audit/list | secureRoute | platform admin only | – | 20/min | no | – (read) |
| POST compliance-report | secureRoute | owner/admin/manager/auditor, org | – | 20/min | no | ✅ added |
| PUT contracts/[id] | secureRoute | admin/owner (+super_admin*), org-scoped | ✅ | 20/min | no | ✅ added |
| POST contracts/award | secureRoute | admin/owner (+super_admin*), org-scoped | – | 20/min | no | ✅ |
| POST contracts/create | secureRoute | admin/owner (+super_admin*), org | ✅ | 20/min | no | ✅ added |
| POST evaluate-property | **public** | – | – | 10/min | no (Google key) | – |
| POST forms/submit | **public** | honeypot + CORS allowlist | ✅ | 10/min | **yes** (insert only) | – |
| POST invitations/[id]/resend | secureRoute | owner/admin/manager, org-scoped | – | 20/min | no | ✅ |
| POST invitations/[id]/revoke | secureRoute | owner/admin/manager, org-scoped | – | 20/min | no | ✅ |
| POST invitations/accept | Bearer + email match | invite token (single-use) | if sent | 10/min | **yes** | ✅ added |
| POST invitations/create | secureRoute | owner/admin/manager (manual) or platform | ✅ | 20/min | no | ✅ |
| POST invitations/preview | **public** | invite token | ✅ | 10/min | **yes** (read invite/org name) | – |
| POST invitations/revoke | secureRoute | owner/admin/manager (manual) or platform | ✅ | 20/min | no | ✅ |
| GET me/permissions | Bearer | self only | – | 60/min | no | – |
| POST members/remove | secureRoute | owner/admin/manager + hierarchy | – | 20/min | no | ✅ |
| POST membership-request/notify | Bearer or cookie | self + pending request exists | – | 10/min | no | – |
| POST org/create | secureRoute | any signed-in, not already in org | ✅ | 20/min | no | ✅ |
| POST property-lookup | **public** | CORS allowlist | – | 10/min | no (RentCast key) | – |
| GET providers | Bearer | self only (duplicate of me/permissions) | – | 60/min | no | – |
| POST reports/[id]/approve | secureRoute | owner/admin/manager, org-scoped | – | 20/min | no | ✅ |
| POST reports/[id]/download-pdf | secureRoute | owner/admin/manager/auditor, org-scoped | – | 20/min | no | ✅ |
| GET reports/[id]/download | secureRoute | owner/admin/manager/auditor, org-scoped | – | 20/min | no | ✅ |
| POST requests/submit | secureRoute | owner/admin/manager, org | ✅ | 20/min | no | ✅ |
| POST seller-lead | **public** | – | ✅ | 10/min | **yes** (allowlisted insert) | – |
| POST service_requests/submit | secureRoute | viewer/officer/admin/owner*, org | ✅ | 20/min | no | ✅ |
| POST signup | **public** | – | ✅ | 5/min | **yes** (auth admin create) | ✅ |

\* `super_admin` and `officer` are not in `lib/permissions/roles.ts` (`Role`
type) — whether any profile actually has these roles is unknown.

## RLS migration

`supabase/migrations/0001_full_schema.sql` — enables RLS on all 29 tables in
`types/database.ts`, 110 `hardening_*` policies (drop-if-exists → idempotent
re-run), helper functions (`current_org_id`, `current_role_name`,
`is_platform_admin` honouring all three admin tables, `is_org_manager`), and
a trigger preventing profile self-promotion (`role`/`org_id` escalation via
direct PostgREST). Public-form/lead tables get no anon/authenticated access
(service-role inserts only); invitations are manager-only (token secrecy);
payments are manager+vendor only; audit logs append-only.

**Read the header warnings in the file before running**: review first, test
project first, service role bypasses RLS, and pre-existing permissive
policies with other names will OR with these and can defeat them — inventory
`pg_policies` and remove broad ones. Storage bucket policies
(`storage.objects`, e.g. the `contracts` bucket) are **not** covered.

## Remaining / not fixed (needs a decision or out-of-scope change)

- **CSP**: not added — needs an allowlist (Supabase, reCAPTCHA, Google Maps,
  Turnstile) tested report-only first, or it will break pages.
- **`typescript.ignoreBuildErrors: true`** kept (only 3 errors, all in one
  protected page) — fix those and remove the flag so auth-code type errors
  can't ship.
- **Signup `email_confirm: true`** — accounts are usable without proving
  email ownership; combined with invite-accept email matching, consider
  requiring confirmation. Product decision.
- **Invitation tokens stored plaintext** in `invitations.token`. Hashing
  (store SHA-256, compare hash) needs a migration + touching preview/accept/
  resend together.
- **Three platform-admin tables** (`admin_users` checked by secureRoute,
  `platform_admins` by invitations/me/permissions, `app_admins` by nothing
  found) and role names `super_admin`/`officer` outside the Role type.
  Consolidate to one source of truth; until then the RLS helper honours all.
- **`org/create` sets creator role to `client`**, not `owner` — probably a
  bug (creator can't administer their org), left as-is pending confirmation.
- **Duplicate endpoints**: `requests/submit` (owner/admin/manager) vs
  `service_requests/submit` (viewer/officer/admin/owner — manager/member/
  client excluded); `invitations/revoke` vs `invitations/[id]/revoke`;
  `providers` vs `me/permissions`. Pick one of each; role lists disagree.
- **Client-side direct Supabase access**: protected pages and
  `lib/services/contracts.ts` query/mutate tables (incl. payments approval)
  from the browser with the anon key + user JWT. Their safety is entirely
  RLS — another reason to apply/test the migration. `approveSubmission`
  trusts caller-supplied `userId`/`userEmail` for the activity log.
- **Rate-limit identity**: `x-forwarded-for` first entry — trustworthy only
  behind a proxy that overwrites it (Vercel does). In-memory fallback is
  per-instance; set the Upstash env vars in production.
- **Compliance snapshot capped at 1000 contracts** (was unbounded `select *`);
  `contract_count` may exceed snapshot length for huge orgs.
- **`.env.example` will be git-ignored**: `.gitignore` has `.env*` with no
  exception. Add `!.env.example` (out of scope here) or force-add.
- **Dependencies**: `@supabase/auth-helpers-nextjs` (deprecated) alongside
  `@supabase/ssr`; `react-google-recaptcha-v3` + Turnstile both present.
  Not audited for CVEs (no lockfile audit run).

## Unknowns (could not verify from the repo copy)

- Whether `evaluate-property` / `property-lookup` are meant to be public
  (no in-repo caller; assumed public real-estate funnel, kept public +
  rate-limited rather than adding auth that might break the public site).
- Production env: which of the `.env.example` names are actually set
  (especially Upstash, `SUPABASE_URL` vs `NEXT_PUBLIC_SUPABASE_URL`,
  `REPORT_SIGNATURE_SECRET`). No `.env*` file was present to check.
- Live DB state: existing RLS policies, whether RLS is already enabled,
  storage bucket policies, actual role values in `profiles`, which admin
  table is populated, RPCs (`report_checksum_sha256`,
  `generate_tracking_id`) and their `security definer` status.
- Whether browser pages rely on reading `organizations` / submissions /
  seller_leads as non-platform users (RLS migration assumes: org list yes,
  submissions/leads platform-only).
- `proxy.ts` behaviour (out of scope, not reviewed) — if it does auth
  gating, it is defence-in-depth only; API routes now stand on their own.

---

## Follow-up — 2026-12-28 (back-office pass)

Re-audited `app/api/**`, `lib/**`, `proxy.ts`, protected shell/dashboard.
The 2026-12-27 fixes above were verified present (secureRoute auth+role,
service-role only via `lib/supabase/service.ts` with browser guard,
public routes rate-limited, generic error responses, captcha fail-closed
when secret missing). Additional clear gaps fixed:

1. **`proxy.ts` gate holes.** `/audit`, `/invitations`, `/payments`,
   `/billing`, `/vendor`, `/whoami` were not gated; prefetch requests
   bypassed the gate entirely; org check parsed an unverified
   `sb-access-token` JWT cookie (forgeable, and malformed input crashed
   the proxy). Now: all back-office prefixes gated, no prefetch bypass,
   org membership checked against `profiles` with the verified session
   (platform admins exempt), modern `@supabase/ssr` cookie handling.
2. **Debug logging of Supabase URL/anon key + profile** in
   `dashboard/members` removed (anon key is public, but no reason to
   print config/profile data to every admin's console).
3. **Role nav separation** (`lib/permissions/roles.ts` +
   `ClientShell.tsx`): client/vendor/member/viewer no longer see
   Profiles/Organizations or other admin links; vendor no longer links
   to non-existent `/vendor/deliverables`; admin/manager
   "Membership Requests" pointed at non-existent `/membership-requests`
   (fixed to `/dashboard/membership-requests`); owner nav de-cluttered
   (vendor duplicates removed, routes unchanged); platform admins
   (`admin_users`) now get owner nav even without a profile role.
   Nav hiding is UX only — API/RLS remain the enforcement.
4. **Secrets scan** of the repo (JWT/`sk-`/`re_`/`AIza`/assigned-secret
   patterns, values never printed): no hardcoded keys found. Two hits
   in `app/(public)/signup/SignupClient.tsx` are form-validation
   messages (false positives, outside this scope).
5. `.env.example` created with every `process.env` name in the codebase
   (incl. `GOOGLE_MAPS_SERVER_KEY`, `SUPABASE_URL`,
   `REPORT_SIGNATURE_SECRET`, `NEXT_PUBLIC_APP_URL`,
   `RECAPTCHA_MIN_SCORE`); `.gitignore` already carries `!.env.example`
   (supersedes the 2026-12-27 note). `README.md` rewritten (architecture,
   test/prod separation, deploy, DNS cutover, admin bootstrap, rotation).

Still remaining: everything under "Remaining / not fixed" above (CSP,
`ignoreBuildErrors`, signup `email_confirm`, plaintext invite tokens,
three admin tables, `org/create` creator role, duplicate endpoints,
browser-direct Supabase access relying on RLS, Upstash must be set in
production), plus: base DB schema is not in the repo (only
`0001_full_schema.sql`) — commit it as `0000_*` before relying on
fresh-project setup; `lib/services/contracts.ts` still logs payment
creation to the browser console and trusts caller-supplied identity for
activity logs.
