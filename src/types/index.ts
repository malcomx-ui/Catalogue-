export type CanonicalUserRole =
  | 'super_admin'
  | 'managing_partner'
  | 'partner'
  | 'branch_admin'
  | 'team_lead'
  | 'lawyer'
  | 'clerk'
  | 'administration_finance'
  | 'admin_finance_assistant'
  | 'finance_assistant';

export type UserRole = CanonicalUserRole | 'admin' | 'office_admin' | string;

/**
 * Single canonical source of truth pairing each valid PocketBase `users.role`
 * value with its standard `role_title` and UI role ID.
 */
export const CANONICAL_ROLE_TITLES: Record<CanonicalUserRole, string> = {
  super_admin: 'Super Admin (IT Coordinator)',
  managing_partner: 'Managing Partner',
  partner: 'Partner',
  branch_admin: 'Branch Administrator',
  team_lead: 'Regional Team Lead',
  lawyer: 'Litigation Advocate',
  clerk: 'Court & Registry Clerk',
  administration_finance: 'Administration & Finance',
  admin_finance_assistant: 'Admin & Finance Assistant',
  finance_assistant: 'Finance Assistant',
};

export const CANONICAL_ROLE_IDS: Record<CanonicalUserRole, string> = {
  super_admin: 'role-super-admin',
  managing_partner: 'role-managing-partner',
  partner: 'role-partner',
  branch_admin: 'role-admin',
  team_lead: 'role-team-lead',
  lawyer: 'role-advocate',
  clerk: 'role-clerk',
  administration_finance: 'role-administration-finance',
  admin_finance_assistant: 'role-admin-finance-assistant',
  finance_assistant: 'role-finance-assistant',
};

const KNOWN_TITLE_OWNER_ROLE: Record<string, CanonicalUserRole> = {
  // super_admin (IT Coordinator / technical system administrator)
  'super admin (it coordinator)': 'super_admin',
  'it coordinator': 'super_admin',
  'managing partner (super admin)': 'super_admin',
  'sole managing partner & super admin': 'super_admin',
  'super administrator': 'super_admin',
  'system administrator': 'super_admin',
  'firm administrator': 'super_admin',
  'super admin': 'super_admin',
  super_admin: 'super_admin',
  superadmin: 'super_admin',
  system_admin: 'super_admin',
  // managing_partner
  'managing partner': 'managing_partner',
  managing_partner: 'managing_partner',
  'managing-partner': 'managing_partner',
  // partner
  partner: 'partner',
  // branch_admin
  'branch administrator': 'branch_admin',
  'branch administrator (branch staff)': 'branch_admin',
  'office administrator': 'branch_admin',
  branch_admin: 'branch_admin',
  office_admin: 'branch_admin',
  // team_lead
  'regional team lead': 'team_lead',
  'team lead': 'team_lead',
  'litigation lead': 'team_lead',
  team_lead: 'team_lead',
  // lawyer
  'litigation advocate': 'lawyer',
  'regional trial advocate (lawyer)': 'lawyer',
  'litigation lawyer / associate': 'lawyer',
  'litigation counsel': 'lawyer',
  'legal counsel': 'lawyer',
  advocate: 'lawyer',
  lawyer: 'lawyer',
  // clerk
  'court & registry clerk': 'clerk',
  'court & registry clerk (branch staff)': 'clerk',
  'legal clerk': 'clerk',
  'court clerk': 'clerk',
  'registry clerk': 'clerk',
  clerk: 'clerk',
  // administration_finance
  'administration & finance': 'administration_finance',
  'administration and finance': 'administration_finance',
  'finance & administration': 'administration_finance',
  'finance and administration': 'administration_finance',
  'firm-wide finance & administration': 'administration_finance',
  'firm wide finance & administration': 'administration_finance',
  'firm-wide administration & finance': 'administration_finance',
  'firm wide administration & finance': 'administration_finance',
  administration_finance: 'administration_finance',
  'administration-finance': 'administration_finance',
  'role-administration-finance': 'administration_finance',
  finance_admin: 'administration_finance',
  'finance-admin': 'administration_finance',
  'finance admin': 'administration_finance',
  'role-finance-admin': 'administration_finance',
  role_finance_admin: 'administration_finance',
  finance_administration: 'administration_finance',
  'finance-administration': 'administration_finance',
  'finance administration': 'administration_finance',
  // admin_finance_assistant
  'admin & finance assistant': 'admin_finance_assistant',
  'admin and finance assistant': 'admin_finance_assistant',
  'finance & administration assistant': 'admin_finance_assistant',
  'finance and administration assistant': 'admin_finance_assistant',
  'finance & admin assistant': 'admin_finance_assistant',
  'finance and admin assistant': 'admin_finance_assistant',
  'administration & finance assistant': 'admin_finance_assistant',
  'administration and finance assistant': 'admin_finance_assistant',
  admin_finance_assistant: 'admin_finance_assistant',
  'admin-finance-assistant': 'admin_finance_assistant',
  admin_and_finance_assistant: 'admin_finance_assistant',
  finance_and_administration_assistant: 'admin_finance_assistant',
  administration_and_finance_assistant: 'admin_finance_assistant',
  // finance_assistant
  'finance assistant': 'finance_assistant',
  finance_assistant: 'finance_assistant',
  'finance-assistant': 'finance_assistant',
};

export const USER_ROLE_LABELS: Record<string, string> = {
  ...CANONICAL_ROLE_TITLES,
  superadmin: CANONICAL_ROLE_TITLES.super_admin,
  system_admin: CANONICAL_ROLE_TITLES.super_admin,
  'managing-partner': CANONICAL_ROLE_TITLES.managing_partner,
  admin: CANONICAL_ROLE_TITLES.branch_admin,
  office_admin: CANONICAL_ROLE_TITLES.branch_admin,
  advocate: CANONICAL_ROLE_TITLES.lawyer,
  'role-super-admin': CANONICAL_ROLE_TITLES.super_admin,
  'role-managing-partner': CANONICAL_ROLE_TITLES.managing_partner,
  'role-partner': CANONICAL_ROLE_TITLES.partner,
  'role-admin': CANONICAL_ROLE_TITLES.branch_admin,
  'role-team-lead': CANONICAL_ROLE_TITLES.team_lead,
  'role-advocate': CANONICAL_ROLE_TITLES.lawyer,
  'role-administration-finance': CANONICAL_ROLE_TITLES.administration_finance,
  'administration-finance': CANONICAL_ROLE_TITLES.administration_finance,
  finance_admin: CANONICAL_ROLE_TITLES.administration_finance,
  'finance-admin': CANONICAL_ROLE_TITLES.administration_finance,
  'role-finance-admin': CANONICAL_ROLE_TITLES.administration_finance,
  finance_administration: CANONICAL_ROLE_TITLES.administration_finance,
  'finance-administration': CANONICAL_ROLE_TITLES.administration_finance,
  'role-admin-finance-assistant': CANONICAL_ROLE_TITLES.admin_finance_assistant,
  'role-finance-assistant': CANONICAL_ROLE_TITLES.finance_assistant,
  'role-clerk': CANONICAL_ROLE_TITLES.clerk,
};

