export interface UserProfile {
  id?: string | null;
  name?: string | null;
  email?: string | null;
  role?: string | null;
  roleId?: string | null;
  roleTitle?: string | null;
  branchId?: string | null;
  branchName?: string | null;
  isSuperAdmin?: boolean;
  isBranchAdmin?: boolean;
  isSuspended?: boolean;
  is_suspended?: boolean;
  hasUserAccount?: boolean;
  has_user_account?: boolean;
  isSystemUser?: boolean;
  is_system_user?: boolean;
  isLevel1Approver?: boolean;
  is_level1_approver?: boolean;
  isLevel2Approver?: boolean;
  is_level2_approver?: boolean;
  isFinalApprover?: boolean;
  is_final_approver?: boolean;
  source?: string;
  userId?: string | null;
  user_id?: string | null;
  can_import_mortgages?: boolean;
  canImportMortgages?: boolean;
  permissions?: {
    can_import_mortgages?: boolean;
    canImportMortgages?: boolean;
    canBulkImport?: boolean;
  };
}

const CANONICAL_BRANCH_NAMES: Record<string, string> = {
  'kla-hq': 'Kampala Central (Head Office)',
  'ftp-reg': 'Fort Portal Regional Office',
  'mbr-reg': 'Mbarara Regional Office',
  'msk-reg': 'Masaka Regional Office',
  'jnj-reg': 'Jinja Regional Office',
  'glu-reg': 'Gulu Regional Office',
  'msn-reg': 'Masindi Regional Office',
};

function normalizeBranchIdLocal(branchId?: string, branchName?: string): string {
  const cleanId = String(branchId || '').trim().toLowerCase();
  if (cleanId && (CANONICAL_BRANCH_NAMES[cleanId] || cleanId.startsWith('br-'))) {
    return cleanId;
  }
  const clean = `${branchName || ''} ${branchId || ''}`.toLowerCase();
  if (clean.includes('fort') || clean.includes('portal')) return 'ftp-reg';
  if (clean.includes('gulu')) return 'glu-reg';
  if (clean.includes('jinja')) return 'jnj-reg';
  if (clean.includes('kampala') || clean.includes('head office') || clean.includes('hq')) return 'kla-hq';
  if (clean.includes('masaka')) return 'msk-reg';
  if (clean.includes('masindi')) return 'msn-reg';
  if (clean.includes('mbarara')) return 'mbr-reg';
  return cleanId;
}

function normalizeBranchLabelLocal(val?: string | null): string {
  return String(val || '')
    .toLowerCase()
    .replace(/\bregional office\b/g, '')
    .replace(/\bhead office\b/g, '')
    .replace(/\boffice\b/g, '')
    .replace(/\bbranch\b/g, '')
    .replace(/[()]/g, '')
    .trim();
}

/**
 * Checks if user is the Managing Partner (`managing_partner`)
 */
export function isManagingPartner(user: UserProfile | null | undefined): boolean {
  if (!user) return false;
  const role = String(user.role || '').toLowerCase().trim();
  const roleId = String(user.roleId || (user as any).role_id || '').toLowerCase().trim();
  const title = String(user.roleTitle || (user as any).role_title || '').toLowerCase().trim();
  const email = String(user.email || '').toLowerCase().trim();
  if (email === 'infosightug@gmail.com') return false;
  return Boolean(
    email === 'charlesmuhumuza@mkadvocates.ug' ||
      role === 'managing_partner' ||
      role === 'managing-partner' ||
      roleId === 'role-managing-partner' ||
      roleId === 'managing_partner' ||
      title === 'managing partner'
  );
}

/**
 * Checks if user has firm-wide executive / global visibility
 * (`super_admin`, `managing_partner`, `partner`, `system_admin`, or unrestricted `admin`).
 */
