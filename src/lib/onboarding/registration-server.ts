import 'server-only';
import { createHmac, randomBytes } from 'node:crypto';
import { headers } from 'next/headers';
import { createClient } from '@supabase/supabase-js';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { requireSupabasePublicConfiguration } from '@/lib/supabase/config';
import { staffRequestsEnabled } from '@/lib/staff/request-policy';
import { recoveryOrigin } from '@/lib/staff/recovery';
import { isStaffUuid } from '@/lib/staff/contracts';

export const registrationOrigin = () =>
  staffRequestsEnabled() ? recoveryOrigin(process.env.AUTH_APP_ORIGIN, process.env.NODE_ENV === 'production') : null;

export function registrationClient(writable = false) {
  return createServerSupabaseClient({ schoolRegistration: true, cookieWrites: writable ? 'allowed' : 'read-only' });
}

export async function requestVerification(email: string, details?: Record<string, string>) {
  const origin = registrationOrigin();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!origin || !key) return;
  const { url } = requireSupabasePublicConfiguration();
  const privileged = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (input, init) => fetch(input, { ...init, cache: 'no-store', redirect: 'error' }) },
  });
  const requestHeaders = await headers();
  const source = requestHeaders.get('x-vercel-forwarded-for')?.split(',')[0].trim() || 'unknown';
  const sourceKey = createHmac('sha256', key).update('school-registration:' + source).digest('hex');
  const { data, error } = await privileged.rpc('prepare_self_service_school', {
    p_email: email, p_source: sourceKey, p_details: details ?? null,
  });
  if (error || !data || !isStaffUuid(data.id) || typeof data.create !== 'boolean') return;
  if (data.create) {
    const created = await privileged.auth.admin.createUser({
      email, password: 'Aa1!' + randomBytes(32).toString('base64url'),
      email_confirm: false, app_metadata: { school_registration: data.id },
    });
    if (created.error || created.data.user?.app_metadata.school_registration !== data.id) return;
  }
  const client = await registrationClient(true);
  await client.auth.resetPasswordForEmail(email, { redirectTo: origin + '/register/school/callback' });
}
