import {
  BranchStaffMember,
  User,
  isPlaceholderRoleValue,
  resolveCanonicalRoleMeta,
  resolveRoleDisplayTitle,
  sanitizeRoleInputValue,
} from '../types';
import {
  pb,
  cachedPbRequest,
  invalidatePbCache,
  safePbGetFullList,
  isValidPocketBaseId,
  formatPocketBaseError,
} from './pocketbase';
import {
  isPlaceholderFirmStaffRecord,
  reconcileUserEmployeeLinks,
  resolveSafeFullName,
  splitFullNameSafe,
} from './staffEmployeeLink';
import {
  extractDobFromRecord,
  extractExplicitDobUpdate,
  normalizeDobIsoValue,
} from '../utils/dob';

export const UNIFIED_DIRECTORY_CACHE_KEY = 'pb:unified:directory';
export const LOCAL_HR_OVERRIDES_STORAGE_KEY = 'mk_hr_employee_overrides_v1';
export const UNIFIED_DIRECTORY_SNAPSHOT_KEY = 'mk_unified_staff_directory_v1';
export const DELETED_USERS_STORAGE_KEY = 'mk_deleted_users_v1';
const UNIFIED_DIRECTORY_MEMORY_TTL_MS = 60000;
const UNIFIED_DIRECTORY_SNAPSHOT_MAX_AGE_MS = 10 * 60 * 1000;

let memoryUnifiedDirectorySnapshot: { items: UnifiedStaffMember[]; savedAt: number; userScope: string } | null = null;
let lastUnifiedFetchWasAuthoritative = false;

function getCurrentDirectoryUserScope(): string {
  const rec = pb.authStore.record as any;
  const uid = String(rec?.id || '').trim();
  const email = String(rec?.email || '').trim().toLowerCase();
  return uid || email || 'anon';
}

export interface DeletedUserMarker {
  id?: string;
  email?: string;
}

export function readDeletedUsersLocally(): DeletedUserMarker[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(DELETED_USERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function recordDeletedUserLocally(match: {
  id?: string | null;
  userId?: string | null;
  employeeId?: string | null;
  email?: string | null;
}): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const cleanEmail = String(match.email || '').trim().toLowerCase();
    const ids = [match.id, match.userId, match.employeeId]
      .map((v) => String(v || '').trim())
      .filter((v) => v && v !== 'user-admin');
    if (cleanEmail === 'infosightug@gmail.com') return;
    if (!cleanEmail && ids.length === 0) return;

    const current = readDeletedUsersLocally();
    const next = [...current];
    if (cleanEmail && !next.some((d) => String(d?.email || '').trim().toLowerCase() === cleanEmail)) {
      next.push({ email: cleanEmail, ...(ids[0] ? { id: ids[0] } : {}) });
    }
    ids.forEach((id) => {
      if (!next.some((d) => String(d?.id || '').trim() === id)) {
        next.push({ id, ...(cleanEmail ? { email: cleanEmail } : {}) });
      }
    });
    window.localStorage.setItem(DELETED_USERS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
}

export function clearDeletedUserLocally(match: {
  id?: string | null;
  userId?: string | null;
  email?: string | null;
}): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const cleanEmail = String(match.email || '').trim().toLowerCase();
    const ids = new Set(
      [match.id, match.userId].map((v) => String(v || '').trim()).filter(Boolean)
    );
    if (!cleanEmail && ids.size === 0) return;
    const current = readDeletedUsersLocally();
    const next = current.filter((d) => {
      const dEmail = String(d?.email || '').trim().toLowerCase();
      const dId = String(d?.id || '').trim();
      if (cleanEmail && dEmail === cleanEmail) return false;
      if (dId && ids.has(dId)) return false;
      return true;
    });
    if (next.length !== current.length) {
      window.localStorage.setItem(DELETED_USERS_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // ignore storage errors
  }
}

export function isDeletedUserMatch(
  candidate: Record<string, any> | null | undefined,
  deletedEmailSet: Set<string>,
  deletedIdSet: Set<string>
): boolean {
  if (!candidate || typeof candidate !== 'object') return false;
  const em = String(candidate.email || '').trim().toLowerCase();
  if (em === 'infosightug@gmail.com') return false;
  if (em && deletedEmailSet.has(em)) return true;
  const ids = [
    candidate.id,
    candidate.userId,
    candidate.user_id,
    candidate.employeeId,
    candidate.employee_id,
  ]
    .map((v) => String(v || '').trim())
    .filter(Boolean);
  if (ids.includes('user-admin')) return false;
  return ids.some((id) => deletedIdSet.has(id));
}

export interface UnifiedStaffMember {
  key: string;
  id: string;
  employeeId: string | null;
  userId: string | null;
  fullName: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  dateOfBirth: string | null;
  advocateRollNo: string;
  avatarUrl?: string;
  role: User['role'];
  roleId: string;
  roleTitle: string;
  jobTitle: string;
  branchId: string;
  branchName: string;
  branch?: string;
  department: string;
  status: string;
  isActive?: boolean;
  isEmployee: boolean;
  hasUserAccount: boolean;
  isSystemUser: boolean;
  isSuperAdmin: boolean;
  isBranchAdmin: boolean;
  isLevel1Approver: boolean;
  isLevel2Approver: boolean;
  isFinalApprover: boolean;
  canApproveLeave?: boolean;
  canImportMortgages: boolean;
  mustChangePassword: boolean;
  isSuspended: boolean;
  suspendedReason?: string;
  createdAt: string | null;
  source: 'linked' | 'employee_only' | 'user_only';
}

export function normalizeDobIso(raw: unknown): string | null {
  return normalizeDobIsoValue(raw);
}

import {
  resolveCanonicalBranchId,
  resolveCanonicalBranchMeta,
  isFirmBranchName as isFirmOfficeBranchName,
  isOfficeBranchStationName,
  resolveFirmDepartment,
} from './branchRegistry';

export { resolveCanonicalBranchId, resolveCanonicalBranchMeta, isFirmOfficeBranchName };

export function readLocalHrOverrides(): Record<string, any> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(LOCAL_HR_OVERRIDES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function writeLocalHrOverride(key: string, patch: Record<string, any>): void {
  if (typeof window === 'undefined' || !key) return;
  try {
    const existing = readLocalHrOverrides();
    const normKey = key.trim().toLowerCase();
    existing[normKey] = {
      ...(existing[normKey] || {}),
      ...patch,
      updated_at: new Date().toISOString(),
    };
    window.localStorage.setItem(LOCAL_HR_OVERRIDES_STORAGE_KEY, JSON.stringify(existing));
  } catch {
    // ignore storage quota errors
  }
}

export function readCachedUnifiedDirectory(maxAgeMs: number = UNIFIED_DIRECTORY_SNAPSHOT_MAX_AGE_MS): UnifiedStaffMember[] | null {
  const activeScope = getCurrentDirectoryUserScope();
  const localDeleted = readDeletedUsersLocally();
  const deletedEmailSet = new Set(
    localDeleted.map((d) => String(d?.email || '').trim().toLowerCase()).filter(Boolean)
  );
  const deletedIdSet = new Set(
    localDeleted.map((d) => String(d?.id || '').trim()).filter(Boolean)
  );
  const isAllowed = (item: UnifiedStaffMember) =>
    !isPlaceholderFirmStaffRecord(item) && !isDeletedUserMatch(item, deletedEmailSet, deletedIdSet);

  if (
    memoryUnifiedDirectorySnapshot &&
    memoryUnifiedDirectorySnapshot.userScope === activeScope &&
    Date.now() - memoryUnifiedDirectorySnapshot.savedAt <= maxAgeMs
  ) {
    return memoryUnifiedDirectorySnapshot.items.filter(isAllowed);
  }
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(UNIFIED_DIRECTORY_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.items)) return null;
    if (parsed.userScope && parsed.userScope !== activeScope) return null;
    if (typeof parsed.savedAt === 'number' && Date.now() - parsed.savedAt > maxAgeMs) {
      return null;
    }
    const filteredItems = (parsed.items as UnifiedStaffMember[]).filter(isAllowed);
    memoryUnifiedDirectorySnapshot = {
      items: filteredItems,
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now(),
      userScope: activeScope,
    };
    return memoryUnifiedDirectorySnapshot.items;
  } catch {
    return null;
  }
}

export function writeCachedUnifiedDirectory(items: UnifiedStaffMember[]): void {
  const payload = { items, savedAt: Date.now(), userScope: getCurrentDirectoryUserScope() };
  memoryUnifiedDirectorySnapshot = payload;
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(UNIFIED_DIRECTORY_SNAPSHOT_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage quota errors
  }
}

export function patchCachedUnifiedDirectoryEntry(
  match: {
    id?: string | null;
    employeeId?: string | null;
    userId?: string | null;
    email?: string | null;
  },
  patch: Partial<UnifiedStaffMember>
): UnifiedStaffMember[] | null {
  const current = readCachedUnifiedDirectory();
  if (!current || current.length === 0) return null;

  const targetId = String(match.id || '').trim();
  const targetEmpId = String(match.employeeId || '').trim();
  const targetUserId = String(match.userId || '').trim();
  const targetEmail = String(match.email || '').trim().toLowerCase();

  let updatedAny = false;
  const next = current.map((item) => {
    const isMatch = Boolean(
      (targetEmpId && (item.employeeId === targetEmpId || item.id === targetEmpId)) ||
        (targetUserId && (item.userId === targetUserId || item.id === targetUserId)) ||
        (targetId && (item.id === targetId || item.employeeId === targetId || item.userId === targetId)) ||
        (targetEmail && item.email && item.email.toLowerCase() === targetEmail)
    );
    if (!isMatch) return item;
    updatedAny = true;
    return {
      ...item,
      ...patch,
    };
  });

  if (updatedAny) {
    writeCachedUnifiedDirectory(next);
  }
  return next;
}

export function upsertCachedUnifiedDirectoryEntry(
  member: UnifiedStaffMember
): UnifiedStaffMember[] {
  const current = readCachedUnifiedDirectory() || [];
  const targetId = String(member.id || '').trim();
  const targetEmpId = String(member.employeeId || '').trim();
  const targetUserId = String(member.userId || '').trim();
  const targetEmail = String(member.email || '').trim().toLowerCase();

  let matched = false;
  const next = current.map((item) => {
    const isMatch = Boolean(
      (targetEmpId && (item.employeeId === targetEmpId || item.id === targetEmpId)) ||
        (targetUserId && (item.userId === targetUserId || item.id === targetUserId)) ||
        (targetId && (item.id === targetId || item.employeeId === targetId || item.userId === targetId)) ||
        (targetEmail && item.email && item.email.toLowerCase() === targetEmail)
    );
    if (!isMatch) return item;
    matched = true;
    return {
      ...item,
      ...member,
    };
  });

  if (!matched && !isPlaceholderFirmStaffRecord(member)) {
    next.push(member);
  }

  next.sort((a, b) => (a.fullName || a.email).localeCompare(b.fullName || b.email));
  writeCachedUnifiedDirectory(next);
  return next;
}

export function removeLocalHrOverride(match: {
  id?: string | null;
  employeeId?: string | null;
  userId?: string | null;
  email?: string | null;
}): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const existing = readLocalHrOverrides();
    const targetId = String(match.id || '').trim().toLowerCase();
    const targetEmpId = String(match.employeeId || '').trim().toLowerCase();
    const targetUserId = String(match.userId || '').trim().toLowerCase();
    const targetEmail = String(match.email || '').trim().toLowerCase();
    if (!targetId && !targetEmpId && !targetUserId && !targetEmail) return;

    let changed = false;
    Object.keys(existing).forEach((rawKey) => {
      const ov = existing[rawKey];
      const keyLower = rawKey.trim().toLowerCase();
      const ovEmail = String(ov?.email || '').trim().toLowerCase();
      const ovUid = String(ov?.user_id || ov?.userId || '').trim().toLowerCase();
      const ovEmpId = String(ov?.employee_id || ov?.employeeId || '').trim().toLowerCase();
      const ovId = String(ov?.id || '').trim().toLowerCase();
      const isMatch = Boolean(
        (targetEmail && (keyLower === targetEmail || ovEmail === targetEmail)) ||
          (targetUserId && (keyLower === targetUserId || ovUid === targetUserId || ovId === targetUserId)) ||
          (targetEmpId && (keyLower === targetEmpId || ovEmpId === targetEmpId || ovId === targetEmpId)) ||
          (targetId && (keyLower === targetId || ovId === targetId || ovUid === targetId || ovEmpId === targetId))
      );
      if (isMatch) {
        delete existing[rawKey];
        changed = true;
      }
    });

    if (changed) {
      window.localStorage.setItem(LOCAL_HR_OVERRIDES_STORAGE_KEY, JSON.stringify(existing));
    }
  } catch {
    // ignore storage errors
  }
}

