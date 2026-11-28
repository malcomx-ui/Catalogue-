import {
  BranchStaffMember,
  User,
  resolveCanonicalRoleMeta,
  resolveRoleDisplayTitle,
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
  reconcileUserEmployeeLinks,
  resolveSafeFullName,
  splitFullNameSafe,
} from './staffEmployeeLink';

export const UNIFIED_DIRECTORY_CACHE_KEY = 'pb:unified:directory';
export const LOCAL_HR_OVERRIDES_STORAGE_KEY = 'mk_hr_employee_overrides_v1';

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
  branch: string;
  department: string;
  status: string;
  isEmployee: boolean;
  hasUserAccount: boolean;
  isSystemUser: boolean;
  isSuperAdmin: boolean;
  isBranchAdmin: boolean;
  canImportMortgages: boolean;
  mustChangePassword: boolean;
  isSuspended: boolean;
  suspendedReason?: string;
  createdAt: string | null;
  source: 'linked' | 'employee_only' | 'user_only';
}

export function normalizeDobIso(raw: unknown): string | null {
  if (!raw) return null;
  const clean = String(raw).trim();
  if (!clean || clean === 'undefined' || clean === 'null') return null;
  const prefixMatch = clean.match(/^(\d{4}-\d{2}-\d{2})/);
  if (prefixMatch) {
    const iso = prefixMatch[1];
    const [y, m, d] = iso.split('-').map(Number);
    if (y >= 1900 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return iso;
    }
  }
  const parsed = new Date(clean);
  if (Number.isNaN(parsed.getTime())) return null;
  const year = parsed.getUTCFullYear();
  if (year < 1900 || year > 2100) return null;
  return parsed.toISOString().slice(0, 10);
}