export const USER_ROLE_BADGES: Record<string, string> = {
  super_admin: 'bg-purple-100 text-purple-800 border-purple-200',
  superadmin: 'bg-purple-100 text-purple-800 border-purple-200',
  system_admin: 'bg-purple-100 text-purple-800 border-purple-200',
  managing_partner: 'bg-amber-100 text-amber-900 border-amber-300',
  'managing-partner': 'bg-amber-100 text-amber-900 border-amber-300',
  partner: 'bg-purple-100 text-purple-800 border-purple-200',
  admin: 'bg-indigo-100 text-indigo-800 border-indigo-200',
  branch_admin: 'bg-indigo-100 text-indigo-800 border-indigo-200',
  office_admin: 'bg-indigo-100 text-indigo-800 border-indigo-200',
  team_lead: 'bg-blue-100 text-blue-800 border-blue-200',
  lawyer: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  advocate: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  administration_finance: 'bg-teal-100 text-teal-800 border-teal-200',
  'administration-finance': 'bg-teal-100 text-teal-800 border-teal-200',
  finance_admin: 'bg-teal-100 text-teal-800 border-teal-200',
  'finance-admin': 'bg-teal-100 text-teal-800 border-teal-200',
  'role-finance-admin': 'bg-teal-100 text-teal-800 border-teal-200',
  finance_administration: 'bg-teal-100 text-teal-800 border-teal-200',
  'finance-administration': 'bg-teal-100 text-teal-800 border-teal-200',
  admin_finance_assistant: 'bg-teal-100 text-teal-800 border-teal-200',
  finance_assistant: 'bg-cyan-100 text-cyan-800 border-cyan-200',
  clerk: 'bg-slate-100 text-slate-800 border-slate-200',
  'role-super-admin': 'bg-purple-100 text-purple-800 border-purple-200',
  'role-managing-partner': 'bg-amber-100 text-amber-900 border-amber-300',
  'role-partner': 'bg-purple-100 text-purple-800 border-purple-200',
  'role-admin': 'bg-indigo-100 text-indigo-800 border-indigo-200',
  'role-team-lead': 'bg-blue-100 text-blue-800 border-blue-200',
  'role-advocate': 'bg-emerald-100 text-emerald-800 border-emerald-200',
  'role-administration-finance': 'bg-teal-100 text-teal-800 border-teal-200',
  'role-admin-finance-assistant': 'bg-teal-100 text-teal-800 border-teal-200',
  'role-finance-assistant': 'bg-cyan-100 text-cyan-800 border-cyan-200',
  'role-clerk': 'bg-slate-100 text-slate-800 border-cyan-200',
};

export interface ResolvedRoleMeta {
  roleId: string;
  role: CanonicalUserRole | string;
  roleTitle: string;
  isSuperAdmin: boolean;
  isBranchAdmin: boolean;
  isCustom?: boolean;
}

const LEGACY_NON_CANONICAL_TITLES = new Set([
  'managing partner (super admin)',
  'sole managing partner & super admin',
  'branch administrator (branch staff)',
  'regional trial advocate (lawyer)',
  'litigation lawyer / associate',
  'court & registry clerk (branch staff)',
]);

const GENERIC_FALLBACK_ROLES = new Set([
  '',
  'n/a',
  'na',
  'n.a.',
  'none',
  'null',
  'undefined',
  '-',
  '--',
  '—',
  '–',
  'tbd',
  'unassigned',
  'unassigned role',
  'staff',
  'user',
  'employee',
  'member',
  'branch_staff',
  'branch-staff',
  'branch staff',
  'firm_staff',
  'firm-staff',
  'firm staff',
  'staff_member',
  'staff-member',
  'staff member',
]);

export function isPlaceholderRoleValue(raw?: string | null): boolean {
  const clean = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  return GENERIC_FALLBACK_ROLES.has(clean);
}

export function sanitizeRoleInputValue(raw?: string | null): string {
  const clean = String(raw || '').trim();
  if (!clean || isPlaceholderRoleValue(clean)) return '';
  return clean;
}

export function resolveCanonicalRoleFromTitle(rawRoleTitle?: string | null): CanonicalUserRole | null {
  const rTitle = sanitizeRoleInputValue(rawRoleTitle).toLowerCase();
  if (!rTitle) return null;
  if (KNOWN_TITLE_OWNER_ROLE[rTitle]) {
    return KNOWN_TITLE_OWNER_ROLE[rTitle];
  }
  if (rTitle === 'role-managing-partner') return 'managing_partner';
  if (rTitle === 'role-super-admin') return 'super_admin';
  if (rTitle === 'role-partner' || rTitle === 'firm partner' || rTitle === 'senior partner') return 'partner';
  if (rTitle === 'role-finance-assistant') return 'finance_assistant';
  if (
    rTitle === 'role-administration-finance' ||
    rTitle === 'role-finance-admin' ||
    rTitle === 'role_finance_admin' ||
    rTitle === 'finance_admin' ||
    rTitle === 'finance-admin' ||
    rTitle === 'finance admin' ||
    rTitle === 'finance_administration' ||
    rTitle === 'finance-administration' ||
    rTitle === 'finance administration' ||
    rTitle === 'administration & finance' ||
    rTitle === 'administration and finance' ||
    rTitle === 'finance & administration' ||
    rTitle === 'finance and administration' ||
    rTitle === 'firm-wide finance & administration' ||
    rTitle === 'firm wide finance & administration' ||
    rTitle === 'firm-wide administration & finance' ||
    rTitle === 'firm wide administration & finance' ||
    (rTitle.includes('finance') && rTitle.includes('administration') && !rTitle.includes('assistant'))
  ) {
    return 'administration_finance';
  }
  if (
    rTitle === 'role-admin-finance-assistant' ||
    rTitle === 'admin and finance assistant' ||
    (rTitle.includes('admin') && rTitle.includes('finance') && rTitle.includes('assistant'))
  ) {
    return 'admin_finance_assistant';
  }
  if (!rTitle.includes('admin') && rTitle.includes('finance') && rTitle.includes('assistant')) {
    return 'finance_assistant';
  }
  if (
    rTitle === 'role-admin' ||
    rTitle === 'branch admin' ||
    rTitle === 'office admin' ||
    rTitle === 'branch administrator' ||
    rTitle === 'office administrator'
  ) {
    return 'branch_admin';
  }
  if (
    rTitle === 'role-team-lead' ||
    rTitle === 'regional team lead' ||
    rTitle === 'team lead' ||
    rTitle === 'litigation lead'
  ) {
    return 'team_lead';
  }
  if (
    rTitle === 'role-clerk' ||
    rTitle === 'court & registry clerk' ||
    rTitle === 'court and registry clerk' ||
    rTitle === 'court clerk' ||
    rTitle === 'registry clerk' ||
    rTitle === 'legal clerk'
  ) {
    return 'clerk';
  }
  if (rTitle === 'role-advocate') return 'lawyer';
  return null;
}

