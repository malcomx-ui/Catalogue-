import {
  PocketBaseService,
  getEffectiveUser,
  isUserAdmin,
  isManagingPartnerUser,
  isJanetKemigisaUser,
  canUserModifyCase,
  isProgressiveNotesOnlyCaseUpdate,
  resolveBranchId,
  resolveBranchMeta,
} from '../lib/supabase';
import { showCleanMessage } from '../utils/notification';

export const DEFAULT_HQ_BRANCH_ID = 'kla-hq';
export const DEFAULT_HQ_BRANCH_NAME = 'Kampala Central (Head Office)';

/**
 * Resolves the authoritative branch_id & branch_name for a litigation case write.
 * - Allows super_admin, admin, and partner roles to create/edit/save
 *   even when user.branch_id is missing on their profile.
 * - Excludes managing_partner (firm-wide read, case notes, and export only).
 * - Defaults to the selected case branch or 'Kampala Central (Head Office)'.
 */
export function resolveCaseBranchForSave(caseData: any, userProfile?: any): {
  branchId: string;
  branchName: string;
  isGlobalBypass: boolean;
} {
  const effectiveUser = getEffectiveUser(userProfile);
  const role = String(effectiveUser?.role || '').toLowerCase().trim();
  const isJanetScoped = isJanetKemigisaUser(effectiveUser);
  const isGlobalBypass =
    !isManagingPartnerUser(effectiveUser) &&
    !isJanetScoped &&
    (isUserAdmin(effectiveUser) ||
      ['super_admin', 'superadmin', 'partner'].includes(role) ||
      Boolean(effectiveUser?.isSuperAdmin || (effectiveUser as any)?.is_super_admin));

  const rawCaseBranchName =
    caseData?.branchName ||
    caseData?.branch_name ||
    caseData?.branch ||
    '';
  const rawCaseBranchId = caseData?.branchId || caseData?.branch_id || '';

  const rawUserBranchName =
    effectiveUser?.branchName ||
    (effectiveUser as any)?.branch_name ||
    (effectiveUser as any)?.branch ||
    '';
  const rawUserBranchId =
    effectiveUser?.branchId ||
    (effectiveUser as any)?.branch_id ||
    '';

  if (isGlobalBypass) {
    const chosenName =
      String(rawCaseBranchName || '').trim() ||
      String(rawUserBranchName || '').trim() ||
      DEFAULT_HQ_BRANCH_NAME;
    const chosenId = resolveBranchId(
      rawCaseBranchId || (!rawCaseBranchName ? rawUserBranchId : '') || DEFAULT_HQ_BRANCH_ID,
      chosenName
    );
    const meta = resolveBranchMeta(chosenId, chosenName);
    return {
      branchId: chosenId || DEFAULT_HQ_BRANCH_ID,
      branchName: rawCaseBranchName ? chosenName : meta.name || DEFAULT_HQ_BRANCH_NAME,
      isGlobalBypass: true,
    };
  }

  const staffBranchName =
    String(rawUserBranchName || '').trim() ||
    String(rawCaseBranchName || '').trim() ||
    DEFAULT_HQ_BRANCH_NAME;
  const staffBranchId = resolveBranchId(
    rawUserBranchId || rawCaseBranchId || DEFAULT_HQ_BRANCH_ID,
    staffBranchName
  );

  return {
    branchId: staffBranchId || DEFAULT_HQ_BRANCH_ID,
    branchName: staffBranchName || DEFAULT_HQ_BRANCH_NAME,
    isGlobalBypass: false,
  };
}

/**
 * Inserts a new case record into PostgreSQL via POST /api/cases.
 */
