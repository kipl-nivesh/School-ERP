'use server';

import { revalidatePath } from 'next/cache';
import { isStaffUuid } from '@/lib/staff/contracts';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { formString, isolatedPlatformAuth, isEmail, isTotp, platformClient, platformEnabled, readPlatformAccess } from '@/lib/platform/server';
import { hasPlatformPasswordLength } from '@/lib/platform/password-policy';
import { parseTotpSetup } from '@/lib/staff/mfa-setup';

type LoginState = {
  stage: 'password' | 'enrollment' | 'totp';
  message?: string;
  qrDataUri?: string;
  secret?: string;
};
const denied: LoginState = { stage: 'password', message: 'Platform sign-in could not be completed.' };

export async function platformPassword(_: LoginState, form: FormData): Promise<LoginState> {
  const email = formString(form, 'email').trim();
  const password = formString(form, 'password');
  if (!platformEnabled() || !isEmail(email) || !hasPlatformPasswordLength(password)) return denied;
  try {
    const staged = isolatedPlatformAuth();
    const login = await staged.auth.signInWithPassword({ email, password });
    if (login.error || !login.data.session) return denied;
    const state = await staged.rpc('platform_login_state');
    if (state.error || !state.data) {
      await staged.auth.signOut({ scope: 'local' });
      return denied;
    }
    const client = await platformClient(true);
    const session = await client.auth.setSession(login.data.session);
    if (session.error) {
      await staged.auth.signOut({ scope: 'local' });
      return denied;
    }
    return { stage: state.data.pending ? 'enrollment' : 'totp' };
  } catch {
    return denied;
  }
}

export async function platformEnroll(_: LoginState, form: FormData): Promise<LoginState> {
  const failed: LoginState = { stage: 'enrollment', message: 'Setup could not be authorized. Check your setup code or start a new sign-in.' };
  const code = formString(form, 'enrollmentCode').trim().toLowerCase();
  if (!platformEnabled() || !/^[0-9a-f]{64}$/.test(code)) return failed;
  try {
    const client = await platformClient(true);
    const state = await client.rpc('platform_login_state');
    if (state.error || !state.data?.pending) return denied;
    const approval = await client.rpc('platform_authorize_enrollment', { p_code: code });
    if (approval.error || approval.data !== true) return failed;
    const factors = await client.auth.mfa.listFactors();
    if (factors.error || factors.data.all.some(factor => factor.status === 'verified')) return failed;
    for (const factor of factors.data.all) {
      if ((await client.auth.mfa.unenroll({ factorId: factor.id })).error) return failed;
    }
    const enrolled = await client.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'BRIGHTCAMP Platform' });
    if (enrolled.error) return failed;
    const setup = parseTotpSetup(enrolled.data);
    if (!setup) return failed;
    const bound = await client.rpc('platform_bind_enrollment', { p_factor: setup.factorId });
    if (bound.error || bound.data !== true) return failed;
    return { stage: 'totp', qrDataUri: setup.qrDataUri, secret: setup.secret };
  } catch {
    return failed;
  }
}

export async function platformVerify(_: LoginState, form: FormData): Promise<LoginState> {
  const failed: LoginState = { stage: 'totp', message: 'Verification failed. Enter a current authenticator code.' };
  const code = formString(form, 'totp');
  if (!platformEnabled() || !isTotp(code)) return failed;
  try {
    const client = await platformClient(true);
    const state = await client.rpc('platform_login_state');
    if (state.error || !state.data?.factor || (state.data.pending && !state.data.enrollmentAuthorized)) return denied;
    if ((await client.auth.mfa.challengeAndVerify({ factorId: state.data.factor, code })).error) return failed;
    if (state.data.pending && (await client.rpc('platform_finish_enrollment')).data !== true) return denied;
    if (!(await client.rpc('platform_identity')).data) return denied;
    await client.rpc('platform_security_event', { p_event: 'auth.sign_in' });
  } catch {
    return failed;
  }
  redirect('/super-admin');
}

