import { redirect } from 'next/navigation';
import { readPlatformAccess } from '@/lib/platform/server';
import { PlatformAuth } from '../auth-forms';

export const metadata = { title: 'Super Admin sign-in | BRIGHTCAMP' };
export const dynamic = 'force-dynamic';

export default async function PlatformLoginPage() {
  if (await readPlatformAccess()) redirect('/super-admin');
  return <PlatformAuth />;
}
