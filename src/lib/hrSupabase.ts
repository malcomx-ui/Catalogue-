import {
  pb,
  isValidPocketBaseId,
  escapePbFilterValue,
  safePbGetFullList,
  safePbCreate,
  safePbUpdate,
  invalidatePbCache,
  isMissingCollectionError,
  formatPocketBaseError,
  writePocketBaseUserRecord,
} from './pocketbase';
import {
  findCanonicalLiveEmployee,
  findMatchingEmployee,
  emitStaffEmployeesUpdated,
  isPlaceholderFirmStaffName,
  isPlaceholderFirmStaffRecord,
  withEmployeeUpsertLock,
} from './staffEmployeeLink';
import {
  isDeletedUserMatch,
  readCachedUnifiedDirectory,
  readDeletedUsersLocally,
  readLocalHrOverrides,
} from './staffDirectory';
import {
  isOfficeBranchStationName,
  resolveCanonicalBranchMeta,
  resolveFirmDepartment,
} from './branchRegistry';
import {
  calculateUgandaWorkingDays,
  type PublicHolidayConfig,
} from '../utils/ugandaHolidays';
import {
  isPlaceholderRoleValue,
  resolveCanonicalRoleMeta,
  resolveRoleDisplayTitle,
  sanitizeRoleInputValue,
} from '../types';
import {
  isSystemUserAccount,
  canAccessApprovalsModule,
} from '../utils/permissions';
import {
  buildDobPersistencePayload,
  extractDobFromRecord,
} from '../utils/dob';
import {
  calculateWorkingDaysInYear,
  checkLeaveBalanceWarning,
  findMatchingInitialAllocation,
  getCurrentEatYear,
  getMatchingLeaveAdjustments,
  isAnnualLeaveType,
  loadInitialLeaveAllocations,
  loadLeaveBalanceAdjustments,
  loadLeaveTypes,
  loadLeaveYearSnapshots,
  readCachedInitialLeaveAllocations,
  readCachedLeaveBalanceAdjustments,
  validateLeaveDatesCurrentForward,
  type LeaveYearSnapshotRecord,
} from '../utils/leavePolicy';
import {
  checkActiveLeaveRequestRestriction,
  fetchLiveLeaveRequests,
  getLeaveDisplayStatus,
  getStaffLeaveBalances as getCanonicalStaffLeaveBalances,
  isLeaveFullyApproved,
  mergeLeaveRecordsDeterministic,
  normalizeLeaveRecord,
  resolveLeaveDateRange,
} from './leaveWorkflow';

/**
 * Shared authenticated PocketBase client for the HR Module.
 */
export const hrSupabase: any = pb;

export interface ActiveUser {
  id?: string | null;
  employeeId?: string | null;
  employee_id?: string | null;
  role?: string | null;
  roleId?: string | null;
  role_id?: string | null;
  email?: string | null;
  name?: string | null;
  branchId?: string | null;
  branchName?: string | null;
  isSuperAdmin?: boolean;
  is_super_admin?: boolean;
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
}

export interface HrSyncedEmployee {
  id: string;
  full_name?: string;
  first_name: string;
  last_name: string;
  email: string | null;
  phone_number: string | null;
  date_of_birth: string | null;
  role?: string | null;
  role_id?: string | null;
  role_title?: string | null;
  job_title: string | null;
  department: string | null;
  branch_id?: string | null;
  branch_name?: string | null;
  branch?: string | null;
  status: string;
  is_active?: boolean;
  created_at?: string;
  user_id?: string | null;
  is_employee?: boolean;
  has_user_account?: boolean;
  is_system_user?: boolean;
  is_level1_approver?: boolean;
  is_level2_approver?: boolean;
  is_final_approver?: boolean;
  can_approve_leave?: boolean;
  approverFlagsUpdatedAt?: string | null;
}

async function createHrEmployeeWithPruning(payload: Record<string, any>): Promise<any> {
  let attemptBody = { ...payload };
  let res = await safePbCreate<any>('employees', attemptBody);
  for (let i = 0; i < 8; i += 1) {
    if (!res.error || Number((res.error as any)?.status ?? (res.error as any)?.response?.code ?? 0) !== 400) {
      break;
    }
    const fieldErrors = (res.error as any)?.response?.data || (res.error as any)?.data?.data;
    if (!fieldErrors || typeof fieldErrors !== 'object') break;
    const rejectedKeys = Object.keys(fieldErrors).filter(
      (k) => k && !['full_name', 'first_name', 'last_name', 'email', 'can_approve_leave'].includes(k)
    );
    if (rejectedKeys.length === 0) break;
    const nextBody = { ...attemptBody };
    rejectedKeys.forEach((k) => delete nextBody[k]);
    attemptBody = nextBody;
    res = await safePbCreate<any>('employees', attemptBody);
  }
  if (res.error) throw res.error;
  return res.data;
}

