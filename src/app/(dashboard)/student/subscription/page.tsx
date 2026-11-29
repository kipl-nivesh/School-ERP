import Link from 'next/link';
import { redirect } from 'next/navigation';
import { logoutStudent } from '@/app/login/student/actions';
import { SubscriptionPanel } from '@/components/workspaces/subscription-panel';
import { studentPortalRequestsEnabled } from '@/lib/student/request-policy';
import { readPortalSubscription } from '@/lib/subscription/portal';
import { createServerSupabaseClient } from '@/lib/supabase/server';

export const metadata = { title: 'Student subscription | BRIGHTCAMP' };
export const dynamic = 'force-dynamic';

export default async function StudentSubscriptionPage() {
  if (!studentPortalRequestsEnabled()) redirect('/login/student');
  const client = await createServerSupabaseClient({ httpOnlyCookies: true });
  const subscription = await readPortalSubscription(client);
  if (!subscription) redirect('/login/student');

  return <main>
    <SubscriptionPanel subscription={subscription} />
    <nav aria-label="Student account">
      {subscription.allowed && <Link href="/student/dashboard">Back to dashboard</Link>}
      <form action={logoutStudent}><button type="submit">Sign out</button></form>
    </nav>
  </main>;
}
