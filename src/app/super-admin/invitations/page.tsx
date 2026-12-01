import { InvitationForm } from './invitation-form';
import styles from '../platform.module.css';

export const metadata = { title: 'Platform Admin invitation', referrer: 'no-referrer' as const };

export default function PlatformInvitationPage() {
  return <main className={styles.auth}>
    <section className={styles.authCard}>
      <h1>Set up your Platform Admin account</h1>
      <InvitationForm />
    </section>
  </main>;
}