export function resolveCanonicalRoleKey(
  rawRole?: string | null,
  rawRoleId?: string | null,
  rawRoleTitle?: string | null
): CanonicalUserRole | null {
  const rId = sanitizeRoleInputValue(rawRoleId).toLowerCase();
  const rRaw = sanitizeRoleInputValue(rawRole).toLowerCase();
  const rTitle = sanitizeRoleInputValue(rawRoleTitle).toLowerCase();
  if (rId.startsWith('role-custom-') || rRaw.startsWith('role-custom-')) {
    return null;
  }

  const checkToken = (tok: string): CanonicalUserRole | null => {
    if (!tok) return null;
    if (
      tok === 'role-managing-partner' ||
      tok === 'managing_partner' ||
      tok === 'managing-partner' ||
      tok === 'managing partner'
    ) {
      return 'managing_partner';
    }
    if (
      tok === 'role-super-admin' ||
      tok === 'super_admin' ||
      tok === 'superadmin' ||
      tok === 'system_admin' ||
      tok === 'super admin (it coordinator)' ||
      tok === 'it coordinator'
    ) {
      return 'super_admin';
    }
    if (tok === 'role-partner' || tok === 'partner') {
      return 'partner';
    }
    if (
      tok === 'role-finance-assistant' ||
      tok === 'finance_assistant' ||
      tok === 'finance-assistant' ||
      tok === 'finance assistant'
    ) {
      return 'finance_assistant';
    }
    if (
      tok === 'role-administration-finance' ||
      tok === 'role-finance-admin' ||
      tok === 'role_finance_admin' ||
      tok === 'administration_finance' ||
      tok === 'administration-finance' ||
      tok === 'finance_admin' ||
      tok === 'finance-admin' ||
      tok === 'finance admin' ||
      tok === 'finance_administration' ||
      tok === 'finance-administration' ||
      tok === 'finance administration' ||
      tok === 'administration & finance' ||
      tok === 'administration and finance' ||
      tok === 'finance & administration' ||
      tok === 'finance and administration' ||
      tok === 'firm-wide finance & administration' ||
      tok === 'firm-wide administration & finance'
    ) {
      return 'administration_finance';
    }
    if (
      tok === 'role-admin-finance-assistant' ||
      tok === 'admin_finance_assistant' ||
      tok === 'admin-finance-assistant' ||
      tok === 'admin & finance assistant' ||
      tok === 'admin and finance assistant' ||
      tok === 'admin_and_finance_assistant' ||
      tok === 'finance & administration assistant' ||
      tok === 'finance and administration assistant' ||
      tok === 'finance_and_administration_assistant' ||
      tok === 'finance & admin assistant' ||
      tok === 'finance and admin assistant' ||
      tok === 'administration & finance assistant' ||
      tok === 'administration and finance assistant' ||
      tok === 'administration_and_finance_assistant'
    ) {
      return 'admin_finance_assistant';
    }
    if (tok === 'role-admin' || tok === 'branch_admin' || tok === 'office_admin') {
      return 'branch_admin';
    }
    if (
      tok === 'role-team-lead' ||
      tok === 'role-lead' ||
      tok === 'team_lead' ||
      tok === 'lead' ||
      tok === 'litigation_lead'
    ) {
      return 'team_lead';
    }
    if (tok === 'role-clerk' || tok === 'clerk' || tok === 'registry_clerk' || tok === 'court_clerk') {
      return 'clerk';
    }
    if (tok === 'role-advocate' || tok === 'lawyer' || tok === 'advocate') {
      return 'lawyer';
    }
    if (tok === 'admin') {
      return 'branch_admin';
    }
    return null;
  };

  const titleKey = resolveCanonicalRoleFromTitle(rTitle);

  // Explicit Managing Partner or Finance Assistant titles take precedence over schema-compatible fallback select values
  if (titleKey === 'managing_partner') {
    return 'managing_partner';
  }
  if (titleKey === 'finance_assistant') {
    return 'finance_assistant';
  }
  if (titleKey === 'admin_finance_assistant') {
    return 'admin_finance_assistant';
  }
  if (titleKey === 'administration_finance') {
    return 'administration_finance';
  }

  const idKey = checkToken(rId);
  if (idKey) return idKey;

  const rawKey = checkToken(rRaw);
  // If rawRole is empty/generic or defaulted to 'lawyer' (PocketBase select fallback) while an explicit canonical title exists, honor the title
  if ((!rawKey || rawKey === 'lawyer') && titleKey && titleKey !== 'lawyer') {
    return titleKey;
  }

  return rawKey || titleKey;
}

/**
 * Resolves canonical PocketBase `role`, `roleId`, matching `roleTitle`, and admin flags
 * from any combination of raw role string, roleId, super-admin flag, email, and explicit roleTitle.
 */
