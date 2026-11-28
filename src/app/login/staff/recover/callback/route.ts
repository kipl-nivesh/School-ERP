import { NextRequest, NextResponse } from 'next/server';
import { staffRequestsEnabled } from '@/lib/staff/server';
import { staffRecoveryClient, verifiedRecoveryIdentity } from '@/lib/staff/recovery-session';
import { recoveryOrigin } from '@/lib/staff/recovery';

export async function GET(request: NextRequest) {
  const origin = recoveryOrigin(process.env.AUTH_APP_ORIGIN, process.env.NODE_ENV === 'production');
  if (!origin || !staffRequestsEnabled()) return new Response(null, { status: 404 });
  const destination = new URL('/login/staff/recover', origin);
  const [code] = request.nextUrl.searchParams.getAll('code');
  const [flowId] = request.nextUrl.searchParams.getAll('sb_flow_id');
  let verified = false;
  if (request.nextUrl.searchParams.getAll('code').length === 1 &&
      request.nextUrl.searchParams.getAll('sb_flow_id').length === 1 &&
      /^[a-zA-Z0-9_-]{16,256}$/.test(code) && /^[a-zA-Z0-9_-]{8,64}$/.test(flowId)) {
    try {
      const client = await staffRecoveryClient(true);
      let recoveryEvent = false;
      const { data: { subscription } } = client.auth.onAuthStateChange(event => {
        if (event === 'PASSWORD_RECOVERY') recoveryEvent = true;
      });
      const result = await client.auth.exchangeCodeForSession(code, { flowId }).finally(() => subscription.unsubscribe());
      verified = !result.error && recoveryEvent &&
        !!result.data.user?.email_confirmed_at && await verifiedRecoveryIdentity(client) === result.data.user.id;
      if (!verified && result.data.session) await client.auth.signOut({ scope: 'local' });
      if (!verified) {
        const kind = result.error?.name === 'AuthPKCECodeVerifierMissingError' ? 'missing-verifier' :
          result.error?.status === 400 || result.error?.status === 403 ? 'provider-rejected' : 'recovery-proof-unavailable';
        console.warn('Staff recovery callback denied', { kind });
      }
    } catch { console.warn('Staff recovery callback failed'); }
  }
  if (!verified) destination.searchParams.set('notice', 'expired');
  const response = NextResponse.redirect(destination, 303);
  response.headers.set('Cache-Control', 'private, no-store');
  response.headers.set('Referrer-Policy', 'no-referrer');
  return response;
}