export function pruneStaleUserLocalOverrides(
  liveUsers: Array<{
    id?: string | null;
    employeeId?: string | null;
    employee_id?: string | null;
    email?: string | null;
  }>,
  options?: { allowSingleUserPrune?: boolean }
): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  if (!Array.isArray(liveUsers) || (!options?.allowSingleUserPrune && liveUsers.length <= 1)) {
    return;
  }
  try {
    const existing = readLocalHrOverrides();
    const liveEmails = new Set(
      (liveUsers || []).map((u) => String(u?.email || '').trim().toLowerCase()).filter(Boolean)
    );
    const liveUserIds = new Set(
      (liveUsers || []).map((u) => String(u?.id || '').trim()).filter(Boolean)
    );
    const liveEmpIds = new Set(
      (liveUsers || [])
        .map((u) => String(u?.employeeId || u?.employee_id || '').trim())
        .filter(Boolean)
    );

    let changed = false;
    Object.keys(existing).forEach((rawKey) => {
      const ov = existing[rawKey];
      if (!ov || typeof ov !== 'object') return;
      const claimsUserAccount = Boolean(
        ov.has_user_account ||
          ov.hasUserAccount ||
          ov.is_system_user ||
          ov.isSystemUser ||
          isValidPocketBaseId(ov.user_id || ov.userId)
      );
      if (!claimsUserAccount) return;

      const keyLower = rawKey.trim().toLowerCase();
      const ovEmail = String(ov.email || (keyLower.includes('@') ? keyLower : '')).trim().toLowerCase();
      const ovUid = String(ov.user_id || ov.userId || '').trim();
      const ovEmpId = String(ov.employee_id || ov.employeeId || '').trim();
      const ovId = String(ov.id || '').trim();

      const matchesLive = Boolean(
        (ovEmail && liveEmails.has(ovEmail)) ||
          (ovUid && liveUserIds.has(ovUid)) ||
          (ovId && liveUserIds.has(ovId)) ||
          (ovEmpId && liveEmpIds.has(ovEmpId))
      );
      if (matchesLive) return;

      const hasEmployeeRecordRef = Boolean(
        ovEmpId ||
          (!keyLower.includes('@') && isValidPocketBaseId(rawKey) && !ovUid) ||
          ov.first_name ||
          ov.last_name ||
          extractDobFromRecord(ov)
      );
      if (hasEmployeeRecordRef && (!ovUid || keyLower !== ovUid.toLowerCase())) {
        existing[rawKey] = {
          ...ov,
          user_id: null,
          userId: null,
          has_user_account: false,
          hasUserAccount: false,
          is_system_user: false,
          isSystemUser: false,
        };
      } else {
        delete existing[rawKey];
      }
      changed = true;
    });

    if (changed) {
      window.localStorage.setItem(LOCAL_HR_OVERRIDES_STORAGE_KEY, JSON.stringify(existing));
    }
  } catch {
    // ignore storage errors
  }
}

export function removeCachedUnifiedDirectoryEntry(match: {
  id?: string | null;
  employeeId?: string | null;
  userId?: string | null;
  email?: string | null;
}): UnifiedStaffMember[] | null {
  const current = readCachedUnifiedDirectory();
  if (!current || current.length === 0) return null;

  const targetId = String(match.id || '').trim();
  const targetEmpId = String(match.employeeId || '').trim();
  const targetUserId = String(match.userId || '').trim();
  const targetEmail = String(match.email || '').trim().toLowerCase();
  if (!targetId && !targetEmpId && !targetUserId && !targetEmail) return current;

  const next = current.filter((item) => {
    const isMatch = Boolean(
      (targetEmpId && (item.employeeId === targetEmpId || item.id === targetEmpId)) ||
        (targetUserId && (item.userId === targetUserId || item.id === targetUserId)) ||
        (targetId && (item.id === targetId || item.employeeId === targetId || item.userId === targetId)) ||
        (targetEmail && item.email && item.email.toLowerCase() === targetEmail)
    );
    return !isMatch;
  });

  if (next.length !== current.length) {
    writeCachedUnifiedDirectory(next);
  }
  return next;
}

export function invalidateUnifiedDirectoryCache(): void {
  memoryUnifiedDirectorySnapshot = null;
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.removeItem(UNIFIED_DIRECTORY_SNAPSHOT_KEY);
    } catch {
      // ignore
    }
  }
  invalidatePbCache(UNIFIED_DIRECTORY_CACHE_KEY);
  invalidatePbCache('pb:list:users');
  invalidatePbCache('pb:page:users');
  invalidatePbCache('pb:list:employees');
  invalidatePbCache('pb:page:employees');
}

interface StaffCluster {
  clusterKey: string;
  userRow: Record<string, any> | null;
  empRow: Record<string, any> | null;
  overrideRow: Record<string, any> | null;
  fallbackRow: Record<string, any> | null;
}

function isPlaceholderName(name?: string | null, email?: string | null): boolean {
  const clean = String(name || '').trim().toLowerCase();
  if (!clean) return true;
  if (clean === 'staff member' || clean === 'firm staff' || clean === 'advocate' || clean === 'user') {
    return true;
  }
  const emailPrefix = String(email || '').trim().toLowerCase().split('@')[0];
  return Boolean(emailPrefix && clean === emailPrefix);
}

/**
 * Deduplicates and merges raw `users`, `employees`, optional `fallbackUsers`, and local HR overrides
 * into a single canonical list of `UnifiedStaffMember` records—matching by `user_id`, `employee_id`,
 * and normalized `email` so nobody ever produces duplicate rows across HR, Roles, Birthdays, or Case Entry.
 */
