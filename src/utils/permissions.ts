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

export const JANET_KEMIGISA_USER_IDS: string[] = [];

export const JANET_KEMIGISA_EMAILS: string[] = [
  'janetkemigisa@mkadvocates.ug',
  'janet.kemigisa@mkadvocates.ug',
  'janet_kemigisa@mkadvocates.ug',
  'jkemigisa@mkadvocates.ug',
];

/**
 * Strictly identifies Janet Kemigisa (by user ID, email, or normalized name)
 * without broadening access to any unmentioned users.
 */
export function isJanetKemigisaUser(user: UserProfile | Record<string, any> | null | undefined): boolean {
  if (!user) return false;
  const rawEmail = String((user as any).email || '').trim().toLowerCase();
  if (rawEmail === 'infosightug@gmail.com' || rawEmail === 'charlesmuhumuza@mkadvocates.ug') {
    return false;
  }

  const candidateIds = [
    (user as any).id,
    (user as any).userId,
    (user as any).user_id,
  ]
    .map((v) => String(v || '').trim().toLowerCase())
    .filter(Boolean);

  if (
    candidateIds.some(
      (cid) =>
        JANET_KEMIGISA_USER_IDS.includes(cid) ||
        (cid.includes('janet') && cid.includes('kemigisa'))
    )
  ) {
    return true;
  }

  if (rawEmail) {
    if (JANET_KEMIGISA_EMAILS.includes(rawEmail)) {
      return true;
    }
    const localPart = rawEmail.split('@')[0] || '';
    const compactLocal = localPart.replace(/[._-]+/g, '');
    if (
      compactLocal === 'janetkemigisa' ||
      compactLocal === 'kemigisajanet' ||
      compactLocal === 'jkemigisa' ||
      (compactLocal.includes('janet') && compactLocal.includes('kemigisa'))
    ) {
      return true;
    }
  }

  const combinedName = String(
    (user as any).full_name ||
      (user as any).fullName ||
      (user as any).name ||
      `${(user as any).first_name || (user as any).firstName || ''} ${(user as any).last_name || (user as any).lastName || ''}`
  )
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (combinedName) {
    const tokens = combinedName.split(' ').filter(Boolean);
    if (tokens.includes('janet') && tokens.includes('kemigisa')) {
      return true;
    }
  }

  return false;
}

export const BARBARA_NYANGOMA_USER_IDS: string[] = ['user-finance-admin-barbara'];

export const BARBARA_NYANGOMA_EMAILS: string[] = [
  'barbaranyangoma@mkadvocates.ug',
  'barbara.nyangoma@mkadvocates.ug',
  'barbara_nyangoma@mkadvocates.ug',
  'bnyangoma@mkadvocates.ug',
];

/**
 * Strictly identifies Barbara Nyangoma (by user ID, email, or normalized name)
 * without broadening access to any unmentioned users.
 */
export function isBarbaraNyangomaUser(user: UserProfile | Record<string, any> | null | undefined): boolean {
  if (!user) return false;
  const rawEmail = String((user as any).email || '').trim().toLowerCase();
  if (rawEmail === 'infosightug@gmail.com' || rawEmail === 'charlesmuhumuza@mkadvocates.ug') {
    return false;
  }

  const candidateIds = [
    (user as any).id,
    (user as any).userId,
    (user as any).user_id,
  ]
    .map((v) => String(v || '').trim().toLowerCase())
    .filter(Boolean);

  if (
    candidateIds.some(
      (cid) =>
        BARBARA_NYANGOMA_USER_IDS.includes(cid) ||
        (cid.includes('barbara') && cid.includes('nyangoma'))
    )
  ) {
    return true;
  }

  if (rawEmail) {
    if (BARBARA_NYANGOMA_EMAILS.includes(rawEmail)) {
      return true;
    }
    const localPart = rawEmail.split('@')[0] || '';
    const compactLocal = localPart.replace(/[._-]+/g, '');
    if (
      compactLocal === 'barbaranyangoma' ||
      compactLocal === 'nyangomabarbara' ||
      compactLocal === 'bnyangoma' ||
      (compactLocal.includes('barbara') && compactLocal.includes('nyangoma'))
    ) {
      return true;
    }
  }

  const combinedName = String(
    (user as any).full_name ||
      (user as any).fullName ||
      (user as any).name ||
      `${(user as any).first_name || (user as any).firstName || ''} ${(user as any).last_name || (user as any).lastName || ''}`
  )
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (combinedName) {
    const tokens = combinedName.split(' ').filter(Boolean);
    if (tokens.includes('barbara') && tokens.includes('nyangoma')) {
      return true;
    }
  }

  return false;
}

