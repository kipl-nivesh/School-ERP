'use client';

import Image from 'next/image';
import { useActionState, useId, useState, type ReactNode } from 'react';
import { PLATFORM_PASSWORD_LENGTH } from '@/lib/platform/password-policy';
import {
  beginPlatformReplacement, changePlatformPassword, finishPlatformReplacement, managePlatformAccount,
  managePlatformEmail, managePlatformInvite, managePlatformTransfer,
} from './account-actions';
import { PlatformSessionControls } from './auth-forms';
import { isModule, modules } from './modules';
import styles from './platform.module.css';

type Message = { message: string };
type Admin = { id: string; email: string; name: string | null; state: string; owner: boolean; permissions: string[] };
type Invite = { id: string; email: string; display_name: string; state: string };
type Transfer = { id: string; current_owner: string; recipient: string; expires_at: string };
export type AccountSettingsData = {
  owner: boolean;
  sessionStarted: string;
  admins: Admin[];
  transfer: Transfer | null;
  history: { id: number; action: string; occurred_at: string }[];
};

function dateLabel(value: string) {
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? 'Unavailable' : new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata',
  }).format(time);
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className={styles.card}><h2>{title}</h2>{children}</section>;
}

function PasswordInput({ name, label, current = false }: { name: string; label: string; current?: boolean }) {
  const [visible, setVisible] = useState(false);
  const id = useId();
  return <div className={styles.passwordField}>
    <label htmlFor={id}>{label}
      <input id={id} name={name} type={visible ? 'text' : 'password'} required
        autoComplete={current ? 'current-password' : 'new-password'}
        minLength={PLATFORM_PASSWORD_LENGTH.min} maxLength={PLATFORM_PASSWORD_LENGTH.max} />
    </label>
    <button type="button" aria-controls={id} aria-pressed={visible} onClick={() => setVisible(!visible)}>
      {visible ? 'Hide' : 'Show'} {label.toLowerCase()}
    </button>
  </div>;
}

function AuthenticatorInput({ label = 'Authenticator code' }: { label?: string }) {
  return <label>{label}<input name="totp" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required autoComplete="one-time-code" /></label>;
}

function SensitiveForm({ operation, target, label, action, children, confirm = false }: {
  operation?: string;
  target?: string;
  label: string;
  action: (state: Message, form: FormData) => Promise<Message>;
  children?: ReactNode;
  confirm?: boolean;
}) {
  const [state, submit, pending] = useActionState(action, { message: '' });
  return <form action={submit} className={styles.securityForm}>
    {operation && <input type="hidden" name="operation" value={operation} />}
    {target && <input type="hidden" name="target" value={target} />}
    {children}
    <PasswordInput name="currentPassword" label="Current password" current />
    <AuthenticatorInput />
    {confirm && <label className={styles.lifecycleConfirmation}><input type="checkbox" name="confirm" value="yes" required /> I confirm this change.</label>}
    <button disabled={pending}>{pending ? 'Verifying…' : label}</button>
    {state.message && <p role="status">{state.message}</p>}
  </form>;
}

function Replacement() {
  const [start, begin, starting] = useActionState(beginPlatformReplacement, { message: '' });
  const [finish, apply, finishing] = useActionState(finishPlatformReplacement, { message: '' });
  return start.qr ? <form action={apply} className={styles.securityForm}>
    <p>Scan the new QR code. Keep your existing authenticator until setup succeeds.</p>
    <Image src={start.qr} alt="New authenticator QR code" width={152} height={152} unoptimized />
    <code aria-label="New authenticator setup key">{start.secret}</code>
    <AuthenticatorInput label="New authenticator code" />
    <button disabled={finishing}>Verify and replace authenticator</button>
    {finish.message && <p role="alert">{finish.message}</p>}
  </form> : <form action={begin} className={styles.securityForm}>
    <p>Your existing authenticator remains active if you leave before completing setup.</p>
    <PasswordInput name="currentPassword" label="Current password" current />
    <AuthenticatorInput />
    <button disabled={starting}>Start authenticator replacement</button>
    {start.message && <p role="status">{start.message}</p>}
  </form>;
}

const permissionLabel = (permission: string) => isModule(permission) ? modules[permission].title + ' view' : 'School lifecycle management';

