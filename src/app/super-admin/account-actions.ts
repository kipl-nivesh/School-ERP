'use server';

import { createHash, randomBytes } from 'node:crypto';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { parseTotpSetup } from '@/lib/staff/mfa-setup';
import { recoveryOrigin } from '@/lib/staff/recovery';
import { sendPlatformSecurityMail } from '@/lib/platform/security-mail';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { hasPlatformPasswordLength } from '@/lib/platform/password-policy';
import { formString, isolatedPlatformAuth, isEmail, isTotp, readPlatformAccess } from '@/lib/platform/server';
import { isStaffUuid } from '@/lib/staff/contracts';

const denied = { message: 'The request could not be completed. Check your current password and authenticator code.' };

async function withFreshAccount(
  form: FormData,
  apply: (client: ReturnType<typeof isolatedPlatformAuth>) => Promise<boolean>,
  retainSession = false,
  flowType: 'implicit' | 'pkce' = 'implicit',
) {
  const access = await readPlatformAccess();
  const password = formString(form, 'currentPassword');
  const code = formString(form, 'totp');
  if (!access || !hasPlatformPasswordLength(password) || !isTotp(code)) return false;

  const staged = isolatedPlatformAuth(false, flowType);
  let retained = false;
  try {
    const login = await staged.auth.signInWithPassword({ email: access.identity.email, password });
    if (login.error || login.data.user.id !== access.identity.id) return false;
    const state = await staged.rpc('platform_login_state');
    if (state.error || !state.data?.factor || state.data.pending) return false;
    const verified = await staged.auth.mfa.challengeAndVerify({ factorId: state.data.factor, code });
    if (verified.error || !verified.data.access_token) return false;
    const ok = await apply(staged);
    retained = ok && retainSession;
    return ok;
  } catch {
    return false;
  } finally {
    if (!retained) await staged.auth.signOut({ scope: 'local' }).catch(() => undefined);
  }
}

export async function managePlatformAccount(_: { message: string }, form: FormData) {
  const operation = formString(form, 'operation');
  const target = formString(form, 'target');
  if (!isStaffUuid(target) || !['grant', 'suspend', 'reactivate', 'revoke_sessions'].includes(operation) ||
      formString(form, 'confirm') !== 'yes') return denied;
  const grants = form.getAll('grant');
  if (grants.length > 9 || grants.some(grant => typeof grant !== 'string')) return denied;
  const ok = await withFreshAccount(form, async client => {
    const result = await client.rpc('platform_manage_account', {
      p_target: target, p_action: operation, p_grants: operation === 'grant' ? grants : null,
    });
    return !result.error && result.data === true;
  });
  if (!ok) return denied;
  revalidatePath('/super-admin/settings');
  return { message: 'Account updated.' };
}

export async function managePlatformTransfer(_: { message: string }, form: FormData) {
  const operation = formString(form, 'operation');
  const target = formString(form, 'target');
  if (!isStaffUuid(target) || !['begin', 'cancel', 'accept'].includes(operation) ||
      formString(form, 'confirm') !== 'yes') return denied;
  let addresses: string[] = [];
  const ok = await withFreshAccount(form, async client => {
    const targets = await client.rpc('platform_transfer_notification_targets', { p_action: operation, p_reference: target });
    if (targets.error || !Array.isArray(targets.data) || targets.data.length !== 2 || !targets.data.every(isEmail)) return false;
    const result = await client.rpc('platform_manage_transfer', { p_action: operation, p_reference: target });
    if (result.error || result.data !== true) return false;
    addresses = targets.data;
    return true;
  });
  if (!ok) return denied;
  const message = operation === 'accept' ? 'Ownership transfer accepted.' :
    operation === 'begin' ? 'Ownership transfer requested.' : 'Ownership transfer canceled.';
  const notified = await Promise.all(addresses.map(address => sendPlatformSecurityMail(address, 'Platform ownership security notice',
    message + ' Review Security History in BRIGHTCAMP Settings. If you did not expect this, contact your platform operator.')));
  revalidatePath('/super-admin/settings');
  if (operation === 'accept' && notified.every(Boolean)) redirect('/super-admin/login');
  return { message: notified.every(Boolean) ? message : message + ' Email dispatch could not be confirmed.' };
}

export async function changePlatformPassword(_: { message: string }, form: FormData) {
  const password = formString(form, 'newPassword');
  if (!hasPlatformPasswordLength(password) || password !== formString(form, 'confirmation')) {
    return { message: 'Enter matching passwords of 8 to 128 characters.' };
  }
  if (password === formString(form, 'currentPassword')) return { message: 'Choose a different password.' };

  let passwordChanged = false;
  const complete = await withFreshAccount(form, async client => {
    const change = await client.auth.updateUser({ password, current_password: formString(form, 'currentPassword') });
    if (change.error) return false;
    passwordChanged = true;
    const finishing = await client.rpc('platform_finish_password_change');
    if (!finishing.error && finishing.data === true) return true;
    return !(await client.auth.signOut({ scope: 'global' })).error;
  });
  if (complete) redirect('/super-admin/login');
  return passwordChanged
    ? { message: 'Your password changed. Sign in again and revoke other sessions from Settings.' }
    : denied;
}