export const ESTHER_JEAN_USER_IDS: string[] = ['qqojh8jpybxuvuc'];

export const ESTHER_JEAN_EMAILS: string[] = [
  'esthernahereza@mkadvocates.ug',
  'esther.nahereza@mkadvocates.ug',
  'esther_nahereza@mkadvocates.ug',
  'estherjean@mkadvocates.ug',
  'esther.jean@mkadvocates.ug',
];

/**
 * Strictly identifies Esther Jean (Esther Jean Nahereza) by user ID, email, or normalized name.
 * Esther Jean is the sole staff member allowed to create, edit/update, import, or delete
 * Finance Trust Bank (FTB) and Opportunity Bank (OPB) mortgage records.
 */
export function isEstherJeanUser(user: UserProfile | Record<string, any> | null | undefined): boolean {
  if (!user) return false;
  const rawEmail = String((user as any).email || '').trim().toLowerCase();
  if (rawEmail === 'infosightug@gmail.com' || rawEmail === 'charlesmuhumuza@mkadvocates.ug') {
    return false;
  }

  const candidateIds = [
    (user as any).id,
    (user as any).userId,
    (user as any).user_id,
  ]
    .map((v) => String(v || '').trim().toLowerCase())
    .filter(Boolean);

  if (
    candidateIds.some(
      (cid) =>
        ESTHER_JEAN_USER_IDS.includes(cid) ||
        (cid.includes('esther') && (cid.includes('jean') || cid.includes('nahereza')))
    )
  ) {
    return true;
  }

  if (rawEmail) {
    if (ESTHER_JEAN_EMAILS.includes(rawEmail)) {
      return true;
    }
    const localPart = rawEmail.split('@')[0] || '';
    const compactLocal = localPart.replace(/[._-]+/g, '');
    if (
      compactLocal === 'esthernahereza' ||
      compactLocal === 'naherezaesther' ||
      compactLocal === 'estherjean' ||
      compactLocal === 'jeanesther' ||
      (compactLocal.includes('esther') &&
        (compactLocal.includes('nahereza') || compactLocal.includes('jean')))
    ) {
      return true;
    }
  }

  const combinedName = String(
    (user as any).full_name ||
      (user as any).fullName ||
      (user as any).name ||
      `${(user as any).first_name || (user as any).firstName || ''} ${(user as any).last_name || (user as any).lastName || ''}`
  )
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (combinedName) {
    const tokens = combinedName.split(' ').filter(Boolean);
    if (tokens.includes('esther') && (tokens.includes('jean') || tokens.includes('nahereza'))) {
      return true;
    }
  }

  return false;
}

/**
 * Super Admin and Esther Jean are permitted to create, edit/update, import,
 * or delete records in Finance Trust Bank (ftb_mortgages) and Opportunity Bank (opb_mortgages).
 */
export function canModifyFtbOrOpbMortgages(
  user: UserProfile | Record<string, any> | null | undefined
): boolean {
  if (!user) return false;
  return Boolean(isStrictSuperAdmin(user as UserProfile) || isEstherJeanUser(user));
}

/**
 * Built-in access to MortgagesModule (without requiring a Super Admin grant):
 * - Super Admin (full unrestricted view, create, edit/update, import, export, delete, & approval management)
 * - Esther Jean (full read + write on FTB & OPB)
 * - Barbara Nyangoma (view-only on FTB & OPB)
 * - Janet Kemigisa (view-only on FTB & OPB)
 * - Managing Partner (view-only on FTB & OPB)
 */
export function hasBuiltInMortgageViewAccess(
  user: UserProfile | Record<string, any> | null | undefined
): boolean {
  if (!user) return false;
  return Boolean(
    isStrictSuperAdmin(user as UserProfile) ||
      isEstherJeanUser(user) ||
      isBarbaraNyangomaUser(user) ||
      isJanetKemigisaUser(user) ||
      isManagingPartner(user as UserProfile)
  );
}

const NON_KAMPALA_BRANCH_IDS = new Set([
  'ftp-reg',
  'mbr-reg',
  'msk-reg',
  'jnj-reg',
  'glu-reg',
  'msn-reg',
]);

const NON_KAMPALA_BRANCH_KEYWORDS = [
  'fort portal',
  'mbarara',
  'masaka',
  'jinja',
  'gulu',
  'masindi',
];

