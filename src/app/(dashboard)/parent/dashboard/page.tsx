import { redirect } from 'next/navigation';
import Link from 'next/link';
import { SubscriptionPanel } from '@/components/workspaces/subscription-panel';
import { readPortalSubscription } from '@/lib/subscription/portal';
import { ParentWorkspaceShell } from '@/components/workspaces/parent-workspace-shell';
import { LiveParentWorkspace } from '@/components/workspaces/live-parent-workspace';
import { resolveParentWorkspace } from '@/lib/parent/parent-workspace';
import { getParentPortalAccess, readParentModuleData, resolveSelectedChild } from '@/lib/parent/server';

export const metadata = { title: 'Parent Portal | Brightcamp School ERP' };
export const dynamic = 'force-dynamic';

export default async function ParentDashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ workspace?: string | string[]; child?: string | string[]; subscription?: string }>;
}) {
  const access = await getParentPortalAccess();
  if (!access) {
    redirect('/login/parent');
  }

  const query = await searchParams;
  const workspace = resolveParentWorkspace(query.workspace);
  const { child } = resolveSelectedChild(access.identity, query.child);
  const subscription = child ? await readPortalSubscription(access.client, child.student_id) : null;
  const showSubscription = !!subscription && (!subscription.allowed || query.subscription === '1');
  const data = !child || (subscription?.allowed && !showSubscription)
    ? await readParentModuleData(access, workspace, query.child) : null;

  return (
    <ParentWorkspaceShell
      schoolName={access.identity.school_name}
      guardianName={access.identity.display_name}
      childrenList={access.identity.children}
      selectedChildId={child?.student_id ?? null}
    >
      {showSubscription && subscription ? (
        <>
          <SubscriptionPanel key={subscription.studentId} subscription={subscription} />
          {subscription.allowed && <Link href={`/parent/dashboard?child=${subscription.studentId}`}>Back to dashboard</Link>}
        </>
      ) : data ? (
        <>
          {child && <Link href={`/parent/dashboard?child=${child.student_id}&subscription=1`}>Subscription and payment history</Link>}
          <LiveParentWorkspace identity={access.identity} data={data} />
        </>
      ) : <p role="status">Subscription status is unavailable. Refresh to try again.</p>}
    </ParentWorkspaceShell>
  );
}
