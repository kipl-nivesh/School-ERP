import 'server-only';
import type { createServerSupabaseClient } from '@/lib/supabase/server';
import { isStaffUuid } from '@/lib/staff/contracts';

export type PortalSubscription = {
  studentId: string;
  studentName: string;
  registration: string;
  allowed: boolean;
  status: 'trial_active' | 'subscription_active' | 'expired' | 'suspended' | 'unregistered';
  expiresAt: string | null;
  timezone: string | null;
  history: { id: string; plan: 'daily' | 'monthly'; amountPaise: number; status: string; createdAt: string }[];
};

export async function readPortalSubscription(
  client: Awaited<ReturnType<typeof createServerSupabaseClient>>,
  student?: string,
): Promise<PortalSubscription | null> {
  const { data, error } = await client.rpc('read_portal_subscription', { p_student: student ?? null });
  if (error || !data || !isStaffUuid(data.studentId) || (student && data.studentId !== student) ||
      typeof data.allowed !== 'boolean' || typeof data.studentName !== 'string' ||
      typeof data.registration !== 'string' || !Array.isArray(data.history) ||
      !['trial_active', 'subscription_active', 'expired', 'suspended', 'unregistered'].includes(data.status)) return null;
  return data as PortalSubscription;
}
