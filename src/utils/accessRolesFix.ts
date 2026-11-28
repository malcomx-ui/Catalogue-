import { pb, formatPocketBaseError } from '../lib/pocketbase';
import { PocketBaseService, resolveBranchMeta, resolveUserRoleMeta } from '../lib/supabase';
import { User } from '../types';

export interface StaffUpdatePayload {
  name?: string;
  full_name?: string;
  roleId?: string;
  role?: string;
  roleTitle?: string;
  branchId?: string;
  branchName?: string;
  branch?: string;
  email?: string;
  password?: string;
  isSuperAdmin?: boolean;
  isBranchAdmin?: boolean;
  isSuspended?: boolean;
  advocateRollNo?: string;
  mustChangePassword?: boolean;
  [key: string]: any;
}

/**
 * Permanently updates a staff member's role and branch assignment in PocketBase `users`.
 */
export async function secureUpdateStaff(
  userId: string,
  updates: StaffUpdatePayload | Partial<User>
): Promise<{ success: boolean; data?: any; error?: string }> {
  try {
    const rawUpdates = updates as any;
    const resolvedName = (rawUpdates.name || rawUpdates.full_name || '').trim();
    const resolvedEmail = (rawUpdates.email || '').trim().toLowerCase();
    const hasRoleChange = rawUpdates.roleId !== undefined || rawUpdates.role !== undefined;
    const roleMeta = hasRoleChange
      ? resolveUserRoleMeta(rawUpdates.role, rawUpdates.roleId, rawUpdates.isSuperAdmin, resolvedEmail)
      : null;

    const hasBranchChange =
      rawUpdates.branchId !== undefined ||
      rawUpdates.branchName !== undefined ||
      rawUpdates.branch !== undefined;
    const bMeta = hasBranchChange
      ? resolveBranchMeta(rawUpdates.branchId, rawUpdates.branchName || rawUpdates.branch)
      : null;

    const serviceRes = await PocketBaseService.updateStaff(userId, {
      ...updates,
      name: resolvedName || updates.name,
      email: resolvedEmail || updates.email,
      role: (roleMeta ? roleMeta.role : updates.role) as any,
      roleId: roleMeta ? roleMeta.roleId : updates.roleId,
      roleTitle: roleMeta
        ? (roleMeta.isCustom ? (updates.roleTitle || roleMeta.roleTitle) : roleMeta.roleTitle)
        : updates.roleTitle,
      isSuperAdmin: roleMeta ? roleMeta.isSuperAdmin : updates.isSuperAdmin,
      isBranchAdmin: roleMeta ? roleMeta.isBranchAdmin : updates.isBranchAdmin,
      branchName: bMeta ? bMeta.name : updates.branchName,
      branchId: bMeta ? bMeta.id : updates.branchId,
    });

    if (pb.authStore.record?.id === userId && pb.authStore.isValid) {
      await pb.collection('users').authRefresh().catch(() => null);
    }

    return serviceRes.success
      ? { success: true, data: serviceRes.data }
      : { success: false, error: serviceRes.error || 'Failed to persist staff changes to PocketBase.' };
  } catch (err: any) {
    console.error('[secureUpdateStaff] Error during staff update:', err);
    return { success: false, error: formatPocketBaseError(err, 'Failed to update staff in PocketBase') };
  }
}

/**
 * Utility to manually trigger session token refresh from PocketBase
 */
export async function refreshUserSession(): Promise<{ success: boolean; role?: string; error?: string }> {
  try {
    if (!pb.authStore.isValid) {
      return { success: false, error: 'No active PocketBase session found.' };
    }
    const authData = await pb.collection('users').authRefresh();
    const currentRole = String(authData?.record?.role || 'Unknown');
    return { success: true, role: currentRole };
  } catch (err: any) {
    return { success: false, error: formatPocketBaseError(err, 'Failed to refresh PocketBase session') };
  }
}
