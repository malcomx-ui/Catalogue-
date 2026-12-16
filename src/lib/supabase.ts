import {
  CaseItem,
  CourtHearing,
  PleadingDocument,
  Branch,
  User,
  AuditLog,
  CaseAuditLog,
  isPlaceholderRoleValue,
  resolveCanonicalRoleMeta,
  resolveRoleDisplayTitle,
  sanitizeRoleInputValue,
  isJanetKemigisaUser,
  isBarbaraNyangomaUser,
  isEstherJeanUser,
  canModifyFtbOrOpbMortgages,
  hasBuiltInMortgageViewAccess,
  isKampalaCaseEditAdminUser,
  isKampalaBranch,
} from '../types';
export {
  isJanetKemigisaUser,
  isBarbaraNyangomaUser,
  isEstherJeanUser,
  canModifyFtbOrOpbMortgages,
  hasBuiltInMortgageViewAccess,
  isKampalaCaseEditAdminUser,
  isKampalaBranch,
};
import {
  pb,
  pocketbaseUrl,
  isPocketBaseConfigured,
  isMissingCollectionError,
  formatPocketBaseError,
  escapePbFilterValue,
  isValidPocketBaseId,
  safePbGetFullList,
  safePbGetPage,
  safePbCreate,
  isCollectionKnownMissing,
  invalidatePbCache,
  writePocketBaseUserRecord,
  getPbAuthToken,
} from './pocketbase';
import {
  ensureEmployeeForUser,
  reconcileUserEmployeeLinks,
  deleteEmployeesForUser,
  findMatchingEmployee,
  isPlaceholderFirmStaffRecord,
  resolveSafeFullName,
  emitStaffEmployeesUpdated,
} from './staffEmployeeLink';
import {
  clearDeletedUserLocally,
  invalidateUnifiedDirectoryCache,
  isDeletedUserMatch,
  patchCachedUnifiedDirectoryEntry,
  pruneStaleUserLocalOverrides,
  readDeletedUsersLocally,
  readLocalHrOverrides,
  recordDeletedUserLocally,
  removeCachedUnifiedDirectoryEntry,
  removeLocalHrOverride,
  writeLocalHrOverride,
} from './staffDirectory';
import {
  extractCaseAdvocateIds,
  extractCaseAdvocateNames,
} from '../utils/staffCaseMatching';
import { emitStaffBirthdaysUpdated } from '../utils/birthdayAlerts';
import {
  invalidateMonthlyStaffBirthdaysCache,
  patchMonthlyStaffBirthdaysCacheFromEmployee,
} from '../utils/monthlyBirthdayCache';
import {
  buildDobPersistencePayload,
  extractDobFromRecord,
  extractExplicitDobUpdate,
} from '../utils/dob';

export { pb, pocketbaseUrl, isPocketBaseConfigured };
export const supabaseUrl: string = pocketbaseUrl;
export const isSupabaseConfigured: boolean = isPocketBaseConfigured;
export const supabase: any = pb;

function parseDateForDb(d: any): string | null {
  if (!d) return null;
  const s = String(d).trim();
  if (!s || s === 'undefined' || s === 'null') return null;
  const isoPrefix = s.match(/^(\d{4}-\d{2}-\d{2})(?:[T\s].*)?$/);
  if (isoPrefix?.[1]) return isoPrefix[1];
  const parsed = new Date(s);
  if (!isNaN(parsed.getTime())) {
    return parsed.toISOString().split('T')[0];
  }
  return null;
}

export const USER_PROFILE_STORAGE_KEY = 'mk_case_catalogue_user_v2';
export const AUTH_FLAG_STORAGE_KEY = 'mk_case_catalogue_auth_v4';

export function cacheUserProfile(user: Partial<User> | null): void {
  if (typeof window === 'undefined' || !user || !user.email) return;
  try {
    const safeCopy: Record<string, any> = { ...user };
    delete safeCopy.password;
    delete safeCopy.temporaryPassword;
    const serialized = JSON.stringify(safeCopy);
    try {
      window.localStorage?.setItem(USER_PROFILE_STORAGE_KEY, serialized);
      window.localStorage?.setItem(AUTH_FLAG_STORAGE_KEY, 'true');
    } catch {}
    try {
      window.sessionStorage?.setItem(USER_PROFILE_STORAGE_KEY, serialized);
      window.sessionStorage?.setItem(AUTH_FLAG_STORAGE_KEY, 'true');
    } catch {}
  } catch {}
}

export function clearCachedUserProfile(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage?.removeItem(USER_PROFILE_STORAGE_KEY);
    window.localStorage?.removeItem(AUTH_FLAG_STORAGE_KEY);
  } catch {}
  try {
    window.sessionStorage?.removeItem(USER_PROFILE_STORAGE_KEY);
    window.sessionStorage?.removeItem(AUTH_FLAG_STORAGE_KEY);
  } catch {}
}

export function getCachedUserProfile(): Partial<User> | null {
  if (typeof window === 'undefined') return null;
  const stores: (Storage | undefined)[] = [window.localStorage, window.sessionStorage];
  for (const store of stores) {
    if (!store) continue;
    try {
      const raw = store.getItem(USER_PROFILE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && (parsed.email || parsed.id)) {
          return parsed;
        }
      }
    } catch {}
  }
  return null;
}

import {
  resolveCanonicalBranchId as resolveBranchId,
  resolveCanonicalBranchMeta as resolveBranchMeta,
  isFirmBranchName,
  isOfficeBranchStationName,
  CANONICAL_FIRM_BRANCH_SEEDS,
  CANONICAL_FIRM_BRANCH_SEED_MAP,
  getCanonicalBranchMatchKey,
} from './branchRegistry';

export {
  resolveBranchId,
  resolveBranchMeta,
  isFirmBranchName,
  CANONICAL_FIRM_BRANCH_SEEDS,
  getCanonicalBranchMatchKey,
};

let branchSeedInFlight: Promise<{
  success: boolean;
  seededCount: number;
  updatedCount: number;
  existingCount: number;
  totalCount: number;
  skippedUnauthorized?: boolean;
  error?: string;
}> | null = null;
const branchSeedCompletedScopes = new Set<string>();

function buildPocketBaseBranchPayload(branch: Partial<Branch>): Record<string, any> {
  const matchKey = getCanonicalBranchMatchKey({
    id: branch.id,
    name: branch.name,
    city: branch.city,
  });
  const seed = CANONICAL_FIRM_BRANCH_SEED_MAP[matchKey];
  const canonicalMeta = resolveBranchMeta(branch.id || seed?.id, branch.name || branch.city || seed?.name);
  const resolvedId = seed?.branch_id || String(branch.id || canonicalMeta.id || '').trim();
  const displayName = String(branch.name || seed?.name || canonicalMeta.name).trim();
  const officeLabel = String(seed?.branch_name || canonicalMeta.name || displayName).trim();
  const code = String(seed?.code || canonicalMeta.code || resolvedId.slice(0, 3)).trim().toUpperCase();
  const region = String(seed?.region || branch.city || canonicalMeta.city || '').trim();

  return {
    branch_id: resolvedId,
    code,
    name: displayName,
    branch_name: officeLabel,
    address: String(branch.address ?? seed?.address ?? '').trim(),
    phone: String(branch.phone ?? seed?.phone ?? '').trim(),
    email: String((branch as any)?.email ?? seed?.email ?? '').trim(),
    region,
    is_active: (branch as any)?.is_active !== undefined ? Boolean((branch as any).is_active) : true,
  };
}

async function writePocketBaseBranchRecord(
  mode: 'create' | 'update',
  payload: Record<string, any>,
  recordId?: string
): Promise<{ ok: boolean; record: any | null; status: number; unauthorized?: boolean; error?: string }> {
  const candidate: Record<string, any> = { ...payload };
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const record =
        mode === 'update' && recordId
          ? await pb.collection('branches').update(recordId, candidate)
          : await pb.collection('branches').create(candidate);
      return { ok: true, record, status: 200 };
    } catch (err: any) {
      const status = Number(err?.status ?? err?.response?.code ?? 0);
      if (status === 401 || status === 403) {
        return {
          ok: false,
          record: null,
          status,
          unauthorized: true,
          error: formatPocketBaseError(err, 'Branch write rejected (unauthorized).'),
        };
      }
      if (status === 400 && err?.response?.data && typeof err.response.data === 'object') {
        const errorKeys = Object.keys(err.response.data);
        const badFields = errorKeys.filter((k) => k !== 'name' && k in candidate);
        if (badFields.length > 0) {
          badFields.forEach((field) => {
            delete candidate[field];
          });
          continue;
        }
        if (errorKeys.length === 0) {
          return {
            ok: false,
            record: null,
            status,
            unauthorized: true,
            error: formatPocketBaseError(err, 'Branch write rejected by access permissions.'),
          };
        }
      }
      return {
        ok: false,
        record: null,
        status,
        error: formatPocketBaseError(err, 'Branch write failed.'),
      };
    }
  }
  return { ok: false, record: null, status: 400, error: 'Branch write failed after field validation.' };
}

export function getEffectiveUser(user?: Partial<User> | null): Partial<User> {
  const pbRecord = pb.authStore.record as Record<string, any> | null;
  const cached = getCachedUserProfile() || (pbRecord ? mapRowToUser(pbRecord) : null);
  const hasExplicitUser = Boolean(
    user &&
      (user.email ||
        user.id ||
        user.role ||
        user.roleId ||
        (user as any).role_id ||
        user.branchId ||
        (user as any).branch_id ||
        user.branchName ||
        (user as any).branch_name ||
        (user as any).branch)
  );

  if (hasExplicitUser && user) {
    const userEmail = String(user.email || '').trim().toLowerCase();
    const cachedEmail = String(cached?.email || '').trim().toLowerCase();
    const isSameIdentity = Boolean(
      cached &&
        (
          (userEmail && cachedEmail && userEmail === cachedEmail) ||
          (user.id && cached.id && String(user.id) === String(cached.id)) ||
          (!userEmail && !user.id && !user.role && !user.roleId && !(user as any).role_id)
        )
    );
    const source = isSameIdentity ? cached : null;
    const effectiveEmail = userEmail || (isSameIdentity ? cachedEmail : '');
    const rawBranchId = String(
      user.branchId || (user as any).branch_id || source?.branchId || (source as any)?.branch_id || ''
    ).trim();
    const rawBranchName = String(
      user.branchName ||
        (user as any).branch_name ||
        (user as any).branch ||
        source?.branchName ||
        (source as any)?.branch_name ||
        (source as any)?.branch ||
        ''
    ).trim();
    const branchMeta = resolveBranchMeta(rawBranchId, rawBranchName);

    const rawRole = user.role || source?.role;
    const rawRoleId = user.roleId || (user as any).role_id || source?.roleId || (source as any)?.role_id;
    const rawRoleTitle =
      user.roleTitle ||
      (user as any).role_title ||
      (user as any).job_title ||
      source?.roleTitle ||
      (source as any)?.role_title;
    const rawIsSuperAdmin =
      user.isSuperAdmin !== undefined
        ? Boolean(user.isSuperAdmin)
        : (user as any).is_super_admin !== undefined
        ? Boolean((user as any).is_super_admin)
        : Boolean(source?.isSuperAdmin);
    const roleMeta = resolveUserRoleMeta(rawRole, rawRoleId, rawIsSuperAdmin, effectiveEmail, rawRoleTitle);
    const isBranchAdmin =
      user.isBranchAdmin !== undefined
        ? Boolean(user.isBranchAdmin)
        : (user as any).is_branch_admin !== undefined
        ? Boolean((user as any).is_branch_admin)
        : Boolean(source?.isBranchAdmin ?? roleMeta.isBranchAdmin);
    const isSuperAdmin = Boolean(roleMeta.isSuperAdmin);
    const canImportMortgagesFlag = Boolean(
      isSuperAdmin ||
      isExplicitMortgageImportEmail(effectiveEmail) ||
      user.can_import_mortgages ||
      user.canImportMortgages ||
      source?.can_import_mortgages ||
      source?.canImportMortgages
    );

    const resolveBoolFlag = (
      camelKey: keyof User,
      snakeKey: string,
      fallbackVal?: boolean
    ): boolean | undefined => {
      if ((user as any)[camelKey] !== undefined) return Boolean((user as any)[camelKey]);
      if ((user as any)[snakeKey] !== undefined) return Boolean((user as any)[snakeKey]);
      if (source && (source as any)[camelKey] !== undefined) return Boolean((source as any)[camelKey]);
      if (source && (source as any)[snakeKey] !== undefined) return Boolean((source as any)[snakeKey]);
      return fallbackVal;
    };

    const hasUserAccountFlag = resolveBoolFlag('hasUserAccount', 'has_user_account');
    const isSystemUserFlag = resolveBoolFlag('isSystemUser', 'is_system_user', hasUserAccountFlag);
    const isLevel1ApproverFlag = resolveBoolFlag('isLevel1Approver', 'is_level1_approver', false);
    const isLevel2ApproverFlag = resolveBoolFlag('isLevel2Approver', 'is_level2_approver', false);
    const isFinalApproverFlag = resolveBoolFlag('isFinalApprover', 'is_final_approver', false);
    const canApproveLeaveFlag = resolveBoolFlag(
      'canApproveLeave',
      'can_approve_leave',
      Boolean(isLevel1ApproverFlag || isLevel2ApproverFlag || isFinalApproverFlag)
    );

    return {
      ...(source || {}),
      ...user,
      email: effectiveEmail || user.email,
      role: (roleMeta.role || rawRole) as any,
      roleId: roleMeta.roleId || rawRoleId,
      role_id: roleMeta.roleId || rawRoleId,
      roleTitle: resolveRoleDisplayTitle(
        roleMeta.role,
        rawRoleTitle,
        roleMeta.roleId
      ),
      branchId: branchMeta.id || 'kla-hq',
      branch_id: branchMeta.id || 'kla-hq',
      branchName: rawBranchName || branchMeta.name || 'Kampala Central (Head Office)',
      branch_name: rawBranchName || branchMeta.name || 'Kampala Central (Head Office)',
      isSuperAdmin,
      isBranchAdmin,
      can_import_mortgages: canImportMortgagesFlag,
      canImportMortgages: canImportMortgagesFlag,
      ...(hasUserAccountFlag !== undefined
        ? { hasUserAccount: hasUserAccountFlag, has_user_account: hasUserAccountFlag }
        : {}),
      ...(isSystemUserFlag !== undefined
        ? { isSystemUser: isSystemUserFlag, is_system_user: isSystemUserFlag }
        : {}),
      isLevel1Approver: isLevel1ApproverFlag,
      is_level1_approver: isLevel1ApproverFlag,
      isLevel2Approver: isLevel2ApproverFlag,
      is_level2_approver: isLevel2ApproverFlag,
      isFinalApprover: isFinalApproverFlag,
      is_final_approver: isFinalApproverFlag,
      canApproveLeave: canApproveLeaveFlag,
      can_approve_leave: canApproveLeaveFlag,
    };
  }

  if (cached) {
    const cachedMeta = resolveBranchMeta(
      cached.branchId || (cached as any).branch_id,
      cached.branchName || (cached as any).branch_name || (cached as any).branch
    );
    const cachedEmail = String(cached.email || '').trim().toLowerCase();
    const cachedRoleTitle = cached.roleTitle || (cached as any).role_title || (cached as any).job_title;
    const roleMeta = resolveUserRoleMeta(
      cached.role,
      cached.roleId || (cached as any).role_id,
      Boolean(cached.isSuperAdmin ?? (cached as any).is_super_admin),
      cachedEmail,
      cachedRoleTitle
    );
    const canImportMortgagesFlag = Boolean(
      roleMeta.isSuperAdmin ||
      isExplicitMortgageImportEmail(cachedEmail) ||
      cached.can_import_mortgages ||
      cached.canImportMortgages
    );
    return {
      ...cached,
      role: (roleMeta.role || cached.role) as any,
      roleId: roleMeta.roleId || cached.roleId,
      role_id: roleMeta.roleId || cached.roleId,
      roleTitle: resolveRoleDisplayTitle(roleMeta.role, cached.roleTitle, roleMeta.roleId),
      branchId: cachedMeta.id || 'kla-hq',
      branch_id: cachedMeta.id || 'kla-hq',
      branchName: cached.branchName || cachedMeta.name || 'Kampala Central (Head Office)',
      branch_name: cached.branchName || cachedMeta.name || 'Kampala Central (Head Office)',
      isSuperAdmin: roleMeta.isSuperAdmin,
      isBranchAdmin: roleMeta.isBranchAdmin,
      can_import_mortgages: canImportMortgagesFlag,
      canImportMortgages: canImportMortgagesFlag,
    };
  }

  return {
    role: 'branch_staff',
    branchId: 'kla-hq',
    branch_id: 'kla-hq',
    branchName: 'Kampala Central (Head Office)',
    branch_name: 'Kampala Central (Head Office)',
    isSuperAdmin: false,
    isBranchAdmin: false,
  };
}

export function extractMissingColumnFromError(err: any): string | null {
  const msg = String(err?.message || err?.details || '');
  const pgrst = msg.match(/Could not find the '([^']+)' column/i);
  if (pgrst?.[1]) return pgrst[1];
  const pg = msg.match(/column "([^"]+)" of relation "[^"]+" does not exist/i);
  if (pg?.[1]) return pg[1];
  const pg2 = msg.match(/column (?:[a-z_]+\.)?([a-z0-9_]+) does not exist/i);
  if (pg2?.[1]) return pg2[1];
  return null;
}

export function isUuidString(val?: string | null): boolean {
  return Boolean(
    val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(val).trim())
  );
}

export function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function isMissingBranchTriggerError(err: any): boolean {
  const msg = String(err?.message || err?.details || '').toLowerCase();
  return (
    msg.includes('user profile does not have an assigned branch') ||
    msg.includes('configuration error: your user profile does not have an assigned branch')
  );
}

export const PROTECTED_SYSTEM_ACCESS_FLAGS = [
  'is_super_admin',
  'is_branch_admin',
  'can_import_mortgages',
  'must_change_password',
  'is_suspended',
  'is_employee',
] as const;

export function stripProtectedSystemFlagsForNonSuperAdmin<T extends Record<string, any>>(
  payload: T,
  actor?: Partial<User> | null,
  options?: { targetId?: string | null; targetEmail?: string | null }
): T {
  const effectiveActor = actor ? actor : getEffectiveUser();
  if (isStrictSuperAdmin(effectiveActor)) {
    return payload;
  }

  const sanitized: Record<string, any> = { ...payload };
  const actorId = String(effectiveActor?.id || '').trim();
  const actorEmail = String(effectiveActor?.email || '').trim().toLowerCase();
  const targetId = String(options?.targetId || '').trim();
  const targetEmail = String(options?.targetEmail || '').trim().toLowerCase();
  const isSelf = Boolean(
    (actorId && targetId && actorId === targetId) ||
      (actorEmail && targetEmail && actorEmail === targetEmail)
  );

  // Strip privilege escalation and protected system access flags
  delete sanitized.is_super_admin;
  delete sanitized.isSuperAdmin;
  delete sanitized.is_branch_admin;
  delete sanitized.isBranchAdmin;
  delete sanitized.can_import_mortgages;
  delete sanitized.canImportMortgages;
  delete sanitized.is_suspended;
  delete sanitized.isSuspended;
  delete sanitized.suspended_reason;
  delete sanitized.suspendedReason;
  delete sanitized.is_employee;
  delete sanitized.isEmployee;
  delete sanitized.has_user_account;
  delete sanitized.hasUserAccount;
  delete sanitized.is_system_user;
  delete sanitized.isSystemUser;
  delete sanitized.role;
  delete sanitized.role_id;
  delete sanitized.roleId;
  delete sanitized.role_title;
  delete sanitized.roleTitle;
  delete sanitized.is_level1_approver;
  delete sanitized.isLevel1Approver;
  delete sanitized.is_level2_approver;
  delete sanitized.isLevel2Approver;
  delete sanitized.is_final_approver;
  delete sanitized.isFinalApprover;
  delete sanitized.can_approve_leave;
  delete sanitized.canApproveLeave;

  // Non-super-admin may only clear must_change_password on their own account
  if (!(isSelf && sanitized.must_change_password === false && sanitized.mustChangePassword !== true)) {
    delete sanitized.must_change_password;
    delete sanitized.mustChangePassword;
  }

  return sanitized as T;
}

export async function safeProfilesUpdate(
  payload: Record<string, any>,
  matchCol: 'id' | 'email',
  matchVal: string
): Promise<{ data: any[] | null; error: any }> {
  if (!matchVal) return { data: null, error: null };
  const cleanPayload: Record<string, any> = stripProtectedSystemFlagsForNonSuperAdmin(
    { ...payload },
    undefined,
    matchCol === 'id' ? { targetId: matchVal } : { targetEmail: matchVal }
  );
  delete cleanPayload.name;
  delete cleanPayload.password;
  delete cleanPayload.temporaryPassword;
  delete cleanPayload.previousEmail;
  Object.keys(cleanPayload).forEach((k) => {
    if (cleanPayload[k] === undefined) delete cleanPayload[k];
  });

  try {
    let targetId = matchVal;
    if (matchCol === 'email') {
      const existing = await pb
        .collection('users')
        .getFirstListItem(`email="${escapePbFilterValue(matchVal.trim().toLowerCase())}"`)
        .catch(() => null);
      if (!existing?.id) return { data: [], error: null };
      targetId = existing.id;
    }
    const updated = await pb.collection('users').update(targetId, cleanPayload);
    return { data: [updated], error: null };
  } catch (err: any) {
    return { data: null, error: err };
  }
}

export async function ensureAuthUserProfileBranch(
  preferredBranchId?: string,
  preferredBranchName?: string
): Promise<boolean> {
  try {
    const authUser = pb.authStore.record as Record<string, any> | null;
    if (!pb.authStore.isValid || !authUser?.id) return false;

    const cached = getCachedUserProfile();
    const branchMeta = resolveBranchMeta(
      preferredBranchId || authUser.branch_id || cached?.branchId || 'kla-hq',
      preferredBranchName || authUser.branch_name || authUser.branch || cached?.branchName
    );

    const existingBranchId = String(authUser.branch_id || '').trim();
    const existingBranchName = String(authUser.branch_name || authUser.branch || '').trim();
    if (existingBranchId === branchMeta.id && existingBranchName === branchMeta.name) {
      return true;
    }

    const updated = await pb.collection('users').update(authUser.id, {
      branch_id: branchMeta.id,
      branch_name: branchMeta.name,
    });
    if (updated) {
      cacheUserProfile(mapRowToUser(updated));
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function safeProfilesUpsert(
  row: Record<string, any>
): Promise<{ data: any[] | null; error: any }> {
  const email = String(row.email || '').trim().toLowerCase();
  const cleanPayload: Record<string, any> = stripProtectedSystemFlagsForNonSuperAdmin(
    { ...row },
    undefined,
    { targetId: row.id ? String(row.id) : null, targetEmail: email }
  );
  delete cleanPayload.previousEmail;
  Object.keys(cleanPayload).forEach((k) => {
    if (cleanPayload[k] === undefined) delete cleanPayload[k];
  });

  try {
    if (row.id && isValidPocketBaseId(String(row.id))) {
      const existing = await pb
        .collection('users')
        .getOne(String(row.id))
        .catch(() => null);
      if (existing?.id) {
        const updateData = { ...cleanPayload };
        delete updateData.id;
        const updated = await pb.collection('users').update(existing.id, updateData);
        return { data: [updated], error: null };
      }
    }

    if (email) {
      const existingByEmail = await pb
        .collection('users')
        .getFirstListItem(`email="${escapePbFilterValue(email)}"`)
        .catch(() => null);
      if (existingByEmail?.id) {
        const updateData = { ...cleanPayload };
        delete updateData.id;
        const updated = await pb.collection('users').update(existingByEmail.id, updateData);
        return { data: [updated], error: null };
      }
    }

    return { data: [], error: null };
  } catch (err: any) {
    return { data: null, error: err };
  }
}

function normalizePersonsArray(
  val: any,
  leadFallback?: any,
  assistingFallback?: any,
  extraRow?: Record<string, any>
): string[] {
  return extractCaseAdvocateNames({
    ...(extraRow || {}),
    lead_advocate: leadFallback,
    persons_in_conduct: Array.isArray(val) ? val : undefined,
    person_in_conduct: typeof val === 'string' ? val : undefined,
    assisting_advocates: assistingFallback,
  });
}

export function parseCaseMetadata(raw: any): Record<string, any> {
  if (!raw) return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return { ...raw };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return { ...parsed };
        }
      } catch {
        return {};
      }
    }
  }
  return {};
}

export function buildCaseMetadata(
  c: Partial<CaseItem>,
  baseMeta?: Record<string, any>
): Record<string, any> {
  const meta: Record<string, any> = {
    ...(baseMeta && typeof baseMeta === 'object' ? baseMeta : {}),
    ...parseCaseMetadata((c as any).metadata),
  };

  if (
    c.suitNumber !== undefined ||
    (c as any).case_number !== undefined ||
    (c as any).mk_case_no !== undefined ||
    (c as any).case_no !== undefined
  ) {
    const caseNoVal = String(
      (c as any).case_number ??
        c.suitNumber ??
        (c as any).mk_case_no ??
        (c as any).case_no ??
        ''
    ).trim();
    meta.case_number = caseNoVal;
    meta.mk_case_no = caseNoVal;
    meta.suit_number = caseNoVal;
    meta.case_no = caseNoVal;
  }

  if ((c as any).suit_no !== undefined || (c as any).file_code !== undefined) {
    const suitNoVal = String((c as any).suit_no ?? (c as any).file_code ?? '').trim();
    meta.suit_no = suitNoVal;
    meta.file_code = suitNoVal;
  }

  if (c.firmRefNumber !== undefined || (c as any).firm_ref_number !== undefined) {
    const firmRefVal = String(c.firmRefNumber ?? (c as any).firm_ref_number ?? '').trim();
    meta.firm_ref_number = firmRefVal;
    meta.firmRefNumber = firmRefVal;
  }

  if (c.title !== undefined || (c as any).case_title !== undefined) {
    const titleVal = String(c.title ?? (c as any).case_title ?? '').trim();
    meta.title = titleVal;
    meta.case_title = titleVal;
  }

  if (c.clientName !== undefined || (c as any).client !== undefined || (c as any).client_name !== undefined) {
    const clientVal = String((c as any).client ?? c.clientName ?? (c as any).client_name ?? '').trim();
    meta.client = clientVal;
    meta.client_name = clientVal;
    meta.clientName = clientVal;
  }

  if (
    c.branchId !== undefined ||
    (c as any).branch_id !== undefined ||
    c.branchName !== undefined ||
    (c as any).branch !== undefined ||
    (c as any).branch_name !== undefined ||
    (c as any).assigned_branch !== undefined
  ) {
    const branchNameVal = String(
      c.branchName ??
        (c as any).branch_name ??
        (c as any).assigned_branch ??
        (c as any).branch ??
        meta.branch_name ??
        meta.branch ??
        ''
    ).trim();
    const branchIdVal = resolveBranchId(
      c.branchId || (c as any).branch_id || meta.branch_id,
      branchNameVal
    );
    meta.branch_id = branchIdVal;
    meta.branch_name = branchNameVal;
    meta.assigned_branch = branchNameVal;
    meta.branch = branchNameVal;
  }

  if ((c as any).case_type !== undefined || (c as any).nature_of_case !== undefined || c.division !== undefined) {
    const caseTypeVal = String(
      (c as any).case_type ?? (c as any).nature_of_case ?? c.division ?? meta.case_type ?? 'Civil'
    ).trim();
    meta.case_type = caseTypeVal;
    meta.nature_of_case = caseTypeVal;
    if (c.division !== undefined) {
      meta.division = c.division;
    }
  }

  if (c.status !== undefined) {
    meta.status = c.status;
    if (String(c.status).trim().toLowerCase() !== 'closed') {
      meta.closure_reason = '';
    }
  }
  if (c.stage !== undefined) {
    meta.stage = c.stage;
  }
  if (c.priority !== undefined) {
    meta.priority = c.priority;
  }
  if (c.court !== undefined) {
    meta.court = c.court;
  }
  if (c.presidingJudge !== undefined || (c as any).presiding_judge !== undefined || (c as any).judge !== undefined) {
    const judgeVal = String(c.presidingJudge ?? (c as any).presiding_judge ?? (c as any).judge ?? '').trim();
    meta.presiding_judge = judgeVal;
    meta.judge = judgeVal;
  }

  if ((c as any).district !== undefined || c.courtStation !== undefined || (c as any).court_station !== undefined) {
    const districtVal = String(
      (c as any).district ?? c.courtStation ?? (c as any).court_station ?? ''
    ).trim();
    meta.district = districtVal;
    meta.court_station = districtVal;
    meta.courtStation = districtVal;
  }

  if ((c as any).date_of_instructions !== undefined || c.filingDate !== undefined || (c as any).filing_date !== undefined) {
    const rawInstr =
      (c as any).date_of_instructions !== undefined
        ? (c as any).date_of_instructions
        : c.filingDate !== undefined
        ? c.filingDate
        : (c as any).filing_date;
    const instrVal = parseDateForDb(rawInstr) || String(rawInstr || '').trim();
    meta.date_of_instructions = instrVal;
    meta.filing_date = instrVal;
  }

  if (c.hearing_date !== undefined || c.nextHearingDate !== undefined || (c as any).next_hearing_date !== undefined) {
    const rawHearing =
      c.hearing_date !== undefined
        ? c.hearing_date
        : c.nextHearingDate !== undefined
        ? c.nextHearingDate
        : (c as any).next_hearing_date;
    const hearingVal = parseDateForDb(rawHearing) || String(rawHearing || '').trim();
    meta.hearing_date = hearingVal;
    meta.next_hearing_date = hearingVal;
  }

  if (c.nextHearingPurpose !== undefined || (c as any).next_hearing_purpose !== undefined) {
    meta.next_hearing_purpose = c.nextHearingPurpose ?? (c as any).next_hearing_purpose ?? '';
  }

  if (
    c.leadAdvocate !== undefined ||
    (c as any).lead_advocate !== undefined ||
    (c as any).person_in_conduct !== undefined ||
    (c as any).persons_in_conduct !== undefined ||
    c.assistingAdvocates !== undefined ||
    (c as any).assisting_advocates !== undefined
  ) {
    const personsArr = Array.isArray((c as any).persons_in_conduct)
      ? normalizePersonsArray((c as any).persons_in_conduct, c.leadAdvocate, c.assistingAdvocates)
      : normalizePersonsArray(
          (c as any).person_in_conduct,
          c.leadAdvocate ?? (c as any).lead_advocate,
          c.assistingAdvocates ?? (c as any).assisting_advocates,
          c as any
        );
    const leadVal = personsArr[0] ?? String(c.leadAdvocate ?? (c as any).lead_advocate ?? '').trim();
    const condStr =
      personsArr.length > 0
        ? personsArr.join(', ')
        : String((c as any).person_in_conduct ?? leadVal ?? '').trim();
    meta.persons_in_conduct = personsArr;
    meta.person_in_conduct = condStr;
    meta.lead_advocate = condStr;
    meta.leadAdvocate = leadVal;
    meta.assisting_advocates = personsArr.slice(1);
    meta.assistingAdvocates = personsArr.slice(1);
  }

  if (
    (c as any).person_in_conduct_id !== undefined ||
    (c as any).employee_id !== undefined ||
    (c as any).lead_advocate_id !== undefined
  ) {
    const rawId = String(
      (c as any).person_in_conduct_id ??
        (c as any).employee_id ??
        (c as any).lead_advocate_id ??
        ''
    ).trim();
    meta.person_in_conduct_id = rawId || null;
    meta.employee_id = rawId || null;
    meta.lead_advocate_id = rawId || null;
  }

  if ((c as any).person_in_conduct_ids !== undefined) {
    const idsArr = Array.isArray((c as any).person_in_conduct_ids)
      ? (c as any).person_in_conduct_ids
          .map((id: any) => String(id || '').trim())
          .filter(Boolean)
      : [];
    meta.person_in_conduct_ids = idsArr;
  }

  if (c.file_location !== undefined || (c as any).physical_file_location !== undefined || (c as any).fileLocation !== undefined) {
    const locVal = String(
      c.file_location ?? (c as any).physical_file_location ?? (c as any).fileLocation ?? ''
    ).trim();
    meta.file_location = locVal;
    meta.physical_file_location = locVal;
  }

  if ((c as any).target !== undefined) {
    meta.target = String((c as any).target ?? '').trim();
  }

  if ((c as any).subject_matter !== undefined || c.briefSummary !== undefined || (c as any).brief_summary !== undefined) {
    const sumVal = String(
      (c as any).subject_matter ?? c.briefSummary ?? (c as any).brief_summary ?? ''
    ).trim();
    meta.subject_matter = sumVal;
    meta.brief_summary = sumVal;
    meta.briefSummary = sumVal;
  }

  if (c.notes !== undefined) {
    meta.notes = String(c.notes ?? '');
  }

  if ((c as any).year_of_closure !== undefined || (c as any).yearOfClosure !== undefined) {
    const yoc = (c as any).year_of_closure ?? (c as any).yearOfClosure;
    meta.year_of_closure = yoc === null || yoc === '' ? null : Number(yoc) || null;
  }

  if ((c as any).closure_reason !== undefined || (c as any).closureReason !== undefined) {
    const effectiveStatus = String(c.status !== undefined ? c.status : meta.status || '').trim().toLowerCase();
    const rawReason = String((c as any).closure_reason ?? (c as any).closureReason ?? '').trim();
    meta.closure_reason = effectiveStatus === 'closed' ? rawReason : '';
  }

  if ((c as any).billing_status !== undefined || (c as any).billingStatus !== undefined) {
    meta.billing_status = String((c as any).billing_status ?? (c as any).billingStatus ?? '').trim();
  }

  if ((c as any).payment_status !== undefined || (c as any).paymentStatus !== undefined) {
    meta.payment_status = String((c as any).payment_status ?? (c as any).paymentStatus ?? '').trim();
  }

  if ((c as any).verdict !== undefined) {
    meta.verdict = String((c as any).verdict ?? '').trim();
  }

  if (c.parties !== undefined && Array.isArray(c.parties)) {
    meta.parties = c.parties;
  }

  if (c.opposingFirm !== undefined || (c as any).opposing_firm !== undefined) {
    meta.opposing_firm = c.opposingFirm ?? (c as any).opposing_firm ?? '';
  }

  if (c.opposingCounsel !== undefined || (c as any).opposing_counsel !== undefined) {
    meta.opposing_counsel = c.opposingCounsel ?? (c as any).opposing_counsel ?? '';
  }

  if ((c as any).opposing_party !== undefined || (c as any).opposingParty !== undefined) {
    meta.opposing_party = (c as any).opposing_party ?? (c as any).opposingParty ?? '';
  }

  if (c.claimValueUGX !== undefined || (c as any).claim_value_ugx !== undefined) {
    meta.claim_value_ugx = Number(c.claimValueUGX ?? (c as any).claim_value_ugx) || 0;
  }

  if ((c as any).progressiveNotes !== undefined || (c as any).progressive_notes !== undefined) {
    const pNotes = (c as any).progressiveNotes ?? (c as any).progressive_notes ?? [];
    if (Array.isArray(pNotes)) {
      meta.progressive_notes = pNotes;
    }
  }

  if ((c as any).fileMovementHistory !== undefined || (c as any).file_movement_history !== undefined) {
    const fMov = (c as any).fileMovementHistory ?? (c as any).file_movement_history ?? [];
    if (Array.isArray(fMov)) {
      meta.file_movement_history = fMov;
    }
  }

  if ((c as any).transferHistory !== undefined || (c as any).transfer_history !== undefined) {
    const tHist = (c as any).transferHistory ?? (c as any).transfer_history ?? [];
    if (Array.isArray(tHist)) {
      meta.transfer_history = tHist;
    }
  }

  if ((c as any).reminder_at !== undefined) meta.reminder_at = (c as any).reminder_at || null;
  if ((c as any).view_category !== undefined) meta.view_category = (c as any).view_category || '';
  if ((c as any).color_tag !== undefined) meta.color_tag = (c as any).color_tag || '';

  return meta;
}