export async function managePlatformEmail(_: { message: string }, form: FormData) {
  const operation = formString(form, 'operation');
  const email = formString(form, 'email').trim().toLowerCase();
  if (operation !== 'cancel' && (operation !== 'begin' || !isEmail(email))) return denied;
  const origin = recoveryOrigin(process.env.AUTH_APP_ORIGIN, process.env.NODE_ENV === 'production');
  if (!origin) return denied;

  const ok = await withFreshAccount(form, async client => {
    const gate = await client.rpc('platform_manage_email_change', {
      p_operation: operation, p_email: operation === 'begin' ? email : null,
    });
    if (gate.error || gate.data !== true) return false;
    if (operation === 'cancel') return true;
    const update = await client.auth.updateUser({ email }, { emailRedirectTo: origin + '/super-admin/email-change/callback' });
    if (!update.error) return true;
    await client.rpc('platform_manage_email_change', { p_operation: 'cancel' });
    return false;
  }, false, 'pkce');
  if (!ok) return denied;
  return { message: operation === 'begin' ? 'Confirm the change from both inboxes within 30 minutes.' : 'Email change canceled.' };
}

type ReplacementState = { message: string; qr?: string; secret?: string };

export async function beginPlatformReplacement(_: ReplacementState, form: FormData): Promise<ReplacementState> {
  let setup: ReturnType<typeof parseTotpSetup>;
  const ok = await withFreshAccount(form, async client => {
    const enrolled = await client.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'BRIGHTCAMP replacement ' + randomBytes(4).toString('hex') });
    if (enrolled.error) return false;
    setup = parseTotpSetup(enrolled.data);
    if (!setup) return false;
    const bound = await client.rpc('platform_begin_factor_replacement', { p_factor: setup.factorId });
    if (bound.error || bound.data !== true) {
      await client.auth.mfa.unenroll({ factorId: setup.factorId });
      return false;
    }
    const session = await client.auth.getSession();
    if (!session.data.session) return false;
    const replacement = await createServerSupabaseClient({ platform: 'replacement', cookieWrites: 'allowed' });
    return !(await replacement.auth.setSession(session.data.session)).error;
  }, true);
  const result = setup as ReturnType<typeof parseTotpSetup>;
  if (!ok || !result) return denied;
  return { message: '', qr: result.qrDataUri, secret: result.secret };
}

export async function finishPlatformReplacement(_: { message: string }, form: FormData) {
  const code = formString(form, 'totp');
  if (!await readPlatformAccess() || !isTotp(code)) return denied;
  const replacement = await createServerSupabaseClient({ platform: 'replacement', cookieWrites: 'allowed' });
  const factor = await replacement.rpc('platform_factor_replacement_challenge');
  if (factor.error || !isStaffUuid(factor.data)) return denied;
  const verified = await replacement.auth.mfa.challengeAndVerify({ factorId: factor.data, code });
  if (verified.error) return { message: 'Enter a current code from the new authenticator.' };
  const completed = await replacement.rpc('platform_finish_factor_replacement');
  if (completed.error || completed.data !== true) return denied;
  redirect('/super-admin/login');
}

export async function managePlatformInvite(_: { message: string }, form: FormData) {
  const operation = formString(form, 'operation');
  const invite = formString(form, 'target');
  const email = formString(form, 'email').trim().toLowerCase();
  const name = formString(form, 'name').trim();
  const origin = recoveryOrigin(process.env.AUTH_APP_ORIGIN, process.env.NODE_ENV === 'production');
  if (!origin || !['invite', 'resend', 'revoke'].includes(operation) || formString(form, 'confirm') !== 'yes' ||
      (operation === 'invite' ? !isEmail(email) || name.length < 2 || name.length > 120 : !isStaffUuid(invite))) return denied;

  const code = randomBytes(32).toString('hex');
  const digest = createHash('sha256').update(code).digest('hex');
  let message = 'Invitation could not be completed.';
  const ok = await withFreshAccount(form, async client => {
    const result = await client.rpc('platform_manage_invite', {
      p_action: operation, p_invite: invite || null, p_email: email || null, p_name: name || null, p_digest: digest,
    });
    if (result.error || !isStaffUuid(result.data?.id) || !isEmail(result.data.email)) return false;
    if (operation === 'revoke') {
      message = 'Invitation revoked.';
      return true;
    }

    message = 'Invitation saved. Email dispatch could not be confirmed.';
    const operator = isolatedPlatformAuth(true);
    const type = result.data.userId ? 'magiclink' : 'invite';
    const native = await operator.auth.admin.generateLink({ email: result.data.email, type });
    if (native.error || !native.data.properties.hashed_token || (result.data.userId && native.data.user.id !== result.data.userId)) return true;
    const bound = await operator.rpc('platform_bind_invitation_identity', {
      p_invite: result.data.id, p_digest: digest, p_user: native.data.user.id,
    });
    if (bound.error || bound.data !== true) return true;
    const url = new URL('/super-admin/invitations', origin);
    url.hash = new URLSearchParams({ id: result.data.id, code, proof: native.data.properties.hashed_token, type }).toString();
    if (await sendPlatformSecurityMail(result.data.email, 'Platform Admin invitation',
      'Open this private link to verify your email and set up your Platform Admin account. Use the link promptly. Both the native verification link and the invitation have expiration limits.\n\n' +
      url.href + '\n\nKeep this one-time authenticator setup code private: ' + code)) {
      message = 'The email provider accepted the invitation.';
    }
    return true;
  });
  if (!ok) return denied;
  revalidatePath('/super-admin/settings');
  return { message };
}
