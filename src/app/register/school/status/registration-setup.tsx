'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useActionState, useState } from 'react';
import { SCHOOL_PASSWORD } from '@/lib/onboarding/registration';
import { resendSchoolVerification, type RegistrationActionState } from '../actions';
import { activateSchoolRegistration, beginSchoolAuthenticator, resumeSchoolRegistration, setSchoolPassword, type SetupState } from './registration-actions';
import styles from '../school-registration.module.css';

const initial: SetupState = { message: '' };
const resendInitial: RegistrationActionState = { status: 'idle' };

function CodeInput({ name = 'code' }: { name?: string }) {
  return <label className={styles.field}>Authenticator code
    <input name={name} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required />
  </label>;
}

export function RegistrationSetup({ view, code, name, contactEmail, hasVerifiedFactor, hasAal2, expired }: {
  view: 'resume' | 'password' | 'totp' | 'active'; code?: string; name?: string; contactEmail?: string;
  hasVerifiedFactor: boolean; hasAal2: boolean; expired: boolean;
}) {
  const [resume, resumeAction, resuming] = useActionState(resumeSchoolRegistration, initial);
  const [resend, resendAction, resending] = useActionState(resendSchoolVerification, resendInitial);
  const [password, passwordAction, saving] = useActionState(setSchoolPassword, initial);
  const [enroll, enrollAction, enrolling] = useActionState(beginSchoolAuthenticator, initial);
  const [activation, activateAction, activating] = useActionState(activateSchoolRegistration, initial);
  const [visible, setVisible] = useState(false);
  return <main className={styles.page}>
    <section className={`${styles.panel} ${styles.setupPanel}`}>
      <Link href="/register/school" className={styles.backLink}>School registration</Link>
      <h1>{view === 'active' ? 'Your school is active' : view === 'password' ? 'Set your School Admin password' : view === 'totp' ? 'Set up your authenticator' : 'Continue school registration'}</h1>
      {expired && view === 'resume' && <p role="status">That verification link is unavailable. Request a fresh email and open it in this browser.</p>}
      {view === 'active' && <>
        <p>Use this permanent school code when you sign in.</p>
        <p><strong className={styles.codeBadge}>{code}</strong></p>
        <Link href="/login/staff?role=admin" className={styles.backLink}>Go to School Admin sign-in</Link>
      </>}
      {view === 'resume' && <>
        <form action={resendAction} className={styles.form}>
          <h2>Resend verification email</h2>
          <label className={styles.field}>Primary Admin email<input type="email" name="adminEmail" required maxLength={254} /></label>
          <label hidden>Website<input name="website" tabIndex={-1} autoComplete="off" /></label>
          <button className={styles.submitBtn} disabled={resending}>Send verification email</button>
          {resend.message && <p role="status">{resend.message}</p>}
        </form>
        <form action={resumeAction} className={styles.form}>
          <h2>Resume after setting a password</h2>
          <label className={styles.field}>Email<input type="email" name="email" required maxLength={254} /></label>
          <label className={styles.field}>Password<input name="password" type="password" autoComplete="current-password" required maxLength={SCHOOL_PASSWORD.max} /></label>
          <button className={styles.submitBtn} disabled={resuming}>Continue</button>
          {resume.message && <p role="status">{resume.message}</p>}
        </form>
      </>}
      {view === 'password' && <form action={passwordAction} className={styles.form}>
        <p>Check that you recognize this application before setting a password.</p>
        <dl><dt>School</dt><dd>{name}</dd><dt>School contact email</dt><dd>{contactEmail}</dd></dl>
        <label className={styles.field}>New password<input type={visible ? 'text' : 'password'} name="password" autoComplete="new-password" required minLength={SCHOOL_PASSWORD.min} maxLength={SCHOOL_PASSWORD.max} /></label>
        <label className={styles.field}>Confirm password<input type={visible ? 'text' : 'password'} name="confirmation" autoComplete="new-password" required minLength={SCHOOL_PASSWORD.min} maxLength={SCHOOL_PASSWORD.max} /></label>
        <button type="button" className={styles.backLink} aria-pressed={visible} onClick={() => setVisible(!visible)}>{visible ? 'Hide passwords' : 'Show passwords'}</button>
        <p>Use a unique password of at least 12 characters.</p>
        {hasVerifiedFactor && <CodeInput name="totp" />}
        <button className={styles.submitBtn} disabled={saving}>Save password and continue</button>
        {password.message && <p role="status">{password.message}</p>}
      </form>}
      {view === 'totp' && <>
        {!hasVerifiedFactor && !enroll.qrDataUri && <form action={enrollAction}>
          <button className={styles.submitBtn} disabled={enrolling}>Set up authenticator</button>
        </form>}
        {enroll.message && <p role="status">{enroll.message}</p>}
        {enroll.qrDataUri && <div className={styles.setupKey}>
          <Image src={enroll.qrDataUri} width={152} height={152} alt="Authenticator enrollment QR" unoptimized />
          <code aria-label="Authenticator setup key">{enroll.secret}</code>
        </div>}
        {(hasVerifiedFactor || enroll.qrDataUri) && <form action={activateAction} className={styles.form}>
          {!hasAal2 && <CodeInput />}
          <button className={styles.submitBtn} disabled={activating}>{hasAal2 ? 'Complete activation' : 'Verify and activate school'}</button>
          {activation.message && <p role="status">{activation.message}</p>}
        </form>}
      </>}
    </section>
  </main>;
}