export function mapRowToCase(row: any): CaseItem {
  if (!row) return {} as CaseItem;
  const meta = parseCaseMetadata(row.metadata);
  const combinedSource = { ...meta, ...row, metadata: meta };

  const resolvedBranchName =
    row.assigned_branch ||
    row.branch_name ||
    row.branch ||
    meta.branch_name ||
    meta.assigned_branch ||
    meta.branch ||
    'Kampala Central (Head Office)';
  const resolvedBranchId = resolveBranchId(
    row.branch_id || row.branchId || meta.branch_id || meta.branchId,
    resolvedBranchName
  );
  const personsArr = extractCaseAdvocateNames(combinedSource);
  const lead =
    personsArr[0] ||
    String(row.lead_advocate || row.leadAdvocate || meta.lead_advocate || meta.leadAdvocate || '').trim();
  const assisting = personsArr.slice(1);
  const personConductStr =
    personsArr.length > 0
      ? personsArr.join(', ')
      : String(
          row.lead_advocates ||
            row.person_in_conduct ||
            meta.person_in_conduct ||
            lead ||
            ''
        ).trim();
  const extractedIds = extractCaseAdvocateIds(combinedSource);
  const resolvedPersonInConductId =
    String(
      row.person_in_conduct_id ||
        row.employee_id ||
        row.lead_advocate_id ||
        meta.person_in_conduct_id ||
        meta.employee_id ||
        meta.lead_advocate_id ||
        extractedIds[0] ||
        ''
    ).trim() || null;
  const resolvedPersonInConductIds =
    extractedIds.length > 0
      ? extractedIds
      : resolvedPersonInConductId
      ? [resolvedPersonInConductId]
      : [];
  const resolvedClient =
    row.client_name ||
    row.client ||
    row.clientName ||
    meta.client_name ||
    meta.client ||
    meta.clientName ||
    '';
  const resolvedSummary =
    row.subject_matter ??
    row.brief_summary ??
    row.briefSummary ??
    meta.subject_matter ??
    meta.brief_summary ??
    meta.briefSummary ??
    '';
  const resolvedDistrict =
    row.district ??
    row.court_station ??
    row.courtStation ??
    meta.district ??
    meta.court_station ??
    meta.courtStation ??
    '';
  const rawInstructionsSource =
    row.date_of_instructions ||
    row.filing_date ||
    row.filingDate ||
    meta.date_of_instructions ||
    meta.filing_date ||
    '';
  const resolvedInstructionsDate =
    parseDateForDb(rawInstructionsSource) || String(rawInstructionsSource || '').trim();
  const rawHearingSource =
    row.hearing_date ||
    row.next_hearing_date ||
    row.nextHearingDate ||
    meta.hearing_date ||
    meta.next_hearing_date ||
    '';
  const resolvedHearingDate =
    parseDateForDb(rawHearingSource) || String(rawHearingSource || '').trim();
  const resolvedCaseNo =
    row.case_no ||
    row.mk_case_no ||
    row.case_number ||
    row.suit_number ||
    row.suitNumber ||
    meta.case_number ||
    meta.mk_case_no ||
    meta.case_no ||
    meta.suit_number ||
    '';
  const resolvedSuitNo =
    row.suit_no ||
    meta.suit_no ||
    row.file_code ||
    meta.file_code ||
    '';
  const resolvedTitle = row.case_title || row.title || meta.title || meta.case_title || '';
  const resolvedCaseType =
    row.nature_of_case ||
    row.case_type ||
    meta.case_type ||
    meta.nature_of_case ||
    row.division ||
    'Civil';
  const resolvedLocation =
    row.physical_file_location ??
    row.file_location ??
    meta.file_location ??
    meta.physical_file_location ??
    'Central Registry Safe';
  const resolvedJudge =
    row.presiding_judge ||
    row.presidingJudge ||
    row.judge ||
    meta.presiding_judge ||
    meta.judge ||
    '';
  const resolvedYearOfClosure = (() => {
    const rawYoc = row.year_of_closure ?? meta.year_of_closure;
    if (rawYoc !== undefined && rawYoc !== null && rawYoc !== '') {
      const num = Number(rawYoc);
      return Number.isFinite(num) && num > 0 ? num : null;
    }
    if (row.closed_date) {
      const yr = Number(String(row.closed_date).slice(0, 4));
      return Number.isFinite(yr) && yr > 1900 ? yr : null;
    }
    return null;
  })();

  const resolvedParties = (() => {
    if (Array.isArray(row.parties)) return row.parties;
    if (Array.isArray(meta.parties)) return meta.parties;
    if (typeof row.parties === 'string' && row.parties.trim().startsWith('[')) {
      try {
        const parsed = JSON.parse(row.parties);
        if (Array.isArray(parsed)) return parsed;
      } catch {
        // ignore invalid json
      }
    }
    return [];
  })();

  return {
    ...meta,
    ...row,
    metadata: meta,
    id: row.id !== undefined && row.id !== null ? String(row.id) : '',
    case_no: resolvedCaseNo,
    mk_case_no: resolvedCaseNo,
    suitNumber: resolvedCaseNo,
    case_number: resolvedCaseNo,
    file_code: resolvedSuitNo,
    suit_no: resolvedSuitNo,
    firmRefNumber: row.firm_ref_number || row.firmRefNumber || meta.firm_ref_number || meta.firmRefNumber || '',
    title: resolvedTitle,
    case_title: resolvedTitle,
    court: row.court || meta.court || '',
    division:
      row.division ||
      meta.division ||
      (resolvedCaseType ? `${resolvedCaseType} Division` : 'High Court (Civil Division)'),
    presidingJudge: resolvedJudge,
    judge: resolvedJudge,
    courtStation: row.court_station || meta.court_station || resolvedDistrict,
    district: resolvedDistrict,
    stage: row.stage || meta.stage || 'Trial (Plaintiff Stage)',
    priority: row.priority || meta.priority || 'Standard',
    branchId: resolvedBranchId,
    branch_id: resolvedBranchId,
    branchName: resolvedBranchName,
    branch_name: resolvedBranchName,
    assigned_branch: resolvedBranchName,
    branch: row.branch || resolvedBranchName,
    leadAdvocate: lead,
    lead_advocate: personConductStr,
    lead_advocates: personConductStr,
    person_in_conduct: personConductStr,
    persons_in_conduct: personsArr,
    person_in_conduct_id: resolvedPersonInConductId,
    person_in_conduct_ids: resolvedPersonInConductIds,
    employee_id: resolvedPersonInConductId,
    lead_advocate_id: resolvedPersonInConductId,
    assistingAdvocates: assisting,
    assisting_advocates: assisting,
    parties: resolvedParties,
    clientName: resolvedClient,
    client_name: resolvedClient,
    client: resolvedClient,
    opposingFirm: row.opposing_firm || row.opposingFirm || meta.opposing_firm || '',
    opposingCounsel: row.opposing_counsel || row.opposingCounsel || meta.opposing_counsel || '',
    opposing_party:
      row.opposing_party ||
      meta.opposing_party ||
      row.opposing_firm ||
      meta.opposing_firm ||
      '',
    claimValueUGX: Number(row.claim_value_ugx ?? row.claimValueUGX ?? meta.claim_value_ugx) || 0,
    filingDate: parseDateForDb(row.filing_date) || resolvedInstructionsDate,
    filing_date: parseDateForDb(row.filing_date) || resolvedInstructionsDate,
    date_of_instructions: resolvedInstructionsDate,
    hearing_date: resolvedHearingDate,
    nextHearingDate: parseDateForDb(row.next_hearing_date) || resolvedHearingDate,
    next_hearing_date: parseDateForDb(row.next_hearing_date) || resolvedHearingDate,
    nextHearingPurpose:
      row.next_hearing_purpose || row.nextHearingPurpose || meta.next_hearing_purpose || '',
    syncedAcrossBranches: true,
    documentsCount: Number(row.documents_count ?? row.documentsCount ?? meta.documents_count) || 0,
    lastUpdated:
      row.updated ||
      row.updated_at ||
      row.lastUpdated ||
      row.created ||
      row.created_at ||
      new Date().toISOString(),
    status: row.status || meta.status || 'Active',
    year_of_closure: resolvedYearOfClosure,
    closure_reason:
      String(row.status || meta.status || 'Active').trim().toLowerCase() === 'closed'
        ? String(row.closure_reason ?? row.closureReason ?? meta.closure_reason ?? meta.closureReason ?? '').trim()
        : '',
    case_type: resolvedCaseType,
    nature_of_case: resolvedCaseType,
    billing_status: row.billing_status ?? meta.billing_status ?? '',
    payment_status: row.payment_status ?? meta.payment_status ?? '',
    briefSummary: row.brief_summary ?? meta.brief_summary ?? resolvedSummary,
    subject_matter: resolvedSummary,
    notes: row.notes ?? meta.notes ?? '',
    target: row.target ?? meta.target ?? '',
    verdict: row.verdict ?? meta.verdict ?? '',
    file_location: resolvedLocation,
    physical_file_location: resolvedLocation,
    progressiveNotes: Array.isArray(row.progressive_notes)
      ? row.progressive_notes
      : Array.isArray(row.progressiveNotes)
      ? row.progressiveNotes
      : Array.isArray(meta.progressive_notes)
      ? meta.progressive_notes
      : [],
    fileMovementHistory: Array.isArray(row.file_movement_history)
      ? row.file_movement_history
      : Array.isArray(row.fileMovementHistory)
      ? row.fileMovementHistory
      : Array.isArray(meta.file_movement_history)
      ? meta.file_movement_history
      : [],
    transferHistory: Array.isArray(row.transfer_history)
      ? row.transfer_history
      : Array.isArray(row.transferHistory)
      ? row.transferHistory
      : Array.isArray(meta.transfer_history)
      ? meta.transfer_history
      : [],
    reminder_at: row.reminder_at || meta.reminder_at || undefined,
    view_category: row.view_category || meta.view_category || undefined,
    color_tag: row.color_tag || meta.color_tag || undefined,
  };
}

export function mapCaseToRow(c: Partial<CaseItem>, isInsert = false): any {
  const resolvedBranchName = c.branchName || (c as any).branch || 'Kampala Central (Head Office)';
  const resolvedBranchId = resolveBranchId(c.branchId || (c as any).branch_id, resolvedBranchName);
  const hasExplicitPersonsArray = Array.isArray((c as any).persons_in_conduct);
  const personsArr = hasExplicitPersonsArray
    ? normalizePersonsArray((c as any).persons_in_conduct, c.leadAdvocate, c.assistingAdvocates)
    : normalizePersonsArray(
        (c as any).person_in_conduct,
        c.leadAdvocate,
        c.assistingAdvocates,
        c as any
      );
  const leadAdv = personsArr[0] || String(c.leadAdvocate || '').trim();
  const assistingAdv = personsArr.slice(1);
  const personConductStr =
    personsArr.length > 0
      ? personsArr.join(', ')
      : String((c as any).person_in_conduct || leadAdv || '').trim();
  const rawPersonIds = extractCaseAdvocateIds(c);
  const rawPrimaryPersonId = String(
    (c as any).person_in_conduct_id ??
      (c as any).employee_id ??
      (c as any).lead_advocate_id ??
      rawPersonIds[0] ??
      ''
  ).trim();
  const resolvedClient = c.clientName || (c as any).client || (c as any).client_name || '';
  const resolvedDistrict = (c as any).district ?? c.courtStation ?? '';
  const resolvedSummary = (c as any).subject_matter ?? c.briefSummary ?? '';
  const resolvedInstructionsDate =
    parseDateForDb((c as any).date_of_instructions || c.filingDate) ||
    new Date().toISOString().split('T')[0];
  const resolvedHearingDate = parseDateForDb(c.hearing_date || c.nextHearingDate) || '';
  const rawCaseNo =
    c.suitNumber || (c as any).case_number || (c as any).mk_case_no || (c as any).case_no || '';
  const rawSuitNo = (c as any).suit_no || (c as any).file_code || '';
  const resolvedStatus = c.status || 'Active';
  const resolvedClosureReason =
    String(resolvedStatus).trim().toLowerCase() === 'closed'
      ? String((c as any).closure_reason ?? (c as any).closureReason ?? '').trim()
      : '';
  const yoc = (c as any).year_of_closure;
  const closedDate =
    yoc && Number.isFinite(Number(yoc)) && Number(yoc) >= 1900
      ? `${Number(yoc)}-12-31`
      : (c as any).closed_date || '';
  const partiesArr = Array.isArray(c.parties) ? c.parties : [];
  const opposingPartyVal =
    (c as any).opposing_party ||
    (c as any).opposingParty ||
    c.opposingFirm ||
    c.opposingCounsel ||
    '';
  const metadataObj = buildCaseMetadata({
    ...c,
    branchId: resolvedBranchId,
    branchName: resolvedBranchName,
    suitNumber: rawCaseNo,
    case_number: rawCaseNo,
    suit_no: rawSuitNo,
    clientName: resolvedClient,
    district: resolvedDistrict,
    subject_matter: resolvedSummary,
    date_of_instructions: resolvedInstructionsDate,
    hearing_date: resolvedHearingDate,
    person_in_conduct: personConductStr,
    persons_in_conduct: personsArr,
    person_in_conduct_id: rawPrimaryPersonId || null,
    person_in_conduct_ids: rawPersonIds,
    leadAdvocate: leadAdv,
    assistingAdvocates: assistingAdv,
    closure_reason: resolvedClosureReason,
  });

  const row: any = {
    // Exact PocketBase `cases` top-level columns
    case_no: rawCaseNo,
    file_code: rawSuitNo,
    title: c.title || (c as any).case_title || '',
    client_name: resolvedClient,
    branch: resolvedBranchName,
    branch_id: resolvedBranchId,
    branch_name: resolvedBranchName,
    case_type: (c as any).case_type || (c as any).nature_of_case || c.division || 'Civil',
    division:
      c.division ||
      ((c as any).case_type ? `${(c as any).case_type} Division` : 'High Court (Civil Division)'),
    status: resolvedStatus,
    stage: c.stage || 'Trial (Plaintiff Stage)',
    filing_date: resolvedInstructionsDate,
    next_hearing_date: resolvedHearingDate,
    closed_date: closedDate,
    court: c.court || 'High Court of Uganda',
    judge: c.presidingJudge || (c as any).presiding_judge || (c as any).judge || '',
    lead_advocate: personConductStr,
    lead_advocate_id: rawPrimaryPersonId,
    notes: c.notes || '',
    parties: partiesArr.length > 0 ? JSON.stringify(partiesArr) : '',
    opposing_party: opposingPartyVal,
    is_archived: String(resolvedStatus).toLowerCase() === 'archived',
    is_urgent: String(c.priority || '').toLowerCase() === 'urgent' || Boolean((c as any).is_urgent),
    metadata: metadataObj,

    // Compatibility alias fields for /api/cases fallback
    mk_case_no: rawCaseNo,
    case_number: rawCaseNo,
    suit_number: rawCaseNo,
    suit_no: rawSuitNo,
    firm_ref_number: c.firmRefNumber || '',
    case_title: c.title || (c as any).case_title || '',
    client: resolvedClient,
    presiding_judge: c.presidingJudge || '',
    court_station: c.courtStation || resolvedDistrict,
    district: resolvedDistrict,
    priority: c.priority || 'Standard',
    assigned_branch: resolvedBranchName,
    lead_advocates: personConductStr,
    person_in_conduct: personConductStr,
    persons_in_conduct: personsArr,
    ...(rawPrimaryPersonId
      ? {
          person_in_conduct_id: rawPrimaryPersonId,
          employee_id: rawPrimaryPersonId,
        }
      : {}),
    ...(rawPersonIds.length > 0 ? { person_in_conduct_ids: rawPersonIds } : {}),
    assisting_advocates: assistingAdv,
    opposing_firm: c.opposingFirm || '',
    opposing_counsel: c.opposingCounsel || '',
    claim_value_ugx: Number(c.claimValueUGX) || 0,
    date_of_instructions: resolvedInstructionsDate,
    hearing_date: resolvedHearingDate,
    next_hearing_purpose: c.nextHearingPurpose || '',
    year_of_closure: (c as any).year_of_closure || null,
    closure_reason: resolvedClosureReason,
    nature_of_case: (c as any).nature_of_case || (c as any).case_type || c.division || 'Civil',
    billing_status: (c as any).billing_status || '',
    payment_status: (c as any).payment_status || '',
    brief_summary: resolvedSummary,
    subject_matter: resolvedSummary,
    target: (c as any).target || '',
    verdict: (c as any).verdict || '',
    physical_file_location: c.file_location || 'Central Registry Safe',
    file_location: c.file_location || 'Central Registry Safe',
    progressive_notes: metadataObj.progressive_notes || [],
    file_movement_history: metadataObj.file_movement_history || [],
    transfer_history: metadataObj.transfer_history || [],
    reminder_at: (c as any).reminder_at || null,
    view_category: (c as any).view_category || '',
    color_tag: (c as any).color_tag || '',
    updated_at: new Date().toISOString(),
  };

  if (!isInsert && c.id && !String(c.id).startsWith('case-')) {
    row.id = c.id;
  }

  return row;
}

export function mapPartialCaseToRow(
  c: Partial<CaseItem>,
  baseCaseOrMeta?: Partial<CaseItem> | Record<string, any> | null
): any {
  const row: any = {};
  const existingMeta = baseCaseOrMeta
    ? buildCaseMetadata(
        baseCaseOrMeta as Partial<CaseItem>,
        parseCaseMetadata((baseCaseOrMeta as any).metadata)
      )
    : {};

  if (
    c.suitNumber !== undefined ||
    (c as any).case_number !== undefined ||
    (c as any).mk_case_no !== undefined ||
    (c as any).case_no !== undefined
  ) {
    const val =
      (c as any).case_number ?? c.suitNumber ?? (c as any).mk_case_no ?? (c as any).case_no ?? '';
    row.case_no = val || '';
    row.mk_case_no = val || '';
    row.case_number = val || '';
    row.suit_number = val || '';
  }
  if ((c as any).suit_no !== undefined || (c as any).file_code !== undefined) {
    const suitNoVal = (c as any).suit_no ?? (c as any).file_code ?? '';
    row.file_code = suitNoVal || '';
    row.suit_no = suitNoVal || '';
  }
  if (c.firmRefNumber !== undefined) row.firm_ref_number = c.firmRefNumber || '';
  if (c.title !== undefined || (c as any).case_title !== undefined) {
    const titleVal = c.title !== undefined ? c.title : ((c as any).case_title ?? '');
    row.title = titleVal;
    row.case_title = titleVal;
  }
  if (c.clientName !== undefined || (c as any).client !== undefined || (c as any).client_name !== undefined) {
    const clientVal = (c as any).client ?? c.clientName ?? (c as any).client_name ?? '';
    row.client_name = clientVal;
    row.client = clientVal;
  }
  if (c.court !== undefined) row.court = c.court;
  if (c.division !== undefined || (c as any).case_type !== undefined || (c as any).nature_of_case !== undefined) {
    row.division = c.division ?? (c as any).case_type ?? (c as any).nature_of_case ?? '';
  }
  if ((c as any).case_type !== undefined || (c as any).nature_of_case !== undefined) {
    const nat = (c as any).case_type ?? (c as any).nature_of_case ?? '';
    row.case_type = nat;
    row.nature_of_case = nat;
  }
  if (c.presidingJudge !== undefined || (c as any).presiding_judge !== undefined || (c as any).judge !== undefined) {
    const judgeVal = c.presidingJudge ?? (c as any).presiding_judge ?? (c as any).judge ?? '';
    row.judge = judgeVal;
    row.presiding_judge = judgeVal;
  }
  if (c.courtStation !== undefined || (c as any).district !== undefined) {
    const stationVal = (c as any).district !== undefined ? (c as any).district : (c.courtStation ?? '');
    row.court_station = stationVal || '';
    row.district = stationVal || '';
  }
  if (c.stage !== undefined) row.stage = c.stage;
  if (c.priority !== undefined) {
    row.priority = c.priority;
    row.is_urgent = String(c.priority).toLowerCase() === 'urgent';
  }
  const hasExplicitBranchUpdate =
    c.branchId !== undefined ||
    (c as any).branch_id !== undefined ||
    c.branchName !== undefined ||
    (c as any).branch !== undefined ||
    (c as any).assigned_branch !== undefined ||
    (c as any).branch_name !== undefined;

  const baseBranchName =
    (baseCaseOrMeta as any)?.branchName ||
    (baseCaseOrMeta as any)?.branch_name ||
    (baseCaseOrMeta as any)?.assigned_branch ||
    (baseCaseOrMeta as any)?.branch ||
    existingMeta?.branch_name ||
    existingMeta?.assigned_branch ||
    existingMeta?.branch ||
    '';
  const baseBranchId =
    (baseCaseOrMeta as any)?.branch_id ||
    (baseCaseOrMeta as any)?.branchId ||
    existingMeta?.branch_id ||
    existingMeta?.branchId ||
    '';

  const alignBranchIdWithPbAuth = (
    candidateBranchId: string,
    candidateBranchName: string
  ): string => {
    const canonical = resolveBranchId(candidateBranchId, candidateBranchName);
    const pbAuthRec = (pb.authStore.record as Record<string, any> | null) || null;
    if (!pbAuthRec) return canonical;
    const isPbRuleSuper =
      pbAuthRec.is_super_admin === true ||
      String(pbAuthRec.role || '').trim().toLowerCase() === 'super_admin';
    if (isPbRuleSuper) {
      return canonical;
    }
    const authRawBranchId = String(pbAuthRec.branch_id || '').trim();
    if (!authRawBranchId) return canonical;
    const authCanonical = resolveBranchId(
      authRawBranchId,
      pbAuthRec.branch_name || pbAuthRec.branchName || pbAuthRec.branch
    );
    // Match PocketBase updateRule (`branch_id = @request.auth.branch_id`) verbatim when canonical branch matches
    if (authCanonical && authCanonical === canonical) {
      return authRawBranchId;
    }
    return canonical;
  };

  if (hasExplicitBranchUpdate) {
    const rawBranchId = String(c.branchId ?? (c as any).branch_id ?? '').trim();
    const bName =
      c.branchName ||
      (c as any).branch_name ||
      (c as any).assigned_branch ||
      (c as any).branch ||
      baseBranchName ||
      '';
    row.branch_id = alignBranchIdWithPbAuth(rawBranchId, bName);
    row.assigned_branch = bName;
    row.branch_name = bName;
    row.branch = bName;
  } else if (baseBranchId || baseBranchName) {
    // Preserve/populate valid branch_id even on partial updates (status/stage/notes/hearings)
    // so legacy blank branch_id records are aligned with PocketBase updateRule.
    row.branch_id = alignBranchIdWithPbAuth(String(baseBranchId || '').trim(), String(baseBranchName || '').trim());
  }
  if (
    c.leadAdvocate !== undefined ||
    (c as any).person_in_conduct !== undefined ||
    (c as any).persons_in_conduct !== undefined ||
    c.assistingAdvocates !== undefined
  ) {
    const personsArr = Array.isArray((c as any).persons_in_conduct)
      ? normalizePersonsArray(
          (c as any).persons_in_conduct,
          c.leadAdvocate,
          c.assistingAdvocates
        )
      : normalizePersonsArray(
          (c as any).person_in_conduct,
          c.leadAdvocate,
          c.assistingAdvocates
        );
    const leadVal = personsArr[0] ?? c.leadAdvocate ?? '';
    const condStr =
      personsArr.length > 0 ? personsArr.join(', ') : ((c as any).person_in_conduct ?? leadVal);
    row.lead_advocate = condStr;
    row.lead_advocates = condStr;
    row.person_in_conduct = condStr;
    row.persons_in_conduct = personsArr;
    row.assisting_advocates = personsArr.slice(1);
  }
  if (
    (c as any).person_in_conduct_id !== undefined ||
    (c as any).employee_id !== undefined ||
    (c as any).lead_advocate_id !== undefined
  ) {
    const rawId = String(
      (c as any).person_in_conduct_id ??
        (c as any).employee_id ??
        (c as any).lead_advocate_id ??
        ''
    ).trim();
    row.person_in_conduct_id = rawId;
    row.employee_id = rawId;
    row.lead_advocate_id = rawId;
  }
  if ((c as any).person_in_conduct_ids !== undefined) {
    row.person_in_conduct_ids = Array.isArray((c as any).person_in_conduct_ids)
      ? (c as any).person_in_conduct_ids
          .map((id: any) => String(id || '').trim())
          .filter(Boolean)
      : [];
  }
  if (c.parties !== undefined && Array.isArray(c.parties)) {
    row.parties = JSON.stringify(c.parties);
  }
  if (c.opposingFirm !== undefined) {
    row.opposing_firm = c.opposingFirm;
    row.opposing_party = c.opposingFirm;
  }
  if (c.opposingCounsel !== undefined) row.opposing_counsel = c.opposingCounsel;
  if ((c as any).opposing_party !== undefined) row.opposing_party = (c as any).opposing_party;
  if (c.claimValueUGX !== undefined) row.claim_value_ugx = Number(c.claimValueUGX) || 0;
  if (c.filingDate !== undefined || (c as any).date_of_instructions !== undefined) {
    const rawInstr =
      (c as any).date_of_instructions !== undefined ? (c as any).date_of_instructions : c.filingDate;
    const fd = parseDateForDb(rawInstr) || '';
    row.filing_date = fd;
    row.date_of_instructions = fd;
  }
  if (c.hearing_date !== undefined || c.nextHearingDate !== undefined) {
    const rawHearing = c.hearing_date !== undefined ? c.hearing_date : c.nextHearingDate;
    const hd = parseDateForDb(rawHearing) || '';
    row.hearing_date = hd;
    row.next_hearing_date = hd;
  }
  if (c.nextHearingPurpose !== undefined) row.next_hearing_purpose = c.nextHearingPurpose;
  if (c.status !== undefined) {
    row.status = c.status;
    row.is_archived = String(c.status).toLowerCase() === 'archived';
    if (String(c.status).trim().toLowerCase() !== 'closed') {
      row.closure_reason = '';
    }
  }
  if ((c as any).closure_reason !== undefined || (c as any).closureReason !== undefined) {
    const effectiveStatus = String(
      c.status !== undefined ? c.status : existingMeta?.status || ''
    )
      .trim()
      .toLowerCase();
    const rawReason = String((c as any).closure_reason ?? (c as any).closureReason ?? '').trim();
    row.closure_reason = effectiveStatus === 'closed' ? rawReason : '';
  }
  if ((c as any).year_of_closure !== undefined) {
    const yoc = (c as any).year_of_closure;
    const yocNum = yoc === null || yoc === '' ? '' : Number(yoc) || '';
    row.year_of_closure = yocNum;
    row.closed_date = yocNum ? `${yocNum}-12-31` : '';
  }
  if ((c as any).billing_status !== undefined) row.billing_status = (c as any).billing_status || '';
  if ((c as any).payment_status !== undefined) row.payment_status = (c as any).payment_status || '';
  if (c.briefSummary !== undefined || (c as any).subject_matter !== undefined) {
    const sumVal =
      (c as any).subject_matter !== undefined ? (c as any).subject_matter : (c.briefSummary ?? '');
    row.brief_summary = sumVal;
    row.subject_matter = sumVal;
  }
  if (c.notes !== undefined) row.notes = c.notes;
  if ((c as any).target !== undefined) row.target = (c as any).target;
  if ((c as any).verdict !== undefined) row.verdict = (c as any).verdict;
  if (c.file_location !== undefined || (c as any).physical_file_location !== undefined) {
    const loc = c.file_location ?? (c as any).physical_file_location ?? '';
    row.file_location = loc;
    row.physical_file_location = loc;
  }
  if ((c as any).progressiveNotes !== undefined || (c as any).progressive_notes !== undefined) {
    row.progressive_notes = (c as any).progressiveNotes ?? (c as any).progressive_notes ?? [];
  }
  if ((c as any).fileMovementHistory !== undefined || (c as any).file_movement_history !== undefined) {
    row.file_movement_history = (c as any).fileMovementHistory ?? (c as any).file_movement_history ?? [];
  }
  if ((c as any).transferHistory !== undefined || (c as any).transfer_history !== undefined) {
    row.transfer_history = (c as any).transferHistory ?? (c as any).transfer_history ?? [];
  }
  if ((c as any).reminder_at !== undefined) row.reminder_at = (c as any).reminder_at || null;
  if ((c as any).view_category !== undefined) row.view_category = (c as any).view_category || '';
  if ((c as any).color_tag !== undefined) row.color_tag = (c as any).color_tag || '';

  row.metadata = buildCaseMetadata(c, existingMeta);
  row.updated_at = new Date().toISOString();
  return row;
}

