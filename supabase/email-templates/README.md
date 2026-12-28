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