export function mergeUnifiedStaffRecords(
  usersRows: Record<string, any>[],
  employeesRows: Record<string, any>[],
  options?: {
    localOverrides?: Record<string, any>;
    fallbackUsers?: Record<string, any>[];
    authoritativeUsers?: boolean;
  }
): UnifiedStaffMember[] {
  const authoritativeUsers = Boolean(options?.authoritativeUsers);
  const clusters: StaffCluster[] = [];
  const byEmail = new Map<string, StaffCluster>();
  const byUserId = new Map<string, StaffCluster>();
  const byEmpId = new Map<string, StaffCluster>();
  let seq = 0;

  const indexCluster = (
    c: StaffCluster,
    email: string,
    uid: string,
    empId: string
  ) => {
    if (email) byEmail.set(email, c);
    if (uid && isValidPocketBaseId(uid)) byUserId.set(uid, c);
    if (empId) byEmpId.set(empId, c);
  };

  const getClusterEmail = (c: StaffCluster): string =>
    String(
      c.empRow?.email || c.userRow?.email || c.overrideRow?.email || c.fallbackRow?.email || ''
    )
      .trim()
      .toLowerCase();

  const mergeIntoCluster = (target: StaffCluster, dup: StaffCluster) => {
    if (target === dup) return;
    target.userRow = target.userRow || dup.userRow;
    target.empRow = target.empRow || dup.empRow;
    target.overrideRow = target.overrideRow || dup.overrideRow;
    target.fallbackRow = target.fallbackRow || dup.fallbackRow;

    for (const [k, v] of byEmail.entries()) {
      if (v === dup) byEmail.set(k, target);
    }
    for (const [k, v] of byUserId.entries()) {
      if (v === dup) byUserId.set(k, target);
    }
    for (const [k, v] of byEmpId.entries()) {
      if (v === dup) byEmpId.set(k, target);
    }
    const dupIdx = clusters.indexOf(dup);
    if (dupIdx >= 0) clusters.splice(dupIdx, 1);
  };

  const resolveOrCreateCluster = (email: string, uid: string, empId: string): StaffCluster => {
    const matches: StaffCluster[] = [];
    if (uid && isValidPocketBaseId(uid) && byUserId.has(uid)) {
      const uidMatch = byUserId.get(uid)!;
      const uidMatchEmail = getClusterEmail(uidMatch);
      if (!email || !uidMatchEmail || email === uidMatchEmail) {
        matches.push(uidMatch);
      }
    }
    if (empId && byEmpId.has(empId)) matches.push(byEmpId.get(empId)!);
    if (email && byEmail.has(email)) matches.push(byEmail.get(email)!);

    const uniqueMatches = Array.from(new Set(matches));
    if (uniqueMatches.length > 0) {
      const primary = uniqueMatches[0];
      uniqueMatches.slice(1).forEach((dup) => mergeIntoCluster(primary, dup));
      indexCluster(primary, email, uid, empId);
      return primary;
    }

    seq += 1;
    const created: StaffCluster = {
      clusterKey: empId || uid || email || `staff-${seq}`,
      userRow: null,
      empRow: null,
      overrideRow: null,
      fallbackRow: null,
    };
    clusters.push(created);
    indexCluster(created, email, uid, empId);
    return created;
  };

  // 1. Live PocketBase `users` records
  const liveUserEmails = new Set<string>();
  const liveUserIds = new Set<string>();
  (usersRows || []).forEach((u) => {
    if (!u || isPlaceholderFirmStaffRecord(u)) return;
    const email = String(u.email || '').trim().toLowerCase();
    const uid = String(u.id || u.user_id || u.userId || '').trim();
    const empId = String(u.employee_id || u.employeeId || '').trim();
    if (!email && !uid) return;
    if (email) liveUserEmails.add(email);
    if (uid) liveUserIds.add(uid);
    const c = resolveOrCreateCluster(email, uid, empId);
    c.userRow = c.userRow ? { ...c.userRow, ...u } : u;
  });

  // 2. Live PocketBase `employees` records
  (employeesRows || []).forEach((e) => {
    if (!e || isPlaceholderFirmStaffRecord(e)) return;
    const email = String(e.email || '').trim().toLowerCase();
    const empId = String(e.id || '').trim();
    const uid = String(e.user_id || e.userId || e.linked_profile_id || '').trim();
    if (!email && !empId && !uid) return;
    const c = resolveOrCreateCluster(email, uid, empId);
    if (!c.empRow) {
      c.empRow = e;
    } else {
      const prevLinked = Boolean(
        c.empRow.has_user_account === true ||
          c.empRow.is_system_user === true ||
          isValidPocketBaseId(c.empRow.user_id || c.empRow.userId)
      );
      const nextLinked = Boolean(
        e.has_user_account === true ||
          e.is_system_user === true ||
          isValidPocketBaseId(e.user_id || e.userId)
      );
      const prevMs = Date.parse(String(c.empRow.updated || c.empRow.updated_at || c.empRow.created || '')) || 0;
      const nextMs = Date.parse(String(e.updated || e.updated_at || e.created || '')) || 0;
      if ((nextLinked && !prevLinked) || (nextLinked === prevLinked && nextMs >= prevMs)) {
        c.empRow = { ...c.empRow, ...e };
      } else {
        c.empRow = { ...e, ...c.empRow };
      }
    }
  });

  // 3. Fallback AppContext users (skipped for deleted users when PocketBase users list is authoritative)
  (options?.fallbackUsers || []).forEach((f) => {
    if (!f || isPlaceholderFirmStaffRecord(f)) return;
    const email = String(f.email || '').trim().toLowerCase();
    const uid = String(f.userId || f.user_id || f.id || '').trim();
    const empId = String(f.employeeId || f.employee_id || '').trim();
    if (!email && !uid) return;
    if (
      authoritativeUsers &&
      !(email && liveUserEmails.has(email)) &&
      !(uid && liveUserIds.has(uid))
    ) {
      return;
    }
    const c = resolveOrCreateCluster(email, uid, empId);
    c.fallbackRow = c.fallbackRow ? { ...c.fallbackRow, ...f } : f;
  });

  // 4. Local HR overrides
  const overrides = options?.localOverrides ?? readLocalHrOverrides();
  Object.entries(overrides).forEach(([rawKey, ov]) => {
    if (!ov || typeof ov !== 'object' || isPlaceholderFirmStaffRecord(ov)) return;
    const keyLower = rawKey.trim().toLowerCase();
    const email = String(ov.email || (keyLower.includes('@') ? keyLower : '')).trim().toLowerCase();
    const uid = String(ov.user_id || ov.userId || '').trim();
    const empId = String(
      ov.employee_id || ov.employeeId || (!keyLower.includes('@') && isValidPocketBaseId(ov.id || rawKey) ? (ov.id || rawKey) : '')
    ).trim();
    if (!email && !uid && !empId) return;

    const existing =
      (empId ? byEmpId.get(empId) : undefined) ||
      (uid ? byUserId.get(uid) : undefined) ||
      (email ? byEmail.get(email) : undefined) ||
      (byEmpId.get(keyLower) || byUserId.get(keyLower));

    if (existing) {
      existing.overrideRow = { ...(existing.overrideRow || {}), ...ov };
    } else if (!authoritativeUsers && (ov.first_name || ov.full_name || extractDobFromRecord(ov))) {
      const c = resolveOrCreateCluster(email, uid, empId);
      c.overrideRow = ov;
    }
  });

  const activeClusters = authoritativeUsers
    ? clusters.filter((c) => Boolean(c.userRow || c.empRow))
    : clusters;

  return activeClusters.map((cluster) => {
    const u = cluster.userRow || cluster.fallbackRow || {};
    const e = cluster.empRow || {};
    const ov = cluster.overrideRow || {};

    const email = String(e.email || u.email || ov.email || '').trim().toLowerCase();
    const employeeIdRaw = String(e.id || u.employee_id || u.employeeId || ov.employee_id || '').trim();
    const userIdRaw = authoritativeUsers
      ? String(cluster.userRow?.id || cluster.userRow?.user_id || cluster.userRow?.userId || '').trim()
      : String(
          cluster.userRow?.id ||
            cluster.fallbackRow?.userId ||
            cluster.fallbackRow?.user_id ||
            (cluster.fallbackRow?.hasUserAccount !== false ? cluster.fallbackRow?.id : '') ||
            e.user_id ||
            e.userId ||
            ov.user_id ||
            ''
        ).trim();

    const employeeId = employeeIdRaw && employeeIdRaw !== userIdRaw ? employeeIdRaw : employeeIdRaw || null;
    const userId = userIdRaw || null;

    const hasRealUserRecord = authoritativeUsers
      ? Boolean(cluster.userRow?.id || cluster.userRow?.email)
      : Boolean(
          cluster.userRow?.id ||
            (cluster.fallbackRow?.id &&
              cluster.fallbackRow?.hasUserAccount !== false &&
              cluster.fallbackRow?.has_user_account !== false &&
              cluster.fallbackRow?.isSystemUser !== false &&
              cluster.fallbackRow?.is_system_user !== false) ||
            isValidPocketBaseId(ov.user_id || ov.userId)
        );
    const hasExplicitOvSys =
      ov.has_user_account !== undefined ||
      ov.hasUserAccount !== undefined ||
      ov.is_system_user !== undefined ||
      ov.isSystemUser !== undefined;
    const empExplicitNonSystem = Boolean(
      cluster.empRow &&
        e.is_system_user === false &&
        e.has_user_account === false &&
        !isValidPocketBaseId(e.user_id || e.userId)
    );
    const hasAccountFlag = authoritativeUsers
      ? hasRealUserRecord
      : Boolean(
          hasRealUserRecord ||
            (hasExplicitOvSys
              ? Boolean(ov.has_user_account ?? ov.hasUserAccount ?? ov.is_system_user ?? ov.isSystemUser)
              : empExplicitNonSystem
              ? false
              : Boolean(
                  e.has_user_account ||
                    e.hasUserAccount ||
                    e.is_system_user ||
                    e.isSystemUser ||
                    isValidPocketBaseId(e.user_id || e.userId)
                ))
        );

    const isEmployeeFlag =
      e.is_employee !== undefined
        ? Boolean(e.is_employee)
        : ov.is_employee !== undefined
        ? Boolean(ov.is_employee)
        : u.is_employee !== undefined
        ? Boolean(u.is_employee)
        : u.isEmployee !== undefined
        ? Boolean(u.isEmployee)
        : true;

    const rawEmpFull = resolveSafeFullName({
      full_name: ov.full_name || e.full_name,
      name: ov.name || e.name,
      first_name: ov.first_name || e.first_name,
      last_name: ov.last_name || e.last_name,
      email,
    });
    const rawUserFull = resolveSafeFullName({
      full_name: u.full_name,
      name: u.name,
      email,
    });

    const fullName =
      cluster.userRow && !isPlaceholderName(rawUserFull, email) && isPlaceholderName(rawEmpFull, email)
        ? rawUserFull
        : !isPlaceholderName(rawEmpFull, email)
        ? rawEmpFull
        : rawUserFull;

    const split = splitFullNameSafe(fullName, email);
    const firstName = String(ov.first_name || e.first_name || '').trim() || split.first_name;
    const lastName = String(ov.last_name || e.last_name || '').trim() || split.last_name;

    const ovUpdatedMs = Date.parse(String(ov.updated_at || ov.updatedAt || '')) || 0;
    const ovSuperAdminMs = Date.parse(String(ov.superAdminUpdatedAt || '')) || 0;
    const effectiveOvMs = Math.max(ovUpdatedMs, ovSuperAdminMs);
    const userUpdatedMs = Date.parse(String(u.updatedAt || u.updated || u.updated_at || '')) || 0;
    const userSuperAdminMs = Date.parse(String(u.superAdminUpdatedAt || '')) || 0;
    const effectiveUserMs = Math.max(userUpdatedMs, userSuperAdminMs);
    const empRowUpdatedMs = Date.parse(String(e.updated || e.updated_at || e.updatedAt || '')) || 0;

    const rawUserRole = sanitizeRoleInputValue(u.role);
    const rawUserRoleId = sanitizeRoleInputValue(u.role_id || u.roleId);
    const rawUserTitle = sanitizeRoleInputValue(u.role_title || u.roleTitle);
    const rawOvRole = sanitizeRoleInputValue(ov.role);
    const rawOvRoleId = sanitizeRoleInputValue(ov.role_id || ov.roleId);
    const rawOvTitle = sanitizeRoleInputValue(ov.role_title || ov.roleTitle);
    const rawEmpRole = sanitizeRoleInputValue(e.role);
    const rawEmpRoleId = sanitizeRoleInputValue(e.role_id || e.roleId);
    const rawEmpTitle = sanitizeRoleInputValue(e.role_title);

    const isNonDefaultRoleValue = (r: string, rid: string, rt: string): boolean => {
      const rl = r.toLowerCase();
      const ridl = rid.toLowerCase();
      const rtl = rt.toLowerCase();
      const defaultR = !rl || rl === 'lawyer' || rl === 'staff' || rl === 'user';
      const defaultRid = !ridl || ridl === 'role-advocate' || ridl === 'lawyer' || ridl === 'staff' || ridl === 'user';
      const defaultRt =
        !rtl || rtl === 'litigation advocate' || rtl === 'advocate' || rtl === 'lawyer' || rtl === 'staff' || rtl === 'user';
      return !defaultR || !defaultRid || !defaultRt;
    };

    const userHasExplicitNonFallbackRole = isNonDefaultRoleValue(rawUserRole, rawUserRoleId, rawUserTitle);
    const empHasExplicitRole = isNonDefaultRoleValue(rawEmpRole, rawEmpRoleId, rawEmpTitle);
    const ovHasRole = Boolean(rawOvRole || rawOvRoleId || rawOvTitle);
    const ovHasNonDefaultRole = isNonDefaultRoleValue(rawOvRole, rawOvRoleId, rawOvTitle);
    const userHasSuperAdminRoleEdit = Boolean(
      userSuperAdminMs > 0 &&
        (rawUserRole || rawUserRoleId || rawUserTitle) &&
        userSuperAdminMs >= Math.max(effectiveOvMs, empRowUpdatedMs) - 5000
    );
    const preferOvRole = Boolean(
      ovHasRole &&
        !userHasSuperAdminRoleEdit &&
        (effectiveOvMs >= Math.max(effectiveUserMs, empRowUpdatedMs) - 5000 ||
          (ovHasNonDefaultRole && !userHasExplicitNonFallbackRole && !empHasExplicitRole))
    );
    const preferEmpRole = Boolean(
      !preferOvRole &&
        !userHasSuperAdminRoleEdit &&
        empHasExplicitRole &&
        ((!hasAccountFlag && empRowUpdatedMs > 0 && empRowUpdatedMs > effectiveUserMs + 2000) ||
          !userHasExplicitNonFallbackRole)
    );

    const explicitRoleTitleHint = String(
      preferOvRole
        ? (rawOvTitle || (preferEmpRole ? rawEmpTitle : rawUserTitle) || rawUserTitle || rawEmpTitle)
        : preferEmpRole
        ? (rawEmpTitle || rawUserTitle || rawOvTitle || '')
        : (rawUserTitle || rawOvTitle || rawEmpTitle || '')
    ).trim();

    const effectiveRawRole = preferOvRole
      ? (rawOvRole || (preferEmpRole ? rawEmpRole : rawUserRole) || rawUserRole || rawEmpRole)
      : preferEmpRole
      ? (rawEmpRole || rawUserRole || rawOvRole)
      : userHasExplicitNonFallbackRole
      ? rawUserRole
      : (rawOvRole || rawEmpRole || rawUserRole);
    const effectiveRawRoleId = preferOvRole
      ? (rawOvRoleId || (preferEmpRole ? rawEmpRoleId : rawUserRoleId) || rawUserRoleId || rawEmpRoleId)
      : preferEmpRole
      ? (rawEmpRoleId || rawUserRoleId || rawOvRoleId)
      : (rawUserRoleId || rawOvRoleId || rawEmpRoleId);
    const effectiveIsSuperAdmin = preferOvRole
      ? Boolean(ov.is_super_admin ?? u.is_super_admin ?? u.isSuperAdmin)
      : Boolean(u.is_super_admin ?? u.isSuperAdmin ?? ov.is_super_admin);

    const roleMeta = resolveCanonicalRoleMeta(
      effectiveRawRole,
      effectiveRawRoleId,
      effectiveIsSuperAdmin,
      email,
      explicitRoleTitleHint
    );
    const preferredCustomTitle =
      roleMeta.isCustom
        ? explicitRoleTitleHint
        : '';

    const resolvedRoleTitle = hasAccountFlag
      ? resolveRoleDisplayTitle(
          roleMeta.role,
          preferredCustomTitle || explicitRoleTitleHint || roleMeta.roleTitle,
          roleMeta.roleId
        )
      : resolveRoleDisplayTitle(
          rawEmpRole || rawOvRole || roleMeta.role,
          rawEmpTitle || rawOvTitle || roleMeta.roleTitle,
          rawEmpRoleId || rawOvRoleId || roleMeta.roleId,
          'Unassigned Role'
        );

    const preferOvBranch =
      Boolean(ov.branch_id || ov.branch_name || ov.branchName || ov.branch) &&
      ovUpdatedMs >= Math.max(userUpdatedMs, empRowUpdatedMs) - 5000;
    const preferEmpBranch =
      !preferOvBranch &&
      Boolean(e.branch_id || e.branch_name || e.branchName || e.branch) &&
      (empRowUpdatedMs > userUpdatedMs + 2000 ||
        (!u.branch_id && !u.branchId && !u.branch_name && !u.branchName && !u.branch));
    const rawBranchId = String(
      preferOvBranch
        ? (ov.branch_id || ov.branchId || u.branch_id || u.branchId || e.branch_id || '')
        : preferEmpBranch
        ? (e.branch_id || u.branch_id || u.branchId || ov.branch_id || '')
        : (u.branch_id || u.branchId || ov.branch_id || e.branch_id || '')
    ).trim();
    const rawBranchName = String(
      preferOvBranch
        ? (ov.branch_name ||
            ov.branchName ||
            ov.branch ||
            u.branch_name ||
            u.branchName ||
            u.branch ||
            e.branch_name ||
            e.branch ||
            '')
        : preferEmpBranch
        ? (e.branch_name || e.branchName || e.branch || u.branch_name || u.branchName || u.branch || ov.branch_name || ov.branchName || ov.branch || '')
        : (u.branch_name ||
            u.branchName ||
            u.branch ||
            ov.branch_name ||
            ov.branchName ||
            ov.branch ||
            e.branch_name ||
            e.branchName ||
            e.branch ||
            (isFirmOfficeBranchName(ov.department || e.department) ? (ov.department || e.department) : ''))
    ).trim();

    const branchMeta = resolveCanonicalBranchMeta(rawBranchId, rawBranchName);
    const rawDeptCandidate = String(
      ov.department !== undefined ? ov.department : (e.department || u.department || '')
    ).trim();
    const department =
      rawDeptCandidate &&
      !isPlaceholderRoleValue(rawDeptCandidate) &&
      !isFirmOfficeBranchName(rawDeptCandidate) &&
      !isOfficeBranchStationName(rawDeptCandidate)
        ? resolveFirmDepartment(rawDeptCandidate)
        : '';

    const serverDob = extractDobFromRecord(e, u, cluster.fallbackRow);
    const empUpdatedMs = Date.parse(String(e.updated || e.updated_at || e.updatedAt || '')) || 0;
    const latestRemoteUpdatedMs = Math.max(userUpdatedMs, empUpdatedMs);
    const explicitOverrideDob = extractExplicitDobUpdate(ov);
    const preferOvDob =
      explicitOverrideDob.present &&
      (explicitOverrideDob.value !== null
        ? !serverDob || ovUpdatedMs >= latestRemoteUpdatedMs - 5000
        : ovUpdatedMs > 0 && latestRemoteUpdatedMs > 0 && ovUpdatedMs > latestRemoteUpdatedMs + 5000);
    const dob = preferOvDob ? explicitOverrideDob.value : (serverDob || explicitOverrideDob.value);
    const phone = String(ov.phone_number || e.phone_number || u.phone || u.phone_number || '').trim() || null;

    const ovHasSuspended =
      ov.is_suspended !== undefined ||
      ov.isSuspended !== undefined ||
      ov.is_active !== undefined ||
      ov.isActive !== undefined ||
      String(ov.status || '').trim() !== '';
    const uHasSuspended = u.is_suspended !== undefined || u.isSuspended !== undefined;
    const empStatusRaw = String(e.status || '').trim();
    const empStatusLower = empStatusRaw.toLowerCase();
    const empHasStatus = e.is_active !== undefined || empStatusLower !== '';
    const empDeactivated =
      e.is_active === false || empStatusLower === 'inactive' || empStatusLower === 'terminated';

    const isSuspended = (() => {
      if (!hasAccountFlag) {
        return false;
      }
      if (ovHasSuspended && ovUpdatedMs >= Math.max(userUpdatedMs, empUpdatedMs) - 5000) {
        return ov.is_suspended !== undefined || ov.isSuspended !== undefined
          ? Boolean(ov.is_suspended ?? ov.isSuspended)
          : ov.is_active !== undefined || ov.isActive !== undefined
          ? !Boolean(ov.is_active ?? ov.isActive)
          : ['inactive', 'terminated'].includes(String(ov.status || '').trim().toLowerCase());
      }
      if (empHasStatus && empUpdatedMs > userUpdatedMs + 2000) {
        return empDeactivated;
      }
      if (uHasSuspended && userUpdatedMs >= empUpdatedMs - 5000) {
        return Boolean(u.is_suspended ?? u.isSuspended);
      }
      if (empHasStatus) {
        return empDeactivated;
      }
      return (
        Boolean(u.is_suspended ?? u.isSuspended) ||
        ov.is_active === false ||
        ov.isActive === false ||
        ['inactive', 'terminated'].includes(String(ov.status || '').trim().toLowerCase())
      );
    })();

    const status = !hasAccountFlag
      ? 'Inactive'
      : isSuspended
      ? empUpdatedMs >= ovUpdatedMs && empStatusLower === 'terminated'
        ? 'Terminated'
        : 'Inactive'
      : (() => {
          const candidate = String(
            ovUpdatedMs >= empUpdatedMs ? ov.status || empStatusRaw : empStatusRaw || ov.status || ''
          ).trim();
          const candidateLower = candidate.toLowerCase();
          if (!candidate || candidateLower === 'inactive' || candidateLower === 'terminated') {
            return 'Active';
          }
          return candidate;
        })();

    const isActive =
      hasAccountFlag &&
      !isSuspended &&
      !['inactive', 'terminated'].includes(String(status).trim().toLowerCase());

    const source: UnifiedStaffMember['source'] =
      employeeId && hasAccountFlag
        ? 'linked'
        : employeeId
        ? 'employee_only'
        : 'user_only';

    const primaryId = employeeId || userId || cluster.clusterKey;
    const uniqueKey = employeeId
      ? `emp:${employeeId}`
      : userId
      ? `user:${userId}`
      : email
      ? `email:${email}`
      : cluster.clusterKey;

    const rawRollNo = String(u.advocate_roll_no || u.advocateRollNo || '')
      .split(':::[PW]:')[0]
      .trim();

    const resolveApproverBoolean = (
      snakeKey: 'is_level1_approver' | 'is_level2_approver' | 'is_final_approver',
      camelKey: 'isLevel1Approver' | 'isLevel2Approver' | 'isFinalApprover'
    ): boolean => {
      if (ov[snakeKey] !== undefined || ov[camelKey] !== undefined) {
        return Boolean(ov[snakeKey] ?? ov[camelKey]);
      }
      const empFlagMs = Date.parse(String(e?.approverFlagsUpdatedAt || '')) || 0;
      const userFlagMs = Date.parse(String(u?.approverFlagsUpdatedAt || '')) || 0;
      const hasEmpFlag = e[snakeKey] !== undefined || e[camelKey] !== undefined;
      const hasUserFlag = u[snakeKey] !== undefined || u[camelKey] !== undefined;
      if (hasEmpFlag && hasUserFlag) {
        if (userFlagMs > empFlagMs) return Boolean(u[snakeKey] ?? u[camelKey]);
        if (empFlagMs > userFlagMs) return Boolean(e[snakeKey] ?? e[camelKey]);
        return Boolean(e[snakeKey] ?? e[camelKey] ?? u[snakeKey] ?? u[camelKey]);
      }
      if (hasEmpFlag) {
        return Boolean(e[snakeKey] ?? e[camelKey]);
      }
      if (hasUserFlag) {
        return Boolean(u[snakeKey] ?? u[camelKey]);
      }
      if (
        cluster.fallbackRow &&
        (cluster.fallbackRow[snakeKey] !== undefined || cluster.fallbackRow[camelKey] !== undefined)
      ) {
        return Boolean(cluster.fallbackRow[snakeKey] ?? cluster.fallbackRow[camelKey]);
      }
      return false;
    };

    const rawL1 = resolveApproverBoolean('is_level1_approver', 'isLevel1Approver');
    const rawL2 = resolveApproverBoolean('is_level2_approver', 'isLevel2Approver');
    const rawFinal = resolveApproverBoolean('is_final_approver', 'isFinalApprover');
    const resolveCanApproveLeave = (): boolean | undefined => {
      const empFlagMs = Date.parse(String(e?.approverFlagsUpdatedAt || '')) || 0;
      const userFlagMs = Date.parse(String(u?.approverFlagsUpdatedAt || '')) || 0;
      const empUpdatedMs = Date.parse(String(e?.updated || e?.updated_at || '')) || 0;
      const ovUpdatedMs = Date.parse(String(ov?.approverFlagsUpdatedAt || ov?.updatedAt || '')) || 0;
      const hasEmpCan = typeof e.can_approve_leave === 'boolean' || typeof e.canApproveLeave === 'boolean';
      const hasUserCan = typeof u.can_approve_leave === 'boolean' || typeof u.canApproveLeave === 'boolean';
      const hasOvCan = ov.can_approve_leave !== undefined || ov.canApproveLeave !== undefined;
      if (hasOvCan && (!hasEmpCan || (ovUpdatedMs > 0 && ovUpdatedMs > empUpdatedMs + 5000))) {
        return Boolean(ov.can_approve_leave ?? ov.canApproveLeave);
      }
      if (hasEmpCan && hasUserCan) {
        if (userFlagMs > empFlagMs && userFlagMs >= empUpdatedMs - 5000) {
          return Boolean(u.can_approve_leave ?? u.canApproveLeave);
        }
        return Boolean(e.can_approve_leave ?? e.canApproveLeave);
      }
      if (hasEmpCan) {
        if (userFlagMs > empFlagMs && userFlagMs > empUpdatedMs + 5000 && (rawL1 || rawL2 || rawFinal)) {
          return true;
        }
        return Boolean(e.can_approve_leave ?? e.canApproveLeave);
      }
      if (hasUserCan) {
        return Boolean(u.can_approve_leave ?? u.canApproveLeave);
      }
      if (
        cluster.fallbackRow &&
        (typeof cluster.fallbackRow.can_approve_leave === 'boolean' ||
          typeof cluster.fallbackRow.canApproveLeave === 'boolean')
      ) {
        return Boolean(cluster.fallbackRow.can_approve_leave ?? cluster.fallbackRow.canApproveLeave);
      }
      return undefined;
    };
    const explicitCanApprove = resolveCanApproveLeave();
    const canApproveLeave =
      explicitCanApprove !== undefined
        ? explicitCanApprove
        : Boolean(rawL1 || rawL2 || rawFinal);
    const isLevel1Approver =
      explicitCanApprove === false
        ? false
        : explicitCanApprove === true && !rawL1 && !rawL2 && !rawFinal
        ? true
        : rawL1;
    const isLevel2Approver =
      explicitCanApprove === false
        ? false
        : explicitCanApprove === true && !rawL1 && !rawL2 && !rawFinal
        ? true
        : rawL2;
    const isFinalApprover =
      explicitCanApprove === false
        ? false
        : explicitCanApprove === true && !rawL1 && !rawL2 && !rawFinal
        ? true
        : rawFinal;

    return {
      key: uniqueKey,
      id: primaryId,
      employeeId,
      userId,
      fullName,
      firstName,
      lastName,
      email,
      phone,
      dateOfBirth: dob,
      advocateRollNo: rawRollNo,
      avatarUrl: u.avatarUrl || u.avatar || undefined,
      role: (roleMeta.role || 'lawyer') as User['role'],
      roleId: roleMeta.roleId,
      roleTitle: resolvedRoleTitle,
      jobTitle: (() => {
        if (
          ov &&
          ('job_title' in ov || 'jobTitle' in ov) &&
          ovUpdatedMs >= Math.max(userUpdatedMs, empRowUpdatedMs) - 5000
        ) {
          return sanitizeRoleInputValue(ov.job_title ?? ov.jobTitle) || '';
        }
        if (cluster.empRow && empRowUpdatedMs > userUpdatedMs + 2000 && 'job_title' in e) {
          return sanitizeRoleInputValue(e.job_title ?? e.title ?? e.position) || '';
        }
        if (cluster.userRow && userUpdatedMs > empRowUpdatedMs + 2000 && ('job_title' in u || 'jobTitle' in u)) {
          return sanitizeRoleInputValue(u.job_title ?? u.jobTitle) || '';
        }
        return (
          sanitizeRoleInputValue(
            ov.job_title || e.job_title || e.title || e.position || u.job_title || u.jobTitle
          ) || ''
        );
      })(),
      branchId: branchMeta.id,
      branchName: branchMeta.name,
      department,
      status,
      isActive,
      isEmployee: isEmployeeFlag,
      hasUserAccount: hasAccountFlag,
      isSystemUser: hasAccountFlag,
      isSuperAdmin: roleMeta.isSuperAdmin,
      isBranchAdmin: roleMeta.isBranchAdmin,
      isLevel1Approver,
      isLevel2Approver,
      isFinalApprover,
      canApproveLeave,
      canImportMortgages: Boolean(
        roleMeta.isSuperAdmin || u.can_import_mortgages || u.canImportMortgages
      ),
      mustChangePassword: Boolean(u.must_change_password ?? u.mustChangePassword),
      isSuspended,
      suspendedReason: isSuspended
        ? (ov.suspended_reason || ov.suspendedReason || u.suspended_reason || u.suspendedReason || cluster.fallbackRow?.suspendedReason || undefined)
        : undefined,
      createdAt: String(e.created_at || e.created || u.created_at || u.created || '').trim() || null,
      source,
    };
  })
  .filter((m) => !isPlaceholderFirmStaffRecord(m))
  .sort((a, b) => (a.fullName || a.email).localeCompare(b.fullName || b.email));
}

