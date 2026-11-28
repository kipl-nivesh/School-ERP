'use server';

import { createClient } from '@supabase/supabase-js';
import { validateStaffInput } from '@/lib/staff/contracts';
import { staffRequestsEnabled } from '@/lib/staff/server';
import { getSupabasePublicConfiguration } from '@/lib/supabase/config';
import type { AdditionalAdminState } from '@/lib/staff/additional-admin-contracts';

export async function acceptAdditionalAdmin(_previous: AdditionalAdminState, form: FormData): Promise<AdditionalAdminState> {
  const denied = { ok: false, message: 'This invitation could not be accepted. Open the latest invitation from your inbox or ask your school to resend it.' };
  const keys = ['token', 'accessToken', 'refreshToken', 'emailTokenHash', 'password', 'confirmation'];
  if (keys.some(key => form.getAll(key).length > 1)) return denied;
  const [token, accessToken, refreshToken, emailTokenHash, password, confirmation] = keys.map(key => form.get(key));
  if (!staffRequestsEnabled() || typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return denied;
  const implicitSession = typeof accessToken === 'string' && accessToken.length > 0 && accessToken.length <= 8192 &&
    typeof refreshToken === 'string' && refreshToken.length > 0 && refreshToken.length <= 512 && emailTokenHash === null
    ? { access_token: accessToken, refresh_token: refreshToken } : null;
  const emailProof = typeof emailTokenHash === 'string' && /^[a-zA-Z0-9_-]{16,256}$/.test(emailTokenHash) &&
    accessToken === null && refreshToken === null ? emailTokenHash : null;
  if (!implicitSession && !emailProof) return denied;
  if (typeof password !== 'string' || password.length < 12 || password !== confirmation) {
    return { ok: false, message: 'Enter matching passwords of at least 12 characters.' };
  }
  const config = getSupabasePublicConfiguration();
  if (!config.configured) return denied;

  try {
    const client = createClient(config.url, config.publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const session = implicitSession
      ? await client.auth.setSession(implicitSession)
      : await client.auth.verifyOtp({ type: 'email', token_hash: emailProof! });
    const email = session.data.user?.email;
    if (session.error || !email || !session.data.user?.email_confirmed_at || !validateStaffInput(email, password, 'admin')) return denied;
    const match = await client.rpc('verify_school_admin_invitation', { p_token: token });
    if (match.error || match.data !== true) return denied;
    const updated = await client.auth.updateUser({ password });
    if (updated.error) return { ok: false, message: 'The password could not be saved. Choose a different password and try again.' };
    const signedIn = await client.auth.signInWithPassword({ email, password });
    if (signedIn.error || signedIn.data.user?.id !== session.data.user.id) return denied;
    const accepted = await client.rpc('accept_additional_school_admin', { p_token: token });
    await client.auth.signOut({ scope: 'global' });
    if (accepted.error || accepted.data !== true) return denied;
    return { ok: true, message: 'Invitation accepted. Sign in as School Admin and set up your authenticator to access the dashboard.' };
  } catch {
    return denied;
  }
}