async function updateHrEmployeeWithPruning(recordId: string, payload: Record<string, any>): Promise<any> {
  let attemptBody = { ...payload };
  let res = await safePbUpdate<any>('employees', recordId, attemptBody);
  for (let i = 0; i < 8; i += 1) {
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
  if (res.error) throw res.error;
  return res.data;
}

export interface SyncFirmUserDebugTraceItem {
  rawUser: Record<string, any>;
  rawEmptyFields: Array<{ field: string; value: any }>;
  intermediateMapping: {
    resolvedFullName: string;
    first_name: string;
    last_name: string;
    finalFullName: string;
    email: string | null;
    matchedExistingEmployeeId: string | null;
    willAttemptCreate: boolean;
    mappedRow: HrSyncedEmployee;
    intermediateEmptyFields: Array<{ field: string; value: any }>;
  };
  finalCreatePayload: Record<string, any> | null;
  finalPayloadEmptyFields: Array<{ field: string; value: any }>;
  createOutcome:
    | 'created'
    | 'updated_link'
    | 'skipped_existing'
    | 'skipped_non_employee'
    | 'skipped_missing_collection'
    | 'skipped_missing_email'
    | 'failed';
  createError?: string | null;
}

export interface SyncFirmUsersResult {
  success: boolean;
  source: 'auth.users' | 'profiles' | 'local';
  totalFetched: number;
  upsertedCount: number;
  employees: HrSyncedEmployee[];
  error?: string | null;
  debugTrace?: SyncFirmUserDebugTraceItem[];
}

const isValidId = isValidPocketBaseId;

function inspectEmptyOrBlankFields(obj: Record<string, any>): Array<{ field: string; value: any }> {
  return Object.entries(obj || {})
    .filter(([, val]) => val === undefined || val === null || (typeof val === 'string' && val.trim() === ''))
    .map(([field, value]) => ({ field, value }));
}

export function resolveEmployeeFullName(options: {
  full_name?: string | null;
  name?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  email?: string | null;
}): string {
  const combined = `${String(options.first_name || '').trim()} ${String(options.last_name || '').trim()}`.trim();
  const emailUsername = String(options.email || '').trim().split('@')[0] || '';
  const candidates = [options.full_name, options.name, combined, emailUsername];
  for (const candidate of candidates) {
    const clean = String(candidate || '').trim();
    if (clean && !isPlaceholderFirmStaffName(clean)) {
      return clean;
    }
  }
  return 'Staff Member';
}

function splitUserFullName(rawName?: string | null, email?: string | null): { first_name: string; last_name: string } {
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

function formatHrJobTitle(role?: string | null, roleTitle?: string | null, roleId?: string | null): string {
  return resolveRoleDisplayTitle(role, roleTitle, roleId, 'Firm Staff');
}

/**
 * Fetches all firm users from PocketBase `users` collection (+ optional fallbackUsers)
 * and synchronizes them into the HR module's `employees` collection while preserving
 * existing HR-specific fields such as date_of_birth, phone_number, department, and status.
 */
let syncFirmUsersWriteInFlight: Promise<SyncFirmUsersResult> | null = null;

export async function syncFirmUsersToHrModule(options?: {
  fallbackUsers?: any[];
  skipCache?: boolean;
  readOnly?: boolean;
}): Promise<SyncFirmUsersResult> {
  const skipCache = Boolean(options?.skipCache);
  const authRecord = pb.authStore.record as (ActiveUser & { roleTitle?: string | null }) | null;
  const readOnly =
    Boolean(options?.readOnly) ||
    Boolean(pb.authStore.isValid && authRecord && !isSuperAdminUser(authRecord) && isAnyFinanceAssistantUser(authRecord));

  if (!readOnly && syncFirmUsersWriteInFlight) {
    return syncFirmUsersWriteInFlight;
  }

  const runSync = async (): Promise<SyncFirmUsersResult> => {
  console.log('[HR Sync Debug] syncFirmUsersToHrModule() started', {
    skipCache,
    fallbackUsersCount: Array.isArray(options?.fallbackUsers) ? options.fallbackUsers.length : 0,
    fallbackUsersSample: Array.isArray(options?.fallbackUsers)
      ? options.fallbackUsers.map((u: any) => ({
          id: u?.id,
          email: u?.email,
          name: u?.name,
          full_name: u?.full_name,
          role: u?.role,
          branch: u?.branchName || u?.branch,
        }))
      : [],
    authStoreValid: pb.authStore.isValid,
    authStoreUser: pb.authStore.record
      ? {
          id: pb.authStore.record.id,
          email: pb.authStore.record.email,
          role: pb.authStore.record.role,
          is_super_admin: pb.authStore.record.is_super_admin,
        }
      : null,
  });

  try {
    if (skipCache) {
      invalidatePbCache('pb:list:users');
      invalidatePbCache('pb:page:users');
      invalidatePbCache('pb:list:employees');
      invalidatePbCache('pb:page:employees');
      console.log('[HR Sync Debug] Invalidated PocketBase users & employees list/page caches');
    }

    let pbUsersList: any[] = [];
    let pbUsersError: any = null;
    let pbUsersMissingCollection = false;

    try {
      pbUsersList = await pb.collection('users').getFullList({ requestKey: null });
    } catch (directErr: any) {
      const paginatedUsersRes = await safePbGetFullList('users', { pageSize: 200, skipCache: true });
      pbUsersList = Array.isArray(paginatedUsersRes.data) ? paginatedUsersRes.data : [];
      pbUsersError = paginatedUsersRes.error || directErr;
      pbUsersMissingCollection = Boolean(paginatedUsersRes.missingCollection);
    }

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

    if (typeof window !== 'undefined') {
      try {
        const token = pb.authStore.token || '';
        const res = await fetch('/api/profiles', {
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        });
        const ct = String(res.headers.get('content-type') || '').toLowerCase();
        if (res.ok && ct.includes('application/json')) {
          const json = await res.json().catch(() => null);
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
          if (Array.isArray(json?.data) && json.data.length > 0) {
            const validServerProfiles = json.data.filter(
              (p: any) =>
                p &&
                !isPlaceholderFirmStaffRecord(p) &&
                !isDeletedUserMatch(p, deletedEmailSet, deletedIdSet)
            );
            const serverByEmail = new Map<string, any>();
            const serverById = new Map<string, any>();
            validServerProfiles.forEach((p: any) => {
              if (p.id) serverById.set(String(p.id), p);
              const em = String(p.email || '').trim().toLowerCase();
              if (em) serverByEmail.set(em, p);
            });

            const matchedServerIds = new Set<string>();
            const matchedServerEmails = new Set<string>();
            pbUsersList = pbUsersList.map((pbUser: any) => {
              const em = String(pbUser?.email || '').trim().toLowerCase();
              const sp =
                (pbUser?.id ? serverById.get(String(pbUser.id)) : undefined) ||
                (em ? serverByEmail.get(em) : undefined);
              if (!sp) return pbUser;
              if (sp.id) matchedServerIds.add(String(sp.id));
              const spEm = String(sp.email || '').trim().toLowerCase();
              if (spEm) matchedServerEmails.add(spEm);
              const spMs = Date.parse(String(sp.updatedAt || sp.updated_at || '')) || 0;
              const spSuperAdminMs = Date.parse(String(sp.superAdminUpdatedAt || '')) || 0;
              const effectiveSpMs = Math.max(spMs, spSuperAdminMs);
              const pbMs = Date.parse(String(pbUser.updated || pbUser.updated_at || '')) || 0;
              const pbRoleLow = sanitizeRoleInputValue(pbUser.role).toLowerCase();
              const pbRoleIdLow = sanitizeRoleInputValue(pbUser.role_id || pbUser.roleId).toLowerCase();
              const pbTitleLow = sanitizeRoleInputValue(pbUser.role_title || pbUser.roleTitle).toLowerCase();
              const pbIsDefaultRole =
                (!pbRoleLow || pbRoleLow === 'lawyer' || pbRoleLow === 'staff' || pbRoleLow === 'user') &&
                (!pbRoleIdLow || pbRoleIdLow === 'role-advocate' || pbRoleIdLow === 'lawyer') &&
                (!pbTitleLow || pbTitleLow === 'litigation advocate' || pbTitleLow === 'advocate');
              const spRoleLow = sanitizeRoleInputValue(sp.role).toLowerCase();
              const spRoleIdLow = sanitizeRoleInputValue(sp.role_id || sp.roleId).toLowerCase();
              const spTitleLow = sanitizeRoleInputValue(sp.role_title || sp.roleTitle).toLowerCase();
              const spHasNonDefaultRole =
                (Boolean(spRoleLow) && spRoleLow !== 'lawyer' && spRoleLow !== 'staff' && spRoleLow !== 'user') ||
                (Boolean(spRoleIdLow) && spRoleIdLow !== 'role-advocate' && spRoleIdLow !== 'lawyer') ||
                (Boolean(spTitleLow) && spTitleLow !== 'litigation advocate' && spTitleLow !== 'advocate');
              const spFlagMs = Date.parse(String(sp.approverFlagsUpdatedAt || '')) || 0;
              const pbMissingApproverFlags =
                pbUser.is_level1_approver === undefined &&
                pbUser.is_level2_approver === undefined &&
                pbUser.is_final_approver === undefined;
              const shouldMergeApproverFlags =
                spFlagMs > 0 ||
                pbMissingApproverFlags ||
                effectiveSpMs >= pbMs - 5000;
              const preferServerRole = Boolean(
                (spSuperAdminMs > 0 && spSuperAdminMs >= pbMs - 5000) ||
                  effectiveSpMs >= pbMs - 5000 ||
                  (pbIsDefaultRole && spHasNonDefaultRole) ||
                  (!pbUser.role_id && sp.role_id) ||
                  (!pbUser.role_title && sp.role_title)
              );
              if (preferServerRole || shouldMergeApproverFlags) {
                return {
                  ...pbUser,
                  ...(preferServerRole
                    ? {
                        role: sp.role || pbUser.role,
                        role_id: sp.role_id || pbUser.role_id,
                        role_title: sp.role_title || pbUser.role_title,
                        is_super_admin: sp.is_super_admin ?? pbUser.is_super_admin,
                        is_branch_admin: sp.is_branch_admin ?? pbUser.is_branch_admin,
                        branch_id: sp.branch_id || pbUser.branch_id,
                        branch_name:
                          sp.branch_name ||
                          sp.branchName ||
                          sp.branch ||
                          pbUser.branch_name ||
                          pbUser.branchName ||
                          pbUser.branch,
                      }
                    : {}),
                  ...(shouldMergeApproverFlags
                    ? {
                        is_level1_approver:
                          sp.is_level1_approver ?? sp.isLevel1Approver ?? pbUser.is_level1_approver,
                        is_level2_approver:
                          sp.is_level2_approver ?? sp.isLevel2Approver ?? pbUser.is_level2_approver,
                        is_final_approver:
                          sp.is_final_approver ?? sp.isFinalApprover ?? pbUser.is_final_approver,
                        ...(sp.can_approve_leave !== undefined || sp.canApproveLeave !== undefined
                          ? { can_approve_leave: Boolean(sp.can_approve_leave ?? sp.canApproveLeave) }
                          : {}),
                        ...(sp.approverFlagsUpdatedAt
                          ? { approverFlagsUpdatedAt: sp.approverFlagsUpdatedAt }
                          : {}),
                      }
                    : {}),
                  ...(sp.superAdminUpdatedAt ? { superAdminUpdatedAt: sp.superAdminUpdatedAt } : {}),
                  updatedAt: sp.updatedAt || pbUser.updatedAt,
                };
              }
              return pbUser;
            });

            validServerProfiles.forEach((sp: any) => {
              const spId = String(sp.id || '').trim();
              const spEm = String(sp.email || '').trim().toLowerCase();
              if ((spId && matchedServerIds.has(spId)) || (spEm && matchedServerEmails.has(spEm))) {
                return;
              }
              pbUsersList.push(sp);
              if (spId) matchedServerIds.add(spId);
              if (spEm) matchedServerEmails.add(spEm);
            });
          }
        }
      } catch {
        // ignore if /api/profiles unavailable
      }
    }

    if (deletedEmailSet.size > 0 || deletedIdSet.size > 0) {
      pbUsersList = pbUsersList.filter((p: any) => !isDeletedUserMatch(p, deletedEmailSet, deletedIdSet));
    }

    const usersRes = {
      data: pbUsersList,
      error: pbUsersList.length > 0 ? null : pbUsersError,
      missingCollection: pbUsersMissingCollection,
    };

    const existingRes = await safePbGetFullList<HrSyncedEmployee>('employees', {
      pageSize: 200,
      skipCache,
    });
    let existingEmployeesReadOk = Boolean(!existingRes.error && !existingRes.missingCollection);
    if (
      (!Array.isArray(existingRes.data) || existingRes.data.length <= 2 || existingRes.error) &&
      !existingRes.missingCollection
    ) {
      try {
        const directEmps = await pb.collection('employees').getFullList<HrSyncedEmployee>({
          batch: 200,
          requestKey: null,
        });
        if (Array.isArray(directEmps)) {
          const currentRows = Array.isArray(existingRes.data) ? [...existingRes.data] : [];
          const seenIds = new Set(currentRows.map((r: any) => String(r?.id || '').trim()).filter(Boolean));
          directEmps.forEach((item: any) => {
            const id = String(item?.id || '').trim();
            if (id && seenIds.has(id)) return;
            currentRows.push(item as HrSyncedEmployee);
            if (id) seenIds.add(id);
          });
          if (currentRows.length > 0) {
            existingRes.data = currentRows;
          }
          existingRes.error = null;
          existingEmployeesReadOk = true;
        }
      } catch {
        // keep safePbGetFullList result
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
            existingEmployeesReadOk = true;
          }
          if (Array.isArray(json?.data) && json.data.length > 0) {
            const currentRows = Array.isArray(existingRes.data) ? [...existingRes.data] : [];
            json.data.forEach((item: any) => {
              if (!item || isDeletedUserMatch(item, deletedEmailSet, deletedIdSet)) return;
              const id = String(item.id || '').trim();
              const uid = String(item.user_id || '').trim();
              const em = String(item.email || '').trim().toLowerCase();
              const matchIdx = currentRows.findIndex(
                (r: any) =>
                  (id && String(r?.id || '').trim() === id) ||
                  (uid && String(r?.user_id || '').trim() === uid) ||
                  (em && String(r?.email || '').trim().toLowerCase() === em)
              );
              if (matchIdx >= 0) {
                const existingRow: any = currentRows[matchIdx];
                const itemUpdatedMs = Date.parse(String(item.updated || item.updated_at || '')) || 0;
                const existingUpdatedMs = Date.parse(String(existingRow?.updated || existingRow?.updated_at || '')) || 0;
                const preferServerItem = itemUpdatedMs > 0 && itemUpdatedMs >= existingUpdatedMs - 5000;
                const cleanItemJobTitle = sanitizeRoleInputValue(item.job_title);
                const cleanExistingJobTitle = sanitizeRoleInputValue(existingRow?.job_title);
                const branchRoleFill: Record<string, any> = {};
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
                if (serverFlagMs >= existingFlagMs && (serverFlagMs > 0 || existingMissingFlags)) {
                  const preserveExistingCan =
                    existingHasExplicitCan &&
                    !(serverFlagMs > 0 && serverFlagMs >= existingUpdatedMs - 5000);
                  currentRows[matchIdx] = {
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
                    ...(!preserveExistingCan &&
                    (item.can_approve_leave !== undefined || item.canApproveLeave !== undefined)
                      ? { can_approve_leave: Boolean(item.can_approve_leave ?? item.canApproveLeave) }
                      : {}),
                    ...(item.approverFlagsUpdatedAt
                      ? { approverFlagsUpdatedAt: item.approverFlagsUpdatedAt }
                      : {}),
                  };
                } else if (Object.keys(branchRoleFill).length > 0) {
                  currentRows[matchIdx] = {
                    ...existingRow,
                    ...branchRoleFill,
                  };
                }
                return;
              }
              currentRows.push(item as HrSyncedEmployee);
            });
            existingRes.data = currentRows;
          }
        }
      } catch {
        // ignore if /api/hr/employees is unavailable
      }
    }

    console.log('[HR Sync Debug] Step 1 - PocketBase users retrieval result:', {
      count: Array.isArray(usersRes.data) ? usersRes.data.length : 0,
      missingCollection: Boolean(usersRes.missingCollection),
      error: usersRes.error
        ? {
            status: usersRes.error?.status ?? usersRes.error?.response?.code,
            message: formatPocketBaseError(usersRes.error),
            raw: usersRes.error?.response || usersRes.error,
          }
        : null,
      records: Array.isArray(usersRes.data)
        ? usersRes.data.map((p: any) => ({
            id: p?.id,
            email: p?.email,
            full_name: p?.full_name,
            name: p?.name,
            role: p?.role,
            role_title: p?.role_title,
            branch_name: p?.branch_name,
            branch: p?.branch,
            is_suspended: p?.is_suspended,
          }))
        : [],
    });

    console.log('[HR Sync Debug] Step 2 - PocketBase existing employees retrieval result:', {
      count: Array.isArray(existingRes.data) ? existingRes.data.length : 0,
      missingCollection: Boolean(existingRes.missingCollection),
      error: existingRes.error
        ? {
            status: existingRes.error?.status ?? existingRes.error?.response?.code,
            message: formatPocketBaseError(existingRes.error),
            raw: existingRes.error?.response || existingRes.error,
          }
        : null,
      records: Array.isArray(existingRes.data)
        ? existingRes.data.map((e: any) => ({
            id: e?.id,
            email: e?.email,
            full_name: e?.full_name,
            first_name: e?.first_name,
            last_name: e?.last_name,
            status: e?.status,
          }))
        : [],
    });

    const byEmail = new Map<string, any>();
    const withoutEmail: any[] = [];

    if (Array.isArray(usersRes.data)) {
      usersRes.data.forEach((p: any) => {
        if (!p || isPlaceholderFirmStaffRecord(p) || isDeletedUserMatch(p, deletedEmailSet, deletedIdSet)) return;
        const emailKey = String(p?.email || '').trim().toLowerCase();
        if (emailKey) {
          byEmail.set(emailKey, p);
        } else if (p?.id) {
          withoutEmail.push(p);
        }
      });
    }

    if (Array.isArray(options?.fallbackUsers)) {
      options.fallbackUsers.forEach((u: any) => {
        if (!u || isPlaceholderFirmStaffRecord(u) || isDeletedUserMatch(u, deletedEmailSet, deletedIdSet)) return;
        const emailKey = String(u?.email || '').trim().toLowerCase();
        if (emailKey && !byEmail.has(emailKey)) {
          const resolvedFullName = resolveEmployeeFullName({
            full_name: u.full_name,
            name: u.name,
            email: u.email,
          });
          console.log('[HR Sync Debug] Merging fallbackUser missing from PB usersRes:', {
            emailKey,
            id: u?.id,
            rawName: u?.name,
            rawFullName: u?.full_name,
            resolvedFullName,
          });
          byEmail.set(emailKey, {
            id: u.id,
            full_name: resolvedFullName,
            email: u.email,
            phone: u.phone || null,
            role: u.role,
            role_id: u.roleId || u.role_id || null,
            role_title: u.roleTitle || u.title || null,
            branch_id: u.branchId || u.branch_id || null,
            branch_name: u.branchName || u.branch || null,
            is_suspended: Boolean(u.isSuspended || u.isActive === false),
            ...(u.isLevel1Approver !== undefined || u.is_level1_approver !== undefined
              ? { is_level1_approver: Boolean(u.isLevel1Approver ?? u.is_level1_approver) }
              : {}),
            ...(u.isLevel2Approver !== undefined || u.is_level2_approver !== undefined
              ? { is_level2_approver: Boolean(u.isLevel2Approver ?? u.is_level2_approver) }
              : {}),
            ...(u.isFinalApprover !== undefined || u.is_final_approver !== undefined
              ? { is_final_approver: Boolean(u.isFinalApprover ?? u.is_final_approver) }
              : {}),
            ...(u.canApproveLeave !== undefined || u.can_approve_leave !== undefined
              ? { can_approve_leave: Boolean(u.canApproveLeave ?? u.can_approve_leave) }
              : {}),
            ...(u.approverFlagsUpdatedAt ? { approverFlagsUpdatedAt: u.approverFlagsUpdatedAt } : {}),
          });
        }
      });
    }

    const firmUsers = [...Array.from(byEmail.values()), ...withoutEmail];
    const localOverrides = readLocalHrOverrides();
    const existingEmployees: HrSyncedEmployee[] = Array.isArray(existingRes.data)
      ? existingRes.data
          .filter(
            (e: any) =>
              e &&
              !isPlaceholderFirmStaffRecord(e) &&
              !isDeletedUserMatch(e, deletedEmailSet, deletedIdSet)
          )
          .map((e: any) => {
          const fallbackNames = splitUserFullName(e.full_name || e.name, e.email);
          const first_name = String(e.first_name || '').trim() || fallbackNames.first_name;
          const last_name = String(e.last_name || '').trim() || fallbackNames.last_name;
          const full_name = resolveEmployeeFullName({
            full_name: e.full_name,
            name: e.name,
            first_name,
            last_name,
            email: e.email,
          });
          const linkedUid = String(e.user_id || e.userId || '').trim() || null;
          const hasSys =
            e.has_user_account !== undefined
              ? Boolean(e.has_user_account)
              : e.is_system_user !== undefined
              ? Boolean(e.is_system_user)
              : Boolean(linkedUid);
          return {
            ...e,
            full_name,
            first_name,
            last_name,
            created_at: e.created_at || e.created,
            user_id: linkedUid,
            is_employee: e.is_employee !== undefined ? Boolean(e.is_employee) : true,
            has_user_account: hasSys,
            is_system_user: e.is_system_user !== undefined ? Boolean(e.is_system_user) : hasSys,
          };
        })
      : [];

    const existingById = new Map<string, HrSyncedEmployee>();
    const existingByUserId = new Map<string, HrSyncedEmployee>();
    const existingByEmail = new Map<string, HrSyncedEmployee>();
    // Prefer linked + most recently updated employee record when indexing canonical lookup maps
    const sortedExistingEmployees = [...existingEmployees].sort((a, b) => {
      const aLinked = isValidId(String(a.user_id || '')) ? 1 : 0;
      const bLinked = isValidId(String(b.user_id || '')) ? 1 : 0;
      if (bLinked !== aLinked) return bLinked - aLinked;
      const aMs = Date.parse(String((a as any).updated || (a as any).updated_at || '')) || 0;
      const bMs = Date.parse(String((b as any).updated || (b as any).updated_at || '')) || 0;
      return bMs - aMs;
    });
    sortedExistingEmployees.forEach((emp) => {
      if (emp.id && !existingById.has(emp.id)) existingById.set(emp.id, emp);
      if (emp.user_id && !existingByUserId.has(String(emp.user_id))) {
        existingByUserId.set(String(emp.user_id), emp);
      }
      const normEmpEmail = emp.email ? emp.email.trim().toLowerCase() : '';
      if (normEmpEmail && !existingByEmail.has(normEmpEmail)) {
        existingByEmail.set(normEmpEmail, emp);
      }
    });

    const employeesCollectionMissing = Boolean(existingRes.missingCollection);
    let upsertedCount = 0;
    let firstSyncError: string | null = null;

    console.log('[HR Sync Debug] Step 3 - Combined firmUsers to transform:', {
      firmUsersCount: firmUsers.length,
      existingEmployeesCount: existingEmployees.length,
      employeesCollectionMissing,
      emails: firmUsers.map((u: any) => u?.email || u?.id),
    });

    const mappedRows: HrSyncedEmployee[] = [];
    const debugTrace: SyncFirmUserDebugTraceItem[] = [];

    for (const u of firmUsers) {
      if (!u || isPlaceholderFirmStaffRecord(u)) continue;
      if (!isValidId(String(u?.id || '')) && !u?.email) {
        console.log('[HR Sync Debug] Skipping invalid user entry (missing valid id & email):', u);
        continue;
      }

      const rawUserSnapshot = {
        id: u?.id,
        email: u?.email,
        full_name: u?.full_name,
        name: u?.name,
        username: u?.username,
        phone: u?.phone,
        role: u?.role,
        role_title: u?.role_title,
        branch: u?.branch,
        branch_name: u?.branch_name,
        is_suspended: u?.is_suspended,
        is_employee: u?.is_employee,
        employee_id: u?.employee_id || u?.employeeId,
      };
      const rawEmptyFields = inspectEmptyOrBlankFields(rawUserSnapshot);

      console.log('[HR Sync Debug] Step 4a - Incoming RAW user data from PocketBase:', {
        full_name: u?.full_name,
        name: u?.name,
        email: u?.email,
        is_employee: u?.is_employee,
        employee_id: u?.employee_id || u?.employeeId,
        rawEmptyFields,
        rawUser: u,
      });

      const email = u?.email ? String(u.email).trim() : null;
      const emailKey = email ? email.toLowerCase() : '';
      const validUserId = isValidId(String(u?.id || '')) ? String(u.id) : null;
      const existing =
        findMatchingEmployee(existingEmployees, {
          employeeId: u?.employee_id || u?.employeeId,
          userId: validUserId,
          email: emailKey,
        }) ||
        (validUserId ? existingByUserId.get(validUserId) || existingById.get(validUserId) : undefined) ||
        (emailKey ? existingByEmail.get(emailKey) : undefined);

      // Every PocketBase `users` account maps to a linked HR `employees` record (`is_employee: true`, `is_system_user: true`),
      // regardless of uninitialized PocketBase boolean defaults (`false`) on existing accounts.
      const userIsEmployeeFlag = true;

      const resolvedFullName = (
        u.full_name ||
        u.name ||
        email?.split('@')[0] ||
        'Unassigned Staff'
      ).trim() || 'Unassigned Staff';
      const { first_name, last_name } = splitUserFullName(resolvedFullName, email);

      const finalFirstName = String(existing?.first_name || '').trim() || first_name;
      const finalLastName = String(existing?.last_name || '').trim() || last_name;
      const finalFullName = resolveEmployeeFullName({
        full_name: existing?.full_name || resolvedFullName,
        first_name: finalFirstName,
        last_name: finalLastName,
        email,
      });

      const ov =
        (emailKey ? localOverrides[emailKey] : undefined) ||
        (existing?.id ? localOverrides[String(existing.id).trim().toLowerCase()] : undefined) ||
        (validUserId ? localOverrides[validUserId.toLowerCase()] : undefined) ||
        {};
      const ovUpdatedMs = Date.parse(String(ov?.updated_at || ov?.updatedAt || '')) || 0;
      const pbUpdatedMs = Date.parse(String(u?.updatedAt || u?.updated || u?.updated_at || '')) || 0;
      const existingUpdatedMs =
        Date.parse(String((existing as any)?.updated || (existing as any)?.updated_at || '')) || 0;

      const rawUserRole = sanitizeRoleInputValue(u?.role);
      const rawUserRoleId = sanitizeRoleInputValue(u?.role_id || u?.roleId);
      const rawUserRoleTitle = sanitizeRoleInputValue(u?.role_title || u?.roleTitle);
      const rawOvRole = sanitizeRoleInputValue(ov?.role);
      const rawOvRoleId = sanitizeRoleInputValue(ov?.role_id || ov?.roleId);
      const rawOvTitle = sanitizeRoleInputValue(ov?.role_title || ov?.roleTitle);
      const rawEmpRole = sanitizeRoleInputValue((existing as any)?.role);
      const rawEmpRoleId = sanitizeRoleInputValue((existing as any)?.role_id || (existing as any)?.roleId);
      const rawEmpTitle = sanitizeRoleInputValue((existing as any)?.role_title);

      const userHasExplicitRole = Boolean(
        rawUserRoleId ||
          rawUserRoleTitle ||
          (rawUserRole && !['lawyer'].includes(rawUserRole.toLowerCase()))
      );
      const empHasExplicitRole = Boolean(rawEmpRoleId || rawEmpRole || rawEmpTitle);
      const ovHasRole = Boolean(rawOvRole || rawOvRoleId || rawOvTitle);
      const preferOvRole =
        ovHasRole &&
        (ovUpdatedMs >= Math.max(pbUpdatedMs, existingUpdatedMs) - 5000 ||
          (!userHasExplicitRole && !empHasExplicitRole));
      const preferExistingEmpRole = Boolean(
        !preferOvRole &&
          existing &&
          empHasExplicitRole &&
          ((existingUpdatedMs > 0 && existingUpdatedMs > pbUpdatedMs + 2000) ||
            (!userHasExplicitRole && !rawUserRole))
      );

      const effectiveRole = preferOvRole
        ? (rawOvRole || (preferExistingEmpRole ? rawEmpRole : rawUserRole) || rawUserRole)
        : preferExistingEmpRole
        ? (rawEmpRole || rawUserRole || rawOvRole)
        : (rawUserRole || rawEmpRole || rawOvRole);
      const effectiveRoleId = preferOvRole
        ? (rawOvRoleId || (preferExistingEmpRole ? rawEmpRoleId : rawUserRoleId) || rawUserRoleId)
        : preferExistingEmpRole
        ? (rawEmpRoleId || rawUserRoleId || rawOvRoleId)
        : (rawUserRoleId || rawEmpRoleId || rawOvRoleId);
      const effectiveRoleTitle = preferOvRole
        ? (rawOvTitle || (preferExistingEmpRole ? rawEmpTitle : rawUserRoleTitle) || rawUserRoleTitle)
        : preferExistingEmpRole
        ? (rawEmpTitle || rawUserRoleTitle || rawOvTitle)
        : (rawUserRoleTitle || rawOvTitle || rawEmpTitle);
      const effectiveIsSuper = preferOvRole
        ? Boolean(ov.is_super_admin ?? u.is_super_admin)
        : Boolean(u.is_super_admin ?? ov.is_super_admin);

      const roleMeta = resolveCanonicalRoleMeta(
        effectiveRole,
        effectiveRoleId,
        effectiveIsSuper,
        emailKey,
        effectiveRoleTitle
      );
      const resolvedRoleLabel = roleMeta.isCustom
        ? formatHrJobTitle(roleMeta.role, effectiveRoleTitle, roleMeta.roleId)
        : resolveRoleDisplayTitle(roleMeta.role, effectiveRoleTitle || roleMeta.roleTitle, roleMeta.roleId);
      const preservedJobTitle = (() => {
        if (ov && ('job_title' in ov || 'jobTitle' in ov) && ovUpdatedMs >= Math.max(pbUpdatedMs, existingUpdatedMs) - 5000) {
          return sanitizeRoleInputValue(ov.job_title ?? (ov as any).jobTitle) || '';
        }
        if (existing && existingUpdatedMs > pbUpdatedMs + 2000 && 'job_title' in existing) {
          return sanitizeRoleInputValue(existing.job_title ?? (existing as any).title ?? (existing as any).position) || '';
        }
        if (pbUpdatedMs > existingUpdatedMs + 2000 && ('job_title' in u || 'jobTitle' in u)) {
          return sanitizeRoleInputValue(u.job_title ?? u.jobTitle) || '';
        }
        return (
          sanitizeRoleInputValue(
            ov?.job_title ||
              (ov as any)?.title ||
              (ov as any)?.position ||
              existing?.job_title ||
              (existing as any)?.jobTitle ||
              (existing as any)?.title ||
              (existing as any)?.position ||
              u?.job_title ||
              u?.jobTitle ||
              u?.title ||
              u?.position
          ) || ''
        );
      })();
      const rawSyncedDeptCandidate = String(
        (ov as any)?.department !== undefined
          ? (ov as any).department
          : (existing?.department ?? (u as any)?.department ?? '')
      ).trim();
      const resolvedSyncedDept =
        rawSyncedDeptCandidate &&
        !isPlaceholderRoleValue(rawSyncedDeptCandidate) &&
        !isOfficeBranchStationName(rawSyncedDeptCandidate)
          ? resolveFirmDepartment(rawSyncedDeptCandidate, preservedJobTitle)
          : null;
      const preferExistingEmpFields = Boolean(
        existing && existingUpdatedMs > 0 && existingUpdatedMs >= pbUpdatedMs - 5000
      );

      const preferOvBranch = Boolean(ov?.branch_id || ov?.branch_name || ov?.branchName || ov?.branch) && ovUpdatedMs >= pbUpdatedMs - 5000;
      const legacyExistingDeptBranch =
        isOfficeBranchStationName(existing?.department) ? String(existing?.department || '').trim() : '';
      const rawEffectiveBranchId = preferOvBranch
        ? (ov.branch_id || ov.branchId || u.branch_id || u.branchId || (existing as any)?.branch_id)
        : preferExistingEmpFields && ((existing as any)?.branch_id || (existing as any)?.branch_name || (existing as any)?.branch)
        ? ((existing as any)?.branch_id || u.branch_id || u.branchId || ov.branch_id)
        : (u.branch_id || u.branchId || ov.branch_id || (existing as any)?.branch_id);
      const rawEffectiveBranchName = preferOvBranch
        ? (ov.branch_name || ov.branchName || ov.branch || u.branch_name || u.branchName || u.branch || (existing as any)?.branch_name || (existing as any)?.branch || legacyExistingDeptBranch || '')
        : preferExistingEmpFields && ((existing as any)?.branch_name || (existing as any)?.branch || legacyExistingDeptBranch)
        ? ((existing as any)?.branch_name || (existing as any)?.branch || legacyExistingDeptBranch)
        : (u.branch_name || u.branchName || u.branch || (existing as any)?.branch_name || (existing as any)?.branch || ov.branch_name || ov.branchName || ov.branch || legacyExistingDeptBranch || '');
      const effectiveBranchMeta = resolveCanonicalBranchMeta(
        rawEffectiveBranchId || null,
        rawEffectiveBranchName || null
      );

      const row: HrSyncedEmployee = {
        id: String(existing?.id || u.id || `hr-${emailKey || Date.now()}`),
        full_name: finalFullName,
        first_name: finalFirstName,
        last_name: finalLastName,
        email: email || existing?.email || null,
        phone_number: existing?.phone_number || (u.phone ? String(u.phone).trim() : null),
        date_of_birth: extractDobFromRecord(existing, u),
        role: roleMeta.role,
        role_id: roleMeta.roleId,
        role_title: resolvedRoleLabel,
        job_title: preservedJobTitle || null,
        department: resolvedSyncedDept,
        branch_id: effectiveBranchMeta.id,
        branch_name: effectiveBranchMeta.name,
        ...(() => {
          const exStatusRaw = String(existing?.status || '').trim();
          const exStatusLower = exStatusRaw.toLowerCase();
          const exUpdatedMs = Date.parse(String((existing as any)?.updated || (existing as any)?.updated_at || '')) || 0;
          const uSuspended = Boolean(u.is_suspended ?? u.isSuspended);
          const resolvedStatus = (() => {
            if (ovUpdatedMs >= Math.max(pbUpdatedMs, exUpdatedMs) - 5000 && (ov.status || ov.is_active !== undefined || ov.is_suspended !== undefined)) {
              if (ov.is_suspended === true || ov.is_active === false || String(ov.status || '').trim().toLowerCase() === 'inactive') {
                return 'Inactive';
              }
              return String(ov.status || '').trim() || 'Active';
            }
            if (pbUpdatedMs > exUpdatedMs + 2000 && u.is_suspended !== undefined) {
              return uSuspended ? 'Inactive' : 'Active';
            }
            if (existing?.is_active === false || exStatusLower === 'inactive') {
              return 'Inactive';
            }
            if (exStatusLower === 'terminated') return 'Terminated';
            if (uSuspended) return 'Inactive';
            return exStatusRaw || 'Active';
          })();
          const resolvedActive = !['inactive', 'terminated'].includes(resolvedStatus.toLowerCase());
          return {
            status: resolvedStatus,
            is_active: resolvedActive,
          };
        })(),
        created_at: existing?.created_at || u.created,
        user_id: validUserId || existing?.user_id || null,
        is_employee: true,
        has_user_account: true,
        is_system_user: true,
        ...(() => {
          const exMs = Date.parse(String((existing as any)?.approverFlagsUpdatedAt || '')) || 0;
          const uMs = Date.parse(String((u as any)?.approverFlagsUpdatedAt || '')) || 0;
          const exUpdatedMs = Date.parse(String((existing as any)?.updated || (existing as any)?.updated_at || '')) || 0;
          const rawL1 =
            uMs > exMs
              ? Boolean(u.is_level1_approver ?? u.isLevel1Approver ?? (existing as any)?.is_level1_approver)
              : exMs > uMs
              ? Boolean((existing as any)?.is_level1_approver ?? u.is_level1_approver ?? u.isLevel1Approver)
              : Boolean((existing as any)?.is_level1_approver ?? u.is_level1_approver ?? u.isLevel1Approver);
          const rawL2 =
            uMs > exMs
              ? Boolean(u.is_level2_approver ?? u.isLevel2Approver ?? (existing as any)?.is_level2_approver)
              : exMs > uMs
              ? Boolean((existing as any)?.is_level2_approver ?? u.is_level2_approver ?? u.isLevel2Approver)
              : Boolean((existing as any)?.is_level2_approver ?? u.is_level2_approver ?? u.isLevel2Approver);
          const rawFinal =
            uMs > exMs
              ? Boolean(u.is_final_approver ?? u.isFinalApprover ?? (existing as any)?.is_final_approver)
              : exMs > uMs
              ? Boolean((existing as any)?.is_final_approver ?? u.is_final_approver ?? u.isFinalApprover)
              : Boolean((existing as any)?.is_final_approver ?? u.is_final_approver ?? u.isFinalApprover);
          const existingExplicitCan =
            typeof (existing as any)?.can_approve_leave === 'boolean'
              ? (existing as any).can_approve_leave
              : undefined;
          const userExplicitCan =
            typeof u.can_approve_leave === 'boolean'
              ? u.can_approve_leave
              : typeof u.canApproveLeave === 'boolean'
              ? u.canApproveLeave
              : undefined;
          const resolvedCanApprove =
            existingExplicitCan !== undefined
              ? uMs > exMs && uMs >= exUpdatedMs - 5000 && userExplicitCan !== undefined
                ? userExplicitCan
                : existingExplicitCan
              : userExplicitCan !== undefined
              ? userExplicitCan
              : Boolean(rawL1 || rawL2 || rawFinal);
          const hydrateAllTrue = resolvedCanApprove === true && !rawL1 && !rawL2 && !rawFinal;
          return {
            can_approve_leave: resolvedCanApprove,
            is_level1_approver: resolvedCanApprove === false ? false : hydrateAllTrue ? true : rawL1,
            is_level2_approver: resolvedCanApprove === false ? false : hydrateAllTrue ? true : rawL2,
            is_final_approver: resolvedCanApprove === false ? false : hydrateAllTrue ? true : rawFinal,
            ...((existing as any)?.approverFlagsUpdatedAt || (u as any)?.approverFlagsUpdatedAt
              ? {
                  approverFlagsUpdatedAt:
                    uMs > exMs
                      ? (u as any)?.approverFlagsUpdatedAt
                      : (existing as any)?.approverFlagsUpdatedAt || (u as any)?.approverFlagsUpdatedAt,
                }
              : {}),
          };
        })(),
      };

      const intermediateEmptyFields = inspectEmptyOrBlankFields(row);
      const willAttemptCreate = Boolean(
        !readOnly &&
          existingEmployeesReadOk &&
          !existing &&
          !employeesCollectionMissing &&
          (emailKey || validUserId) &&
          userIsEmployeeFlag
      );

      console.log('[HR Sync Debug] Step 4b - Intermediate mapping object:', {
        full_name: row.full_name,
        first_name: row.first_name,
        last_name: row.last_name,
        email: row.email,
        user_id: row.user_id,
        matchedExistingEmployeeId: existing?.id || null,
        willAttemptCreate,
        intermediateEmptyFields,
        mappedRow: row,
      });

      let finalCreatePayload: Record<string, any> | null = null;
      let finalPayloadEmptyFields: Array<{ field: string; value: any }> = [];
      let createOutcome: SyncFirmUserDebugTraceItem['createOutcome'] = existing
        ? 'skipped_existing'
        : !userIsEmployeeFlag
        ? 'skipped_non_employee'
        : employeesCollectionMissing
        ? 'skipped_missing_collection'
        : 'skipped_missing_email';
      let createErrorMsg: string | null = null;

      if (willAttemptCreate) {
        finalCreatePayload = {
          full_name: finalFullName,
          first_name: row.first_name,
          last_name: row.last_name,
          email: emailKey || null,
          phone_number: row.phone_number,
          ...buildDobPersistencePayload(row.date_of_birth),
          role: roleMeta.role,
          role_id: roleMeta.roleId,
          role_title: resolvedRoleLabel,
          ...(row.job_title ? { job_title: row.job_title } : {}),
          ...(row.branch_id ? { branch_id: row.branch_id } : {}),
          ...(row.branch_name ? { branch_name: row.branch_name } : {}),
          department: row.department,
          status: row.status,
          user_id: validUserId,
          is_employee: true,
          has_user_account: true,
          is_system_user: true,
        };
        finalPayloadEmptyFields = inspectEmptyOrBlankFields(finalCreatePayload);

        console.log('[HR Sync Debug] Step 5a - Final payload BEFORE sending to employees collection:', {
          full_name: finalCreatePayload.full_name,
          email: finalCreatePayload.email,
          first_name: finalCreatePayload.first_name,
          last_name: finalCreatePayload.last_name,
          user_id: finalCreatePayload.user_id,
          emptyOrNullFields: finalPayloadEmptyFields,
          payload: finalCreatePayload,
        });
        try {
          await withEmployeeUpsertLock(async () => {
            const liveCheck = await findCanonicalLiveEmployee({
              employeeId: u?.employee_id || u?.employeeId,
              userId: validUserId,
              email: emailKey,
            });
            if (!liveCheck.ok) {
              createOutcome = 'skipped_existing';
              return;
            }
            if (liveCheck.match?.id) {
              const matchedLive = liveCheck.match;
              const matchedLiveId = String(matchedLive.id);
              const linkPatch: Record<string, any> = {
                full_name: String(matchedLive.full_name || '').trim() || finalFullName,
                first_name: String(matchedLive.first_name || '').trim() || row.first_name,
                last_name: String(matchedLive.last_name || '').trim() || row.last_name,
                role: roleMeta.role,
                role_id: roleMeta.roleId,
                role_title: resolvedRoleLabel,
                ...(sanitizeRoleInputValue(matchedLive.job_title) && !isPlaceholderRoleValue(matchedLive.job_title)
                  ? {}
                  : row.job_title
                  ? { job_title: row.job_title }
                  : {}),
                is_employee: true,
                has_user_account: true,
                is_system_user: true,
                ...(validUserId ? { user_id: validUserId } : {}),
                ...(emailKey ? { email: emailKey } : {}),
              };
              await updateHrEmployeeWithPruning(matchedLiveId, linkPatch).catch(() => null);
              row.id = matchedLiveId;
              row.email = emailKey || matchedLive.email || row.email || null;
              createOutcome = 'updated_link';
              existingEmployees.push(row);
              existingById.set(row.id, row);
              if (validUserId) existingByUserId.set(validUserId, row);
              if (emailKey) existingByEmail.set(emailKey, row);
              if (validUserId && String(u?.employee_id || '') !== row.id) {
                await writePocketBaseUserRecord(
                  (p) => pb.collection('users').update(validUserId, p),
                  {
                    employee_id: row.id,
                    is_employee: true,
                    has_user_account: true,
                    is_system_user: true,
                  }
                ).catch(() => null);
              }
              return;
            }

            const created = await createHrEmployeeWithPruning(finalCreatePayload!);
            createOutcome = 'created';
            console.log('[HR Sync Debug] Step 5b - pb.collection("employees").create SUCCEEDED:', {
              id: created?.id,
              email: created?.email,
              full_name: created?.full_name,
              user_id: created?.user_id,
              createdRecord: created,
            });
            if (created?.id) {
              row.id = String(created.id);
              row.email = emailKey || row.email || null;
              upsertedCount += 1;
              existingEmployees.push(row);
              existingById.set(row.id, row);
              if (validUserId) existingByUserId.set(validUserId, row);
              if (emailKey) existingByEmail.set(emailKey, row);
              if (validUserId && String(u?.employee_id || '') !== row.id) {
                await writePocketBaseUserRecord(
                  (p) => pb.collection('users').update(validUserId, p),
                  {
                    employee_id: row.id,
                    is_employee: true,
                    has_user_account: true,
                    is_system_user: true,
                  }
                ).catch(() => null);
              }
            }
          });
        } catch (createErr: any) {
          createOutcome = 'failed';
          const formattedErr = formatPocketBaseError(createErr, 'Failed to create HR employee record.');
          createErrorMsg = formattedErr;
          console.error('[HR Sync Debug] Step 5c - pb.collection("employees").create FAILED:', {
            email: row.email,
            full_name: finalCreatePayload.full_name,
            status: createErr?.status ?? createErr?.response?.code,
            formattedError: formattedErr,
            responseData: createErr?.response?.data || createErr?.data,
            rawResponse: createErr?.response,
            emptyOrNullFields: finalPayloadEmptyFields,
            payloadSent: finalCreatePayload,
          });
          if (!isMissingCollectionError(createErr) && !firstSyncError) {
            firstSyncError = formattedErr;
          }
        }
      } else if (!readOnly && existing && !employeesCollectionMissing) {
        // Idempotently repair/ensure bidirectional link, normalized email, non-blank full_name, and aligned fields on existing employee
        const existingJobTitleTrimmed = sanitizeRoleInputValue(existing.job_title);
        const existingRoleTrimmed = sanitizeRoleInputValue((existing as any).role);
        const existingRoleIdTrimmed = sanitizeRoleInputValue((existing as any).role_id || (existing as any).roleId);
        const existingRoleTitleTrimmed = sanitizeRoleInputValue((existing as any).role_title);
        const targetRoleTitleTrimmed = String(resolvedRoleLabel || '').trim();
        const jobTitleNeedsInit = !existingJobTitleTrimmed || isPlaceholderRoleValue(existing.job_title);
        const jobTitleNeedsRepair =
          jobTitleNeedsInit ||
          existingRoleTrimmed !== roleMeta.role ||
          existingRoleIdTrimmed !== roleMeta.roleId ||
          existingRoleTitleTrimmed !== targetRoleTitleTrimmed ||
          isPlaceholderRoleValue((existing as any).role) ||
          isPlaceholderRoleValue((existing as any).role_title);
        const existingEmailRaw = String(existing.email || '').trim();
        const emailNeedsRepair = Boolean(emailKey && existingEmailRaw !== emailKey);
        const phoneNeedsRepair = Boolean(!String(existing.phone_number || '').trim() && row.phone_number);
        const dobNeedsRepair = Boolean(!extractDobFromRecord(existing) && row.date_of_birth);
        const deptNeedsRepair = Boolean(!String(existing.department || '').trim() && row.department);
        const needsLinkRepair = Boolean(
          (validUserId && String(existing.user_id || '') !== validUserId) ||
            !existing.has_user_account ||
            !existing.is_system_user ||
            existing.is_employee === false ||
            !String((existing as any).full_name || '').trim() ||
            jobTitleNeedsRepair ||
            emailNeedsRepair ||
            phoneNeedsRepair ||
            dobNeedsRepair ||
            deptNeedsRepair
        );
        if (needsLinkRepair) {
          try {
            const linkUpdatePayload: Record<string, any> = {
              full_name: finalFullName,
              first_name: row.first_name,
              last_name: row.last_name,
              role: roleMeta.role,
              role_id: roleMeta.roleId,
              role_title: resolvedRoleLabel,
              ...(jobTitleNeedsInit && row.job_title ? { job_title: row.job_title } : {}),
              is_employee: true,
              has_user_account: true,
              is_system_user: true,
              ...(validUserId ? { user_id: validUserId } : {}),
              ...(emailNeedsRepair ? { email: emailKey } : {}),
              ...(phoneNeedsRepair ? { phone_number: row.phone_number } : {}),
              ...(dobNeedsRepair ? buildDobPersistencePayload(row.date_of_birth, existing) : {}),
              ...(deptNeedsRepair ? { department: row.department } : {}),
            };
            await updateHrEmployeeWithPruning(existing.id, linkUpdatePayload);
            createOutcome = 'updated_link';
            upsertedCount += 1;
          } catch {
            // keep existing record intact if update blocked
          }
        }
        const userRoleNeedsRepair = Boolean(
          validUserId &&
            (preferExistingEmpRole || preferOvRole || !rawUserRole || !rawUserRoleId || !rawUserRoleTitle) &&
            (rawUserRole !== roleMeta.role ||
              rawUserRoleId !== roleMeta.roleId ||
              rawUserRoleTitle !== targetRoleTitleTrimmed)
        );
        if (
          validUserId &&
          (String(u?.employee_id || u?.employeeId || '') !== existing.id ||
            u?.is_employee === false ||
            !u?.has_user_account ||
            !u?.is_system_user ||
            userRoleNeedsRepair)
        ) {
          const userRepairPayload: Record<string, any> = {
            employee_id: existing.id,
            is_employee: true,
            has_user_account: true,
            is_system_user: true,
          };
          if (userRoleNeedsRepair) {
            userRepairPayload.role = roleMeta.role;
            userRepairPayload.role_id = roleMeta.roleId;
            userRepairPayload.role_title = targetRoleTitleTrimmed;
            if (!roleMeta.isSuperAdmin || Boolean(u?.is_super_admin)) {
              userRepairPayload.is_super_admin = roleMeta.isSuperAdmin;
            }
            userRepairPayload.is_branch_admin = roleMeta.isBranchAdmin;
          }
          await writePocketBaseUserRecord(
            (p) => pb.collection('users').update(validUserId, p),
            userRepairPayload
          )
            .then(() => {
              upsertedCount += 1;
            })
            .catch(() => null);
        }
        console.log('[HR Sync Debug] Step 5 - Matched existing employee cleanly (no duplicate):', {
          email: row.email,
          full_name: row.full_name,
          reason: createOutcome,
          existingEmployeeId: existing.id,
          user_id: validUserId,
        });
      } else {
        console.log('[HR Sync Debug] Step 5 - Skipped employees.create for user:', {
          email: row.email,
          full_name: row.full_name,
          reason: createOutcome,
          existingEmployeeId: existing?.id || null,
          employeesCollectionMissing,
        });
      }

      debugTrace.push({
        rawUser: rawUserSnapshot,
        rawEmptyFields,
        intermediateMapping: {
          resolvedFullName,
          first_name: row.first_name,
          last_name: row.last_name,
          finalFullName,
          email: row.email,
          matchedExistingEmployeeId: existing?.id || null,
          willAttemptCreate,
          mappedRow: row,
          intermediateEmptyFields,
        },
        finalCreatePayload,
        finalPayloadEmptyFields,
        createOutcome,
        createError: createErrorMsg,
      });

      mappedRows.push(row);
    }

    if (upsertedCount > 0) {
      invalidatePbCache('pb:list:employees');
      invalidatePbCache('pb:page:employees');
      invalidatePbCache('pb:list:users');
      invalidatePbCache('pb:page:users');
      emitStaffEmployeesUpdated({ source: 'syncFirmUsersToHrModule' });
    }

    const mergedFinalList: HrSyncedEmployee[] = [];
    const findFinalIndex = (candidate: HrSyncedEmployee): number => {
      const cId = String(candidate.id || '').trim();
      const cUid = String(candidate.user_id || '').trim();
      const cEmail = String(candidate.email || '').trim().toLowerCase();
      // Canonical match order: valid PocketBase user_id first (only if emails do not conflict), then record id, then normalized email
      if (cUid && isValidId(cUid)) {
        const byUid = mergedFinalList.findIndex((item) => {
          if (String(item.user_id || '').trim() !== cUid) return false;
          const itemEmail = String(item.email || '').trim().toLowerCase();
          if (cEmail && itemEmail && cEmail !== itemEmail) return false;
          return true;
        });
        if (byUid >= 0) return byUid;
      }
      if (cId) {
        const byId = mergedFinalList.findIndex(
          (item) => String(item.id || '').trim() === cId
        );
        if (byId >= 0) return byId;
      }
      if (cEmail) {
        return mergedFinalList.findIndex(
          (item) => String(item.email || '').trim().toLowerCase() === cEmail
        );
      }
      return -1;
    };

    sortedExistingEmployees.forEach((emp) => {
      if (isPlaceholderFirmStaffRecord(emp)) return;
      const rawEmpDept = String(emp.department || '').trim();
      const cleanEmpDept =
        rawEmpDept && !isPlaceholderRoleValue(rawEmpDept) && !isOfficeBranchStationName(rawEmpDept)
          ? resolveFirmDepartment(rawEmpDept)
          : null;
      const cleanEmpJobTitle =
        sanitizeRoleInputValue(
          emp.job_title || (emp as any).jobTitle || (emp as any).title || (emp as any).position
        ) || null;
      const normalizedEmp: HrSyncedEmployee = {
        ...emp,
        job_title: cleanEmpJobTitle,
        department: cleanEmpDept,
        email: emp.email ? String(emp.email).trim().toLowerCase() : null,
        date_of_birth: extractDobFromRecord(emp),
      };
      const idx = findFinalIndex(normalizedEmp);
      if (idx >= 0) {
        const prev = mergedFinalList[idx];
        mergedFinalList[idx] = {
          ...normalizedEmp,
          ...prev,
          phone_number: prev.phone_number || normalizedEmp.phone_number || null,
          date_of_birth: extractDobFromRecord(prev, normalizedEmp),
          user_id: prev.user_id || normalizedEmp.user_id || null,
          email: prev.email || normalizedEmp.email || null,
        };
      } else {
        mergedFinalList.push(normalizedEmp);
      }
    });
    mappedRows.forEach((row) => {
      if (isPlaceholderFirmStaffRecord(row)) return;
      const normalizedRowEmail = row.email ? String(row.email).trim().toLowerCase() : null;
      const idx = findFinalIndex(row);
      if (idx >= 0) {
        const prev = mergedFinalList[idx];
        const prevHasSystem = Boolean(
          row.has_user_account ??
            prev.has_user_account ??
            row.is_system_user ??
            prev.is_system_user
        );
        const resolvedMergedStatus = !prevHasSystem
          ? 'Inactive'
          : row.status === 'Inactive' || prev.is_active === false || row.is_active === false
          ? 'Inactive'
          : prev.status || row.status || 'Active';
        const resolvedMergedActive =
          prevHasSystem &&
          !['inactive', 'terminated'].includes(String(resolvedMergedStatus).trim().toLowerCase());
        const rowUpdatedMs = Date.parse(String((row as any).updated || (row as any).updated_at || '')) || 0;
        const prevUpdatedMs = Date.parse(String((prev as any).updated || (prev as any).updated_at || '')) || 0;
        const rowHasExplicitRole = Boolean(
          sanitizeRoleInputValue(row.role_id) ||
            (sanitizeRoleInputValue(row.role) && sanitizeRoleInputValue(row.role).toLowerCase() !== 'lawyer') ||
            sanitizeRoleInputValue(row.role_title)
        );
        const preferRow = rowUpdatedMs >= prevUpdatedMs - 5000 || rowHasExplicitRole;

        mergedFinalList[idx] = {
          ...prev,
          ...row,
          role: preferRow ? (row.role || prev.role) : (prev.role || row.role),
          role_id: preferRow ? (row.role_id || prev.role_id) : (prev.role_id || row.role_id),
          role_title: preferRow ? (row.role_title || prev.role_title) : (prev.role_title || row.role_title),
          branch_id: preferRow ? (row.branch_id || prev.branch_id) : (prev.branch_id || row.branch_id),
          branch_name: preferRow ? (row.branch_name || prev.branch_name) : (prev.branch_name || row.branch_name),
          job_title: row.job_title ?? prev.job_title ?? null,
          department: row.department || prev.department || null,
          status: resolvedMergedStatus,
          is_active: resolvedMergedActive,
          date_of_birth: extractDobFromRecord(prev, row),
          user_id: row.user_id || prev.user_id || null,
          is_employee: row.is_employee ?? prev.is_employee ?? true,
          has_user_account: prevHasSystem,
          is_system_user: prevHasSystem,
          ...(() => {
            const rowMs = Date.parse(String((row as any)?.approverFlagsUpdatedAt || '')) || 0;
            const prevMs = Date.parse(String((prev as any)?.approverFlagsUpdatedAt || '')) || 0;
            const preferRow = rowMs >= prevMs;
            const rawL1 = preferRow
              ? Boolean(row.is_level1_approver ?? prev.is_level1_approver)
              : Boolean(prev.is_level1_approver ?? row.is_level1_approver);
            const rawL2 = preferRow
              ? Boolean(row.is_level2_approver ?? prev.is_level2_approver)
              : Boolean(prev.is_level2_approver ?? row.is_level2_approver);
            const rawFinal = preferRow
              ? Boolean(row.is_final_approver ?? prev.is_final_approver)
              : Boolean(prev.is_final_approver ?? row.is_final_approver);
            const rowCan = typeof row.can_approve_leave === 'boolean' ? row.can_approve_leave : undefined;
            const prevCan = typeof prev.can_approve_leave === 'boolean' ? prev.can_approve_leave : undefined;
            const resolvedCan =
              prevCan !== undefined && !(rowMs > prevMs && rowCan !== undefined)
                ? prevCan
                : rowCan !== undefined
                ? rowCan
                : Boolean(rawL1 || rawL2 || rawFinal);
            const hydrateAllTrue = resolvedCan === true && !rawL1 && !rawL2 && !rawFinal;
            return {
              can_approve_leave: resolvedCan,
              is_level1_approver: resolvedCan === false ? false : hydrateAllTrue ? true : rawL1,
              is_level2_approver: resolvedCan === false ? false : hydrateAllTrue ? true : rawL2,
              is_final_approver: resolvedCan === false ? false : hydrateAllTrue ? true : rawFinal,
              ...((row as any)?.approverFlagsUpdatedAt || (prev as any)?.approverFlagsUpdatedAt
                ? {
                    approverFlagsUpdatedAt: preferRow
                      ? (row as any)?.approverFlagsUpdatedAt || (prev as any)?.approverFlagsUpdatedAt
                      : (prev as any)?.approverFlagsUpdatedAt || (row as any)?.approverFlagsUpdatedAt,
                  }
                : {}),
            };
          })(),
        };
      } else {
        mergedFinalList.push({ ...row, email: normalizedRowEmail });
      }
    });

    const finalEmployees = mergedFinalList
      .filter(
        (e) =>
          !isPlaceholderFirmStaffRecord(e) &&
          !isDeletedUserMatch(e, deletedEmailSet, deletedIdSet)
      )
      .sort((a, b) =>
        `${a.first_name} ${a.last_name}`.localeCompare(`${b.first_name} ${b.last_name}`)
      );

    const syncSummary: SyncFirmUsersResult = {
      success: true,
      source: usersRes.data.length > 0 ? 'profiles' : 'local',
      totalFetched: firmUsers.length,
      upsertedCount,
      employees: finalEmployees,
      error: firstSyncError,
      debugTrace,
    };

    console.log('[HR Sync Debug] Step 6 - syncFirmUsersToHrModule() finished:', {
      source: syncSummary.source,
      totalFetched: syncSummary.totalFetched,
      upsertedCount: syncSummary.upsertedCount,
      finalEmployeesCount: syncSummary.employees.length,
      error: syncSummary.error,
      finalEmployees: syncSummary.employees.map((e) => ({
        id: e.id,
        full_name: e.full_name,
        first_name: e.first_name,
        last_name: e.last_name,
        email: e.email,
        status: e.status,
      })),
    });

    return syncSummary;
  } catch (err: any) {
    const formatted = formatPocketBaseError(err, 'Unable to sync firm users to HR module.');
    console.error('[HR Sync Debug] syncFirmUsersToHrModule() threw unexpected error:', {
      formatted,
      rawError: err,
    });
      return {
        success: false,
        source: 'local',
        totalFetched: 0,
        upsertedCount: 0,
        employees: [],
        error: formatted,
      };
    }
  };

  if (readOnly) {
    return runSync();
  }

  syncFirmUsersWriteInFlight = runSync().finally(() => {
    syncFirmUsersWriteInFlight = null;
  });
  return syncFirmUsersWriteInFlight;
}

