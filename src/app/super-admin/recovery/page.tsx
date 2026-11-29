import { redirect } from 'next/navigation';
import { platformClient, platformEnabled } from '@/lib/platform/server';
import { verifiedRecoveryIdentity } from '@/lib/staff/recovery-session';
import { PlatformAuth } from '../auth-forms';

export const metadata = { title: 'Platform recovery | BRIGHTCAMP' };
export const dynamic = 'force-dynamic';

export default async function PlatformRecoveryPage({ searchParams }: { searchParams: Promise<{ notice?: string; code?: string }> }) {
  const query = await searchParams;
  if (query.code !== undefined) redirect('/super-admin/recovery?notice=expired');
  const expired = query.notice === 'expired';
  const reset = !expired && platformEnabled() && await platformClient(false, true).then(async client => {
    if (!await verifiedRecoveryIdentity(client)) return false;
    const factor = await client.rpc('platform_recovery_factor');
    return !factor.error && typeof factor.data === 'string';
  }).catch(() => false);
  return <PlatformAuth recovery expired={expired} reset={reset} />;
}
