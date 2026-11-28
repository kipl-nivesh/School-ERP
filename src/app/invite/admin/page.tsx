'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { acceptAdditionalAdmin } from './actions';
import styles from '@/components/workspaces/staff-directory.module.css';

type Callback = {
  credentials?: Record<string, string>;
  message?: string;
};

function readCallback(url: URL): Callback {
  const fragment = new URLSearchParams(url.hash.slice(1));
  if (fragment.has('error') || url.searchParams.has('error') ||
      fragment.has('error_code') || url.searchParams.has('error_code')) {
    return { message: 'The email verification link expired or was already used. Ask your school to resend your invitation.' };
  }
  const pathToken = /^\/invite\/admin\/([0-9a-f]{64})\/?$/.exec(url.pathname)?.[1];
  const legacyTokens = url.searchParams.getAll('token');
  const token = pathToken ?? (legacyTokens.length === 1 ? legacyTokens[0] : '');
  if (!token || !/^[0-9a-f]{64}$/.test(token)) {
    return { message: 'Open the latest invitation email to verify your address and continue.' };
  }
  const accessToken = fragment.get('access_token');
  const refreshToken = fragment.get('refresh_token');
  if (accessToken && refreshToken) return { credentials: { token, accessToken, refreshToken } };
  const emailTokenHash = url.searchParams.get('token_hash');
  if (emailTokenHash && url.searchParams.get('type') === 'email') {
    return { credentials: { token, emailTokenHash } };
  }
  return { message: 'The email link did not return a verification session. Ask your school to resend your invitation.' };
}

export default function AdminInvitationPage() {
  const [state, action, pending] = useActionState(acceptAdditionalAdmin, { ok: false, message: '' });
  const [callback, setCallback] = useState<Callback>();
  const captured = useRef<Callback | undefined>(undefined);
  useEffect(() => {
    captured.current ??= readCallback(new URL(window.location.href));
    const frame = window.requestAnimationFrame(() => {
      window.history.replaceState(window.history.state, '', '/invite/admin');
      setCallback(captured.current);
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);
  return (
    <main className={styles.adminInvitation}>
      <h1 className={styles.title}>Set up your School Admin account</h1>
      {state.message && <p role="status">{state.message}</p>}
      {state.ok ? <Link href="/login/staff?role=admin">Sign in as School Admin</Link> :
        callback === undefined ? <p>Checking invitation…</p> :
        !callback.credentials ? <p>{callback.message}</p> :
        <form action={action} className={styles.filterGroup}>
          {Object.entries(callback.credentials).map(([key, value]) => <input key={key} name={key} value={value} type="hidden" />)}
          <label>Choose a password <input className={styles.filterInput} name="password" type="password" autoComplete="new-password" minLength={12} required /></label>
          <label>Confirm password <input className={styles.filterInput} name="confirmation" type="password" autoComplete="new-password" minLength={12} required /></label>
          <button type="submit" className={styles.btnAddStaff} disabled={pending}>{pending ? 'Saving…' : 'Accept invitation'}</button>
        </form>}
    </main>
  );
}
