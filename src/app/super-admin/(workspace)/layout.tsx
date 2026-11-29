import type { ReactNode } from 'react';
import { redirect } from 'next/navigation';
import { readPlatformAccess } from '@/lib/platform/server';
import { PlatformShell } from '../platform-shell';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'BRIGHTCAMP Platform' };

export default async function PlatformLayout({ children }: { children: ReactNode }) {
  const access = await readPlatformAccess();
  if (!access) redirect('/super-admin/login');
  return <PlatformShell email={access.identity.email} permissions={access.identity.permissions}>{children}</PlatformShell>;
}