export function isSystemAdmin(user: UserProfile | null | undefined): boolean {
  if (!user) return false;
  const role = String(user.role || '').toLowerCase().trim();
  const roleId = String(user.roleId || (user as any).role_id || '').toLowerCase().trim();
  const title = String(user.roleTitle || (user as any).role_title || '').toLowerCase().trim();
  const email = String(user.email || '').toLowerCase().trim();

  if (
    email === 'infosightug@gmail.com' ||
    email === 'charlesmuhumuza@mkadvocates.ug' ||
    user.isSuperAdmin ||
    (user as any).is_super_admin ||
    roleId === 'system_admin' ||
    roleId === 'role-super-admin' ||
    roleId === 'role-managing-partner' ||
    roleId === 'role-partner' ||
    role === 'super_admin' ||
    role === 'superadmin' ||
    role === 'system_admin' ||
    role === 'partner' ||
    role === 'managing_partner' ||
    title === 'managing partner'
  ) {
    return true;
  }

  if (
    role === 'administration_finance' ||
    role === 'administration-finance' ||
    role === 'finance_admin' ||
    role === 'finance-admin' ||
    role === 'finance_administration' ||
    role === 'finance-administration' ||
    role === 'admin_finance_assistant' ||
    role === 'admin-finance-assistant' ||
    role === 'finance_assistant' ||
    role === 'finance-assistant' ||
    roleId === 'role-administration-finance' ||
    roleId === 'administration_finance' ||
    roleId === 'role-finance-admin' ||
    roleId === 'role_finance_admin' ||
    roleId === 'finance_admin' ||
    roleId === 'finance_administration' ||
    roleId === 'role-admin-finance-assistant' ||
    roleId === 'admin_finance_assistant' ||
    roleId === 'role-finance-assistant' ||
    roleId === 'finance_assistant' ||
    (title.includes('finance') && title.includes('assistant')) ||
    (title.includes('finance') && title.includes('administration')) ||
    title === 'finance_admin' ||
    title === 'finance-admin'
  ) {
    return false;
  }

  const explicitBranchAdmin = Boolean(
    user.isBranchAdmin ||
    (user as any).is_branch_admin ||
    role === 'branch_admin' ||
    role === 'office_admin' ||
    roleId === 'role-admin' ||
    roleId === 'branch_admin'
  );
  if (explicitBranchAdmin) return false;

  return role === 'admin';
}

/**
 * Strictly identifies technical Super Administrators (IT Coordinator / `super_admin`) ONLY.
 * Excludes `managing_partner`, `partner`, `branch_admin`, `admin_finance_assistant`, and `finance_assistant`.
 */
export function isStrictSuperAdmin(user: UserProfile | null | undefined): boolean {
  if (!user) return false;
  const email = String(user.email || '').toLowerCase().trim();
  if (email === 'infosightug@gmail.com') return true;
  if (isManagingPartner(user)) return false;

  const role = String(user.role || '').toLowerCase().trim().replace(/[\s-]+/g, '_');
  const roleId = String(user.roleId || (user as any).role_id || '')
    .toLowerCase()
    .trim()
    .replace(/[\s-]+/g, '_');

  if (
    role === 'super_admin' ||
    role === 'superadmin' ||
    role === 'system_admin' ||
    roleId === 'role_super_admin' ||
    roleId === 'super_admin' ||
    roleId === 'system_admin'
  ) {
    return true;
  }

  if (user.isSuperAdmin === true || (user as any).is_super_admin === true) {
    const nonSuperRoles = new Set([
      'managing_partner',
      'role_managing_partner',
      'partner',
      'role_partner',
      'branch_admin',
      'office_admin',
      'administration_finance',
      'role_administration_finance',
      'finance_admin',
      'role_finance_admin',
      'finance_administration',
      'admin_finance_assistant',
      'role_admin_finance_assistant',
      'finance_assistant',
      'team_lead',
      'lawyer',
      'advocate',
      'clerk',
      'hr_manager',
    ]);
    return !nonSuperRoles.has(role) && !nonSuperRoles.has(roleId);
  }

  return false;
}

export const IMPORT_MORTGAGES_AUTHORIZED_EMAILS = ['phionaadoch@mkadvocates.ug'];

/**
 * Permission guard for Bulk Mortgage Import:
 * Allowed ONLY for `super_admin` or users with explicit `can_import_mortgages` permission
 * (explicitly including authorized staff email phionaadoch@mkadvocates.ug).
 */
export function canImportMortgages(
  user: UserProfile | null | undefined,
  rolePermissions?: { can_import_mortgages?: boolean; canImportMortgages?: boolean; canBulkImport?: boolean } | null
): boolean {
  if (!user) return false;
  if (isStrictSuperAdmin(user)) return true;

  const cleanEmail = String(user.email || '').trim().toLowerCase();
  if (IMPORT_MORTGAGES_AUTHORIZED_EMAILS.includes(cleanEmail)) {
    return true;
  }

  const explicitUserPerm = Boolean(
    user.can_import_mortgages ||
    user.canImportMortgages ||
    (user as any).user_metadata?.can_import_mortgages ||
    user.permissions?.can_import_mortgages ||
    user.permissions?.canImportMortgages
  );
  if (explicitUserPerm) return true;

  return Boolean(
    rolePermissions?.can_import_mortgages ||
    rolePermissions?.canImportMortgages
  );
}

/**
 * Backward-compatible alias for isSystemAdmin
 */
export const isSuperAdmin = isSystemAdmin;

/**
 * Checks if user is strictly an Admin & Finance Assistant (`admin_finance_assistant`)
 * (View-all branches; Add/Edit/Delete strictly scoped to assigned branch; permanent HR & leave/requisition admin)
 */
