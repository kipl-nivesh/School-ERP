import { NextRequest, NextResponse } from 'next/server';
import { recoveryOrigin } from '@/lib/staff/recovery';
import { verifiedRecoveryIdentity } from '@/lib/staff/recovery-session';
import { platformClient, platformEnabled } from '@/lib/platform/server';

export async function GET(request: NextRequest) {
  const origin = recoveryOrigin(process.env.AUTH_APP_ORIGIN, process.env.NODE_ENV === 'production');
  if (!origin || !platformEnabled()) return new Response(null, { status: 404 });
  const destination = new URL('/super-admin/recovery', origin);
  const [code, ...extraCodes] = request.nextUrl.searchParams.getAll('code');
  const [flowId, ...extraFlows] = request.nextUrl.searchParams.getAll('sb_flow_id');
  let eligible = false;
  if (!extraCodes.length && !extraFlows.length && /^[a-zA-Z0-9_-]{16,256}$/.test(code ?? '') && /^[a-zA-Z0-9_-]{8,64}$/.test(flowId ?? '')) {
    try {
      const client = await platformClient(true, true);
      let recoveryEvent = false;
      const { data: { subscription } } = client.auth.onAuthStateChange(event => { recoveryEvent ||= event === 'PASSWORD_RECOVERY'; });
      const exchange = await client.auth.exchangeCodeForSession(code, { flowId }).finally(() => subscription.unsubscribe());
      if (!exchange.error && recoveryEvent && exchange.data.user?.email_confirmed_at &&
        await verifiedRecoveryIdentity(client) === exchange.data.user.id) {
        const factor = await client.rpc('platform_recovery_factor');
        eligible = !factor.error && typeof factor.data === 'string';
      }
      if (!eligible && exchange.data.session) await client.auth.signOut({ scope: 'local' });
    } catch { /* Redirect without carrying any credentials or provider error text. */ }
  }
  if (!eligible) destination.searchParams.set('notice', 'expired');
  return NextResponse.redirect(destination, {
    status: 303, headers: { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' },
  });
}
