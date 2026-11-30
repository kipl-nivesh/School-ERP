'use server';

import { completeRecovery, recoveryOrigin } from '@/lib/staff/recovery';
import { hasPlatformPasswordLength, PLATFORM_PASSWORD_LENGTH, PLATFORM_PASSWORD_LENGTH_MESSAGE } from '@/lib/platform/password-policy';
import { verifiedRecoveryIdentity } from '@/lib/staff/recovery-session';
import { formString, isolatedPlatformAuth, isEmail, platformClient, platformEnabled } from '@/lib/platform/server';

const neutral = { message: 'If recovery is available for this account, open the email in this browser.', ok: true };

export async function requestPlatformRecovery(_: { message: string; ok?: boolean }, form: FormData) {
  const email = formString(form, 'email').trim();
  const origin = recoveryOrigin(process.env.AUTH_APP_ORIGIN, process.env.NODE_ENV === 'production');
  if (!isEmail(email)) return { ok: false, message: 'Enter a valid email address.' };
  if (!platformEnabled() || !origin) return neutral;
  try {
    const eligible = await isolatedPlatformAuth(true).rpc('platform_can_send_recovery', { p_email: email });
    if (!eligible.error && eligible.data === true) {
      const client = await platformClient(true, true);
      await client.auth.resetPasswordForEmail(email, { redirectTo: origin + '/super-admin/recovery/callback' });
    }
  } catch { /* Keep delivery and account eligibility private. */ }
  return neutral;
}

export async function finishPlatformRecovery(_: { message: string; ok?: boolean }, form: FormData) {
  const failure = { ok: false, message: 'Recovery could not be completed. Request a new recovery email.' };
  if (!platformEnabled()) return failure;
  const password = formString(form, 'password');
  if (!hasPlatformPasswordLength(password)) return { ok: false, message: PLATFORM_PASSWORD_LENGTH_MESSAGE };
  try {
    const client = await platformClient(true, true);
    const factor = await client.rpc('platform_recovery_factor');
    const result = await completeRecovery({
      password, confirmation: formString(form, 'confirmation'), totp: formString(form, 'totp'),
    }, {
      recoveryIdentity: () => verifiedRecoveryIdentity(client),
      confirmedUser: async () => {
        const r = await client.auth.getUser();
        return !r.error && r.data.user?.email_confirmed_at ? r.data.user.id : null;
      },
      staffScope: async () => !factor.error && typeof factor.data === 'string' ? { requiresMfa: true } : null,
      factors: async () => {
        const r = await client.auth.mfa.listFactors();
        if (r.error) throw new Error('Platform authenticator lookup failed');
        return r.data.totp.filter(f => f.id === factor.data).map(f => ({ id: f.id, type: f.factor_type, verified: f.status === 'verified' }));
      },
      verifyFactor: async (id, code) => {
        if ((await client.auth.mfa.challengeAndVerify({ factorId: id, code })).error) return false;
        return (await client.rpc('platform_audit_recovery')).data === true;
      },
      updatePassword: async password => !(await client.auth.updateUser({ password })).error,
      signOut: async scope => !(await client.auth.signOut({ scope })).error,
    }, PLATFORM_PASSWORD_LENGTH);
    return result.ok ? { ok: true, message: 'Password changed. Sign in with your new password and authenticator.' } : result;
  } catch {
    return failure;
  }
}