export const LEAVE_ATTACHMENT_MAX_BYTES = 50 * 1024 * 1024; // 50 MB
export const LEAVE_ATTACHMENT_MAX_FILES = 5;
export const LEAVE_ATTACHMENT_BUCKET_CONFIG = {
  bucket: 'leave_requests',
  maxSize: LEAVE_ATTACHMENT_MAX_BYTES,
  fileSizeLimit: LEAVE_ATTACHMENT_MAX_BYTES,
  maxSelect: LEAVE_ATTACHMENT_MAX_FILES,
} as const;
export const LEAVE_ATTACHMENT_ALLOWED_EXTENSIONS = [
  '.pdf',
  '.doc',
  '.docx',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
] as const;

export function formatLeaveAttachmentSize(bytes?: number | null): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function validateLeaveAttachmentFile(
  file?: File | null
): { valid: boolean; error: string | null } {
  if (!file) return { valid: true, error: null };
  const fileName = String(file.name || '').trim().toLowerCase();
  const hasAllowedExt = LEAVE_ATTACHMENT_ALLOWED_EXTENSIONS.some((ext) =>
    fileName.endsWith(ext)
  );
  if (!hasAllowedExt) {
    return {
      valid: false,
      error: 'Unsupported file format. Please upload a PDF, Word (.doc/.docx), PNG, JPG, or WEBP file.',
    };
  }
  if (file.size <= 0) {
    return {
      valid: false,
      error: 'The selected file appears to be empty.',
    };
  }
  if (file.size > LEAVE_ATTACHMENT_MAX_BYTES) {
    return {
      valid: false,
      error: `File "${file.name}" exceeds the 50 MB limit (${formatLeaveAttachmentSize(file.size)} selected).`,
    };
  }
  return { valid: true, error: null };
}

