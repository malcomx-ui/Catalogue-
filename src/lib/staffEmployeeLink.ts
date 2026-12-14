import {
  pb,
  pocketbaseUrl,
  isValidPocketBaseId,
  safePbGetFullList,
  safePbCreate,
  safePbUpdate,
  invalidatePbCache,
  formatPocketBaseError,
  isMissingCollectionError,
  writePocketBaseUserRecord,
} from './pocketbase';
import {
  isPlaceholderRoleValue,
  resolveCanonicalRoleMeta,
  resolveRoleDisplayTitle,
  sanitizeRoleInputValue,
} from '../types';
import {
  buildDobPersistencePayload,
  extractDobFromRecord,
  extractExplicitDobUpdate,
} from '../utils/dob';

export const STAFF_EMPLOYEES_UPDATED_EVENT = 'mk_staff_employees_changed';

export function emitStaffEmployeesUpdated(detail?: {
  source?: string;
  userId?: string | null;
  employeeId?: string | null;
  deletedEmployeeIds?: string[];
  email?: string | null;
}): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(STAFF_EMPLOYEES_UPDATED_EVENT, { detail }));
  }
}

const PLACEHOLDER_FIRM_STAFF_NAMES = new Set([
  'firm staff',
  'firm_staff',
  'firm-staff',
  'firmstaff',
  'staff member',
  'staff_member',
  'staff-member',
  'staffmember',
]);

const PLACEHOLDER_FIRM_STAFF_EMAILS = new Set([
  'staff@mkadvocates.ug',
  'firm.staff@mkadvocates.ug',
  'firm_staff@mkadvocates.ug',
  'firmstaff@mkadvocates.ug',
  'staff.member@mkadvocates.ug',
  'staff_member@mkadvocates.ug',
  'staffmember@mkadvocates.ug',
]);

const REMOVED_SEEDED_STAFF_EMAILS = new Set([
  'sarah.namatovu@mkadvocates.ug',
  'admin.fortportal@mkadvocates.ug',
  'clerk.fortportal@mkadvocates.ug',
  'liliankobusingye@mkadvocates.ug',
]);

const REMOVED_SEEDED_STAFF_NAMES = new Set([
  'adv. sarah namatovu',
  'adv sarah namatovu',
  'sarah namatovu',
  'joanita akello',
  'ivan sserunjogi',
  'lilian kobusingye',
]);

const REMOVED_SEEDED_STAFF_IDS = new Set([
  'user-adv-1',
  'user-admin-ftp',
  'user-clerk-ftp',
]);