export function resolveCanonicalBranchId(branchId?: string | null, branchName?: string | null): string {
  const cleanId = String(branchId || '').trim();
  if (
    cleanId &&
    (['ftp-reg', 'glu-reg', 'jnj-reg', 'kla-hq', 'msk-reg', 'msn-reg', 'mbr-reg'].includes(cleanId) ||
      cleanId.startsWith('br-'))
  ) {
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
  if (cleanId && cleanId !== 'all') return cleanId;
  return 'kla-hq';
}

export function resolveCanonicalBranchMeta(
  branchId?: string | null,
  branchName?: string | null
): { id: string; name: string } {
  const resolvedId = resolveCanonicalBranchId(branchId, branchName);
  switch (resolvedId) {
    case 'kla-hq':
      return { id: 'kla-hq', name: 'Kampala Central (Head Office)' };
    case 'ftp-reg':
      return { id: 'ftp-reg', name: 'Fort Portal Regional Office' };
    case 'mbr-reg':
      return { id: 'mbr-reg', name: 'Mbarara Regional Office' };
    case 'msk-reg':
      return { id: 'msk-reg', name: 'Masaka Regional Office' };
    case 'jnj-reg':
      return { id: 'jnj-reg', name: 'Jinja Regional Office' };
    case 'glu-reg':
      return { id: 'glu-reg', name: 'Gulu Regional Office' };
    case 'msn-reg':
      return { id: 'msn-reg', name: 'Masindi Regional Office' };
    default:
      return {
        id: resolvedId || 'kla-hq',
        name: String(branchName || '').trim() || resolvedId || 'Kampala Central (Head Office)',
      };
  }
}

export function isFirmOfficeBranchName(label?: string | null): boolean {
  const clean = String(label || '').trim().toLowerCase();
  if (!clean) return false;
  if (
    ['ftp-reg', 'glu-reg', 'jnj-reg', 'kla-hq', 'msk-reg', 'msn-reg', 'mbr-reg'].includes(clean) ||
    clean.startsWith('br-')
  ) {
    return true;
  }
  const canonicalTokens = ['kampala', 'head office', 'fort portal', 'mbarara', 'masaka', 'jinja', 'gulu', 'masindi'];
  return (
    clean.includes('regional office') ||
    clean.includes('head office') ||
    clean.endsWith('office') ||
    canonicalTokens.some((tok) => clean === tok || clean === `${tok} office` || clean === `${tok} regional office`)
  );
}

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

export function invalidateUnifiedDirectoryCache(): void {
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
  }
): UnifiedStaffMember[] {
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
    if (uid) byUserId.set(uid, c);
    if (empId) byEmpId.set(empId, c);
  };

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
    if (uid && byUserId.has(uid)) matches.push(byUserId.get(uid)!);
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
  (usersRows || []).forEach((u) => {
    if (!u) return;
    const email = String(u.email || '').trim().toLowerCase();
    const uid = String(u.id || u.user_id || u.userId || '').trim();
    const empId = String(u.employee_id || u.employeeId || '').trim();
    if (!email && !uid) return;
    const c = resolveOrCreateCluster(email, uid, empId);
    c.userRow = c.userRow ? { ...c.userRow, ...u } : u;
  });

  // 2. Live PocketBase `employees` records
  (employeesRows || []).forEach((e) => {
    if (!e) return;
    const email = String(e.email || '').trim().toLowerCase();
    const empId = String(e.id || '').trim();
    const uid = String(e.user_id || e.userId || e.linked_profile_id || '').trim();
    if (!email && !empId && !uid) return;
    const c = resolveOrCreateCluster(email, uid, empId);
    c.empRow = c.empRow ? { ...c.empRow, ...e } : e;
  });

  // 3. Fallback AppContext users (e.g. if PocketBase listRule limited `users` to self)
  (options?.fallbackUsers || []).forEach((f) => {
    if (!f) return;
    const email = String(f.email || '').trim().toLowerCase();
    const uid = String(f.userId || f.user_id || f.id || '').trim();
    const empId = String(f.employeeId || f.employee_id || '').trim();
    if (!email && !uid) return;
    const c = resolveOrCreateCluster(email, uid, empId);
    c.fallbackRow = c.fallbackRow ? { ...c.fallbackRow, ...f } : f;
  });

  // 4. Local HR overrides
  const overrides = options?.localOverrides ?? readLocalHrOverrides();
  Object.entries(overrides).forEach(([rawKey, ov]) => {
    if (!ov || typeof ov !== 'object') return;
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
    } else if (ov.first_name || ov.full_name || ov.date_of_birth) {
      const c = resolveOrCreateCluster(email, uid, empId);
      c.overrideRow = ov;
    }
  });

  return clusters.map((cluster) => {
    const u = cluster.userRow || cluster.fallbackRow || {};
    const e = cluster.empRow || {};
    const ov = cluster.overrideRow || {};

    const email = String(e.email || u.email || ov.email || '').trim().toLowerCase();
    const employeeIdRaw = String(e.id || u.employee_id || u.employeeId || ov.employee_id || '').trim();
    const userIdRaw = String(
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

    const hasRealUserRecord = Boolean(cluster.userRow?.id || cluster.fallbackRow?.id);
    const hasAccountFlag = Boolean(
      hasRealUserRecord ||
        e.has_user_account ||
        e.hasUserAccount ||
        e.is_system_user ||
        e.isSystemUser ||
        isValidPocketBaseId(e.user_id || e.userId)
    );

    const isEmployeeFlag =
      e.is_employee !== undefined
        ? Boolean(e.is_employee)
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

    const roleMeta = resolveCanonicalRoleMeta(
      u.role || e.role,
      u.role_id || u.roleId || e.role_id,
      Boolean(u.is_super_admin ?? u.isSuperAdmin),
      email
    );
    const preferredCustomTitle =
      roleMeta.isCustom
        ? String(u.role_title || u.roleTitle || ov.job_title || e.job_title || '').trim()
        : '';

    const resolvedRoleTitle = hasAccountFlag
      ? resolveRoleDisplayTitle(
          roleMeta.role,
          preferredCustomTitle || u.role_title || u.roleTitle || ov.job_title || e.job_title,
          roleMeta.roleId
        )
      : String(ov.job_title || e.job_title || '').trim() ||
        resolveRoleDisplayTitle(e.role, e.job_title, e.role_id, 'Firm Staff');

    const rawBranchId = String(
      u.branch_id || u.branchId || ov.branch_id || e.branch_id || ''
    ).trim();
    const rawBranchName = String(
      u.branch_name ||
        u.branchName ||
        u.branch ||
        ov.branch_name ||
        e.branch_name ||
        e.branch ||
        (isFirmOfficeBranchName(ov.department || e.department) ? (ov.department || e.department) : '')
    ).trim();

    const branchMeta = resolveCanonicalBranchMeta(rawBranchId, rawBranchName);
    const department =
      String(ov.department || e.department || '').trim() || branchMeta.name;

    const dob = normalizeDobIso(
      ov.date_of_birth || e.date_of_birth || e.dateOfBirth || u.date_of_birth || u.dateOfBirth
    );
    const phone = String(ov.phone_number || e.phone_number || u.phone || u.phone_number || '').trim() || null;

    const isSuspended = Boolean(u.is_suspended ?? u.isSuspended) ||
      String(ov.status || e.status || '').trim().toLowerCase() === 'inactive';

    const status =
      String(ov.status || e.status || '').trim() ||
      (isSuspended ? 'Inactive' : 'Active');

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
      jobTitle: String(ov.job_title || e.job_title || '').trim() || resolvedRoleTitle,
      branchId: branchMeta.id,
      branchName: branchMeta.name,
      branch: branchMeta.name,
      department,
      status,
      isEmployee: isEmployeeFlag,
      hasUserAccount: hasAccountFlag,
      isSystemUser: hasAccountFlag,
      isSuperAdmin: roleMeta.isSuperAdmin,
      isBranchAdmin: roleMeta.isBranchAdmin,
      canImportMortgages: Boolean(
        roleMeta.isSuperAdmin || u.can_import_mortgages || u.canImportMortgages
      ),
      mustChangePassword: Boolean(u.must_change_password ?? u.mustChangePassword),
      isSuspended,
      suspendedReason: u.suspended_reason || u.suspendedReason || undefined,
      createdAt: String(e.created_at || e.created || u.created_at || u.created || '').trim() || null,
      source,
    };
  }).sort((a, b) => (a.fullName || a.email).localeCompare(b.fullName || b.email));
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
    branchId: member.branchId,
    branch_id: member.branchId,
    branchName: member.branchName,
    branch: member.branchName,
    isSuperAdmin: member.isSuperAdmin,
    isBranchAdmin: member.isBranchAdmin,
    can_import_mortgages: member.canImportMortgages,
    canImportMortgages: member.canImportMortgages,
    isSuspended: member.isSuspended,
    suspendedReason: member.suspendedReason,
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
  };
}

