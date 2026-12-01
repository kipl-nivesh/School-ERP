'use client';

import { useActionState } from 'react';
import { PLATFORM_PASSWORD_LENGTH } from '@/lib/platform/password-policy';
import { changeSchoolStatus } from './actions';
import styles from './platform.module.css';

export function SchoolLifecycleForm({ school, name, status, version }: {
  school: string;
  name: string;
  status: 'active' | 'suspended';
  version: string;
}) {
  const [state, action, pending] = useActionState(changeSchoolStatus, { message: '', success: false });
  const suspending = status === 'active';
  const label = suspending ? 'Suspend school' : 'Reactivate school';

  return <>
    <p className={styles.muted}>{suspending
      ? 'Suspension ends current school sessions and blocks sign-in to all five school portals.'
      : 'Reactivation restores sign-in for eligible accounts. Members must start a new session.'}</p>
    <form key={version} action={action} className={styles.securityForm}>
      <input type="hidden" name="school" value={school} />
      <input type="hidden" name="status" value={suspending ? 'suspended' : 'active'} />
      <input type="hidden" name="version" value={version} />
      <label>Reason<input name="reason" required minLength={3} maxLength={500} autoComplete="off" /></label>
      <label>Platform password<input name="password" type="password" required autoComplete="current-password" minLength={PLATFORM_PASSWORD_LENGTH.min} maxLength={PLATFORM_PASSWORD_LENGTH.max} /></label>
      <label>Authenticator code<input name="totp" required inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" /></label>
      <label className={styles.lifecycleConfirmation}>
        <input name="confirmed" type="checkbox" value="yes" required /> I confirm this access change for {name}.
      </label>
      <button type="submit" disabled={pending}>{pending ? 'Verifying…' : label}</button>
    </form>
    {state.message && <p role={state.success ? 'status' : 'alert'}>{state.message}</p>}
  </>;
}