export function validateLeaveAttachmentFiles(
  files?: ReadonlyArray<File> | null
): { valid: boolean; error: string | null } {
  if (!files || files.length === 0) return { valid: true, error: null };
  if (files.length > LEAVE_ATTACHMENT_MAX_FILES) {
    return {
      valid: false,
      error: `You can attach a maximum of ${LEAVE_ATTACHMENT_MAX_FILES} files per leave request.`,
    };
  }
  for (const file of files) {
    const res = validateLeaveAttachmentFile(file);
    if (!res.valid) return res;
  }
  return { valid: true, error: null };
}

const LEAVE_LOOKUP_TIMEOUT_MS = 10000;
const LEAVE_CREATE_JSON_TIMEOUT_MS = 20000;
const LEAVE_CREATE_UPLOAD_TIMEOUT_MS = 35000;

function withPromiseTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(timeoutMessage));
    }, timeoutMs);

    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function withAbortablePbTimeout<T>(
  run: (signal?: AbortSignal) => Promise<T>,
  timeoutMs: number,
  timeoutMessage: string
): Promise<T> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        controller?.abort();
      } catch {
        // ignore abort error
      }
      reject(new Error(timeoutMessage));
    }, timeoutMs);

    Promise.resolve()
      .then(() => run(controller?.signal))
      .then(
        (value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(value);
        },
        (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      );
  });
}

