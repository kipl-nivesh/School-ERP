import { isPermissionId, type PermissionId } from '@/lib/auth/permissions';

export function isDelegableAdminPermission(value: unknown): value is PermissionId {
  return isPermissionId(value) && !value.startsWith('security.') && !value.startsWith('children.') &&
    (!value.startsWith('dashboard.') || value === 'dashboard.admin.view');
}

export type AdditionalAdminDirectory = {
  permissions: PermissionId[];
  entries: {
    id: string;
    name: string;
    email: string;
    status: 'pending' | 'expired' | 'revoked' | 'accepted';
    account: 'active' | 'suspended' | 'revoked' | null;
    permissions: PermissionId[];
    mfa_enrolled: boolean;
  }[];
};

export type AdditionalAdminState = { ok: boolean; message: string; recoveryLink?: string };