export function unifiedMemberToUser(member: UnifiedStaffMember): User {
  const userPrimaryId = member.userId || member.employeeId || member.id;
  return {
    id: userPrimaryId,
    name: member.fullName,
    email: member.email,
    role: member.role,
    roleId: member.roleId,
    role_id: member.roleId,
    roleTitle: member.roleTitle,
    jobTitle: member.jobTitle,
    job_title: member.jobTitle,
    branchId: member.branchId,
    branch_id: member.branchId,
    branchName: member.branchName,
    branch_name: member.branchName,
    isSuperAdmin: member.isSuperAdmin,
    isBranchAdmin: member.isBranchAdmin,
    isLevel1Approver: member.isLevel1Approver,
    is_level1_approver: member.isLevel1Approver,
    isLevel2Approver: member.isLevel2Approver,
    is_level2_approver: member.isLevel2Approver,
    isFinalApprover: member.isFinalApprover,
    is_final_approver: member.isFinalApprover,
    canApproveLeave: Boolean(
      member.canApproveLeave ?? (member.isLevel1Approver || member.isLevel2Approver || member.isFinalApprover)
    ),
    can_approve_leave: Boolean(
      member.canApproveLeave ?? (member.isLevel1Approver || member.isLevel2Approver || member.isFinalApprover)
    ),
    can_import_mortgages: member.canImportMortgages,
    canImportMortgages: member.canImportMortgages,
    isSuspended: member.isSuspended,
    suspendedReason: member.suspendedReason,
    status: member.status,
    isActive: member.isActive ?? (member.isSystemUser && !member.isSuspended),
    is_active: member.isActive ?? (member.isSystemUser && !member.isSuspended),
    source: member.source,
    advocateRollNo: member.advocateRollNo,
    avatarUrl: member.avatarUrl,
    mustChangePassword: member.mustChangePassword,
    isEmployee: member.isEmployee,
    is_employee: member.isEmployee,
    hasUserAccount: member.hasUserAccount,
    has_user_account: member.hasUserAccount,
    isSystemUser: member.isSystemUser,
    is_system_user: member.isSystemUser,
    employeeId: member.employeeId,
    employee_id: member.employeeId,
    userId: member.userId || userPrimaryId,
    user_id: member.userId || userPrimaryId,
    dateOfBirth: member.dateOfBirth,
    date_of_birth: member.dateOfBirth,
  };
}