export function resolveCanonicalRoleMeta(
  rawRole?: string | null,
  rawRoleId?: string | null,
  isSuper?: boolean,
  email?: string | null,
  rawRoleTitle?: string | null
): ResolvedRoleMeta {
  const rId = sanitizeRoleInputValue(rawRoleId).toLowerCase();
  const rRaw = sanitizeRoleInputValue(rawRole).toLowerCase();
  const trimmedTitle = sanitizeRoleInputValue(rawRoleTitle);
  const rTitle = trimmedTitle.toLowerCase();
  const r = rId || rRaw;
  const cleanEmail = String(email || '').toLowerCase().trim();

  if (rId.startsWith('role-custom-') || rRaw.startsWith('role-custom-')) {
    const customId = sanitizeRoleInputValue(rawRoleId) || sanitizeRoleInputValue(rawRole) || r;
    return {
      roleId: customId,
      role: customId,
      roleTitle: trimmedTitle || 'Custom Firm Role',
      isSuperAdmin: false,
      isBranchAdmin: false,
      isCustom: true,
    };
  }

  const titleRole = resolveCanonicalRoleFromTitle(trimmedTitle);
  const hasExplicitNonFallbackRole = Boolean(
    rId || (rRaw && !GENERIC_FALLBACK_ROLES.has(rRaw) && rRaw !== 'lawyer')
  );
  const canInferFromTitle = !hasExplicitNonFallbackRole;

  const isExplicitFinanceAssistantTitle = titleRole === 'finance_assistant';
  const isExplicitManagingPartnerTitle = titleRole === 'managing_partner';

  const isDesignatedSuperAdmin = cleanEmail === 'infosightug@gmail.com';
  const isDesignatedManagingPartner = cleanEmail === 'charlesmuhumuza@mkadvocates.ug';

  const explicitManagingPartnerRole = Boolean(
    !isDesignatedSuperAdmin &&
      (isDesignatedManagingPartner ||
        r === 'role-managing-partner' ||
        rId === 'role-managing-partner' ||
        rRaw === 'managing_partner' ||
        rRaw === 'managing-partner' ||
        rRaw === 'managing partner' ||
        isExplicitManagingPartnerTitle)
  );

  const explicitSuperRole = Boolean(
    !explicitManagingPartnerRole &&
      (isDesignatedSuperAdmin ||
        r === 'role-super-admin' ||
        rId === 'role-super-admin' ||
        rRaw === 'super_admin' ||
        rRaw === 'superadmin' ||
        rRaw === 'system_admin' ||
        rId === 'system_admin' ||
        (canInferFromTitle && titleRole === 'super_admin'))
  );

  const explicitPartnerRole = Boolean(
    !explicitManagingPartnerRole &&
      !explicitSuperRole &&
      (r === 'role-partner' ||
        (rRaw === 'partner' && rId !== 'role-super-admin') ||
        (canInferFromTitle && titleRole === 'partner'))
  );

  const explicitNonSuperRole = Boolean(
    isExplicitFinanceAssistantTitle ||
      explicitManagingPartnerRole ||
      explicitPartnerRole ||
      (canInferFromTitle &&
        titleRole &&
        titleRole !== 'super_admin') ||
      (r &&
        !explicitSuperRole &&
        (
          r === 'role-admin' ||
          r === 'branch_admin' ||
          r === 'office_admin' ||
          r === 'role-administration-finance' ||
          r === 'role-finance-admin' ||
          r === 'role_finance_admin' ||
          r === 'administration_finance' ||
          r === 'administration-finance' ||
          r === 'finance_admin' ||
          r === 'finance-admin' ||
          r === 'finance admin' ||
          r === 'finance_administration' ||
          r === 'finance-administration' ||
          r === 'finance administration' ||
          r === 'role-admin-finance-assistant' ||
          r === 'admin_finance_assistant' ||
          r === 'admin-finance-assistant' ||
          r === 'role-finance-assistant' ||
          r === 'finance_assistant' ||
          r === 'finance-assistant' ||
          r === 'role-team-lead' ||
          r === 'role-lead' ||
          r === 'team_lead' ||
          r === 'lead' ||
          r === 'litigation_lead' ||
          r === 'role-clerk' ||
          r === 'clerk' ||
          r === 'registry_clerk' ||
          r === 'court_clerk' ||
          r === 'role-advocate' ||
          r === 'lawyer' ||
          r === 'advocate'
        ))
  );

  if (explicitManagingPartnerRole) {
    return {
      roleId: CANONICAL_ROLE_IDS.managing_partner,
      role: 'managing_partner',
      roleTitle: CANONICAL_ROLE_TITLES.managing_partner,
      isSuperAdmin: false,
      isBranchAdmin: false,
    };
  }

  if (
    isDesignatedSuperAdmin ||
    explicitSuperRole ||
    (rRaw === 'admin' && rId !== 'role-admin' && rId !== 'branch_admin' && isSuper === true) ||
    (isSuper && !explicitNonSuperRole)
  ) {
    return {
      roleId: CANONICAL_ROLE_IDS.super_admin,
      role: 'super_admin',
      roleTitle: CANONICAL_ROLE_TITLES.super_admin,
      isSuperAdmin: true,
      isBranchAdmin: false,
    };
  }

  if (explicitPartnerRole) {
    return {
      roleId: CANONICAL_ROLE_IDS.partner,
      role: 'partner',
      roleTitle: CANONICAL_ROLE_TITLES.partner,
      isSuperAdmin: false,
      isBranchAdmin: false,
    };
  }

  if (
    isExplicitFinanceAssistantTitle ||
    r === 'role-finance-assistant' ||
    r === 'finance_assistant' ||
    r === 'finance-assistant' ||
    rRaw === 'finance_assistant' ||
    rRaw === 'finance-assistant' ||
    rRaw === 'finance assistant'
  ) {
    return {
      roleId: CANONICAL_ROLE_IDS.finance_assistant,
      role: 'finance_assistant',
      roleTitle: CANONICAL_ROLE_TITLES.finance_assistant,
      isSuperAdmin: false,
      isBranchAdmin: false,
    };
  }

  if (
    r === 'role-administration-finance' ||
    r === 'role-finance-admin' ||
    r === 'role_finance_admin' ||
    r === 'administration_finance' ||
    r === 'administration-finance' ||
    r === 'finance_admin' ||
    r === 'finance-admin' ||
    r === 'finance admin' ||
    r === 'finance_administration' ||
    r === 'finance-administration' ||
    r === 'finance administration' ||
    rRaw === 'administration_finance' ||
    rRaw === 'administration-finance' ||
    rRaw === 'finance_admin' ||
    rRaw === 'finance-admin' ||
    rRaw === 'finance admin' ||
    rRaw === 'finance_administration' ||
    rRaw === 'finance-administration' ||
    rRaw === 'finance administration' ||
    rRaw === 'administration & finance' ||
    rRaw === 'administration and finance' ||
    rRaw === 'finance & administration' ||
    rRaw === 'finance and administration' ||
    rRaw === 'firm-wide finance & administration' ||
    titleRole === 'administration_finance' ||
    rTitle === 'administration & finance' ||
    rTitle === 'administration and finance' ||
    rTitle === 'finance & administration' ||
    rTitle === 'finance and administration' ||
    rTitle === 'firm-wide finance & administration' ||
    rTitle === 'administration_finance' ||
    rTitle === 'administration-finance' ||
    rTitle === 'finance_admin' ||
    rTitle === 'finance-admin' ||
    rTitle === 'finance_administration' ||
    rTitle === 'finance-administration'
  ) {
    return {
      roleId: CANONICAL_ROLE_IDS.administration_finance,
      role: 'administration_finance',
      roleTitle: CANONICAL_ROLE_TITLES.administration_finance,
      isSuperAdmin: false,
      isBranchAdmin: false,
    };
  }

  if (
    r === 'role-admin-finance-assistant' ||
    r === 'admin_finance_assistant' ||
    r === 'admin-finance-assistant' ||
    rRaw === 'admin_finance_assistant' ||
    rRaw === 'admin-finance-assistant' ||
    rRaw === 'admin & finance assistant' ||
    titleRole === 'admin_finance_assistant' ||
    rTitle === 'admin & finance assistant' ||
    rTitle === 'admin_finance_assistant' ||
    rTitle === 'admin-finance-assistant'
  ) {
    return {
      roleId: CANONICAL_ROLE_IDS.admin_finance_assistant,
      role: 'admin_finance_assistant',
      roleTitle: CANONICAL_ROLE_TITLES.admin_finance_assistant,
      isSuperAdmin: false,
      isBranchAdmin: false,
    };
  }

  if (
    r === 'role-admin' ||
    r === 'branch_admin' ||
    r === 'office_admin' ||
    rRaw === 'branch_admin' ||
    rRaw === 'office_admin' ||
    rRaw === 'admin' ||
    (canInferFromTitle && titleRole === 'branch_admin')
  ) {
    return {
      roleId: CANONICAL_ROLE_IDS.branch_admin,
      role: 'branch_admin',
      roleTitle: CANONICAL_ROLE_TITLES.branch_admin,
      isSuperAdmin: false,
      isBranchAdmin: true,
    };
  }

  if (
    r === 'role-team-lead' ||
    r === 'role-lead' ||
    r === 'team_lead' ||
    r === 'lead' ||
    r === 'litigation_lead' ||
    rRaw === 'team_lead' ||
    (canInferFromTitle && titleRole === 'team_lead')
  ) {
    return {
      roleId: CANONICAL_ROLE_IDS.team_lead,
      role: 'team_lead',
      roleTitle: CANONICAL_ROLE_TITLES.team_lead,
      isSuperAdmin: false,
      isBranchAdmin: false,
    };
  }

  if (
    r === 'role-clerk' ||
    r === 'clerk' ||
    r === 'registry_clerk' ||
    r === 'court_clerk' ||
    rRaw === 'clerk' ||
    (canInferFromTitle && titleRole === 'clerk')
  ) {
    return {
      roleId: CANONICAL_ROLE_IDS.clerk,
      role: 'clerk',
      roleTitle: CANONICAL_ROLE_TITLES.clerk,
      isSuperAdmin: false,
      isBranchAdmin: false,
    };
  }

  // Preserve explicit custom role title if present (do not silently erase it to 'Litigation Advocate')
  const customOrLawyerTitle =
    trimmedTitle &&
    !isPlaceholderRoleValue(trimmedTitle) &&
    !LEGACY_NON_CANONICAL_TITLES.has(rTitle) &&
    !KNOWN_TITLE_OWNER_ROLE[rTitle]
      ? trimmedTitle
      : CANONICAL_ROLE_TITLES.lawyer;

  return {
    roleId: CANONICAL_ROLE_IDS.lawyer,
    role: 'lawyer',
    roleTitle: customOrLawyerTitle,
    isSuperAdmin: false,
    isBranchAdmin: false,
  };
}

