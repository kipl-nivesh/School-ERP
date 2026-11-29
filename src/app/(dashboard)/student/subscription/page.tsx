import { redirect } from 'next/navigation';
import { StudentWorkspaceShell } from '@/components/workspaces/student-workspace-shell';
import { getStudentPortalAccess } from '@/lib/student/live-dashboard';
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

  const access = subscription.allowed ? await getStudentPortalAccess() : null;
  return (
    <StudentWorkspaceShell
      schoolName={access?.identity.school_name}
      studentName={subscription.studentName}
      registration={subscription.registration}
      subscriptionView
      restricted={!subscription.allowed}
    >
      <SubscriptionPanel subscription={subscription} />
    </StudentWorkspaceShell>
  );
}