export function readLeaveFileAsCompactDataUrl(
  file: File,
  maxBytes: number = 1.5 * 1024 * 1024
): Promise<string | null> {
  if (typeof FileReader === 'undefined' || !file || file.size > maxBytes) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), 10000);
    try {
      const reader = new FileReader();
      reader.onload = () => {
        finish(typeof reader.result === 'string' ? reader.result : null);
      };
      reader.onerror = () => finish(null);
      reader.onabort = () => finish(null);
      reader.readAsDataURL(file);
    } catch {
      finish(null);
    }
  });
}

export interface LeaveAttachmentMetaItem {
  name: string;
  size: number;
  type: string;
  url: string | null;
  dataUrl?: string | null;
  storedInPocketBase: boolean;
}

export interface HrLeaveRequestRecord {
  id: string;
  collectionId?: string;
  collectionName?: string;
  employee_id: string;
  leave_type: string;
  start_date: string;
  end_date: string;
  days_count?: number;
  reason: string | null;
  status: 'Pending' | 'Approved' | 'Rejected' | 'Cancelled' | string;
  approved_by: string | null;
  created_at: string;
  supporting_document?: string | string[] | null;
  attachment?: string | string[] | null;
  attachment_name?: string | null;
  attachment_size?: number | null;
  attachment_type?: string | null;
  attachment_url?: string | null;
  attachments?: LeaveAttachmentMetaItem[] | null;
}

export interface SubmitLeaveRequestInput {
  employee_id: string;
  leave_type: string;
  start_date: string;
  end_date: string;
  reason?: string | null;
  status?: 'Pending' | 'Approved' | 'Rejected' | 'Cancelled';
  /** Optional PocketBase `users` relation ID for initial routed approver persistence */
  approved_by?: string | null;
  /** Optional supporting document file uploaded from the progressive leave form */
  attachmentFile?: File | null;
  /** Optional multiple supporting document files (up to 5 files, max 50 MB each) */
  attachmentFiles?: File[] | null;
  /** Optional staff profile metadata used to ensure the parent `employees` FK row exists before insert */
  employee_name?: string | null;
  employee_email?: string | null;
  job_title?: string | null;
  department?: string | null;
  /** Optional custom public holiday schedule configured in System Settings */
  configuredHolidays?: PublicHolidayConfig[];
}

export interface SubmitLeaveRequestResult {
  success: boolean;
  data: HrLeaveRequestRecord | null;
  persistedInSupabase: boolean;
  error: string | null;
  attachmentStoredInPocketBase?: boolean;
  attachmentMeta?: LeaveAttachmentMetaItem | null;
  attachmentsMeta?: LeaveAttachmentMetaItem[];
}