export function mapRowToHearing(row: any): CourtHearing {
  return {
    id: row.id,
    caseId: row.case_id || row.caseId,
    suitNumber: row.suit_number || row.suitNumber,
    caseTitle: row.case_title || row.caseTitle,
    hearingDate: row.hearing_date || row.hearingDate,
    hearingTime: row.hearing_time || row.hearingTime || '09:30 AM',
    courtName: row.court_name || row.courtName,
    division: row.division,
    courtRoom: row.court_room || row.courtRoom || '',
    presidingJudge: row.presiding_judge || row.presidingJudge || '',
    hearingPurpose: row.hearing_purpose || row.hearingPurpose || 'Mention',
    leadCounsel: row.lead_counsel || row.leadCounsel || '',
    assignedAdvocates: Array.isArray(row.assigned_advocates)
      ? row.assigned_advocates
      : Array.isArray(row.assignedAdvocates)
      ? row.assignedAdvocates
      : [],
    status: row.status || 'Scheduled',
    courtNotes: row.court_notes || row.courtNotes || '',
    branchId: row.branch_id || row.branchId || 'ftp-reg',
  } as CourtHearing;
}

export function mapHearingToRow(h: Partial<CourtHearing>): any {
  return {
    case_id: h.caseId,
    suit_number: h.suitNumber,
    case_title: h.caseTitle,
    hearing_date: parseDateForDb(h.hearingDate) || new Date().toISOString().split('T')[0],
    hearing_time: h.hearingTime || '09:30 AM',
    court_name: h.courtName || 'High Court of Uganda',
    division: h.division || 'High Court (Civil Division)',
    court_room: h.courtRoom || '',
    presiding_judge: h.presidingJudge || '',
    hearing_purpose: h.hearingPurpose || 'Hearing',
    lead_counsel: h.leadCounsel || '',
    assigned_advocates: h.assignedAdvocates || [],
    status: h.status || 'Scheduled',
    court_notes: h.courtNotes || '',
    branch_id: resolveBranchId(h.branchId),
  };
}

export function mapRowToDocument(row: any): PleadingDocument {
  const rawFormat = String(row.file_format || row.fileFormat || 'pdf').toLowerCase();
  const fileFormat: PleadingDocument['fileFormat'] =
    rawFormat === 'docx' || rawFormat === 'xlsx' || rawFormat === 'scan' ? rawFormat : 'pdf';

  return {
    id: String(row.id || ''),
    caseId: String(row.case_id || row.caseId || ''),
    suitNumber: String(row.suit_number || row.suitNumber || ''),
    title: String(row.title || row.name || 'Untitled Document'),
    documentType: (row.document_type || row.documentType || row.category || 'Correspondence') as PleadingDocument['documentType'],
    fileFormat,
    fileSize: String(row.file_size || row.fileSize || '').trim() || undefined,
    filingDate: String(
      row.filing_date || row.filingDate || row.created?.slice?.(0, 10) || ''
    ).slice(0, 10),
    filedBy: String(row.filed_by || row.filedBy || row.uploaded_by || ''),
    courtRegistryStamp: Boolean(row.court_registry_stamp ?? row.courtRegistryStamp ?? false),
    downloadUrl: row.download_url || row.downloadUrl || undefined,
    summary: String(row.summary || row.notes || '').trim() || undefined,
    version: Number(row.version) > 0 ? Number(row.version) : 1,
    branchId: row.branch_id || row.branchId || undefined,
    branchName: row.branch_name || row.branchName || row.branch || undefined,
  };
}

export function mapDocumentToRow(doc: Partial<PleadingDocument>): Record<string, any> {
  return {
    case_id: doc.caseId || '',
    suit_number: doc.suitNumber || '',
    title: doc.title || '',
    document_type: doc.documentType || 'Correspondence',
    file_format: doc.fileFormat || 'pdf',
    file_size: doc.fileSize?.trim() || '',
    filing_date: parseDateForDb(doc.filingDate) || new Date().toISOString().split('T')[0],
    filed_by: doc.filedBy || '',
    court_registry_stamp: Boolean(doc.courtRegistryStamp),
    download_url: doc.downloadUrl || '',
    summary: doc.summary?.trim() || '',
    version: Number(doc.version) > 0 ? Number(doc.version) : 1,
    branch_id: doc.branchId ? resolveBranchId(doc.branchId, doc.branchName) : '',
    branch_name: doc.branchName || '',
  };
}

function buildActorRequestHeaders(extra?: HeadersInit): Record<string, string> {
  const merged: Record<string, string> = {};
  if (extra) {
    if (extra instanceof Headers) {
      extra.forEach((v, k) => {
        merged[k] = v;
      });
    } else if (Array.isArray(extra)) {
      extra.forEach(([k, v]) => {
        merged[k] = v;
      });
    } else {
      Object.assign(merged, extra);
    }
  }
  try {
    const token = pb?.authStore?.token;
    if (token && !merged.Authorization && !merged.authorization) {
      merged.Authorization = `Bearer ${token}`;
    }
    const actor = getEffectiveUser(null);
    if (actor) {
      if (actor.id && !merged['x-user-id']) merged['x-user-id'] = String(actor.id);
      if (actor.email && !merged['x-user-email']) merged['x-user-email'] = String(actor.email);
      if (actor.name && !merged['x-user-name']) merged['x-user-name'] = String(actor.name);
      if (actor.role && !merged['x-user-role']) merged['x-user-role'] = String(actor.role);
      if (actor.branchId && !merged['x-user-branch-id']) merged['x-user-branch-id'] = String(actor.branchId);
    }
  } catch {
    // ignore actor header enrichment errors
  }
  return merged;
}

export function isProgressiveNotesOnlyCaseUpdate(updates: Record<string, any> | null | undefined): boolean {
  if (!updates || typeof updates !== 'object') return false;
  const allowedNoteKeys = new Set([
    'progressiveNotes',
    'progressive_notes',
    'lastUpdated',
    'updated_at',
  ]);
  const definedKeys = Object.keys(updates).filter((k) => updates[k] !== undefined);
  if (definedKeys.length === 0) return false;
  const hasNotesArray =
    Array.isArray((updates as any).progressiveNotes) ||
    Array.isArray((updates as any).progressive_notes);
  return hasNotesArray && definedKeys.every((k) => allowedNoteKeys.has(k));
}

async function fetchJsonFallback(url: string, init?: RequestInit): Promise<any | null> {
  if (typeof window === 'undefined') return null;
  try {
    const headers = buildActorRequestHeaders(init?.headers);
    const res = await fetch(url, { ...init, headers });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) return null;
    const json = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, json };
  } catch {
    return null;
  }
}

const CASE_EXPAND_RELATIONS =
  'person_in_conduct_id,person_in_conduct_ids,employee_id,lead_advocate_id,assisting_advocate_ids,assigned_staff_ids';

const OPTIONAL_CASE_PERSON_ID_FIELDS = [
  'person_in_conduct_id',
  'employee_id',
  'lead_advocate_id',
  'person_in_conduct_ids',
  'assisting_advocate_ids',
  'assigned_staff_ids',
];

const OPTIONAL_CASE_STRINGIFIABLE_LIST_FIELDS = [
  'assisting_advocates',
  'persons_in_conduct',
];

const OPTIONAL_CASE_DATE_FIELDS = [
  'filing_date',
  'date_of_instructions',
  'hearing_date',
  'next_hearing_date',
  'reminder_at',
  'updated_at',
];

const OPTIONAL_CASE_ALIAS_FIELDS = [
  'updated_at',
  'suit_number',
  'case_number',
  'firm_ref_number',
  'division',
  'case_type',
  'stage',
  'priority',
  'court_station',
  'assigned_branch',
  'branch_name',
  'branch',
  'lead_advocate',
  'lead_advocates',
  'person_in_conduct',
  'client',
  'title',
  'brief_summary',
  'file_location',
  'parties',
  'progressive_notes',
  'file_movement_history',
  'transfer_history',
  'view_category',
  'color_tag',
  'claim_value_ugx',
  'next_hearing_purpose',
  'presiding_judge',
  'opposing_firm',
  'opposing_counsel',
  'year_of_closure',
  'closure_reason',
];

async function executePbCaseWrite(
  writer: (payload: Record<string, any>) => Promise<any>,
  initialPayload: Record<string, any>
): Promise<any> {
  let workingPayload: Record<string, any> = { ...initialPayload };
  const triedStatusVariants = new Set<string>();
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      return await writer(workingPayload);
    } catch (err: any) {
      const status = Number(err?.status ?? err?.response?.code ?? 0);
      const fieldErrors = err?.response?.data;
      if (status !== 400 || !fieldErrors || typeof fieldErrors !== 'object') {
        throw err;
      }

      let modified = false;
      const nextPayload = { ...workingPayload };

      OPTIONAL_CASE_STRINGIFIABLE_LIST_FIELDS.forEach((key) => {
        if (key in fieldErrors && key in nextPayload) {
          if (Array.isArray(nextPayload[key])) {
            nextPayload[key] = nextPayload[key].join(', ');
          } else {
            delete nextPayload[key];
          }
          modified = true;
        }
      });

      OPTIONAL_CASE_PERSON_ID_FIELDS.forEach((key) => {
        if (key in fieldErrors && key in nextPayload) {
          delete nextPayload[key];
          modified = true;
        }
      });

      OPTIONAL_CASE_DATE_FIELDS.forEach((key) => {
        if (key in fieldErrors && key in nextPayload) {
          const cur = nextPayload[key];
          if (cur === null || cur === undefined) {
            nextPayload[key] = '';
          } else if (typeof cur === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(cur)) {
            nextPayload[key] = `${cur} 00:00:00.000Z`;
          } else {
            delete nextPayload[key];
          }
          modified = true;
        }
      });

      if ('status' in fieldErrors && 'status' in nextPayload) {
        const curStatus = String(nextPayload.status || '').trim();
        triedStatusVariants.add(curStatus);
        const candidates = [
          curStatus.toLowerCase(),
          curStatus.replace(/\s*\/\s*.*$/, '').trim(),
          curStatus.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, ''),
          curStatus.charAt(0).toUpperCase() + curStatus.slice(1).toLowerCase(),
        ].filter((cand) => cand && !triedStatusVariants.has(cand));
        if (candidates.length > 0) {
          nextPayload.status = candidates[0];
          triedStatusVariants.add(candidates[0]);
          modified = true;
        }
      }

      if ('year_of_closure' in fieldErrors && 'year_of_closure' in nextPayload) {
        if (nextPayload.year_of_closure === '' || nextPayload.year_of_closure === null) {
          delete nextPayload.year_of_closure;
          modified = true;
        }
      }

      OPTIONAL_CASE_ALIAS_FIELDS.forEach((key) => {
        if (key in fieldErrors && key in nextPayload) {
          delete nextPayload[key];
          modified = true;
        }
      });

      if (!modified) {
        throw err;
      }
      workingPayload = nextPayload;
    }
  }
  return writer(workingPayload);
}

function buildCasesBranchFilter(
  branchId?: string,
  branchName?: string,
  staffNames?: string[]
): string {
  const cleanId = String(branchId || '').trim();
  const lowerId = cleanId.toLowerCase();
  if (!cleanId || lowerId === 'all' || lowerId === 'all firm branches' || lowerId === '(all firm branches)') {
    return '';
  }
  const meta = resolveBranchMeta(cleanId, branchName);
  const resolvedId = meta.id || cleanId;
  const cityToken = String(meta.name || branchName || '')
    .replace(/regional office/gi, '')
    .replace(/\(head office\)/gi, '')
    .replace(/central/gi, '')
    .replace(/branch/gi, '')
    .trim();

  const clauses = [`branch_id="${escapePbFilterValue(resolvedId)}"`];
  if (cleanId !== resolvedId) {
    clauses.push(`branch_id="${escapePbFilterValue(cleanId)}"`);
  }
  if (cityToken && cityToken.length >= 3) {
    const safeCity = escapePbFilterValue(cityToken);
    clauses.push(
      `branch_name~"${safeCity}"`,
      `branch~"${safeCity}"`
    );
  }
  if (Array.isArray(staffNames) && staffNames.length > 0) {
    staffNames.forEach((name) => {
      const cleanName = String(name || '').trim();
      if (cleanName.length >= 4) {
        clauses.push(`lead_advocate~"${escapePbFilterValue(cleanName)}"`);
      }
    });
  }
  return `(${clauses.join(' || ')})`;
}

