import 'server-only';
import { createServerSupabaseClient } from '@/lib/supabase/server';

export function staffRecoveryClient(writable = false) {
  return createServerSupabaseClient({ staffRecovery: true, cookieWrites: writable ? 'allowed' : 'read-only' });
}

export async function verifiedRecoveryIdentity(client: Awaited<ReturnType<typeof staffRecoveryClient>>) {
  const { data, error } = await client.auth.getClaims();
  const claims = data?.claims;
  if (error || !claims?.sub || !Array.isArray(claims.amr)) return null;
  const now = Math.floor(Date.now() / 1000);
  return claims.amr.some(marker => typeof marker === 'object' && marker?.method === 'recovery' &&
    typeof marker.timestamp === 'number' && marker.timestamp >= now - 900 && marker.timestamp <= now + 30)
    ? claims.sub : null;
}