export async function submitLeaveRequest(
  input: SubmitLeaveRequestInput
): Promise<SubmitLeaveRequestResult> {
  const employeeId = String(input.employee_id || '').trim();
  const leaveType = String(input.leave_type || '').trim();
  const startDate = String(input.start_date || '').trim();
  const endDate = String(input.end_date || '').trim();
  const reason = input.reason ? String(input.reason).trim() : null;
  const status = input.status || 'Pending';
  const normalizedFiles: File[] =
    Array.isArray(input.attachmentFiles) && input.attachmentFiles.length > 0
      ? input.attachmentFiles.filter((f): f is File => Boolean(f))
      : input.attachmentFile
      ? [input.attachmentFile]
      : [];
  const primaryFile: File | null = normalizedFiles[0] || null;

  if (!employeeId) {
    return { success: false, data: null, persistedInSupabase: false, error: 'Employee ID is required.' };
  }
  if (!leaveType || !startDate || !endDate) {
    return {
      success: false,
      data: null,
      persistedInSupabase: false,
      error: 'Leave type, start date, and end date are required.',
    };
  }
  const dateRestriction = validateLeaveDatesCurrentForward(startDate, endDate);
  if (!dateRestriction.valid) {
    return {
      success: false,
      data: null,
      persistedInSupabase: false,
      error: dateRestriction.error || 'Selected leave dates are not permitted.',
    };
  }
  if (endDate < startDate) {
    return {
      success: false,
      data: null,
      persistedInSupabase: false,
      error: 'End date cannot be earlier than start date.',
    };
  }
  const workingDays = calculateUgandaWorkingDays(
    startDate,
    endDate,
    input.configuredHolidays
  );
  if (workingDays <= 0) {
    return {
      success: false,
      data: null,
      persistedInSupabase: false,
      error:
        'Selected dates fall exclusively on weekends or public holidays (0 working days). Please select at least one working day.',
    };
  }
  if (normalizedFiles.length > 0) {
    const filesValidation = validateLeaveAttachmentFiles(normalizedFiles);
    if (!filesValidation.valid) {
      return {
        success: false,
        data: null,
        persistedInSupabase: false,
        error: filesValidation.error || 'Invalid attachment file.',
      };
    }
  }

  let resolvedEmployeeId = employeeId;
  let matchedEmployeeUserId: string | null = null;

  try {
    if (input.employee_email || input.employee_name) {
      const cleanEmail = input.employee_email ? String(input.employee_email).trim().toLowerCase() : '';
      const authUserIdForLookup = pb.authStore.record?.id ? String(pb.authStore.record.id) : null;
      const liveLookup = await findCanonicalLiveEmployee({
        employeeId: isValidId(employeeId) ? employeeId : null,
        userId: isValidId(employeeId) ? employeeId : authUserIdForLookup,
        email: cleanEmail || null,
      });
      if (liveLookup.match?.id) {
        resolvedEmployeeId = String(liveLookup.match.id);
        matchedEmployeeUserId =
          liveLookup.match.user_id || liveLookup.match.userId
            ? String(liveLookup.match.user_id || liveLookup.match.userId)
            : null;
      }
      // Never blindly create a duplicate `employees` row during leave submission when a lookup misses or fails
    }

    // Enforce active Pending Approval or Approved / Running leave period restriction
    const authUserId =
      pb.authStore.record?.id ? String(pb.authStore.record.id) : null;
    const idCandidatesForFilter = Array.from(
      new Set(
        [resolvedEmployeeId, employeeId, matchedEmployeeUserId, authUserId].filter(Boolean)
      )
    ) as string[];
    const liveLeavesRes = await withPromiseTimeout(
      fetchLiveLeaveRequests({ forceRefresh: true, pageSize: 200 }),
      LEAVE_LOOKUP_TIMEOUT_MS,
      'Existing leave check timed out.'
    ).catch(() => ({ data: [] as any[], error: null, authoritative: false }));

    const mergedLeavesMap = new Map<string, any>();
    (liveLeavesRes.data || []).forEach((lr: any) => {
      const norm = normalizeLeaveRecord(lr, input.configuredHolidays);
      if (norm?.id) {
        const key = String(norm.id);
        mergedLeavesMap.set(
          key,
          mergedLeavesMap.has(key)
            ? mergeLeaveRecordsDeterministic(mergedLeavesMap.get(key), norm, input.configuredHolidays)
            : norm
        );
      }
    });
    if (typeof window !== 'undefined' && !liveLeavesRes.authoritative) {
      for (const storageKey of ['mk_staff_leave_requests_v1', 'mk_clio_quick_leave_requests_v1']) {
        try {
          const parsed = JSON.parse(window.localStorage.getItem(storageKey) || '[]');
          if (Array.isArray(parsed)) {
            parsed.forEach((rawItem: any) => {
              const norm = normalizeLeaveRecord(rawItem, input.configuredHolidays);
              if (norm?.id && !mergedLeavesMap.has(String(norm.id))) {
                mergedLeavesMap.set(String(norm.id), norm);
              }
            });
          }
        } catch {
          // ignore localStorage parse failures
        }
      }
    }

    const normalizedExistingLeaves = Array.from(mergedLeavesMap.values());

    const activeRestriction = checkActiveLeaveRequestRestriction({
      requester: {
        id: resolvedEmployeeId,
        userId:
          matchedEmployeeUserId ||
          (employeeId !== resolvedEmployeeId ? employeeId : null) ||
          authUserId,
        employeeId: resolvedEmployeeId,
        email: input.employee_email || null,
        name: input.employee_name || null,
      },
      leaveRequests: normalizedExistingLeaves,
      isSelf: true,
    });
    if (activeRestriction.blocked) {
      return {
        success: false,
        data: null,
        persistedInSupabase: false,
        error:
          activeRestriction.message ||
          "You can't apply leave while another leave is running.",
      };
    }

    // Enforce remaining balance limit against PocketBase records before creating
    const [loadedTypes, loadedInitialAllocs, loadedAdjustments] = await Promise.all([
      withPromiseTimeout(
        loadLeaveTypes(),
        LEAVE_LOOKUP_TIMEOUT_MS,
        'Leave policy lookup timed out.'
      ).catch(() => null),
      withPromiseTimeout(
        loadInitialLeaveAllocations(),
        LEAVE_LOOKUP_TIMEOUT_MS,
        'Leave allocation lookup timed out.'
      ).catch(() => readCachedInitialLeaveAllocations()),
      withPromiseTimeout(
        loadLeaveBalanceAdjustments(),
        LEAVE_LOOKUP_TIMEOUT_MS,
        'Leave adjustment lookup timed out.'
      ).catch(() => readCachedLeaveBalanceAdjustments()),
    ]);
    const pbBalanceCheck = checkLeaveBalanceWarning({
      employeeId: resolvedEmployeeId,
      employeeUserId: employeeId !== resolvedEmployeeId ? employeeId : null,
      employeeEmail: input.employee_email || null,
      leaveTypeName: leaveType,
      startDate,
      endDate,
      leaveRequests: normalizedExistingLeaves.map((lr: any) => ({
        id: String(lr?.id || ''),
        employee_id: String(lr?.employee_id || ''),
        leave_type: String(lr?.leave_type || ''),
        start_date: String(lr?.start_date || ''),
        end_date: String(lr?.end_date || ''),
        status: String(lr?.status || ''),
        workflow_stage: lr?.workflow_stage ?? null,
        employeeEmail: lr?.employee_email ?? lr?.employeeEmail ?? lr?.requester_email ?? null,
      })),
      leaveTypes: loadedTypes?.policies,
      initialAllocations: loadedInitialAllocs,
      adjustments: loadedAdjustments,
      configuredHolidays: input.configuredHolidays,
    });
    if (pbBalanceCheck.isHardBlocked && pbBalanceCheck.message) {
      return {
        success: false,
        data: null,
        persistedInSupabase: false,
        error: pbBalanceCheck.message,
      };
    }

    const resolvedEmpName = String(
      input.employee_name || 'Staff Member'
    ).trim();
    const candidateApprovedBy =
      input.approved_by && isValidId(String(input.approved_by).trim())
        ? String(input.approved_by).trim()
        : null;

    const computedWorkingDays = calculateUgandaWorkingDays(
      startDate,
      endDate,
      input.configuredHolidays
    );

    const baseJsonPayload: Record<string, any> = {
      employee_id: resolvedEmployeeId,
      employee_name: resolvedEmpName,
      leave_type: leaveType,
      start_date: startDate,
      end_date: endDate,
      from_date: startDate,
      return_date: endDate,
      days_count: computedWorkingDays,
      reason: reason ?? '',
      status,
      ...(candidateApprovedBy ? { approved_by: candidateApprovedBy } : {}),
    };

    const combinedNames = normalizedFiles.map((f) => f.name).join(', ');
    const combinedSize = normalizedFiles.reduce((sum, f) => sum + (f.size || 0), 0);

    let created: any = null;
    if (normalizedFiles.length > 0 && typeof FormData !== 'undefined') {
      const buildCleanLeaveFormData = (
        filesToAttach: File[],
        fileFieldName: 'supporting_document' | 'attachment',
        includeApprovedBy: boolean = true
      ) => {
        const fd = new FormData();
        fd.append('employee_id', resolvedEmployeeId);
        fd.append('employee_name', resolvedEmpName);
        fd.append('leave_type', leaveType);
        fd.append('start_date', startDate);
        fd.append('end_date', endDate);
        fd.append('from_date', startDate);
        fd.append('return_date', endDate);
        fd.append('days_count', String(computedWorkingDays));
        fd.append('reason', reason ?? '');
        fd.append('status', status);
        if (includeApprovedBy && candidateApprovedBy) {
          fd.append('approved_by', candidateApprovedBy);
        }
        for (const f of filesToAttach) {
          fd.append(fileFieldName, f, f.name);
        }
        return fd;
      };

      const createTimeoutMsg =
        'Leave request submission timed out while saving to the server. Please check your connection and try again.';

      try {
        // Primary PocketBase file field: supporting_document (maxSelect: 5, maxSize: 52428800 bytes)
        created = await withAbortablePbTimeout(
          (signal) =>
            pb
              .collection('leave_requests')
              .create(buildCleanLeaveFormData(normalizedFiles, 'supporting_document', true), {
                requestKey: null,
                ...(signal ? { signal } : {}),
              }),
          LEAVE_CREATE_UPLOAD_TIMEOUT_MS,
          createTimeoutMsg
        );
      } catch (uploadErr: any) {
        const uploadStatus = Number(uploadErr?.status ?? uploadErr?.response?.code ?? 0);
        if (uploadStatus === 400 || uploadStatus === 413) {
          if (candidateApprovedBy) {
            try {
              created = await withAbortablePbTimeout(
                (signal) =>
                  pb
                    .collection('leave_requests')
                    .create(buildCleanLeaveFormData(normalizedFiles, 'supporting_document', false), {
                      requestKey: null,
                      ...(signal ? { signal } : {}),
                    }),
                LEAVE_CREATE_UPLOAD_TIMEOUT_MS,
                createTimeoutMsg
              );
            } catch {
              // continue to next fallback
            }
          }
          if (!created && normalizedFiles.length > 1 && primaryFile) {
            try {
              // Fallback 1: if collection schema has maxSelect=1 on supporting_document
              created = await withAbortablePbTimeout(
                (signal) =>
                  pb
                    .collection('leave_requests')
                    .create(buildCleanLeaveFormData([primaryFile], 'supporting_document', false), {
                      requestKey: null,
                      ...(signal ? { signal } : {}),
                    }),
                LEAVE_CREATE_UPLOAD_TIMEOUT_MS,
                createTimeoutMsg
              );
            } catch {
              // continue to next fallback
            }
          }
          if (!created) {
            try {
              // Fallback 2: if collection file field is named `attachment`
              created = await withAbortablePbTimeout(
                (signal) =>
                  pb
                    .collection('leave_requests')
                    .create(buildCleanLeaveFormData(normalizedFiles, 'attachment', false), {
                      requestKey: null,
                      ...(signal ? { signal } : {}),
                    }),
                LEAVE_CREATE_UPLOAD_TIMEOUT_MS,
                createTimeoutMsg
              );
            } catch {
              if (normalizedFiles.length > 1 && primaryFile) {
                try {
                  created = await withAbortablePbTimeout(
                    (signal) =>
                      pb
                        .collection('leave_requests')
                        .create(buildCleanLeaveFormData([primaryFile], 'attachment', false), {
                          requestKey: null,
                          ...(signal ? { signal } : {}),
                        }),
                    LEAVE_CREATE_UPLOAD_TIMEOUT_MS,
                    createTimeoutMsg
                  );
                } catch {
                  // continue to JSON fallback
                }
              }
            }
          }
          if (!created) {
            try {
              created = await withAbortablePbTimeout(
                (signal) =>
                  pb
                    .collection('leave_requests')
                    .create(baseJsonPayload, {
                      requestKey: null,
                      ...(signal ? { signal } : {}),
                    }),
                LEAVE_CREATE_JSON_TIMEOUT_MS,
                createTimeoutMsg
              );
            } catch {
              const { approved_by: _omitApprovedBy, ...fallbackJsonPayload } = baseJsonPayload;
              created = await withAbortablePbTimeout(
                (signal) =>
                  pb
                    .collection('leave_requests')
                    .create(fallbackJsonPayload, {
                      requestKey: null,
                      ...(signal ? { signal } : {}),
                    }),
                LEAVE_CREATE_JSON_TIMEOUT_MS,
                createTimeoutMsg
              );
            }
          }
        } else {
          throw uploadErr;
        }
      }
    } else {
      try {
        created = await withAbortablePbTimeout(
          (signal) =>
            pb
              .collection('leave_requests')
              .create(baseJsonPayload, {
                requestKey: null,
                ...(signal ? { signal } : {}),
              }),
          LEAVE_CREATE_JSON_TIMEOUT_MS,
          'Leave request submission timed out while saving to the server. Please check your connection and try again.'
        );
      } catch (jsonErr: any) {
        if (candidateApprovedBy && Number(jsonErr?.status ?? jsonErr?.response?.code ?? 0) === 400) {
          const { approved_by: _omitApprovedBy, ...fallbackJsonPayload } = baseJsonPayload;
          created = await withAbortablePbTimeout(
            (signal) =>
              pb
                .collection('leave_requests')
                .create(fallbackJsonPayload, {
                  requestKey: null,
                  ...(signal ? { signal } : {}),
                }),
            LEAVE_CREATE_JSON_TIMEOUT_MS,
            'Leave request submission timed out while saving to the server. Please check your connection and try again.'
          );
        } else {
          throw jsonErr;
        }
      }
    }

    invalidatePbCache('pb:list:leave_requests');
    invalidatePbCache('pb:page:leave_requests');

    const storedFilenameRaw = created?.supporting_document || created?.attachment;
    const storedFilenames: string[] = Array.isArray(storedFilenameRaw)
      ? storedFilenameRaw.map((item) => String(item || '').trim()).filter(Boolean)
      : storedFilenameRaw
      ? [String(storedFilenameRaw).trim()].filter(Boolean)
      : [];
    const storedFilename = storedFilenames[0] || '';
    const attachmentStoredInPocketBase = Boolean(storedFilename && created?.id);

    const resolvePbFileUrl = (rec: any, filename: string): string | null => {
      if (!rec?.id || !filename) return null;
      const targetRec = { ...rec, collectionName: rec.collectionName || 'leave_requests' };
      try {
        const filesApi = pb.files as any;
        if (typeof filesApi?.getURL === 'function') {
          return filesApi.getURL(targetRec, filename) || null;
        }
        if (typeof filesApi?.getUrl === 'function') {
          return filesApi.getUrl(targetRec, filename) || null;
        }
      } catch {
        // ignore URL resolution error
      }
      return null;
    };

    const attachmentsMeta: LeaveAttachmentMetaItem[] = await Promise.all(
      normalizedFiles.map(async (file, idx) => {
        const pbFilename = storedFilenames[idx] || (idx === 0 ? storedFilename : '');
        const pbUrl = pbFilename ? resolvePbFileUrl(created, pbFilename) : null;
        const dataUrl = !pbUrl ? await readLeaveFileAsCompactDataUrl(file) : null;
        return {
          name: file.name,
          size: file.size,
          type: file.type || 'application/octet-stream',
          url: pbUrl || dataUrl || null,
          dataUrl,
          storedInPocketBase: Boolean(pbUrl),
        };
      })
    );

    const primaryMeta: LeaveAttachmentMetaItem | null =
      attachmentsMeta.length > 0
        ? {
            name: combinedNames || attachmentsMeta[0].name,
            size: combinedSize || attachmentsMeta[0].size,
            type: attachmentsMeta[0].type,
            url: attachmentsMeta[0].url,
            dataUrl: attachmentsMeta[0].dataUrl,
            storedInPocketBase: attachmentStoredInPocketBase,
          }
        : null;

    const record: HrLeaveRequestRecord = {
      id: String(created.id),
      collectionId: created.collectionId ? String(created.collectionId) : undefined,
      collectionName: created.collectionName ? String(created.collectionName) : 'leave_requests',
      employee_id: String(created.employee_id || resolvedEmployeeId),
      leave_type: String(created.leave_type || leaveType),
      start_date: String(created.start_date || startDate),
      end_date: String(created.end_date || endDate),
      days_count: computedWorkingDays,
      reason: created.reason ?? reason,
      status: String(created.status || status),
      approved_by: created.approved_by || null,
      created_at: String(created.created_at || created.created || new Date().toISOString()),
      supporting_document: created.supporting_document || null,
      attachment: created.attachment || null,
      attachment_name: created.attachment_name || primaryMeta?.name || null,
      attachment_size: created.attachment_size ?? primaryMeta?.size ?? null,
      attachment_type: created.attachment_type || primaryMeta?.type || null,
      attachment_url: primaryMeta?.url || created.attachment_url || null,
      attachments: attachmentsMeta.length > 0 ? attachmentsMeta : null,
    };

    return {
      success: true,
      data: record,
      persistedInSupabase: true,
      error: null,
      attachmentStoredInPocketBase,
      attachmentMeta: primaryMeta,
      attachmentsMeta,
    };
  } catch (err: any) {
    if (isMissingCollectionError(err)) {
      const attachmentsMeta: LeaveAttachmentMetaItem[] = await Promise.all(
        normalizedFiles.map(async (file) => {
          const dataUrl = await readLeaveFileAsCompactDataUrl(file);
          return {
            name: file.name,
            size: file.size,
            type: file.type || 'application/octet-stream',
            url: dataUrl,
            dataUrl,
            storedInPocketBase: false,
          };
        })
      );
      const combinedNames = normalizedFiles.map((f) => f.name).join(', ');
      const combinedSize = normalizedFiles.reduce((sum, f) => sum + (f.size || 0), 0);
      const primaryMeta: LeaveAttachmentMetaItem | null =
        attachmentsMeta.length > 0
          ? {
              name: combinedNames || attachmentsMeta[0].name,
              size: combinedSize || attachmentsMeta[0].size,
              type: attachmentsMeta[0].type,
              url: attachmentsMeta[0].url,
              dataUrl: attachmentsMeta[0].dataUrl,
              storedInPocketBase: false,
            }
          : null;
      return {
        success: false,
        data: null,
        persistedInSupabase: false,
        error: 'HR leave_requests collection is not yet created in PocketBase.',
        attachmentStoredInPocketBase: false,
        attachmentMeta: primaryMeta,
        attachmentsMeta,
      };
    }
    return {
      success: false,
      data: null,
      persistedInSupabase: false,
      error: formatPocketBaseError(err, 'Failed to submit leave request.'),
    };
  }
}

