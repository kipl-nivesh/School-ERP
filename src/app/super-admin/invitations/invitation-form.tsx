'use client';

import { useActionState, useEffect, useState } from 'react';
import { PLATFORM_PASSWORD_LENGTH } from '@/lib/platform/password-policy';
import styles from '../platform.module.css';
import { acceptPlatformInvitation } from './actions';

export function InvitationForm() {
  const [proof, setProof] = useState<Record<string, string> | null>(null);
  const [state, action, pending] = useActionState(acceptPlatformInvitation, { message: '' });
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const params = new URLSearchParams(window.location.hash.slice(1));
      const values = Object.fromEntries(['id', 'code', 'proof', 'type'].map(key => [key, params.get(key) ?? '']));
      window.history.replaceState(null, '', window.location.pathname);
      setProof(values);
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  if (!proof) return <p role="status">Opening invitation…</p>;
  if (Object.values(proof).some(value => !value)) return <p>Open the latest invitation email to continue.</p>;
  return <form action={action} className={styles.securityForm}>
    {Object.entries(proof).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
    <p>Use a long, unique password. You’ll need the one-time setup code from your invitation email to enroll your authenticator.</p>
    <label>Password<input name="password" type="password" autoComplete="new-password" required minLength={PLATFORM_PASSWORD_LENGTH.min} maxLength={PLATFORM_PASSWORD_LENGTH.max} /></label>
    <label>Confirm password<input name="confirmation" type="password" autoComplete="new-password" required minLength={PLATFORM_PASSWORD_LENGTH.min} maxLength={PLATFORM_PASSWORD_LENGTH.max} /></label>
    <button disabled={pending}>Verify email and set password</button>
    {state.message && <p role="alert">{state.message}</p>}
  </form>;
}
