import {
  getEffectiveUser,
  isUserAdmin,
  canUserModifyCase,
  resolveBranchId,
  resolveBranchMeta,
} from '../lib/supabase';
import { showCleanMessage } from '../utils/notification';

export const DEFAULT_HQ_BRANCH_ID = 'kla-hq';
export const DEFAULT_HQ_BRANCH_NAME = 'Kampala Central (Head Office)';

/**
 * Resolves the authoritative branch_id & branch_name for a litigation case write.
 * - Allows super_admin, admin, partner, and managing_partner roles to create/edit/save
 *   even when user.branch_id is missing on their profile.
 * - Defaults to the selected case branch or 'Kampala Central (Head Office)'.
 */
export function resolveCaseBranchForSave(caseData: any, userProfile?: any): {
  branchId: string;
  branchName: string;
  isGlobalBypass: boolean;
} {
  const effectiveUser = getEffectiveUser(userProfile);
  const role = String(effectiveUser?.role || '').toLowerCase().trim();
  const isGlobalBypass =
    isUserAdmin(effectiveUser) ||
    ['super_admin', 'superadmin', 'partner', 'managing_partner'].includes(role) ||
    Boolean(effectiveUser?.isSuperAdmin || (effectiveUser as any)?.is_super_admin);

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

    const res = await fetch('/api/cases', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...newCaseData,
        branchId,
        branchName: newCaseData?.branch_name || newCaseData?.branchName || branchName,
        branch_id: branchId,
        branch_name: newCaseData?.branch_name || newCaseData?.branchName || branchName,
      }),
    });

    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
      showCleanMessage(`An error occurred: ${json?.error || 'Failed to save case.'}`, 'error');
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
 * Updates an existing case record in PostgreSQL via PUT /api/cases/:id.
 */
export async function handleSecureUpdate(caseId: string, updates: any, userProfile?: any, existingCase?: any): Promise<boolean> {
  try {
    const effectiveUser = getEffectiveUser(userProfile);
    const { branchId, branchName, isGlobalBypass } = resolveCaseBranchForSave(updates, effectiveUser);
    if (!isGlobalBypass) {
      if (existingCase && !canUserModifyCase(effectiveUser, existingCase)) {
        showCleanMessage(
          `View-Only Access: You can only edit cases belonging to your assigned branch (${effectiveUser.branchName || 'your station'}).`,
          'warning'
        );
        return false;
      }
      if ((updates?.branch_id || updates?.branchId || updates?.branch_name || updates?.branchName || updates?.branch) && !canUserModifyCase(effectiveUser, updates)) {
        showCleanMessage(
          `Permission Denied: You cannot move or modify cases outside your assigned branch (${effectiveUser.branchName || 'your station'}).`,
          'warning'
        );
        return false;
      }
    }

    const payload: any = {
      ...updates,
      updated_at: new Date().toISOString(),
    };
    if (updates?.branch_id || updates?.branchId || updates?.branch_name || updates?.branchName || updates?.branch) {
      payload.branch_id = branchId;
      payload.branch_name = branchName;
      payload.branchId = branchId;
      payload.branchName = branchName;
    }
    delete payload.id;

    const res = await fetch(`/api/cases/${encodeURIComponent(caseId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
      showCleanMessage(`An error occurred: ${json?.error || 'Failed to update case.'}`, 'error');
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