/**
 * Resolves the UI display label for a user or employee role:
 * returns explicit `role_title` if non-empty and valid (preserving custom titles and
 * honoring canonical role titles even when PocketBase stored a fallback `lawyer` role),
 * and otherwise falls back to the canonical label for `role` rather than
 * showing stale, blank, raw-key, or contradictory text.
 */
export function resolveRoleDisplayTitle(
  role?: string | null,
  explicitRoleTitle?: string | null,
  roleId?: string | null,
  fallbackLabel: string = 'Staff Member'
): string {
  const cleanRole = sanitizeRoleInputValue(role);
  const cleanRoleId = sanitizeRoleInputValue(roleId);
  const trimmedTitle = sanitizeRoleInputValue(explicitRoleTitle);
  const explicitRoleKey = resolveCanonicalRoleKey(cleanRole, cleanRoleId, undefined);
  const canonicalRole = resolveCanonicalRoleKey(cleanRole, cleanRoleId, trimmedTitle);
  const normTitle = trimmedTitle.toLowerCase();

  if (!trimmedTitle || isPlaceholderRoleValue(trimmedTitle)) {
    return canonicalRole ? CANONICAL_ROLE_TITLES[canonicalRole] : fallbackLabel;
  }

  // If explicit title itself is a raw canonical key/slug (e.g. "team_lead", "branch_admin", "role-clerk"), normalize it
  const isRawCodeSlug = /^[a-z0-9_-]+$/.test(normTitle) && (normTitle.includes('_') || normTitle.includes('-'));
  if (isRawCodeSlug) {
    const slugOwner = KNOWN_TITLE_OWNER_ROLE[normTitle] || resolveCanonicalRoleFromTitle(normTitle);
    if (slugOwner) return CANONICAL_ROLE_TITLES[slugOwner];
  }

  const isCustomRole =
    String(roleId || '').toLowerCase().startsWith('role-custom-') ||
    String(role || '').toLowerCase().startsWith('role-custom-');

  if (canonicalRole && !isCustomRole) {
    const ownerRole = KNOWN_TITLE_OWNER_ROLE[normTitle] || resolveCanonicalRoleFromTitle(normTitle);
    if (ownerRole) {
      // Normalize legacy parenthetical/ugly synonyms to canonical display title
      if (LEGACY_NON_CANONICAL_TITLES.has(normTitle)) {
        return CANONICAL_ROLE_TITLES[canonicalRole];
      }
      // If explicit role is absent or fallback 'lawyer', honor the title's own canonical role label
      if (!explicitRoleKey || explicitRoleKey === 'lawyer') {
        if (ownerRole !== 'lawyer') {
          return CANONICAL_ROLE_TITLES[ownerRole];
        }
        // For lawyer with a specific human title (e.g. "Legal Counsel", "Advocate"), preserve it unless raw key "lawyer"
        return normTitle === 'lawyer' ? CANONICAL_ROLE_TITLES.lawyer : trimmedTitle;
      }
      // If title belongs to the same canonical role, preserve explicit human title unless raw key
      if (ownerRole === explicitRoleKey) {
        return normTitle === explicitRoleKey ? CANONICAL_ROLE_TITLES[explicitRoleKey] : trimmedTitle;
      }
      // Contradictory canonical title (e.g. explicit clerk role paired with stale "Litigation Advocate")
      return CANONICAL_ROLE_TITLES[explicitRoleKey];
    }
  }

  // If explicit title itself is a bare raw key matching a canonical role (e.g. "clerk", "lawyer", "partner")
  const directKeyFromTitle = KNOWN_TITLE_OWNER_ROLE[normTitle];
  if (directKeyFromTitle && normTitle === directKeyFromTitle) {
    return CANONICAL_ROLE_TITLES[directKeyFromTitle];
  }

  return trimmedTitle;
}

