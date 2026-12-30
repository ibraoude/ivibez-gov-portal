
import { NextResponse } from 'next/server';
import { NextRequest } from "next/server";  
import { IdRouteContext } from "@/lib/types/route-context";
import { secureRoute } from '@/lib/security/secure-route';
import { teamInviteEmail } from '@/lib/email/templates';
import { sendRenderedEmail } from '@/lib/email/send';
import { logAudit } from '@/lib/audit/log-audit';
import { isUuid } from '@/lib/security/validate';
import { generateInvitationToken, updateInvitationToken } from '@/lib/invitations/token';
import { emailIsContractor } from '@/lib/contractors/isolation';
import { emailIsClient } from '@/lib/clients/isolation';

export const runtime = 'nodejs';

async function extractId(
  req: NextRequest,
  params?: Promise<{ id?: string }>
) {
  // Await params if provided
  const resolvedParams = params ? await params : undefined;

  if (resolvedParams?.id) return resolvedParams.id;

  try {
    const parts = new URL(req.url)
      .pathname
      .split("/")
      .filter(Boolean);

    const idx = parts.findIndex((p) => p === "invitations");

    if (idx >= 0 && parts[idx + 1]) {
      return parts[idx + 1];
    }
  } catch {}

  return null;
}

export async function POST(req: NextRequest,context: IdRouteContext) {
  return secureRoute(
    req,
    {
      requireCaptcha: false,
      requireOrg: false,
      requiredRoles: ['owner', 'admin'],
      logCaptcha: false,
    },
    async ({ supabase, profile, user }) => {
      const id = await extractId(req, context.params);
      if (!id || !isUuid(id)) return NextResponse.json({ error: 'Missing or invalid id' }, { status: 400 });

      // Load invitation, then authorize: owner/admin of its org, or
      // platform admin (secureRoute already enforced owner/admin role
      // or platform admin; this scopes it to the invitation's org).
      const { data: inv, error } = await supabase
        .from('invitations')
        .select('*')
        .eq('id', id)
        .single();

      if (error || !inv) return NextResponse.json({ error: 'Not found' }, { status: 404 });

      const adminChecks = await Promise.all([
        supabase.from('platform_admins').select('user_id').eq('user_id', user.id).maybeSingle(),
        supabase.from('app_admins').select('user_id').eq('user_id', user.id).maybeSingle(),
        supabase.from('admin_users').select('user_id').eq('user_id', user.id).limit(1).maybeSingle(),
      ]);
      const isPlatformAdmin = adminChecks.some((r) => r.data);
      if (!isPlatformAdmin && profile.org_id !== inv.org_id) {
        return NextResponse.json({ error: 'You can only resend invitations for your own organization' }, { status: 403 });
      }

      // Client/contractor isolation: never resend a client invite to
      // a contractor email, or a vendor invite to a client email
      // (mirrors invitations/create; accept guards are the backstop).
      if (inv.role === 'client' && await emailIsContractor(supabase, inv.email)) {
        return NextResponse.json({ error: 'That email belongs to a contractor login. Client invitations cannot go to contractor accounts.' }, { status: 409 });
      }
      if (inv.role === 'vendor' && await emailIsClient(supabase, inv.email)) {
        return NextResponse.json({ error: 'That email belongs to a client login. Contractor invitations cannot go to client accounts.' }, { status: 409 });
      }

      // Only resend for pending/expired (not accepted/revoked)
      if (inv.accepted_at || inv.revoked_at) {
        return NextResponse.json({ error: 'Invitation not resendable' }, { status: 409 });
      }

      // M7: resend ROTATES the token — a brand-new raw token is
      // generated, only its hash stored (token = null, pre-0015
      // plaintext fallback in the helper), expiry renewed +7 days,
      // and the new link emailed. The previous link stops working
      // immediately, including legacy plaintext ones. The database
      // write happens BEFORE the email so a sent link is always the
      // stored one; if the email then fails, resend again to rotate
      // once more.
      const token = generateInvitationToken();
      const { error: rotateErr } = await updateInvitationToken(
        supabase,
        id,
        { expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString() },
        token
      );
      if (rotateErr) {
        console.error('[invite:resend] token rotation failed:', rotateErr.message);
        return NextResponse.json({ error: 'Could not refresh the invitation link' }, { status: 500 });
      }

      const appUrl = (process.env.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_SITE_URL || 'https://www.ivibezsolutions.com').replace(/\/+$/, '');
      const inviteUrl = `${appUrl}/invite/accept?token=${encodeURIComponent(token)}`;
      const [{ data: org }, { data: inviter }] = await Promise.all([
        supabase.from('organizations').select('name').eq('id', inv.org_id).maybeSingle(),
        supabase.from('profiles').select('full_name, first_name, last_name').eq('id', user.id).maybeSingle(),
      ]);
      // Recorded in Email Log (email_logs, 0011) by sendRenderedEmail.
      let emailStatus = 'failed';
      try {
        emailStatus = await sendRenderedEmail({
          to: inv.email,
          email: teamInviteEmail({
            inviteUrl,
            role: inv.role ?? null,
            kind: inv.role === 'vendor' ? 'contractor' : inv.role === 'client' ? 'client' : 'team',
            expiresDays: 7,
            orgName: org?.name ?? null,
            inviterName:
              inviter?.full_name ||
              [inviter?.first_name, inviter?.last_name].filter(Boolean).join(' ') ||
              null,
            inviteeName: inv.invitee_name ?? null,
          }),
          template: 'team_invite_resend',
          organizationId: inv.org_id,
          sentBy: user.id,
          relatedType: 'invitation',
          relatedId: inv.id,
          // Invite token must never land in email_logs (0011).
          redactValues: [token, inviteUrl, inv.token].filter(Boolean) as string[],
        });
      } catch (e) {
        console.error('[invite:resend] email error', e);
      }

      // Track resend: count, time, delivery result (0012; expiry was
      // already renewed with the token rotation above).
      await supabase.from('invitations')
        .update({
          resend_count: (inv.resend_count ?? 0) + 1,
          last_resent_at: new Date().toISOString(),
          last_email_status: emailStatus,
        })
        .eq('id', id);

      try {
        await logAudit({
          supabase,
          org_id: inv.org_id,
          user_id: user.id,
          action: 'invite_resent',
          entity_type: 'invitation',
          entity_id: id,
          metadata: { email: inv.email, resend_count: (inv.resend_count ?? 0) + 1, email_status: emailStatus },
        });
      } catch {}

      return NextResponse.json({ ok: true, email_status: emailStatus, resend_count: (inv.resend_count ?? 0) + 1, status: 'pending' });
    }
  );
}
``