export interface StaffLeaveBalance {
  employee_id: string;
  user_id?: string | null;
  email: string | null;
  full_name: string;
  job_title: string | null;
  department: string | null;
  year: number;
  annual_entitlement: number;
  carry_over_days: number;
  /** Approved annual leave days deducted from annual_entitlement */
  used_days: number;
  /** Pending annual leave days awaiting approval */
  pending_days: number;
  /** Approved non-annual leave days (e.g. Sick, Study, Compassionate) */
  other_used_days: number;
  remaining_days: number;
  projected_remaining_days: number;
  remaining_percent: number;
}

export interface FetchStaffLeaveBalancesOptions {
  /** Calendar year to aggregate leave usage for (defaults to current year) */
  year?: number;
  /** Default annual leave entitlement in days when policy record is unavailable (defaults to 21) */
  defaultAnnualEntitlement?: number;
  /** Optional list of employee IDs to filter results to */
  employeeIds?: string[];
  /** Optional firm-configured public holidays to exclude from working-day counts */
  configuredHolidays?: PublicHolidayConfig[];
}

export interface FetchStaffLeaveBalancesResult {
  success: boolean;
  balances: StaffLeaveBalance[];
  byEmployeeId: Record<string, StaffLeaveBalance>;
  byEmail: Record<string, StaffLeaveBalance>;
  error: string | null;
}

/**
 * Single source of truth delegating to `leaveWorkflow.getStaffLeaveBalances` so every
 * HR view, staff directory card, modal, and report computes identical remaining and
 * projected remaining days across all devices.
 */
export async function getStaffLeaveBalances(
  options: FetchStaffLeaveBalancesOptions = {}
): Promise<FetchStaffLeaveBalancesResult> {
  const res = await getCanonicalStaffLeaveBalances({
    year: options.year,
    defaultAnnualEntitlement: options.defaultAnnualEntitlement,
    employeeIds: options.employeeIds,
    configuredHolidays: options.configuredHolidays,
    forceRefresh: true,
  });

  const stripInternal = (b: any): StaffLeaveBalance => ({
    employee_id: b.employee_id,
    user_id: b.user_id ?? null,
    email: b.email,
    full_name: b.full_name,
    job_title: b.job_title,
    department: b.department,
    year: b.year,
    annual_entitlement: b.annual_entitlement,
    carry_over_days: b.carry_over_days,
    used_days: b.used_days,
    pending_days: b.pending_days,
    other_used_days: b.other_used_days,
    remaining_days: b.remaining_days,
    projected_remaining_days: b.projected_remaining_days,
    remaining_percent: b.remaining_percent,
  });

  const balances = res.balances.map(stripInternal);
  const byEmployeeId: Record<string, StaffLeaveBalance> = {};
  Object.entries(res.byEmployeeId).forEach(([k, v]) => {
    byEmployeeId[k] = stripInternal(v);
  });
  const byEmail: Record<string, StaffLeaveBalance> = {};
  Object.entries(res.byEmail).forEach(([k, v]) => {
    byEmail[k] = stripInternal(v);
  });

  return {
    success: res.success,
    balances,
    byEmployeeId,
    byEmail,
    error: res.error,
  };
}

/**
 * Alias for `getStaffLeaveBalances` retained for backwards compatibility.
 */
export async function fetchStaffLeaveBalances(
  options: FetchStaffLeaveBalancesOptions = {}
): Promise<FetchStaffLeaveBalancesResult> {
  return getStaffLeaveBalances(options);
}

/**
 * Convenience helper to fetch a single employee's annual leave balance by ID.
 */
export async function fetchEmployeeLeaveBalance(
  employeeId: string,
  options: Omit<FetchStaffLeaveBalancesOptions, 'employeeIds'> = {}
): Promise<StaffLeaveBalance | null> {
  const cleanId = String(employeeId || '').trim();
  if (!cleanId) return null;
  const res = await getStaffLeaveBalances({ ...options, employeeIds: [cleanId] });
  if (!res.success) return null;
  return res.byEmployeeId[cleanId.toLowerCase()] || res.balances[0] || null;
}

/**
 * Returns true for the Managing Partner (`managing_partner`) role.
 */