const KAMPALA_BRANCH_IDS = new Set([
  'kla-hq',
  'kla_hq',
  'kla',
  'kampala',
  'kampala-office',
  'kampala_office',
  'kampala-hq',
  'kampala_hq',
  'kampala-branch',
  'kampala_branch',
]);

/**
 * Checks whether a branch reference or case object belongs to Kampala
 * ("Kampala Office", "Kampala", "Kampala Central (Head Office)", or `kla-hq`)
 * using case-insensitive normalized branch matching. Fails closed when missing or non-Kampala.
 */
export function isKampalaBranch(
  recordBranch?:
    | {
        branchId?: string | null;
        branch_id?: string | null;
        branchName?: string | null;
        branch_name?: string | null;
        branch?: string | null;
        assigned_branch?: string | null;
      }
    | string
    | null
): boolean {
  if (!recordBranch) return false;

  const rawId =
    typeof recordBranch === 'string'
      ? ''
      : String(recordBranch.branchId || recordBranch.branch_id || '').trim();
  const rawName =
    typeof recordBranch === 'string'
      ? recordBranch.trim()
      : String(
          recordBranch.branchName ||
            recordBranch.branch_name ||
            recordBranch.branch ||
            recordBranch.assigned_branch ||
            ''
        ).trim();

  if (!rawId && !rawName) return false;

  const lowerId = rawId.toLowerCase();
  const lowerName = rawName.toLowerCase().replace(/\s+/g, ' ').trim();

  // Reject explicit non-Kampala regional branch IDs or names first (fail-closed)
  if (lowerId && NON_KAMPALA_BRANCH_IDS.has(lowerId)) {
    return false;
  }
  if (lowerName && NON_KAMPALA_BRANCH_KEYWORDS.some((kw) => lowerName.includes(kw))) {
    return false;
  }

  if (lowerId && KAMPALA_BRANCH_IDS.has(lowerId)) {
    return true;
  }

  if (lowerName) {
    const normalizedLabel = normalizeBranchLabelLocal(lowerName)
      .replace(/\bcentral\b/g, '')
      .replace(/\bhq\b/g, '')
      .replace(/\bstation\b/g, '')
      .replace(/[-_.,/]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (
      normalizedLabel === 'kampala' ||
      normalizedLabel === 'kla' ||
      /\bkampala\b/i.test(lowerName)
    ) {
      return true;
    }
  }

  const canonical = normalizeBranchIdLocal(rawId, rawName);
  return canonical === 'kla-hq';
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
      roleId === 'role_managing_partner' ||
      roleId === 'managing_partner' ||
      title === 'managing partner'
  );
}

/**
 * Identifies the designated firm administrators (Janet Kemigisa, Barbara Nyangoma,
 * and the Managing Partner) who can view litigation cases across all branches
 * while editing/updating is restricted strictly to Kampala branch cases.
 * Excludes Super Admin accounts.
 */
