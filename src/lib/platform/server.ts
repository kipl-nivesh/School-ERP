import 'server-only';
import { cache } from 'react';
import { createClient } from '@supabase/supabase-js';
import { getSupabasePublicConfiguration, requireSupabasePublicConfiguration } from '@/lib/supabase/config';
import { createServerSupabaseClient } from '@/lib/supabase/server';

export const platformEnabled = () => getSupabasePublicConfiguration().configured &&
  process.env.NEXT_PUBLIC_BRIGHTCAMP_PREVIEW_LOCK !== 'true' && process.env.VERCEL_ENV !== 'preview';

export function platformClient(writable = false, recovery = false) {
  return createServerSupabaseClient({
    platform: recovery ? 'recovery' : 'workspace',
    cookieWrites: writable ? 'allowed' : 'read-only',
  });
}

export function isolatedPlatformAuth(privileged = false, flowType: 'implicit' | 'pkce' = 'implicit') {
  const { url, publishableKey } = requireSupabasePublicConfiguration();
  const key = privileged ? process.env.SUPABASE_SERVICE_ROLE_KEY : publishableKey;
  if (!key) throw new Error('Platform Auth configuration unavailable');
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, flowType },
    global: { fetch: (input, init) => fetch(input, { ...init, cache: 'no-store', redirect: 'error' }) },
  });
}

export const readPlatformAccess = cache(async () => {
  if (!platformEnabled()) return null;
  try {
    const client = await platformClient();
    const { data: claims, error: claimsError } = await client.auth.getClaims();
    if (claimsError || claims?.claims.aal !== 'aal2') return null;
    const { data, error } = await client.rpc('platform_identity');
    if (error || !data || data.id !== claims.claims.sub || typeof data.email !== 'string' || !Array.isArray(data.permissions)) return null;
    return { client, identity: data as { id: string; email: string; permissions: string[] } };
  } catch {
    return null;
  }
});

export const formString = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
};
export const isEmail = (email: string) => email.length <= 254 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email);
export const isTotp = (code: string) => /^\d{6}$/.test(code);
