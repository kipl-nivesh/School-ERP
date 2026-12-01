import { NextResponse } from 'next/server';
import { recoveryOrigin } from '@/lib/staff/recovery';

export function GET() {
  const origin = recoveryOrigin(process.env.AUTH_APP_ORIGIN, process.env.NODE_ENV === 'production');
  if (!origin) return new Response(null, { status: 404 });
  // Native Auth applies the verified change. Discard the code and require
  // a complete password and native TOTP sign-in with the confirmed address.
  return NextResponse.redirect(new URL('/super-admin/login', origin), {
    status: 303,
    headers: { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' },
  });
}
