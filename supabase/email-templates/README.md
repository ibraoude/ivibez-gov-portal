# iVIbeZ Supabase Auth email templates

Paste each file into Supabase Dashboard → Authentication → Email Templates,
in BOTH ivibez-test and production. Set the subject shown. Security
notifications (password/email/phone changed) only send if their toggle is ON.

Logo loads from https://www.ivibezsolutions.com/logo.png — visible after the
www DNS cutover to Vercel; until then the alt text 'iVIbeZ Solutions LLC'
shows instead. Do not point it at app. (that subdomain is being retired).

- `confirm-signup.html` — Subject: Confirm your iVIbeZ Solutions account
- `reset-password.html` — Subject: Reset your iVIbeZ Solutions password
- `invite-user.html` — Subject: You're invited to iVIbeZ Solutions
- `magic-link.html` — Subject: Your iVIbeZ Solutions sign-in link
- `change-email.html` — Subject: Confirm your new email address — iVIbeZ Solutions
- `reauthentication.html` — Subject: Your iVIbeZ Solutions verification code
- `password-changed.html` — Subject: Your iVIbeZ Solutions password was changed
- `email-changed.html` — Subject: Your iVIbeZ Solutions email address was changed
- `phone-changed.html` — Subject: Your iVIbeZ Solutions phone number was changed

## REQUIRED: URL Configuration (both ivibez-test and production)

Authentication → URL Configuration. If a redirect URL below is missing,
Supabase silently ignores the app's redirect and sends confirm links to
the Site URL (the homepage) — this is exactly how contractor confirm
emails landed on the website. The app now sends a BARE
`/auth/verified` (no query string) because allowlist matching fails on
query strings unless the `?**` wildcard entry exists.

- **Site URL:** `https://www.ivibezsolutions.com`
- **Redirect URLs** (add every line):
  - `https://www.ivibezsolutions.com/auth/verified`
  - `https://www.ivibezsolutions.com/auth/verified?**`
  - `https://www.ivibezsolutions.com/auth/callback`
  - `https://www.ivibezsolutions.com/auth/reset`
  - `https://www.ivibezsolutions.com/login?verified=1`
  - Preview: `https://*-ibrahim-edous-projects.vercel.app/**`
  - Local: `http://localhost:3000/**`

Templates: keep `{{ .ConfirmationURL }}` as the button link in
confirm-signup / invite-user / magic-link / change-email — never
hardcode a site URL. Supabase builds ConfirmationURL from the redirect
the app requested (bare `/auth/verified` for signup/resend), which is
what lands contractor/client/employee confirms on the confirmation
page. After verifying, the page completes any pending invitation by
email and routes: contractor → `/contractor`, client → `/client`,
staff → `/dashboard`.
