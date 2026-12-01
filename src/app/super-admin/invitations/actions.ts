'use server';

import { createHash } from 'node:crypto';
import { redirect } from 'next/navigation';
import { formString, isolatedPlatformAuth, platformEnabled } from '@/lib/platform/server';
import { hasPlatformPasswordLength } from '@/lib/platform/password-policy';
import { isStaffUuid } from '@/lib/staff/contracts';

export async function acceptPlatformInvitation(_: { message: string }, form: FormData) {
  const unavailable = { message: 'This invitation is unavailable. Ask the platform owner to check its status.' };
  const id = formString(form, 'id');
  const code = formString(form, 'code');
  const proof = formString(form, 'proof');
  const type = formString(form, 'type');
  const password = formString(form, 'password');
  if (!platformEnabled() || !isStaffUuid(id) || !/^[a-f0-9]{64}$/.test(code) ||
      !/^[A-Za-z0-9_-]{24,128}$/.test(proof) || (type !== 'invite' && type !== 'magiclink')) return unavailable;
  if (!hasPlatformPasswordLength(password) || password !== formString(form, 'confirmation') || /[\x00\r\n]/.test(password)) {
    return { message: 'Enter matching passwords of 8 to 128 characters.' };
  }

  const digest = createHash('sha256').update(code).digest('hex');
  const staged = isolatedPlatformAuth();
  try {
    const gate = await isolatedPlatformAuth(true).rpc('platform_check_invitation', { p_invite: id, p_digest: digest });
    if (gate.error || !isStaffUuid(gate.data)) return unavailable;
    const verified = await staged.auth.verifyOtp({ token_hash: proof, type });
    if (verified.error || verified.data.user?.id !== gate.data || !verified.data.user.email_confirmed_at || !verified.data.session) return unavailable;
    const changed = await staged.auth.updateUser({ password });
    if (changed.error) return unavailable;
    const accepted = await staged.rpc('platform_accept_invitation', { p_invite: id, p_digest: digest });
    if (accepted.error || accepted.data !== true) return unavailable;
  } catch {
    return unavailable;
  } finally {
    await staged.auth.signOut({ scope: 'local' }).catch(() => undefined);
  }
  redirect('/super-admin/login');
}
