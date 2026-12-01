'use server';

import { field, isRegistrationEmail, readSchoolDetails } from '@/lib/onboarding/registration';
import { requestVerification } from '@/lib/onboarding/registration-server';

export interface RegistrationActionState {
  status: 'idle' | 'success' | 'error';
  message?: string;
  errors?: Record<string, string>;
}

const neutral: RegistrationActionState = {
  status: 'success',
  message: 'If registration is available for that address, check the primary Admin inbox. Open the newest email in this browser. Wait at least two minutes before requesting another link.',
};

export async function registerSchoolAction(_: RegistrationActionState, form: FormData): Promise<RegistrationActionState> {
  if (field(form, 'website')) return neutral;
  const { adminEmail, details, errors } = readSchoolDetails(form);
  if (Object.keys(errors).length) return { status: 'error', errors, message: 'Check the highlighted fields.' };
  try { await requestVerification(adminEmail, details); }
  catch { /* The result must not disclose account existence or mail delivery. */ }
  return neutral;
}

export async function resendSchoolVerification(_: RegistrationActionState, form: FormData): Promise<RegistrationActionState> {
  const email = field(form, 'adminEmail').trim().toLowerCase();
  if (!isRegistrationEmail(email)) return { status: 'error', message: 'Enter a valid primary Admin email.' };
  if (field(form, 'website')) return neutral;
  try { await requestVerification(email); }
  catch { /* Keep the response the same for unknown and existing accounts. */ }
  return neutral;
}
