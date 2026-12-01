import { NextRequest, NextResponse } from 'next/server';
import { registrationClient, registrationOrigin } from '@/lib/onboarding/registration-server';
import { verifiedRecoveryIdentity } from '@/lib/staff/recovery-session';

export async function GET(request: NextRequest) {
  const origin = registrationOrigin();
  if (!origin) return new Response(null, { status: 404 });
  const destination = new URL('/register/school/status', origin);
  const [code, ...otherCodes] = request.nextUrl.searchParams.getAll('code');
  const [flow, ...otherFlows] = request.nextUrl.searchParams.getAll('sb_flow_id');
  let verified = false;
  if (!otherCodes.length && !otherFlows.length && /^[A-Za-z0-9_-]{16,256}$/.test(code ?? '') &&
      /^[A-Za-z0-9_-]{8,64}$/.test(flow ?? '')) {
    try {
      const client = await registrationClient(true);
      let recoveryEvent = false;
      const { data: { subscription } } = client.auth.onAuthStateChange(event => { recoveryEvent ||= event === 'PASSWORD_RECOVERY'; });
      const result = await client.auth.exchangeCodeForSession(code, { flowId: flow }).finally(() => subscription.unsubscribe());
      if (!result.error && recoveryEvent && result.data.user?.email_confirmed_at &&
          await verifiedRecoveryIdentity(client) === result.data.user.id) {
        const proof = await client.rpc('verify_self_service_school_email');
        verified = !proof.error && proof.data === true;
      }
      if (!verified && result.data.session) await client.auth.signOut({ scope: 'local' });
    } catch { /* Redirect without provider errors containing secret data. */ }
  }
  if (!verified) destination.searchParams.set('notice', 'expired');
  return NextResponse.redirect(destination, {
    status: 303, headers: { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' },
  });
}