export function unifiedMemberToBranchStaff(member: UnifiedStaffMember): BranchStaffMember {
  return {
    id: member.employeeId || member.id,
    employeeId: member.employeeId,
    name: member.fullName,
    role: (member.role as BranchStaffMember['role']) || 'lawyer',
    roleTitle: member.roleTitle || member.jobTitle || 'Firm Staff',
    email: member.email,
    phone: member.phone || undefined,
    advocateRollNo: member.advocateRollNo || undefined,
    branchId: member.branchId,
    branchName: member.branchName,
    isLevel1Approver: member.isLevel1Approver,
    isLevel2Approver: member.isLevel2Approver,
    isFinalApprover: member.isFinalApprover,
    canApproveLeave: Boolean(
      member.canApproveLeave ?? (member.isLevel1Approver || member.isLevel2Approver || member.isFinalApprover)
    ),
    can_approve_leave: Boolean(
      member.canApproveLeave ?? (member.isLevel1Approver || member.isLevel2Approver || member.isFinalApprover)
    ),
  };
}

export async function loadUnifiedDirectory(options?: {
  forceRefresh?: boolean;
  reconcile?: boolean;
  fallbackUsers?: any[];
}): Promise<UnifiedStaffMember[]> {
  const forceRefresh = Boolean(options?.forceRefresh);
  const reconcile = Boolean(options?.reconcile);
  const fallbackUsers = Array.isArray(options?.fallbackUsers) ? options.fallbackUsers : [];

  if (forceRefresh) {
    invalidateUnifiedDirectoryCache();
  }

  const baseRecords = await cachedPbRequest<UnifiedStaffMember[]>(
    UNIFIED_DIRECTORY_CACHE_KEY,
    async () => {
      let pbUsers: any[] = [];
      let pbUsersCount = 0;
      let pbUsersFetchedOk = false;
      let serverAuthoritative = false;

      const usersFetchPromise = (async () => {
        try {
          const direct = await pb.collection('users').getFullList({ requestKey: null });
          if (Array.isArray(direct)) {
            pbUsers = direct;
            pbUsersCount = direct.length;
            pbUsersFetchedOk = true;
            return;
          }
        } catch (err: any) {
          console.warn('[UnifiedDirectory] direct users fetch fallback:', formatPocketBaseError(err));
        }
        const paged = await safePbGetFullList<any>('users', {
          pageSize: 200,
          skipCache: forceRefresh,
        });
        if (!paged.error && Array.isArray(paged.data)) {
          pbUsers = paged.data;
          pbUsersCount = paged.data.length;
          pbUsersFetchedOk = true;
        }
      })();

      const employeesFetchPromise = (async () => {
        const res = await safePbGetFullList<any>('employees', {
          pageSize: 200,
          skipCache: forceRefresh,
        });
        let rows: any[] = !res.missingCollection && Array.isArray(res.data) ? [...res.data] : [];
        if ((rows.length <= 2 || res.error) && !res.missingCollection) {
          try {
            const direct = await pb.collection('employees').getFullList({ batch: 200, requestKey: null });
            if (Array.isArray(direct) && direct.length > 0) {
              const seenIds = new Set(rows.map((r: any) => String(r?.id || '').trim()).filter(Boolean));
              direct.forEach((item: any) => {
                const id = String(item?.id || '').trim();
                if (id && seenIds.has(id)) return;
                rows.push(item);
                if (id) seenIds.add(id);
              });
            }
          } catch {
            // ignore direct fallback failure
          }
        }
        if (typeof window !== 'undefined') {
          try {
            const token = pb.authStore.token || '';
            const apiRes = await fetch('/api/hr/employees', {
              headers: token ? { Authorization: `Bearer ${token}` } : undefined,
            });
            const ct = String(apiRes.headers.get('content-type') || '').toLowerCase();
            if (apiRes.ok && ct.includes('application/json')) {
              const json = await apiRes.json().catch(() => null);
              if (Array.isArray(json?.data) && json.data.length > 0) {
                json.data.forEach((item: any) => {
                  if (!item) return;
                  const id = String(item.id || '').trim();
                  const uid = String(item.user_id || '').trim();
                  const em = String(item.email || '').trim().toLowerCase();
                  const matchIdx = rows.findIndex(
                    (r: any) =>
                      (id && String(r?.id || '').trim() === id) ||
                      (uid && String(r?.user_id || '').trim() === uid) ||
                      (em && String(r?.email || '').trim().toLowerCase() === em)
                  );
                  if (matchIdx >= 0) {
                    const existingRow = rows[matchIdx];
                    const itemUpdatedMs = Date.parse(String(item.updated || item.updated_at || '')) || 0;
                    const existingUpdatedMs = Date.parse(String(existingRow?.updated || existingRow?.updated_at || '')) || 0;
                    const preferServerItem = itemUpdatedMs > 0 && itemUpdatedMs >= existingUpdatedMs - 5000;
                    const branchRoleFill: Record<string, any> = {};
                    const cleanItemJobTitle = sanitizeRoleInputValue(item.job_title);
                    const cleanExistingJobTitle = sanitizeRoleInputValue(existingRow?.job_title);
                    if (preferServerItem) {
                      if ('job_title' in item) {
                        branchRoleFill.job_title = cleanItemJobTitle;
                      }
                      if (
                        item.department &&
                        !isPlaceholderRoleValue(item.department) &&
                        !isOfficeBranchStationName(item.department)
                      ) {
                        branchRoleFill.department = String(item.department).trim();
                      }
                      if (String(item.branch_id || '').trim()) branchRoleFill.branch_id = String(item.branch_id).trim();
                      const resolvedItemBranchName = String(item.branch_name || item.branchName || item.branch || '').trim();
                      if (resolvedItemBranchName) branchRoleFill.branch_name = resolvedItemBranchName;
                      if (sanitizeRoleInputValue(item.role)) branchRoleFill.role = sanitizeRoleInputValue(item.role);
                      if (sanitizeRoleInputValue(item.role_id)) branchRoleFill.role_id = sanitizeRoleInputValue(item.role_id);
                      if (sanitizeRoleInputValue(item.role_title)) branchRoleFill.role_title = sanitizeRoleInputValue(item.role_title);
                      if (String(item.status || '').trim()) branchRoleFill.status = String(item.status).trim();
                      if (item.is_active !== undefined) branchRoleFill.is_active = Boolean(item.is_active);
                      if (item.phone_number !== undefined) branchRoleFill.phone_number = item.phone_number;
                      if (item.date_of_birth !== undefined) branchRoleFill.date_of_birth = item.date_of_birth;
                      if (item.has_user_account !== undefined) branchRoleFill.has_user_account = Boolean(item.has_user_account);
                      if (item.is_system_user !== undefined) branchRoleFill.is_system_user = Boolean(item.is_system_user);
                      if (item.full_name) branchRoleFill.full_name = item.full_name;
                      if (item.first_name) branchRoleFill.first_name = item.first_name;
                      if (item.last_name) branchRoleFill.last_name = item.last_name;
                      if (item.updated || item.updated_at) branchRoleFill.updated = item.updated || item.updated_at;
                    } else {
                      if (!cleanExistingJobTitle && cleanItemJobTitle) {
                        branchRoleFill.job_title = cleanItemJobTitle;
                      }
                      if (
                        (!String(existingRow?.department || '').trim() ||
                          isPlaceholderRoleValue(existingRow?.department) ||
                          isOfficeBranchStationName(existingRow?.department)) &&
                        item.department &&
                        !isPlaceholderRoleValue(item.department) &&
                        !isOfficeBranchStationName(item.department)
                      ) {
                        branchRoleFill.department = String(item.department).trim();
                      }
                      if (!String(existingRow?.branch_id || '').trim() && String(item.branch_id || '').trim()) {
                        branchRoleFill.branch_id = String(item.branch_id).trim();
                      }
                      const resolvedExistingBranchName = String(
                        existingRow?.branch_name || existingRow?.branchName || existingRow?.branch || ''
                      ).trim();
                      const resolvedFallbackItemBranchName = String(
                        item.branch_name || item.branchName || item.branch || ''
                      ).trim();
                      if (!resolvedExistingBranchName && resolvedFallbackItemBranchName) {
                        branchRoleFill.branch_name = resolvedFallbackItemBranchName;
                      }
                      if (!sanitizeRoleInputValue(existingRow?.role) && sanitizeRoleInputValue(item.role)) {
                        branchRoleFill.role = sanitizeRoleInputValue(item.role);
                      }
                      if (!sanitizeRoleInputValue(existingRow?.role_id) && sanitizeRoleInputValue(item.role_id)) {
                        branchRoleFill.role_id = sanitizeRoleInputValue(item.role_id);
                      }
                      if (!sanitizeRoleInputValue(existingRow?.role_title) && sanitizeRoleInputValue(item.role_title)) {
                        branchRoleFill.role_title = sanitizeRoleInputValue(item.role_title);
                      }
                    }
                    const serverFlagMs = Date.parse(String(item.approverFlagsUpdatedAt || '')) || 0;
                    const existingFlagMs = Date.parse(String(existingRow?.approverFlagsUpdatedAt || '')) || 0;
                    const existingHasExplicitCan = typeof existingRow?.can_approve_leave === 'boolean';
                    const existingMissingFlags =
                      !existingHasExplicitCan &&
                      existingRow?.is_level1_approver === undefined &&
                      existingRow?.is_level2_approver === undefined &&
                      existingRow?.is_final_approver === undefined;
                    const serverCanApprove =
                      item.can_approve_leave !== undefined
                        ? Boolean(item.can_approve_leave)
                        : item.canApproveLeave !== undefined
                        ? Boolean(item.canApproveLeave)
                        : undefined;
                    if (serverFlagMs >= existingFlagMs && (serverFlagMs > 0 || existingMissingFlags)) {
                      const preserveExistingCan =
                        existingHasExplicitCan &&
                        !(serverFlagMs > 0 && serverFlagMs >= existingUpdatedMs - 5000);
                      rows[matchIdx] = {
                        ...existingRow,
                        ...branchRoleFill,
                        ...(item.is_level1_approver !== undefined
                          ? { is_level1_approver: Boolean(item.is_level1_approver) }
                          : {}),
                        ...(item.is_level2_approver !== undefined
                          ? { is_level2_approver: Boolean(item.is_level2_approver) }
                          : {}),
                        ...(item.is_final_approver !== undefined
                          ? { is_final_approver: Boolean(item.is_final_approver) }
                          : {}),
                        ...(!preserveExistingCan && serverCanApprove !== undefined
                          ? { can_approve_leave: serverCanApprove }
                          : {}),
                        ...(item.approverFlagsUpdatedAt
                          ? { approverFlagsUpdatedAt: item.approverFlagsUpdatedAt }
                          : {}),
                      };
                    } else if (Object.keys(branchRoleFill).length > 0) {
                      rows[matchIdx] = {
                        ...existingRow,
                        ...branchRoleFill,
                      };
                    }
                    return;
                  }
                  rows.push(item);
                });
              }
            }
          } catch {
            // ignore if /api/hr/employees is unavailable in static preview
          }
        }
        return { ...res, data: rows };
      })();

      const [, empRes] = await Promise.all([usersFetchPromise, employeesFetchPromise]);
      let empRows: any[] = !empRes.missingCollection && Array.isArray(empRes.data) ? empRes.data : [];

      const serverDeletedEmails = new Set<string>(
        readDeletedUsersLocally()
          .map((d) => String(d?.email || '').trim().toLowerCase())
          .filter(Boolean)
      );
      const serverDeletedIds = new Set<string>(
        readDeletedUsersLocally()
          .map((d) => String(d?.id || '').trim())
          .filter(Boolean)
      );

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
                if (clean && clean !== 'infosightug@gmail.com') serverDeletedEmails.add(clean);
              });
            }
            if (Array.isArray(json?.deletedIds)) {
              json.deletedIds.forEach((id: any) => {
                const clean = String(id || '').trim();
                if (clean && clean !== 'user-admin') serverDeletedIds.add(clean);
              });
            }
            if (Array.isArray(json?.data)) {
              if (serverAuthoritative && !pbUsersFetchedOk) {
                pbUsers = json.data.filter(
                  (p: any) =>
                    p &&
                    !isPlaceholderFirmStaffRecord(p) &&
                    !isDeletedUserMatch(p, serverDeletedEmails, serverDeletedIds)
                );
                pbUsersCount = pbUsers.length;
                pbUsersFetchedOk = true;
              } else {
                const serverProfiles = json.data.filter(
                  (p: any) =>
                    p &&
                    !isPlaceholderFirmStaffRecord(p) &&
                    !isDeletedUserMatch(p, serverDeletedEmails, serverDeletedIds)
                );
                serverProfiles.forEach((p: any) => {
                  const pEmail = String(p.email || '').trim().toLowerCase();
                  const pId = String(p.id || '').trim();
                  const matchIdx = pbUsers.findIndex(
                    (u) =>
                      (pEmail && String(u?.email || '').trim().toLowerCase() === pEmail) ||
                      (pId && String(u?.id || '').trim() === pId)
                  );
                  if (matchIdx >= 0) {
                    const existingPb = pbUsers[matchIdx];
                    const existingDob = extractDobFromRecord(existingPb);
                    const serverDob = extractDobFromRecord(p);
                    const serverMs = Date.parse(String(p.updatedAt || p.updated_at || '')) || 0;
                    const serverSuperAdminMs = Date.parse(String(p.superAdminUpdatedAt || '')) || 0;
                    const effectiveServerMs = Math.max(serverMs, serverSuperAdminMs);
                    const pbMs = Date.parse(String(existingPb?.updated || existingPb?.updated_at || '')) || 0;
                    const pbRoleLow = sanitizeRoleInputValue(existingPb?.role).toLowerCase();
                    const pbRoleIdLow = sanitizeRoleInputValue(existingPb?.role_id || existingPb?.roleId).toLowerCase();
                    const pbTitleLow = sanitizeRoleInputValue(existingPb?.role_title || existingPb?.roleTitle).toLowerCase();
                    const existingPbIsDefaultRole =
                      (!pbRoleLow || pbRoleLow === 'lawyer' || pbRoleLow === 'staff' || pbRoleLow === 'user') &&
                      (!pbRoleIdLow || pbRoleIdLow === 'role-advocate' || pbRoleIdLow === 'lawyer') &&
                      (!pbTitleLow || pbTitleLow === 'litigation advocate' || pbTitleLow === 'advocate');
                    const pRoleLow = sanitizeRoleInputValue(p.role).toLowerCase();
                    const pRoleIdLow = sanitizeRoleInputValue(p.role_id || p.roleId).toLowerCase();
                    const pTitleLow = sanitizeRoleInputValue(p.role_title || p.roleTitle).toLowerCase();
                    const serverHasNonDefaultRole =
                      (Boolean(pRoleLow) && pRoleLow !== 'lawyer' && pRoleLow !== 'staff' && pRoleLow !== 'user') ||
                      (Boolean(pRoleIdLow) && pRoleIdLow !== 'role-advocate' && pRoleIdLow !== 'lawyer') ||
                      (Boolean(pTitleLow) && pTitleLow !== 'litigation advocate' && pTitleLow !== 'advocate');
                    const preferServerSuspension =
                      p.is_suspended !== undefined &&
                      (effectiveServerMs >= pbMs - 5000 || existingPb?.is_suspended === undefined);
                    const serverFlagMs = Date.parse(String(p.approverFlagsUpdatedAt || '')) || 0;
                    const pbMissingApproverFlags =
                      existingPb?.is_level1_approver === undefined &&
                      existingPb?.is_level2_approver === undefined &&
                      existingPb?.is_final_approver === undefined;
                    const preferServerApproverFlags = serverFlagMs > 0 || pbMissingApproverFlags;
                    const preferServerRole = Boolean(
                      (serverSuperAdminMs > 0 && serverSuperAdminMs >= pbMs - 5000) ||
                        effectiveServerMs >= pbMs - 5000 ||
                        (existingPbIsDefaultRole && serverHasNonDefaultRole) ||
                        (!existingPb?.role_id && p.role_id) ||
                        (!existingPb?.role_title && p.role_title)
                    );
                    if (
                      preferServerRole ||
                      preferServerSuspension ||
                      preferServerApproverFlags ||
                      (!existingDob && serverDob)
                    ) {
                      const mergedDob = existingDob || serverDob || null;
                      const mergedJobTitle =
                        effectiveServerMs >= pbMs - 5000 && ('job_title' in p || 'jobTitle' in p)
                          ? sanitizeRoleInputValue(p.job_title ?? p.jobTitle)
                          : sanitizeRoleInputValue(p.job_title ?? p.jobTitle) ||
                            sanitizeRoleInputValue(existingPb?.job_title ?? existingPb?.jobTitle);
                      const mergedDepartment =
                        p.department && !isPlaceholderRoleValue(p.department) && !isOfficeBranchStationName(p.department)
                          ? String(p.department).trim()
                          : existingPb?.department;
                      pbUsers[matchIdx] = {
                        ...existingPb,
                        ...(preferServerRole
                          ? {
                              role: p.role || existingPb.role,
                              role_id: p.role_id || existingPb.role_id,
                              role_title: p.role_title || existingPb.role_title,
                              is_super_admin: p.is_super_admin ?? existingPb.is_super_admin,
                              is_branch_admin: p.is_branch_admin ?? existingPb.is_branch_admin,
                              branch_id: p.branch_id || existingPb.branch_id,
                              branch_name:
                                p.branch_name ||
                                p.branchName ||
                                p.branch ||
                                existingPb.branch_name ||
                                existingPb.branchName ||
                                existingPb.branch,
                            }
                          : {}),
                        ...(mergedJobTitle || (effectiveServerMs >= pbMs - 5000 && ('job_title' in p || 'jobTitle' in p))
                          ? { job_title: mergedJobTitle, jobTitle: mergedJobTitle }
                          : {}),
                        ...(mergedDepartment ? { department: mergedDepartment } : {}),
                        is_level1_approver: preferServerApproverFlags
                          ? (p.is_level1_approver ?? p.isLevel1Approver ?? existingPb.is_level1_approver)
                          : (existingPb.is_level1_approver ?? p.is_level1_approver),
                        is_level2_approver: preferServerApproverFlags
                          ? (p.is_level2_approver ?? p.isLevel2Approver ?? existingPb.is_level2_approver)
                          : (existingPb.is_level2_approver ?? p.is_level2_approver),
                        is_final_approver: preferServerApproverFlags
                          ? (p.is_final_approver ?? p.isFinalApprover ?? existingPb.is_final_approver)
                          : (existingPb.is_final_approver ?? p.is_final_approver),
                        ...(p.can_approve_leave !== undefined || p.canApproveLeave !== undefined || existingPb.can_approve_leave !== undefined
                          ? {
                              can_approve_leave: preferServerApproverFlags
                                ? (p.can_approve_leave ?? p.canApproveLeave ?? existingPb.can_approve_leave)
                                : (existingPb.can_approve_leave ?? p.can_approve_leave ?? p.canApproveLeave),
                            }
                          : {}),
                        ...(p.approverFlagsUpdatedAt
                          ? { approverFlagsUpdatedAt: p.approverFlagsUpdatedAt }
                          : {}),
                        ...(p.superAdminUpdatedAt
                          ? { superAdminUpdatedAt: p.superAdminUpdatedAt }
                          : {}),
                        is_suspended: preferServerSuspension
                          ? Boolean(p.is_suspended)
                          : (existingPb.is_suspended ?? p.is_suspended),
                        suspended_reason: preferServerSuspension
                          ? (p.suspended_reason ?? undefined)
                          : (existingPb.suspended_reason ?? p.suspended_reason),
                        ...(mergedDob ? { date_of_birth: mergedDob, dateOfBirth: mergedDob } : {}),
                        updatedAt: p.updatedAt || existingPb.updatedAt,
                      };
                    }
                  } else if (pEmail || pId) {
                    pbUsers.push(p);
                  }
                });
              }
            }
          }
        } catch {
          // ignore if /api/profiles unavailable
        }
      }

      if (serverDeletedEmails.size > 0 || serverDeletedIds.size > 0) {
        pbUsers = pbUsers.filter((u) => !isDeletedUserMatch(u, serverDeletedEmails, serverDeletedIds));
        empRows = empRows.filter((e) => !isDeletedUserMatch(e, serverDeletedEmails, serverDeletedIds));
      }

      const authRec = pb.authStore.record as Record<string, any> | null;
      const canReconcileWrites =
        Boolean(
          pb.authStore.isValid &&
            authRec &&
            (authRec.is_super_admin === true ||
              String(authRec.email || '').trim().toLowerCase() === 'infosightug@gmail.com' ||
              ['super_admin', 'superadmin', 'system_admin'].includes(
                String(authRec.role || '').trim().toLowerCase()
              ))
        );
      // Treat PocketBase users as authoritative when server confirmed OR when a live Super Admin PocketBase
      // users query returned > 1 rows (proving listRule did not restrict visibility to self).
      const isAuthoritativeUsers = Boolean(
        serverAuthoritative || (canReconcileWrites && pbUsersFetchedOk && pbUsersCount > 1)
      );
      lastUnifiedFetchWasAuthoritative = isAuthoritativeUsers;

      if (!isAuthoritativeUsers && pb.authStore.isValid && pb.authStore.record) {
        const selfRec: any = pb.authStore.record;
        const selfEmail = String(selfRec.email || '').trim().toLowerCase();
        const exists = pbUsers.some(
          (u) => u.id === selfRec.id || (selfEmail && String(u.email || '').trim().toLowerCase() === selfEmail)
        );
        if (!exists) {
          pbUsers.push(selfRec);
        }
      }

      if (isAuthoritativeUsers) {
        pruneStaleUserLocalOverrides(pbUsers, { allowSingleUserPrune: serverAuthoritative });
      }
      const empReadOk = Boolean(!empRes.error && !empRes.missingCollection);
      if (reconcile && canReconcileWrites && empReadOk && (pbUsers.length > 0 || isAuthoritativeUsers)) {
        try {
          const rec = await reconcileUserEmployeeLinks(pbUsers, empRows, {
            authoritativeUsersList: isAuthoritativeUsers && (serverAuthoritative || pbUsers.length > 1),
            employeesReadOk: empReadOk,
          });
          if (Array.isArray(rec.employees) && rec.employees.length > 0) {
            empRows = rec.employees;
          }
        } catch {
          // non-fatal link reconciliation
        }
      }

      const filteredFallbackUsers = fallbackUsers.filter(
        (f) => !isDeletedUserMatch(f, serverDeletedEmails, serverDeletedIds)
      );

      const merged = mergeUnifiedStaffRecords(pbUsers, empRows, {
        fallbackUsers: filteredFallbackUsers,
        localOverrides: readLocalHrOverrides(),
        authoritativeUsers: isAuthoritativeUsers,
      });
      if (merged.length > 0 || isAuthoritativeUsers) {
        writeCachedUnifiedDirectory(merged);
      }
      return merged;
    },
    UNIFIED_DIRECTORY_MEMORY_TTL_MS,
    forceRefresh
  );

  // If caller supplies updated fallbackUsers (e.g. after AppContext loads full firm directory),
  // merge any users not yet represented ONLY when the PocketBase list was not authoritative.
  if (fallbackUsers.length > 0 && !lastUnifiedFetchWasAuthoritative) {
    const localDeleted = readDeletedUsersLocally();
    const localDeletedEmailSet = new Set(
      localDeleted.map((d) => String(d?.email || '').trim().toLowerCase()).filter(Boolean)
    );
    const localDeletedIdSet = new Set(
      localDeleted.map((d) => String(d?.id || '').trim()).filter(Boolean)
    );
    const activeFallbackUsers = fallbackUsers.filter(
      (f: any) =>
        f &&
        !isPlaceholderFirmStaffRecord(f) &&
        !isDeletedUserMatch(f, localDeletedEmailSet, localDeletedIdSet)
    );
    const knownEmails = new Set(baseRecords.map((m) => m.email.trim().toLowerCase()).filter(Boolean));
    const knownIds = new Set(
      baseRecords
        .flatMap((m) => [m.id, m.userId, m.employeeId])
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean)
    );
    const hasMissingFallback = activeFallbackUsers.some((f: any) => {
      if (!f) return false;
      const em = String(f.email || '').trim().toLowerCase();
      const ids = [f.id, f.userId, f.user_id, f.employeeId, f.employee_id]
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean);
      if (em && !knownEmails.has(em)) return true;
      if (ids.length > 0 && !ids.some((id) => knownIds.has(id))) return true;
      return false;
    });

    if (hasMissingFallback) {
      const baseUsers = baseRecords.map((m) => unifiedMemberToUser(m));
      const baseEmps = baseRecords
        .filter((m) => m.employeeId)
        .map((m) => ({
          id: m.employeeId,
          user_id: m.userId,
          full_name: m.fullName,
          first_name: m.firstName,
          last_name: m.lastName,
          email: m.email,
          phone_number: m.phone,
          date_of_birth: m.dateOfBirth,
          job_title: m.jobTitle,
          department: m.department,
          branch_id: m.branchId,
          branch_name: m.branchName,
          status: m.status,
          is_employee: m.isEmployee,
          has_user_account: m.hasUserAccount,
          is_system_user: m.isSystemUser,
          is_level1_approver: m.isLevel1Approver,
          is_level2_approver: m.isLevel2Approver,
          is_final_approver: m.isFinalApprover,
          can_approve_leave: Boolean(
            m.canApproveLeave ?? (m.isLevel1Approver || m.isLevel2Approver || m.isFinalApprover)
          ),
        }));
      const reMerged = mergeUnifiedStaffRecords(baseUsers, baseEmps, {
        fallbackUsers: activeFallbackUsers,
        localOverrides: readLocalHrOverrides(),
      });
      if (reMerged.length > 0) {
        writeCachedUnifiedDirectory(reMerged);
      }
      return reMerged;
    }
  }

  return baseRecords;
}