export async function loadUnifiedDirectory(options?: {
  forceRefresh?: boolean;
  reconcile?: boolean;
  fallbackUsers?: any[];
}): Promise<UnifiedStaffMember[]> {
  const forceRefresh = Boolean(options?.forceRefresh);
  const reconcile = options?.reconcile !== false;

  if (forceRefresh) {
    invalidateUnifiedDirectoryCache();
  }

  return cachedPbRequest<UnifiedStaffMember[]>(
    UNIFIED_DIRECTORY_CACHE_KEY,
    async () => {
      let pbUsers: any[] = [];
      let pbUsersCount = 0;

      const usersFetchPromise = (async () => {
        try {
          const direct = await pb.collection('users').getFullList({ requestKey: null });
          if (Array.isArray(direct)) {
            pbUsers = direct;
            pbUsersCount = direct.length;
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
        }
      })();

      const employeesFetchPromise = safePbGetFullList<any>('employees', {
        sort: 'first_name',
        pageSize: 200,
        skipCache: forceRefresh,
      });

      const [, empRes] = await Promise.all([usersFetchPromise, employeesFetchPromise]);
      let empRows: any[] = !empRes.missingCollection && Array.isArray(empRes.data) ? empRes.data : [];

      if (pbUsersCount <= 1 && typeof window !== 'undefined') {
        try {
          const token = pb.authStore.token || '';
          const res = await fetch('/api/profiles', {
            headers: token ? { Authorization: `Bearer ${token}` } : undefined,
          });
          if (res.ok) {
            const json = await res.json().catch(() => null);
            if (Array.isArray(json?.data) && json.data.length > pbUsers.length) {
              const seen = new Set(
                pbUsers.map((u) => String(u?.email || u?.id || '').trim().toLowerCase()).filter(Boolean)
              );
              json.data.forEach((p: any) => {
                const k = String(p?.email || p?.id || '').trim().toLowerCase();
                if (k && !seen.has(k)) {
                  pbUsers.push(p);
                  seen.add(k);
                }
              });
            }
          }
        } catch {
          // ignore if /api/profiles unavailable
        }
      }

      if (pb.authStore.isValid && pb.authStore.record) {
        const selfRec: any = pb.authStore.record;
        const selfEmail = String(selfRec.email || '').trim().toLowerCase();
        const exists = pbUsers.some(
          (u) => u.id === selfRec.id || (selfEmail && String(u.email || '').trim().toLowerCase() === selfEmail)
        );
        if (!exists) {
          pbUsers.push(selfRec);
        }
      }

      if (reconcile && pbUsers.length > 0) {
        try {
          const rec = await reconcileUserEmployeeLinks(pbUsers, empRows);
          if (Array.isArray(rec.employees) && rec.employees.length > 0) {
            empRows = rec.employees;
          }
        } catch {
          // non-fatal link reconciliation
        }
      }

      return mergeUnifiedStaffRecords(pbUsers, empRows, {
        fallbackUsers: options?.fallbackUsers,
        localOverrides: readLocalHrOverrides(),
      });
    },
    15000,
    forceRefresh
  );
}
