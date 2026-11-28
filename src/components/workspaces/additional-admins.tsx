'use client';

import { useActionState } from 'react';
import { manageAdditionalAdmin } from '@/app/staff/additional-admin-actions';
import type { AdditionalAdminDirectory } from '@/lib/staff/additional-admin-contracts';
import styles from './staff-directory.module.css';

function PermissionFields({ options, selected = [] }: {
  options: string[];
  selected?: string[];
}) {
  return (
    <fieldset className={styles.adminPermissions}>
      <legend>School access</legend>
      <p>Dashboard access is included.</p>
      {options.filter(permission => permission !== 'dashboard.admin.view').map(permission => (
        <label key={permission}>
          <input type="checkbox" name="permission" value={permission} defaultChecked={selected.includes(permission)} />
          {' '}{permission}
        </label>
      ))}
    </fieldset>
  );
}

function AdminAccount({ entry, permissions }: {
  entry: AdditionalAdminDirectory['entries'][number];
  permissions: AdditionalAdminDirectory['permissions'];
}) {
  const [state, action, pending] = useActionState(manageAdditionalAdmin, { ok: false, message: '' });
  return (
    <li className={styles.adminAccount}>
      <strong>{entry.name}</strong> · {entry.email}
      <p>Invitation {entry.status}{entry.account && (' · Account ' + entry.account + ' · ' + (entry.mfa_enrolled ? 'TOTP enrolled' : 'TOTP setup pending'))}</p>
      <form action={action}>
        <input type="hidden" name="id" value={entry.id} />
        {(entry.status === 'pending' || entry.status === 'expired') && (
          <div className={styles.adminButtons}>
            <button className={styles.btnFilter} name="intent" value="resend" disabled={pending}>Resend invitation</button>
            <button className={styles.btnFilter} name="intent" value="revoke" disabled={pending}>Revoke invitation</button>
          </div>
        )}
        {(entry.account === 'active' || entry.account === 'suspended') && (
          <div className={styles.adminButtons}>
            <button className={styles.btnFilter} name="intent" value={entry.account === 'active' ? 'suspend' : 'reactivate'} disabled={pending}>
              {entry.account === 'active' ? 'Suspend' : 'Reactivate'}
            </button>
            {entry.account === 'active' && <button className={styles.btnFilter} name="intent" value="recovery" disabled={pending}>Start credential recovery</button>}
          </div>
        )}
      </form>
      {(entry.account === 'active' || entry.account === 'suspended') && (
        <details>
          <summary>Edit school access</summary>
          <form action={action}>
            <input type="hidden" name="id" value={entry.id} />
            <PermissionFields options={permissions} selected={entry.permissions} />
            <button className={styles.btnFilter} name="intent" value="permissions" disabled={pending}>Save permissions</button>
          </form>
        </details>
      )}
      {state.message && <p role="status">{state.message}</p>}
      {state.recoveryLink && <a href={state.recoveryLink}>Open staff recovery page</a>}
    </li>
  );
}

export function AdditionalAdmins({ directory }: { directory: AdditionalAdminDirectory }) {
  const [state, action, pending] = useActionState(manageAdditionalAdmin, { ok: false, message: '' });
  return (
    <section className={styles.container} aria-labelledby="additional-admins">
      <h2 className={styles.title} id="additional-admins">School Admin accounts</h2>
      <details>
        <summary>Add School Admin</summary>
        <form action={action} className={styles.filterGroup}>
          <label>Name <input className={styles.filterInput} name="name" required minLength={2} maxLength={160} /></label>
          <label>Email <input className={styles.filterInput} name="email" type="email" required maxLength={254} /></label>
          <PermissionFields options={directory.permissions} />
          <button className={styles.btnAddStaff} name="intent" value="invite" disabled={pending}>Send Admin invitation</button>
        </form>
        {state.message && <p role="status">{state.message}</p>}
      </details>
      {directory.entries.length ? (
        <ul className={styles.adminAccounts}>
          {directory.entries.map(entry => <AdminAccount key={entry.id} entry={entry} permissions={directory.permissions} />)}
        </ul>
      ) : <p className={styles.subtitle}>No additional School Admin invitations yet.</p>}
    </section>
  );
}
