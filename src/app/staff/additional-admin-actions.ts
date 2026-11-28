'use server';

import { createHash, randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { revalidatePath } from 'next/cache';
import { isDelegableAdminPermission, type AdditionalAdminDirectory, type AdditionalAdminState } from '@/lib/staff/additional-admin-contracts';
import { staffAccountEmail } from '@/lib/staff/account-contracts';
import { isStaffUuid } from '@/lib/staff/contracts';
import { recoveryOrigin } from '@/lib/staff/recovery';
import { getFreshAdminAccess, getStaffAccess, staffClient } from '@/lib/staff/server';
import { getSupabasePublicConfiguration } from '@/lib/supabase/config';

const denied = { ok: false, message: 'The change was denied. Check your permissions and sign in again with your password and authenticator.' };
const invalid = { ok: false, message: 'Check the name, email and permissions, then try again.' };

export async function readAdditionalAdmins(): Promise<AdditionalAdminDirectory | null> {
  if (!(await getStaffAccess('admin'))) return null;
  const result = await (await staffClient()).rpc('list_additional_school_admins');
  if (result.error || !Array.isArray(result.data?.entries) || !Array.isArray(result.data?.permissions)) return null;
  return { ...result.data, permissions: result.data.permissions.filter(isDelegableAdminPermission) };
}

export async function manageAdditionalAdmin(_previous: AdditionalAdminState, form: FormData): Promise<AdditionalAdminState> {
  const intent = form.get('intent');
  if (typeof intent !== 'string' || form.getAll('intent').length !== 1 ||
    !['invite', 'resend', 'revoke', 'suspend', 'reactivate', 'permissions', 'recovery'].includes(intent)) return invalid;
  const id = form.get('id');
  const name = form.get('name');
  const email = staffAccountEmail(form.get('email'));
  const permissions = form.getAll('permission');
  if (intent === 'invite' && (!email || typeof name !== 'string' || name.trim().length < 2 || name.length > 160)) return invalid;
  if (intent !== 'invite' && !isStaffUuid(id)) return invalid;
  if (permissions.length > 63 || !permissions.every(isDelegableAdminPermission)) return invalid;

  try {
    const access = await getFreshAdminAccess();
    if (!access?.context.session.reauthenticatedAt) return denied;
    const client = await staffClient(true);
    const origin = recoveryOrigin(process.env.AUTH_APP_ORIGIN, process.env.NODE_ENV === 'production');
    const config = getSupabasePublicConfiguration();
    const sendsEmail = intent === 'invite' || intent === 'resend';
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const mailKey = process.env.ADDITIONAL_ADMIN_BREVO_API_KEY;
    const sender = staffAccountEmail(process.env.ADDITIONAL_ADMIN_FROM_EMAIL);
    if ((sendsEmail || intent === 'recovery') && (!origin || !config.configured)) {
      return { ok: false, message: 'Account email is currently unavailable. Check the school application configuration.' };
    }
    if (sendsEmail && (!serviceKey || !mailKey || !sender)) {
      return { ok: false, message: 'School Admin invitation email is not configured. No invitation was changed.' };
    }
    const token = sendsEmail ? randomBytes(32).toString('hex') : null;
    const result = await client.rpc('manage_additional_school_admin', {
      p_intent: intent,
      p_id: intent === 'invite' ? null : id,
      p_email: intent === 'invite' ? email : null,
      p_name: intent === 'invite' ? name : null,
      p_permissions: intent === 'invite' || intent === 'permissions'
        ? [...new Set(['dashboard.admin.view', ...permissions])] : null,
      p_token_hash: token ? createHash('sha256').update(token).digest('hex') : null,
    });
    if (result.error?.code === '23505') return { ok: false, message: 'That email already has an account or pending invitation.' };
    if (result.error || !result.data?.id) return denied;
    revalidatePath('/admin/dashboard');
    revalidatePath('/staff/admin');
    if (token && origin && config.configured && serviceKey && mailKey && sender) {
      const recipient = staffAccountEmail(result.data.email);
      const failure = { ok: false, message: 'The invitation is pending. Email dispatch could not be confirmed. Check the email provider before resending.' };
      if (!recipient) return failure;
      try {
        const auth = createClient(config.url, serviceKey, {
          auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        }).auth;
        // Generate the native email proof without invoking the shared Parent OTP mailer.
        const callback = new URL('/invite/admin/' + token, origin);
        const { data, error } = await auth.admin.generateLink({
          type: 'magiclink', email: recipient, options: { redirectTo: callback.href },
        });
        if (error || !data?.properties?.action_link) return failure;
        const link = new URL(data.properties.action_link);
        if (link.origin !== new URL(config.url).origin || link.pathname !== '/auth/v1/verify' ||
            link.searchParams.get('redirect_to') !== callback.href || link.username || link.password) return failure;
        const htmlLink = link.href.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
        const sent = await fetch('https://api.brevo.com/v3/smtp/email', {
          method: 'POST',
          headers: { 'api-key': mailKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sender: { email: sender, name: 'BRIGHTCAMP' },
            to: [{ email: recipient }],
            subject: 'BRIGHTCAMP - School Admin invitation',
            htmlContent: `<p>You have been invited to become a BRIGHTCAMP School Admin.</p><p><a href="${htmlLink}">Accept School Admin invitation</a> to verify your email, choose a password and set up your authenticator.</p><p>If you were not expecting this invitation, ignore this email.</p>`,
            textContent: `You have been invited to become a BRIGHTCAMP School Admin. Open this private link to verify your email, choose a password and set up your authenticator:\n\n${link.href}\n\nIf you were not expecting this invitation, ignore this email.`,
            tags: ['school-admin-invitation'],
          }),
          cache: 'no-store',
          redirect: 'error',
          signal: AbortSignal.timeout(15_000),
        });
        const receipt: unknown = sent.ok ? await sent.json() : null;
        if (!receipt || typeof receipt !== 'object' || !('messageId' in receipt) ||
            typeof receipt.messageId !== 'string' || !receipt.messageId) return failure;
        return { ok: true, message: 'The email provider accepted the School Admin invitation. Check the recipient inbox for delivery.' };
      } catch {
        return failure;
      }
    }
    if (intent === 'recovery' && origin) {
      return { ok: true, message: 'Share this recovery page with the Admin. They request the email from their own browser and verify with their authenticator.', recoveryLink: origin + '/login/staff/recover' };
    }
    return { ok: true, message: 'School Admin account updated.' };
  } catch {
    return denied;
  }
}