export function isPlaceholderFirmStaffName(rawName?: string | null): boolean {
  const clean = String(rawName || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  return Boolean(clean && PLACEHOLDER_FIRM_STAFF_NAMES.has(clean));
}

/**
 * Returns true only for non-existent synthetic/placeholder "Firm Staff" or "Staff Member" entries
 * (never for real staff accounts that have a genuine name or real email address).
 */
export function isPlaceholderFirmStaffRecord(record: Record<string, any> | null | undefined): boolean {
  if (!record || typeof record !== 'object') return false;
  const idClean = String(record.id || record.employee_id || record.employeeId || '')
    .trim()
    .toLowerCase();
  const userIdClean = String(record.user_id || record.userId || '')
    .trim()
    .toLowerCase();
  const emailClean = String(record.email || '').trim().toLowerCase();
  const fullNameClean = String(record.full_name || record.fullName || record.name || '').trim();
  const combinedParts = `${String(record.first_name || record.firstName || '').trim()} ${String(
    record.last_name || record.lastName || ''
  ).trim()}`.trim();
  const normalizedFullName = fullNameClean.toLowerCase().replace(/\s+/g, ' ');
  const normalizedCombined = combinedParts.toLowerCase().replace(/\s+/g, ' ');

  if (
    REMOVED_SEEDED_STAFF_IDS.has(idClean) ||
    (userIdClean && REMOVED_SEEDED_STAFF_IDS.has(userIdClean)) ||
    (emailClean && REMOVED_SEEDED_STAFF_EMAILS.has(emailClean)) ||
    (normalizedFullName && REMOVED_SEEDED_STAFF_NAMES.has(normalizedFullName)) ||
    (normalizedCombined && REMOVED_SEEDED_STAFF_NAMES.has(normalizedCombined))
  ) {
    return true;
  }

  if (PLACEHOLDER_FIRM_STAFF_NAMES.has(idClean)) return true;
  if (emailClean && PLACEHOLDER_FIRM_STAFF_EMAILS.has(emailClean)) return true;

  const isNamePlaceholder =
    isPlaceholderFirmStaffName(fullNameClean) ||
    (!fullNameClean && isPlaceholderFirmStaffName(combinedParts));

  if (isNamePlaceholder && (!emailClean || PLACEHOLDER_FIRM_STAFF_EMAILS.has(emailClean))) {
    return true;
  }

  return false;
}

export function resolveSafeFullName(input: {
  full_name?: string | null;
  name?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  email?: string | null;
}): string {
  const combined = `${String(input.first_name || '').trim()} ${String(input.last_name || '').trim()}`.trim();
  const emailUsername = String(input.email || '').trim().split('@')[0] || '';
  const candidates = [input.full_name, input.name, combined, emailUsername];
  for (const candidate of candidates) {
    const clean = String(candidate || '').trim();
    if (clean && !isPlaceholderFirmStaffName(clean)) {
      return clean;
    }
  }
  return 'Staff Member';
}

export function splitFullNameSafe(
  rawName?: string | null,
  email?: string | null
): { first_name: string; last_name: string } {
  const cleanedRaw = String(rawName || '').trim();
  const cleaned = isPlaceholderFirmStaffName(cleanedRaw) ? '' : cleanedRaw;
  if (cleaned) {
    const spaceParts = cleaned.split(/\s+/).filter(Boolean);
    if (spaceParts.length >= 2) {
      return {
        first_name: spaceParts[0],
        last_name: spaceParts.slice(1).join(' '),
      };
    }
    const dotParts = cleaned.split(/[._-]+/).filter(Boolean);
    if (dotParts.length >= 2) {
      const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
      return {
        first_name: cap(dotParts[0]),
        last_name: dotParts.slice(1).map(cap).join(' '),
      };
    }
    return { first_name: cleaned, last_name: '' };
  }

  const emailPrefix = String(email || '').trim().split('@')[0] || '';
  const parts = emailPrefix.split(/[._-]+/).filter(Boolean);
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  if (parts.length === 0) {
    return { first_name: '', last_name: '' };
  }
  return {
    first_name: cap(parts[0]),
    last_name: parts.length > 1 ? parts.slice(1).map(cap).join(' ') : '',
  };
}

export function formatEmployeeJobTitle(role?: string | null, roleTitle?: string | null, roleId?: string | null): string {
  return resolveRoleDisplayTitle(
    sanitizeRoleInputValue(role),
    sanitizeRoleInputValue(roleTitle),
    sanitizeRoleInputValue(roleId),
    'Firm Staff'
  );
}

async function safePbUpdateWithFieldPruning(
  recordId: string,
  initialBody: Record<string, any>
): Promise<{ data: any; error: any }> {
  let attemptBody = { ...initialBody };
  let res = await safePbUpdate<any>('employees', recordId, attemptBody);
  for (let i = 0; i < 3; i += 1) {
    if (!res.error || Number((res.error as any)?.status ?? (res.error as any)?.response?.code ?? 0) !== 400) {
      break;
    }
    const fieldErrors = (res.error as any)?.response?.data || (res.error as any)?.data?.data;
    if (!fieldErrors || typeof fieldErrors !== 'object') break;
    const rejectedKeys = Object.keys(fieldErrors).filter((k) => k && k !== 'can_approve_leave');
    if (rejectedKeys.length === 0) break;
    const nextBody = { ...attemptBody };
    rejectedKeys.forEach((k) => delete nextBody[k]);
    attemptBody = nextBody;
    res = await safePbUpdate<any>('employees', recordId, attemptBody);
  }
  return res;
}

import { isOfficeBranchStationName, resolveCanonicalBranchMeta, resolveFirmDepartment } from './branchRegistry';

function resolveCanonicalBranchFallback(branchId?: string | null, branchName?: string | null): { id: string; name: string } {
  return resolveCanonicalBranchMeta(branchId, branchName);
}

function resolveCanonicalRoleFallback(
  rawRole?: string | null,
  rawRoleId?: string | null,
  email?: string | null,
  rawRoleTitle?: string | null
) {
  return resolveCanonicalRoleMeta(rawRole, rawRoleId, undefined, email, rawRoleTitle);
}

function scoreCanonicalEmployeeCandidate(record: Record<string, any>): number {
  let score = 0;
  if (isValidPocketBaseId(String(record?.id || ''))) score += 1000;
  if (isValidPocketBaseId(String(record?.user_id || record?.userId || ''))) score += 500;
  if (record?.has_user_account || record?.is_system_user) score += 100;
  const updatedMs = Date.parse(String(record?.updated || record?.updated_at || record?.updatedAt || '')) || 0;
  if (updatedMs > 0) score += updatedMs / 1e13;
  return score;
}

function pickCanonicalEmployeeMatch<T extends Record<string, any>>(matches: T[]): T | undefined {
  if (!Array.isArray(matches) || matches.length === 0) return undefined;
  if (matches.length === 1) return matches[0];
  return [...matches].sort(
    (a, b) => scoreCanonicalEmployeeCandidate(b) - scoreCanonicalEmployeeCandidate(a)
  )[0];
}

export function findMatchingEmployee<T extends Record<string, any>>(
  employeesList: T[],
  criteria: { employeeId?: string | null; userId?: string | null; email?: string | null }
): T | undefined {
  if (!Array.isArray(employeesList) || employeesList.length === 0) return undefined;
  const targetEmpId = String(criteria.employeeId || '').trim();
  const targetUserId = String(criteria.userId || '').trim();
  const cleanEmail = String(criteria.email || '').trim().toLowerCase();

  if (targetEmpId && isValidPocketBaseId(targetEmpId)) {
    const byEmpId = employeesList.find((e) => String(e?.id || '') === targetEmpId);
    if (byEmpId) return byEmpId;
  }

  // Canonical priority: match by user_id first, then normalized email
  if (targetUserId && isValidPocketBaseId(targetUserId)) {
    const byLinkedUserId = pickCanonicalEmployeeMatch(
      employeesList.filter((e) => String(e?.user_id || e?.userId || '').trim() === targetUserId)
    );
    if (byLinkedUserId) return byLinkedUserId;

    const byLegacySameId = employeesList.find((e) => String(e?.id || '').trim() === targetUserId);
    if (byLegacySameId) return byLegacySameId;
  }

  if (cleanEmail) {
    const byEmail = pickCanonicalEmployeeMatch(
      employeesList.filter((e) => String(e?.email || '').trim().toLowerCase() === cleanEmail)
    );
    if (byEmail) return byEmail;
  }

  return undefined;
}

export function findMatchingUser<T extends Record<string, any>>(
  usersList: T[],
  criteria: { userId?: string | null; employeeId?: string | null; email?: string | null }
): T | undefined {
  if (!Array.isArray(usersList) || usersList.length === 0) return undefined;
  const targetUserId = String(criteria.userId || '').trim();
  const targetEmpId = String(criteria.employeeId || '').trim();
  const cleanEmail = String(criteria.email || '').trim().toLowerCase();

  if (targetUserId && isValidPocketBaseId(targetUserId)) {
    const byId = usersList.find((u) => String(u?.id || '') === targetUserId);
    if (byId) return byId;
  }

  if (targetEmpId && isValidPocketBaseId(targetEmpId)) {
    const byEmpId = usersList.find((u) => String(u?.employee_id || u?.employeeId || '') === targetEmpId);
    if (byEmpId) return byEmpId;

    const byLegacySameId = usersList.find((u) => String(u?.id || '') === targetEmpId);
    if (byLegacySameId) return byLegacySameId;
  }

  if (cleanEmail) {
    const byEmail = usersList.find(
      (u) => String(u?.email || '').trim().toLowerCase() === cleanEmail
    );
    if (byEmail) return byEmail;
  }

  return undefined;
}

async function fetchFreshPbUsers(): Promise<any[]> {
  try {
    const records = await pb.collection('users').getFullList({ requestKey: null });
    return Array.isArray(records) ? records : [];
  } catch {
    const res = await safePbGetFullList<any>('users', { pageSize: 200, skipCache: true });
    return Array.isArray(res.data) ? res.data : [];
  }
}

const reconciledPairKeys = new Set<string>();
let reconcileInFlight: Promise<boolean> | null = null;

// Serializes all PocketBase `employees` upsert/create operations across syncFirmUsersToHrModule,
// reconcileUserEmployeeLinks, ensureEmployeeForUser, HrModuleBundle, and leave submission so
// concurrent callers cannot race and create duplicate rows for the same user_id or email.
let employeeUpsertTail: Promise<void> = Promise.resolve();

export async function withEmployeeUpsertLock<T>(fn: () => Promise<T>): Promise<T> {
  const previous = employeeUpsertTail;
  let release!: () => void;
  employeeUpsertTail = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous.catch(() => undefined);
  try {
    return await fn();
  } finally {
    release();
  }
}

export async function fetchLiveEmployeesSafe(): Promise<{
  ok: boolean;
  missingCollection: boolean;
  records: Record<string, any>[];
  error: any;
}> {
  try {
    const res = await safePbGetFullList<any>('employees', {
      pageSize: 200,
      skipCache: true,
    });
    if (res.missingCollection) {
      return { ok: false, missingCollection: true, records: [], error: null };
    }
    if (!res.error && Array.isArray(res.data)) {
      return { ok: true, missingCollection: false, records: res.data, error: null };
    }
    try {
      const direct = await pb.collection('employees').getFullList({ requestKey: null });
      if (Array.isArray(direct)) {
        return { ok: true, missingCollection: false, records: direct, error: null };
      }
    } catch (directErr: any) {
      if (isMissingCollectionError(directErr)) {
        return { ok: false, missingCollection: true, records: [], error: null };
      }
      return { ok: false, missingCollection: false, records: [], error: directErr || res.error };
    }
    return { ok: false, missingCollection: false, records: [], error: res.error };
  } catch (err: any) {
    if (isMissingCollectionError(err)) {
      return { ok: false, missingCollection: true, records: [], error: null };
    }
    return { ok: false, missingCollection: false, records: [], error: err };
  }
}

export async function findCanonicalLiveEmployee(criteria: {
  employeeId?: string | null;
  userId?: string | null;
  email?: string | null;
}): Promise<{
  ok: boolean;
  missingCollection: boolean;
  match: Record<string, any> | undefined;
  records: Record<string, any>[];
  error: any;
}> {
  const live = await fetchLiveEmployeesSafe();
  if (!live.ok) {
    return {
      ok: false,
      missingCollection: live.missingCollection,
      match: undefined,
      records: [],
      error: live.error,
    };
  }
  const match = findMatchingEmployee(live.records, criteria);
  return {
    ok: true,
    missingCollection: false,
    match,
    records: live.records,
    error: null,
  };
}

/**
 * Idempotently reconciles all PocketBase `users` records against `employees` so every
 * user has a single linked `employees` record (`user_id`, `is_employee: true`, `is_system_user: true`)
 * and `users.employee_id` is populated without duplicates or realtime feedback loops.
 */
function isCurrentPbAuthSuperAdmin(): boolean {
  try {
    if (!pb.authStore.isValid || !pb.authStore.record) return false;
    const rec = pb.authStore.record as Record<string, any>;
    const email = String(rec.email || '').trim().toLowerCase();
    if (email === 'infosightug@gmail.com') return true;
    if (email === 'charlesmuhumuza@mkadvocates.ug') return false;
    const role = String(rec.role || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    const roleId = String(rec.role_id || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    const roleTitle = String(rec.role_title || '').trim().toLowerCase();
    if (
      role === 'managing_partner' ||
      role === 'partner' ||
      roleId === 'role_managing_partner' ||
      roleId === 'role_partner' ||
      roleTitle === 'managing partner'
    ) {
      return false;
    }
    return Boolean(
      rec.is_super_admin === true ||
        role === 'super_admin' ||
        role === 'superadmin' ||
        role === 'system_admin' ||
        roleId === 'role_super_admin' ||
        roleId === 'system_admin'
    );
  } catch {
    return false;
  }
}

export async function reconcileUserEmployeeLinks(
  usersList: Record<string, any>[],
  employeesList: Record<string, any>[],
  options?: { authoritativeUsersList?: boolean; employeesReadOk?: boolean }
): Promise<{ updated: boolean; employees: Record<string, any>[] }> {
  const workingEmployees = Array.isArray(employeesList) ? [...employeesList] : [];
  const isAuthoritative = Boolean(options?.authoritativeUsersList) && usersList.length > 1;
  if (options?.employeesReadOk === false) {
    return { updated: false, employees: workingEmployees };
  }
  if (!Array.isArray(usersList) || (usersList.length === 0 && !options?.authoritativeUsersList)) {
    return { updated: false, employees: workingEmployees };
  }

  if (!isCurrentPbAuthSuperAdmin()) {
    return { updated: false, employees: workingEmployees };
  }

  const orphanedEmployeeIndices: number[] = [];
  if (isAuthoritative) {
    workingEmployees.forEach((emp, idx) => {
      if (!emp?.id) return;
      const hasLinkedAccount = Boolean(
        emp.has_user_account || emp.is_system_user || isValidPocketBaseId(emp.user_id || emp.userId)
      );
      if (!hasLinkedAccount) return;
      const matchedUser = findMatchingUser(usersList, {
        userId: emp.user_id || emp.userId,
        employeeId: emp.id,
        email: emp.email,
      });
      if (!matchedUser) {
        orphanedEmployeeIndices.push(idx);
      }
    });
  }

  const needsWork = orphanedEmployeeIndices.length > 0 || usersList.some((u) => {
    if (isPlaceholderFirmStaffRecord(u)) return false;
    const uid = String(u?.id || '').trim();
    const cleanEmail = String(u?.email || '').trim().toLowerCase();
    if (!isValidPocketBaseId(uid) && !cleanEmail) return false;
    const matched = findMatchingEmployee(workingEmployees, {
      employeeId: u?.employee_id || u?.employeeId,
      userId: uid,
      email: cleanEmail,
    });
    const pairKey = `${uid}|${matched?.id || 'none'}|${cleanEmail}`;
    if (reconciledPairKeys.has(pairKey)) return false;
    if (!matched?.id) return true;
    const expectedUserRoleMeta = resolveCanonicalRoleMeta(
      sanitizeRoleInputValue(u?.role),
      sanitizeRoleInputValue(u?.role_id || u?.roleId),
      Boolean(u?.is_super_admin ?? u?.isSuperAdmin),
      cleanEmail,
      sanitizeRoleInputValue(u?.role_title || u?.roleTitle || u?.job_title || u?.jobTitle || matched?.role_title || matched?.job_title)
    );
    const expectedRoleTitle = resolveRoleDisplayTitle(
      expectedUserRoleMeta.role,
      sanitizeRoleInputValue(u?.role_title || u?.roleTitle || u?.job_title || u?.jobTitle) || expectedUserRoleMeta.roleTitle,
      expectedUserRoleMeta.roleId
    );
    const matchedRoleTitleClean = sanitizeRoleInputValue(matched.role_title || matched.job_title);
    const matchedRoleClean = sanitizeRoleInputValue(matched.role);
    const matchedRoleIdClean = sanitizeRoleInputValue(matched.role_id || matched.roleId);
    const matchedUpdatedMs = Date.parse(String(matched.updated || matched.updated_at || '')) || 0;
    const userUpdatedMs = Date.parse(String(u?.updated || u?.updated_at || '')) || 0;
    const matchedHasNewerTitle = Boolean(
      matchedRoleTitleClean &&
        !isPlaceholderRoleValue(matched.role_title) &&
        matchedUpdatedMs > 0 &&
        matchedUpdatedMs > userUpdatedMs + 2000
    );
    const matchedHasExplicitRole = Boolean(matchedRoleClean || matchedRoleIdClean || matchedRoleTitleClean);
    const matchedRoleMeta = matchedHasExplicitRole
      ? resolveCanonicalRoleMeta(
          matchedRoleClean,
          matchedRoleIdClean,
          Boolean(u?.is_super_admin ?? u?.isSuperAdmin),
          cleanEmail,
          matchedRoleTitleClean
        )
      : null;
    const roleMismatch = Boolean(
      (matchedRoleMeta &&
        (matchedRoleMeta.role !== expectedUserRoleMeta.role ||
          matchedRoleMeta.roleId !== expectedUserRoleMeta.roleId)) ||
        matchedRoleClean !== expectedUserRoleMeta.role ||
        matchedRoleIdClean !== expectedUserRoleMeta.roleId ||
        (!matchedHasNewerTitle && matchedRoleTitleClean !== expectedRoleTitle) ||
        !matchedRoleTitleClean ||
        isPlaceholderRoleValue(matched.role_title) ||
        isPlaceholderRoleValue(matched.role)
    );
    const matchedStatusLower = String(matched.status || '').trim().toLowerCase();
    const statusActiveMismatch = Boolean(
      (matched.is_active === false && matchedStatusLower === 'active') ||
        (matched.is_active === true && matchedStatusLower === 'inactive') ||
        matched.is_active === undefined
    );
    const empNeedsRepair = Boolean(
      (isValidPocketBaseId(uid) && String(matched.user_id || matched.userId || '') !== uid) ||
        matched.is_employee === false ||
        !matched.is_system_user ||
        !matched.has_user_account ||
        !String(matched.full_name || '').trim() ||
        roleMismatch ||
        statusActiveMismatch
    );
    const userNeedsRepair = Boolean(
      isValidPocketBaseId(uid) &&
        (String(u?.employee_id || u?.employeeId || '') !== String(matched.id) ||
          u?.is_employee === false ||
          !u?.is_system_user ||
          !u?.has_user_account)
    );
    return empNeedsRepair || userNeedsRepair;
  });

  if (!needsWork) {
    return { updated: false, employees: workingEmployees };
  }

  if (reconcileInFlight) {
    await reconcileInFlight.catch(() => false);
    return { updated: false, employees: workingEmployees };
  }

  let anyUpdated = false;
  reconcileInFlight = (async () => {
    for (const empIdx of orphanedEmployeeIndices) {
      const emp = workingEmployees[empIdx];
      if (!emp?.id) continue;
      try {
        const unlinkRes = await safePbUpdateWithFieldPruning(String(emp.id), {
          user_id: null,
          has_user_account: false,
          is_system_user: false,
          status: 'Inactive',
          is_active: false,
        });
        workingEmployees[empIdx] = {
          ...(unlinkRes.data || emp),
          user_id: null,
          has_user_account: false,
          is_system_user: false,
          status: 'Inactive',
          is_active: false,
        };
        anyUpdated = true;
      } catch {
        // non-fatal cleanup
      }
    }

    for (const u of usersList) {
      if (isPlaceholderFirmStaffRecord(u)) continue;
      const uid = String(u?.id || '').trim();
      const cleanEmail = String(u?.email || '').trim().toLowerCase();
      if (!isValidPocketBaseId(uid) && !cleanEmail) continue;

      const matched = findMatchingEmployee(workingEmployees, {
        employeeId: u?.employee_id || u?.employeeId,
        userId: uid,
        email: cleanEmail,
      });
      const pairKey = `${uid}|${matched?.id || 'none'}|${cleanEmail}`;
      if (reconciledPairKeys.has(pairKey)) continue;
      reconciledPairKeys.add(pairKey);

      const expectedUserRoleMeta = resolveCanonicalRoleMeta(
        sanitizeRoleInputValue(u?.role),
        sanitizeRoleInputValue(u?.role_id || u?.roleId),
        Boolean(u?.is_super_admin ?? u?.isSuperAdmin),
        cleanEmail,
        sanitizeRoleInputValue(u?.role_title || u?.roleTitle || u?.job_title || u?.jobTitle || matched?.role_title || matched?.job_title)
      );
      const expectedRoleTitle = resolveRoleDisplayTitle(
        expectedUserRoleMeta.role,
        sanitizeRoleInputValue(u?.role_title || u?.roleTitle || u?.job_title || u?.jobTitle) || expectedUserRoleMeta.roleTitle,
        expectedUserRoleMeta.roleId
      );
      const matchedRoleTitleClean = sanitizeRoleInputValue(matched?.role_title || matched?.job_title);
      const matchedRoleClean = sanitizeRoleInputValue(matched?.role);
      const matchedRoleIdClean = sanitizeRoleInputValue(matched?.role_id || matched?.roleId);
      const matchedUpdatedMs = Date.parse(String(matched?.updated || matched?.updated_at || '')) || 0;
      const userUpdatedMs = Date.parse(String(u?.updated || u?.updated_at || '')) || 0;
      const matchedHasNewerTitle = Boolean(
        matched?.id &&
          matchedRoleTitleClean &&
          !isPlaceholderRoleValue(matched.role_title) &&
          matchedUpdatedMs > 0 &&
          matchedUpdatedMs > userUpdatedMs + 2000
      );
      const roleMismatch = Boolean(
        matched?.id &&
          (matchedRoleClean !== expectedUserRoleMeta.role ||
            matchedRoleIdClean !== expectedUserRoleMeta.roleId ||
            (!matchedHasNewerTitle && matchedRoleTitleClean !== expectedRoleTitle) ||
            !matchedRoleTitleClean ||
            isPlaceholderRoleValue(matched.role_title) ||
            isPlaceholderRoleValue(matched.role))
      );

      const matchedStatusLower = String(matched?.status || '').trim().toLowerCase();
      const statusActiveMismatch = Boolean(
        matched?.id &&
          ((matched.is_active === false && matchedStatusLower === 'active') ||
            (matched.is_active === true && matchedStatusLower === 'inactive') ||
            matched.is_active === undefined)
      );
      const empNeedsRepair = Boolean(
        !matched?.id ||
          (isValidPocketBaseId(uid) && String(matched.user_id || matched.userId || '') !== uid) ||
          matched.is_employee === false ||
          !matched.is_system_user ||
          !matched.has_user_account ||
          !String(matched.full_name || '').trim() ||
          roleMismatch ||
          statusActiveMismatch
      );
      const userNeedsRepair = Boolean(
        matched?.id &&
          isValidPocketBaseId(uid) &&
          (String(u?.employee_id || u?.employeeId || '') !== String(matched.id) ||
            u?.is_employee === false ||
            !u?.is_system_user ||
            !u?.has_user_account)
      );

      if (!empNeedsRepair && !userNeedsRepair) continue;

      try {
        const res = await ensureEmployeeForUser(u, {
          isEmployee: true,
          existingEmployees: workingEmployees,
        });
        if (res.employee && res.employeeId) {
          reconciledPairKeys.add(`${uid}|${res.employeeId}|${cleanEmail}`);
          const idx = workingEmployees.findIndex((e) => String(e?.id || '') === res.employeeId);
          if (idx >= 0) {
            workingEmployees[idx] = res.employee;
          } else {
            workingEmployees.push(res.employee);
          }
          if (res.created || res.updated) {
            anyUpdated = true;
          }
        }
      } catch {
        // non-fatal background reconciliation
      }
    }
    return anyUpdated;
  })().finally(() => {
    reconcileInFlight = null;
  });

  await reconcileInFlight;
  return { updated: anyUpdated, employees: workingEmployees };
}

/**
 * Idempotently links or creates an `employees` record for a PocketBase `users` account.
 * Matches by `employee_id`, `employees.user_id`, legacy matching ID, or normalized email
 * so no duplicate `employees` entries are ever created.
 */
export async function ensureEmployeeForUser(
  userRecord: Record<string, any>,
  options?: {
    isEmployee?: boolean;
    forceNameSync?: boolean;
    forceRoleSync?: boolean;
    forceBranchSync?: boolean;
    forceStatusSync?: boolean;
    forceDobSync?: boolean;
    existingEmployees?: any[];
  }
): Promise<{
  employee: Record<string, any> | null;
  employeeId: string | null;
  created: boolean;
  updated: boolean;
  error?: string | null;
}> {
  const userId = String(userRecord?.id || '').trim();
  const cleanEmail = String(userRecord?.email || '').trim().toLowerCase();
  // PocketBase boolean fields default to false on existing records when added later;
  // every `users` record automatically links to `employees` unless caller explicitly passes false.
  const explicitIsEmployee =
    options?.isEmployee !== undefined ? Boolean(options.isEmployee) : true;

  if (isPlaceholderFirmStaffRecord(userRecord)) {
    return { employee: null, employeeId: null, created: false, updated: false };
  }

  if (!explicitIsEmployee) {
    return { employee: null, employeeId: null, created: false, updated: false };
  }

  return withEmployeeUpsertLock(async () => {
    // Always perform a verified live PocketBase `employees` lookup before any create or update
    // so concurrent syncs, stale caches, or failed reads can never create duplicate rows.
    const liveLookup = await findCanonicalLiveEmployee({
      employeeId: userRecord?.employee_id || userRecord?.employeeId,
      userId,
      email: cleanEmail,
    });
    if (liveLookup.missingCollection) {
      return { employee: null, employeeId: null, created: false, updated: false };
    }
    let matched = liveLookup.match;
    if (!liveLookup.ok) {
      // If live PocketBase read failed, allow updating an already-known valid record from caller snapshot
      // but NEVER fall through to creating a new row when we could not verify existing records.
      const snapshotMatch = Array.isArray(options?.existingEmployees)
        ? findMatchingEmployee(options.existingEmployees, {
            employeeId: userRecord?.employee_id || userRecord?.employeeId,
            userId,
            email: cleanEmail,
          })
        : undefined;
      if (!snapshotMatch?.id) {
        return {
          employee: null,
          employeeId: null,
          created: false,
          updated: false,
          error: liveLookup.error ? formatPocketBaseError(liveLookup.error) : 'Could not verify existing employees before create.',
        };
      }
      matched = snapshotMatch;
    }

  const safeFullName = resolveSafeFullName({
    full_name: userRecord?.full_name,
    name: userRecord?.name,
    email: cleanEmail,
  });
  const split = splitFullNameSafe(safeFullName, cleanEmail);
  const branchIdVal = String(userRecord?.branch_id || userRecord?.branchId || '').trim();
  const branchLabel =
    String(userRecord?.branch_name || userRecord?.branchName || userRecord?.branch || '').trim() ||
    'Kampala Central (Head Office)';
  const rawUserRole = sanitizeRoleInputValue(userRecord?.role);
  const rawUserRoleId = sanitizeRoleInputValue(userRecord?.role_id || userRecord?.roleId);
  const rawUserTitle = sanitizeRoleInputValue(
    userRecord?.role_title || userRecord?.roleTitle || userRecord?.job_title || userRecord?.jobTitle
  );
  const rawEmpRole = sanitizeRoleInputValue(matched?.role);
  const rawEmpRoleId = sanitizeRoleInputValue(matched?.role_id || matched?.roleId);
  const rawEmpTitle = sanitizeRoleInputValue(matched?.role_title || matched?.job_title);

  const userUpdatedMs = Date.parse(String(userRecord?.updated || userRecord?.updated_at || userRecord?.updatedAt || '')) || 0;
  const matchedUpdatedMs = Date.parse(String(matched?.updated || matched?.updated_at || matched?.updatedAt || '')) || 0;
  const userHasExplicitRole = Boolean(
    rawUserRoleId ||
      rawUserTitle ||
      (rawUserRole && !['lawyer', 'staff', 'user'].includes(rawUserRole.toLowerCase()))
  );
  const empHasExplicitRole = Boolean(rawEmpRoleId || rawEmpRole || rawEmpTitle);
  // System roles are authoritative on `users`; only inherit from `employees` when `users` has no explicit role.
  const preferEmpRole = Boolean(
    !options?.forceRoleSync &&
      matched?.id &&
      empHasExplicitRole &&
      !userHasExplicitRole
  );
  const preferEmpTitle = Boolean(
    !options?.forceRoleSync &&
      matched?.id &&
      rawEmpTitle &&
      (preferEmpRole || (matchedUpdatedMs > 0 && matchedUpdatedMs > userUpdatedMs + 2000))
  );

  const effectiveRawRole = preferEmpRole ? (rawEmpRole || rawUserRole) : (rawUserRole || rawEmpRole);
  const effectiveRawRoleId = preferEmpRole ? (rawEmpRoleId || rawUserRoleId) : (rawUserRoleId || rawEmpRoleId);
  const explicitUserTitle = preferEmpTitle
    ? (rawEmpTitle || rawUserTitle)
    : (rawUserTitle || (!options?.forceRoleSync ? rawEmpTitle : ''));
  const roleMeta = resolveCanonicalRoleMeta(
    effectiveRawRole,
    effectiveRawRoleId,
    Boolean(userRecord?.is_super_admin ?? userRecord?.isSuperAdmin),
    cleanEmail,
    explicitUserTitle
  );
  const jobTitleLabel = formatEmployeeJobTitle(
    roleMeta.role,
    explicitUserTitle || roleMeta.roleTitle,
    roleMeta.roleId
  );
  const derivedStatus = Boolean(userRecord?.is_suspended ?? userRecord?.isSuspended) ? 'Inactive' : 'Active';
  const validUserId = isValidPocketBaseId(userId) ? userId : null;

  if (matched?.id) {
    const existingFullName = resolveSafeFullName({
      full_name: matched.full_name,
      name: matched.name,
      first_name: matched.first_name,
      last_name: matched.last_name,
      email: matched.email || cleanEmail,
    });
    const nextFullName = options?.forceNameSync
      ? safeFullName
      : String(matched.full_name || '').trim() || safeFullName || existingFullName;
    const nextNames = options?.forceNameSync
      ? split
      : {
          first_name: String(matched.first_name || '').trim() || split.first_name,
          last_name: String(matched.last_name || '').trim() || split.last_name,
        };

    const existingEmpRole = sanitizeRoleInputValue(matched.role);
    const existingEmpRoleId = sanitizeRoleInputValue(matched.role_id || matched.roleId);
    const existingEmpRoleTitle = sanitizeRoleInputValue(matched.role_title);
    const shouldUpdateRoleFields = Boolean(
      options?.forceRoleSync ||
        isPlaceholderRoleValue(matched.role_title) ||
        isPlaceholderRoleValue(matched.role) ||
        existingEmpRole !== roleMeta.role ||
        existingEmpRoleId !== roleMeta.roleId ||
        existingEmpRoleTitle !== jobTitleLabel
    );

    const normalizedExistingEmail = matched.email ? String(matched.email).trim().toLowerCase() : null;
    const incomingPhone = userRecord?.phone ? String(userRecord.phone).trim() : '';

    const updatePayload: Record<string, any> = {
      full_name: nextFullName || safeFullName || 'Unassigned Staff',
      first_name: nextNames.first_name,
      last_name: nextNames.last_name,
      email: cleanEmail || normalizedExistingEmail || null,
      is_employee: true,
      has_user_account: true,
      is_system_user: true,
    };
    if (validUserId) updatePayload.user_id = validUserId;
    if (incomingPhone && !String(matched.phone_number || '').trim()) {
      updatePayload.phone_number = incomingPhone;
    }
    if (shouldUpdateRoleFields) {
      updatePayload.role = roleMeta.role;
      updatePayload.role_id = roleMeta.roleId;
      updatePayload.role_title = jobTitleLabel;
    }
    if (options?.forceBranchSync || !String(matched.branch_id || '').trim() || !String(matched.branch_name || '').trim()) {
      if (branchIdVal) updatePayload.branch_id = branchIdVal;
      updatePayload.branch_name = branchLabel;
    }
    const existingMatchedDept = String(matched.department || '').trim();
    if (
      !existingMatchedDept ||
      isPlaceholderRoleValue(existingMatchedDept) ||
      isOfficeBranchStationName(existingMatchedDept)
    ) {
      updatePayload.department = resolveFirmDepartment(
        undefined,
        jobTitleLabel
      );
    }
    const wasNonSystemEmployee = !matched.has_user_account && !matched.is_system_user;
    const matchedStatusLower = String(matched.status || '').trim().toLowerCase();
    if (options?.forceStatusSync || wasNonSystemEmployee || !String(matched.status || '').trim()) {
      updatePayload.status = derivedStatus;
      updatePayload.is_active = derivedStatus.toLowerCase() !== 'inactive';
    } else if (matched.is_active === false && matchedStatusLower === 'active') {
      updatePayload.status = 'Inactive';
      updatePayload.is_active = false;
    } else if (matched.is_active === undefined) {
      updatePayload.is_active = matchedStatusLower !== 'inactive' && matchedStatusLower !== 'terminated';
    }
    const userDobUpdate = extractExplicitDobUpdate(userRecord);
    const existingMatchedDob = extractDobFromRecord(matched);
    if (options?.forceDobSync && userDobUpdate.present) {
      Object.assign(updatePayload, buildDobPersistencePayload(userDobUpdate.value, matched));
    } else if (!existingMatchedDob && userDobUpdate.value) {
      Object.assign(updatePayload, buildDobPersistencePayload(userDobUpdate.value, matched));
    }
    if (userRecord?.is_level1_approver !== undefined || userRecord?.isLevel1Approver !== undefined) {
      updatePayload.is_level1_approver = Boolean(userRecord.is_level1_approver ?? userRecord.isLevel1Approver);
    }
    if (userRecord?.is_level2_approver !== undefined || userRecord?.isLevel2Approver !== undefined) {
      updatePayload.is_level2_approver = Boolean(userRecord.is_level2_approver ?? userRecord.isLevel2Approver);
    }
    if (userRecord?.is_final_approver !== undefined || userRecord?.isFinalApprover !== undefined) {
      updatePayload.is_final_approver = Boolean(userRecord.is_final_approver ?? userRecord.isFinalApprover);
    }
    if (
      userRecord?.can_approve_leave !== undefined ||
      userRecord?.canApproveLeave !== undefined
    ) {
      updatePayload.can_approve_leave = Boolean(
        userRecord.can_approve_leave ?? userRecord.canApproveLeave
      );
    } else if (
      updatePayload.is_level1_approver !== undefined ||
      updatePayload.is_level2_approver !== undefined ||
      updatePayload.is_final_approver !== undefined
    ) {
      updatePayload.can_approve_leave = Boolean(
        updatePayload.is_level1_approver ||
          updatePayload.is_level2_approver ||
          updatePayload.is_final_approver
      );
    }

    const getEmpRoleFallbacks = (rawRoleVal: string): string[] => {
      const r = String(rawRoleVal || '').trim().toLowerCase();
      if (r === 'super_admin' || r === 'superadmin' || r === 'system_admin') return ['admin', 'partner', 'lawyer'];
      if (r === 'managing_partner') return ['partner', 'admin', 'lawyer'];
      if (r === 'administration_finance' || r === 'finance_admin' || r === 'finance_administration') {
        return ['finance_admin', 'administration_finance', 'admin_finance_assistant', 'admin', 'lawyer'].filter((c) => c !== r);
      }
      if (r === 'finance_assistant') return ['admin_finance_assistant', 'lawyer'];
      if (r === 'branch_admin' || r === 'office_admin') return ['admin', 'lawyer'];
      if (r === 'admin') return ['branch_admin', 'lawyer'];
      if (r === 'lawyer' || r === 'advocate') return ['lawyer', 'advocate', 'staff'].filter((c) => c !== r);
      if (r === 'admin_finance_assistant' || r === 'team_lead' || r === 'clerk' || r === 'partner' || r.startsWith('role-custom-')) {
        return ['lawyer', 'staff'];
      }
      return r ? ['lawyer', 'staff'] : [];
    };

    const runEmployeePbUpdate = async (recordId: string, initialBody: Record<string, any>) => {
      let attemptBody = { ...initialBody };
      const roleFallbackQueue = attemptBody.role ? getEmpRoleFallbacks(String(attemptBody.role)) : [];
      let res = await safePbUpdate<any>('employees', recordId, attemptBody);
      for (let i = 0; i < 10; i += 1) {
        if (!res.error || Number((res.error as any)?.status ?? (res.error as any)?.response?.code ?? 0) !== 400) {
          break;
        }
        const fieldErrors = (res.error as any)?.response?.data || (res.error as any)?.data?.data;
        if (!fieldErrors || typeof fieldErrors !== 'object') break;
        const rejectedKeys = Object.keys(fieldErrors).filter((k) => k && k !== 'can_approve_leave');
        if (rejectedKeys.length === 0) break;
        const nextBody = { ...attemptBody };
        let changed = false;
        rejectedKeys.forEach((k) => {
          if (k === 'role' && roleFallbackQueue.length > 0) {
            nextBody.role = roleFallbackQueue.shift();
            changed = true;
          } else if (k in nextBody) {
            delete nextBody[k];
            changed = true;
          }
        });
        if (!changed) break;
        attemptBody = nextBody;
        res = await safePbUpdate<any>('employees', recordId, attemptBody);
      }
      if (
        res.error &&
        attemptBody.can_approve_leave !== undefined &&
        Number((res.error as any)?.status ?? (res.error as any)?.response?.code ?? 0) === 400
      ) {
        const minimalRes = await safePbUpdate<any>('employees', recordId, {
          can_approve_leave: Boolean(attemptBody.can_approve_leave),
        });
        if (!minimalRes.error && minimalRes.data?.id) {
          return minimalRes;
        }
      }
      return res;
    };

    const upd = await runEmployeePbUpdate(String(matched.id), updatePayload);
    const resultingEmp = upd.data || { ...matched, ...updatePayload };
    const linkedEmployeeId = String(resultingEmp.id || matched.id);

    const userRoleNeedsAlignment = Boolean(
      validUserId &&
        (!rawUserRole ||
          !rawUserRoleId ||
          !rawUserTitle ||
          (preferEmpTitle && rawUserTitle !== jobTitleLabel) ||
          (preferEmpRole &&
            (rawUserRole !== roleMeta.role ||
              rawUserRoleId !== roleMeta.roleId ||
              rawUserTitle !== jobTitleLabel)))
    );

    if (
      validUserId &&
      (String(userRecord?.employee_id || userRecord?.employeeId || '') !== linkedEmployeeId ||
        userRecord?.is_employee === false ||
        !userRecord?.has_user_account ||
        !userRecord?.is_system_user ||
        userRoleNeedsAlignment)
    ) {
      const userAlignPayload: Record<string, any> = {
        employee_id: linkedEmployeeId,
        is_employee: true,
        has_user_account: true,
        is_system_user: true,
      };
      if (userRoleNeedsAlignment) {
        userAlignPayload.role = roleMeta.role;
        userAlignPayload.role_id = roleMeta.roleId;
        userAlignPayload.role_title = jobTitleLabel;
        if (!roleMeta.isSuperAdmin || Boolean(userRecord?.is_super_admin) || isCurrentPbAuthSuperAdmin()) {
          userAlignPayload.is_super_admin = roleMeta.isSuperAdmin;
        }
        userAlignPayload.is_branch_admin = roleMeta.isBranchAdmin;
      }
      await writePocketBaseUserRecord(
        (p) => pb.collection('users').update(validUserId, p),
        userAlignPayload
      ).catch(() => null);
    }

    invalidatePbCache('pb:list:employees');
    invalidatePbCache('pb:page:employees');
    invalidatePbCache('pb:list:users');
    invalidatePbCache('pb:page:users');

    return {
      employee: resultingEmp,
      employeeId: linkedEmployeeId,
      created: false,
      updated: !upd.error,
      error: upd.error ? formatPocketBaseError(upd.error) : null,
    };
  }

  const initialUserDob = extractDobFromRecord(userRecord);
  const createPayload: Record<string, any> = {
    full_name: safeFullName,
    first_name: split.first_name,
    last_name: split.last_name,
    email: cleanEmail || null,
    phone_number: userRecord?.phone ? String(userRecord.phone).trim() : null,
    ...buildDobPersistencePayload(initialUserDob),
    role: roleMeta.role,
    role_id: roleMeta.roleId,
    role_title: jobTitleLabel,
    ...(branchIdVal ? { branch_id: branchIdVal } : {}),
    branch_name: branchLabel,
    department: resolveFirmDepartment(
      userRecord?.department,
      jobTitleLabel
    ),
    status: derivedStatus,
    is_active: derivedStatus.toLowerCase() !== 'inactive',
    user_id: validUserId,
    is_employee: true,
    has_user_account: true,
    is_system_user: true,
    ...(userRecord?.is_level1_approver !== undefined || userRecord?.isLevel1Approver !== undefined
      ? { is_level1_approver: Boolean(userRecord.is_level1_approver ?? userRecord.isLevel1Approver) }
      : {}),
    ...(userRecord?.is_level2_approver !== undefined || userRecord?.isLevel2Approver !== undefined
      ? { is_level2_approver: Boolean(userRecord.is_level2_approver ?? userRecord.isLevel2Approver) }
      : {}),
    ...(userRecord?.is_final_approver !== undefined || userRecord?.isFinalApprover !== undefined
      ? { is_final_approver: Boolean(userRecord.is_final_approver ?? userRecord.isFinalApprover) }
      : {}),
    ...(userRecord?.can_approve_leave !== undefined || userRecord?.canApproveLeave !== undefined
      ? { can_approve_leave: Boolean(userRecord.can_approve_leave ?? userRecord.canApproveLeave) }
      : userRecord?.is_level1_approver !== undefined ||
        userRecord?.isLevel1Approver !== undefined ||
        userRecord?.is_level2_approver !== undefined ||
        userRecord?.isLevel2Approver !== undefined ||
        userRecord?.is_final_approver !== undefined ||
        userRecord?.isFinalApprover !== undefined
      ? {
          can_approve_leave: Boolean(
            userRecord.is_level1_approver ||
              userRecord.isLevel1Approver ||
              userRecord.is_level2_approver ||
              userRecord.isLevel2Approver ||
              userRecord.is_final_approver ||
              userRecord.isFinalApprover
          ),
        }
      : {}),
  };

  const createRoleFallbacks = (() => {
    const r = String(createPayload.role || '').trim().toLowerCase();
    if (r === 'super_admin' || r === 'superadmin' || r === 'system_admin') return ['admin', 'partner', 'lawyer'];
    if (r === 'managing_partner') return ['partner', 'admin', 'lawyer'];
    if (r === 'administration_finance' || r === 'finance_admin' || r === 'finance_administration') {
      return ['finance_admin', 'administration_finance', 'admin_finance_assistant', 'admin', 'lawyer'].filter((c) => c !== r);
    }
    if (r === 'finance_assistant') return ['admin_finance_assistant', 'lawyer'];
    if (r === 'branch_admin' || r === 'office_admin') return ['admin', 'lawyer'];
    if (r === 'admin') return ['branch_admin', 'lawyer'];
    if (r === 'lawyer' || r === 'advocate') return ['lawyer', 'advocate', 'staff'].filter((c) => c !== r);
    return r ? ['lawyer', 'staff'] : [];
  })();

  let attemptCreateBody: Record<string, any> = { ...createPayload };
  let ins = await safePbCreate<any>('employees', attemptCreateBody);
  for (let i = 0; i < 10; i += 1) {
    if (!ins.error || Number((ins.error as any)?.status ?? (ins.error as any)?.response?.code ?? 0) !== 400) {
      break;
    }
    const fieldErrors = (ins.error as any)?.response?.data || (ins.error as any)?.data?.data;
    if (!fieldErrors || typeof fieldErrors !== 'object') break;
    const prunedCreate = { ...attemptCreateBody };
    let removedAny = false;
    Object.keys(fieldErrors).forEach((k) => {
      if (k === 'role' && createRoleFallbacks.length > 0) {
        prunedCreate.role = createRoleFallbacks.shift();
        removedAny = true;
      } else if (k && !['full_name', 'first_name', 'last_name', 'email', 'can_approve_leave'].includes(k) && k in prunedCreate) {
        delete prunedCreate[k];
        removedAny = true;
      }
    });
    if (!removedAny) break;
    attemptCreateBody = prunedCreate;
    ins = await safePbCreate<any>('employees', attemptCreateBody);
  }
  if (ins.error || !ins.data?.id) {
    return {
      employee: null,
      employeeId: null,
      created: false,
      updated: false,
      error: ins.error ? formatPocketBaseError(ins.error) : null,
    };
  }

  const createdEmployeeId = String(ins.data.id);
  if (validUserId) {
    await writePocketBaseUserRecord(
      (p) => pb.collection('users').update(validUserId, p),
      {
        employee_id: createdEmployeeId,
        is_employee: true,
        has_user_account: true,
        is_system_user: true,
      }
    ).catch(() => null);
  }

  invalidatePbCache('pb:list:employees');
  invalidatePbCache('pb:page:employees');
  invalidatePbCache('pb:list:users');
  invalidatePbCache('pb:page:users');

    return {
      employee: ins.data,
      employeeId: createdEmployeeId,
      created: true,
      updated: false,
      error: null,
    };
  });
}

/**
 * Unlinks a `users` reference from any matching `employees` record without deleting HR history.
 */
export async function unlinkEmployeeFromUser(criteria: {
  employeeId?: string | null;
  userId?: string | null;
  email?: string | null;
}): Promise<void> {
  try {
    const empRes = await safePbGetFullList<any>('employees', { pageSize: 200, skipCache: true });
    if (empRes.missingCollection || !Array.isArray(empRes.data)) return;

    const targetEmpId = String(criteria.employeeId || '').trim();
    const targetUserId = String(criteria.userId || '').trim();
    const cleanEmail = String(criteria.email || '').trim().toLowerCase();

    const matches = empRes.data.filter((e: any) => {
      if (!e?.id) return false;
      const eid = String(e.id || '').trim();
      const linkedUid = String(e.user_id || e.userId || '').trim();
      const empEmail = String(e.email || '').trim().toLowerCase();
      return Boolean(
        (targetEmpId && eid === targetEmpId) ||
          (targetUserId && (linkedUid === targetUserId || eid === targetUserId)) ||
          (cleanEmail && empEmail === cleanEmail)
      );
    });

    for (const matched of matches) {
      await safePbUpdateWithFieldPruning(String(matched.id), {
        user_id: null,
        has_user_account: false,
        is_system_user: false,
        status: 'Inactive',
        is_active: false,
      });
    }
    if (matches.length > 0) {
      invalidatePbCache('pb:list:employees');
      invalidatePbCache('pb:page:employees');
    }
  } catch {
    // non-fatal cleanup
  }
}

/**
 * Deletes all PocketBase `employees` records matching a deleted user by `employeeId`,
 * `user_id` / `userId` (or matching record `id`), or normalized `email`.
 * Returns a structured error if PocketBase rejects any delete (non-404).
 */
export async function deleteEmployeesForUser(criteria: {
  employeeId?: string | null;
  userId?: string | null;
  email?: string | null;
}): Promise<{
  success: boolean;
  deletedEmployeeIds: string[];
  linkedUserIds: string[];
  error?: string;
}> {
  const deletedEmployeeIds: string[] = [];
  const linkedUserIdSet = new Set<string>();
  const employeesListUrl = `${pocketbaseUrl}/api/collections/employees/records`;
  try {
    const targetEmpId = String(criteria.employeeId || '').trim();
    const targetUserId = String(criteria.userId || '').trim();
    const cleanEmail = String(criteria.email || '').trim().toLowerCase();

    const empRes = await safePbGetFullList<any>('employees', { pageSize: 200, skipCache: true });
    if (empRes.missingCollection) {
      return { success: true, deletedEmployeeIds, linkedUserIds: [] };
    }

    const idsToDelete = new Set<string>();
    if (Array.isArray(empRes.data)) {
      empRes.data.forEach((e: any) => {
        if (!e?.id) return;
        const eid = String(e.id).trim();
        const linkedUid = String(e.user_id || e.userId || '').trim();
        const empEmail = String(e.email || '').trim().toLowerCase();
        if (
          (targetEmpId && eid === targetEmpId) ||
          (targetUserId && (linkedUid === targetUserId || eid === targetUserId)) ||
          (cleanEmail && empEmail === cleanEmail)
        ) {
          idsToDelete.add(eid);
          if (linkedUid && isValidPocketBaseId(linkedUid)) {
            linkedUserIdSet.add(linkedUid);
          }
        }
      });
    }
    if (targetEmpId && isValidPocketBaseId(targetEmpId)) {
      idsToDelete.add(targetEmpId);
    }

    if (empRes.error && idsToDelete.size === 0) {
      const listStatus = Number(empRes.error?.status ?? empRes.error?.response?.code ?? 0);
      return {
        success: false,
        deletedEmployeeIds,
        linkedUserIds: Array.from(linkedUserIdSet),
        error: `${formatPocketBaseError(empRes.error, 'Failed to query matching employee records.')} (HTTP ${listStatus || 'ERR'})`,
      };
    }

    for (const empId of idsToDelete) {
      try {
        await pb.collection('employees').delete(empId);
        deletedEmployeeIds.push(empId);
      } catch (err: any) {
        const status = Number(err?.status ?? err?.response?.code ?? 0);
        if (isMissingCollectionError(err)) {
          deletedEmployeeIds.push(empId);
          continue;
        }
        if (status === 404) {
          const stillExists = await pb.collection('employees').getOne(empId).catch(() => null);
          if (!stillExists?.id) {
            deletedEmployeeIds.push(empId);
            continue;
          }
          return {
            success: false,
            deletedEmployeeIds,
            linkedUserIds: Array.from(linkedUserIdSet),
            error: 'Employee record deletion was rejected (HTTP 404: record still exists; check employee delete permissions).',
          };
        }
        return {
          success: false,
          deletedEmployeeIds,
          linkedUserIds: Array.from(linkedUserIdSet),
          error: `${formatPocketBaseError(err, 'Employee record deletion was rejected.')} (HTTP ${status || 'ERR'})`,
        };
      }
    }

    if (idsToDelete.size > 0) {
      invalidatePbCache('pb:list:employees');
      invalidatePbCache('pb:page:employees');
    }
    return {
      success: true,
      deletedEmployeeIds,
      linkedUserIds: Array.from(linkedUserIdSet),
    };
  } catch (err: any) {
    if (isMissingCollectionError(err)) {
      return { success: true, deletedEmployeeIds, linkedUserIds: Array.from(linkedUserIdSet) };
    }
    const status = Number(err?.status ?? err?.response?.code ?? 0);
    return {
      success: false,
      deletedEmployeeIds,
      linkedUserIds: Array.from(linkedUserIdSet),
      error: `${formatPocketBaseError(err, 'Failed to delete matching employee record.')} (HTTP ${status || 'ERR'})`,
    };
  }
}

/**
 * Idempotently links an `employees` record to an existing `users` account (matching by
 * `user_id`, `employee_id`, or normalized email) or provisions a new PocketBase `users`
 * account when `has_user_account` is explicitly requested from the HR directory.
 */
export async function ensureUserForEmployee(
  employeeRecord: Record<string, any>,
  options?: {
    roleId?: string;
    role?: string;
    roleTitle?: string;
    branchId?: string;
    branchName?: string;
    password?: string;
    mustChangePassword?: boolean;
    isEmployee?: boolean;
  }
): Promise<{
  success: boolean;
  user: Record<string, any> | null;
  userId: string | null;
  created: boolean;
  linkedExisting: boolean;
  error?: string;
}> {
  const employeeId = String(employeeRecord?.id || '').trim();
  const cleanEmail = String(employeeRecord?.email || '').trim().toLowerCase();
  if (!cleanEmail) {
    return {
      success: false,
      user: null,
      userId: null,
      created: false,
      linkedExisting: false,
      error: 'An email address is required to link or create a system user account.',
    };
  }

  const safeFullName = resolveSafeFullName({
    full_name: employeeRecord?.full_name,
    name: employeeRecord?.name,
    first_name: employeeRecord?.first_name,
    last_name: employeeRecord?.last_name,
    email: cleanEmail,
  });

  const existingUsers = await fetchFreshPbUsers();
  const matchedUser = findMatchingUser(existingUsers, {
    userId: employeeRecord?.user_id || employeeRecord?.userId,
    employeeId,
    email: cleanEmail,
  });

  const validEmployeeId = isValidPocketBaseId(employeeId) ? employeeId : null;
  const branchMeta = resolveCanonicalBranchFallback(
    options?.branchId || employeeRecord?.branch_id || employeeRecord?.branchId,
    options?.branchName ||
      employeeRecord?.branch_name ||
      employeeRecord?.branchName ||
      employeeRecord?.branch ||
      employeeRecord?.department
  );
  const optRole = sanitizeRoleInputValue(options?.role);
  const optRoleId = sanitizeRoleInputValue(options?.roleId);
  const optTitle = sanitizeRoleInputValue(options?.roleTitle);
  const empRole = sanitizeRoleInputValue(employeeRecord?.role);
  const empRoleId = sanitizeRoleInputValue(employeeRecord?.role_id || employeeRecord?.roleId);
  const empTitle = sanitizeRoleInputValue(employeeRecord?.role_title || employeeRecord?.job_title);
  const hasExplicitOptionRole = Boolean(optRole || optRoleId || optTitle);
  const hasExplicitEmpRole = Boolean(empRole || empRoleId || empTitle);

  const matchedUserRole = sanitizeRoleInputValue(matchedUser?.role);
  const matchedUserRoleId = sanitizeRoleInputValue(matchedUser?.role_id || matchedUser?.roleId);
  const matchedUserTitle = sanitizeRoleInputValue(
    matchedUser?.role_title || matchedUser?.roleTitle || matchedUser?.job_title || matchedUser?.jobTitle
  );
  const matchedUserHasExplicitRole = Boolean(
    matchedUserRoleId ||
      matchedUserTitle ||
      (matchedUserRole && !['lawyer'].includes(matchedUserRole.toLowerCase()))
  );
  const empUpdatedMs = Date.parse(String(employeeRecord?.updated || employeeRecord?.updated_at || '')) || 0;
  const userUpdatedMs = Date.parse(String(matchedUser?.updated || matchedUser?.updated_at || '')) || 0;
  const preferMatchedUserRole = Boolean(
    !hasExplicitOptionRole &&
      matchedUser?.id &&
      matchedUserHasExplicitRole &&
      (!hasExplicitEmpRole || (userUpdatedMs > 0 && userUpdatedMs > empUpdatedMs + 2000))
  );

  const roleMeta = preferMatchedUserRole
    ? resolveCanonicalRoleFallback(
        matchedUserRole || empRole,
        matchedUserRoleId || empRoleId,
        cleanEmail,
        matchedUserTitle || empTitle
      )
    : resolveCanonicalRoleFallback(
        optRole || empRole || matchedUserRole,
        optRoleId || empRoleId || matchedUserRoleId,
        cleanEmail,
        optTitle || empTitle || matchedUserTitle
      );
  const effectiveIsEmployee = options?.isEmployee !== false;

  if (matchedUser?.id) {
    const explicitSubmittedTitle = preferMatchedUserRole
      ? (matchedUserTitle || empTitle || roleMeta.roleTitle)
      : (optTitle || empTitle || matchedUserTitle || roleMeta.roleTitle);
    const resolvedRoleTitle = resolveRoleDisplayTitle(
      roleMeta.role,
      explicitSubmittedTitle || roleMeta.roleTitle,
      roleMeta.roleId,
      roleMeta.roleTitle
    );
    const updatePayload: Record<string, any> = {
      name: safeFullName,
      full_name: safeFullName,
      is_employee: effectiveIsEmployee,
      has_user_account: true,
      is_system_user: true,
    };
    if (employeeRecord?.phone_number !== undefined || employeeRecord?.phone !== undefined) {
      updatePayload.phone = String(employeeRecord.phone_number ?? employeeRecord.phone ?? '').trim();
    }
    const explicitEmpDob = extractExplicitDobUpdate(employeeRecord);
    if (explicitEmpDob.present) {
      Object.assign(updatePayload, buildDobPersistencePayload(explicitEmpDob.value, matchedUser));
    }
    const wasAlreadySystemUser = Boolean(
      employeeRecord?.has_user_account || employeeRecord?.is_system_user
    );
    if (employeeRecord?.status !== undefined && String(employeeRecord.status).trim() !== '') {
      updatePayload.is_suspended = wasAlreadySystemUser
        ? String(employeeRecord.status).trim().toLowerCase() === 'inactive'
        : false;
    } else if (!wasAlreadySystemUser) {
      updatePayload.is_suspended = false;
    }
    if (validEmployeeId) {
      updatePayload.employee_id = validEmployeeId;
    }
    if (hasExplicitOptionRole || hasExplicitEmpRole || matchedUserHasExplicitRole) {
      updatePayload.role = roleMeta.role;
      updatePayload.role_id = roleMeta.roleId;
      updatePayload.role_title = resolvedRoleTitle;
      updatePayload.is_super_admin = roleMeta.isSuperAdmin;
      updatePayload.is_branch_admin = roleMeta.isBranchAdmin;
    }
    if (options?.branchId || options?.branchName) {
      updatePayload.branch_id = branchMeta.id;
      updatePayload.branch_name = branchMeta.name;
    }
    if (employeeRecord?.is_level1_approver !== undefined || employeeRecord?.isLevel1Approver !== undefined) {
      updatePayload.is_level1_approver = Boolean(employeeRecord.is_level1_approver ?? employeeRecord.isLevel1Approver);
    }
    if (employeeRecord?.is_level2_approver !== undefined || employeeRecord?.isLevel2Approver !== undefined) {
      updatePayload.is_level2_approver = Boolean(employeeRecord.is_level2_approver ?? employeeRecord.isLevel2Approver);
    }
    if (employeeRecord?.is_final_approver !== undefined || employeeRecord?.isFinalApprover !== undefined) {
      updatePayload.is_final_approver = Boolean(employeeRecord.is_final_approver ?? employeeRecord.isFinalApprover);
    }
    if (employeeRecord?.can_approve_leave !== undefined || employeeRecord?.canApproveLeave !== undefined) {
      updatePayload.can_approve_leave = Boolean(employeeRecord.can_approve_leave ?? employeeRecord.canApproveLeave);
    } else if (
      updatePayload.is_level1_approver !== undefined ||
      updatePayload.is_level2_approver !== undefined ||
      updatePayload.is_final_approver !== undefined
    ) {
      updatePayload.can_approve_leave = Boolean(
        updatePayload.is_level1_approver ||
          updatePayload.is_level2_approver ||
          updatePayload.is_final_approver
      );
    }

    const explicitPassword = String(options?.password || '').trim();
    const hasExplicitPassword = explicitPassword.length >= 8;
    if (hasExplicitPassword) {
      updatePayload.password = explicitPassword;
      updatePayload.passwordConfirm = explicitPassword;
    }

    // When setting/resetting a password on an existing user account, prefer the authenticated
    // server route first because client-side auth updates require oldPassword.
    if (hasExplicitPassword && typeof window !== 'undefined') {
      try {
        const token = pb.authStore.token || '';
        const serverRes = await fetch(`/api/users/${encodeURIComponent(String(matchedUser.id))}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({
            ...updatePayload,
            email: cleanEmail,
          }),
        });
        const json = await serverRes.json().catch(() => null);
        if (serverRes.ok && json?.success && json?.profileUpdated) {
          const updatedViaServer = json.user || { ...matchedUser, ...updatePayload };
          if (validEmployeeId) {
            const finalRole = sanitizeRoleInputValue(updatedViaServer.role) || roleMeta.role;
            const finalRoleId = sanitizeRoleInputValue(updatedViaServer.role_id) || roleMeta.roleId;
            const syncedTitle = resolveRoleDisplayTitle(
              finalRole,
              sanitizeRoleInputValue(updatedViaServer.role_title) || resolvedRoleTitle,
              finalRoleId,
              roleMeta.roleTitle
            );
            await safePbUpdateWithFieldPruning(validEmployeeId, {
              user_id: String(matchedUser.id),
              is_employee: effectiveIsEmployee,
              has_user_account: true,
              is_system_user: true,
              status: updatePayload.is_suspended ? 'Inactive' : 'Active',
              is_active: !updatePayload.is_suspended,
              role: finalRole,
              role_id: finalRoleId,
              role_title: syncedTitle,
            });
          }
          invalidatePbCache('pb:list:users');
          invalidatePbCache('pb:page:users');
          invalidatePbCache('pb:list:employees');
          invalidatePbCache('pb:page:employees');
          return {
            success: true,
            user: updatedViaServer,
            userId: String(matchedUser.id),
            created: false,
            linkedExisting: true,
          };
        }
      } catch {
        // fall through to direct write attempt
      }
    }

    try {
      const updatedUser = await writePocketBaseUserRecord(
        (p) => pb.collection('users').update(String(matchedUser.id), p),
        updatePayload
      );
      if (validEmployeeId) {
        const finalRole = sanitizeRoleInputValue(updatedUser.role) || roleMeta.role;
        const finalRoleId = sanitizeRoleInputValue(updatedUser.role_id) || roleMeta.roleId;
        const syncedTitle = resolveRoleDisplayTitle(
          finalRole,
          sanitizeRoleInputValue(updatedUser.role_title) || resolvedRoleTitle,
          finalRoleId,
          roleMeta.roleTitle
        );
        await safePbUpdateWithFieldPruning(validEmployeeId, {
          user_id: String(updatedUser.id),
          is_employee: effectiveIsEmployee,
          has_user_account: true,
          is_system_user: true,
          status: updatePayload.is_suspended ? 'Inactive' : 'Active',
          is_active: !updatePayload.is_suspended,
          role: finalRole,
          role_id: finalRoleId,
          role_title: syncedTitle,
        });
      }
      invalidatePbCache('pb:list:users');
      invalidatePbCache('pb:page:users');
      invalidatePbCache('pb:list:employees');
      invalidatePbCache('pb:page:employees');
      return {
        success: true,
        user: updatedUser,
        userId: String(updatedUser.id),
        created: false,
        linkedExisting: true,
      };
    } catch (err: any) {
      // Fallback to authenticated server route when no password was already attempted above
      let serverUpdatedUser: any = null;
      let serverPasswordSynced = !hasExplicitPassword;
      if (!hasExplicitPassword && typeof window !== 'undefined') {
        try {
          const token = pb.authStore.token || '';
          const serverRes = await fetch(`/api/users/${encodeURIComponent(String(matchedUser.id))}`, {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({
              ...updatePayload,
              email: cleanEmail,
            }),
          });
          if (serverRes.ok) {
            const json = await serverRes.json().catch(() => null);
            if (json?.success) {
              serverUpdatedUser = json.user || { ...matchedUser, ...updatePayload };
              if (json?.profileUpdated) serverPasswordSynced = true;
            }
          }
        } catch {
          // ignore server fallback network error; fall through to employee link
        }
      }

      if (validEmployeeId) {
        const finalRole = sanitizeRoleInputValue(serverUpdatedUser?.role) || roleMeta.role;
        const finalRoleId = sanitizeRoleInputValue(serverUpdatedUser?.role_id) || roleMeta.roleId;
        const syncedTitle = resolveRoleDisplayTitle(
          finalRole,
          sanitizeRoleInputValue(serverUpdatedUser?.role_title) || resolvedRoleTitle,
          finalRoleId,
          roleMeta.roleTitle
        );
        await safePbUpdateWithFieldPruning(validEmployeeId, {
          user_id: String(matchedUser.id),
          is_employee: effectiveIsEmployee,
          has_user_account: true,
          is_system_user: true,
          status: updatePayload.is_suspended ? 'Inactive' : 'Active',
          is_active: !updatePayload.is_suspended,
          role: finalRole,
          role_id: finalRoleId,
          role_title: syncedTitle,
        });
      }
      invalidatePbCache('pb:list:users');
      invalidatePbCache('pb:page:users');
      invalidatePbCache('pb:list:employees');
      invalidatePbCache('pb:page:employees');
      if (serverUpdatedUser && serverPasswordSynced) {
        return {
          success: true,
          user: serverUpdatedUser,
          userId: String(matchedUser.id),
          created: false,
          linkedExisting: true,
        };
      }
      return {
        success: false,
        user: matchedUser,
        userId: String(matchedUser.id),
        created: false,
        linkedExisting: true,
        error: formatPocketBaseError(err, 'Failed to update linked user account.'),
      };
    }
  }

  const cleanPass = String(options?.password || 'MK@Law2026').trim();
  if (cleanPass.length < 8) {
    return {
      success: false,
      user: null,
      userId: null,
      created: false,
      linkedExisting: false,
      error: 'Initial password must be at least 8 characters to create a user account.',
    };
  }

  try {
    const canonicalCreatedTitle = resolveRoleDisplayTitle(
      roleMeta.role,
      optTitle || empTitle || roleMeta.roleTitle,
      roleMeta.roleId,
      roleMeta.roleTitle
    );
    const createPayload: Record<string, any> = {
      email: cleanEmail,
      emailVisibility: true,
      password: cleanPass,
      passwordConfirm: cleanPass,
      name: safeFullName,
      full_name: safeFullName,
      role: roleMeta.role,
      role_id: roleMeta.roleId,
      role_title: canonicalCreatedTitle,
      branch_name: branchMeta.name,
      branch_id: branchMeta.id,
      is_super_admin: roleMeta.isSuperAdmin,
      is_branch_admin: roleMeta.isBranchAdmin,
      can_import_mortgages: roleMeta.isSuperAdmin,
      must_change_password: options?.mustChangePassword !== false,
      is_suspended: false,
      is_employee: effectiveIsEmployee,
      has_user_account: true,
      is_system_user: true,
      ...(employeeRecord?.is_level1_approver !== undefined || employeeRecord?.isLevel1Approver !== undefined
        ? { is_level1_approver: Boolean(employeeRecord.is_level1_approver ?? employeeRecord.isLevel1Approver) }
        : {}),
      ...(employeeRecord?.is_level2_approver !== undefined || employeeRecord?.isLevel2Approver !== undefined
        ? { is_level2_approver: Boolean(employeeRecord.is_level2_approver ?? employeeRecord.isLevel2Approver) }
        : {}),
      ...(employeeRecord?.is_final_approver !== undefined || employeeRecord?.isFinalApprover !== undefined
        ? { is_final_approver: Boolean(employeeRecord.is_final_approver ?? employeeRecord.isFinalApprover) }
        : {}),
      ...(employeeRecord?.can_approve_leave !== undefined || employeeRecord?.canApproveLeave !== undefined
        ? { can_approve_leave: Boolean(employeeRecord.can_approve_leave ?? employeeRecord.canApproveLeave) }
        : employeeRecord?.is_level1_approver !== undefined ||
          employeeRecord?.isLevel1Approver !== undefined ||
          employeeRecord?.is_level2_approver !== undefined ||
          employeeRecord?.isLevel2Approver !== undefined ||
          employeeRecord?.is_final_approver !== undefined ||
          employeeRecord?.isFinalApprover !== undefined
        ? {
            can_approve_leave: Boolean(
              employeeRecord.is_level1_approver ||
                employeeRecord.isLevel1Approver ||
                employeeRecord.is_level2_approver ||
                employeeRecord.isLevel2Approver ||
                employeeRecord.is_final_approver ||
                employeeRecord.isFinalApprover
            ),
          }
        : {}),
      ...(validEmployeeId ? { employee_id: validEmployeeId } : {}),
    };

    const createdUser = await writePocketBaseUserRecord(
      (p) => pb.collection('users').create(p),
      createPayload
    );
    if (validEmployeeId && createdUser?.id) {
      await safePbUpdateWithFieldPruning(validEmployeeId, {
        user_id: String(createdUser.id),
        is_employee: effectiveIsEmployee,
        has_user_account: true,
        is_system_user: true,
        status: 'Active',
        is_active: true,
        role: sanitizeRoleInputValue(createdUser.role) || roleMeta.role,
        role_id: sanitizeRoleInputValue(createdUser.role_id) || roleMeta.roleId,
        role_title: sanitizeRoleInputValue(createdUser.role_title) || canonicalCreatedTitle,
      });
    }

    invalidatePbCache('pb:list:users');
    invalidatePbCache('pb:page:users');
    invalidatePbCache('pb:list:employees');
    invalidatePbCache('pb:page:employees');

    return {
      success: true,
      user: createdUser,
      userId: String(createdUser.id),
      created: true,
      linkedExisting: false,
    };
  } catch (err: any) {
    if (isMissingCollectionError(err)) {
      return {
        success: false,
        user: null,
        userId: null,
        created: false,
        linkedExisting: false,
        error: 'User accounts service is temporarily unavailable.',
      };
    }
    return {
      success: false,
      user: null,
      userId: null,
      created: false,
      linkedExisting: false,
      error: formatPocketBaseError(err, 'Failed to create linked user account.'),
    };
  }
}