export function isAdminFinanceAssistant(user: UserProfile | null | undefined): boolean {
  if (!user || isSystemAdmin(user)) return false;
  const role = String(user.role || '').toLowerCase().trim();
  const roleId = String(user.roleId || (user as any).role_id || '').toLowerCase().trim();
  const title = String(user.roleTitle || (user as any).role_title || '').toLowerCase().trim();
  if (
    role === 'finance_assistant' ||
    role === 'finance-assistant' ||
    roleId === 'role-finance-assistant' ||
    roleId === 'finance_assistant'
  ) {
    return false;
  }
  return Boolean(
    role === 'administration_finance' ||
    role === 'administration-finance' ||
    role === 'finance_admin' ||
    role === 'finance-admin' ||
    role === 'finance_administration' ||
    role === 'finance-administration' ||
    role === 'admin_finance_assistant' ||
    role === 'admin-finance-assistant' ||
    roleId === 'role-administration-finance' ||
    roleId === 'administration_finance' ||
    roleId === 'role-finance-admin' ||
    roleId === 'role_finance_admin' ||
    roleId === 'finance_admin' ||
    roleId === 'finance_administration' ||
    roleId === 'role-admin-finance-assistant' ||
    roleId === 'admin_finance_assistant' ||
    (title.includes('admin') && title.includes('finance') && title.includes('assistant')) ||
    (title.includes('finance') && title.includes('administration')) ||
    title === 'finance_admin' ||
    title === 'finance-admin'
  );
}

/**
 * Checks if user is a Finance Assistant (`finance_assistant`)
 * (Firm-wide finance/requisition approvals, disbursed financial report, and firm-wide aggregate statistics
 * across all branches regardless of attached branch, without individual case details;
 * HR Management unlocked only when Admin & Finance Assistant is on leave).
 */
export function isFinanceAssistant(user: UserProfile | null | undefined): boolean {
  if (!user || isSystemAdmin(user) || isAdminFinanceAssistant(user)) return false;
  const role = String(user.role || '').toLowerCase().trim();
  const roleId = String(user.roleId || (user as any).role_id || '').toLowerCase().trim();
  const title = String(user.roleTitle || (user as any).role_title || '').toLowerCase().trim();
  return Boolean(
    role === 'finance_assistant' ||
    role === 'finance-assistant' ||
    roleId === 'role-finance-assistant' ||
    roleId === 'finance_assistant' ||
    (!title.includes('admin') && title.includes('finance') && title.includes('assistant'))
  );
}

/**
 * Returns true if the user is either an `admin_finance_assistant` or a `finance_assistant`.
 */
export function isAnyFinanceAssistant(user: UserProfile | null | undefined): boolean {
  return isAdminFinanceAssistant(user) || isFinanceAssistant(user);
}

/**
 * Returns false for `finance_assistant` (who has firm-wide aggregate statistics and financial reports
 * without individual case record details), and true for all other authorized firm roles.
 */
export function canViewIndividualCaseDetails(user: UserProfile | null | undefined): boolean {
  if (!user) return false;
  if (isFinanceAssistant(user)) return false;
  return true;
}

/**
 * Checks if user is strictly a Branch Administrator (restricted to their branch)
 */
export function isBranchAdmin(user: UserProfile | null | undefined): boolean {
  if (!user || isSystemAdmin(user) || isAnyFinanceAssistant(user)) return false;
  const role = String(user.role || '').toLowerCase().trim();
  const roleId = String(user.roleId || (user as any).role_id || '').toLowerCase().trim();
  return Boolean(
    user.isBranchAdmin ||
    (user as any).is_branch_admin ||
    roleId === 'branch_admin' ||
    roleId === 'role-admin' ||
    role === 'branch_admin' ||
    role === 'office_admin'
  );
}

/**
 * Checks whether user can view firm-wide data across all branches
 */
export function canViewAllBranches(user: UserProfile | null | undefined): boolean {
  if (!user) return false;
  if (isSystemAdmin(user) || isAnyFinanceAssistant(user)) return true;
  const role = String(user.role || '').toLowerCase().trim();
  const roleId = String(user.roleId || (user as any).role_id || '').toLowerCase().trim();
  return (
    role === 'lawyer' ||
    role === 'advocate' ||
    role === 'team_lead' ||
    roleId === 'role-advocate' ||
    roleId === 'role-team-lead'
  );
}

/**
 * Checks whether user can add, edit, or delete a record (case or mortgage) in the given branch
 * - `super_admin` and `admin`: unrestricted across all branches
 * - `finance_assistant`: cannot add/edit/delete individual case records
 * - `admin_finance_assistant` and branch staff: strictly limited to their assigned branch
 */
