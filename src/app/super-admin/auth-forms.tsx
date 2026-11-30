'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useActionState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { PLATFORM_PASSWORD_LENGTH, PLATFORM_PASSWORD_LENGTH_MESSAGE } from '@/lib/platform/password-policy';
import { platformEnroll, platformPassword, platformRestart, platformVerify, revokePlatformSessions } from './actions';
import { finishPlatformRecovery, requestPlatformRecovery } from './recovery/actions';
import styles from './platform.module.css';

export function PlatformAuth({ recovery, reset, expired }: { recovery?: boolean; reset?: boolean; expired?: boolean }) {
  const [login, loginAction, signingIn] = useActionState(platformPassword, { stage: 'password' });
  const [enrollment, enrollmentAction, enrolling] = useActionState(platformEnroll, { stage: 'enrollment' });
  const [verification, verifyAction, verifying] = useActionState(platformVerify, { stage: 'totp' });
  const [request, requestAction, requesting] = useActionState(requestPlatformRecovery, { message: '', ok: false });
  const [complete, completeAction, completing] = useActionState(finishPlatformRecovery, { message: '', ok: false });
  return (
    <main className={styles.auth}>
      <section className={styles.authCard}>
        <div className={styles.brand}><ShieldCheck size={27} aria-hidden="true" /><div>BRIGHTCAMP <small>Platform</small></div></div>
        <h1>{recovery ? (reset ? 'Choose a new password' : 'Recover platform access') : 'Super Admin sign-in'}</h1>
        {recovery ? (
          <>
            {expired && <p role="alert">That recovery link is unavailable. Request a fresh email.</p>}
            {reset && !complete.ok ? (
              <form action={completeAction}>
                <label>New password<input name="password" type="password" aria-describedby="platform-password-guidance" autoComplete="new-password" minLength={PLATFORM_PASSWORD_LENGTH.min} maxLength={PLATFORM_PASSWORD_LENGTH.max} required /></label>
                <label>Confirm password<input name="confirmation" type="password" autoComplete="new-password" minLength={PLATFORM_PASSWORD_LENGTH.min} maxLength={PLATFORM_PASSWORD_LENGTH.max} required /></label>
                <p id="platform-password-guidance">{PLATFORM_PASSWORD_LENGTH_MESSAGE} Choose a long, unique password or use a password manager.</p>
                <TotpInput />
                <button disabled={completing}>Change password</button>
              </form>
            ) : !complete.ok && (
              <form action={requestAction}>
                <label>Email<input name="email" type="email" autoComplete="email" required maxLength={254} /></label>
                <button disabled={requesting}>Send recovery email</button>
              </form>
            )}
            {(complete.message || request.message) && <p role="status">{complete.message || request.message}</p>}
            <Link href="/super-admin/login">Back to platform sign-in</Link>
          </>
        ) : (
          <>
            {login.stage === 'password' ? (
              <form action={loginAction}>
                <label>Email<input name="email" type="email" autoComplete="username" maxLength={254} required /></label>
                <label>Password<input name="password" type="password" autoComplete="current-password" minLength={PLATFORM_PASSWORD_LENGTH.min} maxLength={PLATFORM_PASSWORD_LENGTH.max} required /></label>
                <button disabled={signingIn}>Continue</button>
              </form>
            ) : login.stage === 'enrollment' && enrollment.stage !== 'totp' ? (
              <form action={enrollmentAction}>
                <label>One-time setup code<input type="password" name="enrollmentCode" autoComplete="off" minLength={64} maxLength={64} required /></label>
                <button disabled={enrolling}>Set up authenticator</button>
              </form>
            ) : (
              <form action={verifyAction}>
                {enrollment.secret && enrollment.qrDataUri && (
                  <div className={styles.enrollment}>
                    <p>Scan the code with your authenticator, or enter the setup key manually.</p>
                    <Image src={enrollment.qrDataUri} alt="Authenticator enrollment QR" width={152} height={152} unoptimized />
                    <code aria-label="Authenticator setup key">{enrollment.secret}</code>
                  </div>
                )}
                <TotpInput />
                <button disabled={verifying}>Verify authenticator</button>
              </form>
            )}
            {(verification.message || enrollment.message || login.message) &&
              <p role="status">{verification.message || enrollment.message || login.message}</p>}
            {login.stage !== 'password' && <form action={platformRestart}><button className={styles.secondary}>Start over</button></form>}
            <Link href="/super-admin/recovery">Forgot your password?</Link>
          </>
        )}
      </section>
    </main>
  );
}

function TotpInput() {
  return <label>Authenticator code<input name="totp" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" required /></label>;
}

export function PlatformSessionControls() {
  const [state, action, pending] = useActionState(revokePlatformSessions, { message: '' });
  return (
    <form action={action} className={styles.securityForm}>
      <label>Current password<input type="password" name="password" minLength={PLATFORM_PASSWORD_LENGTH.min} maxLength={PLATFORM_PASSWORD_LENGTH.max} autoComplete="current-password" required /></label>
      <TotpInput />
      <button disabled={pending}>Revoke other sessions</button>
      {state.message && <p role="status">{state.message}</p>}
    </form>
  );
}