export function getUserRoleLabel(role?: string | null, explicitRoleTitle?: string | null): string {
  if (explicitRoleTitle !== undefined) {
    return resolveRoleDisplayTitle(role, explicitRoleTitle, role);
  }
  const key = String(role || '').toLowerCase().trim();
  if (USER_ROLE_LABELS[key]) return USER_ROLE_LABELS[key];
  const canonical = resolveCanonicalRoleKey(role, role, explicitRoleTitle);
  if (canonical) return CANONICAL_ROLE_TITLES[canonical];
  return role ? String(role) : 'Staff Member';
}

export function getUserRoleBadge(role?: string | null): string {
  const key = String(role || '').toLowerCase().trim();
  return USER_ROLE_BADGES[key] || 'bg-slate-100 text-slate-700 border-slate-200';
}

export interface RolePermissions {
  canViewAllBranches: boolean;
  canCreateCases: boolean;
  canEditCases: boolean;
  canDeleteCases: boolean;
  canBulkImport: boolean; // Strictly Super Admin only
  canBulkExport: boolean; // Strictly Super Admin only
  canPrintCauseList: boolean; // Strictly Branch Administrators and Super Admin
  canScheduleHearings: boolean;
  canRecordOutcomes: boolean;
  canLogFileMovement: boolean;
  canManageDocuments: boolean;
  canViewFinancials: boolean;
  canManageRoles: boolean; // Super Admin: configure custom access roles
  canManageUsers: boolean; // Super Admin: add, suspend, or delete users
  canManageBranches: boolean; // Super Admin: add, edit, or remove branches
  canManageSettings?: boolean; // Super Admin: configure dynamic system features and entry requirements
  can_import_mortgages?: boolean; // Super Admin or explicit permission to bulk import mortgages
  canImportMortgages?: boolean;
}

export interface CustomRole {
  id: string;
  name: string;
  description: string;
  isSuperAdmin: boolean;
  isSystem: boolean;
  badgeColor: string;
  permissions: RolePermissions;
  createdAt?: string;
  createdBy?: string;
  assignedUsersCount?: number;
}

export interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  roleId?: string;
  role_id?: string;
  roleTitle: string;
  role_title?: string;
  jobTitle?: string;
  job_title?: string;
  branchId: string;
  branch_id?: string;
  branchName: string;
  branch_name?: string;
  branch?: string;
  avatarUrl?: string;
  advocateRollNo?: string; // e.g. ULS / Bar Council ID
  isSuperAdmin?: boolean;
  isBranchAdmin?: boolean; // Branch Administrator with printing rights
  isSuspended?: boolean;
  suspendedReason?: string;
  password?: string;
  mustChangePassword?: boolean;
  temporaryPassword?: string;
  can_import_mortgages?: boolean;
  canImportMortgages?: boolean;
  isEmployee?: boolean;
  is_employee?: boolean;
  hasUserAccount?: boolean;
  has_user_account?: boolean;
  isSystemUser?: boolean;
  is_system_user?: boolean;
  employeeId?: string | null;
  employee_id?: string | null;
  userId?: string | null;
  user_id?: string | null;
  dateOfBirth?: string | null;
  date_of_birth?: string | null;
  birth_date?: string | null;
  isLevel1Approver?: boolean;
  is_level1_approver?: boolean;
  isLevel2Approver?: boolean;
  is_level2_approver?: boolean;
  isFinalApprover?: boolean;
  is_final_approver?: boolean;
  canApproveLeave?: boolean;
  can_approve_leave?: boolean;
  isActive?: boolean;
  is_active?: boolean;
  status?: string;
  source?: 'linked' | 'user_only' | 'employee_only';
}

export interface BranchStaffMember {
  id: string;
  employeeId?: string | null;
  name: string;
  role: 'super_admin' | 'managing_partner' | 'partner' | 'admin' | 'branch_admin' | 'team_lead' | 'lawyer' | 'office_admin' | 'administration_finance' | 'admin_finance_assistant' | 'finance_assistant' | 'clerk';
  roleTitle: string;
  email: string;
  phone?: string;
  advocateRollNo?: string;
  branchId?: string;
  branchName?: string;
  isLevel1Approver?: boolean;
  isLevel2Approver?: boolean;
  isFinalApprover?: boolean;
  canApproveLeave?: boolean;
  can_approve_leave?: boolean;
}

export interface Branch {
  id: string;
  name: string;
  city: string;
  address: string;
  isHeadquarters: boolean;
  teamLead: string; // Team Lead (or Partner at HQ)
  officeAdmin: string;
  clerk: string;
  lawyersCount: number;
  phone: string;
  caseCount: number;
  syncStatus: 'synced' | 'syncing' | 'pending';
  lastSyncTime: string;
  latencyMs: number;
  activeAdvocates?: number;
  leadAdvocate?: string; // backward compat
  staff: BranchStaffMember[];
}