export function isKampalaCaseEditAdminUser(
  user: UserProfile | Record<string, any> | null | undefined
): boolean {
  if (!user) return false;
  if (isStrictSuperAdmin(user as UserProfile)) return false;
  return Boolean(
    isJanetKemigisaUser(user) ||
      isBarbaraNyangomaUser(user) ||
      isManagingPartner(user as UserProfile)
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
  if (isStrictSuperAdmin(user)) return true;
  if (isKampalaCaseEditAdminUser(user)) return true;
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
  if (isStrictSuperAdmin(user)) return true;
  if (isKampalaCaseEditAdminUser(user)) return true;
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
 * - designated firm administrators (Janet, Barbara, Managing Partner): strictly Kampala branch only
 * - `finance_assistant`: cannot add/edit/delete individual case records
 * - `admin_finance_assistant` and branch staff: strictly limited to their assigned branch
 */
export function canModifyRecordInBranch(
  user: UserProfile | null | undefined,
  recordBranch?: { branchId?: string; branch_id?: string; branchName?: string; branch_name?: string; branch?: string; assigned_branch?: string } | string | null
): boolean {
  if (!user) return false;
  if (isStrictSuperAdmin(user)) return true;
  if (isKampalaCaseEditAdminUser(user)) return isKampalaBranch(recordBranch);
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
 * Checks whether user can edit/update a case record.
 * - `super_admin` and non-MP `admin`/`partner`: permitted across all branches
 * - designated firm administrators (Janet, Barbara, Managing Partner): view all branches, edit/update Kampala branch only
 * - `finance_assistant`: cannot access/modify individual case records
 * - branch staff: limited to their assigned branch
 */
export function canModifyCaseRecord(
  user: UserProfile | null | undefined,
  recordBranch?: { branchId?: string; branch_id?: string; branchName?: string; branch_name?: string; branch?: string; assigned_branch?: string } | string | null
): boolean {
  if (!user) return false;
  if (isStrictSuperAdmin(user)) return true;
  if (isKampalaCaseEditAdminUser(user)) return isKampalaBranch(recordBranch);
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
  if (isStrictSuperAdmin(user)) return true;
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
  if (!user) return false;
  if (isStrictSuperAdmin(user) && !(user.isSuspended === true || user.is_suspended === true)) {
    return true;
  }
  if (!isSystemUserAccount(user)) return false;
  return isManagingPartner(user) || hasAssignedApproverFlags(user);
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

/**
 * Restricts visibility of "Total Portfolio Value" / portfolio valuation metrics
 * strictly to Super Admin (`is_super_admin === true` or `role === 'super_admin'`),
 * Managing Partner (`charlesmuhumuza@mkadvocates.ug` / `managing_partner` role),
 * and Barbara Nyangoma (`barbaranyangoma@mkadvocates.ug` or her Administration & Finance role).
 */
export function canViewTotalPortfolioValue(
  user: UserProfile | Record<string, any> | null | undefined
): boolean {
  if (!user) return false;

  const role = String((user as any).role || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');

  if (
    isStrictSuperAdmin(user as UserProfile) ||
    (user as any).is_super_admin === true ||
    (user as any).isSuperAdmin === true ||
    role === 'super_admin'
  ) {
    return true;
  }

  if (isManagingPartner(user as UserProfile)) {
    return true;
  }

  if (isBarbaraNyangomaUser(user)) {
    return true;
  }

  const roleId = String((user as any).roleId || (user as any).role_id || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  const title = String((user as any).roleTitle || (user as any).role_title || '')
    .trim()
    .toLowerCase();

  // Exclude assistants so only Barbara Nyangoma's Administration & Finance / Finance Admin role matches
  if (
    role === 'finance_assistant' ||
    role === 'admin_finance_assistant' ||
    roleId === 'role_finance_assistant' ||
    roleId === 'finance_assistant' ||
    roleId === 'role_admin_finance_assistant' ||
    roleId === 'admin_finance_assistant' ||
    title.includes('assistant')
  ) {
    return false;
  }

  return Boolean(
    role === 'administration_finance' ||
      role === 'finance_admin' ||
      role === 'finance_administration' ||
      roleId === 'role_administration_finance' ||
      roleId === 'administration_finance' ||
      roleId === 'role_finance_admin' ||
      roleId === 'finance_admin' ||
      roleId === 'finance_administration' ||
      title === 'administration & finance' ||
      title === 'administration and finance' ||
      title === 'finance & administration' ||
      title === 'finance and administration' ||
      title === 'finance admin' ||
      title === 'finance_admin' ||
      title === 'finance-admin' ||
      (title.includes('administration') && title.includes('finance') && !title.includes('assistant'))
  );
}

/**
 * Strictly restricts reopening a Settled mortgage file back to Active
 * to Approvers (Level 1 / Level 2 / Final Approver), Managing Partner, or Super Admin.
 */
export function canReopenSettledMortgage(
  user: UserProfile | Record<string, any> | null | undefined
): boolean {
  if (!user) return false;
  return canAccessApprovalsModule(user as UserProfile);
}

/**
 * Allows authorized mortgage editors (Super Admin / Esther Jean) as well as
 * Approvers / Managing Partner to explicitly mark a mortgage file as Settled.
 */
export function canMarkMortgageSettled(
  user: UserProfile | Record<string, any> | null | undefined
): boolean {
  if (!user) return false;
  if (canReopenSettledMortgage(user)) return true;
  if (isStrictSuperAdmin(user as UserProfile)) return true;
  const email = String((user as any).email || '').trim().toLowerCase();
  const name = String((user as any).name || (user as any).full_name || '').trim().toLowerCase();
  if (
    email === 'estherjean@mkadvocates.ug' ||
    email === 'estherjeann@mkadvocates.ug' ||
    email.startsWith('estherjean@') ||
    (name.includes('esther') && name.includes('jean'))
  ) {
    return true;
  }
  return false;
}


