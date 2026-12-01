'use server';

import { redirect } from 'next/navigation';
import { field, isRegistrationEmail, SCHOOL_PASSWORD } from '@/lib/onboarding/registration';
import { registrationClient, registrationOrigin } from '@/lib/onboarding/registration-server';
import { completeRecovery } from '@/lib/staff/recovery';
import { verifiedRecoveryIdentity } from '@/lib/staff/recovery-session';
import { parseTotpSetup } from '@/lib/staff/mfa-setup';

export type SetupState = { message: string; qrDataUri?: string; secret?: string };
const unavailable = { message: 'Could not complete this step. Try again or request a new verification email.' };
const statusPath = '/register/school/status';

export async function setSchoolPassword(_: SetupState, form: FormData): Promise<SetupState> {
  if (!registrationOrigin()) return unavailable;
  const password = field(form, 'password');
  const confirmation = field(form, 'confirmation');
  if (password.length < SCHOOL_PASSWORD.min || password.length > SCHOOL_PASSWORD.max || password !== confirmation || /[\x00\r\n]/.test(password)) {
    return { message: 'Enter matching passwords of 12 to 1024 characters.' };
  }
  try {
    const client = await registrationClient(true);
    const scope = await client.rpc('self_service_school_status', { p_proof: 'recovery' });
    if (scope.error || !scope.data) return unavailable;
    const verified = await client.auth.getUser();
    const email = verified.data.user?.email;
    if (!email || !verified.data.user?.email_confirmed_at) return unavailable;
    const result = await completeRecovery({ password, confirmation, totp: field(form, 'totp') }, {
      recoveryIdentity: () => verifiedRecoveryIdentity(client),
      confirmedUser: async () => verified.data.user?.id ?? null,
      staffScope: async () => ({ requiresMfa: false }),
      factors: async () => {
        const list = await client.auth.mfa.listFactors();
        if (list.error) throw new Error('Authenticator lookup failed');
        return list.data.all.map(f => ({ id: f.id, type: f.factor_type, verified: f.status === 'verified' }));
      },
      verifyFactor: async (factorId, code) => !(await client.auth.mfa.challengeAndVerify({ factorId, code })).error,
      updatePassword: async value => !(await client.auth.updateUser({ password: value })).error,
      signOut: async scope => !(await client.auth.signOut({ scope })).error,
    }, SCHOOL_PASSWORD);
    if (!result.ok) return { message: result.message };
    const resumed = await client.auth.signInWithPassword({ email, password });
    if (resumed.error) return { message: 'Password saved. Sign in again to continue registration.' };
  } catch { return unavailable; }
  redirect(statusPath);
}

export async function resumeSchoolRegistration(_: SetupState, form: FormData): Promise<SetupState> {
  const email = field(form, 'email').trim();
  const password = field(form, 'password');
  if (!registrationOrigin() || !isRegistrationEmail(email) || password.length < SCHOOL_PASSWORD.min || password.length > SCHOOL_PASSWORD.max) return unavailable;
  try {
    const client = await registrationClient(true);
    const loggedIn = await client.auth.signInWithPassword({ email, password });
    if (loggedIn.error) return unavailable;
    const scoped = await client.rpc('self_service_school_status', { p_proof: 'password' });
    if (scoped.error || !scoped.data) {
      await client.auth.signOut({ scope: 'local' });
      return unavailable;
    }
  } catch { return unavailable; }
  redirect(statusPath);
}

export async function beginSchoolAuthenticator(): Promise<SetupState> {
  if (!registrationOrigin()) return unavailable;
  try {
    const client = await registrationClient(true);
    const scope = await client.rpc('self_service_school_status', { p_proof: 'password' });
    if (scope.error || !scope.data || scope.data.code) return unavailable;
    const factors = await client.auth.mfa.listFactors();
    if (factors.error) return unavailable;
    if (factors.data.totp.some(f => f.id === scope.data.factor && f.status === 'verified')) {
      return { message: 'Enter a current code from your registered authenticator.' };
    }
    if (factors.data.all.some(f => f.status === 'verified')) return unavailable;
    for (const factor of factors.data.all) {
      if ((await client.auth.mfa.unenroll({ factorId: factor.id })).error) return unavailable;
    }
    const result = await client.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Brightcamp School Admin' });
    if (result.error) return unavailable;
    const setup = parseTotpSetup(result.data);
    if (!setup) return unavailable;
    const bound = await client.rpc('bind_self_service_school_totp', { p_factor: setup.factorId });
    if (bound.error || bound.data !== true) return unavailable;
    return { message: 'Scan the QR code or enter the setup key in your authenticator.', qrDataUri: setup.qrDataUri, secret: setup.secret };
  } catch { return unavailable; }
}

export async function activateSchoolRegistration(_: SetupState, form: FormData): Promise<SetupState> {
  if (!registrationOrigin()) return unavailable;
  try {
    const client = await registrationClient(true);
    const scope = await client.rpc('self_service_school_status', { p_proof: 'password' });
    if (scope.error || !scope.data?.factor) return unavailable;
    const code = field(form, 'code');
    if (code) {
      if (!/^\d{6}$/.test(code)) return { message: 'Enter a current six-digit authenticator code.' };
      const confirmed = await client.auth.mfa.challengeAndVerify({ factorId: scope.data.factor, code });
      if (confirmed.error) return { message: 'The authenticator code was not accepted. Try a fresh code.' };
    }
    const activated = await client.rpc('activate_self_service_school');
    if (activated.error || typeof activated.data?.code !== 'string') return unavailable;
  } catch { return unavailable; }
  redirect(statusPath);
}
