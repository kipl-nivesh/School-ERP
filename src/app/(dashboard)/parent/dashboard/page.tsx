import { redirect } from 'next/navigation';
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
  const requestedSubscription = query.subscription === '1';
  const subscription = child ? await readPortalSubscription(access.client, child.student_id) : null;
  const restricted = subscription?.allowed === false;
  const showSubscription = restricted || requestedSubscription;
  const data = !child || (subscription?.allowed && !showSubscription)
    ? await readParentModuleData(access, workspace, query.child) : null;

  return (
    <ParentWorkspaceShell
      schoolName={access.identity.school_name}
      guardianName={access.identity.display_name}
      childrenList={access.identity.children}
      selectedChildId={child?.student_id ?? null}
      subscriptionView={showSubscription}
      restricted={restricted}
    >
      {showSubscription ? (
        <SubscriptionPanel key={child?.student_id} subscription={subscription} parent />
      ) : data ? (
        <LiveParentWorkspace identity={access.identity} data={data} />
      ) : <p role="status">Subscription status is unavailable. Refresh to try again.</p>}
    </ParentWorkspaceShell>
  );
}