export async function handleSecureInsert(newCaseData: any, userProfile?: any): Promise<boolean> {
  try {
    const effectiveUser = getEffectiveUser(userProfile);
    if (isManagingPartnerUser(effectiveUser)) {
      showCleanMessage(
        'Read-Only Case Access: Managing Partner can view all cases, add case notes, and export case lists, but cannot add new cases.',
        'warning'
      );
      return false;
    }

    const { branchId, branchName, isGlobalBypass } = resolveCaseBranchForSave(newCaseData, effectiveUser);
    if (!branchId?.trim() || !branchName?.trim()) {
      showCleanMessage(
        'Active Branch Required: Unable to resolve an active branch for this case.',
        'error'
      );
      return false;
    }
    if (!isGlobalBypass && (newCaseData?.branch_id || newCaseData?.branchId || newCaseData?.branch_name || newCaseData?.branchName || newCaseData?.branch)) {
      if (!canUserModifyCase(effectiveUser, newCaseData)) {
        showCleanMessage(
          `Permission Denied: You can only add cases belonging to your assigned branch (${effectiveUser.branchName || 'your station'}).`,
          'warning'
        );
        return false;
      }
    }

    const saved = await PocketBaseService.insertCase({
      ...newCaseData,
      branchId,
      branchName: newCaseData?.branch_name || newCaseData?.branchName || branchName,
    });

    if (!saved) {
      showCleanMessage('Failed to save case record to PocketBase.', 'error');
      return false;
    }

    showCleanMessage('Success! Record saved securely.', 'success');
    return true;
  } catch (err: any) {
    console.error('Exception in handleSecureInsert:', err);
    showCleanMessage(`An unexpected error occurred: ${err?.message || err}`, 'error');
    return false;
  }
}

/**
 * Updates an existing case record in PocketBase.
 */
export async function handleSecureUpdate(caseId: string, updates: any, userProfile?: any, existingCase?: any): Promise<boolean> {
  try {
    const effectiveUser = getEffectiveUser(userProfile);
    const isMp = isManagingPartnerUser(effectiveUser);
    if (isMp && !isProgressiveNotesOnlyCaseUpdate(updates)) {
      showCleanMessage(
        'Read-Only Case Access: Managing Partner can add case notes but cannot edit case records.',
        'warning'
      );
      return false;
    }

    const { branchId, branchName, isGlobalBypass } = resolveCaseBranchForSave(updates, effectiveUser);
    const isJanetScoped = isJanetKemigisaUser(effectiveUser);
    if (!isGlobalBypass && !isMp) {
      if (existingCase && !canUserModifyCase(effectiveUser, existingCase)) {
        showCleanMessage(
          isJanetScoped
            ? 'View-Only Access: You can only edit or update cases belonging to the Kampala branch.'
            : `View-Only Access: You can only edit cases belonging to your assigned branch (${effectiveUser.branchName || 'your station'}).`,
          'warning'
        );
        return false;
      }
      if ((updates?.branch_id || updates?.branchId || updates?.branch_name || updates?.branchName || updates?.branch || updates?.assigned_branch) && !canUserModifyCase(effectiveUser, updates)) {
        showCleanMessage(
          isJanetScoped
            ? 'Permission Denied: You can only edit or update cases belonging to the Kampala branch.'
            : `Permission Denied: You cannot move or modify cases outside your assigned branch (${effectiveUser.branchName || 'your station'}).`,
          'warning'
        );
        return false;
      }
    }

    const payload: any = {
      ...updates,
    };
    if (!isMp && (updates?.branch_id || updates?.branchId || updates?.branch_name || updates?.branchName || updates?.branch)) {
      payload.branchId = branchId;
      payload.branchName = branchName;
    }
    delete payload.id;

    const updated = await PocketBaseService.updateCase(caseId, payload, existingCase);
    if (!updated) {
      showCleanMessage('Failed to update case record.', 'error');
      return false;
    }

    showCleanMessage('Success! Case updated securely.', 'success');
    return true;
  } catch (err: any) {
    console.error('Exception in handleSecureUpdate:', err);
    showCleanMessage(`An unexpected error occurred: ${err?.message || err}`, 'error');
    return false;
  }
}

// Attach to window object for direct browser console execution
if (typeof window !== 'undefined') {
  (window as any).handleSecureInsert = handleSecureInsert;
}

export { showCleanMessage };
export default handleSecureInsert;