async function endPlatformSession(audit: boolean) {
  try {
    if (platformEnabled()) {
      const client = await platformClient(true);
      if (audit) await client.rpc('platform_security_event', { p_event: 'auth.sign_out' });
      await client.auth.signOut({ scope: 'local' });
    }
  } finally {
    const jar = await cookies();
    for (const { name } of jar.getAll()) {
      if (/^brightcamp-platform(?:\.\d+)?$/.test(name)) {
        jar.set(name, '', { path: '/super-admin', httpOnly: true, sameSite: 'lax',
          secure: process.env.NODE_ENV === 'production' && process.env.COOKIE_SECURE !== 'false', maxAge: 0 });
      }
    }
  }
}

export async function platformLogout() {
  await endPlatformSession(true).catch(() => undefined);
  redirect('/super-admin/login');
}

export async function platformRestart() {
  await endPlatformSession(false).catch(() => undefined);
  redirect('/super-admin/login');
}

export async function revokePlatformSessions(_: { message: string }, form: FormData) {
  const failed = { message: 'Session revocation could not be verified. Check your password and current authenticator code.' };
  const access = await readPlatformAccess();
  const password = formString(form, 'password');
  const code = formString(form, 'totp');
  if (!access?.identity.permissions.includes('settings') || !hasPlatformPasswordLength(password) || !isTotp(code)) return failed;
  const staged = isolatedPlatformAuth();
  let keepSession = false;
  try {
    const login = await staged.auth.signInWithPassword({ email: access.identity.email, password });
    if (login.error || login.data.user.id !== access.identity.id) return failed;
    const state = await staged.rpc('platform_login_state');
    if (state.error || !state.data?.factor || state.data.pending) return failed;
    const verified = await staged.auth.mfa.challengeAndVerify({ factorId: state.data.factor, code });
    if (verified.error || !verified.data.access_token) return failed;
    const result = await staged.rpc('platform_revoke_other_sessions');
    if (result.error || result.data !== true) return failed;
    const client = await platformClient(true);
    if ((await client.auth.setSession(verified.data)).error) return failed;
    keepSession = true;
    return { message: 'Other platform sessions have been revoked.' };
  } catch {
    return failed;
  } finally {
    if (!keepSession) await staged.auth.signOut({ scope: 'local' }).catch(() => undefined);
  }
}

export async function changeSchoolStatus(_: { message: string; success: boolean }, form: FormData) {
  const failed = { message: 'The status update could not be verified. Check your password and current authenticator code.', success: false };
  const access = await readPlatformAccess();
  const school = formString(form, 'school');
  const status = formString(form, 'status');
  const version = formString(form, 'version');
  const reason = formString(form, 'reason').trim();
  const password = formString(form, 'password');
  const code = formString(form, 'totp');
  if (!access?.identity.permissions.includes('schools') || !access.identity.permissions.includes('schools.lifecycle')) return failed;
  if (!isStaffUuid(school) || !['active', 'suspended'].includes(status) || !/^\d{1,19}$/.test(version) ||
      reason.length < 3 || reason.length > 500 || formString(form, 'confirmed') !== 'yes') {
    return { message: 'Confirm the status change and enter a reason of 3 to 500 characters.', success: false };
  }
  if (!hasPlatformPasswordLength(password) || !isTotp(code)) return failed;

  const staged = isolatedPlatformAuth();
  try {
    const login = await staged.auth.signInWithPassword({ email: access.identity.email, password });
    if (login.error || login.data.user.id !== access.identity.id) return failed;
    const state = await staged.rpc('platform_login_state');
    if (state.error || !state.data?.factor || state.data.pending) return failed;
    if ((await staged.auth.mfa.challengeAndVerify({ factorId: state.data.factor, code })).error) return failed;
    const result = await staged.rpc('platform_change_school_status', {
      p_school: school, p_status: status, p_reason: reason, p_confirm: true, p_version: version,
    });
    if (result.error?.code === '40001') {
      revalidatePath('/super-admin/schools');
      return { message: 'The school status changed. Review the updated status before trying again.', success: false };
    }
    if (result.error || !result.data) return failed;
    revalidatePath('/super-admin/schools');
    revalidatePath('/super-admin');
    return { message: result.data.changed ? 'School status updated.' : 'The school already has this status.', success: true };
  } catch {
    return failed;
  } finally {
    await staged.auth.signOut({ scope: 'local' }).catch(() => undefined);
  }
}