export function AccountSettings({ data, invites, identity }: {
  data: AccountSettingsData;
  invites: Invite[];
  identity: { id: string; email: string; permissions: string[] };
}) {
  const { owner, admins, transfer } = data;
  return <>
    <Section title="My Account">
      <p className={styles.securityStatus}>Active · Native AAL2 · Verified authenticator</p>
      <p>{identity.email}</p>
      <p className={styles.muted}>{owner ? 'Platform owner' : 'Platform Admin'}</p>
    </Section>
    <Section title="Change Email">
      <SensitiveForm action={managePlatformEmail} operation="begin" label="Send email confirmations">
        <label>New email address<input type="email" name="email" autoComplete="email" required maxLength={254} /></label>
      </SensitiveForm>
      <details><summary>Cancel a pending email change</summary>
        <SensitiveForm action={managePlatformEmail} operation="cancel" label="Cancel email change" />
      </details>
    </Section>
    <Section title="Change Password">
      <p className={styles.muted}>Use a long, unique password or generate one with a password manager.</p>
      <SensitiveForm action={changePlatformPassword} label="Change password">
        <PasswordInput name="newPassword" label="New password" />
        <PasswordInput name="confirmation" label="Confirm password" />
      </SensitiveForm>
    </Section>
    <Section title="Authenticator Management"><Replacement /></Section>
    {owner && <>
      <Section title="Platform Admins">
        <details><summary>Invite a Platform Admin</summary>
          <SensitiveForm action={managePlatformInvite} operation="invite" label="Send invitation" confirm>
            <label>Full name<input name="name" autoComplete="name" required minLength={2} maxLength={120} /></label>
            <label>Email<input type="email" name="email" autoComplete="email" required maxLength={254} /></label>
          </SensitiveForm>
        </details>
        {invites.map(invite => <details key={invite.id}>
          <summary>{invite.display_name} · {invite.email} · {invite.state}</summary>
          {['invited', 'expired'].includes(invite.state) && <>
            <SensitiveForm action={managePlatformInvite} operation="resend" target={invite.id} label="Resend invitation" confirm />
            <SensitiveForm action={managePlatformInvite} operation="revoke" target={invite.id} label="Revoke invitation" confirm />
          </>}
        </details>)}
        {admins.map(admin => <details key={admin.id}>
          <summary>{admin.name || admin.email} · {admin.state}{admin.owner ? ' · Owner' : ''}</summary>
          {admin.name && <p>{admin.email}</p>}
          {!admin.owner && ['active', 'suspended'].includes(admin.state) && <>
            <SensitiveForm action={managePlatformAccount} operation={admin.state === 'active' ? 'suspend' : 'reactivate'}
              target={admin.id} label={admin.state === 'active' ? 'Suspend account' : 'Reactivate account'} confirm />
            <SensitiveForm action={managePlatformAccount} operation="revoke_sessions" target={admin.id}
              label="Revoke this Admin’s sessions" confirm />
          </>}
        </details>)}
      </Section>
      <Section title="Permissions">
        {admins.filter(admin => !admin.owner && ['active', 'suspended'].includes(admin.state)).map(admin => <details key={admin.id}>
          <summary>{admin.name || admin.email}</summary>
          <SensitiveForm action={managePlatformAccount} operation="grant" target={admin.id} label="Save permissions" confirm>
            {identity.permissions.map(permission => <label className={styles.lifecycleConfirmation} key={permission}>
              <input type="checkbox" name="grant" value={permission} defaultChecked={admin.permissions.includes(permission)} /> {permissionLabel(permission)}
            </label>)}
          </SensitiveForm>
        </details>)}
      </Section>
    </>}
    {(owner || transfer) && <Section title="Ownership Transfer">
      {transfer ? <>
        <p>Pending until {dateLabel(transfer.expires_at)} IST.</p>
        {transfer.recipient === identity.id && <p>Acceptance transfers the owner role and signs out both accounts.</p>}
        <SensitiveForm action={managePlatformTransfer} operation={owner ? 'cancel' : 'accept'} target={transfer.id}
          label={owner ? 'Cancel transfer' : 'Accept ownership'} confirm />
      </> : <SensitiveForm action={managePlatformTransfer} operation="begin" label="Request transfer" confirm>
        <label>Active Platform Admin<select name="target" required defaultValue="">
          <option value="" disabled>Select an account</option>
          {admins.filter(admin => !admin.owner && admin.state === 'active').map(admin =>
            <option value={admin.id} key={admin.id}>{admin.name || admin.email}</option>)}
        </select></label>
      </SensitiveForm>}
    </Section>}
    <Section title="Session Management">
      <p>Current session started {dateLabel(data.sessionStarted)} IST.</p>
      <PlatformSessionControls />
    </Section>
    <Section title="Security History">
      {data.history.length ? <ul>{data.history.map(event => <li key={event.id}>
        <time dateTime={event.occurred_at}>{dateLabel(event.occurred_at)} IST</time> · {event.action.replace(/^platform\./, '').replace(/[._]/g, ' ')}
      </li>)}</ul> : <p>No security events to display.</p>}
    </Section>
  </>;
}
