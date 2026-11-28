import { RecoveryForm } from './recovery-form';
import { staffRequestsEnabled } from '@/lib/staff/server';
import { staffRecoveryClient, verifiedRecoveryIdentity } from '@/lib/staff/recovery-session';
import { redirect } from 'next/navigation';
export const dynamic = 'force-dynamic';
export default async function RecoveryPage({ searchParams }: { searchParams: Promise<{ notice?: string; code?: string }> }) {
  const query = await searchParams;
  if (query.code !== undefined) redirect('/login/staff/recover?notice=expired');
  const expired = query.notice === 'expired';
  const recovery = !expired && staffRequestsEnabled() &&
    await staffRecoveryClient().then(verifiedRecoveryIdentity).catch(() => null);
  return <RecoveryForm recovery={!!recovery} expired={expired} />;
}