export const PocketBaseService = {
  async fetchCases(options?: {
    branchId?: string;
    branchName?: string;
    staffNames?: string[];
    forceRefresh?: boolean;
  }): Promise<CaseItem[] | null> {
    const branchFilter = buildCasesBranchFilter(
      options?.branchId,
      options?.branchName,
      options?.staffNames
    );
    const hasValidPbAuth = Boolean(pb.authStore.isValid && pb.authStore.token);
    let pbSucceeded = false;
    try {
      const { data: records, error, missingCollection } = await safePbGetFullList<any>('cases', {
        sort: '-created',
        pageSize: 150,
        ...(branchFilter ? { filter: branchFilter } : {}),
        cacheTtlMs: 8000,
        skipCache: options?.forceRefresh,
      });
      if (!missingCollection && !error) {
        pbSucceeded = true;
        if (records && records.length > 0) {
          return records.map(mapRowToCase);
        }
        // If a branch-scoped filter matched 0 records (e.g. legacy/blank branch labels in PocketBase),
        // retry unfiltered once so client-side canonical branch resolution can match permitted cases.
        if (branchFilter && hasValidPbAuth) {
          const unfiltered = await safePbGetFullList<any>('cases', {
            sort: '-created',
            pageSize: 150,
            cacheTtlMs: 8000,
            skipCache: true,
          });
          if (!unfiltered.missingCollection && !unfiltered.error && unfiltered.data.length > 0) {
            return unfiltered.data.map(mapRowToCase);
          }
        }
      }
      if (error && !missingCollection) {
        console.warn('[PocketBase] cases fetch notice:', formatPocketBaseError(error));
      }
    } catch (pbErr: any) {
      if (!isMissingCollectionError(pbErr)) {
        console.warn('[PocketBase] cases fetch notice:', formatPocketBaseError(pbErr));
      }
    }
    // Fallback to backend /api/cases (which can also proxy PocketBase server-side when direct mobile calls fail or return empty)
    const apiRes = await fetchJsonFallback('/api/cases', { cache: 'no-store' });
    if (apiRes?.ok && Array.isArray(apiRes.json?.data) && apiRes.json.data.length > 0) {
      return apiRes.json.data.map(mapRowToCase);
    }
    if (pbSucceeded && hasValidPbAuth) {
      return [];
    }
    if (apiRes?.ok && Array.isArray(apiRes.json?.data)) {
      return apiRes.json.data.map(mapRowToCase);
    }
    return null;
  },

  async fetchCaseById(id: string): Promise<CaseItem | null> {
    const cleanId = String(id || '').trim();
    if (!cleanId) return null;
    if (isValidPocketBaseId(cleanId) && !isCollectionKnownMissing('cases')) {
      try {
        let record: any;
        try {
          record = await pb.collection('cases').getOne(cleanId, {
            expand: CASE_EXPAND_RELATIONS,
            requestKey: null,
          });
        } catch (expandErr: any) {
          if (Number(expandErr?.status ?? expandErr?.response?.code ?? 0) === 400) {
            record = await pb.collection('cases').getOne(cleanId, { requestKey: null });
          } else {
            throw expandErr;
          }
        }
        if (record) {
          return mapRowToCase(record);
        }
      } catch (pbErr: any) {
        if (!isMissingCollectionError(pbErr)) {
          const status = Number(pbErr?.status ?? pbErr?.response?.code ?? 0);
          if (status !== 404) {
            console.warn('[PocketBase] case detail fetch notice:', formatPocketBaseError(pbErr));
          }
        }
      }
    }
    const apiRes = await fetchJsonFallback(`/api/cases/${encodeURIComponent(cleanId)}`, {
      cache: 'no-store',
    });
    if (apiRes?.ok && apiRes.json?.success && apiRes.json?.data) {
      return mapRowToCase(apiRes.json.data);
    }
    return null;
  },

  async insertCase(caseItem: Partial<CaseItem>): Promise<CaseItem | null> {
    const activeActor = getEffectiveUser(null);
    if (isManagingPartnerUser(activeActor)) {
      throw new Error('Permission Denied: Managing Partner cannot create new case records.');
    }
    const payload = mapCaseToRow(caseItem, true);
    try {
      const created = await executePbCaseWrite(
        (p) => pb.collection('cases').create(p, { expand: CASE_EXPAND_RELATIONS }).catch((err: any) => {
          if (Number(err?.status ?? err?.response?.code ?? 0) === 400 && !err?.response?.data) {
            return pb.collection('cases').create(p);
          }
          throw err;
        }),
        payload
      );
      invalidatePbCache('pb:list:cases');
      invalidatePbCache('pb:page:cases');
      const mapped = mapRowToCase(created);
      const submittedPersons = extractCaseAdvocateNames(caseItem);
      const mergedPersons =
        submittedPersons.length > (mapped.persons_in_conduct?.length || 0)
          ? submittedPersons
          : mapped.persons_in_conduct?.length
          ? mapped.persons_in_conduct
          : submittedPersons;
      const submittedIds = extractCaseAdvocateIds(caseItem);
      const mappedIds = mapped.person_in_conduct_ids || [];
      const mergedIds =
        submittedIds.length > mappedIds.length
          ? submittedIds
          : mappedIds.length
          ? mappedIds
          : submittedIds;
      return {
        ...caseItem,
        ...mapped,
        leadAdvocate: mergedPersons[0] || mapped.leadAdvocate || caseItem.leadAdvocate || '',
        persons_in_conduct: mergedPersons,
        person_in_conduct: mergedPersons.join(', ') || mapped.person_in_conduct || '',
        assistingAdvocates: mergedPersons.slice(1),
        person_in_conduct_id: mapped.person_in_conduct_id || caseItem.person_in_conduct_id || mergedIds[0] || null,
        employee_id: mapped.employee_id || caseItem.employee_id || caseItem.person_in_conduct_id || mergedIds[0] || null,
        person_in_conduct_ids: mergedIds,
        progressiveNotes: mapped.progressiveNotes?.length
          ? mapped.progressiveNotes
          : ((caseItem as any).progressiveNotes || []),
        fileMovementHistory: mapped.fileMovementHistory?.length
          ? mapped.fileMovementHistory
          : ((caseItem as any).fileMovementHistory || []),
        transferHistory: mapped.transferHistory?.length
          ? mapped.transferHistory
          : ((caseItem as any).transferHistory || []),
      } as CaseItem;
    } catch (pbErr: any) {
      if (isMissingCollectionError(pbErr)) {
        const apiRes = await fetchJsonFallback('/api/cases', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(caseItem),
        });
        if (apiRes?.ok && apiRes.json?.success && apiRes.json?.data) {
          return mapRowToCase(apiRes.json.data);
        }
      }
      throw new Error(formatPocketBaseError(pbErr, 'Failed to save case record.'));
    }
  },

  async bulkInsertCases(
    casesToInsert: Partial<CaseItem>[],
    batchSize: number = 25,
    onProgress?: (inserted: number, total: number) => void
  ): Promise<{ success: boolean; insertedCount: number; data: CaseItem[]; errors: any[] }> {
    const activeActor = getEffectiveUser(null);
    if (isManagingPartnerUser(activeActor)) {
      return {
        success: false,
        insertedCount: 0,
        data: [],
        errors: [new Error('Permission Denied: Managing Partner cannot create or import cases.')],
      };
    }
    if (!casesToInsert || casesToInsert.length === 0) {
      return { success: true, insertedCount: 0, data: [], errors: [] };
    }

    const total = casesToInsert.length;
    const insertedRows: any[] = [];
    const errors: any[] = [];

    for (let i = 0; i < total; i += batchSize) {
      const batch = casesToInsert.slice(i, i + batchSize);
      const results = await Promise.allSettled(
        batch.map((item) =>
          executePbCaseWrite(
            (p) => pb.collection('cases').create(p),
            mapCaseToRow(item, true)
          )
        )
      );

      let missingColDetected = false;
      results.forEach((res) => {
        if (res.status === 'fulfilled') {
          insertedRows.push(res.value);
        } else {
          if (isMissingCollectionError(res.reason)) {
            missingColDetected = true;
          } else {
            errors.push(new Error(formatPocketBaseError(res.reason, 'Case import row failed')));
          }
        }
      });

      if (missingColDetected) {
        const apiRes = await fetchJsonFallback('/api/cases/batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ cases: batch }),
        });
        if (apiRes?.ok && apiRes.json?.success && Array.isArray(apiRes.json.data)) {
          insertedRows.push(...apiRes.json.data);
        } else {
          errors.push(new Error('Cases data collection is unavailable (404).'));
        }
      }

      if (onProgress) {
        onProgress(Math.min(i + batchSize, total), total);
      }
    }

    invalidatePbCache('pb:list:cases');
    invalidatePbCache('pb:page:cases');

    return {
      success: insertedRows.length > 0 || errors.length === 0,
      insertedCount: insertedRows.length,
      data: insertedRows.map(mapRowToCase),
      errors,
    };
  },

  async updateCase(
    id: string,
    updates: Partial<CaseItem>,
    existingCase?: Partial<CaseItem> | null
  ): Promise<CaseItem | null> {
    const rawId = String(id || '').trim();
    if (!rawId) return null;
    const activeActor = getEffectiveUser(null);
    const isMpActor = isManagingPartnerUser(activeActor);
    const isNoteOnlyUpdate = isProgressiveNotesOnlyCaseUpdate(updates as any);
    const isKampalaAdminActor = isKampalaCaseEditAdminUser(activeActor);
    const enforceKampalaOnly = isKampalaAdminActor && !(isMpActor && isNoteOnlyUpdate);

    if (enforceKampalaOnly) {
      const updatesSpecifyBranch = Boolean(
        updates.branchId ||
          (updates as any).branch_id ||
          updates.branchName ||
          (updates as any).branch_name ||
          (updates as any).branch ||
          (updates as any).assigned_branch
      );
      if (updatesSpecifyBranch && !isKampalaBranch(updates as any)) {
        throw new Error(
          'Permission Denied: Editing and updating cases is restricted to the Kampala branch.'
        );
      }
    }

    // Ensure active PocketBase user token is refreshed before attempting an authenticated update
    if (pb.authStore.token && (!pb.authStore.isValid || !pb.authStore.record)) {
      try {
        await pb.collection('users').authRefresh();
      } catch (refreshErr: any) {
        const st = Number(refreshErr?.status ?? refreshErr?.response?.code ?? 0);
        if (st === 401 || st === 403 || st === 404) {
          pb.authStore.clear();
        }
      }
    }

    const extractCaseLookupRef = (source?: any): string =>
      String(
        source?.case_no ||
          source?.mk_case_no ||
          source?.case_number ||
          source?.suitNumber ||
          source?.file_code ||
          source?.suit_no ||
          ''
      ).trim();

    const lookupRef = extractCaseLookupRef(existingCase) || extractCaseLookupRef(updates);

    const resolveLivePbCaseRecord = async (candidateId: string): Promise<any | null> => {
      if (!pb.authStore.token || !pb.authStore.isValid || isCollectionKnownMissing('cases')) {
        return null;
      }
      if (isValidPocketBaseId(candidateId)) {
        try {
          const direct = await pb.collection('cases').getOne(candidateId, { requestKey: null });
          if (direct?.id) return direct;
        } catch {
          // Fall through to case_no / file_code lookup
        }
      }
      if (lookupRef) {
        try {
          const safeRef = escapePbFilterValue(lookupRef);
          const matched = await pb
            .collection('cases')
            .getFirstListItem(`case_no="${safeRef}" || file_code="${safeRef}"`, { requestKey: null });
          if (matched?.id) return matched;
        } catch {
          // Record not matched by reference
        }
      }
      return null;
    };

    const mergeAdvocateFields = (mapped: CaseItem): CaseItem => {
      const advocatesTouched =
        updates.persons_in_conduct !== undefined ||
        (updates as any).person_in_conduct !== undefined ||
        updates.leadAdvocate !== undefined ||
        updates.assistingAdvocates !== undefined;
      const fallbackPersons = extractCaseAdvocateNames(updates);
      const mergedPersons = advocatesTouched
        ? fallbackPersons.length === 0
          ? []
          : fallbackPersons.length >= (mapped.persons_in_conduct?.length || 0)
          ? fallbackPersons
          : mapped.persons_in_conduct || fallbackPersons
        : mapped.persons_in_conduct?.length
        ? mapped.persons_in_conduct
        : fallbackPersons;
      const fallbackIds = extractCaseAdvocateIds(updates);
      const mappedIds = mapped.person_in_conduct_ids || [];
      const mergedIds = advocatesTouched
        ? fallbackPersons.length === 0
          ? []
          : fallbackIds.length >= mappedIds.length
          ? fallbackIds
          : mappedIds
        : mappedIds.length
        ? mappedIds
        : fallbackIds;
      return {
        ...mapped,
        leadAdvocate:
          advocatesTouched && fallbackPersons.length === 0
            ? ''
            : mergedPersons[0] || mapped.leadAdvocate || '',
        persons_in_conduct: mergedPersons,
        person_in_conduct:
          advocatesTouched && fallbackPersons.length === 0
            ? ''
            : mergedPersons.join(', ') || mapped.person_in_conduct || '',
        assistingAdvocates: mergedPersons.slice(1),
        person_in_conduct_id:
          advocatesTouched && fallbackPersons.length === 0
            ? null
            : mapped.person_in_conduct_id ||
              updates.person_in_conduct_id ||
              mergedIds[0] ||
              null,
        employee_id:
          advocatesTouched && fallbackPersons.length === 0
            ? null
            : mapped.employee_id ||
              updates.employee_id ||
              updates.person_in_conduct_id ||
              mergedIds[0] ||
              null,
        person_in_conduct_ids: mergedIds,
      };
    };

    const runServerCaseUpdate = async (
      targetCaseId: string,
      preparedPayload: Record<string, any>
    ): Promise<CaseItem> => {
      const serverBody = isNoteOnlyUpdate
        ? {
            progressiveNotes: (updates as any).progressiveNotes,
            ...(updates.lastUpdated !== undefined ? { lastUpdated: updates.lastUpdated } : {}),
            ...(lookupRef ? { _caseRef: lookupRef } : {}),
          }
        : {
            ...preparedPayload,
            ...(lookupRef ? { _caseRef: lookupRef } : {}),
          };
      const apiRes = await fetchJsonFallback(`/api/cases/${encodeURIComponent(targetCaseId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(serverBody),
      });
      if (apiRes?.ok && apiRes.json?.success && apiRes.json?.data) {
        invalidatePbCache('pb:list:cases');
        invalidatePbCache('pb:page:cases');
        return mergeAdvocateFields(mapRowToCase(apiRes.json.data));
      }
      const serverErr = String(apiRes?.json?.error || '').trim();
      if (apiRes?.status === 401) {
        throw new Error(
          serverErr ||
            'Your session has expired or is not authenticated. Please sign in again to update this case.'
        );
      }
      if (apiRes?.status === 403) {
        throw new Error(
          serverErr || 'Permission Denied: You are not authorized to update this case record.'
        );
      }
      if (apiRes?.status === 404) {
        throw new Error(
          serverErr ||
            'Case record was not found in the database. It may have been deleted—please refresh the case register.'
        );
      }
      throw new Error(serverErr || 'Failed to update case record.');
    };

    let targetId = rawId;
    let baseSource: Partial<CaseItem> | Record<string, any> | null = existingCase || null;

    if (!isCollectionKnownMissing('cases') && pb.authStore.token && pb.authStore.isValid) {
      const liveCase = await resolveLivePbCaseRecord(targetId);
      if (liveCase?.id) {
        targetId = String(liveCase.id);
        baseSource = liveCase;
      }
    }

    if (!isValidPocketBaseId(targetId) || isCollectionKnownMissing('cases')) {
      if (enforceKampalaOnly) {
        let verifiedExisting: any = baseSource;
        if (!verifiedExisting) {
          const checkRes = await fetchJsonFallback(`/api/cases/${encodeURIComponent(targetId)}`, {
            cache: 'no-store',
          });
          verifiedExisting = checkRes?.ok ? checkRes.json?.data || null : null;
        }
        if (!verifiedExisting || !isKampalaBranch(verifiedExisting)) {
          throw new Error(
            'Permission Denied: Editing and updating cases is restricted to the Kampala branch.'
          );
        }
      }
      const fallbackPayload = mapPartialCaseToRow(updates, baseSource);
      return await runServerCaseUpdate(targetId, fallbackPayload);
    }

    if (enforceKampalaOnly && (!baseSource || !isKampalaBranch(baseSource as any))) {
      throw new Error(
        'Permission Denied: Editing and updating cases is restricted to the Kampala branch.'
      );
    }

    const payload = mapPartialCaseToRow(updates, baseSource);

    // If no active PocketBase auth token is loaded in browser memory, route through the verified backend
    if (!pb.authStore.token || !pb.authStore.isValid) {
      return await runServerCaseUpdate(targetId, payload);
    }

    const performPbDirectUpdate = async (recordId: string, body: Record<string, any>) =>
      executePbCaseWrite(
        (p) =>
          pb
            .collection('cases')
            .update(recordId, p, { expand: CASE_EXPAND_RELATIONS })
            .catch((err: any) => {
              if (Number(err?.status ?? err?.response?.code ?? 0) === 400 && !err?.response?.data) {
                return pb.collection('cases').update(recordId, p);
              }
              throw err;
            }),
        body
      );

    try {
      let updated: any;
      try {
        updated = await performPbDirectUpdate(targetId, payload);
      } catch (firstErr: any) {
        const firstStatus = Number(firstErr?.status ?? firstErr?.response?.code ?? 0);
        // Retry once after refreshing the active PocketBase user token if expired
        if (firstStatus === 401 && pb.authStore.token) {
          try {
            await pb.collection('users').authRefresh();
            const refreshedPayload = mapPartialCaseToRow(updates, baseSource);
            updated = await performPbDirectUpdate(targetId, refreshedPayload);
          } catch {
            throw firstErr;
          }
        } else {
          throw firstErr;
        }
      }

      invalidatePbCache('pb:list:cases');
      invalidatePbCache('pb:page:cases');

      // Non-blocking mirror into server firm_database.json so all workstations stay consistent
      void fetchJsonFallback(`/api/cases/${encodeURIComponent(String(updated?.id || targetId))}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...updated,
          _mirrorOnly: true,
          _previousId: targetId !== rawId ? rawId : undefined,
        }),
      }).catch(() => {});

      return mergeAdvocateFields(mapRowToCase(updated));
    } catch (pbErr: any) {
      const pbStatus = Number(pbErr?.status ?? pbErr?.response?.code ?? 0);
      // PocketBase returns HTTP 404 ("The requested resource wasn't found.") whenever updateRule fails
      // (e.g. legacy blank/mismatched branch_id on the case record, MP cross-branch note, or stale ID)
      // as well as genuine missing records. Delegate to the verified server endpoint to resolve ID,
      // enforce permissions, align branch_id, persist to PocketBase + firm_database.json, or return
      // an accurate 401/403/404 error.
      if (
        isMissingCollectionError(pbErr) ||
        pbStatus === 404 ||
        pbStatus === 403 ||
        pbStatus === 401 ||
        pbStatus === 0
      ) {
        try {
          return await runServerCaseUpdate(targetId, payload);
        } catch (serverErr: any) {
          const msg = String(serverErr?.message || '').trim();
          if (msg) {
            throw new Error(msg);
          }
        }
      }
      if (pbStatus === 404) {
        throw new Error(
          'Unable to update this case: either the record no longer exists or your account branch does not match the case branch. Please refresh the case list or contact a Super Administrator.'
        );
      }
      throw new Error(formatPocketBaseError(pbErr, 'Failed to update case record.'));
    }
  },

  async deleteCase(id: string): Promise<boolean> {
    if (!id) return true;
    const activeActor = getEffectiveUser(null);
    if (isManagingPartnerUser(activeActor)) {
      throw new Error('Permission Denied: Managing Partner cannot delete case records.');
    }
    try {
      await pb.collection('cases').delete(id);
      invalidatePbCache('pb:list:cases');
      invalidatePbCache('pb:page:cases');
      return true;
    } catch (pbErr: any) {
      if (isMissingCollectionError(pbErr)) {
        const apiRes = await fetchJsonFallback(`/api/cases/${encodeURIComponent(id)}`, {
          method: 'DELETE',
        });
        if (apiRes?.ok && apiRes.json?.success) {
          invalidatePbCache('pb:list:cases');
          return true;
        }
      }
      throw new Error(formatPocketBaseError(pbErr, 'Failed to delete case record.'));
    }
  },

  async upsertCase(caseItem: CaseItem): Promise<CaseItem | null> {
    if (caseItem.id && isValidPocketBaseId(caseItem.id)) {
      try {
        return await this.updateCase(caseItem.id, caseItem);
      } catch {
        // Fall through to insert if record doesn't exist yet
      }
    }
    return this.insertCase(caseItem);
  },

  async fetchHearings(): Promise<CourtHearing[] | null> {
    try {
      const { data, error, missingCollection } = await safePbGetFullList<any>('court_hearings', {
        sort: '-hearing_date',
        pageSize: 100,
        cacheTtlMs: 12000,
      });
      if (missingCollection) return null;
      if (error) {
        console.warn('[PocketBase] court_hearings fetch notice:', formatPocketBaseError(error));
        return null;
      }
      return (data || []).map(mapRowToHearing);
    } catch (err: any) {
      if (!isMissingCollectionError(err)) {
        console.warn('[PocketBase] court_hearings fetch notice:', formatPocketBaseError(err));
      }
      return null;
    }
  },

  async upsertHearing(hearing: CourtHearing) {
    const row = mapHearingToRow(hearing);
    try {
      if (hearing.id && isValidPocketBaseId(hearing.id)) {
        const updated = await pb.collection('court_hearings').update(hearing.id, row).catch(() => null);
        if (updated) {
          invalidatePbCache('pb:list:court_hearings');
          return [updated];
        }
      }
      const created = await pb.collection('court_hearings').create(row);
      invalidatePbCache('pb:list:court_hearings');
      return [created];
    } catch (err: any) {
      if (isMissingCollectionError(err)) return null;
      throw err;
    }
  },

  async fetchDocuments(options?: { forceRefresh?: boolean }): Promise<PleadingDocument[] | null> {
    const cacheTtlMs = options?.forceRefresh ? 0 : 60000;
    const candidateCollections = ['documents', 'vault_items'] as const;

    for (const collectionName of candidateCollections) {
      if (isCollectionKnownMissing(collectionName)) continue;
      try {
        const { data, error, missingCollection } = await safePbGetFullList<any>(collectionName, {
          sort: '-created',
          pageSize: 200,
          cacheTtlMs,
        });
        if (missingCollection) continue;
        if (error) {
          console.warn(`[PocketBase] ${collectionName} fetch notice:`, formatPocketBaseError(error));
          return null;
        }
        return (data || []).map(mapRowToDocument);
      } catch (err: any) {
        if (isMissingCollectionError(err)) continue;
        console.warn(`[PocketBase] ${collectionName} fetch notice:`, formatPocketBaseError(err));
        return null;
      }
    }

    return null;
  },

  async createDocument(doc: Omit<PleadingDocument, 'id'>): Promise<PleadingDocument | null> {
    const row = mapDocumentToRow(doc);
    const candidateCollections = ['documents', 'vault_items'] as const;

    for (const collectionName of candidateCollections) {
      if (isCollectionKnownMissing(collectionName)) continue;
      const { data, error, missingCollection } = await safePbCreate<any>(collectionName, row);
      if (missingCollection) continue;
      if (error || !data) {
        console.warn(`[PocketBase] ${collectionName} create notice:`, formatPocketBaseError(error));
        return null;
      }
      invalidatePbCache(`pb:list:${collectionName}`);
      return mapRowToDocument(data);
    }

    return null;
  },

  async logAudit(logData: {
    case_id?: string;
    case_number?: string;
    action: 'INSERT' | 'UPDATE' | 'DELETE' | string;
    performed_by?: string;
    user_email?: string;
    user_role?: string;
    branch?: string;
    changes?: Record<string, any>;
  }): Promise<{ success: boolean; data?: any; error?: any }> {
    if (isCollectionKnownMissing('audit_logs')) {
      return { success: false, data: null };
    }
    const payload: any = {
      action: logData.action,
      case_id: logData.case_id || null,
      case_number: logData.case_number || null,
      performed_by: logData.performed_by || null,
      user_email: logData.user_email || null,
      user_role: logData.user_role || null,
      branch: logData.branch || null,
      changes: logData.changes || null,
    };
    const { data, error, missingCollection } = await safePbCreate<any>('audit_logs', payload);
    if (missingCollection || error) {
      return { success: false, error: missingCollection ? null : error };
    }
    return { success: true, data };
  },

  async fetchAuditLogs(): Promise<AuditLog[]> {
    if (isCollectionKnownMissing('audit_logs')) return [];
    const { items, error, missingCollection } = await safePbGetPage<any>('audit_logs', 1, 100, {
      sort: '-created',
    });
    if (missingCollection || error) return [];
    return (items || []).map((row: any) => ({
      ...row,
      created_at: row.created_at || row.created,
    })) as AuditLog[];
  },

  async fetchCaseAuditLogs(caseId?: string): Promise<CaseAuditLog[]> {
    if (isCollectionKnownMissing('case_audit_logs')) return [];
    const filter = caseId ? `case_id="${escapePbFilterValue(caseId)}"` : undefined;
    const { items, error, missingCollection } = await safePbGetPage<any>('case_audit_logs', 1, 100, {
      sort: '-created',
      ...(filter ? { filter } : {}),
    });
    if (missingCollection || error) return [];
    return (items || []).map((row: any) => ({
      ...row,
      timestamp: row.timestamp || row.created,
    })) as CaseAuditLog[];
  },

  async fetchBranches(options?: { skipCache?: boolean }): Promise<Branch[] | null> {
    try {
      const { data, error, missingCollection } = await safePbGetFullList<any>('branches', {
        sort: 'name',
        pageSize: 100,
        skipCache: options?.skipCache,
      });
      if (missingCollection || error) return null;

      const byKey = new Map<string, Branch>();
      for (const b of data || []) {
        const matchKey = getCanonicalBranchMatchKey({
          id: b.id,
          branch_id: b.branch_id,
          code: b.code,
          slug: b.slug,
          name: b.name,
          branch_name: b.branch_name,
          city: b.city,
          region: b.region,
        });
        const canonicalSeed = CANONICAL_FIRM_BRANCH_SEED_MAP[matchKey];
        const canonicalMeta = resolveBranchMeta(
          b.branch_id || b.code || (canonicalSeed ? canonicalSeed.id : b.id),
          b.name || b.branch_name || b.city || b.region
        );
        const resolvedId = canonicalSeed
          ? canonicalSeed.id
          : String(b.branch_id || b.slug || b.id || canonicalMeta.id).trim();
        const mapped: Branch = {
          id: resolvedId,
          name: String(b.name || b.branch_name || canonicalSeed?.name || canonicalMeta.name).trim(),
          city: String(b.city || canonicalSeed?.city || canonicalMeta.city || b.region || '').trim(),
          address: String(b.address || canonicalSeed?.address || '').trim(),
          isHeadquarters:
            b.is_headquarters !== undefined || b.isHeadquarters !== undefined
              ? Boolean(b.is_headquarters ?? b.isHeadquarters)
              : Boolean(canonicalSeed?.isHeadquarters ?? resolvedId === 'kla-hq'),
          teamLead: b.team_lead || b.teamLead || '',
          officeAdmin: b.office_admin || b.officeAdmin || '',
          clerk: b.clerk || '',
          phone: String(b.phone || canonicalSeed?.phone || '').trim(),
          caseCount: Number(b.case_count ?? b.caseCount) || 0,
          syncStatus: b.sync_status || b.syncStatus || 'synced',
          lastSyncTime: 'Just now',
          latencyMs: 12,
          lawyersCount: Number(b.lawyers_count ?? b.lawyersCount) || 0,
          activeAdvocates: Number(b.active_advocates ?? b.activeAdvocates) || 0,
          staff: [],
        };

        const dedupeKey = matchKey || resolvedId.toLowerCase();
        const existing = byKey.get(dedupeKey);
        if (!existing) {
          byKey.set(dedupeKey, mapped);
        } else {
          // Prefer record with richer metadata while keeping canonical ID
          byKey.set(dedupeKey, {
            ...existing,
            name: existing.name || mapped.name,
            city: existing.city || mapped.city,
            address: existing.address || mapped.address,
            phone: existing.phone || mapped.phone,
            isHeadquarters: existing.isHeadquarters || mapped.isHeadquarters,
          });
        }
      }

      return Array.from(byKey.values());
    } catch {
      return null;
    }
  },

  async upsertBranch(branch: Branch) {
    try {
      const payload = buildPocketBaseBranchPayload(branch);
      const targetKey = getCanonicalBranchMatchKey({
        id: branch.id,
        branch_id: payload.branch_id,
        code: payload.code,
        name: payload.name,
        branch_name: payload.branch_name,
        city: branch.city,
        region: payload.region,
      });

      const { data: existingRows, missingCollection } = await safePbGetFullList<any>('branches', {
        pageSize: 100,
        skipCache: true,
      });
      if (missingCollection) return null;

      const existingMatch = (existingRows || []).find((row: any) => {
        if (!row) return false;
        if (String(row.branch_id || '').trim() === payload.branch_id) return true;
        if (isValidPocketBaseId(branch.id) && String(row.id || '').trim() === String(branch.id).trim()) return true;
        const rowKey = getCanonicalBranchMatchKey({
          id: row.id,
          branch_id: row.branch_id,
          code: row.code,
          slug: row.slug,
          name: row.name,
          branch_name: row.branch_name,
          city: row.city,
          region: row.region,
        });
        return Boolean(targetKey && rowKey && rowKey === targetKey);
      });

      if (existingMatch?.id) {
        const updateRes = await writePocketBaseBranchRecord('update', payload, existingMatch.id);
        if (!updateRes.ok) {
          if (!updateRes.unauthorized) {
            console.warn('[PocketBase] upsertBranch update notice:', updateRes.error);
          }
          return null;
        }
        invalidatePbCache('pb:list:branches');
        return updateRes.record ? [updateRes.record] : null;
      }

      const createRes = await writePocketBaseBranchRecord('create', payload);
      if (!createRes.ok) {
        if (!createRes.unauthorized) {
          console.warn('[PocketBase] upsertBranch create notice:', createRes.error);
        }
        return null;
      }
      invalidatePbCache('pb:list:branches');
      return createRes.record ? [createRes.record] : null;
    } catch (err: any) {
      if (isMissingCollectionError(err)) return null;
      console.warn('[PocketBase] upsertBranch notice:', formatPocketBaseError(err));
      return null;
    }
  },

  async seedOrSyncBranches(options?: {
    branchesToSync?: Partial<Branch>[];
    updateExisting?: boolean;
    force?: boolean;
    skipBackendApi?: boolean;
  }): Promise<{
    success: boolean;
    seededCount: number;
    updatedCount: number;
    existingCount: number;
    totalCount: number;
    skippedUnauthorized?: boolean;
    error?: string;
  }> {
    if (!isPocketBaseConfigured) {
      return { success: false, seededCount: 0, updatedCount: 0, existingCount: 0, totalCount: 0 };
    }

    const authScope = pb.authStore.isValid && pb.authStore.record?.id
      ? String(pb.authStore.record.id)
      : 'anon';

    if (!options?.force && !options?.updateExisting && branchSeedCompletedScopes.has(authScope)) {
      return {
        success: true,
        seededCount: 0,
        updatedCount: 0,
        existingCount: CANONICAL_FIRM_BRANCH_SEEDS.length,
        totalCount: CANONICAL_FIRM_BRANCH_SEEDS.length,
      };
    }

    if (branchSeedInFlight) {
      return branchSeedInFlight;
    }

    const runSeed = async () => {
      try {
        // 1. Prefer authenticated backend sync route when available (handles server PB superuser token)
        const token = getPbAuthToken();
        if (!options?.skipBackendApi && token && typeof fetch !== 'undefined') {
          try {
            const apiRes = await fetch('/api/branches/sync', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
              },
              body: JSON.stringify({
                onlyIfMissing: !options?.updateExisting,
                branches: Array.isArray(options?.branchesToSync) ? options?.branchesToSync : undefined,
              }),
            });
            const contentType = String(apiRes.headers.get('content-type') || '').toLowerCase();
            if (apiRes.ok && contentType.includes('application/json')) {
              const json = await apiRes.json().catch(() => null);
              if (json && json.success && !json.skippedUnauthorized) {
                if ((json.seededCount || 0) > 0 || (json.updatedCount || 0) > 0) {
                  invalidatePbCache('pb:list:branches');
                }
                if ((json.totalCount || 0) >= CANONICAL_FIRM_BRANCH_SEEDS.length) {
                  branchSeedCompletedScopes.add(authScope);
                }
                return {
                  success: true,
                  seededCount: Number(json.seededCount || 0),
                  updatedCount: Number(json.updatedCount || 0),
                  existingCount: Number(json.existingCount || 0),
                  totalCount: Number(json.totalCount || 0),
                };
              }
            }
          } catch {
            // Static host or network fallback — continue cleanly to direct PocketBase check
          }
        }

        // 2. Direct PocketBase idempotent check & seed fallback
        const { data: existingRows, error: fetchErr, missingCollection } = await safePbGetFullList<any>('branches', {
          pageSize: 100,
          skipCache: true,
        });
        if (missingCollection || fetchErr) {
          return {
            success: false,
            seededCount: 0,
            updatedCount: 0,
            existingCount: 0,
            totalCount: 0,
            error: fetchErr ? formatPocketBaseError(fetchErr) : 'Branches directory is temporarily unavailable.',
          };
        }

        const existingByKey = new Map<string, any>();
        for (const row of existingRows || []) {
          if (!row) continue;
          const key = getCanonicalBranchMatchKey({
            id: row.id,
            branch_id: row.branch_id,
            code: row.code,
            slug: row.slug,
            name: row.name,
            branch_name: row.branch_name,
            city: row.city,
            region: row.region,
          });
          if (key && !existingByKey.has(key)) {
            existingByKey.set(key, row);
          }
        }

        // Build deduplicated target list: canonical 7 branches first, then any additional custom branches
        const targetMap = new Map<string, Partial<Branch>>();
        for (const seed of CANONICAL_FIRM_BRANCH_SEEDS) {
          targetMap.set(seed.id, {
            id: seed.id,
            name: seed.name,
            city: seed.city,
            address: seed.address,
            phone: seed.phone,
            isHeadquarters: seed.isHeadquarters,
            syncStatus: 'synced',
          });
        }
        for (const extra of options?.branchesToSync || []) {
          if (!extra) continue;
          const key = getCanonicalBranchMatchKey({
            id: extra.id,
            name: extra.name,
            city: extra.city,
          });
          if (!key) continue;
          const base = targetMap.get(key);
          if (!base) {
            targetMap.set(key, extra);
          } else {
            targetMap.set(key, {
              ...base,
              address: extra.address || base.address,
              phone: extra.phone || base.phone,
              teamLead: extra.teamLead || base.teamLead,
              officeAdmin: extra.officeAdmin || base.officeAdmin,
              clerk: extra.clerk || base.clerk,
            });
          }
        }

        let seededCount = 0;
        let updatedCount = 0;
        let skippedUnauthorized = false;
        const existingCount = existingByKey.size;

        for (const [key, branchTarget] of targetMap.entries()) {
          const existing = existingByKey.get(key);
          const payload = buildPocketBaseBranchPayload(branchTarget);

          if (existing?.id) {
            if (!options?.updateExisting) {
              continue;
            }
            const needsUpdate =
              (!existing.branch_id && payload.branch_id) ||
              (!existing.code && payload.code) ||
              (!existing.branch_name && payload.branch_name) ||
              (!existing.region && payload.region) ||
              (payload.address && existing.address !== payload.address) ||
              (payload.phone && existing.phone !== payload.phone) ||
              (payload.name && existing.name !== payload.name);
            if (!needsUpdate) {
              continue;
            }
            const updateRes = await writePocketBaseBranchRecord('update', payload, existing.id);
            if (updateRes.ok) {
              updatedCount += 1;
            } else if (updateRes.unauthorized) {
              skippedUnauthorized = true;
              break;
            }
            continue;
          }

          const createRes = await writePocketBaseBranchRecord('create', payload);
          if (createRes.ok && createRes.record) {
            seededCount += 1;
            existingByKey.set(key, createRes.record);
          } else if (createRes.unauthorized) {
            skippedUnauthorized = true;
            break;
          }
        }

        if (seededCount > 0 || updatedCount > 0) {
          invalidatePbCache('pb:list:branches');
        }
        if (!skippedUnauthorized && existingByKey.size >= CANONICAL_FIRM_BRANCH_SEEDS.length) {
          branchSeedCompletedScopes.add(authScope);
        }

        return {
          success: !skippedUnauthorized || existingByKey.size > 0,
          seededCount,
          updatedCount,
          existingCount,
          totalCount: existingByKey.size,
          skippedUnauthorized,
        };
      } catch (err: any) {
        return {
          success: false,
          seededCount: 0,
          updatedCount: 0,
          existingCount: 0,
          totalCount: 0,
          error: formatPocketBaseError(err),
        };
      } finally {
        branchSeedInFlight = null;
      }
    };

    branchSeedInFlight = runSeed();
    return branchSeedInFlight;
  },

  async deleteBranch(branchId: string): Promise<boolean> {
    if (!branchId) return false;
    try {
      const existingBySlug = await pb
        .collection('branches')
        .getFirstListItem(`branch_id="${escapePbFilterValue(branchId)}"`)
        .catch(() => null);
      if (existingBySlug?.id) {
        await pb.collection('branches').delete(existingBySlug.id);
        invalidatePbCache('pb:list:branches');
        return true;
      }
      if (isValidPocketBaseId(branchId)) {
        await pb.collection('branches').delete(branchId);
        invalidatePbCache('pb:list:branches');
        return true;
      }
      return false;
    } catch (err: any) {
      if (!isMissingCollectionError(err)) {
        console.warn('[PocketBase] deleteBranch notice:', formatPocketBaseError(err));
      }
      return false;
    }
  },

  async fetchUsers(options?: { skipCache?: boolean }): Promise<User[] | null> {
    return this.fetchStaff(options);
  },

  async fetchStaff(options?: { skipCache?: boolean }): Promise<User[]> {
    const res = await this.fetchStaffWithMeta(options);
    return res.users;
  },

  async fetchStaffWithMeta(options?: { skipCache?: boolean }): Promise<{
    users: User[];
    authoritative: boolean;
    deletedEmails: string[];
    deletedIds: string[];
  }> {
    const staffList: User[] = [];
    const skipCache = Boolean(options?.skipCache);

    if (skipCache) {
      invalidatePbCache('pb:list:users');
      invalidatePbCache('pb:page:users');
      invalidatePbCache('pb:list:employees');
      invalidatePbCache('pb:page:employees');
    }

    const addRecord = (row: any) => {
      if (!row || isPlaceholderFirmStaffRecord(row)) return;
      const user = mapRowToUser(row);
      if (isPlaceholderFirmStaffRecord(user)) return;
      const email = user.email.toLowerCase();
      const uid = String(user.userId || user.id || '').trim();
      const empId = String(user.employeeId || '').trim();
      if (!email && !uid && !empId) return;
      const existingIndex = staffList.findIndex((existing) => {
        const exEmail = String(existing.email || '').trim().toLowerCase();
        const exId = String(existing.id || '').trim();
        const exUid = String(existing.userId || '').trim();
        const exEmpId = String(existing.employeeId || '').trim();
        return Boolean(
          (email && exEmail === email) ||
            (uid && (exId === uid || exUid === uid)) ||
            (user.id && (exId === user.id || exUid === user.id)) ||
            (empId && (exEmpId === empId || exId === empId))
        );
      });
      if (existingIndex >= 0) {
        const prev = staffList[existingIndex];
        const canonicalId = isValidPocketBaseId(prev.userId || prev.id)
          ? (prev.userId || prev.id)
          : isValidPocketBaseId(user.userId || user.id)
          ? (user.userId || user.id)
          : (prev.id || user.id);
        staffList[existingIndex] = {
          ...prev,
          ...user,
          id: canonicalId,
          userId: prev.userId || user.userId || (isValidPocketBaseId(canonicalId) ? canonicalId : undefined),
          employeeId: user.employeeId || prev.employeeId,
          employee_id: user.employee_id || prev.employee_id || user.employeeId || prev.employeeId,
        };
      } else {
        staffList.push(user);
      }
    };

    let pbUsersCount = 0;
    let pbUsersFetchedOk = false;
    let rawPbUsers: any[] = [];
    try {
      let records: any[] = [];
      try {
        // Direct PocketBase users query without custom-field sort so auth collections never 400 or return stale cache
        records = await pb.collection('users').getFullList({ requestKey: null });
        pbUsersCount = Array.isArray(records) ? records.length : 0;
        pbUsersFetchedOk = Array.isArray(records);
      } catch (directErr: any) {
        console.warn('[PocketBase] direct users getFullList notice, trying paginated fallback:', formatPocketBaseError(directErr));
        const { data, error } = await safePbGetFullList<any>('users', {
          pageSize: 200,
          skipCache: true,
        });
        if (error) {
          console.warn('[PocketBase] users list notice:', formatPocketBaseError(error));
        } else if (Array.isArray(data)) {
          records = data;
          pbUsersCount = data.length;
          pbUsersFetchedOk = true;
        }
      }

      if (Array.isArray(records)) {
        rawPbUsers = records;
        records.forEach((r) => addRecord(r));
      }
    } catch (err: any) {
      console.warn('[PocketBase] users list notice:', formatPocketBaseError(err));
    }

    let empRows: any[] = [];
    let empReadOk = false;
    try {
      const empRes = await safePbGetFullList<any>('employees', {
        pageSize: 200,
        skipCache: true,
      });
      if (!empRes.missingCollection && !empRes.error && Array.isArray(empRes.data)) {
        empRows = [...empRes.data];
        empReadOk = true;
      }
      if ((empRows.length <= 2 || empRes.error) && !empRes.missingCollection) {
        try {
          const directEmps = await pb.collection('employees').getFullList({ batch: 200, requestKey: null });
          if (Array.isArray(directEmps)) {
            const seenIds = new Set(empRows.map((r: any) => String(r?.id || '').trim()).filter(Boolean));
            directEmps.forEach((item: any) => {
              const id = String(item?.id || '').trim();
              if (id && seenIds.has(id)) return;
              empRows.push(item);
              if (id) seenIds.add(id);
            });
            empReadOk = true;
          }
        } catch {
          // ignore direct employees fallback notice
        }
      }
      if (typeof window !== 'undefined') {
        try {
          const token = pb.authStore.token || '';
          const apiEmpRes = await fetch('/api/hr/employees', {
            headers: token ? { Authorization: `Bearer ${token}` } : undefined,
          });
          const apiEmpCt = String(apiEmpRes.headers.get('content-type') || '').toLowerCase();
          if (apiEmpRes.ok && apiEmpCt.includes('application/json')) {
            const apiEmpJson = await apiEmpRes.json().catch(() => null);
            if (Array.isArray(apiEmpJson?.data) && apiEmpJson.data.length > 0) {
              apiEmpJson.data.forEach((item: any) => {
                if (!item) return;
                const id = String(item.id || '').trim();
                const uid = String(item.user_id || '').trim();
                const em = String(item.email || '').trim().toLowerCase();
                const matchIdx = empRows.findIndex(
                  (r: any) =>
                    (id && String(r?.id || '').trim() === id) ||
                    (uid && String(r?.user_id || '').trim() === uid) ||
                    (em && String(r?.email || '').trim().toLowerCase() === em)
                );
                if (matchIdx >= 0) {
                  const prevRow = empRows[matchIdx];
                  const serverFlagMs = Date.parse(String(item.approverFlagsUpdatedAt || '')) || 0;
                  const prevFlagMs = Date.parse(String(prevRow?.approverFlagsUpdatedAt || '')) || 0;
                  const prevUpdatedMs = Date.parse(String(prevRow?.updated || prevRow?.updated_at || '')) || 0;
                  const itemUpdatedMs = Date.parse(String(item.updated || item.updated_at || '')) || 0;
                  const preferServerEmpFields = itemUpdatedMs > 0 && itemUpdatedMs >= prevUpdatedMs - 5000;
                  const cleanItemJobTitle = sanitizeRoleInputValue(item.job_title);
                  const cleanPrevJobTitle = sanitizeRoleInputValue(prevRow?.job_title);
                  const nextFieldPatch: Record<string, any> = {};
                  if (preferServerEmpFields) {
                    if ('job_title' in item) {
                      nextFieldPatch.job_title = cleanItemJobTitle;
                    }
                    if (
                      item.department &&
                      !isPlaceholderRoleValue(item.department) &&
                      !isOfficeBranchStationName(item.department)
                    ) {
                      nextFieldPatch.department = String(item.department).trim();
                    }
                    if (item.branch_id) nextFieldPatch.branch_id = String(item.branch_id).trim();
                    const resolvedItemBranchName = String(item.branch_name || item.branchName || item.branch || '').trim();
                    if (resolvedItemBranchName) nextFieldPatch.branch_name = resolvedItemBranchName;
                    if (sanitizeRoleInputValue(item.role)) nextFieldPatch.role = sanitizeRoleInputValue(item.role);
                    if (sanitizeRoleInputValue(item.role_id)) nextFieldPatch.role_id = sanitizeRoleInputValue(item.role_id);
                    if (sanitizeRoleInputValue(item.role_title)) nextFieldPatch.role_title = sanitizeRoleInputValue(item.role_title);
                    if (item.status) nextFieldPatch.status = String(item.status).trim();
                    if (item.is_active !== undefined) nextFieldPatch.is_active = Boolean(item.is_active);
                    if (item.phone_number !== undefined) nextFieldPatch.phone_number = item.phone_number;
                    if (item.date_of_birth !== undefined) nextFieldPatch.date_of_birth = item.date_of_birth;
                    if (item.has_user_account !== undefined) nextFieldPatch.has_user_account = Boolean(item.has_user_account);
                    if (item.is_system_user !== undefined) nextFieldPatch.is_system_user = Boolean(item.is_system_user);
                    if (item.full_name) nextFieldPatch.full_name = item.full_name;
                    if (item.first_name) nextFieldPatch.first_name = item.first_name;
                    if (item.last_name) nextFieldPatch.last_name = item.last_name;
                    if (item.updated || item.updated_at) nextFieldPatch.updated = item.updated || item.updated_at;
                  } else {
                    if (!cleanPrevJobTitle && cleanItemJobTitle) nextFieldPatch.job_title = cleanItemJobTitle;
                    if (
                      (!prevRow?.department ||
                        isPlaceholderRoleValue(prevRow.department) ||
                        isOfficeBranchStationName(prevRow.department)) &&
                      item.department &&
                      !isPlaceholderRoleValue(item.department) &&
                      !isOfficeBranchStationName(item.department)
                    ) {
                      nextFieldPatch.department = String(item.department).trim();
                    }
                    if (!String(prevRow?.branch_id || '').trim() && item.branch_id) nextFieldPatch.branch_id = String(item.branch_id).trim();
                    const prevBranchName = String(prevRow?.branch_name || prevRow?.branchName || prevRow?.branch || '').trim();
                    const itemFallbackBranchName = String(item.branch_name || item.branchName || item.branch || '').trim();
                    if (!prevBranchName && itemFallbackBranchName) nextFieldPatch.branch_name = itemFallbackBranchName;
                  }
                  const prevHasExplicitCan = typeof prevRow?.can_approve_leave === 'boolean';
                  const prevMissing =
                    !prevHasExplicitCan &&
                    prevRow?.is_level1_approver === undefined &&
                    prevRow?.is_level2_approver === undefined &&
                    prevRow?.is_final_approver === undefined;
                  const shouldOverlayFlags = serverFlagMs >= prevFlagMs && (serverFlagMs > 0 || prevMissing);
                  const preservePrevCan =
                    prevHasExplicitCan &&
                    !(serverFlagMs > 0 && serverFlagMs >= prevUpdatedMs - 5000);
                  if (shouldOverlayFlags || Object.keys(nextFieldPatch).length > 0) {
                    empRows[matchIdx] = {
                      ...prevRow,
                      ...nextFieldPatch,
                      ...(shouldOverlayFlags
                        ? {
                            ...(item.is_level1_approver !== undefined
                              ? { is_level1_approver: Boolean(item.is_level1_approver) }
                              : {}),
                            ...(item.is_level2_approver !== undefined
                              ? { is_level2_approver: Boolean(item.is_level2_approver) }
                              : {}),
                            ...(item.is_final_approver !== undefined
                              ? { is_final_approver: Boolean(item.is_final_approver) }
                              : {}),
                            ...(!preservePrevCan &&
                            (item.can_approve_leave !== undefined || item.canApproveLeave !== undefined)
                              ? { can_approve_leave: Boolean(item.can_approve_leave ?? item.canApproveLeave) }
                              : {}),
                            ...(item.approverFlagsUpdatedAt
                              ? { approverFlagsUpdatedAt: item.approverFlagsUpdatedAt }
                              : {}),
                          }
                        : {}),
                    };
                  }
                } else {
                  empRows.push(item);
                }
              });
              empReadOk = true;
            }
          }
        } catch {
          // ignore if /api/hr/employees unavailable
        }
      }
    } catch {
      // ignore optional employees enrichment
    }

    // Always check /api/profiles when available so server-persisted roles/titles/branches/suspension merge cleanly
    // even if PocketBase users listRule omits custom fields or limits visibility to self.
    const serverProfilesById = new Map<string, any>();
    const serverProfilesByEmail = new Map<string, any>();
    const deletedEmailSet = new Set<string>(
      readDeletedUsersLocally()
        .map((d) => String(d?.email || '').trim().toLowerCase())
        .filter(Boolean)
    );
    const deletedIdSet = new Set<string>(
      readDeletedUsersLocally()
        .map((d) => String(d?.id || '').trim())
        .filter(Boolean)
    );
    let serverAuthoritative = false;
    if (typeof window !== 'undefined') {
      try {
        const token = pb.authStore.token || '';
        const res = await fetch('/api/profiles', {
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        });
        const profilesCt = String(res.headers.get('content-type') || '').toLowerCase();
        if (res.ok && profilesCt.includes('application/json')) {
          const json = await res.json().catch(() => null);
          serverAuthoritative = Boolean(json?.authoritative);
          if (Array.isArray(json?.deletedEmails)) {
            json.deletedEmails.forEach((em: any) => {
              const clean = String(em || '').trim().toLowerCase();
              if (clean && clean !== 'infosightug@gmail.com') deletedEmailSet.add(clean);
            });
          }
          if (Array.isArray(json?.deletedIds)) {
            json.deletedIds.forEach((id: any) => {
              const clean = String(id || '').trim();
              if (clean && clean !== 'user-admin') deletedIdSet.add(clean);
            });
          }
          if (Array.isArray(json?.data)) {
            const validProfiles = json.data.filter(
              (p: any) =>
                p &&
                !isPlaceholderFirmStaffRecord(p) &&
                !isDeletedUserMatch(p, deletedEmailSet, deletedIdSet)
            );
            validProfiles.forEach((p: any) => {
              if (p.id) serverProfilesById.set(String(p.id), p);
              const pem = String(p.email || '').trim().toLowerCase();
              if (pem) serverProfilesByEmail.set(pem, p);
              addRecord(p);
            });
            if (serverAuthoritative && !pbUsersFetchedOk) {
              rawPbUsers = validProfiles;
              pbUsersCount = validProfiles.length;
              pbUsersFetchedOk = true;
            }
          }
        }
      } catch {
        // ignore if /api/profiles unavailable in static preview
      }
    }

    // PocketBase `users` listRule can restrict regular user tokens (returning 1 row) when no `_superusers`
    // admin token is configured. Treat the users list as authoritative when the server verified full visibility
    // OR when a live Super Admin PocketBase query returned > 1 rows (proving listRule did not restrict to self).
    const isAuthoritative = Boolean(
      serverAuthoritative ||
        (pbUsersFetchedOk && isStrictSuperAdmin(getEffectiveUser()) && rawPbUsers.length > 1)
    );

    if (deletedEmailSet.size > 0 || deletedIdSet.size > 0) {
      rawPbUsers = rawPbUsers.filter((u: any) => !isDeletedUserMatch(u, deletedEmailSet, deletedIdSet));
      empRows = empRows.filter((e: any) => !isDeletedUserMatch(e, deletedEmailSet, deletedIdSet));
    }

    if (empReadOk && isStrictSuperAdmin(getEffectiveUser()) && (rawPbUsers.length > 0 || isAuthoritative)) {
      try {
        const reconciled = await reconcileUserEmployeeLinks(rawPbUsers, empRows, {
          authoritativeUsersList: isAuthoritative && (serverAuthoritative || rawPbUsers.length > 1),
          employeesReadOk: empReadOk,
        });
        empRows = reconciled.employees;
      } catch {
        // non-fatal link reconciliation
      }
    }

    if (isAuthoritative) {
      pruneStaleUserLocalOverrides(rawPbUsers, { allowSingleUserPrune: serverAuthoritative });
    }

    // If PocketBase `users` listRule is not verified authoritative via superuser token, hydrate active firm
    // staff from `employees` while skipping placeholders and explicitly deleted user accounts.
    if (!isAuthoritative && typeof window !== 'undefined') {
      empRows.forEach((emp: any) => {
        if (!emp || isPlaceholderFirmStaffRecord(emp)) return;
        if (isDeletedUserMatch(emp, deletedEmailSet, deletedIdSet)) return;

        const em = String(emp?.email || '').trim().toLowerCase();
        const linkedUid = String(emp?.user_id || emp?.userId || '').trim();
        const isLinkedSystemUser = Boolean(
          emp?.has_user_account === true ||
            emp?.is_system_user === true ||
            isValidPocketBaseId(linkedUid)
        );
        if (!isLinkedSystemUser) return;
        if (!em && !linkedUid) return;
        const alreadyPresent = staffList.some(
          (u) =>
            (em && u.email.toLowerCase() === em) ||
            (linkedUid && u.id === linkedUid) ||
            (emp?.id && u.employeeId === emp.id)
        );
        if (!alreadyPresent) {
          const rawEmpTitle = sanitizeRoleInputValue(emp.role_title);
          const rawEmpJobTitle = sanitizeRoleInputValue(emp.job_title);
          const empRoleMeta = resolveUserRoleMeta(
            sanitizeRoleInputValue(emp.role),
            sanitizeRoleInputValue(emp.role_id || emp.roleId),
            undefined,
            em,
            rawEmpTitle
          );
          addRecord({
            id: isValidPocketBaseId(linkedUid) ? linkedUid : emp.id,
            email: em,
            full_name: resolveSafeFullName({
              full_name: emp.full_name,
              name: emp.name,
              first_name: emp.first_name,
              last_name: emp.last_name,
              email: em,
            }),
            role: empRoleMeta.role,
            role_id: empRoleMeta.roleId,
            role_title: resolveRoleDisplayTitle(empRoleMeta.role, rawEmpTitle || empRoleMeta.roleTitle, empRoleMeta.roleId, 'Unassigned Role'),
            ...(rawEmpJobTitle ? { job_title: rawEmpJobTitle } : {}),
            branch_id: emp.branch_id || emp.branchId,
            branch_name: emp.branch_name || emp.branchName || emp.branch || 'Kampala Central (Head Office)',
            is_suspended:
              emp.is_active === false ||
              ['inactive', 'terminated'].includes(String(emp.status || '').trim().toLowerCase()),
            status:
              emp.is_active === false ||
              ['inactive', 'terminated'].includes(String(emp.status || '').trim().toLowerCase())
                ? 'Inactive'
                : String(emp.status || '').trim() || 'Active',
            is_active:
              emp.is_active !== undefined
                ? Boolean(emp.is_active)
                : !['inactive', 'terminated'].includes(String(emp.status || '').trim().toLowerCase()),
            employee_id: emp.id,
            is_employee: emp.is_employee !== undefined ? Boolean(emp.is_employee) : true,
            has_user_account: true,
            is_system_user: true,
            is_level1_approver: Boolean(emp.is_level1_approver),
            is_level2_approver: Boolean(emp.is_level2_approver),
            is_final_approver: Boolean(emp.is_final_approver),
            date_of_birth: extractDobFromRecord(emp),
          });
        }
      });
    }

    if (!isAuthoritative && pb.authStore.isValid && pb.authStore.record) {
      addRecord(pb.authStore.record);
    }

    // Attach live linked employee_id, employee/system flags, and approver booleans across all returned users
    const localOverrides = readLocalHrOverrides();
    if (!isAuthoritative) {
      Object.values(localOverrides).forEach((ov: any) => {
        if (!ov || typeof ov !== 'object' || isPlaceholderFirmStaffRecord(ov)) return;
        if (isDeletedUserMatch(ov, deletedEmailSet, deletedIdSet)) return;
        const hasAccount = Boolean(
          ov.has_user_account ??
            ov.hasUserAccount ??
            ov.is_system_user ??
            ov.isSystemUser ??
            isValidPocketBaseId(ov.user_id || ov.userId)
        );
        if (!hasAccount) return;
        const em = String(ov.email || '').trim().toLowerCase();
        const uid = String(ov.user_id || ov.userId || ov.id || '').trim();
        if (!em && !uid) return;
        const alreadyPresent = staffList.some(
          (u) => (em && u.email.toLowerCase() === em) || (uid && u.id === uid)
        );
        if (!alreadyPresent) {
          addRecord({
            id: isValidPocketBaseId(uid) ? uid : ov.employee_id || ov.id || uid,
            email: em,
            full_name: resolveSafeFullName({
              full_name: ov.full_name,
              name: ov.name,
              first_name: ov.first_name,
              last_name: ov.last_name,
              email: em,
            }),
            role: ov.role,
            role_id: ov.role_id || ov.roleId,
            role_title: ov.role_title || ov.roleTitle,
            ...(ov.job_title ? { job_title: ov.job_title } : {}),
            branch_id: ov.branch_id || ov.branchId,
            branch_name: ov.branch_name || ov.branchName || ov.branch || 'Kampala Central (Head Office)',
            is_suspended: Boolean(ov.is_suspended) || String(ov.status || '').toLowerCase() === 'inactive',
            employee_id: ov.employee_id || ov.employeeId || null,
            is_employee: ov.is_employee !== undefined ? Boolean(ov.is_employee) : true,
            has_user_account: true,
            is_system_user: true,
            is_level1_approver: Boolean(ov.is_level1_approver ?? ov.isLevel1Approver),
            is_level2_approver: Boolean(ov.is_level2_approver ?? ov.isLevel2Approver),
            is_final_approver: Boolean(ov.is_final_approver ?? ov.isFinalApprover),
            date_of_birth: extractDobFromRecord(ov),
          });
        }
      });
    }
    const rawPbById = new Map<string, any>();
    const rawPbByEmail = new Map<string, any>();
    rawPbUsers.forEach((r) => {
      if (r?.id) rawPbById.set(String(r.id), r);
      const em = String(r?.email || '').trim().toLowerCase();
      if (em) rawPbByEmail.set(em, r);
    });

    staffList.forEach((u, idx) => {
      const matchedEmp = empRows.length > 0
        ? findMatchingEmployee(empRows, {
            employeeId: u.employeeId || u.employee_id,
            userId: u.id,
            email: u.email,
          })
        : undefined;
      const emailKey = String(u.email || '').trim().toLowerCase();
      const rawPb =
        (u.id ? rawPbById.get(String(u.id)) : undefined) ||
        (emailKey ? rawPbByEmail.get(emailKey) : undefined);
      const serverProf =
        (u.id ? serverProfilesById.get(String(u.id)) : undefined) ||
        (emailKey ? serverProfilesByEmail.get(emailKey) : undefined);
      const ov =
        (emailKey ? localOverrides[emailKey] : undefined) ||
        (matchedEmp?.id ? localOverrides[String(matchedEmp.id).trim().toLowerCase()] : undefined) ||
        (u.id ? localOverrides[String(u.id).trim().toLowerCase()] : undefined);

      const ovUpdatedMsEarly = Date.parse(String(ov?.updated_at || ov?.updatedAt || '')) || 0;
      const empUpdatedMsEarly = Date.parse(String(matchedEmp?.updated || matchedEmp?.updated_at || matchedEmp?.updatedAt || '')) || 0;
      const ovIsFreshForEmp = Boolean(
        ovUpdatedMsEarly > 0 && (empUpdatedMsEarly === 0 || ovUpdatedMsEarly >= empUpdatedMsEarly - 5000)
      );
      const resolveFlag = (
        snakeKey: 'is_level1_approver' | 'is_level2_approver' | 'is_final_approver',
        camelKey: 'isLevel1Approver' | 'isLevel2Approver' | 'isFinalApprover'
      ): boolean => {
        if (ov && ovIsFreshForEmp && (ov[snakeKey] !== undefined || ov[camelKey] !== undefined)) {
          return Boolean(ov[snakeKey] ?? ov[camelKey]);
        }
        const serverFlagMs = Date.parse(String(serverProf?.approverFlagsUpdatedAt || '')) || 0;
        const empFlagMs = Date.parse(String(matchedEmp?.approverFlagsUpdatedAt || '')) || 0;
        const serverHasFlag = Boolean(
          serverProf && (serverProf[snakeKey] !== undefined || serverProf[camelKey] !== undefined)
        );
        const empHasFlag = Boolean(
          matchedEmp && (matchedEmp[snakeKey] !== undefined || matchedEmp[camelKey] !== undefined)
        );
        const rawPbHasFlag = Boolean(
          rawPb && (rawPb[snakeKey] !== undefined || rawPb[camelKey] !== undefined)
        );
        if (empFlagMs > serverFlagMs && empHasFlag) {
          return Boolean(matchedEmp[snakeKey] ?? matchedEmp[camelKey]);
        }
        if (serverFlagMs > 0 && serverHasFlag) {
          return Boolean(serverProf[snakeKey] ?? serverProf[camelKey]);
        }
        if (empHasFlag && Boolean(matchedEmp[snakeKey] ?? matchedEmp[camelKey])) {
          return true;
        }
        if (rawPbHasFlag && Boolean(rawPb[snakeKey] ?? rawPb[camelKey])) {
          return true;
        }
        if (serverHasFlag) {
          return Boolean(serverProf[snakeKey] ?? serverProf[camelKey]);
        }
        if (empHasFlag) {
          return Boolean(matchedEmp[snakeKey] ?? matchedEmp[camelKey]);
        }
        if (ov && (ov[snakeKey] !== undefined || ov[camelKey] !== undefined)) {
          return Boolean(ov[snakeKey] ?? ov[camelKey]);
        }
        return Boolean((u as any)[camelKey] ?? (u as any)[snakeKey]);
      };

      const rawIsL1 = resolveFlag('is_level1_approver', 'isLevel1Approver');
      const rawIsL2 = resolveFlag('is_level2_approver', 'isLevel2Approver');
      const rawIsFinal = resolveFlag('is_final_approver', 'isFinalApprover');
      const explicitCanApprove: boolean | undefined = (() => {
        if (ov && ovIsFreshForEmp && (ov.can_approve_leave !== undefined || ov.canApproveLeave !== undefined)) {
          return Boolean(ov.can_approve_leave ?? ov.canApproveLeave);
        }
        const serverFlagMs = Date.parse(String(serverProf?.approverFlagsUpdatedAt || '')) || 0;
        const empFlagMs = Date.parse(String(matchedEmp?.approverFlagsUpdatedAt || '')) || 0;
        const empUpdatedMs = empUpdatedMsEarly;
        const hasEmpCan = Boolean(
          matchedEmp &&
            (typeof matchedEmp.can_approve_leave === 'boolean' || typeof matchedEmp.canApproveLeave === 'boolean')
        );
        const hasServerCan = Boolean(
          serverProf &&
            (typeof serverProf.can_approve_leave === 'boolean' || typeof serverProf.canApproveLeave === 'boolean')
        );
        const hasRawPbCan = Boolean(
          rawPb && (typeof rawPb.can_approve_leave === 'boolean' || typeof rawPb.canApproveLeave === 'boolean')
        );
        if (hasEmpCan) {
          if (serverFlagMs > empFlagMs && serverFlagMs >= empUpdatedMs - 5000 && hasServerCan) {
            return Boolean(serverProf.can_approve_leave ?? serverProf.canApproveLeave);
          }
          return Boolean(matchedEmp.can_approve_leave ?? matchedEmp.canApproveLeave);
        }
        if (hasServerCan && serverFlagMs > 0) {
          return Boolean(serverProf.can_approve_leave ?? serverProf.canApproveLeave);
        }
        if (hasRawPbCan) {
          return Boolean(rawPb.can_approve_leave ?? rawPb.canApproveLeave);
        }
        if (hasServerCan) {
          return Boolean(serverProf.can_approve_leave ?? serverProf.canApproveLeave);
        }
        if (ov && (ov.can_approve_leave !== undefined || ov.canApproveLeave !== undefined)) {
          return Boolean(ov.can_approve_leave ?? ov.canApproveLeave);
        }
        return undefined;
      })();
      const canApproveLeave =
        explicitCanApprove !== undefined
          ? explicitCanApprove
          : Boolean(rawIsL1 || rawIsL2 || rawIsFinal);
      const hydrateAllFromCanApprove =
        explicitCanApprove === true && !rawIsL1 && !rawIsL2 && !rawIsFinal;
      const isL1 = explicitCanApprove === false ? false : hydrateAllFromCanApprove ? true : rawIsL1;
      const isL2 = explicitCanApprove === false ? false : hydrateAllFromCanApprove ? true : rawIsL2;
      const isFinal = explicitCanApprove === false ? false : hydrateAllFromCanApprove ? true : rawIsFinal;
      const resolvedEmpId = matchedEmp?.id ? String(matchedEmp.id) : u.employeeId || u.employee_id || null;

      // Re-hydrate role, roleTitle, branch & suspension using timestamp-aware precedence across
      // local overrides, /api/profiles (db.users), PocketBase users, and linked employees.
      const ovUpdatedMs = Date.parse(String(ov?.updated_at || ov?.updatedAt || '')) || 0;
      const ovSuperAdminMs = Date.parse(String(ov?.superAdminUpdatedAt || '')) || 0;
      const effectiveOvMs = Math.max(ovUpdatedMs, ovSuperAdminMs);
      const serverUpdatedMs = Date.parse(String(serverProf?.updatedAt || serverProf?.updated_at || '')) || 0;
      const serverSuperAdminMs = Date.parse(String(serverProf?.superAdminUpdatedAt || '')) || 0;
      const effectiveServerMs = Math.max(serverUpdatedMs, serverSuperAdminMs);
      const pbUpdatedMs = Date.parse(String(rawPb?.updated || rawPb?.updated_at || '')) || 0;
      const empUpdatedMs = Date.parse(String(matchedEmp?.updated || matchedEmp?.updated_at || matchedEmp?.updatedAt || '')) || 0;

      const rawPbRole = sanitizeRoleInputValue(rawPb?.role);
      const rawPbRoleId = sanitizeRoleInputValue(rawPb?.role_id || rawPb?.roleId);
      const rawPbRoleTitle = sanitizeRoleInputValue(rawPb?.role_title || rawPb?.roleTitle || rawPb?.job_title || rawPb?.jobTitle);
      const serverRole = sanitizeRoleInputValue(serverProf?.role);
      const serverRoleId = sanitizeRoleInputValue(serverProf?.role_id || serverProf?.roleId);
      const serverRoleTitle = sanitizeRoleInputValue(
        serverProf?.role_title || serverProf?.roleTitle || serverProf?.job_title || serverProf?.jobTitle
      );
      const empJobTitle = sanitizeRoleInputValue(
        matchedEmp?.role_title || matchedEmp?.roleTitle || matchedEmp?.job_title || matchedEmp?.jobTitle
      );
      const empRole = sanitizeRoleInputValue(matchedEmp?.role);
      const empRoleId = sanitizeRoleInputValue(matchedEmp?.role_id || matchedEmp?.roleId);
      const ovRole = sanitizeRoleInputValue(ov?.role);
      const ovRoleId = sanitizeRoleInputValue(ov?.role_id || ov?.roleId);
      const ovRoleTitle = sanitizeRoleInputValue(ov?.role_title || ov?.roleTitle || ov?.job_title || ov?.jobTitle);

      const isNonDefaultRoleTuple = (r: string, rid: string, rt: string): boolean => {
        const rl = r.toLowerCase();
        const ridl = rid.toLowerCase();
        const rtl = rt.toLowerCase();
        const defaultR = !rl || rl === 'lawyer' || rl === 'staff' || rl === 'user';
        const defaultRid = !ridl || ridl === 'role-advocate' || ridl === 'lawyer' || ridl === 'staff' || ridl === 'user';
        const defaultRt =
          !rtl || rtl === 'litigation advocate' || rtl === 'advocate' || rtl === 'lawyer' || rtl === 'staff' || rtl === 'user';
        return !defaultR || !defaultRid || !defaultRt;
      };

      const pbHasExplicitNonFallbackRole = isNonDefaultRoleTuple(rawPbRole, rawPbRoleId, rawPbRoleTitle);
      const ovHasRole = Boolean(ovRole || ovRoleId || ovRoleTitle);
      const ovHasExplicitNonFallbackRole = isNonDefaultRoleTuple(ovRole, ovRoleId, ovRoleTitle);
      const empHasRole = Boolean(empRole || empRoleId || empJobTitle);
      const empHasExplicitNonFallbackRole = isNonDefaultRoleTuple(empRole, empRoleId, empJobTitle);
      const serverHasRole = Boolean(serverRole || serverRoleId || serverRoleTitle);
      const serverHasExplicitNonFallbackRole = isNonDefaultRoleTuple(serverRole, serverRoleId, serverRoleTitle);

      const serverHasSuperAdminRoleEdit = Boolean(
        serverSuperAdminMs > 0 && serverHasRole && serverSuperAdminMs >= Math.max(pbUpdatedMs, effectiveOvMs, empUpdatedMs) - 5000
      );
      const ovHasSuperAdminRoleEdit = Boolean(
        ovSuperAdminMs > 0 && ovHasRole && ovSuperAdminMs >= Math.max(pbUpdatedMs, effectiveServerMs, empUpdatedMs) - 5000
      );

      const preferOvRole = Boolean(
        ovHasRole &&
          !serverHasSuperAdminRoleEdit &&
          (ovHasSuperAdminRoleEdit ||
            effectiveOvMs >= Math.max(pbUpdatedMs, effectiveServerMs, empUpdatedMs) - 5000 ||
            (ovHasExplicitNonFallbackRole && !pbHasExplicitNonFallbackRole && !serverHasExplicitNonFallbackRole))
      );
      const preferEmpRole = Boolean(
        !preferOvRole &&
          !serverHasSuperAdminRoleEdit &&
          empHasExplicitNonFallbackRole &&
          !pbHasExplicitNonFallbackRole &&
          !serverHasExplicitNonFallbackRole &&
          !(serverSuperAdminMs > 0 && serverHasRole)
      );
      const preferEmpTitle = Boolean(
        !preferOvRole &&
          !serverHasSuperAdminRoleEdit &&
          !ovHasSuperAdminRoleEdit &&
          empJobTitle &&
          (preferEmpRole || (empUpdatedMs > 0 && empUpdatedMs > Math.max(pbUpdatedMs, effectiveServerMs, effectiveOvMs) + 2000))
      );
      const preferServerRole = Boolean(
        !preferOvRole &&
          !preferEmpRole &&
          serverHasRole &&
          (serverHasSuperAdminRoleEdit ||
            effectiveServerMs >= pbUpdatedMs - 5000 ||
            (serverHasExplicitNonFallbackRole && !pbHasExplicitNonFallbackRole))
      );

      const effectiveRawRole = preferOvRole
        ? (ovRole || (preferEmpRole ? empRole : serverRole) || serverRole || rawPbRole || empRole || u.role)
        : preferEmpRole
        ? (empRole || serverRole || rawPbRole || ovRole || u.role)
        : preferServerRole
        ? (serverRole || rawPbRole || empRole || ovRole || u.role)
        : pbHasExplicitNonFallbackRole
        ? rawPbRole
        : (ovRole || serverRole || empRole || rawPbRole || u.role);
      const effectiveRawRoleId = preferOvRole
        ? (ovRoleId || serverRoleId || rawPbRoleId || empRoleId || '')
        : preferEmpRole
        ? (empRoleId || serverRoleId || rawPbRoleId || ovRoleId || '')
        : preferServerRole
        ? (serverRoleId || rawPbRoleId || ovRoleId || empRoleId || '')
        : (rawPbRoleId || ovRoleId || serverRoleId || empRoleId || (pbHasExplicitNonFallbackRole ? u.roleId : ''));
      const effectiveExplicitTitle = preferOvRole
        ? (ovRoleTitle || serverRoleTitle || rawPbRoleTitle || empJobTitle || u.roleTitle || '')
        : preferEmpTitle
        ? (empJobTitle || serverRoleTitle || rawPbRoleTitle || ovRoleTitle || u.roleTitle || '')
        : preferServerRole
        ? (serverRoleTitle || rawPbRoleTitle || ovRoleTitle || empJobTitle || u.roleTitle || '')
        : (rawPbRoleTitle || serverRoleTitle || ovRoleTitle || empJobTitle || u.roleTitle || '');

      const effectiveIsSuperFlag = preferOvRole
        ? Boolean(ov?.is_super_admin ?? serverProf?.is_super_admin ?? rawPb?.is_super_admin ?? u.isSuperAdmin)
        : preferServerRole
        ? Boolean(serverProf?.is_super_admin ?? rawPb?.is_super_admin ?? ov?.is_super_admin ?? u.isSuperAdmin)
        : Boolean(rawPb?.is_super_admin ?? serverProf?.is_super_admin ?? ov?.is_super_admin ?? u.isSuperAdmin);

      const hydratedRoleMeta = resolveUserRoleMeta(
        effectiveRawRole,
        effectiveRawRoleId,
        effectiveIsSuperFlag,
        u.email,
        effectiveExplicitTitle
      );
      const hydratedRoleTitle = resolveRoleDisplayTitle(
        hydratedRoleMeta.role,
        effectiveExplicitTitle || hydratedRoleMeta.roleTitle,
        hydratedRoleMeta.roleId
      );

      const preferOvBranch =
        Boolean(ov?.branch_id || ov?.branch_name || ov?.branchName || ov?.branch) &&
        ovUpdatedMs >= Math.max(pbUpdatedMs, serverUpdatedMs) - 5000;
      const preferServerBranch =
        !preferOvBranch &&
        Boolean(serverProf?.branch_id || serverProf?.branch_name || serverProf?.branchName || serverProf?.branch) &&
        serverUpdatedMs >= pbUpdatedMs - 5000;
      const resolvedBranchMeta = preferOvBranch
        ? resolveBranchMeta(
            ov?.branch_id || ov?.branchId || u.branchId,
            ov?.branch_name || ov?.branchName || ov?.branch || u.branchName
          )
        : preferServerBranch
        ? resolveBranchMeta(
            serverProf?.branch_id || serverProf?.branchId || u.branchId,
            serverProf?.branch_name || serverProf?.branchName || serverProf?.branch || u.branchName
          )
        : resolveBranchMeta(
            u.branchId || (u as any).branch_id,
            u.branchName || (u as any).branch_name || (u as any).branch
          );

      const resolveSystemFlag = (
        snakeKey: 'has_user_account' | 'is_system_user',
        camelKey: 'hasUserAccount' | 'isSystemUser',
        fallbackVal: boolean = true
      ): boolean => {
        if (rawPb && (rawPb[snakeKey] !== undefined || rawPb[camelKey] !== undefined)) {
          return Boolean(rawPb[snakeKey] ?? rawPb[camelKey]);
        }
        if (serverProf && (serverProf[snakeKey] !== undefined || serverProf[camelKey] !== undefined)) {
          return Boolean(serverProf[snakeKey] ?? serverProf[camelKey]);
        }
        if (!isAuthoritative && u.email && !isDeletedUserMatch(u, deletedEmailSet, deletedIdSet)) {
          return true;
        }
        if (ov && (ov[snakeKey] !== undefined || ov[camelKey] !== undefined)) {
          return Boolean(ov[snakeKey] ?? ov[camelKey]);
        }
        if (matchedEmp && (matchedEmp[snakeKey] !== undefined || matchedEmp[camelKey] !== undefined)) {
          return Boolean(matchedEmp[snakeKey] ?? matchedEmp[camelKey]);
        }
        if ((u as any)[camelKey] !== undefined || (u as any)[snakeKey] !== undefined) {
          return Boolean((u as any)[camelKey] ?? (u as any)[snakeKey]);
        }
        return fallbackVal;
      };
      const hasUserAccountFlag = resolveSystemFlag('has_user_account', 'hasUserAccount', true);
      const isSystemUserFlag = resolveSystemFlag('is_system_user', 'isSystemUser', hasUserAccountFlag);

      const latestRemoteDobMs = Math.max(pbUpdatedMs, serverUpdatedMs, empUpdatedMs);
      const remoteDob = extractDobFromRecord(matchedEmp, rawPb, serverProf, u);
      const explicitOvDob = extractExplicitDobUpdate(ov);
      const preferOvDob =
        explicitOvDob.present &&
        (explicitOvDob.value !== null
          ? !remoteDob || ovUpdatedMs >= latestRemoteDobMs - 5000
          : ovUpdatedMs > 0 && latestRemoteDobMs > 0 && ovUpdatedMs > latestRemoteDobMs + 5000);
      const resolvedDob = preferOvDob ? explicitOvDob.value : (remoteDob || explicitOvDob.value);

      const ovHasSusp =
        ov &&
        (ov.is_suspended !== undefined ||
          ov.isSuspended !== undefined ||
          ov.is_active !== undefined ||
          ov.isActive !== undefined ||
          String(ov.status || '').trim() !== '');
      const serverHasSusp =
        serverProf &&
        (serverProf.is_suspended !== undefined || serverProf.isSuspended !== undefined);
      const pbHasSusp =
        rawPb && (rawPb.is_suspended !== undefined || rawPb.isSuspended !== undefined);
      const empStatusLower = String(matchedEmp?.status || '').trim().toLowerCase();
      const empHasStatus = Boolean(
        matchedEmp && (matchedEmp.is_active !== undefined || empStatusLower !== '')
      );
      const empDeactivated = Boolean(
        matchedEmp &&
          (matchedEmp.is_active === false ||
            empStatusLower === 'inactive' ||
            empStatusLower === 'terminated')
      );

      const resolvedIsSuspended = (() => {
        if (!hasUserAccountFlag || !isSystemUserFlag) {
          return false;
        }
        if (ovHasSusp && ovUpdatedMs >= Math.max(pbUpdatedMs, serverUpdatedMs, empUpdatedMs) - 5000) {
          return ov.is_suspended !== undefined || ov.isSuspended !== undefined
            ? Boolean(ov.is_suspended ?? ov.isSuspended)
            : ov.is_active !== undefined || ov.isActive !== undefined
            ? !Boolean(ov.is_active ?? ov.isActive)
            : ['inactive', 'terminated'].includes(String(ov.status || '').trim().toLowerCase());
        }
        if (empHasStatus && empUpdatedMs > Math.max(pbUpdatedMs, serverUpdatedMs) + 2000) {
          return empDeactivated;
        }
        if (serverHasSusp && serverUpdatedMs >= pbUpdatedMs - 5000) {
          return Boolean(serverProf.is_suspended ?? serverProf.isSuspended);
        }
        if (pbHasSusp && pbUpdatedMs >= empUpdatedMs - 5000) {
          return Boolean(rawPb.is_suspended ?? rawPb.isSuspended);
        }
        if (serverHasSusp) {
          return Boolean(serverProf.is_suspended ?? serverProf.isSuspended);
        }
        if (empHasStatus) {
          return empDeactivated;
        }
        return Boolean(u.isSuspended ?? (u as any).is_suspended);
      })();

      const resolvedSuspendedReason = resolvedIsSuspended
        ? String(
            ov?.suspended_reason ??
              ov?.suspendedReason ??
              serverProf?.suspended_reason ??
              serverProf?.suspendedReason ??
              rawPb?.suspended_reason ??
              rawPb?.suspendedReason ??
              u.suspendedReason ??
              ''
          ).trim() || undefined
        : undefined;

      staffList[idx] = {
        ...u,
        role: hydratedRoleMeta.role as any,
        roleId: hydratedRoleMeta.roleId,
        role_id: hydratedRoleMeta.roleId,
        roleTitle: hydratedRoleTitle,
        role_title: hydratedRoleTitle,
        jobTitle: hydratedRoleTitle,
        job_title: hydratedRoleTitle,
        branchId: resolvedBranchMeta.id,
        branch_id: resolvedBranchMeta.id,
        branchName: resolvedBranchMeta.name,
        branch_name: resolvedBranchMeta.name,
        isSuperAdmin: hydratedRoleMeta.isSuperAdmin,
        isBranchAdmin: hydratedRoleMeta.isBranchAdmin,
        employeeId: resolvedEmpId,
        employee_id: resolvedEmpId,
        isEmployee: true,
        is_employee: true,
        hasUserAccount: hasUserAccountFlag,
        has_user_account: hasUserAccountFlag,
        isSystemUser: isSystemUserFlag,
        is_system_user: isSystemUserFlag,
        isLevel1Approver: isL1,
        is_level1_approver: isL1,
        isLevel2Approver: isL2,
        is_level2_approver: isL2,
        isFinalApprover: isFinal,
        is_final_approver: isFinal,
        canApproveLeave,
        can_approve_leave: canApproveLeave,
        isSuspended: resolvedIsSuspended,
        is_suspended: resolvedIsSuspended,
        status: !hasUserAccountFlag || !isSystemUserFlag || resolvedIsSuspended ? 'Inactive' : 'Active',
        isActive: hasUserAccountFlag && isSystemUserFlag && !resolvedIsSuspended,
        is_active: hasUserAccountFlag && isSystemUserFlag && !resolvedIsSuspended,
        suspendedReason: resolvedSuspendedReason,
        dateOfBirth: resolvedDob,
        date_of_birth: resolvedDob,
      } as any;
    });

    const filteredStaff = staffList.filter(
      (u) => !isPlaceholderFirmStaffRecord(u) && !isDeletedUserMatch(u, deletedEmailSet, deletedIdSet)
    );
    filteredStaff.sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email));
    return {
      users: filteredStaff,
      authoritative: isAuthoritative,
      deletedEmails: Array.from(deletedEmailSet),
      deletedIds: Array.from(deletedIdSet),
    };
  },

  async updateStaff(
    staffId: string,
    updates: Partial<User> & { skipApi?: boolean; previousEmail?: string }
  ): Promise<{ success: boolean; profileUpdated?: boolean; data?: any; error?: string; warning?: string }> {
    const cleanEmail = updates.email ? updates.email.trim().toLowerCase() : undefined;
    const prevEmail = updates.previousEmail ? updates.previousEmail.trim().toLowerCase() : undefined;
    const lookupEmail = prevEmail || cleanEmail;

    const cleanRoleInput = sanitizeRoleInputValue(updates.role);
    const cleanRoleIdInput = sanitizeRoleInputValue(updates.roleId || (updates as any).role_id);
    const cleanRoleTitleInput = sanitizeRoleInputValue(
      updates.roleTitle || (updates as any).role_title || updates.jobTitle || updates.job_title
    );
    const hasRoleChange = Boolean(cleanRoleInput || cleanRoleIdInput);
    const roleMeta = hasRoleChange
      ? resolveUserRoleMeta(
          cleanRoleInput,
          cleanRoleIdInput,
          updates.isSuperAdmin,
          cleanEmail || prevEmail,
          cleanRoleTitleInput
        )
      : null;

    const hasBranchChange =
      updates.branchId !== undefined ||
      (updates as any).branch_id !== undefined ||
      updates.branchName !== undefined ||
      (updates as any).branch_name !== undefined ||
      (updates as any).branch !== undefined;
    const bMeta = hasBranchChange
      ? resolveBranchMeta(
          updates.branchId || (updates as any).branch_id,
          updates.branchName || (updates as any).branch_name || (updates as any).branch
        )
      : null;

    const explicitEmployeeId = updates.employeeId ?? (updates as any).employee_id;

    const payload: Record<string, any> = {};
    if (updates.name !== undefined || (updates as any).full_name !== undefined) {
      const safeName = resolveSafeFullName({
        full_name: (updates as any).full_name,
        name: updates.name,
        email: cleanEmail || prevEmail,
      });
      payload.name = safeName;
      payload.full_name = safeName;
    }
    const emailChanged = Boolean(cleanEmail && prevEmail && cleanEmail !== prevEmail);
    if (emailChanged) {
      payload.email = cleanEmail;
      payload.emailVisibility = true;
    }
    if (roleMeta) {
      payload.role = roleMeta.role;
      payload.role_id = roleMeta.roleId;
      payload.role_title = roleMeta.isCustom
        ? (cleanRoleTitleInput || roleMeta.roleTitle)
        : resolveRoleDisplayTitle(roleMeta.role, cleanRoleTitleInput || roleMeta.roleTitle, roleMeta.roleId);
      payload.is_super_admin = roleMeta.isSuperAdmin;
      payload.is_branch_admin = roleMeta.isBranchAdmin;
    } else {
      if (cleanRoleTitleInput) payload.role_title = cleanRoleTitleInput;
      if (updates.isSuperAdmin !== undefined) payload.is_super_admin = Boolean(updates.isSuperAdmin);
      if (updates.isBranchAdmin !== undefined) payload.is_branch_admin = Boolean(updates.isBranchAdmin);
    }
    if (bMeta) {
      payload.branch_id = bMeta.id;
      payload.branch_name = bMeta.name;
    }
    if (updates.mustChangePassword !== undefined) {
      payload.must_change_password = Boolean(updates.mustChangePassword);
    }
    if (updates.isSuspended !== undefined) {
      payload.is_suspended = Boolean(updates.isSuspended);
    }
    if (updates.suspendedReason !== undefined) {
      payload.suspended_reason = updates.suspendedReason;
    }
    if (updates.advocateRollNo !== undefined) {
      payload.advocate_roll_no = updates.advocateRollNo.split(':::[PW]:')[0].trim();
    }
    if (updates.can_import_mortgages !== undefined || updates.canImportMortgages !== undefined) {
      payload.can_import_mortgages = Boolean(updates.can_import_mortgages ?? updates.canImportMortgages);
    }
    const hasApproverFlagUpdate =
      updates.isLevel1Approver !== undefined ||
      updates.is_level1_approver !== undefined ||
      updates.isLevel2Approver !== undefined ||
      updates.is_level2_approver !== undefined ||
      updates.isFinalApprover !== undefined ||
      updates.is_final_approver !== undefined ||
      updates.canApproveLeave !== undefined ||
      updates.can_approve_leave !== undefined;

    if (updates.isLevel1Approver !== undefined || updates.is_level1_approver !== undefined) {
      payload.is_level1_approver = Boolean(updates.isLevel1Approver ?? updates.is_level1_approver);
    }
    if (updates.isLevel2Approver !== undefined || updates.is_level2_approver !== undefined) {
      payload.is_level2_approver = Boolean(updates.isLevel2Approver ?? updates.is_level2_approver);
    }
    if (updates.isFinalApprover !== undefined || updates.is_final_approver !== undefined) {
      payload.is_final_approver = Boolean(updates.isFinalApprover ?? updates.is_final_approver);
    }
    if (updates.canApproveLeave !== undefined || updates.can_approve_leave !== undefined) {
      payload.can_approve_leave = Boolean(updates.canApproveLeave ?? updates.can_approve_leave);
    } else if (hasApproverFlagUpdate) {
      payload.can_approve_leave = Boolean(
        payload.is_level1_approver || payload.is_level2_approver || payload.is_final_approver
      );
    }

    const dobUpdate = extractExplicitDobUpdate(updates as any);
    if (dobUpdate.present) {
      Object.assign(payload, buildDobPersistencePayload(dobUpdate.value));
    }
    payload.is_employee = true;
    payload.has_user_account = true;
    payload.is_system_user = true;
    if (explicitEmployeeId !== undefined) {
      payload.employee_id = explicitEmployeeId || '';
    }
    const cleanNewPassword = updates.password && updates.password.trim() ? updates.password.trim() : '';
    const cleanOldPassword =
      (updates as any).oldPassword && String((updates as any).oldPassword).trim()
        ? String((updates as any).oldPassword).trim()
        : '';
    if (cleanNewPassword) {
      payload.password = cleanNewPassword;
      payload.passwordConfirm = cleanNewPassword;
      if (cleanOldPassword) {
        payload.oldPassword = cleanOldPassword;
      }
    }

    const currentActor = getEffectiveUser();
    const actorIsStrictSuperAdmin = isStrictSuperAdmin(currentActor);

    const callServerAdminUserUpdate = async (
      resolvedTargetId: string,
      requestPayload: Record<string, any>
    ): Promise<{
      ok: boolean;
      profileUpdated: boolean;
      employeeUpdated: boolean;
      employeeId?: string | null;
      employeeError?: string;
      serverMirrorUpdated?: boolean;
      record: any | null;
      error?: string;
    }> => {
      try {
        const token = pb.authStore.token || '';
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (token) headers.Authorization = `Bearer ${token}`;
        if (currentActor?.id) headers['x-user-id'] = String(currentActor.id);
        if (currentActor?.email) headers['x-user-email'] = String(currentActor.email);
        if (currentActor?.roleId || currentActor?.role) {
          headers['x-user-role'] = String(currentActor.roleId || currentActor.role);
        }
        if (currentActor?.branchId) headers['x-user-branch-id'] = String(currentActor.branchId);
        const bodyStr = JSON.stringify({
          ...requestPayload,
          userId: resolvedTargetId,
          email: cleanEmail || prevEmail || undefined,
          previousEmail: prevEmail || undefined,
          oldPassword: cleanOldPassword || undefined,
        });
        const endpointUrl = `/api/users/${encodeURIComponent(resolvedTargetId)}`;
        let response = await fetch(endpointUrl, {
          method: 'PATCH',
          headers,
          body: bodyStr,
        });
        if (response.status === 405 || response.status === 501) {
          response = await fetch(endpointUrl, {
            method: 'POST',
            headers,
            body: bodyStr,
          });
        }
        const json = await response.json().catch(() => null);
        if (!response.ok || !json?.success) {
          return {
            ok: false,
            profileUpdated: false,
            employeeUpdated: false,
            record: null,
            error: json?.error || json?.profileError || `Server update failed (HTTP ${response.status})`,
          };
        }
        return {
          ok: true,
          profileUpdated: Boolean(json?.profileUpdated),
          employeeUpdated: Boolean(json?.employeeUpdated),
          employeeId: json?.employeeId || null,
          employeeError: json?.employeeError || undefined,
          serverMirrorUpdated: Boolean(json?.serverMirrorUpdated ?? true),
          record: json?.profile || json?.user || null,
          error: json?.profileError || undefined,
        };
      } catch (serverErr: any) {
        return {
          ok: false,
          profileUpdated: false,
          employeeUpdated: false,
          record: null,
          error: serverErr?.message || 'Could not reach server user update endpoint.',
        };
      }
    };

    try {
      const explicitUserId = String((updates as any).userId || (updates as any).user_id || '').trim();
      let targetId = isValidPocketBaseId(explicitUserId)
        ? explicitUserId
        : isValidPocketBaseId(staffId)
        ? staffId
        : '';
      if (!targetId && lookupEmail) {
        const found = await pb
          .collection('users')
          .getFirstListItem(`email="${escapePbFilterValue(lookupEmail)}"`)
          .catch(() => null);
        if (found?.id) targetId = found.id;
      }

      if (!targetId && !(actorIsStrictSuperAdmin && !updates.skipApi && lookupEmail)) {
        return { success: false, profileUpdated: false, error: 'Staff account record could not be found.' };
      }
      if (!targetId) {
        targetId = staffId || lookupEmail || '';
      }

      const protectedPayload = stripProtectedSystemFlagsForNonSuperAdmin(payload, currentActor, {
        targetId,
        targetEmail: lookupEmail || cleanEmail,
      });

      const isSelfAuthRecord = Boolean(pb.authStore.record?.id && pb.authStore.record.id === targetId);
      const needsSuperuserPrivileges = Boolean(
        actorIsStrictSuperAdmin &&
          ((cleanNewPassword && (!isSelfAuthRecord || !cleanOldPassword)) || emailChanged)
      );
      const shouldSyncViaServerAdmin = Boolean(
        actorIsStrictSuperAdmin &&
          !updates.skipApi &&
          (needsSuperuserPrivileges ||
            hasRoleChange ||
            hasBranchChange ||
            hasApproverFlagUpdate ||
            updates.isSuspended !== undefined ||
            updates.name !== undefined ||
            (updates as any).full_name !== undefined ||
            updates.roleTitle !== undefined ||
            (updates as any).role_title !== undefined ||
            updates.jobTitle !== undefined ||
            updates.job_title !== undefined ||
            updates.advocateRollNo !== undefined)
      );

      let updated: any = null;
      let pbUsersUpdated = false;
      let pbUsersError: string | null = null;
      let pbEmployeesUpdated = false;
      let pbEmployeesError: string | null = null;
      let serverMirrorUpdated = false;
      let serverMirrorError: string | null = null;
      let serverRes: Awaited<ReturnType<typeof callServerAdminUserUpdate>> | null = null;

      if (shouldSyncViaServerAdmin) {
        serverRes = await callServerAdminUserUpdate(targetId, protectedPayload);
        serverMirrorUpdated = Boolean(serverRes.ok);
        if (!serverRes.ok) {
          serverMirrorError = serverRes.error || 'Server database mirror update failed.';
        }
        if (serverRes.ok && serverRes.profileUpdated && serverRes.record) {
          updated = serverRes.record;
          pbUsersUpdated = true;
        } else if (serverRes.error) {
          pbUsersError = serverRes.error;
        }
        if (serverRes.ok && serverRes.employeeUpdated) {
          pbEmployeesUpdated = true;
        } else if (serverRes.employeeError) {
          pbEmployeesError = serverRes.employeeError;
        }
      }

      if (!pbUsersUpdated) {
        try {
          const directUpdated = await writePocketBaseUserRecord(
            (p) => pb.collection('users').update(targetId, p),
            protectedPayload
          );
          updated = directUpdated;
          pbUsersUpdated = true;
          pbUsersError = null;
        } catch (primaryErr: any) {
          const status = Number(primaryErr?.status ?? primaryErr?.response?.code ?? 0);
          // If targetId was an employee ID or stale ID (404), resolve real PocketBase users record by email, employee_id, or full list
          if (status === 404 && (lookupEmail || staffId)) {
            let foundByLookup: any = lookupEmail
              ? await pb
                  .collection('users')
                  .getFirstListItem(`email="${escapePbFilterValue(lookupEmail)}"`)
                  .catch(() => null)
              : null;
            if (!foundByLookup?.id) {
              const allPbUsers = await pb
                .collection('users')
                .getFullList({ requestKey: null })
                .catch(() => []);
              const targetNameLower = String(payload.full_name || payload.name || updates.name || '').trim().toLowerCase();
              foundByLookup = (Array.isArray(allPbUsers) ? allPbUsers : []).find((u: any) => {
                const uEmail = String(u?.email || '').trim().toLowerCase();
                const uEmpId = String(u?.employee_id || '').trim();
                const uName = String(u?.full_name || u?.name || '').trim().toLowerCase();
                return Boolean(
                  (lookupEmail && uEmail === lookupEmail) ||
                    (cleanEmail && uEmail === cleanEmail) ||
                    (staffId && uEmpId === staffId) ||
                    (explicitEmployeeId && uEmpId === String(explicitEmployeeId)) ||
                    (!uEmail && targetNameLower && uName === targetNameLower)
                );
              });
            }
            if (foundByLookup?.id && String(foundByLookup.id) !== targetId) {
              targetId = String(foundByLookup.id);
              try {
                const emailUpdated = await writePocketBaseUserRecord(
                  (p) => pb.collection('users').update(targetId, p),
                  protectedPayload
                );
                updated = emailUpdated;
                pbUsersUpdated = true;
                pbUsersError = null;
              } catch (emailRetryErr: any) {
                pbUsersError = formatPocketBaseError(emailRetryErr, pbUsersError || 'User account update failed.');
              }
            }
          }
          if (!pbUsersUpdated) {
            pbUsersError = formatPocketBaseError(primaryErr, pbUsersError || 'User account update failed.');
          }
          if (!pbUsersUpdated && serverRes?.ok && serverRes.record) {
            updated = serverRes.record;
          } else if (
            !pbUsersUpdated &&
            actorIsStrictSuperAdmin &&
            !updates.skipApi &&
            !shouldSyncViaServerAdmin &&
            (status === 400 || status === 403 || status === 404)
          ) {
            const retryServerRes = await callServerAdminUserUpdate(targetId, protectedPayload);
            serverRes = retryServerRes;
            serverMirrorUpdated = Boolean(retryServerRes.ok);
            if (!retryServerRes.ok) {
              serverMirrorError = retryServerRes.error || 'Server database mirror update failed.';
            }
            if (retryServerRes.ok && retryServerRes.profileUpdated && retryServerRes.record) {
              updated = retryServerRes.record;
              pbUsersUpdated = true;
              pbUsersError = null;
            } else if (retryServerRes.ok && retryServerRes.record) {
              updated = retryServerRes.record;
              if (retryServerRes.error) pbUsersError = retryServerRes.error;
            }
            if (retryServerRes.ok && retryServerRes.employeeUpdated) {
              pbEmployeesUpdated = true;
              pbEmployeesError = null;
            } else if (retryServerRes.employeeError) {
              pbEmployeesError = retryServerRes.employeeError;
            }
          }
        }
      }

      // If direct PB users update succeeded when server mirror had not been updated yet, keep server mirror aligned
      if (pbUsersUpdated && !serverMirrorUpdated && actorIsStrictSuperAdmin && !updates.skipApi && !shouldSyncViaServerAdmin) {
        const mirrorRes = await callServerAdminUserUpdate(String(updated?.id || targetId), protectedPayload);
        serverMirrorUpdated = Boolean(mirrorRes.ok);
        if (!mirrorRes.ok) {
          serverMirrorError = mirrorRes.error || 'Server database mirror update failed.';
        }
        if (mirrorRes.ok && mirrorRes.employeeUpdated) {
          pbEmployeesUpdated = true;
          pbEmployeesError = null;
        }
      }

      // CRITICAL: If a password change was requested and the auth users record did NOT persist it,
      // never allow employee-directory sync or fallback state to report success.
      if (cleanNewPassword && !pbUsersUpdated) {
        return {
          success: false,
          profileUpdated: false,
          error:
            pbUsersError ||
            serverMirrorError ||
            'Unable to update password. Please verify your current password or contact an administrator.',
        };
      }

      if (!updated && !pbUsersUpdated && !serverMirrorUpdated && !actorIsStrictSuperAdmin) {
        return {
          success: false,
          profileUpdated: false,
          error: pbUsersError || serverMirrorError || 'Could not update staff account record.',
        };
      }

      // Ensure `updated` is always a valid object so downstream employee sync and post-save hooks never throw on null
      if (!updated) {
        updated = {
          id: targetId,
          email: cleanEmail || prevEmail || '',
          full_name: payload.full_name || updates.name || '',
          name: payload.name || updates.name || '',
          ...protectedPayload,
        };
      }

      // Preserve authoritative role, role_title, admin, branch, and suspension fields if PocketBase returned 200 OK while stripping unconfigured custom fields
      if (updated && actorIsStrictSuperAdmin) {
        updated = {
          ...updated,
          ...(protectedPayload.role !== undefined ? { role: protectedPayload.role } : {}),
          ...(protectedPayload.role_id !== undefined ? { role_id: protectedPayload.role_id } : {}),
          ...(protectedPayload.role_title !== undefined ? { role_title: protectedPayload.role_title } : {}),
          ...(protectedPayload.is_super_admin !== undefined ? { is_super_admin: protectedPayload.is_super_admin } : {}),
          ...(protectedPayload.is_branch_admin !== undefined ? { is_branch_admin: protectedPayload.is_branch_admin } : {}),
          ...(protectedPayload.branch_id !== undefined ? { branch_id: protectedPayload.branch_id } : {}),
          ...(protectedPayload.branch_name !== undefined ? { branch_name: protectedPayload.branch_name } : {}),
          ...(protectedPayload.is_suspended !== undefined ? { is_suspended: Boolean(protectedPayload.is_suspended) } : {}),
          ...(protectedPayload.suspended_reason !== undefined ? { suspended_reason: protectedPayload.suspended_reason } : {}),
          ...(protectedPayload.is_level1_approver !== undefined ? { is_level1_approver: Boolean(protectedPayload.is_level1_approver) } : {}),
          ...(protectedPayload.is_level2_approver !== undefined ? { is_level2_approver: Boolean(protectedPayload.is_level2_approver) } : {}),
          ...(protectedPayload.is_final_approver !== undefined ? { is_final_approver: Boolean(protectedPayload.is_final_approver) } : {}),
          ...(protectedPayload.can_approve_leave !== undefined ? { can_approve_leave: Boolean(protectedPayload.can_approve_leave) } : {}),
        };
      }

      let linkedEmployeeId: string | null =
        serverRes?.employeeId ||
        updated?.employee_id ||
        (typeof explicitEmployeeId === 'string' ? explicitEmployeeId : null) ||
        null;

      // Always carry the authoritative requested role/role_title into employee sync so a stripped PB users response cannot revert employees
      const authoritativeRolePatch =
        actorIsStrictSuperAdmin && (hasRoleChange || Boolean(cleanRoleTitleInput))
          ? {
              ...(protectedPayload.role !== undefined ? { role: protectedPayload.role } : {}),
              ...(protectedPayload.role_id !== undefined ? { role_id: protectedPayload.role_id } : {}),
              ...(protectedPayload.role_title !== undefined ? { role_title: protectedPayload.role_title } : {}),
              ...(protectedPayload.is_super_admin !== undefined ? { is_super_admin: protectedPayload.is_super_admin } : {}),
              ...(protectedPayload.is_branch_admin !== undefined ? { is_branch_admin: protectedPayload.is_branch_admin } : {}),
            }
          : {};

      const empSyncInput = {
        ...(dobUpdate.present ? { ...updated, ...buildDobPersistencePayload(dobUpdate.value) } : updated),
        ...authoritativeRolePatch,
        ...(protectedPayload.is_level1_approver !== undefined ? { is_level1_approver: protectedPayload.is_level1_approver } : {}),
        ...(protectedPayload.is_level2_approver !== undefined ? { is_level2_approver: protectedPayload.is_level2_approver } : {}),
        ...(protectedPayload.is_final_approver !== undefined ? { is_final_approver: protectedPayload.is_final_approver } : {}),
        ...(protectedPayload.can_approve_leave !== undefined ? { can_approve_leave: Boolean(protectedPayload.can_approve_leave) } : {}),
        ...(protectedPayload.is_suspended !== undefined ? { is_suspended: Boolean(protectedPayload.is_suspended) } : {}),
        ...(protectedPayload.suspended_reason !== undefined ? { suspended_reason: protectedPayload.suspended_reason } : {}),
      };

      const shouldRunClientEmployeeSync = Boolean(
        actorIsStrictSuperAdmin && (!pbEmployeesUpdated || !linkedEmployeeId || dobUpdate.present)
      );
      const empSync = shouldRunClientEmployeeSync
        ? await ensureEmployeeForUser(
            empSyncInput,
            {
              isEmployee: true,
              forceNameSync: updates.name !== undefined || (updates as any).full_name !== undefined,
              forceRoleSync: hasRoleChange || Boolean(cleanRoleTitleInput),
              forceBranchSync: hasBranchChange,
              forceStatusSync: updates.isSuspended !== undefined,
              forceDobSync: dobUpdate.present,
            }
          )
        : { employee: null, employeeId: linkedEmployeeId, created: false, updated: pbEmployeesUpdated, error: null };
      if (empSync.employeeId) {
        linkedEmployeeId = empSync.employeeId;
      }
      if (empSync.created || empSync.updated) {
        pbEmployeesUpdated = true;
        pbEmployeesError = null;
      } else if (empSync.error) {
        pbEmployeesError = empSync.error;
      }

      // If NEITHER users NOR employees persisted the write, fail truthfully instead of silently appearing saved
      if (!pbUsersUpdated && !pbEmployeesUpdated) {
        const failureDetails = [
          pbUsersError ? `User account: ${pbUsersError}` : null,
          pbEmployeesError ? `Employee directory: ${pbEmployeesError}` : null,
          serverMirrorError ? `Server sync: ${serverMirrorError}` : null,
        ]
          .filter(Boolean)
          .join(' | ');
        return {
          success: false,
          profileUpdated: false,
          error:
            failureDetails ||
            'Could not save changes to the user account or employee directory. Please check your session and permissions.',
        };
      }

      const warningParts: string[] = [];
      if (!pbUsersUpdated) {
        warningParts.push(
          `Saved to HR employees & server database, but the user account record could not be updated (${
            pbUsersError || 'permission denied or record not found'
          }).`
        );
      }
      if (actorIsStrictSuperAdmin && !pbEmployeesUpdated && pbEmployeesError) {
        warningParts.push(`HR employees sync notice: ${pbEmployeesError}`);
      }
      if (shouldSyncViaServerAdmin && !serverMirrorUpdated && serverMirrorError) {
        warningParts.push(`Central server mirror notice: ${serverMirrorError}`);
      }
      const syncWarning: string | undefined = warningParts.length > 0 ? warningParts.join(' ') : undefined;

      invalidatePbCache('pb:list:users');
      invalidatePbCache('pb:page:users');
      invalidatePbCache('pb:list:employees');
      invalidatePbCache('pb:page:employees');
      invalidatePbCache('pb:unified:directory');

      if (
        actorIsStrictSuperAdmin &&
        ((hasRoleChange && roleMeta) || Boolean(cleanRoleTitleInput) || hasBranchChange)
      ) {
        const persistedRoleTitle = roleMeta
          ? String(protectedPayload.role_title || roleMeta.roleTitle || '').trim()
          : String(protectedPayload.role_title || cleanRoleTitleInput || '').trim();
        const roleAndBranchOverride: Record<string, any> = {
          ...(roleMeta
            ? {
                role: protectedPayload.role || roleMeta.role,
                role_id: protectedPayload.role_id || roleMeta.roleId,
                is_super_admin: Boolean(protectedPayload.is_super_admin ?? roleMeta.isSuperAdmin),
                is_branch_admin: Boolean(protectedPayload.is_branch_admin ?? roleMeta.isBranchAdmin),
              }
            : {}),
          ...(persistedRoleTitle
            ? {
                role_title: persistedRoleTitle,
              }
            : {}),
          ...(bMeta
            ? {
                branch_id: bMeta.id,
                branch_name: bMeta.name,
              }
            : {}),
        };
        const ovEmail = cleanEmail || lookupEmail || String(updated?.email || '').trim().toLowerCase();
        if (ovEmail) writeLocalHrOverride(ovEmail, roleAndBranchOverride);
        if (linkedEmployeeId) writeLocalHrOverride(linkedEmployeeId, roleAndBranchOverride);
        if (targetId) writeLocalHrOverride(targetId, roleAndBranchOverride);
        patchCachedUnifiedDirectoryEntry(
          { id: linkedEmployeeId || targetId, employeeId: linkedEmployeeId, userId: targetId, email: ovEmail },
          {
            ...(roleAndBranchOverride.role !== undefined ? { role: roleAndBranchOverride.role } : {}),
            ...(roleAndBranchOverride.role_id !== undefined ? { roleId: roleAndBranchOverride.role_id } : {}),
            ...(persistedRoleTitle
              ? {
                  roleTitle: persistedRoleTitle,
                  jobTitle: persistedRoleTitle,
                }
              : {}),
            ...(roleAndBranchOverride.is_super_admin !== undefined
              ? { isSuperAdmin: roleAndBranchOverride.is_super_admin }
              : {}),
            ...(roleAndBranchOverride.is_branch_admin !== undefined
              ? { isBranchAdmin: roleAndBranchOverride.is_branch_admin }
              : {}),
            ...(bMeta
              ? {
                  branchId: bMeta.id,
                  branchName: bMeta.name,
                }
              : {}),
          }
        );
      }

      if (actorIsStrictSuperAdmin && updates.isSuspended !== undefined) {
        const nextSuspended = Boolean(updates.isSuspended);
        const nextReason = nextSuspended
          ? (updates.suspendedReason ?? updated?.suspended_reason ?? null)
          : null;
        const nextStatus = nextSuspended ? 'Inactive' : 'Active';
        const suspensionOverride: Record<string, any> = {
          is_suspended: nextSuspended,
          isSuspended: nextSuspended,
          suspended_reason: nextReason,
          suspendedReason: nextReason,
          status: nextStatus,
          is_active: !nextSuspended,
          isActive: !nextSuspended,
          has_user_account: true,
          is_system_user: true,
        };
        const ovEmail = cleanEmail || lookupEmail || String(updated?.email || '').trim().toLowerCase();
        if (ovEmail) writeLocalHrOverride(ovEmail, suspensionOverride);
        if (linkedEmployeeId) writeLocalHrOverride(linkedEmployeeId, suspensionOverride);
        if (targetId) writeLocalHrOverride(targetId, suspensionOverride);
        patchCachedUnifiedDirectoryEntry(
          { id: linkedEmployeeId || targetId, employeeId: linkedEmployeeId, userId: targetId, email: ovEmail },
          {
            isSuspended: nextSuspended,
            suspendedReason: nextReason || undefined,
            status: nextStatus,
            isActive: !nextSuspended,
            hasUserAccount: true,
            isSystemUser: true,
          }
        );
        patchMonthlyStaffBirthdaysCacheFromEmployee({
          id: linkedEmployeeId || targetId,
          employeeId: linkedEmployeeId,
          userId: targetId,
          email: ovEmail,
          fullName: updated?.full_name || updated?.name || updates.name,
          role: updated?.role_title || updates.roleTitle || updates.role,
          department: updated?.branch_name || updates.branchName,
          dateOfBirth: extractDobFromRecord(empSync.employee, updated),
          status: nextStatus,
          isSuspended: nextSuspended,
        });
        emitStaffBirthdaysUpdated();
      }

      if (hasApproverFlagUpdate) {
        const approverOverride: Record<string, any> = {};
        if (payload.is_level1_approver !== undefined) approverOverride.is_level1_approver = payload.is_level1_approver;
        if (payload.is_level2_approver !== undefined) approverOverride.is_level2_approver = payload.is_level2_approver;
        if (payload.is_final_approver !== undefined) approverOverride.is_final_approver = payload.is_final_approver;
        if (payload.can_approve_leave !== undefined) approverOverride.can_approve_leave = Boolean(payload.can_approve_leave);
        const ovEmail = cleanEmail || lookupEmail || String(updated?.email || '').trim().toLowerCase();
        const pbConfirmedEmpCanApprove = Boolean(
          empSync.updated &&
            typeof empSync.employee?.can_approve_leave === 'boolean' &&
            payload.can_approve_leave !== undefined &&
            empSync.employee.can_approve_leave === Boolean(payload.can_approve_leave)
        );
        const existingLocalOvs = readLocalHrOverrides();
        const shouldWriteOvKey = (key?: string | null) => {
          const norm = String(key || '').trim().toLowerCase();
          if (!norm) return false;
          if (!pbConfirmedEmpCanApprove && !serverRes?.ok) return true;
          return Boolean(existingLocalOvs[norm]);
        };
        if (shouldWriteOvKey(ovEmail)) writeLocalHrOverride(ovEmail, approverOverride);
        if (shouldWriteOvKey(linkedEmployeeId)) writeLocalHrOverride(linkedEmployeeId!, approverOverride);
        if (shouldWriteOvKey(targetId)) writeLocalHrOverride(targetId, approverOverride);
        patchCachedUnifiedDirectoryEntry(
          { id: linkedEmployeeId || targetId, employeeId: linkedEmployeeId, userId: targetId, email: ovEmail },
          {
            ...(payload.is_level1_approver !== undefined ? { isLevel1Approver: Boolean(payload.is_level1_approver) } : {}),
            ...(payload.is_level2_approver !== undefined ? { isLevel2Approver: Boolean(payload.is_level2_approver) } : {}),
            ...(payload.is_final_approver !== undefined ? { isFinalApprover: Boolean(payload.is_final_approver) } : {}),
            ...(payload.can_approve_leave !== undefined ? { canApproveLeave: Boolean(payload.can_approve_leave) } : {}),
          }
        );
      }

      if (dobUpdate.present) {
        const persistedDob = extractDobFromRecord(empSync.employee, updated) ?? dobUpdate.value;
        const overrideTarget = lookupEmail || linkedEmployeeId || targetId;
        if (overrideTarget) {
          writeLocalHrOverride(overrideTarget, { date_of_birth: persistedDob });
        }
        if (linkedEmployeeId) {
          writeLocalHrOverride(linkedEmployeeId, { date_of_birth: persistedDob });
        }
        patchCachedUnifiedDirectoryEntry(
          { id: linkedEmployeeId || targetId, employeeId: linkedEmployeeId, userId: targetId, email: lookupEmail || updated?.email },
          { dateOfBirth: persistedDob }
        );
        patchMonthlyStaffBirthdaysCacheFromEmployee({
          id: linkedEmployeeId || targetId,
          employeeId: linkedEmployeeId,
          userId: targetId,
          email: lookupEmail || updated?.email,
          fullName: updated?.full_name || updated?.name || updates.name,
          role: updated?.role_title || updates.roleTitle || updates.role,
          department: updated?.branch_name || updates.branchName,
          dateOfBirth: persistedDob,
          isSuspended: Boolean(updated?.is_suspended ?? updates.isSuspended),
        });
        emitStaffBirthdaysUpdated();
      }
      const resolvedUpdatedId = String(updated?.id || targetId || '');
      if (pb.authStore.record?.id && resolvedUpdatedId && pb.authStore.record.id === resolvedUpdatedId) {
        const rawSelfEmail = String(updated?.email || cleanEmail || prevEmail || pb.authStore.record?.email || '').trim();
        const selfEmail = rawSelfEmail.toLowerCase();
        if (cleanNewPassword && selfEmail) {
          // Changing a password rotates the session token; re-authenticate cleanly with normalized or raw email
          let reauthed = false;
          for (const candidateEmail of Array.from(new Set([selfEmail, rawSelfEmail].filter(Boolean)))) {
            try {
              const authRes = await pb.collection('users').authWithPassword(candidateEmail, cleanNewPassword);
              if (authRes?.record) {
                reauthed = true;
                break;
              }
            } catch {
              // try next candidate
            }
          }
          // Keep the central server database mirror aligned for self-service password updates
          if (!serverMirrorUpdated && !updates.skipApi && typeof window !== 'undefined') {
            try {
              const freshToken = pb.authStore.token || '';
              if (freshToken) {
                await fetch('/api/auth/update-password', {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${freshToken}`,
                  },
                  body: JSON.stringify({
                    userId: resolvedUpdatedId,
                    email: selfEmail,
                    password: cleanNewPassword,
                    syncMirrorOnly: true,
                  }),
                });
              }
            } catch {
              // non-fatal mirror sync
            }
          }
          if (!reauthed) {
            await pb.collection('users').authRefresh().catch(() => {});
          }
        } else {
          await pb.collection('users').authRefresh().catch(() => {});
        }
      }
      emitStaffEmployeesUpdated({
        source: 'updateStaff',
        userId: resolvedUpdatedId,
        employeeId: linkedEmployeeId,
      });

      return {
        success: true,
        profileUpdated: pbUsersUpdated,
        warning: syncWarning,
        data: {
          ...updated,
          ...authoritativeRolePatch,
          employee_id: linkedEmployeeId,
          is_employee: true,
          has_user_account: true,
          is_system_user: true,
          ...(protectedPayload.is_suspended !== undefined ? { is_suspended: Boolean(protectedPayload.is_suspended), isSuspended: Boolean(protectedPayload.is_suspended) } : {}),
          ...(protectedPayload.suspended_reason !== undefined ? { suspended_reason: protectedPayload.suspended_reason, suspendedReason: protectedPayload.suspended_reason } : {}),
          ...(payload.is_level1_approver !== undefined ? { is_level1_approver: payload.is_level1_approver } : {}),
          ...(payload.is_level2_approver !== undefined ? { is_level2_approver: payload.is_level2_approver } : {}),
          ...(payload.is_final_approver !== undefined ? { is_final_approver: payload.is_final_approver } : {}),
          ...(payload.can_approve_leave !== undefined
            ? { can_approve_leave: Boolean(payload.can_approve_leave), canApproveLeave: Boolean(payload.can_approve_leave) }
            : {}),
        },
      };
    } catch (err: any) {
      return {
        success: false,
        profileUpdated: false,
        error: formatPocketBaseError(err, 'Could not update staff account record.'),
      };
    }
  },

  async deleteStaff(staffId: string, email?: string, employeeId?: string | null): Promise<boolean> {
    const res = await this.deleteStaffWithResult(staffId, email, employeeId);
    return res.success;
  },

  async deleteStaffWithResult(
    staffId: string,
    email?: string,
    employeeId?: string | null
  ): Promise<{ success: boolean; deletedEmployeeIds?: string[]; error?: string }> {
    if (!isOnlySuperAdmin(getEffectiveUser())) {
      return {
        success: false,
        error: 'Restricted: Only Super Administrators can permanently remove user accounts.',
      };
    }
    const cleanEmail = String(email || '').trim().toLowerCase();
    const explicitEmployeeId = String(employeeId || '').trim();
    if (cleanEmail === 'infosightug@gmail.com' || staffId === 'user-admin') {
      return {
        success: false,
        error: 'The primary Firm Owner account cannot be removed.',
      };
    }

    try {
      let targetId = isValidPocketBaseId(staffId) ? staffId : '';
      let existingRecord: any = null;
      if (targetId) {
        existingRecord = await pb.collection('users').getOne(targetId).catch(() => null);
      }
      if (!existingRecord && cleanEmail) {
        const found = await pb
          .collection('users')
          .getFirstListItem(`email="${escapePbFilterValue(cleanEmail)}"`)
          .catch(() => null);
        if (found?.id) {
          targetId = found.id;
          existingRecord = found;
        }
      }

      const resolvedEmail = cleanEmail || String(existingRecord?.email || '').trim().toLowerCase();
      const resolvedEmployeeId =
        explicitEmployeeId ||
        String(existingRecord?.employee_id || existingRecord?.employeeId || '').trim() ||
        null;
      if (resolvedEmail === 'infosightug@gmail.com') {
        return {
          success: false,
          error: 'The primary Firm Owner account cannot be removed.',
        };
      }

      let deletedViaServer = false;
      let serverDeletedPbUsers = false;
      let serverDeletedPbEmployees = false;
      let serverFallbackReason = '';
      const deletedUserIds = new Set<string>(targetId ? [targetId] : []);
      const deletedEmployeeIds = new Set<string>(resolvedEmployeeId ? [resolvedEmployeeId] : []);

      if (typeof window !== 'undefined') {
        const token = pb.authStore.token || '';
        const actorUser = getEffectiveUser();
        const baseHeaders: Record<string, string> = {};
        if (token) baseHeaders.Authorization = `Bearer ${token}`;
        if (actorUser?.id) baseHeaders['x-user-id'] = String(actorUser.id);
        if (actorUser?.email) baseHeaders['x-user-email'] = String(actorUser.email);
        if (actorUser?.role) baseHeaders['x-user-role'] = String(actorUser.role);
        if (actorUser?.branchId) baseHeaders['x-user-branch-id'] = String(actorUser.branchId);

        const params = new URLSearchParams();
        if (resolvedEmail) params.set('email', resolvedEmail);
        if (resolvedEmployeeId) params.set('employeeId', resolvedEmployeeId);
        const query = params.toString() ? `?${params.toString()}` : '';
        const routeId = encodeURIComponent(targetId || staffId || 'by-email');
        const deleteUrl = `/api/users/${routeId}${query}`;
        const postDeleteUrl = `/api/users/${routeId}/delete${query}`;

        const isRouteUnavailable = (status: number, contentType: string, parsedJson: any) =>
          status === 404 ||
          status === 405 ||
          status === 501 ||
          status === 502 ||
          status === 503 ||
          status === 504 ||
          (!contentType.includes('application/json') && parsedJson === null);

        const applyServerSuccess = (json: any) => {
          deletedViaServer = true;
          serverDeletedPbUsers = Boolean(json?.pbUsersDeleted);
          serverDeletedPbEmployees = Boolean(json?.pbEmployeesDeleted);
          if (!targetId && json?.deletedId) {
            targetId = String(json.deletedId);
          }
          if (Array.isArray(json?.deletedUserIds)) {
            json.deletedUserIds.forEach((uid: any) => {
              const cleanUid = String(uid || '').trim();
              if (cleanUid) deletedUserIds.add(cleanUid);
            });
          }
          if (Array.isArray(json?.deletedEmployeeIds)) {
            json.deletedEmployeeIds.forEach((eid: any) => {
              const cleanEid = String(eid || '').trim();
              if (cleanEid) deletedEmployeeIds.add(cleanEid);
            });
          }
        };

        try {
          let attemptedUrl = deleteUrl;
          let res = await fetch(deleteUrl, {
            method: 'DELETE',
            headers: baseHeaders,
          });
          let contentType = String(res.headers.get('content-type') || '').toLowerCase();
          let json = contentType.includes('application/json')
            ? await res.json().catch(() => null)
            : await res.json().catch(() => null);

          // If a proxy or host rejects HTTP DELETE with 405/501, retry POST /api/users/:id/delete
          if (!res.ok && (res.status === 405 || res.status === 501)) {
            try {
              attemptedUrl = postDeleteUrl;
              const postRes = await fetch(postDeleteUrl, {
                method: 'POST',
                headers: { ...baseHeaders, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  email: resolvedEmail || undefined,
                  employeeId: resolvedEmployeeId || undefined,
                }),
              });
              const postContentType = String(postRes.headers.get('content-type') || '').toLowerCase();
              const postJson = await postRes.json().catch(() => null);
              if (postRes.ok && postJson?.success) {
                res = postRes;
                contentType = postContentType;
                json = postJson;
              } else if (!isRouteUnavailable(postRes.status, postContentType, postJson)) {
                res = postRes;
                contentType = postContentType;
                json = postJson;
              } else {
                serverFallbackReason = `${deleteUrl} (HTTP ${res.status}), ${postDeleteUrl} (HTTP ${postRes.status})`;
              }
            } catch {
              serverFallbackReason = `${deleteUrl} (HTTP ${res.status})`;
            }
          }

          if (res.ok && json?.success) {
            applyServerSuccess(json);
          } else if (!isRouteUnavailable(res.status, contentType, json)) {
            return {
              success: false,
              error: `${json?.error || 'Failed to remove user account.'} (${attemptedUrl} — HTTP ${res.status})`,
            };
          } else if (!serverFallbackReason) {
            serverFallbackReason = `${attemptedUrl} (HTTP ${res.status})`;
          }
        } catch (netErr: any) {
          // Server endpoint unreachable (static preview); fall back to direct PocketBase delete below
          serverFallbackReason = `${deleteUrl} (${netErr?.message || 'network error'})`;
        }
      }

      const fallbackSuffix = serverFallbackReason ? ` [API fallback from ${serverFallbackReason}]` : '';

      const deletePbUserRecordById = async (
        uid: string
      ): Promise<{ ok: boolean; deleted: boolean; error?: string }> => {
        const userRecordUrl = `${pocketbaseUrl}/api/collections/users/records/${encodeURIComponent(uid)}`;
        try {
          await pb.collection('users').delete(uid);
          deletedUserIds.add(uid);
          return { ok: true, deleted: true };
        } catch (pbErr: any) {
          const status = Number(pbErr?.status ?? pbErr?.response?.code ?? 0);
          if (status === 404) {
            const stillExists = await pb.collection('users').getOne(uid).catch(() => null);
            if (!stillExists?.id) {
              deletedUserIds.add(uid);
              return { ok: true, deleted: false };
            }
            return {
              ok: false,
              deleted: false,
              error: `User account deletion was rejected (HTTP 404: record still exists; check account delete permissions)${fallbackSuffix}.`,
            };
          }
          return {
            ok: false,
            deleted: false,
            error: `${formatPocketBaseError(pbErr, 'User account deletion was rejected.')} (HTTP ${status || 'ERR'})${fallbackSuffix}`,
          };
        }
      };

      if (!deletedViaServer || !serverDeletedPbUsers) {
        let deletedUserInPb = false;
        let usersListError = '';
        const directUserIds = new Set<string>();
        if (targetId && isValidPocketBaseId(targetId)) {
          directUserIds.add(targetId);
        }
        if (existingRecord?.id && isValidPocketBaseId(String(existingRecord.id))) {
          directUserIds.add(String(existingRecord.id));
        }

        // Also scan users by normalized email / employee_id when falling back directly
        if (resolvedEmail || resolvedEmployeeId || directUserIds.size === 0) {
          const usersListRes = await safePbGetFullList<any>('users', { pageSize: 200, skipCache: true });
          if (usersListRes.error && !usersListRes.missingCollection) {
            const listStatus = Number(usersListRes.error?.status ?? usersListRes.error?.response?.code ?? 0);
            usersListError = `${formatPocketBaseError(usersListRes.error, 'Failed to query user accounts.')} (HTTP ${listStatus || 'ERR'})`;
          }
          if (Array.isArray(usersListRes.data)) {
            usersListRes.data.forEach((u: any) => {
              const uid = String(u?.id || '').trim();
              if (!uid || !isValidPocketBaseId(uid)) return;
              const uEmail = String(u?.email || '').trim().toLowerCase();
              const uEmpId = String(u?.employee_id || u?.employeeId || '').trim();
              if (
                (resolvedEmail && uEmail === resolvedEmail) ||
                (resolvedEmployeeId && uEmpId === resolvedEmployeeId) ||
                (targetId && uid === targetId)
              ) {
                directUserIds.add(uid);
              }
            });
          }
        }

        // If no user ID was found yet (e.g. deleted from HR by employee ID), check `employees` for a linked `user_id`
        if (directUserIds.size === 0) {
          const empScanRes = await safePbGetFullList<any>('employees', { pageSize: 200, skipCache: true });
          if (Array.isArray(empScanRes.data)) {
            empScanRes.data.forEach((e: any) => {
              const eid = String(e?.id || '').trim();
              const linkedUid = String(e?.user_id || e?.userId || '').trim();
              const empEmail = String(e?.email || '').trim().toLowerCase();
              if (
                linkedUid &&
                isValidPocketBaseId(linkedUid) &&
                ((resolvedEmployeeId && eid === resolvedEmployeeId) ||
                  (staffId && (eid === staffId || linkedUid === staffId)) ||
                  (resolvedEmail && empEmail === resolvedEmail))
              ) {
                directUserIds.add(linkedUid);
              }
            });
          }
        }

        for (const uid of directUserIds) {
          const delUserRes = await deletePbUserRecordById(uid);
          if (!delUserRes.ok) {
            return {
              success: false,
              error: delUserRes.error || `User account deletion was rejected${fallbackSuffix}.`,
            };
          }
          if (delUserRes.deleted) {
            deletedUserInPb = true;
          }
        }

        if (!deletedViaServer || !serverDeletedPbEmployees) {
          const empDelRes = await deleteEmployeesForUser({
            employeeId: resolvedEmployeeId,
            userId: targetId || staffId,
            email: resolvedEmail || cleanEmail,
          });
          if (!empDelRes.success) {
            return {
              success: false,
              error: `${empDelRes.error || 'Employee record deletion was rejected.'}${fallbackSuffix}`,
            };
          }
          empDelRes.deletedEmployeeIds.forEach((eid) => deletedEmployeeIds.add(eid));

          // Delete any additional linked `users` IDs discovered from `employees`
          for (const extraUid of empDelRes.linkedUserIds || []) {
            if (!directUserIds.has(extraUid)) {
              directUserIds.add(extraUid);
              const extraDelRes = await deletePbUserRecordById(extraUid);
              if (!extraDelRes.ok) {
                return {
                  success: false,
                  error: extraDelRes.error || `Linked user account deletion was rejected${fallbackSuffix}.`,
                };
              }
              if (extraDelRes.deleted) {
                deletedUserInPb = true;
              }
            }
          }

          if (
            !deletedViaServer &&
            !deletedUserInPb &&
            empDelRes.deletedEmployeeIds.length === 0 &&
            directUserIds.size === 0
          ) {
            return {
              success: false,
              error: usersListError
                ? `${usersListError}${fallbackSuffix}`
                : `User account record could not be located${fallbackSuffix}.`,
            };
          }
        }
      } else if (!serverDeletedPbEmployees) {
        const empDelRes = await deleteEmployeesForUser({
          employeeId: resolvedEmployeeId,
          userId: targetId || staffId,
          email: resolvedEmail || cleanEmail,
        });
        if (!empDelRes.success) {
          return {
            success: false,
            error: `${empDelRes.error || 'Employee record deletion was rejected.'}${fallbackSuffix}`,
          };
        }
        empDelRes.deletedEmployeeIds.forEach((eid) => deletedEmployeeIds.add(eid));
      }

      const deletedUserIdList = Array.from(deletedUserIds);
      const deletedEmployeeIdList = Array.from(deletedEmployeeIds);
      const primaryUserId = deletedUserIdList[0] || targetId || staffId;
      const primaryEmployeeId = resolvedEmployeeId || deletedEmployeeIdList[0] || null;
      const matchCriteria = {
        id: staffId || primaryUserId,
        employeeId: primaryEmployeeId,
        userId: primaryUserId,
        email: resolvedEmail || cleanEmail,
      };
      recordDeletedUserLocally(matchCriteria);
      const allDeletedIds = Array.from(new Set([...deletedUserIdList, ...deletedEmployeeIdList]));
      allDeletedIds.forEach((delId) => {
        recordDeletedUserLocally({
          id: delId,
          employeeId: deletedEmployeeIds.has(delId) ? delId : primaryEmployeeId,
          userId: deletedUserIds.has(delId) ? delId : primaryUserId,
          email: resolvedEmail || cleanEmail,
        });
        removeLocalHrOverride({
          id: delId,
          employeeId: delId,
          userId: delId,
          email: resolvedEmail || cleanEmail,
        });
        removeCachedUnifiedDirectoryEntry({
          id: delId,
          employeeId: delId,
          userId: delId,
          email: resolvedEmail || cleanEmail,
        });
      });
      removeLocalHrOverride(matchCriteria);
      removeCachedUnifiedDirectoryEntry(matchCriteria);
      invalidateUnifiedDirectoryCache();
      invalidateMonthlyStaffBirthdaysCache();
      invalidatePbCache('pb:list:users');
      invalidatePbCache('pb:page:users');
      invalidatePbCache('pb:list:employees');
      invalidatePbCache('pb:page:employees');
      emitStaffBirthdaysUpdated();
      emitStaffEmployeesUpdated({
        source: 'deleteStaff',
        userId: primaryUserId,
        employeeId: primaryEmployeeId,
        deletedEmployeeIds: allDeletedIds,
        email: resolvedEmail || cleanEmail,
      });
      return { success: true, deletedEmployeeIds: deletedEmployeeIdList };
    } catch (err: any) {
      return {
        success: false,
        error: formatPocketBaseError(err, 'Failed to remove user account.'),
      };
    }
  },

  async provisionAuthUserNonPersisting(u: {
    name?: string;
    full_name?: string;
    email: string;
    password?: string;
    role?: string;
    roleId?: string;
    role_id?: string;
    roleTitle?: string;
    role_title?: string;
    branchId?: string;
    branch_id?: string;
    branchName?: string;
    branch_name?: string;
    branch?: string;
    isSuperAdmin?: boolean;
    is_super_admin?: boolean;
    isBranchAdmin?: boolean;
    is_branch_admin?: boolean;
    canImportMortgages?: boolean;
    can_import_mortgages?: boolean;
    mustChangePassword?: boolean;
    advocateRollNo?: string;
    advocate_roll_no?: string;
  }): Promise<{ authUserId: string | null; authCreated: boolean; error?: string }> {
    const cleanEmail = String(u.email || '').trim().toLowerCase();
    const cleanPass = String(u.password || '').trim();
    if (!cleanEmail || cleanPass.length < 8) {
      return {
        authUserId: null,
        authCreated: false,
        error: 'A valid email address and a password of at least 8 characters are required.',
      };
    }

    try {
      const cleanName = String(u.name || u.full_name || '').trim() || cleanEmail.split('@')[0];
      const bMeta = resolveBranchMeta(u.branchId || u.branch_id, u.branchName || u.branch_name || u.branch);
      const roleMeta = resolveUserRoleMeta(
        u.role,
        u.roleId || u.role_id,
        u.isSuperAdmin ?? u.is_super_admin,
        cleanEmail,
        u.roleTitle || u.role_title
      );
      const baseRoll = String(u.advocateRollNo || u.advocate_roll_no || '').split(':::[PW]:')[0].trim();
      const effectiveRoleTitle = roleMeta.isCustom
        ? (u.roleTitle || u.role_title || roleMeta.roleTitle)
        : roleMeta.roleTitle;
      const effectiveCanImport = Boolean(u.canImportMortgages || u.can_import_mortgages || roleMeta.isSuperAdmin);
      const effectiveIsBranchAdmin =
        u.isBranchAdmin !== undefined
          ? Boolean(u.isBranchAdmin)
          : u.is_branch_admin !== undefined
          ? Boolean(u.is_branch_admin)
          : roleMeta.isBranchAdmin;

      const created = await writePocketBaseUserRecord(
        (p) => pb.collection('users').create(p),
        {
          email: cleanEmail,
          emailVisibility: true,
          password: cleanPass,
          passwordConfirm: cleanPass,
          name: cleanName,
          full_name: cleanName,
          role: roleMeta.role,
          role_id: roleMeta.roleId,
          role_title: effectiveRoleTitle,
          branch_name: bMeta.name,
          branch_id: bMeta.id,
          is_super_admin: roleMeta.isSuperAdmin,
          is_branch_admin: effectiveIsBranchAdmin,
          can_import_mortgages: effectiveCanImport,
          must_change_password: u.mustChangePassword !== false,
          is_suspended: false,
          advocate_roll_no: baseRoll,
          is_employee: true,
          has_user_account: true,
          is_system_user: true,
        }
      );

      await ensureEmployeeForUser(created, {
        isEmployee: true,
        forceNameSync: true,
        forceRoleSync: true,
        forceBranchSync: true,
        forceStatusSync: true,
      }).catch(() => null);

      clearDeletedUserLocally({ id: created?.id ? String(created.id) : undefined, email: cleanEmail });
      invalidatePbCache('pb:list:users');
      invalidatePbCache('pb:page:users');
      invalidatePbCache('pb:list:employees');
      invalidatePbCache('pb:page:employees');
      emitStaffEmployeesUpdated({
        source: 'provisionAuthUserNonPersisting',
        userId: String(created.id),
      });

      return {
        authUserId: created.id,
        authCreated: true,
      };
    } catch (err: any) {
      return {
        authUserId: null,
        authCreated: false,
        error: formatPocketBaseError(err, 'Failed to create user account.'),
      };
    }
  },

  async insertStaff(u: User): Promise<{
    success: boolean;
    profileSaved?: boolean;
    firmUsersSaved?: boolean;
    data?: any;
    error?: string;
    warning?: string;
  }> {
    const cleanEmail = u.email.trim().toLowerCase();
    const cleanName = resolveSafeFullName({
      full_name: (u as any).full_name,
      name: u.name,
      email: cleanEmail,
    });
    const bMeta = resolveBranchMeta(
      u.branchId || (u as any).branch_id,
      u.branchName || (u as any).branch_name || (u as any).branch
    );
      const cleanInsertRole = sanitizeRoleInputValue(u.role);
      const cleanInsertRoleId = sanitizeRoleInputValue(u.roleId || (u as any).role_id);
      const cleanInsertRoleTitle = sanitizeRoleInputValue(
        u.roleTitle || (u as any).role_title || u.jobTitle || u.job_title
      );
      const roleMeta = resolveUserRoleMeta(
      cleanInsertRole,
      cleanInsertRoleId,
      u.isSuperAdmin ?? (u as any).is_super_admin,
      cleanEmail,
      cleanInsertRoleTitle
    );
    const baseRoll = String(u.advocateRollNo || (u as any).advocate_roll_no || '').split(':::[PW]:')[0].trim();
    const cleanPass = String(u.password || u.temporaryPassword || '').trim();
    const isEmployeeFlag = true;
    const requestedEmployeeId =
      isValidPocketBaseId(String(u.employeeId || u.employee_id || ''))
        ? String(u.employeeId || u.employee_id)
        : null;

    try {
      const existing = await pb
        .collection('users')
        .getFirstListItem(`email="${escapePbFilterValue(cleanEmail)}"`)
        .catch(() => null);

      const isL1 = Boolean(u.isLevel1Approver ?? u.is_level1_approver);
      const isL2 = Boolean(u.isLevel2Approver ?? u.is_level2_approver);
      const isFinal = Boolean(u.isFinalApprover ?? u.is_final_approver);
      const canApproveLeave = Boolean(
        u.canApproveLeave ?? u.can_approve_leave ?? (isL1 || isL2 || isFinal)
      );

      const resolvedRoleTitle = roleMeta.isCustom
        ? (cleanInsertRoleTitle || roleMeta.roleTitle)
        : resolveRoleDisplayTitle(roleMeta.role, cleanInsertRoleTitle || roleMeta.roleTitle, roleMeta.roleId);

      const userPayload: Record<string, any> = {
        email: cleanEmail,
        emailVisibility: true,
        name: cleanName,
        full_name: cleanName,
        role: roleMeta.role,
        role_id: roleMeta.roleId,
        role_title: resolvedRoleTitle,
        branch_name: bMeta.name,
        branch_id: bMeta.id,
        is_super_admin: roleMeta.isSuperAdmin,
        is_branch_admin: roleMeta.isBranchAdmin,
        is_level1_approver: isL1,
        is_level2_approver: isL2,
        is_final_approver: isFinal,
        can_approve_leave: canApproveLeave,
        can_import_mortgages: Boolean(u.can_import_mortgages ?? u.canImportMortgages),
        must_change_password: Boolean(u.mustChangePassword),
        is_suspended: Boolean(u.isSuspended),
        advocate_roll_no: baseRoll,
        is_employee: true,
        has_user_account: true,
        is_system_user: true,
        ...(requestedEmployeeId ? { employee_id: requestedEmployeeId } : {}),
      };

      let savedRecord: any = null;
      const actorIsSuperAdmin = isStrictSuperAdmin(getEffectiveUser());

      // Prefer authenticated server provisioning route for Super Admin so newly created accounts are
      // marked verified and existing accounts can have their password updated cleanly with server privileges.
      if (actorIsSuperAdmin && cleanPass.length >= 8 && typeof window !== 'undefined') {
        try {
          const token = pb.authStore.token || '';
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (token) headers.Authorization = `Bearer ${token}`;
          const serverCreateRes = await fetch('/api/users/create', {
            method: 'POST',
            headers,
            body: JSON.stringify({
              ...userPayload,
              password: cleanPass,
              mustChangePassword: Boolean(u.mustChangePassword),
            }),
          });
          const serverCreateJson = await serverCreateRes.json().catch(() => null);
          if (serverCreateRes.ok && serverCreateJson?.success && serverCreateJson?.profileSynced && serverCreateJson?.profile?.id) {
            savedRecord = serverCreateJson.profile;
          }
        } catch {
          // fall back to direct client write below
        }
      }

      if (!savedRecord) {
        if (existing?.id) {
          if (cleanPass.length >= 8) {
            userPayload.password = cleanPass;
            userPayload.passwordConfirm = cleanPass;
          }
          savedRecord = await writePocketBaseUserRecord(
            (p) => pb.collection('users').update(existing.id, p),
            userPayload
          );
        } else {
          if (cleanPass.length < 8) {
            return {
              success: false,
              profileSaved: false,
              error: 'Password must be at least 8 characters to create a user account.',
            };
          }

          userPayload.password = cleanPass;
          userPayload.passwordConfirm = cleanPass;
          savedRecord = await writePocketBaseUserRecord(
            (p) => pb.collection('users').create(p),
            userPayload
          );
        }
      }

      let linkedEmployeeId: string | null = savedRecord?.employee_id || requestedEmployeeId || null;
      let linkWarning: string | undefined;

      const empSync = await ensureEmployeeForUser(
        {
          ...savedRecord,
          is_level1_approver: isL1,
          is_level2_approver: isL2,
          is_final_approver: isFinal,
          can_approve_leave: canApproveLeave,
        },
        {
          isEmployee: true,
          forceNameSync: true,
          forceRoleSync: true,
          forceBranchSync: true,
          forceStatusSync: true,
        }
      );
      if (empSync.employeeId) {
        linkedEmployeeId = empSync.employeeId;
      }
      if (empSync.error) {
        linkWarning = `User saved, HR employee link notice: ${empSync.error}`;
      }

      if (savedRecord?.id && (canApproveLeave || isL1 || isL2 || isFinal)) {
        try {
          const authToken = String(pb.authStore.token || '').trim();
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (authToken) headers.Authorization = `Bearer ${authToken}`;
          await fetch(`/api/users/${encodeURIComponent(String(savedRecord.id))}`, {
            method: 'PATCH',
            headers,
            body: JSON.stringify({
              email: cleanEmail,
              name: cleanName,
              role: roleMeta.role,
              roleId: roleMeta.roleId,
              roleTitle: resolvedRoleTitle,
              branchId: bMeta.id,
              branchName: bMeta.name,
              isLevel1Approver: isL1,
              is_level1_approver: isL1,
              isLevel2Approver: isL2,
              is_level2_approver: isL2,
              isFinalApprover: isFinal,
              is_final_approver: isFinal,
              canApproveLeave,
              can_approve_leave: canApproveLeave,
            }),
          });
        } catch {
          // Non-fatal: local override and PocketBase write already ran
        }
      }

      const staffOverridePatch = {
        user_id: savedRecord?.id ? String(savedRecord.id) : null,
        employee_id: linkedEmployeeId,
        email: cleanEmail,
        full_name: cleanName,
        name: cleanName,
        role: roleMeta.role,
        role_id: roleMeta.roleId,
        role_title: resolvedRoleTitle,
        branch_id: bMeta.id,
        branch_name: bMeta.name,
        status: u.isSuspended ? 'Inactive' : 'Active',
        is_employee: true,
        has_user_account: true,
        is_system_user: true,
        is_level1_approver: isL1,
        is_level2_approver: isL2,
        is_final_approver: isFinal,
        can_approve_leave: canApproveLeave,
      };
      clearDeletedUserLocally({
        id: savedRecord?.id ? String(savedRecord.id) : undefined,
        email: cleanEmail,
      });
      if (cleanEmail) writeLocalHrOverride(cleanEmail, staffOverridePatch);
      if (linkedEmployeeId) writeLocalHrOverride(linkedEmployeeId, staffOverridePatch);
      if (savedRecord?.id) writeLocalHrOverride(String(savedRecord.id), staffOverridePatch);

      invalidatePbCache('pb:list:users');
      invalidatePbCache('pb:page:users');
      invalidatePbCache('pb:list:employees');
      invalidatePbCache('pb:page:employees');
      invalidatePbCache('pb:unified:directory');
      emitStaffEmployeesUpdated({
        source: 'insertStaff',
        userId: String(savedRecord.id),
        employeeId: linkedEmployeeId,
      });

      return {
        success: true,
        profileSaved: true,
        firmUsersSaved: true,
        warning: linkWarning,
        data: {
          ...savedRecord,
          employee_id: linkedEmployeeId,
          is_employee: isEmployeeFlag,
          has_user_account: true,
          is_system_user: true,
          is_level1_approver: isL1,
          is_level2_approver: isL2,
          is_final_approver: isFinal,
          can_approve_leave: canApproveLeave,
          canApproveLeave,
        },
      };
    } catch (err: any) {
      return {
        success: false,
        profileSaved: false,
        firmUsersSaved: false,
        error: formatPocketBaseError(err, 'Failed to save staff account record.'),
      };
    }
  },
};

export const BARBARA_FINANCE_ADMIN_PROFILE = {
  name: 'Barbara Nyangoma',
  email: 'barbaranyangoma@mkadvocates.ug',
  role: 'administration_finance' as const,
  roleId: 'role-administration-finance',
  roleTitle: 'Administration & Finance',
  branchId: 'kla-hq',
  branchName: 'Kampala Central (Head Office)',
  isSuperAdmin: false,
  isBranchAdmin: false,
  isFinalApprover: true,
  mustChangePassword: true,
} as const;

export async function provisionFinanceAdminAccount(options: {
  temporaryPassword: string;
  mustChangePassword?: boolean;
  skipApi?: boolean;
}): Promise<{
  success: boolean;
  userId?: string | null;
  created?: boolean;
  error?: string;
  warning?: string;
}> {
  const actor = getEffectiveUser();
  if (!isStrictSuperAdmin(actor)) {
    return {
      success: false,
      error: 'Restricted: Only Super Administrators can provision the Finance & Administration account.',
    };
  }

  const tempPass = String(options?.temporaryPassword || '').trim();
  if (tempPass.length < 8) {
    return {
      success: false,
      error: 'Temporary password must be at least 8 characters long.',
    };
  }

  const mustChange = options?.mustChangePassword !== false;
  const spec = BARBARA_FINANCE_ADMIN_PROFILE;

  if (!options?.skipApi) {
    try {
      const token = pb.authStore.token || '';
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const resp = await fetch('/api/users/provision-finance-admin', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          temporaryPassword: tempPass,
          mustChangePassword: mustChange,
        }),
      });
      const json = await resp.json().catch(() => null);
      if (resp.ok && json?.success && json?.profileSynced && json?.user?.id) {
        invalidatePbCache('pb:list:users');
        invalidatePbCache('pb:page:users');
        invalidatePbCache('pb:list:employees');
        invalidatePbCache('pb:page:employees');
        invalidatePbCache('pb:unified:directory');
        emitStaffEmployeesUpdated({
          source: 'provisionFinanceAdminAccount',
          userId: String(json.user.id),
        });
        return {
          success: true,
          userId: String(json.user.id),
          created: Boolean(json.created),
        };
      }
    } catch {
      // Fall back to direct PocketBase client write
    }
  }

  const insertResult = await PocketBaseService.insertStaff({
    id: `user-finance-admin-barbara`,
    name: spec.name,
    email: spec.email,
    role: spec.role,
    roleId: spec.roleId,
    roleTitle: spec.roleTitle,
    branchId: spec.branchId,
    branchName: spec.branchName,
    isSuperAdmin: false,
    isBranchAdmin: false,
    can_import_mortgages: false,
    canImportMortgages: false,
    isSuspended: false,
    password: tempPass,
    temporaryPassword: tempPass,
    mustChangePassword: mustChange,
    isEmployee: true,
    is_employee: true,
    hasUserAccount: true,
    has_user_account: true,
    isSystemUser: true,
    is_system_user: true,
    isFinalApprover: true,
    is_final_approver: true,
  });

  if (!insertResult.success) {
    return {
      success: false,
      error: insertResult.error || 'Failed to provision user account record.',
    };
  }

  return {
    success: true,
    userId: insertResult.data?.id ? String(insertResult.data.id) : null,
    created: true,
    warning: insertResult.warning,
  };
}

export const SupabaseService = PocketBaseService;

export async function handleSaveStaff(
  userId: string,
  newName: string,
  newRole: string,
  newBranchId?: string,
  options?: {
    email?: string;
    roleTitle?: string;
    password?: string;
    mustChangePassword?: boolean;
    advocateRollNo?: string;
    reloadOnSuccess?: boolean;
    onSuccess?: () => void;
    onError?: (err: string) => void;
  }
): Promise<{ success: boolean; error?: string }> {
  try {
    const cleanEmail = options?.email?.trim().toLowerCase();
    const roleMeta = resolveUserRoleMeta(newRole, newRole, newRole === 'role-super-admin', cleanEmail);
    const bMeta = resolveBranchMeta(newBranchId);

    const res = await PocketBaseService.updateStaff(userId, {
      name: newName.trim(),
      email: cleanEmail,
      role: roleMeta.role as any,
      roleId: roleMeta.roleId,
      roleTitle: roleMeta.isCustom ? (options?.roleTitle || roleMeta.roleTitle) : roleMeta.roleTitle,
      isSuperAdmin: roleMeta.isSuperAdmin,
      isBranchAdmin: roleMeta.isBranchAdmin,
      branchId: bMeta.id,
      branchName: bMeta.name,
      password: options?.password,
      mustChangePassword: options?.mustChangePassword,
      advocateRollNo: options?.advocateRollNo,
    });

    if (!res.success) {
      const errMsg = 'Error updating user: ' + (res.error || 'Update failed');
      options?.onError?.(errMsg);
      return { success: false, error: errMsg };
    }

    options?.onSuccess?.();

    if (options?.reloadOnSuccess) {
      window.location.reload();
    }

    return { success: true };
  } catch (err: any) {
    const errMsg = 'Error updating user: ' + (err?.message || 'Unknown error');
    options?.onError?.(errMsg);
    return { success: false, error: errMsg };
  }
}

export function isUserAdmin(u: any): boolean {
  const effective = getEffectiveUser(u);
  if (!effective) return false;
  const role = String(effective.role || '').toLowerCase().trim();
  const roleId = String(effective.roleId || (effective as any).role_id || '').toLowerCase().trim();
  const email = String(effective.email || '').toLowerCase().trim();
  const title = String(effective.roleTitle || (effective as any).role_title || '').toLowerCase().trim();

  const explicitExecutiveOrSuper = Boolean(
    effective.isSuperAdmin ||
      (effective as any).is_super_admin ||
      role === 'super_admin' ||
      role === 'superadmin' ||
      role === 'system_admin' ||
      role === 'partner' ||
      role === 'managing_partner' ||
      roleId === 'role-super-admin' ||
      roleId === 'role-managing-partner' ||
      roleId === 'role-partner' ||
      roleId === 'system_admin' ||
      email === 'infosightug@gmail.com' ||
      email === 'charlesmuhumuza@mkadvocates.ug' ||
      title === 'managing partner'
  );
  if (explicitExecutiveOrSuper) return true;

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
    effective.isBranchAdmin ||
      (effective as any).is_branch_admin ||
      role === 'branch_admin' ||
      role === 'office_admin' ||
      roleId === 'role-admin' ||
      roleId === 'branch_admin'
  );
  if (explicitBranchAdmin) return false;

  return role === 'admin';
}

export function isManagingPartnerUser(u: any): boolean {
  const effective = getEffectiveUser(u);
  if (!effective) return false;
  const email = String(effective.email || '').toLowerCase().trim();
  if (email === 'infosightug@gmail.com') return false;
  const role = String(effective.role || '').toLowerCase().trim();
  const roleId = String(effective.roleId || (effective as any).role_id || '').toLowerCase().trim();
  const title = String(effective.roleTitle || (effective as any).role_title || '').toLowerCase().trim();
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

export function isStrictSuperAdmin(u: any): boolean {
  const effective = getEffectiveUser(u);
  if (!effective) return false;
  const email = String(effective.email || '').toLowerCase().trim();
  if (email === 'infosightug@gmail.com') return true;
  if (isManagingPartnerUser(effective)) return false;

  const role = String(effective.role || '').toLowerCase().trim().replace(/[\s-]+/g, '_');
  const roleId = String(effective.roleId || (effective as any).role_id || '')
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

  if (effective.isSuperAdmin === true || (effective as any).is_super_admin === true) {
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

export function canUserAddCaseNote(u: any, caseItem: any): boolean {
  const effective = getEffectiveUser(u);
  if (!effective || !caseItem) return false;
  if (isStrictSuperAdmin(effective)) return true;
  if (isFinanceAssistant(effective)) return false;
  if (isManagingPartnerUser(effective)) return true;
  return canUserModifyCase(effective, caseItem);
}

export function isOnlySuperAdmin(u: any): boolean {
  const effective = getEffectiveUser(u);
  if (!effective) return false;
  const email = String(effective.email || '').toLowerCase().trim();
  if (email === 'infosightug@gmail.com') return true;
  if (isManagingPartnerUser(effective)) return false;

  const role = String(effective.role || '').toLowerCase().trim().replace(/[\s-]+/g, '_');
  const roleId = String(effective.roleId || (effective as any).role_id || '')
    .toLowerCase()
    .trim()
    .replace(/[\s-]+/g, '_');

  if (
    role === 'super_admin' ||
    role === 'superadmin' ||
    roleId === 'role_super_admin' ||
    roleId === 'super_admin'
  ) {
    return true;
  }

  if (effective.isSuperAdmin === true || (effective as any).is_super_admin === true) {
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

export const IMPORT_MORTGAGES_EXPLICIT_EMAILS = ['phionaadoch@mkadvocates.ug'];

export function isExplicitMortgageImportEmail(email?: string | null): boolean {
  const clean = String(email || '').trim().toLowerCase();
  return IMPORT_MORTGAGES_EXPLICIT_EMAILS.includes(clean);
}

export function canUserImportMortgages(u: any, rolePermissions?: any): boolean {
  const effective = getEffectiveUser(u);
  if (!effective) return false;

  if (isStrictSuperAdmin(effective)) {
    return true;
  }

  if (isExplicitMortgageImportEmail(effective.email)) {
    return true;
  }

  const explicitUserFlag = Boolean(
    effective.can_import_mortgages ||
      effective.canImportMortgages ||
      (effective as any).user_metadata?.can_import_mortgages ||
      (effective as any).permissions?.can_import_mortgages ||
      (effective as any).permissions?.canImportMortgages
  );
  if (explicitUserFlag) return true;

  return Boolean(rolePermissions?.can_import_mortgages || rolePermissions?.canImportMortgages);
}

export const isUserSuperAdmin = isUserAdmin;

export function isAdminFinanceAssistant(u: any): boolean {
  const effective = getEffectiveUser(u);
  if (!effective) return false;
  const role = String(effective.role || '').toLowerCase().trim();
  const roleId = String(effective.roleId || (effective as any).role_id || '').toLowerCase().trim();
  const title = String(effective.roleTitle || (effective as any).role_title || '').toLowerCase().trim();
  if (
    effective.isSuperAdmin ||
    (effective as any).is_super_admin ||
    role === 'super_admin' ||
    role === 'superadmin' ||
    role === 'system_admin' ||
    role === 'partner' ||
    role === 'managing_partner' ||
    roleId === 'role-super-admin' ||
    roleId === 'system_admin' ||
    String(effective.email || '').toLowerCase().trim() === 'infosightug@gmail.com'
  ) {
    return false;
  }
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

export function isFinanceAssistant(u: any): boolean {
  const effective = getEffectiveUser(u);
  if (!effective || isUserAdmin(effective) || isAdminFinanceAssistant(effective)) return false;
  const role = String(effective.role || '').toLowerCase().trim();
  const roleId = String(effective.roleId || (effective as any).role_id || '').toLowerCase().trim();
  const title = String(effective.roleTitle || (effective as any).role_title || '').toLowerCase().trim();
  return Boolean(
    role === 'finance_assistant' ||
      role === 'finance-assistant' ||
      roleId === 'role-finance-assistant' ||
      roleId === 'finance_assistant' ||
      (!title.includes('admin') && title.includes('finance') && title.includes('assistant'))
  );
}

export function isAnyFinanceAssistant(u: any): boolean {
  return isAdminFinanceAssistant(u) || isFinanceAssistant(u);
}

export function canViewIndividualCaseDetails(u: any): boolean {
  const effective = getEffectiveUser(u);
  if (!effective) return false;
  if (isStrictSuperAdmin(effective)) return true;
  if (isKampalaCaseEditAdminUser(effective)) return true;
  if (isFinanceAssistant(effective)) return false;
  return true;
}

export function isUserBranchAdmin(u: any): boolean {
  const effective = getEffectiveUser(u);
  if (!effective || isUserAdmin(effective) || isAnyFinanceAssistant(effective)) return false;
  const role = String(effective.role || '').toLowerCase().trim();
  const roleId = String(effective.roleId || (effective as any).role_id || '').toLowerCase().trim();
  return Boolean(
    effective.isBranchAdmin ||
      (effective as any).is_branch_admin ||
      role === 'branch_admin' ||
      role === 'office_admin' ||
      roleId === 'role-admin' ||
      roleId === 'branch_admin'
  );
}

export function isUserLawyer(u: any): boolean {
  const effective = getEffectiveUser(u);
  if (!effective) return false;
  if (isUserAdmin(effective) || isUserBranchAdmin(effective) || isAnyFinanceAssistant(effective)) return false;
  const role = String(effective.role || '').toLowerCase();
  const roleId = String(effective.roleId || (effective as any).role_id || '').toLowerCase();
  const title = String(effective.roleTitle || (effective as any).role_title || '').toLowerCase();
  return (
    role === 'lawyer' ||
    role === 'team_lead' ||
    role === 'advocate' ||
    roleId === 'role-advocate' ||
    roleId === 'role-team-lead' ||
    roleId === 'role-lead' ||
    title.includes('advocate') ||
    title.includes('counsel') ||
    title.includes('lawyer') ||
    title.includes('team lead')
  );
}

export function isBranchStaff(u: any): boolean {
  const effective = getEffectiveUser(u);
  if (!effective) return false;
  return !isUserAdmin(effective) && !isUserLawyer(effective);
}

export function canUserViewAllBranches(u: any): boolean {
  const effective = getEffectiveUser(u);
  if (!effective) return false;
  if (isStrictSuperAdmin(effective)) return true;
  if (isKampalaCaseEditAdminUser(effective)) return true;
  return isUserAdmin(effective) || isAnyFinanceAssistant(effective) || isUserLawyer(effective);
}

function normalizeComparableBranchName(val?: string | null): string {
  return String(val || '')
    .toLowerCase()
    .replace(/\bregional office\b/g, '')
    .replace(/\bhead office\b/g, '')
    .replace(/\boffice\b/g, '')
    .replace(/\bbranch\b/g, '')
    .replace(/[()]/g, '')
    .trim();
}

export function canUserModifyCase(u: any, caseItem: any): boolean {
  const effective = getEffectiveUser(u);
  if (!effective || !caseItem) return false;
  if (isStrictSuperAdmin(effective)) return true;
  if (isKampalaCaseEditAdminUser(effective)) {
    return isKampalaBranch(caseItem);
  }
  if (isFinanceAssistant(effective) || isManagingPartnerUser(effective)) return false;

  if (isUserAdmin(effective)) {
    return true;
  }

  const userBranchId = String(effective.branchId || (effective as any).branch_id || '').toLowerCase().trim();
  const caseBranchId = String(caseItem.branchId || caseItem.branch_id || '').toLowerCase().trim();

  if (userBranchId && caseBranchId && userBranchId === caseBranchId) {
    return true;
  }

  const userBranchName = String(
    effective.branchName || (effective as any).branch_name || (effective as any).branch || ''
  )
    .toLowerCase()
    .trim();
  const caseBranchName = String(
    caseItem.branchName || caseItem.branch_name || caseItem.branch || ''
  )
    .toLowerCase()
    .trim();

  if (!caseBranchId && !caseBranchName) {
    return false;
  }

  const hasExplicitUserBranch = Boolean(userBranchId || userBranchName);
  if (!hasExplicitUserBranch) return false;

  const resolvedUser = resolveBranchId(userBranchId, userBranchName);
  const resolvedCase = resolveBranchId(caseBranchId, caseBranchName);
  if (resolvedUser && resolvedCase && resolvedUser === resolvedCase) {
    return true;
  }

  if (userBranchName && caseBranchName && userBranchName === caseBranchName) {
    return true;
  }

  const normUser = normalizeComparableBranchName(userBranchName || userBranchId);
  const normCase = normalizeComparableBranchName(caseBranchName || caseBranchId);
  if (normUser && normCase && normUser === normCase) {
    return true;
  }

  return false;
}



export function isBranchScopedMortgageViewer(u: any): boolean {
  const effective = getEffectiveUser(u);
  if (!effective) return false;
  if (isStrictSuperAdmin(effective)) return false;
  return !hasBuiltInMortgageViewAccess(effective);
}

export function doesMortgageRecordMatchAssignedBranch(
  record: any,
  u: any,
  overrideBranchId?: string,
  overrideBranchName?: string
): boolean {
  if (!record) return false;
  const effective = getEffectiveUser(u);
  const rawUserBranchId = String(
    overrideBranchId ?? effective?.branchId ?? (effective as any)?.branch_id ?? ''
  ).trim();
  const rawUserBranchName = String(
    overrideBranchName ??
      effective?.branchName ??
      (effective as any)?.branch_name ??
      (effective as any)?.branch ??
      ''
  ).trim();
  if (!rawUserBranchId && !rawUserBranchName && !effective) return false;

  const targetMeta = resolveBranchMeta(rawUserBranchId, rawUserBranchName);
  const targetKey = getCanonicalBranchMatchKey({
    id: targetMeta.id,
    name: targetMeta.name,
  });

  const recId = String(record?.branch_id || record?.branchId || '').trim();
  const recFirmName = String(
    record?.firm_branch_station ||
      record?.firmBranchStation ||
      record?.branch_name ||
      record?.branchName ||
      ''
  ).trim();
  const legacyCandidate =
    !recId && !recFirmName
      ? String(record?.branch || record?.client_branch_location || '').trim()
      : '';
  const hasLegacyFirmBranch = Boolean(legacyCandidate && isFirmBranchName(legacyCandidate));

  if (!recId && !recFirmName && !hasLegacyFirmBranch) {
    return false;
  }

  const recKey = getCanonicalBranchMatchKey({
    id: recId,
    name: recFirmName || (hasLegacyFirmBranch ? legacyCandidate : ''),
  });
  if (targetKey && recKey && targetKey === recKey) {
    return true;
  }

  const normUser = normalizeComparableBranchName(targetMeta.name || targetMeta.id);
  const normRec = normalizeComparableBranchName(
    recFirmName || (hasLegacyFirmBranch ? legacyCandidate : '') || recId
  );
  return Boolean(normUser && normRec && normUser === normRec);
}

export function canUserModifyMortgage(u: any, record: any): boolean {
  const effective = getEffectiveUser(u);
  if (!effective || !record) return false;
  if (isStrictSuperAdmin(effective)) return true;
  if (!hasBuiltInMortgageViewAccess(effective)) return false;

  const recordBank = String(record.bank_name || record.client_bank_name || '').toLowerCase().trim();
  const isFtbOrOpb =
    recordBank === 'finance trust' ||
    recordBank === 'finance trust bank' ||
    recordBank === 'ftb' ||
    recordBank === 'finance trust bank (ftb)' ||
    recordBank === 'opportunity bank' ||
    recordBank === 'opportunity' ||
    recordBank === 'opb' ||
    recordBank === 'opportunity bank (opb)' ||
    recordBank === 'opportunity bank uganda';

  if (isFtbOrOpb) {
    return isEstherJeanUser(effective);
  }

  if (isUserAdmin(effective)) {
    return true;
  }

  const userBranchId = String(effective.branchId || (effective as any).branch_id || '').toLowerCase().trim();
  const userBranchName = String(
    effective.branchName || (effective as any).branch_name || (effective as any).branch || ''
  )
    .toLowerCase()
    .trim();

  const recFirmBranchId = String(record.branch_id || record.branchId || '').toLowerCase().trim();
  const recFirmBranchName = String(
    record.firm_branch_station ||
      record.firmBranchStation ||
      record.branch_name ||
      record.branchName ||
      ''
  )
    .toLowerCase()
    .trim();

  const isCentenaryWithoutFirmBranch =
    recordBank === 'centenary bank' && !recFirmBranchId && !recFirmBranchName;

  if (isCentenaryWithoutFirmBranch) {
    const r = String(effective.role || '').toLowerCase().trim();
    const rId = String(effective.roleId || (effective as any).role_id || '').toLowerCase().trim();
    return r !== 'clerk' && rId !== 'role-clerk';
  }

  const legacyFallbackBranch =
    !recFirmBranchId && !recFirmBranchName
      ? String(record.branch || record.client_branch_location || '').toLowerCase().trim()
      : '';

  const targetRecId = recFirmBranchId;
  const targetRecName = recFirmBranchName || legacyFallbackBranch;

  if (!targetRecId && !targetRecName) {
    return false;
  }

  if (userBranchId && targetRecId && userBranchId === targetRecId) {
    return true;
  }

  if (userBranchName && targetRecName && userBranchName === targetRecName) {
    return true;
  }

  const resolvedUserBranch = resolveBranchId(userBranchId, userBranchName);
  const resolvedRecordBranch = resolveBranchId(targetRecId, targetRecName);
  if (resolvedUserBranch && resolvedRecordBranch && resolvedUserBranch === resolvedRecordBranch) {
    return true;
  }

  const normUser = normalizeComparableBranchName(userBranchName || userBranchId);
  const normRec = normalizeComparableBranchName(targetRecName || targetRecId);
  if (normUser && normRec && normUser === normRec) {
    return true;
  }

  return false;
}

export function resolveUserRoleMeta(
  rawRole?: string,
  rawRoleId?: string,
  isSuper?: boolean,
  email?: string,
  rawRoleTitle?: string
) {
  return resolveCanonicalRoleMeta(rawRole, rawRoleId, isSuper, email, rawRoleTitle);
}

export function mapRowToUser(u: any): User {
  if (!u) return {} as User;
  const name = (u.full_name || u.name || u.username || '').trim();
  const email = (u.email || '').trim().toLowerCase();

  const rawCanonicalTitle = sanitizeRoleInputValue(
    u.role_title || u.roleTitle || u.job_title || u.jobTitle
  );
  const roleMeta = resolveUserRoleMeta(
    sanitizeRoleInputValue(u.role),
    sanitizeRoleInputValue(u.role_id || u.roleId),
    Boolean(u.is_super_admin ?? u.isSuperAdmin),
    email,
    rawCanonicalTitle
  );
  const resolvedMappedRoleTitle = resolveRoleDisplayTitle(
    roleMeta.role,
    rawCanonicalTitle || roleMeta.roleTitle,
    roleMeta.roleId
  );

  const branchMeta = resolveBranchMeta(
    u.branch_id || u.branchId,
    u.branch_name || u.branchName || u.branch
  );
  const branchName = branchMeta.name;
  const branchId = branchMeta.id;

  let rawRollNo = String(u.advocate_roll_no || u.advocateRollNo || '').split(':::[PW]:')[0].trim();
  const canImportMortgagesFlag = Boolean(
    roleMeta.isSuperAdmin ||
      isExplicitMortgageImportEmail(email) ||
      u.can_import_mortgages ||
      u.canImportMortgages
  );

  const isEmployeeFlag = true;
  const hasUserAccountFlag =
    u.source === 'employee_only'
      ? false
      : u.has_user_account !== undefined
      ? Boolean(u.has_user_account)
      : u.hasUserAccount !== undefined
      ? Boolean(u.hasUserAccount)
      : u.is_system_user !== undefined
      ? Boolean(u.is_system_user)
      : u.isSystemUser !== undefined
      ? Boolean(u.isSystemUser)
      : true;
  const isSystemUserFlag =
    u.source === 'employee_only'
      ? false
      : u.is_system_user !== undefined
      ? Boolean(u.is_system_user)
      : u.isSystemUser !== undefined
      ? Boolean(u.isSystemUser)
      : hasUserAccountFlag;
  const linkedEmployeeId = u.employee_id || u.employeeId || null;
  const resolvedDob = extractDobFromRecord(u);

  const mappedStatusLower = String(u.status || '').trim().toLowerCase();
  const isSuspendedFlag = Boolean(
    u.is_suspended ??
      u.isSuspended ??
      (u.is_active === false || u.isActive === false || mappedStatusLower === 'inactive' || mappedStatusLower === 'terminated')
  );
  const resolvedMappedStatus =
    !isSystemUserFlag || isSuspendedFlag
      ? 'Inactive'
      : String(u.status || '').trim() || 'Active';
  const isActiveFlag =
    isSystemUserFlag &&
    !isSuspendedFlag &&
    !['inactive', 'terminated'].includes(resolvedMappedStatus.toLowerCase());

  return {
    id: String(u.id || ''),
    name: name || (email.includes('@') ? email.split('@')[0] : 'Unassigned Staff'),
    email,
    role: roleMeta.role as any,
    roleId: roleMeta.roleId,
    role_id: roleMeta.roleId,
    roleTitle: resolvedMappedRoleTitle,
    role_title: resolvedMappedRoleTitle,
    jobTitle: resolvedMappedRoleTitle,
    job_title: resolvedMappedRoleTitle,
    branchId,
    branch_id: branchId,
    branchName,
    branch_name: branchName,
    isSuperAdmin: roleMeta.isSuperAdmin,
    isBranchAdmin: roleMeta.isBranchAdmin,
    can_import_mortgages: canImportMortgagesFlag,
    canImportMortgages: canImportMortgagesFlag,
    isSuspended: isSuspendedFlag,
    status: resolvedMappedStatus,
    isActive: isActiveFlag,
    is_active: isActiveFlag,
    suspendedReason: u.suspended_reason || u.suspendedReason || undefined,
    advocateRollNo: rawRollNo,
    mustChangePassword: Boolean(u.must_change_password ?? u.mustChangePassword),
    isEmployee: isEmployeeFlag,
    is_employee: isEmployeeFlag,
    hasUserAccount: hasUserAccountFlag,
    has_user_account: hasUserAccountFlag,
    isSystemUser: isSystemUserFlag,
    is_system_user: isSystemUserFlag,
    employeeId: linkedEmployeeId ? String(linkedEmployeeId) : null,
    employee_id: linkedEmployeeId ? String(linkedEmployeeId) : null,
    userId: u.id ? String(u.id) : null,
    user_id: u.id ? String(u.id) : null,
    dateOfBirth: resolvedDob,
    date_of_birth: resolvedDob,
    ...(() => {
      const rawL1 = Boolean(u.is_level1_approver ?? u.isLevel1Approver);
      const rawL2 = Boolean(u.is_level2_approver ?? u.isLevel2Approver);
      const rawFinal = Boolean(u.is_final_approver ?? u.isFinalApprover);
      const explicitCan =
        typeof u.can_approve_leave === 'boolean'
          ? u.can_approve_leave
          : typeof u.canApproveLeave === 'boolean'
          ? u.canApproveLeave
          : undefined;
      const canApprove =
        explicitCan !== undefined ? explicitCan : Boolean(rawL1 || rawL2 || rawFinal);
      const hydrateAll = explicitCan === true && !rawL1 && !rawL2 && !rawFinal;
      const l1 = explicitCan === false ? false : hydrateAll ? true : rawL1;
      const l2 = explicitCan === false ? false : hydrateAll ? true : rawL2;
      const lf = explicitCan === false ? false : hydrateAll ? true : rawFinal;
      return {
        isLevel1Approver: l1,
        is_level1_approver: l1,
        isLevel2Approver: l2,
        is_level2_approver: l2,
        isFinalApprover: lf,
        is_final_approver: lf,
        canApproveLeave: canApprove,
        can_approve_leave: canApprove,
      };
    })(),
  };
}

export function mapUserToFirmUserRow(u: Partial<User>): any {
  const row: any = {};
  if (u.name !== undefined || (u as any).full_name !== undefined) {
    const safeName = resolveSafeFullName({
      full_name: (u as any).full_name,
      name: u.name,
      email: u.email,
    });
    row.name = safeName;
    row.full_name = safeName;
  }
  if (u.email !== undefined) row.email = u.email.trim().toLowerCase();
  const cleanMapRole = sanitizeRoleInputValue(u.role);
  const cleanMapRoleId = sanitizeRoleInputValue(u.roleId);
  const cleanMapRoleTitle = sanitizeRoleInputValue(
    u.roleTitle || (u as any).role_title || u.jobTitle || u.job_title
  );
  if (cleanMapRole || cleanMapRoleId || cleanMapRoleTitle) {
    const meta = resolveUserRoleMeta(cleanMapRole, cleanMapRoleId, u.isSuperAdmin, u.email, cleanMapRoleTitle);
    row.role = meta.role;
    row.role_id = meta.roleId;
    row.role_title = meta.isCustom
      ? (cleanMapRoleTitle || meta.roleTitle)
      : resolveRoleDisplayTitle(meta.role, cleanMapRoleTitle || meta.roleTitle, meta.roleId);
  }
  if (u.branchId !== undefined || u.branch_id !== undefined) {
    row.branch_id = resolveBranchId(u.branchId || u.branch_id, u.branchName || u.branch_name || u.branch);
  }
  const mappedBranchName = u.branchName ?? u.branch_name ?? u.branch;
  if (mappedBranchName !== undefined) {
    row.branch_name = mappedBranchName;
  }
  if (u.isSuperAdmin !== undefined) row.is_super_admin = Boolean(u.isSuperAdmin);
  if (u.isBranchAdmin !== undefined) row.is_branch_admin = Boolean(u.isBranchAdmin);
  if (u.isLevel1Approver !== undefined || u.is_level1_approver !== undefined) {
    row.is_level1_approver = Boolean(u.isLevel1Approver ?? u.is_level1_approver);
  }
  if (u.isLevel2Approver !== undefined || u.is_level2_approver !== undefined) {
    row.is_level2_approver = Boolean(u.isLevel2Approver ?? u.is_level2_approver);
  }
  if (u.isFinalApprover !== undefined || u.is_final_approver !== undefined) {
    row.is_final_approver = Boolean(u.isFinalApprover ?? u.is_final_approver);
  }
  if (u.canApproveLeave !== undefined || u.can_approve_leave !== undefined) {
    row.can_approve_leave = Boolean(u.canApproveLeave ?? u.can_approve_leave);
  } else if (
    row.is_level1_approver !== undefined ||
    row.is_level2_approver !== undefined ||
    row.is_final_approver !== undefined
  ) {
    row.can_approve_leave = Boolean(
      row.is_level1_approver || row.is_level2_approver || row.is_final_approver
    );
  }
  if (u.isSuspended !== undefined) row.is_suspended = Boolean(u.isSuspended);
  if (u.advocateRollNo !== undefined) {
    row.advocate_roll_no = u.advocateRollNo.split(':::[PW]:')[0].trim();
  }
  if (u.isEmployee !== undefined || u.is_employee !== undefined) {
    row.is_employee = Boolean(u.isEmployee ?? u.is_employee);
  }
  if (u.hasUserAccount !== undefined || u.has_user_account !== undefined) {
    row.has_user_account = Boolean(u.hasUserAccount ?? u.has_user_account);
  }
  if (u.isSystemUser !== undefined || u.is_system_user !== undefined) {
    row.is_system_user = Boolean(u.isSystemUser ?? u.is_system_user);
  }
  if (u.employeeId !== undefined || u.employee_id !== undefined) {
    row.employee_id = u.employeeId ?? u.employee_id ?? null;
  }
  const dobUpdate = extractExplicitDobUpdate(u as any);
  if (dobUpdate.present) {
    Object.assign(row, buildDobPersistencePayload(dobUpdate.value));
  }

  return row;
}

export function mapUserToRow(u: Partial<User>): any {
  return mapUserToFirmUserRow(u);
}
