'use client';

import { useActionState } from 'react';
import { schoolFields } from '@/lib/onboarding/registration';
import Link from 'next/link';
import {
  GraduationCap,
  CheckCircle2,
  Sparkles,
  Lock,
} from 'lucide-react';
import { registerSchoolAction, type RegistrationActionState } from './actions';
import styles from './school-registration.module.css';

const INITIAL_STATE: RegistrationActionState = {
  status: 'idle',
};

export function SchoolRegistrationForm() {
  const [state, formAction, pending] = useActionState(registerSchoolAction, INITIAL_STATE);
  return (
    <main className={styles.page}>
      <div className={styles.shell}>
        {/* Left Side Hero & Values */}
        <section className={styles.story} aria-labelledby="registration-hero">
          <div>
            <Link href="/" className={styles.brand}>
              <span className={styles.brandIcon}>
                <GraduationCap size={24} />
              </span>
              Brightcamp
            </Link>

            <div className={styles.storyBody}>
              <span className={styles.eyebrow}>
                <Sparkles size={14} /> Multi-School SaaS
              </span>
              <h1 id="registration-hero">
                Empower your school with <em>Brightcamp</em>.
              </h1>
              <p>
                One unified platform designed specifically for your school administration,
                teachers, accountants, students, and parents.
              </p>

              <div className={styles.benefitsList}>
                <div className={styles.benefitItem}>
                  <CheckCircle2 size={18} className={styles.benefitIcon} />
                  <span>
                    <strong>Complete Tenant Isolation:</strong> School records are scoped to each tenant.
                  </span>
                </div>
                <div className={styles.benefitItem}>
                  <CheckCircle2 size={18} className={styles.benefitIcon} />
                  <span>
                    <strong>10-Day Free Trial per Student:</strong> Full access to all student and parent portals.
                  </span>
                </div>
                <div className={styles.benefitItem}>
                  <CheckCircle2 size={18} className={styles.benefitIcon} />
                  <span>
                    <strong>School Admin AAL2 MFA:</strong> Native TOTP for administrative access.
                  </span>
                </div>
                <div className={styles.benefitItem}>
                  <CheckCircle2 size={18} className={styles.benefitIcon} />
                  <span>
                    <strong>Guided 8-Step Onboarding:</strong> Smooth setup of academic years, classes, staff, and students.
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div className={styles.storyFooter}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Lock size={14} />
              <span>Free registration with email and authenticator verification.</span>
            </div>
          </div>
        </section>

        <section className={styles.panel} aria-labelledby="form-heading">
          <div className={styles.topBar}>
            <Link href="/" className={styles.backLink}>← Return to Home</Link>
            <Link href="/register/school/status" className={styles.backLink}>Resume registration →</Link>
          </div>
          <div className={styles.formHeader}>
            <h2 id="form-heading">Register Your School</h2>
            <p className={styles.subtitle}>Registration is free. Verify your primary Admin email, set a password, and enroll an authenticator to activate your school.</p>
          </div>
          {state.status === 'success' ? <div className={styles.alertSuccess} role="status">
            <h3>Check your primary Admin inbox</h3>
            <p>{state.message}</p>
            <Link href="/register/school/status" className={styles.backLink}>Resend or resume registration</Link>
          </div> : <>
            {state.message && <p className={styles.alertError} role="alert">{state.message}</p>}
            <form action={formAction} className={styles.form} aria-busy={pending}>
              <div className={styles.grid2}>
                {schoolFields.map(({ name, label, type, min, max }) => (
                  <div className={styles.field} key={name}>
                    <label htmlFor={name}>{label}</label>
                    <input id={name} name={name} type={type} minLength={min} maxLength={max} required
                      defaultValue={name === 'timezone' ? 'Asia/Kolkata' : undefined}
                      aria-invalid={Boolean(state.errors?.[name])}
                      aria-describedby={state.errors?.[name] ? name + '-error' : name === 'contactEmail' ? 'contact-email-hint' : undefined} />
                    {name === 'contactEmail' && <span id="contact-email-hint" className={styles.fieldHint}>For school communications. Verification goes to the primary Admin email.</span>}
                    {state.errors?.[name] && <span id={name + '-error'} className={styles.errorText}>{state.errors[name]}</span>}
                  </div>
                ))}
              </div>
              <label hidden>Website<input name="website" tabIndex={-1} autoComplete="off" /></label>
              <button type="submit" className={styles.submitBtn} disabled={pending}>{pending ? 'Submitting…' : 'Send verification email'}</button>
            </form>
          </>}
        </section>
      </div>
    </main>
  );
}
