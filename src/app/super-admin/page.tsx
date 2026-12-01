import { redirect } from 'next/navigation';
import { readPlatformAccess } from '@/lib/platform/server';

export const dynamic = 'force-dynamic';

export default async function SuperAdminPage() {
  const access = await readPlatformAccess();
  if (!access) redirect('/super-admin/login');
  redirect(`/super-admin/${access.identity.permissions.includes('overview') ? 'overview' : access.identity.permissions.find(permission => permission !== 'schools.lifecycle') ?? 'settings'}`);
}