export function isManagingPartnerUser(
  user?: (ActiveUser & { roleTitle?: string | null; role_title?: string | null; jobTitle?: string | null }) | null
): boolean {
  if (!user) return false;
  const email = String(user.email || '').trim().toLowerCase();
  if (email === 'infosightug@gmail.com') return false;
  if (email === 'charlesmuhumuza@mkadvocates.ug') return true;

  const normalizedRole = String(user.role || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const normalizedRoleId = String(user.roleId || user.role_id || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  const normalizedTitle = String(
    user.roleTitle || (user as any).role_title || user.jobTitle || ''
  )
    .trim()
    .toLowerCase();

  return Boolean(
    normalizedRole === 'managing_partner' ||
      normalizedRoleId === 'role_managing_partner' ||
      normalizedRoleId === 'managing_partner' ||
      normalizedTitle === 'managing partner'
  );
}

/**
 * Returns true ONLY for technical Super Admin (`super_admin` / IT Coordinator) accounts.
 * Excludes `managing_partner`, `partner`, regular staff, associates, clerks, branch admins, and unauthenticated users.
 */
export function isSuperAdminUser(user?: ActiveUser | null): boolean {
  if (!user) return false;

  const email = String(user.email || '').trim().toLowerCase();
  if (email === 'infosightug@gmail.com') {
    return true;
  }
  if (isManagingPartnerUser(user)) {
    return false;
  }

  if (!user.id && !email && !user.role && !user.roleId && !user.role_id) {
    return false;
  }

  const normalizedRole = (user.role || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const normalizedRoleId = String(user.roleId || user.role_id || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');

  if (
    normalizedRole === 'super_admin' ||
    normalizedRole === 'superadmin' ||
    normalizedRole === 'system_admin' ||
    normalizedRoleId === 'role_super_admin' ||
    normalizedRoleId === 'super_admin' ||
    normalizedRoleId === 'system_admin'
  ) {
    return true;
  }

  if (user.isSuperAdmin === true || user.is_super_admin === true) {
    const nonSuperRoles = new Set([
      'managing_partner',
      'role_managing_partner',
      'partner',
      'role_partner',
      'branch_admin',
      'office_admin',
      'administration_finance',
      'role_administration_finance',
      'admin_finance_assistant',
      'role_admin_finance_assistant',
      'finance_assistant',
      'team_lead',
      'lawyer',
      'advocate',
      'clerk',
      'hr_manager',
    ]);
    return !nonSuperRoles.has(normalizedRole) && !nonSuperRoles.has(normalizedRoleId);
  }

  return false;
}

/**
 * Returns true ONLY for strict `super_admin` accounts (used for destructive staff/employee delete actions).
 * Excludes managing_partner, partner, hr_manager, admin_finance_assistant, finance_assistant, branch_admin, lawyer, and clerk roles.
 */
export function canDeleteStaffOrEmployee(user?: ActiveUser | null): boolean {
  if (!user) return false;

  const email = String(user.email || '').trim().toLowerCase();
  if (email === 'infosightug@gmail.com') {
    return true;
  }
  if (isManagingPartnerUser(user)) {
    return false;
  }

  const normalizedRole = String(user.role || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const normalizedRoleId = String(user.roleId || user.role_id || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');

  if (
    normalizedRole === 'super_admin' ||
    normalizedRole === 'superadmin' ||
    normalizedRoleId === 'role_super_admin' ||
    normalizedRoleId === 'super_admin'
  ) {
    return true;
  }

  if (user.isSuperAdmin === true || user.is_super_admin === true) {
    const nonSuperRoles = new Set([
      'managing_partner',
      'role_managing_partner',
      'partner',
      'role_partner',
      'branch_admin',
      'office_admin',
      'administration_finance',
      'role_administration_finance',
      'admin_finance_assistant',
      'role_admin_finance_assistant',
      'finance_assistant',
      'team_lead',
      'lawyer',
      'advocate',
      'clerk',
      'hr_manager',
    ]);
    return !nonSuperRoles.has(normalizedRole) && !nonSuperRoles.has(normalizedRoleId);
  }

  return false;
}

/**
 * Returns true for the designated non-admin pilot tester account (`clerk.fortportal`)
 * so they can test newly added workflow modules without gaining Admin / HR Admin access.
 */
export function isPilotTesterUser(user?: (ActiveUser & { username?: string | null }) | null): boolean {
  if (!user) return false;

  const email = String(user.email || '').trim().toLowerCase();
  const emailPrefix = email.split('@')[0] || '';
  const name = String(user.name || '').trim().toLowerCase();
  const username = String(user.username || '').trim().toLowerCase();
  const id = String(user.id || '').trim().toLowerCase();

  if (
    email === 'clerk.fortportal' ||
    emailPrefix === 'clerk.fortportal' ||
    email.startsWith('clerk.fortportal@') ||
    name === 'clerk.fortportal' ||
    username === 'clerk.fortportal' ||
    id === 'user-clerk-ftp'
  ) {
    return true;
  }

  return false;
}

/**
 * Returns true if the signed-in user is an HR Manager (explicit HR role, title, or department)
 * or a Super Admin overseeing HR Management.
 */
export function isHrManagerUser(
  user?: (ActiveUser & { roleTitle?: string | null; jobTitle?: string | null; department?: string | null }) | null
): boolean {
  if (!user) return false;
  if (isSuperAdminUser(user) || isManagingPartnerUser(user)) return true;

  const combined = [
    user.role,
    user.roleId,
    user.role_id,
    user.roleTitle,
    user.jobTitle,
    user.department,
    user.email,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  return (
    /\bhr\b/.test(combined) ||
    combined.includes('human_resource') ||
    combined.includes('human resource') ||
    combined.includes('hr_manager') ||
    combined.includes('hr manager') ||
    combined.includes('hr_admin') ||
    combined.includes('people_ops')
  );
}

/**
 * Returns true if the signed-in user is strictly an Admin & Finance Assistant (`admin_finance_assistant`)
 * (and NOT a Super Admin, Managing Partner, or standalone `finance_assistant`).
 */
export function isAdminFinanceAssistantUser(
  user?: (ActiveUser & { roleTitle?: string | null; jobTitle?: string | null; department?: string | null }) | null
): boolean {
  if (!user || isSuperAdminUser(user) || isManagingPartnerUser(user)) return false;

  const normalizedRole = String(user.role || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const normalizedRoleId = String(user.roleId || user.role_id || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  const normalizedTitle = String(
    user.roleTitle || (user as any).role_title || user.jobTitle || (user as any).job_title || ''
  )
    .trim()
    .toLowerCase();

  if (
    normalizedRole === 'finance_assistant' ||
    normalizedRoleId === 'role_finance_assistant' ||
    normalizedRoleId === 'finance_assistant'
  ) {
    return false;
  }

  return Boolean(
    normalizedRole === 'administration_finance' ||
      normalizedRole === 'finance_admin' ||
      normalizedRole === 'finance_administration' ||
      normalizedRoleId === 'role_administration_finance' ||
      normalizedRoleId === 'administration_finance' ||
      normalizedRoleId === 'role_finance_admin' ||
      normalizedRoleId === 'finance_admin' ||
      normalizedRoleId === 'finance_administration' ||
      normalizedRole === 'admin_finance_assistant' ||
      normalizedRoleId === 'role_admin_finance_assistant' ||
      normalizedRoleId === 'admin_finance_assistant' ||
      (normalizedTitle.includes('admin') &&
        normalizedTitle.includes('finance') &&
        normalizedTitle.includes('assistant')) ||
      (normalizedTitle.includes('finance') && normalizedTitle.includes('administration')) ||
      normalizedTitle === 'finance_admin' ||
      normalizedTitle === 'finance-admin'
  );
}

/**
 * Returns true if the signed-in user is a Finance Assistant (`finance_assistant`),
 * a firm-wide finance role that can be attached to any branch in selection while retaining
 * firm-wide requisition/finance approval access, disbursed financial reports, and firm-wide
 * statistics (without individual case details), and conditional HR Management access
 * when `admin_finance_assistant` is on leave.
 */
export function isFinanceAssistantUser(
  user?: (ActiveUser & { roleTitle?: string | null; jobTitle?: string | null; department?: string | null }) | null
): boolean {
  if (!user || isSuperAdminUser(user) || isManagingPartnerUser(user) || isAdminFinanceAssistantUser(user)) return false;

  const normalizedRole = String(user.role || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const normalizedRoleId = String(user.roleId || user.role_id || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  const normalizedTitle = String(
    user.roleTitle || (user as any).role_title || user.jobTitle || (user as any).job_title || ''
  )
    .trim()
    .toLowerCase();

  return Boolean(
    normalizedRole === 'finance_assistant' ||
      normalizedRoleId === 'role_finance_assistant' ||
      normalizedRoleId === 'finance_assistant' ||
      (!normalizedTitle.includes('admin') &&
        normalizedTitle.includes('finance') &&
        normalizedTitle.includes('assistant'))
  );
}

/**
 * Returns true if the user is either an `admin_finance_assistant` or a `finance_assistant`.
 */
export function isAnyFinanceAssistantUser(
  user?: (ActiveUser & { roleTitle?: string | null; jobTitle?: string | null; department?: string | null }) | null
): boolean {
  return isAdminFinanceAssistantUser(user) || isFinanceAssistantUser(user);
}

export const ADMIN_FINANCE_LEAVE_STATE_STORAGE_KEY = 'mk_admin_finance_assistant_on_leave_v1';
export const ADMIN_FINANCE_LEAVE_UPDATED_EVENT = 'mk:admin-finance-leave-status-updated';

let cachedAdminFinanceOnLeaveMemory: {
  onLeave: boolean;
  adminNames: string[];
  activeLeaveEnd?: string;
  updatedAt: number;
} | null = null;

function getTodayEatIsoDate(): string {
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Kampala',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    return formatter.format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export function setAdminFinanceAssistantOnLeaveCache(state: {
  onLeave: boolean;
  adminNames?: string[];
  activeLeaveEnd?: string;
}): void {
  const next = {
    onLeave: Boolean(state.onLeave),
    adminNames: Array.isArray(state.adminNames) ? state.adminNames : [],
    activeLeaveEnd: state.activeLeaveEnd,
    updatedAt: Date.now(),
  };
  cachedAdminFinanceOnLeaveMemory = next;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage?.setItem(ADMIN_FINANCE_LEAVE_STATE_STORAGE_KEY, JSON.stringify(next));
      window.dispatchEvent(new CustomEvent(ADMIN_FINANCE_LEAVE_UPDATED_EVENT, { detail: next }));
    } catch {}
  }
}

/**
 * Synchronously checks whether any `admin_finance_assistant` is currently on leave
 * (either via employee/user status `'On Leave'` or an active approved leave record in `leave_requests`
 * covering today's date in EAT).
 */
export function isAdminFinanceAssistantOnLeave(options?: {
  overrideOnLeave?: boolean;
  staffCandidates?: any[];
  leaveRequests?: any[];
}): boolean {
  if (typeof options?.overrideOnLeave === 'boolean') {
    return options.overrideOnLeave;
  }

  const todayIso = getTodayEatIsoDate();

  // 1. Collect all known staff records (passed candidates + unified directory cache)
  const directory = readCachedUnifiedDirectory();
  const allStaff: any[] = [
    ...(Array.isArray(options?.staffCandidates) ? options.staffCandidates : []),
    ...(Array.isArray(directory) ? directory : []),
  ];

  const adminFinanceIds = new Set<string>();
  const adminFinanceEmails = new Set<string>();
  const adminFinanceNames = new Set<string>();

  for (const person of allStaff) {
    if (!person) continue;
    const isAfa = isAdminFinanceAssistantUser({
      id: person.id || person.userId || person.employeeId,
      role: person.role,
      roleId: person.roleId || person.role_id,
      roleTitle: person.roleTitle || person.role_title || person.jobTitle || person.job_title,
      email: person.email,
      name: person.fullName || person.full_name || person.name,
    });
    if (!isAfa) continue;

    const statusLower = String(person.status || '').trim().toLowerCase();
    if (
      statusLower === 'on leave' ||
      statusLower === 'on_leave' ||
      person.isOnLeave === true ||
      person.is_on_leave === true
    ) {
      return true;
    }

    [person.id, person.employeeId, person.employee_id, person.userId, person.user_id]
      .map((v) => String(v || '').trim().toLowerCase())
      .filter(Boolean)
      .forEach((id) => adminFinanceIds.add(id));

    const email = String(person.email || '').trim().toLowerCase();
    if (email) adminFinanceEmails.add(email);

    const fullName = String(person.fullName || person.full_name || person.name || '')
      .trim()
      .toLowerCase();
    if (fullName) adminFinanceNames.add(fullName);
  }

  // 2. Check active approved leave requests from options or localStorage caches
  const candidateLeaves: any[] = [];
  if (Array.isArray(options?.leaveRequests)) {
    candidateLeaves.push(...options.leaveRequests);
  }
  if (typeof window !== 'undefined') {
    const leaveCacheKeys = ['mk_staff_leave_requests_v1', 'mk_clio_quick_leave_requests_v1'];
    for (const key of leaveCacheKeys) {
      try {
        const raw = window.localStorage?.getItem(key);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            candidateLeaves.push(...parsed);
          }
        }
      } catch {}
    }
  }

  for (const rawReq of candidateLeaves) {
    if (!rawReq) continue;
    const req = normalizeLeaveRecord(rawReq);
    const display = getLeaveDisplayStatus(req);
    if (!isLeaveFullyApproved(req)) continue;

    const { startDate, endDate } = resolveLeaveDateRange(req);
    if (!startDate || !endDate) continue;
    if (todayIso < startDate || todayIso > endDate) continue;

    const reqEmpId = String(req.employee_id || req.employeeId || req.user_id || req.userId || '')
      .trim()
      .toLowerCase();
    const reqEmail = String(
      req.employee_email || req.employeeEmail || req.email || display.meta?.requesterEmail || ''
    )
      .trim()
      .toLowerCase();
    const reqName = String(
      req.employee_name || req.employeeName || req.staffName || display.meta?.requesterName || ''
    )
      .trim()
      .toLowerCase();
    const reqRole = String(
      req.role || req.employee_role || (display.meta as any)?.requesterRole || ''
    )
      .trim()
      .toLowerCase();

    const matchesAdminFinance =
      (reqEmpId && adminFinanceIds.has(reqEmpId)) ||
      (reqEmail && adminFinanceEmails.has(reqEmail)) ||
      (reqName && adminFinanceNames.has(reqName)) ||
      reqRole === 'admin_finance_assistant' ||
      reqRole === 'admin & finance assistant';

    if (matchesAdminFinance) {
      return true;
    }
  }

  // 3. Check persisted / memory cache synced from PocketBase
  if (cachedAdminFinanceOnLeaveMemory) {
    return cachedAdminFinanceOnLeaveMemory.onLeave;
  }
  if (typeof window !== 'undefined') {
    try {
      const raw = window.localStorage?.getItem(ADMIN_FINANCE_LEAVE_STATE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.onLeave === 'boolean') {
          cachedAdminFinanceOnLeaveMemory = parsed;
          return parsed.onLeave;
        }
      }
    } catch {}
  }

  return false;
}

/**
 * Queries PocketBase (`users`, `employees`, `leave_requests`) to determine if any
 * `admin_finance_assistant` is currently on leave, updates the reactive cache, and returns the state.
 */
export async function syncAdminFinanceLeaveStatusFromPocketBase(): Promise<{
  onLeave: boolean;
  adminNames: string[];
  activeLeaveEnd?: string;
}> {
  try {
    const [usersRes, empsRes, leavesRes] = await Promise.all([
      safePbGetFullList<any>('users', { sort: '-created' }),
      safePbGetFullList<any>('employees', { sort: '-created' }),
      safePbGetFullList<any>('leave_requests', { sort: '-created', skipCache: true }),
    ]);

    const allUsers = Array.isArray(usersRes.data) ? usersRes.data : [];
    const allEmps = Array.isArray(empsRes.data) ? empsRes.data : [];
    const allLeaves = Array.isArray(leavesRes.data) ? leavesRes.data : [];

    const afaIds = new Set<string>();
    const afaEmails = new Set<string>();
    const afaNames = new Set<string>();
    const onLeaveNames: string[] = [];
    let latestLeaveEnd: string | undefined;

    const registerAfa = (rec: any) => {
      if (!rec) return;
      const isAfa = isAdminFinanceAssistantUser({
        id: rec.id,
        role: rec.role,
        roleId: rec.role_id || rec.roleId,
        roleTitle: rec.role_title || rec.roleTitle || rec.job_title || rec.jobTitle,
        email: rec.email,
        name: rec.full_name || rec.name,
      });
      if (!isAfa) return;

      [rec.id, rec.employee_id, rec.employeeId, rec.user_id, rec.userId]
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean)
        .forEach((id) => afaIds.add(id));

      const email = String(rec.email || '').trim().toLowerCase();
      if (email) afaEmails.add(email);

      const fullName = resolveEmployeeFullName(rec);
      if (fullName) afaNames.add(fullName.toLowerCase());

      const statusLower = String(rec.status || '').trim().toLowerCase();
      if (statusLower === 'on leave' || statusLower === 'on_leave' || rec.is_on_leave === true) {
        if (!onLeaveNames.includes(fullName)) onLeaveNames.push(fullName);
      }
    };

    allUsers.forEach(registerAfa);
    allEmps.forEach(registerAfa);

    // Match employees linked to admin_finance_assistant users by email or user_id
    allEmps.forEach((emp) => {
      if (!emp) return;
      const empId = String(emp.id || '').trim().toLowerCase();
      const empUserId = String(emp.user_id || '').trim().toLowerCase();
      const empEmail = String(emp.email || '').trim().toLowerCase();
      if ((empUserId && afaIds.has(empUserId)) || (empEmail && afaEmails.has(empEmail))) {
        if (empId) afaIds.add(empId);
        const fullName = resolveEmployeeFullName(emp);
        const statusLower = String(emp.status || '').trim().toLowerCase();
        if (statusLower === 'on leave' || statusLower === 'on_leave') {
          if (!onLeaveNames.includes(fullName)) onLeaveNames.push(fullName);
        }
      }
    });

    const todayIso = getTodayEatIsoDate();
    for (const rawReq of allLeaves) {
      if (!rawReq) continue;
      const req = normalizeLeaveRecord(rawReq);
      const display = getLeaveDisplayStatus(req);
      if (!isLeaveFullyApproved(req)) continue;

      const { startDate, endDate } = resolveLeaveDateRange(req);
      if (!startDate || !endDate) continue;
      if (todayIso < startDate || todayIso > endDate) continue;

      const reqEmpId = String(req.employee_id || req.employeeId || req.user_id || '')
        .trim()
        .toLowerCase();
      const reqEmail = String(req.employee_email || req.email || display.meta?.requesterEmail || '')
        .trim()
        .toLowerCase();
      const reqName = String(req.employee_name || display.meta?.requesterName || '')
        .trim()
        .toLowerCase();

      if (
        (reqEmpId && afaIds.has(reqEmpId)) ||
        (reqEmail && afaEmails.has(reqEmail)) ||
        (reqName && afaNames.has(reqName))
      ) {
        const displayName =
          String(req.employee_name || display.meta?.requesterName || 'Admin & Finance Assistant').trim();
        if (!onLeaveNames.includes(displayName)) onLeaveNames.push(displayName);
        if (!latestLeaveEnd || endDate > latestLeaveEnd) {
          latestLeaveEnd = endDate;
        }
      }
    }

    const result = {
      onLeave: onLeaveNames.length > 0,
      adminNames: onLeaveNames,
      activeLeaveEnd: latestLeaveEnd,
    };
    setAdminFinanceAssistantOnLeaveCache(result);
    return result;
  } catch {
    const fallbackOnLeave = isAdminFinanceAssistantOnLeave();
    return {
      onLeave: fallbackOnLeave,
      adminNames: cachedAdminFinanceOnLeaveMemory?.adminNames || [],
      activeLeaveEnd: cachedAdminFinanceOnLeaveMemory?.activeLeaveEnd,
    };
  }
}

/**
 * Returns true if the signed-in user is authorized to access HR Management:
 * - Super Admins, Managing Partners, HR Managers, and Admin & Finance Assistants: always authorized
 * - Finance Assistants (`finance_assistant`): authorized ONLY when `admin_finance_assistant` is on leave
 */
export function canAccessHrManagement(
  user?: (ActiveUser & { roleTitle?: string | null; jobTitle?: string | null; department?: string | null }) | null,
  options?: {
    overrideAdminFinanceOnLeave?: boolean;
    overrideOnLeave?: boolean;
    staffCandidates?: any[];
    leaveRequests?: any[];
  }
): boolean {
  if (
    isSuperAdminUser(user) ||
    isManagingPartnerUser(user) ||
    isHrManagerUser(user) ||
    isAdminFinanceAssistantUser(user)
  ) {
    return true;
  }
  if (isFinanceAssistantUser(user)) {
    return isAdminFinanceAssistantOnLeave({
      overrideOnLeave:
        typeof options?.overrideAdminFinanceOnLeave === 'boolean'
          ? options.overrideAdminFinanceOnLeave
          : options?.overrideOnLeave,
      staffCandidates: options?.staffCandidates,
      leaveRequests: options?.leaveRequests,
    });
  }
  return false;
}

export function isActiveSystemUser(
  user?: (ActiveUser & { username?: string | null }) | null
): boolean {
  return isSystemUserAccount(user as any);
}

/**
 * Controls visibility and route access for the Approvals module (`approvals`).
 * Accessible ONLY to active system users who are assigned as approvers
 * (Level 1, Level 2, or Final Approver), keeping Super Admin and Managing Partner access intact.
 */
export function canAccessApprovalsNav(
  user?: (ActiveUser & { username?: string | null }) | null
): boolean {
  return canAccessApprovalsModule(user as any);
}

/**
 * Controls visibility and route access for the restricted rollout navigation modules:
 * Cash Requisitions, Staff & Workflow, and Audit Trail & Security.
 * Visible to Super Admins, Managing Partners, and `clerk.fortportal`.
 */
export function canAccessRestrictedWorkflowNav(
  user?: (ActiveUser & { username?: string | null }) | null
): boolean {
  return isSuperAdminUser(user) || isManagingPartnerUser(user) || isPilotTesterUser(user);
}

/**
 * Controls visibility and route access for the standalone main-nav `cash_requisitions` workspace.
 * `admin_finance_assistant` manages firm-wide eRequisitions directly inside the HR Management
 * (`eRequisition` tab bar alongside `Leave Requests`), while Super Admins, Managing Partners,
 * and `clerk.fortportal` retain their existing main navigation access unchanged.
 */
export function canAccessCashRequisitionsNav(
  user?: (ActiveUser & { username?: string | null; roleTitle?: string | null; jobTitle?: string | null; department?: string | null }) | null
): boolean {
  return canAccessRestrictedWorkflowNav(user);
}

/**
 * Returns true if the user can approve or decline MK eRequisitions.
 * Both `admin_finance_assistant` and `finance_assistant` have firm-wide requisition approval authority
 * on behalf of the Firm Partner across all branches.
 */
export function canApproveCashRequisitions(
  user?: (ActiveUser & {
    username?: string | null;
    roleTitle?: string | null;
    jobTitle?: string | null;
    department?: string | null;
    isLevel1Approver?: boolean;
    is_level1_approver?: boolean;
    isLevel2Approver?: boolean;
    is_level2_approver?: boolean;
    isFinalApprover?: boolean;
    is_final_approver?: boolean;
    canApproveLeave?: boolean;
    can_approve_leave?: boolean;
    isBranchAdmin?: boolean;
    is_branch_admin?: boolean;
  }) | null
): boolean {
  if (!user) return false;
  if (
    isSuperAdminUser(user) ||
    isManagingPartnerUser(user) ||
    isPilotTesterUser(user) ||
    isAdminFinanceAssistantUser(user) ||
    isFinanceAssistantUser(user) ||
    Boolean(
      user.canApproveLeave ||
        user.can_approve_leave ||
        user.isLevel1Approver ||
        user.is_level1_approver ||
        user.isLevel2Approver ||
        user.is_level2_approver ||
        user.isFinalApprover ||
        user.is_final_approver ||
        user.isBranchAdmin ||
        user.is_branch_admin
    )
  ) {
    return true;
  }
  const normalizedRole = String(user.role || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const normalizedRoleId = String(user.roleId || user.role_id || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  return Boolean(
    normalizedRole === 'partner' ||
      normalizedRole === 'managing_partner' ||
      normalizedRole === 'team_lead' ||
      normalizedRole === 'branch_admin' ||
      normalizedRoleId === 'role_partner' ||
      normalizedRoleId === 'role_managing_partner' ||
      normalizedRoleId === 'role_team_lead' ||
      normalizedRoleId === 'branch_admin'
  );
}

