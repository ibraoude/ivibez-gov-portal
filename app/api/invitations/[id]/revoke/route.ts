import { NextResponse } from 'next/server';
import { NextRequest } from 'next/server';
import { IdRouteContext } from "@/lib/types/route-context";
import { secureRoute } from '@/lib/security/secure-route';
import { logAudit } from '@/lib/audit/log-audit';
import { isUuid } from '@/lib/security/validate';
import { updateInvitationToken } from '@/lib/invitations/token';

export const runtime = 'nodejs';

function extractId(req: NextRequest, params?: { id?: string }) {
  if (params?.id) return params.id;
  try {
    const parts = new URL(req.url).pathname.split('/').filter(Boolean);
    const idx = parts.findIndex((p) => p === 'invitations');
    if (idx >= 0 && parts[idx + 1]) return parts[idx + 1];
  } catch {}
  return null;
}

export async function POST(
  req: NextRequest,
  context: IdRouteContext
) {
  const params = await context.params;

  return secureRoute(
    req,
    {
      requireCaptcha: false,
      requireOrg: false,
      requiredRoles: ['owner', 'admin'],
      logCaptcha: false,
    },
    async ({ supabase, profile, user }) => {
      const id = extractId(req, params);

      if (!id || !isUuid(id))
        return NextResponse.json({ error: 'Missing or invalid id' }, { status: 400 });

      const { data: inv, error: fetchErr } = await supabase
        .from('invitations')
        .select('id, email, org_id, accepted_at, revoked_at')
        .eq('id', id)
        .single();

      if (fetchErr || !inv)
        return NextResponse.json({ error: 'Not found' }, { status: 404 });

      const adminChecks = await Promise.all([
        supabase.from('platform_admins').select('user_id').eq('user_id', user.id).maybeSingle(),
        supabase.from('app_admins').select('user_id').eq('user_id', user.id).maybeSingle(),
        supabase.from('admin_users').select('user_id').eq('user_id', user.id).limit(1).maybeSingle(),
      ]);
      const isPlatformAdmin = adminChecks.some((r) => r.data);
      if (!isPlatformAdmin && profile.org_id !== inv.org_id)
        return NextResponse.json({ error: 'You can only revoke invitations for your own organization' }, { status: 403 });

      if (inv.accepted_at)
        return NextResponse.json({ error: 'Already accepted' }, { status: 409 });

      if (inv.revoked_at)
        return NextResponse.json({ error: 'Already revoked' }, { status: 409 });

      const now = new Date().toISOString();

      // M7: clear BOTH token columns so neither a hashed nor a legacy
      // plaintext link can be used after revocation (helper falls
      // back pre-0015 when token_hash does not exist yet).
      const { error: updErr } = await updateInvitationToken(
        supabase,
        id,
        { revoked_at: now },
        null
      );

      if (updErr)
        return NextResponse.json({ error: "Request failed" }, { status: 400 });

      try {
        await logAudit({
          supabase,
          org_id: inv.org_id,
          user_id: user.id,
          action: 'invite_revoked',
          entity_type: 'invitation',
          entity_id: id,
        });
      } catch {}

      return NextResponse.json({ ok: true, status: 'revoked' });
    }
  );
}