export type CourtDivision = 
  | 'High Court (Commercial Division)'
  | 'High Court (Land Division)'
  | 'High Court (Civil Division)'
  | 'High Court (Execution & Bailiffs)'
  | 'High Court (Anti-Corruption)'
  | 'Court of Appeal / Constitutional Court'
  | 'Supreme Court of Uganda'
  | 'Chief Magistrate Court'
  | 'Tax Appeals Tribunal'
  | 'Industrial Court'
  | 'East African Court of Justice';

export type CaseStage =
  | 'Pleadings & Defense'
  | 'Mediation & Scheduling'
  | 'Trial (Plaintiff Stage)'
  | 'Trial (Defense Stage)'
  | 'Final Legal Submissions'
  | 'Judgment / Ruling Reserved'
  | 'Decree & Execution'
  | 'Disposed & Closed'
  | 'On Appellate Review';

export type CasePriority = 'High / Urgent' | 'Standard' | 'Expedited' | 'Injunction Pending';

export interface Party {
  name: string;
  type: 'Plaintiff / Claimant' | 'Defendant / Respondent' | 'Third Party' | 'Appellant' | 'Applicant';
  representedByFirm: boolean;
  contactPerson?: string;
  phone?: string;
  email?: string;
}

export interface CourtHearing {
  id: string;
  caseId: string;
  suitNumber: string;
  caseTitle: string;
  hearingDate: string; // YYYY-MM-DD
  hearingTime: string; // HH:mm
  courtName: string;
  division: CourtDivision;
  courtRoom: string;
  presidingJudge: string;
  hearingPurpose: string; // e.g. "Cross-examination of PW1", "Hearing of Interim Application"
  leadCounsel: string;
  assignedAdvocates: string[];
  status: 'Scheduled' | 'Completed' | 'Adjourned' | 'Part-Heard';
  courtNotes?: string;
  nextHearingDate?: string;
  nextDirections?: string;
  virtualCourtUrl?: string;
  branchId: string;
}

export interface PleadingDocument {
  id: string;
  caseId: string;
  suitNumber: string;
  title: string;
  documentType: 'Plaint' | 'Written Statement of Defense' | 'Affidavit' | 'Chamber Summons' | 'Notice of Motion' | 'Legal Submissions' | 'Court Order' | 'Decree' | 'Trial Bundle' | 'Exhibit' | 'Correspondence';
  fileFormat: 'pdf' | 'docx' | 'xlsx' | 'scan';
  fileSize?: string;
  filingDate: string;
  filedBy: string;
  courtRegistryStamp?: boolean;
  downloadUrl?: string;
  summary?: string;
  version: number;
  branchId?: string;
  branchName?: string;
}

export interface CaseActivity {
  id: string;
  caseId: string;
  timestamp: string;
  author: string;
  authorRole: string;
  branchName: string;
  type: 'filing' | 'hearing_update' | 'stage_change' | 'document_uploaded' | 'note_added' | 'branch_transfer';
  description: string;
}

export interface CaseItem {
  id: string;
  suitNumber: string; // Official court identifier entered by user or imported
  suit_no?: string; // Unique identifier assigned by the court registry
  firmRefNumber: string; // Internal firm reference
  title: string;
  court: string;
  division: CourtDivision;
  presidingJudge: string;
  courtStation: string;
  stage: CaseStage;
  priority: CasePriority;
  branchId: string;
  branchName: string;
  leadAdvocate: string;
  assistingAdvocates: string[];
  parties: Party[];
  opposingFirm: string;
  opposingCounsel: string;
  claimValueUGX: number;
  claimValueUSD?: number;
  filingDate: string;
  nextHearingDate?: string;
  nextHearingPurpose?: string;
  nextHearingJudge?: string;
  syncedAcrossBranches: boolean;
  briefSummary: string;
  reliefsSought?: string[];
  documentsCount: number;
  lastUpdated: string;
  status: 'Active' | 'Dormant' | 'Archived' | 'Inactive' | 'Instructions' | 'Pending' | string;
  
  // Specific Form Fields
  case_number?: string;
  case_type?: string;
  client?: string;
  clientName?: string;
  branch?: string;
  date_of_instructions?: string;
  district?: string;
  subject_matter?: string;
  notes?: string;
  hearing_date?: string;
  target?: string;
  file_location?: string;
  year_of_closure?: number | string | null;
  closure_reason?: CaseClosureReason | string | null;
  billing_status?: string;
  payment_status?: string;
  verdict?: string;
  person_in_conduct?: string;
  persons_in_conduct?: string[];
  person_in_conduct_id?: string | null;
  person_in_conduct_ids?: string[];
  employee_id?: string | null;
  lead_advocate_id?: string | null;

  fileMovementHistory?: FileMovementRecord[];
  progressiveNotes?: ProgressiveNote[];

  transferHistory?: {
    fromBranch: string;
    toBranch: string;
    transferDate: string;
    reason: string;
    approvedBy: string;
  }[];
}

export interface LegalCase extends CaseItem {
  suit_no?: string;
}

export interface FileMovementRecord {
  id: string;
  timestamp: string;
  fromLocation: string;
  toLocation: string;
  movedBy: string;
  reason: string;
  receivedBy?: string;
  status?: 'In Transit' | 'At Registry' | 'With Advocate' | 'In Court' | 'Archived';
}

export interface ProgressiveNote {
  id: string;
  timestamp: string;
  author: string;
  authorRole?: string;
  category: 'Court Milestone' | 'Client Communication' | 'Strategy' | 'Registry & Filing' | 'Settlement / Recovery' | 'General';
  content: string;
}

export const CASE_TYPES = [
  'Civil',
  'Commercial',
  'Land',
  'Criminal',
  'Constitutional & Appellate',
  'Family & Succession',
  'Labor & Employment',
  'Tax & Revenue',
  'Arbitration & ADR',
] as const;

export const CASE_STATUSES = [
  { value: 'Active', label: 'Active' },
  { value: 'Mention', label: 'Mention' },
  { value: 'Pending Ruling / Judgment', label: 'Pending Ruling / Judgment' },
  { value: 'At Execution', label: 'At Execution' },
  { value: 'Closed', label: 'Closed / Concluded' },
  { value: 'Archived', label: 'Archived' },
  { value: 'Pending', label: 'Pending Hearing' },
  { value: 'Instructions', label: 'Instructions' },
  { value: 'Adjourned', label: 'Adjourned' },
  { value: 'Dormant', label: 'Dormant' },
] as const;