export function canModifyRecordInBranch(
  user: UserProfile | null | undefined,
  recordBranch?: { branchId?: string; branch_id?: string; branchName?: string; branch_name?: string; branch?: string } | string | null
): boolean {
  if (!user) return false;
  if (isFinanceAssistant(user)) return false;
  if (isSystemAdmin(user)) return true;

  const userBranchId = String(user.branchId || (user as any).branch_id || '').trim();
  const userBranchName = String(user.branchName || (user as any).branch_name || (user as any).branch || '').trim();

  const recId =
    typeof recordBranch === 'string'
      ? ''
      : String(recordBranch?.branchId || recordBranch?.branch_id || '').trim();
  const recName =
    typeof recordBranch === 'string'
      ? recordBranch.trim()
      : String(recordBranch?.branchName || recordBranch?.branch_name || recordBranch?.branch || '').trim();

  if (!recId && !recName) return false;
  if (!userBranchId && !userBranchName) return false;

  if (userBranchId && recId && userBranchId.toLowerCase() === recId.toLowerCase()) {
    return true;
  }

  const canonicalUser = normalizeBranchIdLocal(userBranchId, userBranchName);
  const canonicalRec = normalizeBranchIdLocal(recId, recName);
  if (canonicalUser && canonicalRec && canonicalUser === canonicalRec) {
    return true;
  }

  const normUser = normalizeBranchLabelLocal(userBranchName || userBranchId);
  const normRec = normalizeBranchLabelLocal(recName || recId);
  return Boolean(normUser && normRec && normUser === normRec);
}

/**
 * Checks whether user can create, edit, or delete a case record.
 * - `super_admin` and non-MP `admin`/`partner`: permitted across all branches
 * - `managing_partner`: firm-wide read + case notes + export only (cannot add, edit, or delete cases)
 * - `finance_assistant`: cannot access/modify individual case records
 * - branch staff: limited to their assigned branch
 */
export function canModifyCaseRecord(
  user: UserProfile | null | undefined,
  recordBranch?: { branchId?: string; branch_id?: string; branchName?: string; branch_name?: string; branch?: string } | string | null
): boolean {
  if (!user) return false;
  if (isFinanceAssistant(user) || isManagingPartner(user)) return false;
  return canModifyRecordInBranch(user, recordBranch);
}

/**
 * Checks whether user can append progressive case notes/comments to a case.
 * - `managing_partner`: permitted firm-wide across all branches
 * - `finance_assistant`: disallowed
 * - all other roles: follows case modification scope
 */
export function canAddCaseNote(
  user: UserProfile | null | undefined,
  recordBranch?: { branchId?: string; branch_id?: string; branchName?: string; branch_name?: string; branch?: string } | string | null
): boolean {
  if (!user) return false;
  if (isFinanceAssistant(user)) return false;
  if (isManagingPartner(user)) return true;
  return canModifyRecordInBranch(user, recordBranch);
}

/**
 * Checks whether the user represents an active linked system user account
 * (excludes employee-only records without a user account and suspended accounts).
 */
export function isSystemUserAccount(user: UserProfile | null | undefined): boolean {
  if (!user) return false;
  const hasIdentity = Boolean(
    String(user.id || user.userId || user.user_id || user.email || '').trim()
  );
  if (!hasIdentity) return false;
  if (user.isSuspended === true || user.is_suspended === true) return false;
  if (user.source === 'employee_only') return false;

  const explicitHasAccount = user.hasUserAccount ?? user.has_user_account;
  const explicitSystemUser = user.isSystemUser ?? user.is_system_user;
  if (explicitHasAccount === false || explicitSystemUser === false) return false;

  return true;
}

/**
 * Checks whether the user has at least one assigned workflow approver right
 * (Level 1 Approver, Level 2 Approver, or Final Approver).
 */
export function hasAssignedApproverFlags(user: UserProfile | null | undefined): boolean {
  if (!user) return false;
  return Boolean(
    user.isLevel1Approver ||
      user.is_level1_approver ||
      user.isLevel2Approver ||
      user.is_level2_approver ||
      user.isFinalApprover ||
      user.is_final_approver
  );
}

/**
 * Restricts the Approvals module strictly to active system users who are
 * assigned as approvers (Level 1 / Level 2 / Final Approver), while keeping
 * Super Admin and Managing Partner executive access intact.
 */
export function canAccessApprovalsModule(user: UserProfile | null | undefined): boolean {
  if (!isSystemUserAccount(user)) return false;
  return isStrictSuperAdmin(user) || isManagingPartner(user) || hasAssignedApproverFlags(user);
}

/**
 * Permission guard for global firm settings / user management (strictly Super Admin)
 */
export function canAccessGlobalSettings(user: UserProfile | null | undefined): boolean {
  return isStrictSuperAdmin(user);
}

/**
 * Backward-compatible alias for canAccessGlobalSettings
 */
export const canManageFirm = canAccessGlobalSettings;