export type CaseStatus =
  | 'Active'
  | 'Mention'
  | 'Pending Ruling / Judgment'
  | 'Pending Ruling'
  | 'Closed'
  | 'At Execution'
  | 'Archived'
  | 'Pending'
  | 'Instructions'
  | 'Adjourned'
  | 'Dormant'
  | 'Inactive'
  | string;

export const CASE_CLOSURE_REASONS = [
  { value: 'Closed by Judgement', label: 'Closed by Judgement' },
  { value: 'Closed by Client', label: 'Closed by Client' },
] as const;

export type CaseClosureReason = (typeof CASE_CLOSURE_REASONS)[number]['value'];

export interface CalendarMatterEvent {
  id: string;
  date: string; // YYYY-MM-DD
  time?: string;
  type: 'hearing' | 'deadline' | 'milestone';
  title: string;
  suitNumber?: string;
  suitNo?: string;
  caseId?: string;
  court?: string;
  courtRoom?: string;
  judge?: string;
  purpose: string;
  counsel?: string;
  status: string;
  branchId?: string;
  branchName?: string;
  daysRemaining?: number;
  isUrgent?: boolean;
}

export { UGANDA_DISTRICTS, type UgandaDistrict } from '../data/ugandaDistricts';

export interface SyncLog {
  id: string;
  timestamp: string;
  branchId: string;
  branchName: string;
  action: string;
  recordsSynced: number;
  status: 'SUCCESS' | 'SYNCING' | 'CONFLICT_RESOLVED';
  latencyMs: number;
  details: string;
}

export interface ConflictCheckResult {
  searchQuery: string;
  timestamp: string;
  checkedBy: string;
  hasConflict: boolean;
  matchedCases: {
    caseId: string;
    suitNumber: string;
    caseTitle: string;
    partyName: string;
    partyType: string;
    representedByFirm: boolean;
    branchName: string;
    leadAdvocate: string;
  }[];
}

// ==============================================================================
// DYNAMIC SYSTEM SETTINGS & ENTRY REQUIREMENTS (NO REBUILD REQUIRED)
// ==============================================================================

export type FieldRequirementLevel = 'mandatory' | 'optional' | 'hidden';

export interface IntakeFieldConfig {
  id: string;
  label: string;
  requirement: FieldRequirementLevel;
  helpText?: string;
  isSystem?: boolean;
}

export interface CustomFieldDefinition {
  id: string;
  name: string;
  type: 'text' | 'number' | 'date' | 'select' | 'boolean';
  options?: string[]; // for select
  requirement: FieldRequirementLevel;
  helpText?: string;
}

export interface SystemFeaturesConfig {
  enableCauseList: boolean;
  enableDocuments: boolean;
  enableConflicts: boolean;
  enableBranchSync: boolean;
  enableAnalytics: boolean;
  enableFinancials: boolean;
  enablePhysicalFileTracking: boolean;
  enableProgressiveNotes: boolean;
  requirePasswordChangeOnFirstLogin: boolean;
  allowPublicRegistration: boolean;
  enableCaseAutoNumbering: boolean;
  caseNumberPrefix: string;
}

export interface FirmBrandingConfig {
  firmName: string;
  firmTagline: string;
  officialEmail: string;
  officialPhone: string;
  headquartersAddress: string;
  currencySymbol: string;
  jurisdiction: string;
}

export interface PublicHolidayConfig {
  id: string;
  date: string; // YYYY-MM-DD
  name: string;
  recurring: boolean; // true for fixed annual dates, false for movable/one-off dates
  category: 'Statutory' | 'Religious' | 'Custom';
}

export interface NotificationRulesConfig {
  persistentUnreadPopup: boolean;
  allowMarkAllRead: boolean;
  hearingLeadDays: number;
  enableHearingAlerts: boolean;
  enableCashRequisitionAlerts: boolean;
  enableApprovalAlerts: boolean;
  branchScopedAlerts: boolean;
  excludePastHearings: boolean;
  markReadOnOpen: boolean;
}

export interface RequisitionFormSettingsConfig {
  standardItems: string[];
  requireDeclineReason: boolean;
  excludeDeclinedAndCanceledFromPending: boolean;
}

export interface SystemSettings {
  version: string;
  lastUpdated: string;
  updatedBy?: string;
  firm: FirmBrandingConfig;
  features: SystemFeaturesConfig;
  intakeFields: Record<string, IntakeFieldConfig>;
  customFields: CustomFieldDefinition[];
  courtList: string[];
  practiceAreas: string[];
  publicHolidays: PublicHolidayConfig[];
  notificationRules: NotificationRulesConfig;
  requisitionSettings?: RequisitionFormSettingsConfig;
}

export interface AuditLog {
  id: string;
  case_id?: string;
  case_number?: string;
  action: 'INSERT' | 'UPDATE' | 'DELETE' | string;
  performed_by?: string;
  user_email?: string;
  user_role?: string;
  branch?: string;
  changes?: Record<string, any>;
  created_at: string;
}

export interface CaseAuditLog {
  id: string;
  case_id?: string;
  case_number?: string;
  action: 'INSERT' | 'UPDATE' | 'DELETE';
  user_id?: string;
  user_email?: string;
  user_role?: string;
  timestamp: string;
  old_data?: Record<string, any> | null;
  new_data?: Record<string, any> | null;
  modified_fields?: Record<string, { old: any; new: any }> | null;
  created_at: string;
}

export type StaffDiaryEntryType = 'diary' | 'meeting' | 'deadline' | 'milestone';

export interface StaffDiaryEntry {
  id: string;
  staffKey: string;
  staffName: string;
  date: string; // YYYY-MM-DD
  time?: string; // HH:mm
  entryType: StaffDiaryEntryType;
  title: string;
  notes: string;
  caseId?: string;
  suitNumber?: string;
  completed?: boolean;
  createdAt: string;
  updatedAt?: string;
}

export { 
  type UserProfile,
  isSystemAdmin,
  isStrictSuperAdmin,
  isSuperAdmin, 
  isBranchAdmin, 
  isAdminFinanceAssistant,
  isFinanceAssistant,
  isAnyFinanceAssistant,
  canViewIndividualCaseDetails,
  canViewAllBranches,
  canModifyRecordInBranch,
  canAccessGlobalSettings,
  canManageFirm,
  canImportMortgages,
  isJanetKemigisaUser,
  isBarbaraNyangomaUser,
  isEstherJeanUser,
  canModifyFtbOrOpbMortgages,
  hasBuiltInMortgageViewAccess,
  isKampalaCaseEditAdminUser,
  isKampalaBranch,
} from '../utils/permissions';


