import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  ActiveUser,
  isSuperAdminUser,
  isManagingPartnerUser,
  isAdminFinanceAssistantUser,
  isFinanceAssistantUser,
  isAnyFinanceAssistantUser,
  canDeleteStaffOrEmployee,
  canAccessHrManagement,
  canAccessApprovalsNav,
  canApproveCashRequisitions,
  submitLeaveRequest,
  syncFirmUsersToHrModule,
  getStaffLeaveBalances,
  type StaffLeaveBalance,
} from '../lib/hrSupabase';
import { canAccessApprovalsModule } from '../utils/permissions';
import CashRequisitionModule from './CashRequisitionModule';
import {
  type ApprovalActionType,
  type CashRequisitionItem,
  type CreateCashRequisitionInput,
  type RequisitionNotification,
  resolveRequisitionItemStatus,
} from '../lib/cashRequisitionStore';
import {
  pb,
  pocketbaseUrl,
  isValidPocketBaseId,
  safePbGetFullList,
  safePbCreate,
  safePbUpdate,
  safePbDelete,
  invalidatePbCache,
  formatPocketBaseError,
  writePocketBaseUserRecord,
} from '../lib/pocketbase';
import {
  ensureUserForEmployee,
  findCanonicalLiveEmployee,
  findMatchingUser,
  emitStaffEmployeesUpdated,
  isPlaceholderFirmStaffName,
  isPlaceholderFirmStaffRecord,
  STAFF_EMPLOYEES_UPDATED_EVENT,
  withEmployeeUpsertLock,
} from '../lib/staffEmployeeLink';
import { useApp } from '../context/AppContext';
import { SupabaseService } from '../lib/supabase';
import {
  CANONICAL_ROLE_IDS,
  CANONICAL_ROLE_TITLES,
  isPlaceholderRoleValue,
  resolveCanonicalRoleMeta,
  resolveRoleDisplayTitle,
  sanitizeRoleInputValue,
  type CanonicalUserRole,
} from '../types';
import {
  CANONICAL_FIRM_BRANCH_SEEDS,
  FIRM_DEPARTMENTS,
  isOfficeBranchStationName,
  resolveFirmDepartment,
} from '../lib/branchRegistry';
import { showCleanMessage } from '../utils/notification';
import { emitStaffBirthdaysUpdated, STAFF_BIRTHDAYS_UPDATED_EVENT } from '../utils/birthdayAlerts';
import {
  computeEatBirthdayStatus,
  getEatDateParts,
  getOrLoadMonthlyStaffBirthdays,
  patchMonthlyStaffBirthdaysCacheFromEmployee,
  readMonthlyStaffBirthdaysCache,
  type MonthlyBirthdayStaffRecord,
} from '../utils/monthlyBirthdayCache';
import {
  clearDeletedUserLocally,
  isDeletedUserMatch,
  loadUnifiedDirectory,
  patchCachedUnifiedDirectoryEntry,
  readCachedUnifiedDirectory,
  readDeletedUsersLocally,
  resolveCanonicalBranchMeta,
  upsertCachedUnifiedDirectoryEntry,
  type UnifiedStaffMember,
} from '../lib/staffDirectory';
import {
  buildDobPersistencePayload,
  extractBirthDateParts,
  extractDobFromRecord,
  extractExplicitDobUpdate,
  formatDobDisplay,
  formatHrBirthDate,
  isBirthDateInMonth,
  normalizeDobIsoValue,
  toDobInputValue,
} from '../utils/dob';
import { calculateUgandaWorkingDays } from '../utils/ugandaHolidays';
import {
  calculateWorkingDaysInYear,
  findMatchingInitialAllocation,
  getCurrentEatYear,
  LEAVE_ADJUSTMENTS_UPDATED_EVENT,
  LEAVE_TYPES_UPDATED_EVENT,
  loadLeaveTypes,
  readCachedInitialLeaveAllocations,
  readCachedLeaveBalanceAdjustments,
  readCachedLeaveTypes,
  readCachedLeaveYearSnapshots,
  saveStaffInitialLeaveAllocations,
  type LeaveTypePolicy,
} from '../utils/leavePolicy';
import {
  assertCanReviewLeave,
  buildInitialLeaveSubmissionPayload,
  canActorReviewFinal,
  canActorViewAllLeaveRequests,
  checkActiveLeaveRequestRestriction,
  computeStaffLeaveBalances,
  countPendingLeaveApprovalsForActor,
  decideLeaveFinal,
  extractCleanLeaveReason,
  getLeaveDisplayStatus,
  isEligibleLeaveApproverMember,
  isPendingLeaveStatus,
  LEAVE_STATUS_CHANGED_EVENT,
  LEAVE_WORKFLOW_UPDATED_EVENT,
  loadAllLeaveRequestsMerged,
  normalizeLeaveRecord,
  readCachedLeaveRequestsSnapshot,
  resolveLeaveAttachment,
  resolveLeaveDateRange,
  resolveLeaveWorkingDays,
  submitLeaveWorkflowSubmission,
} from '../lib/leaveWorkflow';
import { LeaveReviewModal } from './leave/LeaveReviewModal';
import {
  ProgressiveLeaveRequestModal,
  type LeaveModalStaffOption,
  type ProgressiveLeaveSubmitPayload,
} from './leave/ProgressiveLeaveRequestModal';
import { HrLeaveManagementSection } from './hr/HrLeaveManagementSection';
import {
  StaffMemberWorkspace,
  type WorkspaceLeaveItem,
  type WorkspaceStaffProfile,
} from './legal-team/StaffMemberWorkspace';
import { INITIAL_APPROVAL_ITEMS } from './ErpWorkspaceViews';
import {
  Users,
  UserPlus,
  CalendarClock,
  Cake,
  Search,
  CheckCircle2,
  XCircle,
  Clock,
  Send,
  Edit3,
  Trash2,
  X,
  RefreshCw,
  Loader2,
  ShieldAlert,
  Building2,
  Mail,
  Phone,
  Sparkles,
  Download,
  Heart,
  ChevronRight,
  AlertCircle,
  Link2,
  Settings2,
  Banknote,
} from 'lucide-react';

// ============================================================================
// Types matching live Supabase HR tables:
// - employees: id, first_name, last_name, email, phone_number, date_of_birth, job_title, department, status, created_at
// - leave_requests: id, employee_id, leave_type, start_date, end_date, reason, status, approved_by, created_at
// - birthday_wishes: id, celebrant_id, sender_id, message, wish_year, created_at
// - upcoming_birthdays: id, first_name, last_name, department, job_title, date_of_birth, is_today
// ============================================================================

export interface HrEmployee {
  id: string;
  full_name?: string;
  first_name: string;
  last_name: string;
  email: string | null;
  phone_number: string | null;
  date_of_birth: string | null;
  job_title: string | null;
  department: string | null;
  branch_id?: string | null;
  branch_name?: string | null;
  branch?: string | null;
  role?: string | null;
  role_id?: string | null;
  role_title?: string | null;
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
  /** Client-only connection metadata */
  source?: 'hr_synced' | 'hr_only' | 'firm_profile';
  linked_profile_id?: string | null;
}

export interface HrLeaveRequest {
  id: string;
  collectionId?: string;
  collectionName?: string;
  employee_id: string;
  leave_type: string;
  start_date: string;
  end_date: string;
  reason: string | null;
  status: string;
  approved_by: string | null;
  created_at?: string;
  supporting_document?: string | string[] | null;
  attachment?: string | string[] | null;
  attachment_name?: string | null;
  attachment_size?: number | null;
  attachment_type?: string | null;
  attachment_url?: string | null;
}

export interface HrBirthdayWish {
  id: string;
  celebrant_id: string;
  sender_id: string | null;
  message: string;
  wish_year: number;
  created_at?: string;
}

export interface UpcomingBirthdayItem {
  id: string;
  first_name: string;
  last_name: string;
  department: string | null;
  job_title: string | null;
  date_of_birth: string | null;
  is_today: boolean;
  daysUntil: number;
  displayDate: string;
}

const DEPARTMENTS = [...FIRM_DEPARTMENTS];

const EMPLOYEE_STATUSES = ['Active', 'On Leave', 'Probation', 'Inactive', 'Terminated'];

const QUICK_WISH_TEMPLATES = [
  'Happy Birthday! Wishing you a wonderful year filled with health and success.',
  'Warmest birthday wishes from the MK Advocates team!',
  'Cheers to another inspiring year ahead. Happy Birthday!',
];

// PocketBase ID validation is provided via isValidPocketBaseId

function computeDaysUntilBirthday(dob?: string | null): { daysUntil: number; isToday: boolean; displayDate: string } {
  if (!dob) return { daysUntil: 999, isToday: false, displayDate: '—' };
  const status = computeEatBirthdayStatus(dob);
  return {
    daysUntil: status.daysUntil,
    isToday: status.isToday,
    displayDate: status.formattedDate,
  };
}

function resolveEmployeeJobTitleValue(emp: any): string {
  if (!emp || typeof emp !== 'object') return '';
  const candidates = [emp.job_title, emp.jobTitle, emp.title, emp.position, emp.designation];
  for (const candidate of candidates) {
    const clean = sanitizeRoleInputValue(candidate);
    if (clean) return clean;
  }
  return '';
}

function resolveEmployeeDepartmentValue(
  rawDepartment?: string | null,
  extraBranches?: Array<{
    id?: string | null;
    branch_id?: string | null;
    code?: string | null;
    name?: string | null;
    branch_name?: string | null;
    city?: string | null;
  }>
): string {
  const trimmed = String(rawDepartment ?? '').trim();
  if (!trimmed || isPlaceholderRoleValue(trimmed)) return '';
  if (isOfficeBranchStationName(trimmed, extraBranches)) return '';
  return resolveFirmDepartment(trimmed, undefined, extraBranches);
}

function resolveEmployeeBranchValue(
  emp: any,
  extraBranches?: Array<{
    id?: string | null;
    branch_id?: string | null;
    code?: string | null;
    name?: string | null;
    branch_name?: string | null;
    city?: string | null;
  }>
): string {
  if (!emp || typeof emp !== 'object') return '';
  const nameCandidates = [emp.branch_name, emp.branch, emp.branchName];
  let rawBranchName = '';
  for (const candidate of nameCandidates) {
    const trimmed = String(candidate ?? '').trim();
    if (trimmed && !isPlaceholderRoleValue(trimmed)) {
      rawBranchName = trimmed;
      break;
    }
  }
  const idCandidates = [emp.branch_id, emp.branchId];
  let rawBranchId = '';
  for (const candidate of idCandidates) {
    const trimmed = String(candidate ?? '').trim();
    if (trimmed && trimmed.toLowerCase() !== 'all' && !isPlaceholderRoleValue(trimmed)) {
      rawBranchId = trimmed;
      break;
    }
  }
  if (!rawBranchName && !rawBranchId) return '';
  const meta = resolveCanonicalBranchMeta(rawBranchId || null, rawBranchName || null);
  const matchedOption = Array.isArray(extraBranches)
    ? extraBranches.find((b) => String(b?.id || '').trim() === meta.id)
    : undefined;
  const resolved = String(rawBranchName || matchedOption?.name || meta.name || '').trim();
  if (!resolved || isPlaceholderRoleValue(resolved)) return '';
  return resolved;
}

function isHrEmployeeSystemUser(
  emp: Partial<HrEmployee> | null | undefined,
  availableUsers?: Array<{ id?: string; userId?: string | null; user_id?: string | null; employeeId?: string | null; employee_id?: string | null; email?: string | null; hasUserAccount?: boolean; has_user_account?: boolean; isSystemUser?: boolean; is_system_user?: boolean }>
): boolean {
  if (!emp) return false;
  if (emp.has_user_account === true || emp.is_system_user === true || emp.source === 'firm_profile') {
    return true;
  }
  if (isValidPocketBaseId(emp.user_id || emp.linked_profile_id)) {
    return true;
  }
  if (emp.has_user_account === false && emp.is_system_user === false) {
    return false;
  }
  if (Array.isArray(availableUsers) && availableUsers.length > 0) {
    const matchedDirUser = findMatchingUser(availableUsers, {
      userId: emp.user_id || emp.linked_profile_id,
      employeeId: emp.id,
      email: emp.email,
    });
    if (
      matchedDirUser &&
      matchedDirUser.hasUserAccount !== false &&
      matchedDirUser.isSystemUser !== false
    ) {
      return true;
    }
  }
  return false;
}

function resolveHrEmployeeDisplayStatus(
  emp: Partial<HrEmployee> | null | undefined,
  availableUsers?: Array<{ id?: string; userId?: string | null; user_id?: string | null; employeeId?: string | null; employee_id?: string | null; email?: string | null; hasUserAccount?: boolean; has_user_account?: boolean; isSystemUser?: boolean; is_system_user?: boolean }>
): string {
  if (!emp) return 'Inactive';
  if (!isHrEmployeeSystemUser(emp, availableUsers)) return 'Inactive';
  const rawStatus = String(emp.status || '').trim();
  const lower = rawStatus.toLowerCase();
  if (emp.is_active === false || lower === 'inactive') return 'Inactive';
  if (lower === 'terminated') return 'Terminated';
  return rawStatus || 'Active';
}

function unifiedStaffToHrEmployee(member: UnifiedStaffMember): HrEmployee {
  const isSysUser = Boolean(member.hasUserAccount || member.isSystemUser);
  const resolvedStatus = !isSysUser
    ? 'Inactive'
    : member.isSuspended || member.isActive === false || String(member.status || '').trim().toLowerCase() === 'inactive'
    ? 'Inactive'
    : member.status || 'Active';
  const resolvedActive =
    isSysUser &&
    !member.isSuspended &&
    member.isActive !== false &&
    !['inactive', 'terminated'].includes(String(resolvedStatus).trim().toLowerCase());
  return {
    id: member.employeeId || member.id,
    full_name: member.fullName,
    first_name: member.firstName,
    last_name: member.lastName,
    email: member.email || null,
    phone_number: member.phone || null,
    date_of_birth: member.dateOfBirth || null,
    job_title: resolveEmployeeJobTitleValue(member) || null,
    department: resolveEmployeeDepartmentValue(member.department) || null,
    branch_id: member.branchId || null,
    branch_name: member.branchName || null,
    branch: member.branch || member.branchName || null,
    role: member.role || null,
    role_id: member.roleId || null,
    role_title: member.roleTitle || null,
    status: resolvedStatus,
    is_active: resolvedActive,
    created_at: member.createdAt || undefined,
    user_id: member.userId || null,
    is_employee: member.isEmployee,
    has_user_account: member.hasUserAccount,
    is_system_user: member.isSystemUser,
    can_approve_leave: Boolean(member.canApproveLeave),
    is_level1_approver: Boolean(member.isLevel1Approver),
    is_level2_approver: Boolean(member.isLevel2Approver),
    is_final_approver: Boolean(member.isFinalApprover),
    source: member.source === 'user_only' ? 'firm_profile' : member.source === 'linked' ? 'hr_synced' : 'hr_only',
    linked_profile_id: member.userId || null,
  };
}

function calcCalendarDays(start: string, end: string): number {
  return calculateUgandaWorkingDays(start, end);
}

function formatShortDate(raw?: string | null): string {
  return formatDobDisplay(raw, { fallback: '—', style: 'short' });
}

function getInitials(first?: string | null, last?: string | null): string {
  const f = (first || '').trim().charAt(0).toUpperCase();
  const l = (last || '').trim().charAt(0).toUpperCase();
  return f + l || 'MK';
}

async function resolveSafeActorUuid(candidateId?: string | null): Promise<string | null> {
  if (candidateId && isValidPocketBaseId(candidateId)) {
    return candidateId;
  }
  const pbRecordId = pb.authStore.record?.id;
  if (pbRecordId && isValidPocketBaseId(pbRecordId)) {
    return pbRecordId;
  }
  return null;
}

function getStatusPillClasses(status: string): string {
  const s = (status || '').toLowerCase();
  if (s === 'active' || s === 'approved') {
    return 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70';
  }
  if (s === 'pending' || s === 'on leave' || s === 'probation') {
    return 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/70';
  }
  if (s === 'rejected' || s === 'terminated') {
    return 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/70';
  }
  return 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700';
}

const LOCAL_HR_OVERRIDES_KEY = 'mk_hr_employee_overrides_v1';

function readLocalHrOverrides(): Record<string, Partial<HrEmployee>> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(LOCAL_HR_OVERRIDES_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function writeLocalHrOverride(
  key: string,
  patch: Partial<HrEmployee> & {
    role?: string;
    role_id?: string;
    role_title?: string;
    is_super_admin?: boolean;
    is_branch_admin?: boolean;
  }
): void {
  if (typeof window === 'undefined' || !key) return;
  try {
    const map = readLocalHrOverrides();
    map[key.toLowerCase()] = { ...(map[key.toLowerCase()] || {}), ...patch };
    window.localStorage.setItem(LOCAL_HR_OVERRIDES_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota issues
  }
}

function clearLocalHrOverride(keys: Array<string | null | undefined>): void {
  if (typeof window === 'undefined') return;
  const normalizedKeys = keys
    .map((k) => String(k || '').trim().toLowerCase())
    .filter(Boolean);
  if (normalizedKeys.length === 0) return;
  try {
    const map = readLocalHrOverrides();
    let changed = false;
    normalizedKeys.forEach((k) => {
      if (Object.prototype.hasOwnProperty.call(map, k)) {
        delete map[k];
        changed = true;
      }
    });
    if (changed) {
      window.localStorage.setItem(LOCAL_HR_OVERRIDES_KEY, JSON.stringify(map));
    }
  } catch {
    // ignore storage issues
  }
}

function pruneRejectedPbFields(
  src: Record<string, any>,
  err: any
): Record<string, any> | null {
  const fieldErrors = err?.response?.data || err?.data?.data;
  if (!fieldErrors || typeof fieldErrors !== 'object') return null;
  const rejectedKeys = Object.keys(fieldErrors).filter(
    (k) => !['full_name', 'first_name', 'last_name', 'email'].includes(k)
  );
  if (rejectedKeys.length === 0) return null;
  const pruned = { ...src };
  let removed = false;
  rejectedKeys.forEach((k) => {
    if (Object.prototype.hasOwnProperty.call(pruned, k)) {
      delete pruned[k];
      removed = true;
    }
  });
  return removed ? pruned : null;
}

async function resolveLivePocketBaseEmployeeId(criteria: {
  employeeId?: string | null;
  userId?: string | null;
  email?: string | null;
}): Promise<string | null> {
  const targetEmpId = String(criteria.employeeId || '').trim();
  const targetUserId = String(criteria.userId || '').trim();
  const targetEmail = String(criteria.email || '').trim().toLowerCase();
  try {
    const res = await safePbGetFullList<any>('employees', {
      pageSize: 200,
      skipCache: true,
    });
    const list = Array.isArray(res.data) ? res.data : [];
    const pickBest = (candidates: any[]): any | null => {
      if (candidates.length === 0) return null;
      if (candidates.length === 1) return candidates[0];
      return [...candidates].sort((a, b) => {
        const aLinked = isValidPocketBaseId(String(a?.user_id || a?.userId || '')) ? 1 : 0;
        const bLinked = isValidPocketBaseId(String(b?.user_id || b?.userId || '')) ? 1 : 0;
        if (bLinked !== aLinked) return bLinked - aLinked;
        const aMs = Date.parse(String(a?.updated || a?.updated_at || '')) || 0;
        const bMs = Date.parse(String(b?.updated || b?.updated_at || '')) || 0;
        return bMs - aMs;
      })[0];
    };

    // 1. Exact valid PocketBase record ID
    if (targetEmpId && isValidPocketBaseId(targetEmpId)) {
      const byId = list.find((row: any) => String(row?.id || '').trim() === targetEmpId);
      if (byId?.id) return String(byId.id);
    }

    // 2. Canonical match by user_id first
    if (targetUserId && isValidPocketBaseId(targetUserId)) {
      const byUserId = pickBest(
        list.filter((row: any) => String(row?.user_id || row?.userId || '').trim() === targetUserId)
      );
      if (byUserId?.id && isValidPocketBaseId(String(byUserId.id))) {
        return String(byUserId.id);
      }
      const byLegacyId = list.find((row: any) => String(row?.id || '').trim() === targetUserId);
      if (byLegacyId?.id && isValidPocketBaseId(String(byLegacyId.id))) {
        return String(byLegacyId.id);
      }
    }

    // 3. Fallback match by normalized email (lowercase/trimmed)
    if (targetEmail) {
      const byEmail = pickBest(
        list.filter((row: any) => String(row?.email || '').trim().toLowerCase() === targetEmail)
      );
      if (byEmail?.id && isValidPocketBaseId(String(byEmail.id))) {
        return String(byEmail.id);
      }
    }

    return null;
  } catch {
    return null;
  }
}

function stripOptionalApproverFields(src: Record<string, any>): Record<string, any> {
  const {
    is_level1_approver: _l1,
    is_level2_approver: _l2,
    is_final_approver: _lf,
    ...rest
  } = src;
  return rest;
}

function formatDirectPbEmployeeError(err: any, targetId?: string | null, fallback?: string): {
  status: number;
  message: string;
} {
  const status = Number(err?.status ?? err?.response?.code ?? err?.data?.code ?? 0);
  const pbUrl = targetId
    ? `${pocketbaseUrl}/api/collections/employees/records/${encodeURIComponent(targetId)}`
    : `${pocketbaseUrl}/api/collections/employees/records`;
  const detail = formatPocketBaseError(err, fallback || 'PocketBase rejected employee record save.');
  return {
    status,
    message: `${detail} (${pbUrl} — HTTP ${status || 'ERR'})`,
  };
}

async function upsertCanonicalPocketBaseEmployee(input: {
  employeeId?: string | null;
  userId?: string | null;
  email?: string | null;
  payload: Record<string, any>;
  preferDirectId?: boolean;
}): Promise<{
  ok: boolean;
  employee: any;
  employeeId: string | null;
  status: number;
  error: string | null;
  rawError?: any;
}> {
  return withEmployeeUpsertLock(async () => {
    const cleanEmail = String(input.email || input.payload?.email || '').trim().toLowerCase();
    const targetUserId = String(input.userId || input.payload?.user_id || '').trim();
    const explicitEmpId = String(input.employeeId || '').trim();

    const runWithPruning = async (
      op: (body: Record<string, any>) => Promise<{ data: any; error: any }>,
      initialBody: Record<string, any>
    ) => {
      let workingBody = { ...initialBody };
      let res = await op(workingBody);
      for (let attempt = 0; attempt < 8; attempt += 1) {
        if (!res.error || Number(res.error?.status ?? res.error?.response?.code ?? 0) !== 400) {
          break;
        }
        const pruned = pruneRejectedPbFields(workingBody, res.error);
        if (!pruned) break;
        workingBody = pruned;
        res = await op(workingBody);
      }
      if (res.error && Number(res.error?.status ?? res.error?.response?.code ?? 0) === 400) {
        const stripped = stripOptionalApproverFields(workingBody);
        if (Object.keys(stripped).length < Object.keys(workingBody).length) {
          res = await op(stripped);
        }
      }
      return res;
    };

    const initialLiveLookup =
      input.preferDirectId && isValidPocketBaseId(explicitEmpId)
        ? null
        : await findCanonicalLiveEmployee({
            employeeId: explicitEmpId || null,
            userId: targetUserId || null,
            email: cleanEmail || null,
          });

    let targetId: string | null =
      input.preferDirectId && isValidPocketBaseId(explicitEmpId)
        ? explicitEmpId
        : initialLiveLookup?.match?.id
        ? String(initialLiveLookup.match.id)
        : null;

    if (!targetId && initialLiveLookup && !initialLiveLookup.ok && (explicitEmpId || targetUserId)) {
      const formatted = formatDirectPbEmployeeError(
        initialLiveLookup.error,
        explicitEmpId || null,
        'Could not verify existing PocketBase employee record before saving.'
      );
      return {
        ok: false,
        employee: null,
        employeeId: explicitEmpId || null,
        status: formatted.status,
        error: formatted.message,
        rawError: initialLiveLookup.error,
      };
    }

    if (targetId) {
      let upd = await runWithPruning((body) => safePbUpdate<any>('employees', targetId!, body), input.payload);
      if (upd.error && Number(upd.error?.status ?? upd.error?.response?.code ?? 0) === 404) {
        const resolvedLookup = await findCanonicalLiveEmployee({
          employeeId: targetId,
          userId: targetUserId || null,
          email: cleanEmail || null,
        });
        const resolvedId = resolvedLookup.match?.id ? String(resolvedLookup.match.id) : null;
        if (!resolvedLookup.ok) {
          const formatted = formatDirectPbEmployeeError(
            upd.error,
            targetId,
            'PocketBase rejected employee record update.'
          );
          return {
            ok: false,
            employee: null,
            employeeId: targetId,
            status: formatted.status,
            error: formatted.message,
            rawError: upd.error,
          };
        }
        if (resolvedId && resolvedId === targetId) {
          // Record still exists in PocketBase: HTTP 404 on PATCH means PocketBase `employees` updateRule denied this role
          const pbUrl = `${pocketbaseUrl}/api/collections/employees/records/${encodeURIComponent(targetId)}`;
          return {
            ok: false,
            employee: null,
            employeeId: targetId,
            status: 404,
            error: `PocketBase rejected employee record update: permission denied by employees Update Rule (${pbUrl} — HTTP 404).`,
            rawError: upd.error,
          };
        }
        if (resolvedId && resolvedId !== targetId) {
          targetId = resolvedId;
          upd = await runWithPruning((body) => safePbUpdate<any>('employees', targetId!, body), input.payload);
        } else {
          targetId = null;
        }
      }
      if (targetId) {
        if (!upd.error && upd.data?.id) {
          return {
            ok: true,
            employee: upd.data,
            employeeId: String(upd.data.id),
            status: 200,
            error: null,
          };
        }
        const formatted = formatDirectPbEmployeeError(
          upd.error,
          targetId,
          'PocketBase rejected employee record update.'
        );
        return {
          ok: false,
          employee: null,
          employeeId: targetId,
          status: formatted.status,
          error: formatted.message,
          rawError: upd.error,
        };
      }
    }

    // Final live duplicate check before creating a new `employees` row (by user_id OR normalized email)
    if (targetUserId || cleanEmail) {
      const preCreateLookup = await findCanonicalLiveEmployee({
        userId: targetUserId || null,
        email: cleanEmail || null,
      });
      if (preCreateLookup.ok && preCreateLookup.match?.id) {
        const matchedId = String(preCreateLookup.match.id);
        const upd = await runWithPruning((body) => safePbUpdate<any>('employees', matchedId, body), input.payload);
        if (!upd.error && upd.data?.id) {
          return {
            ok: true,
            employee: upd.data,
            employeeId: String(upd.data.id),
            status: 200,
            error: null,
          };
        }
        const formatted = formatDirectPbEmployeeError(
          upd.error,
          matchedId,
          'PocketBase rejected employee record update.'
        );
        return {
          ok: false,
          employee: null,
          employeeId: matchedId,
          status: formatted.status,
          error: formatted.message,
          rawError: upd.error,
        };
      }
    }

    let ins = await runWithPruning((body) => safePbCreate<any>('employees', body), input.payload);
    if (ins.error && Number(ins.error?.status ?? ins.error?.response?.code ?? 0) === 400 && (targetUserId || cleanEmail)) {
      const existingLookup = await findCanonicalLiveEmployee({
        userId: targetUserId || null,
        email: cleanEmail || null,
      });
      const existingId = existingLookup.match?.id ? String(existingLookup.match.id) : null;
      if (existingId) {
        const upd = await runWithPruning((body) => safePbUpdate<any>('employees', existingId, body), input.payload);
        if (!upd.error && upd.data?.id) {
          return {
            ok: true,
            employee: upd.data,
            employeeId: String(upd.data.id),
            status: 200,
            error: null,
          };
        }
        ins = upd;
        targetId = existingId;
      }
    }

    if (!ins.error && ins.data?.id) {
      return {
        ok: true,
        employee: ins.data,
        employeeId: String(ins.data.id),
        status: 200,
        error: null,
      };
    }

    const formatted = formatDirectPbEmployeeError(
      ins.error,
      targetId,
      'PocketBase rejected employee record creation.'
    );
    return {
      ok: false,
      employee: null,
      employeeId: targetId,
      status: formatted.status,
      error: formatted.message,
      rawError: ins.error,
    };
  });
}

async function saveEmployeeViaServerApi(input: {
  employeeId?: string | null;
  userId?: string | null;
  email?: string | null;
  branchId?: string | null;
  roleId?: string | null;
  payload: Record<string, any>;
  isFinanceAssistant?: boolean;
  profileSyncOnly?: boolean;
  skipDirectPbFallback?: boolean;
}): Promise<{
  ok: boolean;
  employee: any;
  linkedUserId: string | null;
  error: string | null;
  status?: number;
  routeUnavailable?: boolean;
  persistedDirectPb?: boolean;
}> {
  const apiUrl = '/api/hr/employees/save';
  const isRouteUnavailable = (status: number, contentType: string, parsedJson: any) =>
    status === 404 ||
    status === 405 ||
    status === 501 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    (!contentType.includes('application/json') && parsedJson === null);

  const runDirectPbFallback = async (apiFallbackLabel: string) => {
    if (input.profileSyncOnly || input.skipDirectPbFallback) {
      return {
        ok: false,
        employee: null,
        linkedUserId: null,
        error: null,
        routeUnavailable: true,
      };
    }
    const directRes = await upsertCanonicalPocketBaseEmployee({
      employeeId: input.employeeId,
      userId: input.userId,
      email: input.email,
      payload: input.payload,
    });
    if (directRes.ok && directRes.employee?.id) {
      return {
        ok: true,
        employee: directRes.employee,
        linkedUserId:
          directRes.employee?.user_id && isValidPocketBaseId(String(directRes.employee.user_id))
            ? String(directRes.employee.user_id)
            : null,
        error: null,
        status: 200,
        routeUnavailable: true,
        persistedDirectPb: true,
      };
    }
    return {
      ok: false,
      employee: null,
      linkedUserId: null,
      error: `${directRes.error || 'PocketBase rejected employee record save.'} [API fallback from ${apiFallbackLabel}]`,
      status: directRes.status,
      routeUnavailable: true,
    };
  };

  if (typeof window === 'undefined') {
    return runDirectPbFallback(`${apiUrl} (no window context)`);
  }
  try {
    const token = pb.authStore.token || '';
    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(input),
    });
    const contentType = String(response.headers.get('content-type') || '').toLowerCase();
    const json = await response.json().catch(() => null);
    if (response.ok && json?.success) {
      return {
        ok: true,
        employee: json.employee || null,
        linkedUserId: json.linkedUserId ? String(json.linkedUserId) : null,
        error: null,
        status: response.status,
      };
    }
    if (isRouteUnavailable(response.status, contentType, json)) {
      return runDirectPbFallback(`${apiUrl} HTTP ${response.status}`);
    }
    return {
      ok: false,
      employee: null,
      linkedUserId: null,
      error: `${json?.error || 'Backend save failed.'} (${apiUrl} — HTTP ${response.status})`,
      status: response.status,
      routeUnavailable: false,
    };
  } catch (err: any) {
    return runDirectPbFallback(`${apiUrl} (${err?.message || 'network error'})`);
  }
}

function splitStaffName(rawName?: string | null, email?: string | null): { first_name: string; last_name: string } {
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
  const emailUser = String(email || '').trim().split('@')[0] || '';
  const parts = emailUser.split(/[._-]+/).filter(Boolean);
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  if (parts.length === 0) {
    return { first_name: '', last_name: '' };
  }
  return {
    first_name: cap(parts[0]),
    last_name: parts.length > 1 ? parts.slice(1).map(cap).join(' ') : '',
  };
}

function formatFirmRoleTitle(role?: string | null, roleTitle?: string | null, roleId?: string | null): string {
  return resolveRoleDisplayTitle(role, roleTitle, roleId, 'Firm Staff');
}

interface RawFirmUserProfile {
  id: string;
  full_name?: string | null;
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  role?: string | null;
  role_id?: string | null;
  role_title?: string | null;
  job_title?: string | null;
  jobTitle?: string | null;
  department?: string | null;
  title?: string | null;
  branch_id?: string | null;
  branch?: string | null;
  branch_name?: string | null;
  branchName?: string | null;
  is_suspended?: boolean | null;
  created_at?: string | null;
  updated_at?: string | null;
  employee_id?: string | null;
  is_employee?: boolean | null;
  date_of_birth?: string | null;
  is_level1_approver?: boolean | null;
  is_level2_approver?: boolean | null;
  is_final_approver?: boolean | null;
  can_approve_leave?: boolean | null;
  approverFlagsUpdatedAt?: string | null;
}

function resolveHrFullName(input: {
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

function buildEmployeeFromFirmProfile(profile: RawFirmUserProfile): HrEmployee {
  const resolvedFullName = resolveHrFullName({
    full_name: profile.full_name,
    name: profile.name,
    email: profile.email,
  });
  const { first_name, last_name } = splitStaffName(resolvedFullName, profile.email);
  const cleanProfileBranchId = sanitizeRoleInputValue(profile.branch_id);
  const cleanProfileBranchName = sanitizeRoleInputValue(
    profile.branch_name || profile.branchName || profile.branch
  );
  const hasExplicitProfileBranch = Boolean(cleanProfileBranchId || cleanProfileBranchName);
  const branchMeta = hasExplicitProfileBranch
    ? resolveCanonicalBranchMeta(cleanProfileBranchId || null, cleanProfileBranchName || null)
    : null;
  const branchLabel = cleanProfileBranchName || branchMeta?.name || '';
  const cleanRole = sanitizeRoleInputValue(profile.role);
  const cleanRoleId = sanitizeRoleInputValue(profile.role_id);
  const cleanRoleTitle = sanitizeRoleInputValue(profile.role_title);
  const cleanJobTitle = resolveEmployeeJobTitleValue(profile);
  const roleMeta = resolveCanonicalRoleMeta(
    cleanRole,
    cleanRoleId,
    undefined,
    profile.email,
    cleanRoleTitle
  );
  const resolvedRoleTitle = formatFirmRoleTitle(roleMeta.role, cleanRoleTitle || roleMeta.roleTitle, roleMeta.roleId);
  return {
    id: profile.id,
    full_name: resolvedFullName,
    first_name,
    last_name,
    email: profile.email ? profile.email.trim() : null,
    phone_number: profile.phone ? String(profile.phone).trim() : null,
    date_of_birth: extractDobFromRecord(profile),
    job_title: cleanJobTitle || null,
    department: resolveEmployeeDepartmentValue((profile as any).department) || null,
    branch_id: branchMeta?.id || null,
    branch_name: branchLabel || null,
    branch: branchLabel || null,
    role: roleMeta.role,
    role_id: roleMeta.roleId,
    role_title: resolvedRoleTitle,
    status: profile.is_suspended ? 'Inactive' : 'Active',
    is_active: !Boolean(profile.is_suspended),
    created_at: profile.created_at || undefined,
    user_id: isValidPocketBaseId(profile.id) ? profile.id : null,
    is_employee: profile.is_employee !== undefined && profile.is_employee !== null ? Boolean(profile.is_employee) : true,
    has_user_account: true,
    is_system_user: true,
    can_approve_leave: Boolean(
      profile.can_approve_leave ??
        (profile.is_level1_approver || profile.is_level2_approver || profile.is_final_approver)
    ),
    is_level1_approver: Boolean(profile.is_level1_approver),
    is_level2_approver: Boolean(profile.is_level2_approver),
    is_final_approver: Boolean(profile.is_final_approver),
    source: 'firm_profile',
    linked_profile_id: profile.id,
  };
}

async function fetchConnectedFirmProfiles(
  fallbackUsers?: any[],
  skipCache: boolean = false
): Promise<RawFirmUserProfile[]> {
  const byEmail = new Map<string, RawFirmUserProfile>();
  const withoutEmail: RawFirmUserProfile[] = [];

  const localDeleted = readDeletedUsersLocally();
  const deletedEmailSet = new Set<string>(
    localDeleted.map((d) => String(d?.email || '').trim().toLowerCase()).filter(Boolean)
  );
  const deletedIdSet = new Set<string>(
    localDeleted.map((d) => String(d?.id || '').trim()).filter(Boolean)
  );

  try {
    let data: any[] = [];
    let error: any = null;
    if (!skipCache) {
      const cachedRes = await safePbGetFullList<any>('users', {
        pageSize: 200,
        cacheTtlMs: 45000,
        skipCache: false,
      });
      data = Array.isArray(cachedRes.data) ? cachedRes.data : [];
      error = cachedRes.error;
    } else {
      try {
        data = await pb.collection('users').getFullList({ requestKey: null });
      } catch (directErr: any) {
        const res = await safePbGetFullList<any>('users', {
          pageSize: 200,
          skipCache: true,
        });
        data = Array.isArray(res.data) ? res.data : [];
        error = res.error || directErr;
      }
    }

    if (typeof window !== 'undefined') {
      try {
        const token = pb.authStore.token || '';
        const res = await fetch('/api/profiles', {
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        });
        const profilesCt = String(res.headers.get('content-type') || '').toLowerCase();
        if (res.ok && profilesCt.includes('application/json')) {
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
            json.data.forEach((item: any) => {
              if (!item || isPlaceholderFirmStaffRecord(item) || isDeletedUserMatch(item, deletedEmailSet, deletedIdSet)) {
                return;
              }
              const id = String(item.id || '').trim();
              const em = String(item.email || '').trim().toLowerCase();
              const matchIdx = data.findIndex(
                (r: any) =>
                  (id && String(r?.id || '').trim() === id) ||
                  (em && String(r?.email || '').trim().toLowerCase() === em)
              );
              if (matchIdx >= 0) {
                const existingRow = data[matchIdx];
                const serverFlagMs = Date.parse(String(item.approverFlagsUpdatedAt || '')) || 0;
                const existingFlagMs = Date.parse(String(existingRow?.approverFlagsUpdatedAt || '')) || 0;
                const existingMissingFlags =
                  existingRow?.is_level1_approver === undefined &&
                  existingRow?.is_level2_approver === undefined &&
                  existingRow?.is_final_approver === undefined;
                const serverUpdatedMs = Date.parse(String(item.updated || item.updated_at || item.updatedAt || '')) || 0;
                const existingUpdatedMs = Date.parse(String(existingRow?.updated || existingRow?.updated_at || existingRow?.updatedAt || '')) || 0;
                const srvRole = sanitizeRoleInputValue(item.role);
                const srvRoleId = sanitizeRoleInputValue(item.role_id || item.roleId);
                const srvRoleTitle = sanitizeRoleInputValue(item.role_title || item.roleTitle || item.title);
                const exRole = sanitizeRoleInputValue(existingRow?.role);
                const exRoleId = sanitizeRoleInputValue(existingRow?.role_id || existingRow?.roleId);
                const exRoleTitle = sanitizeRoleInputValue(existingRow?.role_title || existingRow?.roleTitle || existingRow?.title);
                const exHasExplicit = Boolean(
                  exRoleId || exRoleTitle || (exRole && !['lawyer'].includes(exRole.toLowerCase()))
                );
                const srvHasExplicit = Boolean(
                  srvRoleId || srvRoleTitle || (srvRole && !['lawyer'].includes(srvRole.toLowerCase()))
                );
                const preferServerRole = Boolean(
                  (srvRole || srvRoleId || srvRoleTitle) &&
                    (serverUpdatedMs >= existingUpdatedMs - 5000 ||
                      !exHasExplicit ||
                      (srvHasExplicit && !exHasExplicit))
                );
                const mergedProfileRow = { ...existingRow };
                if (preferServerRole) {
                  if (srvRole) mergedProfileRow.role = srvRole;
                  if (srvRoleId) mergedProfileRow.role_id = srvRoleId;
                  if (srvRoleTitle) mergedProfileRow.role_title = srvRoleTitle;
                  if (item.is_super_admin !== undefined) mergedProfileRow.is_super_admin = Boolean(item.is_super_admin);
                  if (item.is_branch_admin !== undefined) mergedProfileRow.is_branch_admin = Boolean(item.is_branch_admin);
                  if (item.branch_id) mergedProfileRow.branch_id = item.branch_id;
                  if (item.branch_name || item.branch) {
                    mergedProfileRow.branch_name = item.branch_name || item.branch;
                    mergedProfileRow.branch = item.branch || item.branch_name;
                  }
                  if (item.updated || item.updated_at || item.updatedAt) {
                    mergedProfileRow.updated_at = item.updated_at || item.updated || item.updatedAt;
                  }
                }
                const preferServerMeta = serverUpdatedMs >= existingUpdatedMs - 5000;
                const cleanSrvJobTitle = sanitizeRoleInputValue(item.job_title ?? item.jobTitle);
                if (preferServerMeta && ('job_title' in item || 'jobTitle' in item)) {
                  mergedProfileRow.job_title = cleanSrvJobTitle;
                } else if (!sanitizeRoleInputValue(mergedProfileRow.job_title ?? mergedProfileRow.jobTitle) && cleanSrvJobTitle) {
                  mergedProfileRow.job_title = cleanSrvJobTitle;
                }
                const cleanSrvDept = resolveEmployeeDepartmentValue(item.department);
                if (cleanSrvDept && (preferServerMeta || !resolveEmployeeDepartmentValue(mergedProfileRow.department))) {
                  mergedProfileRow.department = cleanSrvDept;
                }
                if (preferServerMeta && item.is_suspended !== undefined) {
                  mergedProfileRow.is_suspended = Boolean(item.is_suspended);
                }
                if (preferServerMeta && (item.full_name || item.name)) {
                  mergedProfileRow.full_name = item.full_name || item.name;
                  mergedProfileRow.name = item.name || item.full_name;
                }
                if (serverFlagMs >= existingFlagMs && (serverFlagMs > 0 || existingMissingFlags)) {
                  if (item.is_level1_approver !== undefined || item.isLevel1Approver !== undefined) {
                    mergedProfileRow.is_level1_approver = Boolean(item.is_level1_approver ?? item.isLevel1Approver);
                  }
                  if (item.is_level2_approver !== undefined || item.isLevel2Approver !== undefined) {
                    mergedProfileRow.is_level2_approver = Boolean(item.is_level2_approver ?? item.isLevel2Approver);
                  }
                  if (item.is_final_approver !== undefined || item.isFinalApprover !== undefined) {
                    mergedProfileRow.is_final_approver = Boolean(item.is_final_approver ?? item.isFinalApprover);
                  }
                  if (item.can_approve_leave !== undefined || item.canApproveLeave !== undefined) {
                    mergedProfileRow.can_approve_leave = Boolean(item.can_approve_leave ?? item.canApproveLeave);
                  }
                  if (item.approverFlagsUpdatedAt) {
                    mergedProfileRow.approverFlagsUpdatedAt = item.approverFlagsUpdatedAt;
                  }
                }
                data[matchIdx] = mergedProfileRow;
                return;
              }
              data.push(item);
            });
          }
        }
      } catch {
        // ignore
      }
    }

    console.log('[HR Sync Debug] fetchConnectedFirmProfiles() PB users query:', {
      skipCache,
      pbUsersCount: Array.isArray(data) ? data.length : 0,
      error: error ? formatPocketBaseError(error) : null,
      fallbackUsersCount: Array.isArray(fallbackUsers) ? fallbackUsers.length : 0,
    });
    if (Array.isArray(data)) {
      data.forEach((row: any) => {
        if (!row || isPlaceholderFirmStaffRecord(row) || isDeletedUserMatch(row, deletedEmailSet, deletedIdSet)) {
          return;
        }
        const resolvedFullName = resolveHrFullName({
          full_name: row.full_name,
          name: row.name,
          email: row.email,
        });
        const mapped: RawFirmUserProfile = {
          id: row.id,
          full_name: resolvedFullName,
          name: resolvedFullName,
          email: row.email || null,
          phone: row.phone || null,
          role: row.role || null,
          role_id: row.role_id || row.roleId || null,
          role_title: row.role_title || row.roleTitle || null,
          job_title: sanitizeRoleInputValue(row.job_title || row.jobTitle) || null,
          department: resolveEmployeeDepartmentValue(row.department) || null,
          branch_id: row.branch_id || row.branchId || null,
          branch: row.branch || row.branch_name || null,
          branch_name: row.branch_name || row.branch || null,
          is_suspended: Boolean(row.is_suspended),
          created_at: row.created || row.created_at || null,
          updated_at: row.updated || row.updated_at || row.updatedAt || null,
          employee_id: row.employee_id || row.employeeId || null,
          is_employee: true,
          date_of_birth: extractDobFromRecord(row),
          is_level1_approver: Boolean(row.is_level1_approver ?? row.isLevel1Approver),
          is_level2_approver: Boolean(row.is_level2_approver ?? row.isLevel2Approver),
          is_final_approver: Boolean(row.is_final_approver ?? row.isFinalApprover),
          ...(row.can_approve_leave !== undefined || row.canApproveLeave !== undefined
            ? { can_approve_leave: Boolean(row.can_approve_leave ?? row.canApproveLeave) }
            : {}),
          approverFlagsUpdatedAt: row.approverFlagsUpdatedAt || null,
        };
        const emailKey = String(mapped.email || '').trim().toLowerCase();
        if (emailKey) {
          byEmail.set(emailKey, mapped);
        } else if (mapped.id) {
          withoutEmail.push(mapped);
        }
      });
    }
  } catch (err) {
    console.warn('[HR Sync Debug] fetchConnectedFirmProfiles() PB users query threw, falling back to AppContext:', err);
  }

  if (Array.isArray(fallbackUsers)) {
    fallbackUsers.forEach((u: any) => {
      if (!u || isPlaceholderFirmStaffRecord(u) || isDeletedUserMatch(u, deletedEmailSet, deletedIdSet)) {
        return;
      }
      const emailKey = String(u?.email || '').trim().toLowerCase();
      if (emailKey && !byEmail.has(emailKey)) {
        const resolvedFullName = resolveHrFullName({
          full_name: u.full_name,
          name: u.name,
          email: u.email,
        });
        byEmail.set(emailKey, {
          id: u.id,
          full_name: resolvedFullName,
          name: resolvedFullName,
          email: u.email,
          phone: u.phone || null,
          role: u.role,
          role_id: u.roleId || u.role_id || null,
          role_title: u.roleTitle || null,
          job_title: sanitizeRoleInputValue(u.jobTitle || u.job_title) || null,
          department: resolveEmployeeDepartmentValue(u.department) || null,
          branch_id: u.branchId || u.branch_id || null,
          branch_name: u.branchName || u.branch || null,
          is_suspended: u.isSuspended || u.isActive === false,
          updated_at: u.updated || u.updated_at || u.updatedAt || null,
          employee_id: u.employeeId || u.employee_id || null,
          is_employee: true,
          date_of_birth: extractDobFromRecord(u),
          is_level1_approver: Boolean(u.isLevel1Approver ?? u.is_level1_approver),
          is_level2_approver: Boolean(u.isLevel2Approver ?? u.is_level2_approver),
          is_final_approver: Boolean(u.isFinalApprover ?? u.is_final_approver),
          ...(u.canApproveLeave !== undefined || u.can_approve_leave !== undefined
            ? { can_approve_leave: Boolean(u.canApproveLeave ?? u.can_approve_leave) }
            : {}),
        });
      }
    });
  }

  const combined = [...Array.from(byEmail.values()), ...withoutEmail];
  console.log('[HR Sync Debug] fetchConnectedFirmProfiles() returning:', {
    count: combined.length,
    emails: combined.map((p) => p.email || p.id),
  });
  return combined;
}

function mergeEmployeesWithFirmProfiles(
  dbEmployees: HrEmployee[],
  firmProfiles: RawFirmUserProfile[]
): { merged: HrEmployee[]; unsyncedProfiles: RawFirmUserProfile[] } {
  const localOverrides = readLocalHrOverrides();
  const profileByEmail = new Map<string, RawFirmUserProfile>();
  const profileById = new Map<string, RawFirmUserProfile>();
  const profileByEmployeeId = new Map<string, RawFirmUserProfile>();

  firmProfiles.forEach((p) => {
    const emailKey = String(p.email || '').trim().toLowerCase();
    if (emailKey) profileByEmail.set(emailKey, p);
    if (p.id) profileById.set(p.id, p);
    if (p.employee_id) profileByEmployeeId.set(String(p.employee_id), p);
  });

  const matchedProfileKeys = new Set<string>();
  const dedupedMap = new Map<string, HrEmployee>();

  dbEmployees.forEach((emp) => {
    if (isPlaceholderFirmStaffRecord(emp)) return;
    const emailKey = String(emp.email || '').trim().toLowerCase();
    const matchedProfile =
      (emp.user_id ? profileById.get(String(emp.user_id)) : undefined) ||
      profileByEmployeeId.get(emp.id) ||
      (emailKey ? profileByEmail.get(emailKey) : undefined) ||
      profileById.get(emp.id);

    if (matchedProfile) {
      if (matchedProfile.email) matchedProfileKeys.add(matchedProfile.email.trim().toLowerCase());
      matchedProfileKeys.add(matchedProfile.id);
    }

    const override =
      (emailKey ? localOverrides[emailKey] : undefined) || localOverrides[emp.id.toLowerCase()] || {};

    const linkedUid = emp.user_id || matchedProfile?.id || null;
    const overrideAny = override as any;
    const hasExplicitAccountOverride =
      overrideAny.has_user_account !== undefined ||
      overrideAny.hasUserAccount !== undefined ||
      overrideAny.is_system_user !== undefined ||
      overrideAny.isSystemUser !== undefined;
    const hasSystemAccount = Boolean(
      matchedProfile ||
        isValidPocketBaseId(linkedUid) ||
        (hasExplicitAccountOverride
          ? Boolean(
              overrideAny.has_user_account ??
                overrideAny.hasUserAccount ??
                overrideAny.is_system_user ??
                overrideAny.isSystemUser
            )
          : Boolean(emp.has_user_account || emp.is_system_user))
    );
    const overrideUpdatedMs = Date.parse(String(overrideAny.updated_at || overrideAny.updatedAt || '')) || 0;
    const empUpdatedMs = Date.parse(String((emp as any).updated || (emp as any).updated_at || '')) || 0;
    const profileUpdatedMs = Date.parse(String(matchedProfile?.updated_at || '')) || 0;

    const ovRole = sanitizeRoleInputValue(overrideAny.role);
    const ovRoleId = sanitizeRoleInputValue(overrideAny.role_id || overrideAny.roleId);
    const ovTitle = sanitizeRoleInputValue(overrideAny.role_title);
    const ovJobTitle = resolveEmployeeJobTitleValue(overrideAny);
    const empRole = sanitizeRoleInputValue(emp.role);
    const empRoleId = sanitizeRoleInputValue(emp.role_id || (emp as any).roleId);
    const empTitle = sanitizeRoleInputValue(emp.role_title);
    const empJobTitle = resolveEmployeeJobTitleValue(emp);
    const profRole = sanitizeRoleInputValue(matchedProfile?.role);
    const profRoleId = sanitizeRoleInputValue(matchedProfile?.role_id);
    const profTitle = sanitizeRoleInputValue(matchedProfile?.role_title);
    const profJobTitle = resolveEmployeeJobTitleValue(matchedProfile);

    const empHasExplicitRole = Boolean(
      empRoleId || empTitle || (empRole && !['lawyer'].includes(empRole.toLowerCase()))
    );
    const profHasExplicitRole = Boolean(
      profRoleId || profTitle || (profRole && !['lawyer'].includes(profRole.toLowerCase()))
    );
    const ovHasRole = Boolean(ovRole || ovRoleId || ovTitle);
    const preferOverrideRole = Boolean(
      ovHasRole &&
        (overrideUpdatedMs >= Math.max(empUpdatedMs, profileUpdatedMs) - 5000 ||
          (!empHasExplicitRole && !profHasExplicitRole))
    );
    const preferProfileRole = Boolean(
      !preferOverrideRole &&
        matchedProfile &&
        (profRole || profRoleId || profTitle) &&
        ((profileUpdatedMs > 0 && profileUpdatedMs > empUpdatedMs + 2000) ||
          (!empHasExplicitRole && profHasExplicitRole))
    );

    const winningRawRole = preferOverrideRole
      ? (ovRole || (preferProfileRole ? profRole : empRole) || empRole || profRole)
      : preferProfileRole
      ? (profRole || empRole || ovRole)
      : (empRole || profRole || ovRole);
    const winningRawRoleId = preferOverrideRole
      ? (ovRoleId || (preferProfileRole ? profRoleId : empRoleId) || empRoleId || profRoleId)
      : preferProfileRole
      ? (profRoleId || empRoleId || ovRoleId)
      : (empRoleId || profRoleId || ovRoleId);
    const mergedRoleTitleCandidate = preferOverrideRole
      ? (ovTitle || (preferProfileRole ? profTitle : empTitle) || empTitle || profTitle)
      : preferProfileRole
      ? (profTitle || empTitle || ovTitle)
      : (empTitle || profTitle || ovTitle);

    const mergedRoleMeta = resolveCanonicalRoleMeta(
      winningRawRole,
      winningRawRoleId,
      undefined,
      emp.email || matchedProfile?.email,
      mergedRoleTitleCandidate
    );
    const resolvedMergedRoleTitle = formatFirmRoleTitle(
      mergedRoleMeta.role,
      mergedRoleTitleCandidate || mergedRoleMeta.roleTitle,
      mergedRoleMeta.roleId
    );
    const resolvedMergedJobTitle = (() => {
      if (
        ('job_title' in overrideAny || 'jobTitle' in overrideAny) &&
        overrideUpdatedMs >= Math.max(empUpdatedMs, profileUpdatedMs) - 5000
      ) {
        return ovJobTitle;
      }
      if (matchedProfile && profileUpdatedMs > empUpdatedMs + 2000 && ('job_title' in matchedProfile || 'jobTitle' in matchedProfile)) {
        return profJobTitle || '';
      }
      if (empJobTitle) return empJobTitle;
      return ovJobTitle || profJobTitle || '';
    })();
    const resolvedMergedDepartment = resolveEmployeeDepartmentValue(
      overrideAny.department !== undefined && overrideUpdatedMs >= Math.max(empUpdatedMs, profileUpdatedMs) - 5000
        ? overrideAny.department
        : emp.department || (matchedProfile as any)?.department || overrideAny.department
    );
    const preferFreshOvBranch =
      Boolean(overrideAny.branch_id || overrideAny.branch_name || overrideAny.branch) &&
      overrideUpdatedMs >= Math.max(empUpdatedMs, profileUpdatedMs) - 5000;
    const preferFreshProfBranch =
      !preferFreshOvBranch &&
      Boolean(matchedProfile?.branch_id || matchedProfile?.branch_name || matchedProfile?.branch) &&
      profileUpdatedMs > empUpdatedMs + 2000;
    const rawMergedBranchId = sanitizeRoleInputValue(
      preferFreshOvBranch
        ? (overrideAny.branch_id || emp.branch_id || matchedProfile?.branch_id || '')
        : preferFreshProfBranch
        ? (matchedProfile?.branch_id || emp.branch_id || overrideAny.branch_id || '')
        : (overrideAny.branch_id || emp.branch_id || matchedProfile?.branch_id || '')
    );
    const rawMergedBranchName = sanitizeRoleInputValue(
      preferFreshOvBranch
        ? (overrideAny.branch_name || overrideAny.branch || emp.branch_name || emp.branch || matchedProfile?.branch_name || matchedProfile?.branch || '')
        : preferFreshProfBranch
        ? (matchedProfile?.branch_name || matchedProfile?.branch || emp.branch_name || emp.branch || overrideAny.branch_name || overrideAny.branch || '')
        : (overrideAny.branch_name || overrideAny.branch || emp.branch_name || emp.branch || matchedProfile?.branch_name || matchedProfile?.branch || '')
    );
    const legacyBranchInDept =
      !rawMergedBranchId &&
      !rawMergedBranchName &&
      isOfficeBranchStationName(emp.department)
        ? String(emp.department || '').trim()
        : '';
    const hasMergedBranch = Boolean(rawMergedBranchId || rawMergedBranchName || legacyBranchInDept);
    const mergedBranchMeta = hasMergedBranch
      ? resolveCanonicalBranchMeta(
          rawMergedBranchId || null,
          rawMergedBranchName || legacyBranchInDept || null
        )
      : null;

    const explicitOverrideDob = extractExplicitDobUpdate(override);
    const resolvedDob = explicitOverrideDob.present
      ? explicitOverrideDob.value
      : extractDobFromRecord(emp, matchedProfile);

    const empFlagMs = Date.parse(String(emp.approverFlagsUpdatedAt || '')) || 0;
    const profileFlagMs = Date.parse(String(matchedProfile?.approverFlagsUpdatedAt || '')) || 0;
    const overrideIsFreshForEmp = Boolean(
      overrideUpdatedMs > 0 && (empUpdatedMs === 0 || overrideUpdatedMs >= empUpdatedMs - 5000)
    );
    const pickMergedFlag = (
      key: 'is_level1_approver' | 'is_level2_approver' | 'is_final_approver'
    ): boolean => {
      if (override[key] !== undefined && overrideIsFreshForEmp) return Boolean(override[key]);
      if (profileFlagMs > empFlagMs && matchedProfile?.[key] !== undefined && matchedProfile?.[key] !== null) {
        return Boolean(matchedProfile[key]);
      }
      if (empFlagMs > profileFlagMs && emp[key] !== undefined) {
        return Boolean(emp[key]);
      }
      if (emp[key] === true || matchedProfile?.[key] === true) return true;
      return Boolean(emp[key] ?? matchedProfile?.[key] ?? override[key]);
    };
    const mergedFlagUpdatedAt =
      profileFlagMs > empFlagMs
        ? matchedProfile?.approverFlagsUpdatedAt || emp.approverFlagsUpdatedAt || null
        : emp.approverFlagsUpdatedAt || matchedProfile?.approverFlagsUpdatedAt || null;

    const rawMergedL1 = pickMergedFlag('is_level1_approver');
    const rawMergedL2 = pickMergedFlag('is_level2_approver');
    const rawMergedFinal = pickMergedFlag('is_final_approver');
    const explicitMergedCanApprove: boolean | undefined =
      typeof (override as any).can_approve_leave === 'boolean' && overrideIsFreshForEmp
        ? (override as any).can_approve_leave
        : typeof emp.can_approve_leave === 'boolean'
        ? profileFlagMs > empFlagMs &&
          profileFlagMs >= empUpdatedMs - 5000 &&
          typeof matchedProfile?.can_approve_leave === 'boolean'
          ? matchedProfile.can_approve_leave
          : emp.can_approve_leave
        : typeof matchedProfile?.can_approve_leave === 'boolean'
        ? matchedProfile.can_approve_leave
        : typeof (override as any).can_approve_leave === 'boolean'
        ? (override as any).can_approve_leave
        : undefined;
    const mergedCanApproveLeave =
      explicitMergedCanApprove !== undefined
        ? explicitMergedCanApprove
        : Boolean(rawMergedL1 || rawMergedL2 || rawMergedFinal);
    const hydrateAllMergedFromCan =
      explicitMergedCanApprove === true && !rawMergedL1 && !rawMergedL2 && !rawMergedFinal;
    const mergedL1 =
      explicitMergedCanApprove === false ? false : hydrateAllMergedFromCan ? true : rawMergedL1;
    const mergedL2 =
      explicitMergedCanApprove === false ? false : hydrateAllMergedFromCan ? true : rawMergedL2;
    const mergedFinal =
      explicitMergedCanApprove === false ? false : hydrateAllMergedFromCan ? true : rawMergedFinal;

    const mergedStatus = hasSystemAccount
      ? (() => {
          const ovStatus = String((override as any).status || '').trim();
          const ovStatusLower = ovStatus.toLowerCase();
          if (
            overrideIsFreshForEmp &&
            (ovStatus ||
              (override as any).is_active !== undefined ||
              (override as any).is_suspended !== undefined)
          ) {
            if (
              (override as any).is_suspended === true ||
              (override as any).is_active === false ||
              ovStatusLower === 'inactive'
            ) {
              return 'Inactive';
            }
            if (ovStatusLower === 'terminated') return 'Terminated';
            return ovStatus || 'Active';
          }
          const empStatusRaw = String(emp.status || '').trim();
          const empStatusLower = empStatusRaw.toLowerCase();
          const empHasExplicitState = emp.is_active !== undefined || empStatusLower !== '';
          if (empHasExplicitState && empUpdatedMs > profileUpdatedMs + 2000) {
            if (emp.is_active === false || empStatusLower === 'inactive') return 'Inactive';
            if (empStatusLower === 'terminated') return 'Terminated';
            return empStatusRaw || 'Active';
          }
          if (
            matchedProfile &&
            profileUpdatedMs > empUpdatedMs + 2000 &&
            matchedProfile.is_suspended !== undefined
          ) {
            return matchedProfile.is_suspended ? 'Inactive' : 'Active';
          }
          if (emp.is_active === false || empStatusLower === 'inactive') return 'Inactive';
          if (empStatusLower === 'terminated') return 'Terminated';
          if (matchedProfile?.is_suspended) return 'Inactive';
          return empStatusRaw || 'Active';
        })()
      : 'Inactive';
    const mergedRow: HrEmployee = {
      ...emp,
      ...override,
      id: emp.id,
      date_of_birth: resolvedDob,
      job_title: resolvedMergedJobTitle || null,
      department: resolvedMergedDepartment || null,
      branch_id: mergedBranchMeta?.id || null,
      branch_name: rawMergedBranchName || mergedBranchMeta?.name || null,
      branch: rawMergedBranchName || mergedBranchMeta?.name || null,
      role: mergedRoleMeta.role,
      role_id: mergedRoleMeta.roleId,
      role_title: resolvedMergedRoleTitle || mergedRoleMeta.roleTitle,
      status: mergedStatus,
      is_active:
        hasSystemAccount &&
        !['inactive', 'terminated'].includes(String(mergedStatus).trim().toLowerCase()),
      user_id: hasSystemAccount ? linkedUid : null,
      is_employee: emp.is_employee !== undefined ? Boolean(emp.is_employee) : true,
      has_user_account: hasSystemAccount,
      is_system_user: hasSystemAccount,
      can_approve_leave: mergedCanApproveLeave,
      is_level1_approver: mergedL1,
      is_level2_approver: mergedL2,
      is_final_approver: mergedFinal,
      approverFlagsUpdatedAt: mergedFlagUpdatedAt,
      source: hasSystemAccount ? 'hr_synced' : 'hr_only',
      linked_profile_id: hasSystemAccount ? (matchedProfile?.id || linkedUid) : null,
    };

    // Canonical deduplication: match by valid PocketBase user_id first (only when emails do not conflict), then normalized email, preferring linked + most recently updated row
    const validUidForDedupe = linkedUid && isValidPocketBaseId(String(linkedUid)) ? String(linkedUid).trim() : '';
    const rawUidKey = validUidForDedupe ? `uid:${validUidForDedupe}` : '';
    const emailDedupeKey = emailKey ? `email:${emailKey}` : '';
    const candidateByUid = rawUidKey ? dedupedMap.get(rawUidKey) : undefined;
    const candidateByUidEmail = candidateByUid
      ? String(candidateByUid.email || '').trim().toLowerCase()
      : '';
    const uidEmailsConflict = Boolean(
      candidateByUid && emailKey && candidateByUidEmail && emailKey !== candidateByUidEmail
    );
    const uidKey = uidEmailsConflict ? '' : rawUidKey;
    const existingByUid = uidKey ? candidateByUid : undefined;
    const existingByEmail = emailDedupeKey ? dedupedMap.get(emailDedupeKey) : undefined;
    const canonicalKey =
      (existingByUid ? uidKey : '') ||
      (existingByEmail ? emailDedupeKey : '') ||
      uidKey ||
      emailDedupeKey ||
      `id:${emp.id}`;
    const existing = dedupedMap.get(canonicalKey) || existingByUid || existingByEmail;
    const existingUpdatedMs = existing
      ? Date.parse(String((existing as any).updated || (existing as any).updated_at || '')) || 0
      : 0;
    const empCreatedMs = Date.parse(String((emp as any).created || (emp as any).created_at || '')) || 0;
    const existingCreatedMs = existing
      ? Date.parse(String((existing as any).created || (existing as any).created_at || '')) || 0
      : 0;
    const shouldReplace =
      !existing ||
      (mergedRow.source === 'hr_synced' && existing.source !== 'hr_synced') ||
      (mergedRow.source === existing.source &&
        (empUpdatedMs > existingUpdatedMs ||
          (empUpdatedMs === existingUpdatedMs && empCreatedMs >= existingCreatedMs)));
    if (shouldReplace) {
      const combinedRow: HrEmployee = existing
        ? {
            ...existing,
            ...mergedRow,
            phone_number: mergedRow.phone_number || existing.phone_number || null,
            date_of_birth: extractDobFromRecord(mergedRow, existing),
            user_id: mergedRow.user_id || existing.user_id || null,
            linked_profile_id: mergedRow.linked_profile_id || existing.linked_profile_id || null,
          }
        : mergedRow;
      dedupedMap.set(canonicalKey, combinedRow);
      if (uidKey && uidKey !== canonicalKey) dedupedMap.delete(uidKey);
      if (emailDedupeKey && emailDedupeKey !== canonicalKey) dedupedMap.delete(emailDedupeKey);
    }
  });

  const unsyncedProfiles: RawFirmUserProfile[] = [];
  firmProfiles.forEach((profile) => {
    if (isPlaceholderFirmStaffRecord(profile)) return;
    const emailKey = String(profile.email || '').trim().toLowerCase();
    const alreadyMatched =
      (emailKey && matchedProfileKeys.has(emailKey)) || matchedProfileKeys.has(profile.id);
    if (!alreadyMatched) {
      unsyncedProfiles.push(profile);
      const baseEmp = buildEmployeeFromFirmProfile(profile);
      const override =
        (emailKey ? localOverrides[emailKey] : undefined) ||
        localOverrides[profile.id.toLowerCase()] ||
        {};
      const explicitOverrideDob = extractExplicitDobUpdate(override);
      const resolvedDob = explicitOverrideDob.present
        ? explicitOverrideDob.value
        : extractDobFromRecord(baseEmp, profile);
      const uidKey = `uid:${profile.id}`;
      const emailDedupeKey = emailKey ? `email:${emailKey}` : '';
      const alreadyInMap = Boolean(
        dedupedMap.has(uidKey) ||
          (emailDedupeKey && dedupedMap.has(emailDedupeKey)) ||
          Array.from(dedupedMap.values()).some(
            (r) =>
              (isValidPocketBaseId(profile.id) && String(r.user_id || '') === profile.id) ||
              (emailKey && String(r.email || '').trim().toLowerCase() === emailKey)
          )
      );
      if (!alreadyInMap) {
        const unsyncedOvRole = sanitizeRoleInputValue((override as any).role);
        const unsyncedOvRoleId = sanitizeRoleInputValue((override as any).role_id);
        const unsyncedOvRoleTitle = sanitizeRoleInputValue((override as any).role_title);
        const unsyncedRoleMeta = resolveCanonicalRoleMeta(
          unsyncedOvRole || baseEmp.role,
          unsyncedOvRoleId || baseEmp.role_id,
          undefined,
          profile.email,
          unsyncedOvRoleTitle || baseEmp.role_title
        );
        const unsyncedTitle = formatFirmRoleTitle(
          unsyncedRoleMeta.role,
          unsyncedOvRoleTitle || baseEmp.role_title || unsyncedRoleMeta.roleTitle,
          unsyncedRoleMeta.roleId
        );
        const unsyncedJobTitle =
          resolveEmployeeJobTitleValue(override) ||
          resolveEmployeeJobTitleValue(baseEmp) ||
          resolveEmployeeJobTitleValue(profile) ||
          null;
        const unsyncedDepartment =
          resolveEmployeeDepartmentValue(
            (override as any).department !== undefined
              ? (override as any).department
              : baseEmp.department || (profile as any).department
          ) || null;
        const unsyncedStatus =
          (override as any).is_suspended === true ||
          (override as any).is_active === false ||
          String((override as any).status || baseEmp.status || '')
            .trim()
            .toLowerCase() === 'inactive'
            ? 'Inactive'
            : String((override as any).status || baseEmp.status || '').trim() || 'Active';
        dedupedMap.set(uidKey || emailDedupeKey || `id:${profile.id}`, {
          ...baseEmp,
          ...override,
          id: baseEmp.id,
          role: unsyncedRoleMeta.role,
          role_id: unsyncedRoleMeta.roleId,
          role_title: unsyncedTitle,
          job_title: unsyncedJobTitle,
          department: unsyncedDepartment,
          status: unsyncedStatus,
          is_active: !['inactive', 'terminated'].includes(unsyncedStatus.toLowerCase()),
          date_of_birth: resolvedDob,
          user_id: isValidPocketBaseId(profile.id) ? profile.id : null,
          is_employee: true,
          has_user_account: true,
          is_system_user: true,
          is_level1_approver: Boolean(override.is_level1_approver ?? profile.is_level1_approver),
          is_level2_approver: Boolean(override.is_level2_approver ?? profile.is_level2_approver),
          is_final_approver: Boolean(override.is_final_approver ?? profile.is_final_approver),
          can_approve_leave: Boolean(
            (override as any).can_approve_leave ??
              profile.can_approve_leave ??
              (override.is_level1_approver ||
                override.is_level2_approver ||
                override.is_final_approver ||
                profile.is_level1_approver ||
                profile.is_level2_approver ||
                profile.is_final_approver)
          ),
          source: 'firm_profile',
          linked_profile_id: profile.id,
        });
      }
    }
  });

  const merged = Array.from(dedupedMap.values());
  merged.sort((a, b) =>
    `${a.first_name} ${a.last_name}`.localeCompare(`${b.first_name} ${b.last_name}`)
  );

  return { merged, unsyncedProfiles };
}

// ============================================================================
// 1. BirthdayWidget
// ============================================================================

export interface BirthdayWidgetProps {
  currentUserId: string;
  onOpenHrModule?: () => void;
  compact?: boolean;
}

function mapMonthlyRecordsToWidgetItems(items: MonthlyBirthdayStaffRecord[]): UpcomingBirthdayItem[] {
  return items.map((item) => {
    const calc = computeDaysUntilBirthday(item.dateOfBirth);
    return {
      id: item.id,
      first_name: item.firstName,
      last_name: item.lastName,
      department: item.department || null,
      job_title: item.role || null,
      date_of_birth: item.dateOfBirth,
      is_today: calc.isToday,
      daysUntil: calc.isToday ? 0 : calc.daysUntil,
      displayDate: calc.displayDate,
    };
  });
}

export const BirthdayWidget: React.FC<BirthdayWidgetProps> = ({
  currentUserId,
  onOpenHrModule,
  compact = false,
}) => {
  const initialEat = useMemo(() => getEatDateParts(), []);
  const currentYear = initialEat.year;
  const [birthdayMonthName, setBirthdayMonthName] = useState<string>(initialEat.monthName);
  const loadedYearMonthRef = useRef<string>(initialEat.yearMonth);

  const [celebrants, setCelebrants] = useState<UpcomingBirthdayItem[]>(() => {
    const cached = readMonthlyStaffBirthdaysCache();
    return cached ? mapMonthlyRecordsToWidgetItems(cached.items) : [];
  });
  const [wishes, setWishes] = useState<HrBirthdayWish[]>([]);
  const [loading, setLoading] = useState<boolean>(() => !readMonthlyStaffBirthdaysCache());
  const [activeWishId, setActiveWishId] = useState<string | null>(null);
  const [wishText, setWishText] = useState<string>('');
  const [sendingWish, setSendingWish] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadBirthdays = useCallback(async (options?: { forceRefresh?: boolean; refreshWishes?: boolean }) => {
    const eatNow = getEatDateParts();
    setBirthdayMonthName(eatNow.monthName);
    loadedYearMonthRef.current = eatNow.yearMonth;

    const existingCache = !options?.forceRefresh ? readMonthlyStaffBirthdaysCache() : null;
    if (!existingCache) {
      setLoading(true);
    }
    setErrorMsg(null);
    try {
      const monthly = await getOrLoadMonthlyStaffBirthdays({
        forceRefresh: options?.forceRefresh,
      });
      const mapped = mapMonthlyRecordsToWidgetItems(monthly.items);
      setCelebrants(mapped);

      if (mapped.length === 0) {
        setWishes([]);
        return;
      }

      const wishRes = await safePbGetFullList<any>('birthday_wishes', {
        sort: '-created',
        pageSize: 100,
        cacheTtlMs: 60000,
        skipCache: Boolean(options?.refreshWishes),
      });

      if (!wishRes.error && Array.isArray(wishRes.data)) {
        const yearFiltered = wishRes.data.filter((w: any) => {
          const wy = w.wish_year
            ? Number(w.wish_year)
            : w.created_at || w.created
            ? new Date(w.created_at || w.created).getFullYear()
            : currentYear;
          return wy === currentYear;
        });
        setWishes(
          yearFiltered.map((w: any) => ({
            ...w,
            created_at: w.created_at || w.created,
          })) as HrBirthdayWish[]
        );
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to load monthly staff birthdays.');
    } finally {
      setLoading(false);
    }
  }, [currentYear]);

  useEffect(() => {
    void loadBirthdays();
  }, [loadBirthdays]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleBirthdayChange = () => {
      const cached = readMonthlyStaffBirthdaysCache();
      if (cached) {
        setCelebrants(mapMonthlyRecordsToWidgetItems(cached.items));
        void loadBirthdays({ forceRefresh: false, refreshWishes: true });
      } else {
        void loadBirthdays({ forceRefresh: true, refreshWishes: true });
      }
    };
    const checkMonthRollover = () => {
      if (getEatDateParts().yearMonth !== loadedYearMonthRef.current) {
        void loadBirthdays({ forceRefresh: false });
      }
    };
    window.addEventListener(STAFF_BIRTHDAYS_UPDATED_EVENT, handleBirthdayChange);
    window.addEventListener('focus', checkMonthRollover);
    return () => {
      window.removeEventListener(STAFF_BIRTHDAYS_UPDATED_EVENT, handleBirthdayChange);
      window.removeEventListener('focus', checkMonthRollover);
    };
  }, [loadBirthdays]);

  const handleSendWish = async (celebrant: UpcomingBirthdayItem) => {
    const trimmed = wishText.trim();
    if (!trimmed) return;
    setSendingWish(true);
    setErrorMsg(null);
    try {
      const safeSenderId = await resolveSafeActorUuid(currentUserId);
      const payload: Record<string, any> = {
        celebrant_id: celebrant.id,
        message: trimmed,
        wish_year: currentYear,
      };
      if (safeSenderId) {
        payload.sender_id = safeSenderId;
      }

      const { data, error } = await safePbCreate<any>('birthday_wishes', payload);
      if (error) throw new Error(formatPocketBaseError(error, 'Could not send birthday wish.'));

      if (data) {
        setWishes((prev) => [{ ...data, created_at: data.created_at || data.created } as HrBirthdayWish, ...prev]);
      } else {
        await loadBirthdays({ forceRefresh: false, refreshWishes: true });
      }
      setWishText('');
      setActiveWishId(null);
      showCleanMessage(`Birthday wish sent to ${celebrant.first_name} ${celebrant.last_name}!`, 'success');
    } catch (err: any) {
      const msg = err?.message || 'Could not send birthday wish.';
      setErrorMsg(msg);
      showCleanMessage(msg, 'error');
    } finally {
      setSendingWish(false);
    }
  };

  const todayCount = celebrants.filter((c) => c.is_today).length;

  return (
    <section className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-rose-50 dark:bg-rose-950/60 border border-rose-200/80 dark:border-rose-800/70 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
            <Cake className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Staff Birthdays &amp; Wishes
              </h3>
              {todayCount > 0 && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 dark:bg-rose-900/60 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800">
                  <Sparkles className="w-3 h-3" />
                  {todayCount} Today
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Firm staff birthdays in {birthdayMonthName}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {onOpenHrModule && (
            <button
              type="button"
              onClick={onOpenHrModule}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold transition cursor-pointer"
            >
              <span>Open HR Suite</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {errorMsg && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {loading ? (
        <div className="py-6 flex items-center justify-center gap-2 text-xs text-slate-500 dark:text-slate-400">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Loading {birthdayMonthName} staff birthdays...</span>
        </div>
      ) : celebrants.length === 0 ? (
        <div className="py-5 px-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-slate-600 dark:text-slate-400">
            No staff birthdays recorded for {birthdayMonthName}. Add employee dates of birth in the HR Directory to see monthly birthdays automatically.
          </div>
          {onOpenHrModule && (
            <button
              type="button"
              onClick={onOpenHrModule}
              className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline shrink-0 cursor-pointer"
            >
              Manage Staff Directory →
            </button>
          )}
        </div>
      ) : (
        <div className={`grid grid-cols-1 ${compact ? '' : 'md:grid-cols-2'} gap-3`}>
          {celebrants.map((person) => {
            const personWishes = wishes.filter((w) => w.celebrant_id === person.id);
            const isComposerOpen = activeWishId === person.id;
            return (
              <div
                key={person.id}
                className={`rounded-xl border p-4 transition-all space-y-3 ${
                  person.is_today
                    ? 'bg-gradient-to-br from-rose-50/80 to-amber-50/50 dark:from-rose-950/30 dark:to-amber-950/20 border-rose-200/90 dark:border-rose-800/70'
                    : 'bg-slate-50/70 dark:bg-slate-800/40 border-slate-200/80 dark:border-slate-800'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`w-10 h-10 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${
                        person.is_today
                          ? 'bg-rose-600 text-white shadow-xs'
                          : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200'
                      }`}
                    >
                      {getInitials(person.first_name, person.last_name)}
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                        {person.first_name} {person.last_name}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {[person.job_title, person.department].filter(Boolean).join(' · ') || 'MK Firm Staff'}
                      </div>
                    </div>
                  </div>

                  <span
                    className={`px-2.5 py-1 rounded-full text-[11px] font-semibold tabular-nums shrink-0 border ${
                      person.is_today
                        ? 'bg-rose-600 text-white border-rose-600'
                        : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    {person.is_today
                      ? 'Today!'
                      : person.daysUntil === 1
                      ? 'Tomorrow'
                      : `${person.displayDate} · ${person.daysUntil}d`}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2 pt-1">
                  <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                    <Heart className="w-3.5 h-3.5 text-rose-500" />
                    {personWishes.length} {personWishes.length === 1 ? 'wish' : 'wishes'} in {currentYear}
                  </span>

                  <button
                    type="button"
                    onClick={() => {
                      if (isComposerOpen) {
                        setActiveWishId(null);
                      } else {
                        setActiveWishId(person.id);
                        setWishText(QUICK_WISH_TEMPLATES[0]);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-rose-300 hover:text-rose-700 dark:hover:text-rose-300 transition cursor-pointer"
                  >
                    <Send className="w-3 h-3" />
                    <span>{isComposerOpen ? 'Close' : 'Send Wish'}</span>
                  </button>
                </div>

                {isComposerOpen && (
                  <div className="pt-2 border-t border-slate-200/80 dark:border-slate-700/80 space-y-2">
                    <div className="flex flex-wrap gap-1.5">
                      {QUICK_WISH_TEMPLATES.map((tpl, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => setWishText(tpl)}
                          className="text-[10px] px-2 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-blue-400 transition cursor-pointer"
                        >
                          Template {idx + 1}
                        </button>
                      ))}
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={wishText}
                        onChange={(e) => setWishText(e.target.value)}
                        placeholder={`Write a birthday note for ${person.first_name}...`}
                        className="flex-1 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-rose-500 focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={sendingWish || !wishText.trim()}
                        onClick={() => handleSendWish(person)}
                        className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold disabled:opacity-50 transition inline-flex items-center gap-1 cursor-pointer"
                      >
                        {sendingWish ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                        <span>Post</span>
                      </button>
                    </div>
                  </div>
                )}

                {personWishes.length > 0 && (
                  <div className="pt-2 border-t border-slate-200/70 dark:border-slate-700/70 space-y-1.5">
                    {personWishes.slice(0, 2).map((w) => (
                      <div
                        key={w.id}
                        className="text-[11px] bg-white/80 dark:bg-slate-900/70 border border-slate-200/70 dark:border-slate-800 rounded-lg px-2.5 py-1.5 text-slate-700 dark:text-slate-300"
                      >
                        “{w.message}”
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};

// ============================================================================
// 2. HrModuleEntry (Full Super Admin HR Management Suite)
// ============================================================================

export interface HrModuleEntryProps {
  currentUser?: ActiveUser | null;
  gateForSuperAdmin?: boolean;
  leaveRequestsOnly?: boolean;
  onPendingLeaveCountChange?: (count: number) => void;
  requisitions?: CashRequisitionItem[];
  requisitionNotifications?: RequisitionNotification[];
  onRefreshRequisitions?: () => Promise<void> | void;
  onCreateRequisition?: (
    input: CreateCashRequisitionInput
  ) => Promise<CashRequisitionItem | null> | CashRequisitionItem | null;
  onDecideRequisition?: (
    req: CashRequisitionItem,
    action: ApprovalActionType,
    reason: string
  ) =>
    | Promise<{ updated: CashRequisitionItem; notification: RequisitionNotification } | null>
    | { updated: CashRequisitionItem; notification: RequisitionNotification }
    | null;
  onMarkAllRequisitionNotificationsRead?: () => void;
  onMarkRequisitionNotificationRead?: (id: string) => void;
}

export const HrModuleEntry: React.FC<HrModuleEntryProps> = ({
  currentUser,
  gateForSuperAdmin = true,
  leaveRequestsOnly = false,
  onPendingLeaveCountChange,
  requisitions,
  requisitionNotifications,
  onRefreshRequisitions,
  onCreateRequisition,
  onDecideRequisition,
  onMarkAllRequisitionNotificationsRead,
  onMarkRequisitionNotificationRead,
}) => {
  const { availableUsers, branches, roles, systemSettings, refreshStaffFromSupabase } = useApp();
  const configuredHolidays = systemSettings?.publicHolidays;
  const canViewAllLeaves = canActorViewAllLeaveRequests(currentUser as any);
  const isAuthorized =
    !gateForSuperAdmin ||
    canAccessHrManagement(currentUser) ||
    Boolean(
      leaveRequestsOnly &&
        (canViewAllLeaves ||
          canAccessApprovalsNav(currentUser) ||
          canAccessApprovalsModule(currentUser as any))
    );
  const isSuperAdmin = isSuperAdminUser(currentUser);
  const isManagingPartner = isManagingPartnerUser(currentUser);
  const canDeleteEmployees = canDeleteStaffOrEmployee(currentUser);
  const isAdminFinanceAssistant = !isSuperAdmin && !isManagingPartner && isAdminFinanceAssistantUser(currentUser);
  const isFinanceAssistantOnly = !isSuperAdmin && !isManagingPartner && isFinanceAssistantUser(currentUser);
  const isFinanceAssistant = !isSuperAdmin && !isManagingPartner && isAnyFinanceAssistantUser(currentUser);
  const canAddEmployees = isAuthorized && !leaveRequestsOnly && !isFinanceAssistantOnly;
  const canEditEmployees = isAuthorized && !leaveRequestsOnly;
  const canApproveRequisitions = canApproveCashRequisitions(currentUser);
  const pendingRequisitionsCount = useMemo(
    () =>
      (requisitions || []).filter(
        (r) => resolveRequisitionItemStatus(r) === 'Pending Approval'
      ).length,
    [requisitions]
  );

  const [activeSubTab, setActiveSubTab] = useState<
    'employees' | 'leaves' | 'policies' | 'birthdays' | 'erequisition'
  >('employees');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOpenSubTab = (event: Event) => {
      const target = (event as CustomEvent<string>)?.detail;
      if (
        target === 'employees' ||
        target === 'leaves' ||
        target === 'policies' ||
        target === 'birthdays' ||
        target === 'erequisition'
      ) {
        setSelectedEmployeeId(null);
        setActiveSubTab(target);
      }
    };
    window.addEventListener('mk_open_hr_subtab', handleOpenSubTab);
    return () => {
      window.removeEventListener('mk_open_hr_subtab', handleOpenSubTab);
    };
  }, []);
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string | null>(null);
  const [employees, setEmployees] = useState<HrEmployee[]>(() => {
    const cached = readCachedUnifiedDirectory();
    return cached && cached.length > 0 ? cached.map(unifiedStaffToHrEmployee) : [];
  });
  const [leaveRequests, setLeaveRequests] = useState<HrLeaveRequest[]>(() => {
    const cachedLeaves = readCachedLeaveRequestsSnapshot();
    if (!cachedLeaves || cachedLeaves.length === 0) return [];
    return cachedLeaves.map((rawLr: any) => {
      const lr = normalizeLeaveRecord(rawLr);
      return {
        ...lr,
        collectionId: lr.collectionId ? String(lr.collectionId) : undefined,
        collectionName: lr.collectionName ? String(lr.collectionName) : 'leave_requests',
        created_at: lr.created_at || lr.created,
      };
    }) as HrLeaveRequest[];
  });
  const [leavesLoading, setLeavesLoading] = useState<boolean>(
    () => readCachedLeaveRequestsSnapshot().length === 0
  );
  const [leaveTypes, setLeaveTypes] = useState<LeaveTypePolicy[]>(() => readCachedLeaveTypes());
  const [leaveBalancesById, setLeaveBalancesById] = useState<Record<string, StaffLeaveBalance>>({});
  const [leaveBalancesByEmail, setLeaveBalancesByEmail] = useState<Record<string, StaffLeaveBalance>>({});
  const [loading, setLoading] = useState<boolean>(() => {
    const cached = readCachedUnifiedDirectory();
    return !cached || cached.length === 0;
  });
  const [syncingStaff, setSyncingStaff] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Employee Filters
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [departmentFilter, setDepartmentFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');

  // Leave Actions
  const [updatingLeaveId, setUpdatingLeaveId] = useState<string | null>(null);
  const [reviewingLeaveId, setReviewingLeaveId] = useState<string | null>(null);
  const [unifiedStaffDirectory, setUnifiedStaffDirectory] = useState<UnifiedStaffMember[]>(
    () => readCachedUnifiedDirectory() || []
  );
  const currentEatYear = useMemo(() => getCurrentEatYear(), []);

  // Employee Modal State
  const [isEmpModalOpen, setIsEmpModalOpen] = useState<boolean>(false);
  const [editingEmployee, setEditingEmployee] = useState<HrEmployee | null>(null);
  const [savingEmployee, setSavingEmployee] = useState<boolean>(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [empForm, setEmpForm] = useState({
    first_name: '',
    last_name: '',
    email: '',
    phone_number: '',
    date_of_birth: '',
    job_title: '',
    department: DEPARTMENTS[0],
    status: 'Active',
    is_employee: true,
    has_user_account: false,
    user_id: '' as string,
    user_role_id: 'role-advocate',
    user_branch_id: 'kla-hq',
    user_password: 'MK@Law2026',
    is_level1_approver: false,
    is_level2_approver: false,
    is_final_approver: false,
  });
  const [empInitialLeaveDays, setEmpInitialLeaveDays] = useState<Record<string, string>>({});

  // Leave Request Modal State
  const [isLeaveModalOpen, setIsLeaveModalOpen] = useState<boolean>(false);
  const [savingLeave, setSavingLeave] = useState<boolean>(false);
  const [leaveModalEmployeeId, setLeaveModalEmployeeId] = useState<string>('');

  const [firmProfilesCount, setFirmProfilesCount] = useState<number>(0);
  const hrFetchInFlightRef = useRef<Promise<void> | null>(null);
  const hrLoadSeqRef = useRef<number>(0);
  const leaveLoadSeqRef = useRef<number>(0);
  const leaveRequestsCountRef = useRef<number>(leaveRequests.length);
  leaveRequestsCountRef.current = leaveRequests.length;
  const recentlyConfirmedEmployeesRef = useRef<Map<string, HrEmployee>>(new Map());
  const availableUsersRef = useRef(availableUsers);
  availableUsersRef.current = availableUsers;
  const employeesCountRef = useRef(employees.length);
  employeesCountRef.current = employees.length;

  const loadLeaveRequestsData = useCallback(
    async (options?: { forceRefresh?: boolean }) => {
      if (!isAuthorized) return;
      const forceRefresh = Boolean(options?.forceRefresh);
      const seq = ++leaveLoadSeqRef.current;
      if (leaveRequestsCountRef.current === 0) {
        setLeavesLoading(true);
      }
      try {
        if (forceRefresh) {
          invalidatePbCache('pb:list:leave_requests');
          invalidatePbCache('pb:page:leave_requests');
        }
        const mergedLeaves = await loadAllLeaveRequestsMerged(forceRefresh);
        if (seq !== leaveLoadSeqRef.current) return;
        if (Array.isArray(mergedLeaves)) {
          const normalized = mergedLeaves.map((rawLr: any) => {
            const lr = normalizeLeaveRecord(rawLr);
            return {
              ...lr,
              collectionId: lr.collectionId ? String(lr.collectionId) : undefined,
              collectionName: lr.collectionName ? String(lr.collectionName) : 'leave_requests',
              created_at: lr.created_at || lr.created,
            };
          }) as HrLeaveRequest[];
          setLeaveRequests((prev) => (normalized.length > 0 || prev.length === 0 ? normalized : prev));
        }
      } catch (err) {
        console.warn('[HR Sync Debug] loadLeaveRequestsData() error:', err);
      } finally {
        if (seq === leaveLoadSeqRef.current) {
          setLeavesLoading(false);
        }
      }
    },
    [isAuthorized]
  );

  const loadHrData = useCallback(
    async (options?: { forceRefresh?: boolean }) => {
      if (!isAuthorized) return;
      const forceRefresh = Boolean(options?.forceRefresh);
      if (!forceRefresh && hrFetchInFlightRef.current) {
        return hrFetchInFlightRef.current;
      }

      const loadSeq = ++hrLoadSeqRef.current;
      const run = (async () => {
        const currentAvailableUsers = availableUsersRef.current;
        if (employeesCountRef.current === 0) {
          setLoading(true);
        }
        setErrorMsg(null);
        // Load leaves independently so employee sync errors, retries, or loadSeq aborts never drop leave content
        const leavesPromise = loadLeaveRequestsData({ forceRefresh }).catch(() => undefined);
        try {
          if (forceRefresh) {
            invalidatePbCache('pb:list:users');
            invalidatePbCache('pb:page:users');
            invalidatePbCache('pb:list:employees');
            invalidatePbCache('pb:page:employees');
            invalidatePbCache('pb:list:leave_requests');
            invalidatePbCache('pb:page:leave_requests');
          }

          void getStaffLeaveBalances({ year: currentEatYear, configuredHolidays }).then((res) => {
            if (res.success) {
              setLeaveBalancesById(res.byEmployeeId);
              setLeaveBalancesByEmail(res.byEmail);
            }
          });
          // Read HR directory without automatically creating duplicate rows on passive page load/refresh
          const [syncResult, leaveTypesRes, firmProfiles] = await Promise.all([
            syncFirmUsersToHrModule({
              fallbackUsers: currentAvailableUsers,
              skipCache: forceRefresh,
              readOnly: true,
            }),
            loadLeaveTypes({ forceRefresh }),
            fetchConnectedFirmProfiles(currentAvailableUsers, forceRefresh),
          ]);

          if (leaveTypesRes?.policies) {
            setLeaveTypes(leaveTypesRes.policies);
          }

          setFirmProfilesCount(Math.max(firmProfiles.length, syncResult.totalFetched || 0));

          let dbEmployees: HrEmployee[] = Array.isArray(syncResult.employees)
            ? ([...(syncResult.employees as HrEmployee[])])
            : [];

          // If sync returned empty, partial (<= 2 rows), or errored, also cross-check PocketBase `employees` directly
          if (dbEmployees.length <= 2 || syncResult.error) {
            console.log('[HR Sync Debug] loadHrData() cross-checking PocketBase employees directly');
            let directRows: any[] = [];
            try {
              const directList = await pb.collection('employees').getFullList({
                batch: 200,
                requestKey: null,
              });
              if (Array.isArray(directList)) {
                directRows = directList;
              }
            } catch {
              const empRes = await safePbGetFullList<any>('employees', {
                pageSize: 200,
                skipCache: true,
              });
              if (!empRes.error && Array.isArray(empRes.data)) {
                directRows = empRes.data;
              }
            }
            console.log('[HR Sync Debug] loadHrData() direct employees cross-check result:', {
              count: directRows.length,
            });
            if (directRows.length > 0) {
              const existingIds = new Set(dbEmployees.map((e) => String(e?.id || '').trim()).filter(Boolean));
              const mappedDirect = directRows
                .filter((e: any) => {
                  const id = String(e?.id || '').trim();
                  return !id || !existingIds.has(id);
                })
                .map((e: any) => {
                  const fallbackNames = splitStaffName(e.full_name || e.name, e.email);
                  const first_name = String(e.first_name || '').trim() || fallbackNames.first_name;
                  const last_name = String(e.last_name || '').trim() || fallbackNames.last_name;
                  return {
                    ...e,
                    job_title: resolveEmployeeJobTitleValue(e) || null,
                    department: resolveEmployeeDepartmentValue(e.department, canonicalBranchOptions) || null,
                    full_name: resolveHrFullName({
                      full_name: e.full_name,
                      name: e.name,
                      first_name,
                      last_name,
                      email: e.email,
                    }),
                    first_name,
                    last_name,
                    date_of_birth: extractDobFromRecord(e),
                    created_at: e.created_at || e.created,
                  };
                }) as HrEmployee[];
              if (mappedDirect.length > 0) {
                dbEmployees = [...dbEmployees, ...mappedDirect].sort((a: any, b: any) =>
                  String(a.first_name || '').localeCompare(String(b.first_name || ''))
                );
              }
            }
          }

          const localDeleted = readDeletedUsersLocally();
          const localDeletedEmailSet = new Set(
            localDeleted.map((d) => String(d?.email || '').trim().toLowerCase()).filter(Boolean)
          );
          const localDeletedIdSet = new Set(
            localDeleted.map((d) => String(d?.id || '').trim()).filter(Boolean)
          );

          const finalMerge = mergeEmployeesWithFirmProfiles(
            dbEmployees.filter((e) => !isDeletedUserMatch(e, localDeletedEmailSet, localDeletedIdSet)),
            firmProfiles.filter((p) => !isDeletedUserMatch(p, localDeletedEmailSet, localDeletedIdSet))
          );
          let mergedToSet = finalMerge.merged.filter(
            (e) => !isDeletedUserMatch(e, localDeletedEmailSet, localDeletedIdSet)
          );
          if (currentAvailableUsers.length > 0) {
            const presentIds = new Set(
              mergedToSet
                .flatMap((e) => [e.id, (e as any).employee_id, e.user_id, e.linked_profile_id])
                .map((v) => String(v || '').trim())
                .filter(Boolean)
            );
            const presentEmails = new Set(
              mergedToSet.map((e) => String(e.email || '').trim().toLowerCase()).filter(Boolean)
            );
            const missingAvailable = currentAvailableUsers
              .filter((u) => {
                if (!u || isPlaceholderFirmStaffRecord(u) || isDeletedUserMatch(u, localDeletedEmailSet, localDeletedIdSet)) {
                  return false;
                }
                const em = String(u.email || '').trim().toLowerCase();
                const ids = [u.employeeId, u.employee_id, u.userId, u.user_id, u.id]
                  .map((v) => String(v || '').trim())
                  .filter(Boolean);
                if (em && presentEmails.has(em)) return false;
                if (ids.some((id) => presentIds.has(id))) return false;
                return Boolean(em || ids.length > 0);
              })
              .map((u) => {
                const hasSys = Boolean(
                  u.hasUserAccount ?? u.has_user_account ?? u.isSystemUser ?? u.is_system_user ?? true
                );
                const resolvedUserDeactivated = Boolean(
                  !hasSys ||
                    u.isSuspended ||
                    u.isActive === false ||
                    u.is_active === false ||
                    ['inactive', 'terminated'].includes(String(u.status || '').trim().toLowerCase())
                );
                return {
                  id: u.employeeId || u.id,
                  employee_id: u.employeeId || null,
                  user_id: hasSys ? (u.userId || u.id) : null,
                  full_name: u.name,
                  first_name: u.name.split(' ')[0] || u.name,
                  last_name: u.name.split(' ').slice(1).join(' ') || '',
                  email: u.email,
                  phone_number: (u as any).phone || (u as any).phone_number || null,
                  date_of_birth: extractDobFromRecord(u),
                  role: sanitizeRoleInputValue(u.role) || 'lawyer',
                  role_id: sanitizeRoleInputValue(u.roleId || u.role_id) || undefined,
                  role_title: sanitizeRoleInputValue(u.roleTitle) || undefined,
                  job_title: resolveEmployeeJobTitleValue(u) || null,
                  department: resolveEmployeeDepartmentValue((u as any).department, canonicalBranchOptions) || null,
                  branch_id: sanitizeRoleInputValue((u as any).branchId || (u as any).branch_id) || null,
                  branch_name: sanitizeRoleInputValue((u as any).branchName || (u as any).branch_name || (u as any).branch) || null,
                  branch: sanitizeRoleInputValue((u as any).branch || (u as any).branchName || (u as any).branch_name) || null,
                  status: resolvedUserDeactivated ? 'Inactive' : String(u.status || '').trim() || 'Active',
                  is_active: !resolvedUserDeactivated,
                  is_employee: true,
                  has_user_account: hasSys,
                  is_system_user: hasSys,
                  is_level1_approver: Boolean(u.isLevel1Approver ?? u.is_level1_approver),
                  is_level2_approver: Boolean(u.isLevel2Approver ?? u.is_level2_approver),
                  is_final_approver: Boolean(u.isFinalApprover ?? u.is_final_approver),
                  can_approve_leave: Boolean(
                    u.canApproveLeave ??
                      u.can_approve_leave ??
                      (u.isLevel1Approver ||
                        u.is_level1_approver ||
                        u.isLevel2Approver ||
                        u.is_level2_approver ||
                        u.isFinalApprover ||
                        u.is_final_approver)
                  ),
                  source: hasSys ? ('hr_synced' as const) : ('hr_only' as const),
                };
              });
            if (missingAvailable.length > 0) {
              mergedToSet = [...mergedToSet, ...missingAvailable].sort((a, b) =>
                `${a.first_name} ${a.last_name}`.localeCompare(`${b.first_name} ${b.last_name}`)
              );
            }
          }

          if (recentlyConfirmedEmployeesRef.current.size > 0) {
            const presentIds = new Set(
              mergedToSet
                .flatMap((e) => [e.id, (e as any).employee_id, e.user_id])
                .map((v) => String(v || '').trim())
                .filter(Boolean)
            );
            const presentEmails = new Set(
              mergedToSet.map((e) => String(e.email || '').trim().toLowerCase()).filter(Boolean)
            );
            const missingConfirmed: HrEmployee[] = [];
            recentlyConfirmedEmployeesRef.current.forEach((confirmed, key) => {
              if (isDeletedUserMatch(confirmed, localDeletedEmailSet, localDeletedIdSet)) {
                recentlyConfirmedEmployeesRef.current.delete(key);
                return;
              }
              const cId = String(confirmed.id || '').trim();
              const cEmail = String(confirmed.email || '').trim().toLowerCase();
              const alreadyPresent = Boolean(
                (cId && presentIds.has(cId)) || (cEmail && presentEmails.has(cEmail))
              );
              if (alreadyPresent) {
                recentlyConfirmedEmployeesRef.current.delete(key);
              } else {
                missingConfirmed.push(confirmed);
                if (cId) presentIds.add(cId);
                if (cEmail) presentEmails.add(cEmail);
              }
            });
            if (missingConfirmed.length > 0) {
              mergedToSet = [...missingConfirmed, ...mergedToSet].sort((a, b) =>
                `${a.first_name} ${a.last_name}`.localeCompare(`${b.first_name} ${b.last_name}`)
              );
            }
          }

          if (loadSeq !== hrLoadSeqRef.current) {
            return;
          }

          if (mergedToSet.length > 0 || (dbEmployees.length === 0 && firmProfiles.length === 0)) {
            setEmployees(mergedToSet);
          }

          await leavesPromise;

          if (syncResult.error && syncResult.upsertedCount === 0 && mergedToSet.length === 0) {
            setErrorMsg(syncResult.error);
          }
        } catch (err: any) {
          console.error('[HR Sync Debug] loadHrData() caught error:', err);
          await leavesPromise;
          const currentAvailableUsers = availableUsersRef.current;
          const fallbackProfiles = await fetchConnectedFirmProfiles(currentAvailableUsers, forceRefresh);
          const fallbackMerge = mergeEmployeesWithFirmProfiles([], fallbackProfiles);
          if (fallbackMerge.merged.length > 0) {
            setEmployees(fallbackMerge.merged);
          } else if (currentAvailableUsers.length > 0 && employeesCountRef.current === 0) {
            setEmployees(
              currentAvailableUsers
                .filter((u) => u && !isPlaceholderFirmStaffRecord(u))
                .map((u) => {
                  const hasSys = Boolean(
                    u.hasUserAccount ?? u.has_user_account ?? u.isSystemUser ?? u.is_system_user ?? true
                  );
                  const resolvedUserDeactivated = Boolean(
                    !hasSys ||
                      u.isSuspended ||
                      u.isActive === false ||
                      u.is_active === false ||
                      ['inactive', 'terminated'].includes(String(u.status || '').trim().toLowerCase())
                  );
                  return {
                    id: u.employeeId || u.id,
                    employee_id: u.employeeId || null,
                    user_id: hasSys ? (u.userId || u.id) : null,
                    full_name: u.name,
                    first_name: u.name.split(' ')[0] || u.name,
                    last_name: u.name.split(' ').slice(1).join(' ') || '',
                    email: u.email,
                    phone_number: (u as any).phone || (u as any).phone_number || null,
                    date_of_birth: extractDobFromRecord(u),
                    role: sanitizeRoleInputValue(u.role) || 'lawyer',
                    role_id: sanitizeRoleInputValue(u.roleId || u.role_id) || undefined,
                    role_title: sanitizeRoleInputValue(u.roleTitle) || undefined,
                    job_title: resolveEmployeeJobTitleValue(u) || null,
                    department: resolveEmployeeDepartmentValue((u as any).department, canonicalBranchOptions) || null,
                    branch_id: sanitizeRoleInputValue((u as any).branchId || (u as any).branch_id) || null,
                    branch_name: sanitizeRoleInputValue((u as any).branchName || (u as any).branch_name || (u as any).branch) || null,
                    branch: sanitizeRoleInputValue((u as any).branch || (u as any).branchName || (u as any).branch_name) || null,
                    status: resolvedUserDeactivated ? 'Inactive' : String(u.status || '').trim() || 'Active',
                    is_active: !resolvedUserDeactivated,
                    is_employee: true,
                    has_user_account: hasSys,
                    is_system_user: hasSys,
                    is_level1_approver: Boolean(u.isLevel1Approver ?? u.is_level1_approver),
                    is_level2_approver: Boolean(u.isLevel2Approver ?? u.is_level2_approver),
                    is_final_approver: Boolean(u.isFinalApprover ?? u.is_final_approver),
                    can_approve_leave: Boolean(
                      u.canApproveLeave ??
                        u.can_approve_leave ??
                        (u.isLevel1Approver ||
                          u.is_level1_approver ||
                          u.isLevel2Approver ||
                          u.is_level2_approver ||
                          u.isFinalApprover ||
                          u.is_final_approver)
                    ),
                    source: hasSys ? ('hr_synced' as const) : ('hr_only' as const),
                  };
                })
            );
          }
          setFirmProfilesCount(fallbackProfiles.length);
          setErrorMsg(err?.message || 'Loaded connected firm staff profiles (cloud HR sync notice).');
        } finally {
          if (loadSeq === hrLoadSeqRef.current) {
            setLoading(false);
            hrFetchInFlightRef.current = null;
          }
        }
      })();

      hrFetchInFlightRef.current = run;
      return run;
    },
    [isAuthorized, isFinanceAssistant, leaveRequestsOnly, loadLeaveRequestsData]
  );

  const currentUserIdKey = String(currentUser?.id || currentUser?.email || '');
  const availableUsersCountRef = useRef<number>(availableUsers.length);

  useEffect(() => {
    void loadHrData({ forceRefresh: true });
  }, [loadHrData, currentUserIdKey]);

  // Re-sync HR directory on fresh sessions once AppContext finishes hydrating availableUsers or PocketBase auth updates
  useEffect(() => {
    if (!isAuthorized) return;
    if (availableUsers.length > availableUsersCountRef.current) {
      availableUsersCountRef.current = availableUsers.length;
      void loadHrData({ forceRefresh: true });
    } else {
      availableUsersCountRef.current = availableUsers.length;
    }
  }, [isAuthorized, availableUsers.length, loadHrData]);

  useEffect(() => {
    if (!isAuthorized) return;
    let lastToken = pb.authStore.token || '';
    const unsub = pb.authStore.onChange((token) => {
      if (token && token !== lastToken) {
        lastToken = token;
        void loadHrData({ forceRefresh: true });
      }
    });
    return () => {
      unsub?.();
    };
  }, [isAuthorized, loadHrData]);

  // Refresh leave requests cleanly whenever opening the Leave Management or Leave Policies sub-tab
  useEffect(() => {
    if (!isAuthorized) return;
    if (leaveRequestsOnly || activeSubTab === 'leaves' || activeSubTab === 'policies') {
      void loadLeaveRequestsData({ forceRefresh: true });
    }
  }, [isAuthorized, leaveRequestsOnly, activeSubTab, loadLeaveRequestsData]);

  useEffect(() => {
    let active = true;
    const refreshDirectory = async () => {
      try {
        const res = await loadUnifiedDirectory({ forceRefresh: true, fallbackUsers: availableUsers });
        if (active && Array.isArray(res) && res.length > 0) {
          setUnifiedStaffDirectory(res);
          // Reconcile any valid non-deleted employees returned by the unified directory that are missing from local `employees` state
          const localDeleted = readDeletedUsersLocally();
          const deletedEmails = new Set(
            localDeleted.map((d) => String(d?.email || '').trim().toLowerCase()).filter(Boolean)
          );
          const deletedIds = new Set(
            localDeleted.map((d) => String(d?.id || '').trim()).filter(Boolean)
          );
          setEmployees((prev) => {
            const presentIds = new Set(
              prev
                .flatMap((e) => [e.id, (e as any).employee_id, e.user_id, e.linked_profile_id])
                .map((v) => String(v || '').trim())
                .filter(Boolean)
            );
            const presentEmails = new Set(
              prev.map((e) => String(e.email || '').trim().toLowerCase()).filter(Boolean)
            );
            const additions: HrEmployee[] = [];
            res.forEach((member) => {
              if (!member || isPlaceholderFirmStaffRecord(member) || isDeletedUserMatch(member, deletedEmails, deletedIds)) {
                return;
              }
              const em = String(member.email || '').trim().toLowerCase();
              const ids = [member.employeeId, member.userId, member.id]
                .map((v) => String(v || '').trim())
                .filter(Boolean);
              if ((em && presentEmails.has(em)) || ids.some((id) => presentIds.has(id))) {
                return;
              }
              additions.push(unifiedStaffToHrEmployee(member));
              if (em) presentEmails.add(em);
              ids.forEach((id) => presentIds.add(id));
            });
            if (additions.length === 0) return prev;
            return [...prev, ...additions].sort((a, b) =>
              `${a.first_name} ${a.last_name}`.localeCompare(`${b.first_name} ${b.last_name}`)
            );
          });
        }
      } catch {
        // ignore
      }
    };
    void refreshDirectory();
    return () => {
      active = false;
    };
  }, [availableUsers, employees.length]);

  useEffect(() => {
    if (!isAuthorized) return;
    const handleCrossModuleChange = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      if (
        detail?.source === 'syncFirmUsersToHrModule' ||
        detail?.source === 'hrSave' ||
        detail?.source === 'hrBirthdaySave'
      ) {
        return;
      }
      if (detail?.source === 'deleteStaff') {
        const deletedIds = new Set<string>(
          [
            detail?.userId,
            detail?.employeeId,
            ...(Array.isArray(detail?.deletedEmployeeIds) ? detail.deletedEmployeeIds : []),
          ]
            .map((v: any) => String(v || '').trim())
            .filter(Boolean)
        );
        const deletedEmail = String(detail?.email || '').trim().toLowerCase();
        if (deletedIds.size > 0 || deletedEmail) {
          recentlyConfirmedEmployeesRef.current.forEach((emp, key) => {
            const ids = [emp.id, (emp as any).employee_id, emp.user_id]
              .map((v) => String(v || '').trim())
              .filter(Boolean);
            const em = String(emp.email || '').trim().toLowerCase();
            if ((deletedEmail && em === deletedEmail) || ids.some((id) => deletedIds.has(id))) {
              recentlyConfirmedEmployeesRef.current.delete(key);
            }
          });
          setEmployees((prev) =>
            prev.filter((emp) => {
              const ids = [emp.id, (emp as any).employee_id, emp.user_id]
                .map((v) => String(v || '').trim())
                .filter(Boolean);
              const em = String(emp.email || '').trim().toLowerCase();
              if (deletedEmail && em === deletedEmail) return false;
              if (ids.some((id) => deletedIds.has(id))) return false;
              return true;
            })
          );
          setUnifiedStaffDirectory((prev) =>
            prev.filter((member) => {
              const ids = [member.id, member.employeeId, member.userId]
                .map((v) => String(v || '').trim())
                .filter(Boolean);
              const em = String(member.email || '').trim().toLowerCase();
              if (deletedEmail && em === deletedEmail) return false;
              if (ids.some((id) => deletedIds.has(id))) return false;
              return true;
            })
          );
        }
      }
      void loadHrData({ forceRefresh: true });
    };
    const handleWorkflowChanged = () => {
      void loadHrData({ forceRefresh: true });
    };
    window.addEventListener(STAFF_EMPLOYEES_UPDATED_EVENT, handleCrossModuleChange);
    window.addEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, handleWorkflowChanged);
    window.addEventListener(LEAVE_STATUS_CHANGED_EVENT, handleWorkflowChanged);
    return () => {
      window.removeEventListener(STAFF_EMPLOYEES_UPDATED_EVENT, handleCrossModuleChange);
      window.removeEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, handleWorkflowChanged);
      window.removeEventListener(LEAVE_STATUS_CHANGED_EVENT, handleWorkflowChanged);
    };
  }, [isAuthorized, loadHrData]);

  // Derived stats
  const employeeMap = useMemo(() => {
    const map = new Map<string, HrEmployee>();
    employees.forEach((e) => map.set(e.id, e));
    return map;
  }, [employees]);

  const activeStaffCount = useMemo(
    () =>
      employees.filter(
        (e) => resolveHrEmployeeDisplayStatus(e, availableUsers).toLowerCase() === 'active'
      ).length,
    [employees, availableUsers]
  );

  const pendingLeaveCount = useMemo(
    () =>
      leaveRequests.filter((l) => getLeaveDisplayStatus(l).statusBucket === 'Pending').length,
    [leaveRequests]
  );

  const actionablePendingLeaveCount = useMemo(() => {
    const actor = currentUser
      ? {
          id: currentUser.id || null,
          userId: currentUser.id || null,
          employeeId: currentUser.employeeId || currentUser.employee_id || null,
          email: currentUser.email || null,
          name: currentUser.name || null,
          role: currentUser.role || null,
          roleId: currentUser.roleId || currentUser.role_id || null,
          roleTitle: (currentUser as any).roleTitle || (currentUser as any).role_title || null,
          isLevel1Approver: Boolean(
            currentUser.isLevel1Approver ?? currentUser.is_level1_approver
          ),
          isLevel2Approver: Boolean(
            currentUser.isLevel2Approver ?? currentUser.is_level2_approver
          ),
          isFinalApprover: Boolean(
            currentUser.isFinalApprover ?? currentUser.is_final_approver
          ),
          isBranchAdmin: Boolean(
            (currentUser as any)?.isBranchAdmin ?? (currentUser as any)?.is_branch_admin
          ),
          isSuperAdmin,
          isManagingPartner,
          isAdminFinanceAssistant,
          branchId: currentUser.branchId || null,
          branchName: currentUser.branchName || null,
        }
      : null;
    return countPendingLeaveApprovalsForActor(
      leaveRequests,
      actor,
      canViewAllLeaves || canAccessApprovalsModule(currentUser)
    );
  }, [leaveRequests, currentUser, isSuperAdmin, isManagingPartner, isAdminFinanceAssistant, canViewAllLeaves]);

  useEffect(() => {
    onPendingLeaveCountChange?.(
      leaveRequestsOnly && !canViewAllLeaves ? actionablePendingLeaveCount : pendingLeaveCount
    );
  }, [leaveRequestsOnly, canViewAllLeaves, actionablePendingLeaveCount, pendingLeaveCount, onPendingLeaveCountChange]);

  const currentEatMonthInfo = useMemo(() => getEatDateParts(), []);

  const upcomingBirthdaysCount = useMemo(() => {
    return employees.filter((e) => {
      const status = resolveHrEmployeeDisplayStatus(e, availableUsers).toLowerCase();
      const dob = extractDobFromRecord(e);
      if (!dob || status === 'terminated' || status === 'inactive') return false;
      return isBirthDateInMonth(dob, currentEatMonthInfo.month);
    }).length;
  }, [employees, availableUsers, currentEatMonthInfo.month]);

  const canonicalBranchOptions = useMemo(() => {
    const byId = new Map<string, { id: string; name: string; isHeadquarters?: boolean }>();
    (branches || []).forEach((b) => {
      if (!b) return;
      const meta = resolveCanonicalBranchMeta(b.id, b.name);
      const id = String(b.id || meta.id).trim();
      const name = String(b.name || meta.name).trim();
      if (id && name && !byId.has(id)) {
        byId.set(id, { id, name, isHeadquarters: b.isHeadquarters || id === 'kla-hq' });
      }
    });
    CANONICAL_FIRM_BRANCH_SEEDS.forEach((seed) => {
      if (!byId.has(seed.id)) {
        byId.set(seed.id, {
          id: seed.id,
          name: seed.branch_name,
          isHeadquarters: seed.isHeadquarters,
        });
      }
    });
    return Array.from(byId.values());
  }, [branches]);

  const canonicalRoleOptions = useMemo(() => {
    const byId = new Map<
      string,
      { id: string; role: string; name: string; isSuperAdmin?: boolean }
    >();
    (roles || []).forEach((r) => {
      if (!r?.id) return;
      const meta = resolveCanonicalRoleMeta(r.id, r.id, Boolean(r.isSuperAdmin), undefined, r.name);
      byId.set(r.id, {
        id: r.id,
        role: meta.role,
        name: r.name || meta.roleTitle,
        isSuperAdmin: Boolean(r.isSuperAdmin || meta.isSuperAdmin),
      });
    });
    (Object.keys(CANONICAL_ROLE_TITLES) as CanonicalUserRole[]).forEach((roleKey) => {
      const roleId = CANONICAL_ROLE_IDS[roleKey];
      if (!byId.has(roleId)) {
        byId.set(roleId, {
          id: roleId,
          role: roleKey,
          name: CANONICAL_ROLE_TITLES[roleKey],
          isSuperAdmin: roleKey === 'super_admin',
        });
      }
    });
    return Array.from(byId.values());
  }, [roles]);

  const employeeDepartmentOptions = useMemo(() => {
    return DEPARTMENTS.filter(
      (dept) => !isOfficeBranchStationName(dept, canonicalBranchOptions)
    );
  }, [canonicalBranchOptions]);

  const departmentsList = useMemo(() => {
    const set = new Set<string>(employeeDepartmentOptions);
    employees.forEach((e) => {
      const dept = String(e.department || '').trim();
      if (dept && !isOfficeBranchStationName(dept, canonicalBranchOptions)) {
        set.add(dept);
      }
    });
    return Array.from(set);
  }, [employees, employeeDepartmentOptions, canonicalBranchOptions]);

  const filteredEmployees = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return employees.filter((e) => {
      if (departmentFilter !== 'ALL' && (e.department || '') !== departmentFilter) return false;
      if (
        statusFilter !== 'ALL' &&
        resolveHrEmployeeDisplayStatus(e, availableUsers) !== statusFilter
      ) {
        return false;
      }
      if (!q) return true;
      const fullName = `${e.first_name || ''} ${e.last_name || ''}`.toLowerCase();
      return (
        fullName.includes(q) ||
        (e.email || '').toLowerCase().includes(q) ||
        (e.job_title || '').toLowerCase().includes(q) ||
        (e.department || '').toLowerCase().includes(q) ||
        (e.phone_number || '').toLowerCase().includes(q)
      );
    });
  }, [employees, availableUsers, searchQuery, departmentFilter, statusFilter]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleTypesChanged = () => {
      setLeaveTypes(readCachedLeaveTypes());
      void getStaffLeaveBalances({ year: currentEatYear, configuredHolidays }).then((res) => {
        if (res.success) {
          setLeaveBalancesById(res.byEmployeeId);
          setLeaveBalancesByEmail(res.byEmail);
        }
      });
    };
    window.addEventListener(LEAVE_TYPES_UPDATED_EVENT, handleTypesChanged);
    window.addEventListener(LEAVE_ADJUSTMENTS_UPDATED_EVENT, handleTypesChanged);
    return () => {
      window.removeEventListener(LEAVE_TYPES_UPDATED_EVENT, handleTypesChanged);
      window.removeEventListener(LEAVE_ADJUSTMENTS_UPDATED_EVENT, handleTypesChanged);
    };
  }, [configuredHolidays, currentEatYear]);

  // Employee CRUD handlers
  const openAddEmployee = () => {
    if (!canAddEmployees) return;
    const defaultRoleOption =
      canonicalRoleOptions.find((r) => r.id === 'role-advocate') ||
      canonicalRoleOptions[0] || {
        id: 'role-advocate',
        role: 'lawyer',
        name: CANONICAL_ROLE_TITLES.lawyer,
      };
    const defaultBranchOption =
      canonicalBranchOptions.find((b) => b.id === 'kla-hq' || b.isHeadquarters) ||
      canonicalBranchOptions[0] || {
        id: 'kla-hq',
        name: 'Kampala Central (Head Office)',
      };
    setEditingEmployee(null);
    setEmpForm({
      first_name: '',
      last_name: '',
      email: '',
      phone_number: '',
      date_of_birth: '',
      job_title: '',
      department: DEPARTMENTS[0],
      status: 'Inactive',
      is_employee: true,
      has_user_account: false,
      user_id: '',
      user_role_id: defaultRoleOption.id,
      user_branch_id: defaultBranchOption.id,
      user_password: 'MK@Law2026',
      is_level1_approver: false,
      is_level2_approver: false,
      is_final_approver: false,
    });
    const defaults: Record<string, string> = {};
    leaveTypes
      .filter((t) => t.isActive)
      .forEach((t) => {
        defaults[t.code] = String(t.permittedDays);
      });
    setEmpInitialLeaveDays(defaults);
    setIsEmpModalOpen(true);
  };

  const openEditEmployee = (emp: HrEmployee) => {
    const matchedUser = findMatchingUser(availableUsers, {
      userId: emp.user_id || emp.linked_profile_id,
      employeeId: emp.id,
      email: emp.email,
    });
    const matchedActiveSystemUser =
      matchedUser && matchedUser.hasUserAccount !== false && matchedUser.isSystemUser !== false
        ? matchedUser
        : undefined;
    const hasLinkedAccount = Boolean(
      emp.has_user_account ||
        emp.is_system_user ||
        isValidPocketBaseId(emp.linked_profile_id || emp.user_id) ||
        matchedActiveSystemUser
    );
    const cleanEmpRole = sanitizeRoleInputValue(emp.role);
    const cleanEmpRoleId = sanitizeRoleInputValue(emp.role_id);
    const cleanEmpRoleTitle = sanitizeRoleInputValue(emp.role_title);
    const cleanEmpJobTitle = sanitizeRoleInputValue(emp.job_title || (emp as any).title);
    const cleanUserRole = sanitizeRoleInputValue(matchedUser?.role);
    const cleanUserRoleId = sanitizeRoleInputValue(matchedUser?.roleId);
    const cleanUserRoleTitle = sanitizeRoleInputValue(matchedUser?.roleTitle);
    const inferredRoleMeta = resolveCanonicalRoleMeta(
      cleanEmpRole || cleanUserRole,
      cleanEmpRoleId || cleanUserRoleId,
      matchedUser?.isSuperAdmin,
      emp.email || matchedUser?.email,
      cleanEmpRoleTitle || cleanUserRoleTitle
    );
    const resolvedBranchMetaForEdit = resolveCanonicalBranchMeta(
      emp.branch_id || matchedUser?.branchId,
      emp.branch_name || emp.branch || matchedUser?.branchName || emp.department
    );
    const matchedBranchOption =
      canonicalBranchOptions.find((b) => b.id === resolvedBranchMetaForEdit.id) ||
      canonicalBranchOptions.find((b) => b.name === (emp.branch_name || emp.branch || emp.department)) ||
      canonicalBranchOptions[0];
    const matchedRoleOption =
      canonicalRoleOptions.find((r) => r.id === (cleanEmpRoleId || inferredRoleMeta.roleId)) ||
      canonicalRoleOptions.find((r) => r.id === cleanUserRoleId) ||
      canonicalRoleOptions.find((r) => r.id === 'role-advocate') ||
      canonicalRoleOptions[0];
    setEditingEmployee(emp);
    setEmpForm({
      first_name: emp.first_name || '',
      last_name: emp.last_name || '',
      email: emp.email || '',
      phone_number: emp.phone_number || '',
      date_of_birth: toDobInputValue(extractDobFromRecord(emp)),
      job_title: cleanEmpJobTitle || sanitizeRoleInputValue(matchedUser?.jobTitle || matchedUser?.job_title) || '',
      department: resolveFirmDepartment(
        emp.department,
        cleanEmpJobTitle || cleanEmpRoleTitle || cleanEmpRole || cleanUserRoleTitle || cleanUserRole,
        canonicalBranchOptions
      ),
      status: hasLinkedAccount ? resolveHrEmployeeDisplayStatus(emp, availableUsers) : 'Inactive',
      is_employee: emp.is_employee !== undefined ? Boolean(emp.is_employee) : true,
      has_user_account: hasLinkedAccount,
      user_id: String(emp.user_id || emp.linked_profile_id || matchedUser?.id || ''),
      user_role_id: matchedRoleOption?.id || 'role-advocate',
      user_branch_id: matchedBranchOption?.id || 'kla-hq',
      user_password: 'MK@Law2026',
      ...(() => {
        const rawL1 = Boolean(
          emp.approverFlagsUpdatedAt
            ? emp.is_level1_approver
            : (emp.is_level1_approver || matchedUser?.isLevel1Approver || matchedUser?.is_level1_approver)
        );
        const rawL2 = Boolean(
          emp.approverFlagsUpdatedAt
            ? emp.is_level2_approver
            : (emp.is_level2_approver || matchedUser?.isLevel2Approver || matchedUser?.is_level2_approver)
        );
        const rawFinal = Boolean(
          emp.approverFlagsUpdatedAt
            ? emp.is_final_approver
            : (emp.is_final_approver || matchedUser?.isFinalApprover || matchedUser?.is_final_approver)
        );
        const explicitCanApprove =
          typeof emp.can_approve_leave === 'boolean'
            ? emp.can_approve_leave
            : typeof matchedUser?.can_approve_leave === 'boolean'
            ? matchedUser.can_approve_leave
            : typeof matchedUser?.canApproveLeave === 'boolean'
            ? matchedUser.canApproveLeave
            : undefined;
        if (explicitCanApprove === false) {
          return {
            is_level1_approver: false,
            is_level2_approver: false,
            is_final_approver: false,
          };
        }
        if (explicitCanApprove === true && !rawL1 && !rawL2 && !rawFinal) {
          return {
            is_level1_approver: true,
            is_level2_approver: true,
            is_final_approver: true,
          };
        }
        return {
          is_level1_approver: rawL1,
          is_level2_approver: rawL2,
          is_final_approver: rawFinal,
        };
      })(),
    });
    const cachedInitAllocs = readCachedInitialLeaveAllocations();
    const candidateKeys = [
      emp.id,
      emp.user_id || '',
      emp.linked_profile_id || '',
      matchedUser?.id || '',
      emp.email || '',
    ].filter(Boolean);
    const currentInitMap: Record<string, string> = {};
    leaveTypes
      .filter((t) => t.isActive)
      .forEach((t) => {
        const matchedAlloc = findMatchingInitialAllocation(
          cachedInitAllocs,
          candidateKeys,
          currentEatYear,
          t.code
        );
        currentInitMap[t.code] = String(
          matchedAlloc ? matchedAlloc.allocated_days : t.permittedDays
        );
      });
    setEmpInitialLeaveDays(currentInitMap);
    setIsEmpModalOpen(true);
  };

  const ensureEmployeePersisted = async (emp: HrEmployee): Promise<string | null> => {
    if (emp.source !== 'firm_profile') {
      return emp.id;
    }
    const cleanEmail = emp.email ? String(emp.email).trim().toLowerCase() : null;
    const linkedUid = emp.user_id || emp.linked_profile_id || null;
    const resolvedFullName = resolveHrFullName({
      full_name: emp.full_name,
      first_name: emp.first_name,
      last_name: emp.last_name,
      email: cleanEmail,
    });
    const persistRoleMeta = resolveCanonicalRoleMeta(
      sanitizeRoleInputValue(emp.role),
      sanitizeRoleInputValue(emp.role_id),
      undefined,
      cleanEmail,
      sanitizeRoleInputValue(emp.role_title)
    );
    const persistRoleTitle = resolveRoleDisplayTitle(
      persistRoleMeta.role,
      sanitizeRoleInputValue(emp.role_title) || persistRoleMeta.roleTitle,
      persistRoleMeta.roleId
    );
    const persistJobTitle = resolveEmployeeJobTitleValue(emp) || null;
    const persistDepartment =
      resolveEmployeeDepartmentValue(emp.department, canonicalBranchOptions) || null;
    const row: Record<string, any> = {
      full_name: resolvedFullName,
      first_name: emp.first_name,
      last_name: emp.last_name,
      email: cleanEmail,
      phone_number: emp.phone_number || null,
      ...buildDobPersistencePayload(extractDobFromRecord(emp), emp),
      role: persistRoleMeta.role,
      role_id: persistRoleMeta.roleId,
      role_title: persistRoleTitle,
      job_title: persistJobTitle,
      department: persistDepartment,
      status: resolveHrEmployeeDisplayStatus(emp, availableUsers),
      is_active: !['inactive', 'terminated'].includes(
        resolveHrEmployeeDisplayStatus(emp, availableUsers).toLowerCase()
      ),
      user_id: linkedUid,
      is_employee: emp.is_employee !== undefined ? Boolean(emp.is_employee) : true,
      has_user_account: true,
      is_system_user: true,
    };

    // Upsert under lock by user_id first, then normalized email, aborting create if live lookup fails
    return withEmployeeUpsertLock(async () => {
      const liveLookup = await findCanonicalLiveEmployee({
        userId: linkedUid,
        email: cleanEmail,
      });
      if (!liveLookup.ok) {
        return null;
      }
      if (liveLookup.match?.id) {
        const existingCanonicalId = String(liveLookup.match.id);
        let attemptBody = { ...row };
        let upd = await safePbUpdate<any>('employees', existingCanonicalId, attemptBody);
        for (let i = 0; i < 5; i += 1) {
          if (!upd.error || Number((upd.error as any)?.status ?? (upd.error as any)?.response?.code ?? 0) !== 400) break;
          const fieldErrors = (upd.error as any)?.response?.data || (upd.error as any)?.data?.data;
          if (!fieldErrors || typeof fieldErrors !== 'object') break;
          const rejectedKeys = Object.keys(fieldErrors).filter((k) => k && k !== 'can_approve_leave');
          if (rejectedKeys.length === 0) break;
          const nextBody = { ...attemptBody };
          rejectedKeys.forEach((k) => delete nextBody[k]);
          attemptBody = nextBody;
          upd = await safePbUpdate<any>('employees', existingCanonicalId, attemptBody);
        }
        invalidatePbCache('pb:list:employees');
        invalidatePbCache('pb:page:employees');
        return String(upd.data?.id || existingCanonicalId);
      }

      let attemptCreate = { ...row };
      let ins = await safePbCreate<any>('employees', attemptCreate);
      for (let i = 0; i < 5; i += 1) {
        if (!ins.error || Number((ins.error as any)?.status ?? (ins.error as any)?.response?.code ?? 0) !== 400) break;
        const fieldErrors = (ins.error as any)?.response?.data || (ins.error as any)?.data?.data;
        if (!fieldErrors || typeof fieldErrors !== 'object') break;
        const rejectedKeys = Object.keys(fieldErrors).filter(
          (k) => k && !['full_name', 'first_name', 'last_name', 'email', 'can_approve_leave'].includes(k)
        );
        if (rejectedKeys.length === 0) break;
        const nextBody = { ...attemptCreate };
        rejectedKeys.forEach((k) => delete nextBody[k]);
        attemptCreate = nextBody;
        ins = await safePbCreate<any>('employees', attemptCreate);
      }
      if (!ins.error && ins.data?.id) {
        invalidatePbCache('pb:list:employees');
        invalidatePbCache('pb:page:employees');
        return ins.data.id;
      }
      return null;
    });
  };

  const handleSaveEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAddEmployees && !editingEmployee) {
      showCleanMessage('Adding new employee records requires Super Admin, Managing Partner, HR Manager, or Admin & Finance Assistant authorization.', 'warning');
      return;
    }
    if (!canEditEmployees && editingEmployee) {
      showCleanMessage('You do not have permission to update employee records.', 'warning');
      return;
    }
    if (!empForm.first_name.trim() || !empForm.last_name.trim()) {
      showCleanMessage('First name and last name are required.', 'warning');
      return;
    }
    const selectedBranchObj = canonicalBranchOptions.find(
      (b) => b.id === String(empForm.user_branch_id || '').trim()
    );
    if (!empForm.user_branch_id.trim() || !selectedBranchObj) {
      showCleanMessage(
        'Office / Branch Station is required. Please select a valid branch station before saving.',
        'warning'
      );
      return;
    }
    const isCreatingNewEmployee = !editingEmployee;
    const canConvertEmployeeToSystemUser = Boolean(editingEmployee && isSuperAdmin);

    const cleanEmail = empForm.email.trim().toLowerCase();
    if (canConvertEmployeeToSystemUser && empForm.has_user_account && !cleanEmail) {
      showCleanMessage('An email address is required when creating or linking a system user account.', 'warning');
      return;
    }

    const resolvedBranchMeta = resolveCanonicalBranchMeta(
      selectedBranchObj.id,
      selectedBranchObj.name
    );
    const canonicalBranchName = selectedBranchObj.name || resolvedBranchMeta.name;
    const explicitJobTitleInput = sanitizeRoleInputValue(empForm.job_title);
    const defaultRoleMeta = resolveCanonicalRoleMeta(
      'lawyer',
      'role-advocate',
      false,
      cleanEmail || undefined,
      CANONICAL_ROLE_TITLES.lawyer
    );

    setSavingEmployee(true);
    setErrorMsg(null);

    const trimmedFirst = empForm.first_name.trim();
    const trimmedLast = empForm.last_name.trim();
    const resolvedFullName = resolveHrFullName({
      first_name: trimmedFirst,
      last_name: trimmedLast,
      email: cleanEmail,
    });

    const existingEmployeeHasSystemAccount = Boolean(
      editingEmployee &&
        (editingEmployee.has_user_account ||
          editingEmployee.is_system_user ||
          isValidPocketBaseId(editingEmployee.user_id || editingEmployee.linked_profile_id))
    );
    const effectiveHasUserAccount = isCreatingNewEmployee
      ? false
      : canConvertEmployeeToSystemUser
      ? Boolean(empForm.has_user_account)
      : existingEmployeeHasSystemAccount;

    const existingMatchedUser =
      !isCreatingNewEmployee && effectiveHasUserAccount
        ? findMatchingUser(availableUsers, {
            userId: empForm.user_id,
            employeeId: editingEmployee?.id,
            email: cleanEmail,
          })
        : undefined;
    const preservedUserId =
      !isCreatingNewEmployee && effectiveHasUserAccount
        ? (empForm.user_id && isValidPocketBaseId(empForm.user_id)
            ? empForm.user_id
            : existingMatchedUser?.id && isValidPocketBaseId(existingMatchedUser.id)
            ? existingMatchedUser.id
            : null)
        : null;

    const normalizedDob = normalizeDobIsoValue(empForm.date_of_birth);
    const dobPersistencePayload = buildDobPersistencePayload(normalizedDob, editingEmployee);

    const effectiveIsEmployee = isCreatingNewEmployee
      ? true
      : isFinanceAssistant && editingEmployee
      ? editingEmployee.is_employee !== undefined
        ? Boolean(editingEmployee.is_employee)
        : true
      : Boolean(empForm.is_employee);
    const effectiveUserId = isCreatingNewEmployee
      ? null
      : !canConvertEmployeeToSystemUser && editingEmployee
      ? (editingEmployee.user_id || editingEmployee.linked_profile_id || preservedUserId || null)
      : preservedUserId;
    const effectiveL1 = isFinanceAssistant && editingEmployee
      ? Boolean(editingEmployee.is_level1_approver)
      : Boolean(empForm.is_level1_approver);
    const effectiveL2 = isFinanceAssistant && editingEmployee
      ? Boolean(editingEmployee.is_level2_approver)
      : Boolean(empForm.is_level2_approver);
    const effectiveFinal = isFinanceAssistant && editingEmployee
      ? Boolean(editingEmployee.is_final_approver)
      : Boolean(empForm.is_final_approver);
    const effectiveCanApproveLeave = isFinanceAssistant && editingEmployee
      ? Boolean(
          editingEmployee.can_approve_leave ??
            (editingEmployee.is_level1_approver ||
              editingEmployee.is_level2_approver ||
              editingEmployee.is_final_approver)
        )
      : Boolean(effectiveL1 || effectiveL2 || effectiveFinal);

    // Separate HR placement title (`job_title`) from Super Admin system permission role (`role`/`role_id`/`role_title`).
    // HR Add/Edit Employee never assigns or modifies system access roles; Super Admin manages roles in Access & Roles.
    const linkedUserForRolePreserve = !isCreatingNewEmployee
      ? existingMatchedUser ||
        findMatchingUser(availableUsers, {
          userId: empForm.user_id || editingEmployee?.user_id || editingEmployee?.linked_profile_id,
          employeeId: editingEmployee?.id,
          email: cleanEmail || editingEmployee?.email,
        })
      : undefined;
    const existingEmpRoleClean = sanitizeRoleInputValue(
      linkedUserForRolePreserve?.role || editingEmployee?.role
    );
    const existingEmpRoleIdClean = sanitizeRoleInputValue(
      linkedUserForRolePreserve?.roleId || editingEmployee?.role_id
    );
    const existingEmpRoleTitleClean = sanitizeRoleInputValue(
      linkedUserForRolePreserve?.roleTitle || editingEmployee?.role_title
    );
    const existingRoleMetaForPreserve = !isCreatingNewEmployee
      ? resolveCanonicalRoleMeta(
          existingEmpRoleClean || 'lawyer',
          existingEmpRoleIdClean || 'role-advocate',
          Boolean(linkedUserForRolePreserve?.isSuperAdmin),
          cleanEmail || editingEmployee?.email || linkedUserForRolePreserve?.email,
          existingEmpRoleTitleClean
        )
      : defaultRoleMeta;
    const effectiveRoleForSave = isCreatingNewEmployee
      ? 'lawyer'
      : existingRoleMetaForPreserve.role || existingEmpRoleClean || 'lawyer';
    const effectiveRoleIdForSave = isCreatingNewEmployee
      ? 'role-advocate'
      : existingRoleMetaForPreserve.roleId || existingEmpRoleIdClean || 'role-advocate';
    const effectiveRoleTitleForSave = isCreatingNewEmployee
      ? CANONICAL_ROLE_TITLES.lawyer
      : existingEmpRoleTitleClean || existingRoleMetaForPreserve.roleTitle || CANONICAL_ROLE_TITLES.lawyer;
    const effectiveJobTitleForSave = explicitJobTitleInput || '';

    const effectiveStatusForSave =
      isCreatingNewEmployee || !effectiveHasUserAccount
        ? 'Inactive'
        : empForm.status || 'Active';
    const effectiveIsActiveForSave = Boolean(
      effectiveHasUserAccount && String(effectiveStatusForSave).trim().toLowerCase() !== 'inactive'
    );

    const payload: Record<string, any> = {
      full_name: resolvedFullName,
      first_name: trimmedFirst,
      last_name: trimmedLast,
      email: cleanEmail || null,
      phone_number: empForm.phone_number.trim() || null,
      ...dobPersistencePayload,
      job_title: effectiveJobTitleForSave || null,
      ...(isCreatingNewEmployee
        ? {
            role: effectiveRoleForSave,
            role_id: effectiveRoleIdForSave,
            role_title: effectiveRoleTitleForSave,
          }
        : {}),
      branch_id: resolvedBranchMeta.id,
      branch_name: canonicalBranchName,
      branch: canonicalBranchName,
      department: resolveFirmDepartment(
        empForm.department,
        effectiveJobTitleForSave || effectiveRoleTitleForSave || effectiveRoleForSave,
        canonicalBranchOptions
      ),
      status: effectiveStatusForSave,
      is_active: effectiveIsActiveForSave,
      is_employee: effectiveIsEmployee,
      ...(isCreatingNewEmployee
        ? {
            has_user_account: false,
            is_system_user: false,
          }
        : isSuperAdmin
        ? {
            has_user_account: effectiveHasUserAccount,
            is_system_user: effectiveHasUserAccount,
            user_id: effectiveUserId,
          }
        : {}),
      ...(isFinanceAssistant
        ? {}
        : {
            can_approve_leave: effectiveCanApproveLeave,
            is_level1_approver: effectiveL1,
            is_level2_approver: effectiveL2,
            is_final_approver: effectiveFinal,
          }),
    };
    const saveEmptyFields = Object.entries(payload)
      .filter(([, v]) => v === undefined || v === null || (typeof v === 'string' && v.trim() === ''))
      .map(([field, value]) => ({ field, value }));
    console.log('[HR Sync Debug] handleSaveEmployee() intermediate form -> final employees payload:', {
      mode: editingEmployee ? 'edit' : 'create',
      full_name: payload.full_name,
      email: payload.email,
      branch_id: payload.branch_id,
      branch_name: payload.branch_name,
      role: effectiveRoleForSave,
      role_id: effectiveRoleIdForSave,
      role_title: effectiveRoleTitleForSave,
      is_employee: payload.is_employee,
      has_user_account: payload.has_user_account,
      user_id: payload.user_id,
      emptyOrNullFields: saveEmptyFields,
      payload,
    });

    const previousDobInput = toDobInputValue(extractDobFromRecord(editingEmployee));
    const nextDobInput = toDobInputValue(normalizedDob);
    const previousBranchIdForDiff = editingEmployee
      ? resolveCanonicalBranchMeta(
          editingEmployee.branch_id,
          editingEmployee.branch_name || editingEmployee.branch || editingEmployee.department
        ).id
      : '';
    const previousRoleIdForDiff = editingEmployee
      ? resolveCanonicalRoleMeta(
          editingEmployee.role,
          editingEmployee.role_id,
          undefined,
          editingEmployee.email,
          editingEmployee.role_title
        ).roleId
      : '';

    const isBirthdayOnlyChange = Boolean(
      editingEmployee &&
      nextDobInput !== previousDobInput &&
      trimmedFirst === (editingEmployee.first_name || '').trim() &&
      trimmedLast === (editingEmployee.last_name || '').trim() &&
      cleanEmail === (editingEmployee.email || '').trim().toLowerCase() &&
      empForm.phone_number.trim() === (editingEmployee.phone_number || '').trim() &&
      empForm.job_title.trim() === (editingEmployee.job_title || '').trim() &&
      empForm.department.trim() === (editingEmployee.department || '').trim() &&
      resolvedBranchMeta.id === previousBranchIdForDiff &&
      effectiveRoleIdForSave === previousRoleIdForDiff &&
      empForm.status === (editingEmployee.status || 'Active') &&
      Boolean(empForm.has_user_account) === Boolean(editingEmployee.has_user_account) &&
      Boolean(empForm.is_level1_approver) === Boolean(editingEmployee.is_level1_approver) &&
      Boolean(empForm.is_level2_approver) === Boolean(editingEmployee.is_level2_approver) &&
      Boolean(empForm.is_final_approver) === Boolean(editingEmployee.is_final_approver) &&
      effectiveCanApproveLeave ===
        Boolean(
          editingEmployee.can_approve_leave ??
            (editingEmployee.is_level1_approver ||
              editingEmployee.is_level2_approver ||
              editingEmployee.is_final_approver)
        )
    );

    if (isBirthdayOnlyChange && editingEmployee) {
      try {
        let returnedDob: string | null = normalizedDob;
        let targetEmployeeId = editingEmployee.id;
        const targetUserId = preservedUserId || editingEmployee.user_id || editingEmployee.linked_profile_id || null;
        let persistedViaServer = false;
        let directPbError: any = null;

        const dobDirectRes = await upsertCanonicalPocketBaseEmployee({
          employeeId: editingEmployee.id,
          userId: targetUserId,
          email: cleanEmail || editingEmployee.email,
          payload:
            editingEmployee.source !== 'firm_profile' && isValidPocketBaseId(editingEmployee.id)
              ? dobPersistencePayload
              : payload,
          preferDirectId: Boolean(
            editingEmployee.source !== 'firm_profile' && isValidPocketBaseId(editingEmployee.id)
          ),
        });
        const liveEmpId: string | null = dobDirectRes.employeeId;
        if (dobDirectRes.ok && dobDirectRes.employee?.id) {
          targetEmployeeId = String(dobDirectRes.employee.id);
          returnedDob = normalizedDob ? (extractDobFromRecord(dobDirectRes.employee) ?? normalizedDob) : null;
        } else {
          directPbError = dobDirectRes.rawError || new Error(dobDirectRes.error || 'Failed to update birthday in PocketBase.');
        }

        if (directPbError) {
          const serverRes = await saveEmployeeViaServerApi({
            employeeId: liveEmpId || targetEmployeeId,
            userId: targetUserId,
            email: cleanEmail || editingEmployee.email,
            branchId: empForm.user_branch_id,
            payload,
            isFinanceAssistant: isFinanceAssistantOnly,
            skipDirectPbFallback: true,
          });
          if (!serverRes.ok || !serverRes.employee?.id) {
            throw new Error(
              serverRes.error ||
                dobDirectRes.error ||
                formatDirectPbEmployeeError(
                  directPbError,
                  liveEmpId || targetEmployeeId,
                  'Failed to save birthday to PocketBase.'
                ).message
            );
          }
          persistedViaServer = !serverRes.persistedDirectPb;
          targetEmployeeId = String(serverRes.employee.id);
          returnedDob = normalizedDob ? (extractDobFromRecord(serverRes.employee) ?? normalizedDob) : null;
        }

        // Sync linked users record & central db.users so all computers read the same updated birthday
        if (!persistedViaServer) {
          if (canAddEmployees && targetUserId && isValidPocketBaseId(targetUserId)) {
            await pb.collection('users').update(targetUserId, dobPersistencePayload).catch(() => null);
          }
          await saveEmployeeViaServerApi({
            employeeId: targetEmployeeId,
            userId: targetUserId,
            email: cleanEmail || editingEmployee.email,
            branchId: empForm.user_branch_id,
            payload: { ...dobPersistencePayload, email: cleanEmail || editingEmployee.email || null },
            isFinanceAssistant: isFinanceAssistantOnly,
            profileSyncOnly: true,
          });
        }

        invalidatePbCache('pb:list:employees');
        invalidatePbCache('pb:page:employees');
        invalidatePbCache('pb:list:users');
        invalidatePbCache('pb:page:users');
        invalidatePbCache('pb:unified:directory');

        // Remove any stale browser-local overrides now that the shared backend holds the authoritative record
        clearLocalHrOverride([cleanEmail, editingEmployee.email, targetEmployeeId, editingEmployee.id, targetUserId]);

        // Patch local employees state in place immediately from returned record
        setEmployees((prev) =>
          prev.map((item) =>
            item.id === editingEmployee.id ||
            item.id === targetEmployeeId ||
            (cleanEmail && item.email && item.email.toLowerCase() === cleanEmail)
              ? { ...item, id: targetEmployeeId, date_of_birth: returnedDob }
              : item
          )
        );

        // Patch unified directory snapshot & monthly birthday cache in place immediately
        patchCachedUnifiedDirectoryEntry(
          {
            id: targetEmployeeId,
            employeeId: targetEmployeeId,
            userId: targetUserId,
            email: cleanEmail || editingEmployee.email,
          },
          { dateOfBirth: returnedDob }
        );

        patchMonthlyStaffBirthdaysCacheFromEmployee({
          id: targetEmployeeId,
          employeeId: targetEmployeeId,
          userId: targetUserId,
          email: cleanEmail || editingEmployee.email,
          fullName: payload.full_name,
          firstName: payload.first_name,
          lastName: payload.last_name,
          role: payload.job_title,
          department: payload.department,
          dateOfBirth: returnedDob,
          status: payload.status,
        });

        // Immediate UI completion - close modal & finish save state right away!
        setIsEmpModalOpen(false);
        setSavingEmployee(false);
        showCleanMessage(
          `Birthday updated for ${payload.first_name} ${payload.last_name}.`,
          'success'
        );

        emitStaffBirthdaysUpdated();
        emitStaffEmployeesUpdated({
          source: 'hrBirthdaySave',
          employeeId: targetEmployeeId,
          userId: targetUserId,
        });

        // Refresh caches from shared backend
        void Promise.all([
          refreshStaffFromSupabase?.(true),
          loadHrData({ forceRefresh: true }),
        ]).catch(() => {});

        return;
      } catch (err: any) {
        const msg = err?.message || 'Failed to update birthday.';
        setErrorMsg(msg);
        showCleanMessage(msg, 'error');
        setSavingEmployee(false);
        return;
      }
    }

    try {
      let persistedEmployeeId: string | null = editingEmployee?.id || null;
      let persistedRecord: any = null;
      let persistedViaServer = false;
      let pbWriteError: any = null;

      const directPbRes = await upsertCanonicalPocketBaseEmployee({
        employeeId: editingEmployee?.id || null,
        userId: effectiveUserId || editingEmployee?.user_id || editingEmployee?.linked_profile_id || null,
        email: cleanEmail || editingEmployee?.email || null,
        payload,
        preferDirectId: Boolean(
          editingEmployee &&
            editingEmployee.source !== 'firm_profile' &&
            isValidPocketBaseId(editingEmployee.id)
        ),
      });
      let resolvedTargetEmpId: string | null = directPbRes.employeeId;
      if (directPbRes.ok && directPbRes.employee?.id) {
        persistedEmployeeId = String(directPbRes.employee.id);
        persistedRecord = directPbRes.employee;
      } else {
        pbWriteError = directPbRes.rawError || new Error(directPbRes.error || 'Failed to save employee record.');
      }

      // If direct PocketBase write failed, try authenticated backend API; if /api/hr/employees/save returns 405/404/501/HTML rewrite, it falls back cleanly to PocketBase and surfaces exact PocketBase error + status
      let serverLinkedUserId: string | null = null;
      if (pbWriteError || !persistedRecord?.id) {
        const serverRes = await saveEmployeeViaServerApi({
          employeeId: resolvedTargetEmpId || editingEmployee?.id || null,
          userId: effectiveUserId || editingEmployee?.user_id || editingEmployee?.linked_profile_id || null,
          email: cleanEmail || editingEmployee?.email || null,
          branchId: resolvedBranchMeta.id,
          roleId: isCreatingNewEmployee ? effectiveRoleIdForSave : undefined,
          payload,
          isFinanceAssistant: isFinanceAssistantOnly,
          skipDirectPbFallback: true,
        });
        if (!serverRes.ok || !serverRes.employee?.id) {
          throw new Error(
            serverRes.error ||
              directPbRes.error ||
              formatDirectPbEmployeeError(
                pbWriteError,
                resolvedTargetEmpId,
                'Failed to save employee record to PocketBase.'
              ).message
          );
        }
        persistedViaServer = !serverRes.persistedDirectPb;
        persistedEmployeeId = String(serverRes.employee.id);
        persistedRecord = serverRes.employee;
        serverLinkedUserId = serverRes.linkedUserId;
      }

      const returnedDob = normalizedDob
        ? (extractDobFromRecord(persistedRecord) ?? normalizedDob)
        : null;

      let linkMessage = '';
      let linkedUserId: string | null = isCreatingNewEmployee ? null : (serverLinkedUserId || effectiveUserId);
      const resolvedLinkRoleMeta: ReturnType<typeof resolveCanonicalRoleMeta> = existingRoleMetaForPreserve;
      const resolvedLinkRoleTitle = String(effectiveRoleTitleForSave || '').trim();
      if (canConvertEmployeeToSystemUser && effectiveHasUserAccount && cleanEmail) {
        const selectedBranchObj = branches.find((b) => b.id === empForm.user_branch_id);
        const linkRes = await ensureUserForEmployee(
          {
            id: persistedEmployeeId || editingEmployee?.id || '',
            ...payload,
            role: effectiveRoleForSave,
            role_id: effectiveRoleIdForSave,
            role_title: effectiveRoleTitleForSave,
            date_of_birth: returnedDob,
            user_id: preservedUserId,
          },
          {
            role: existingRoleMetaForPreserve.role,
            roleId: existingRoleMetaForPreserve.roleId,
            roleTitle: effectiveRoleTitleForSave,
            branchId: selectedBranchObj?.id || empForm.user_branch_id,
            branchName: selectedBranchObj?.name || canonicalBranchName || undefined,
            password: empForm.user_password,
            isEmployee: empForm.is_employee,
          }
        );
        if (linkRes.userId) {
          linkedUserId = linkRes.userId;
          if (!persistedEmployeeId) {
            persistedEmployeeId = linkRes.userId;
          }
        }
        if (!linkRes.success && linkRes.error) {
          showCleanMessage(`Employee saved to database, user account sync notice: ${linkRes.error}`, 'warning');
        } else if (linkRes.created) {
          linkMessage = ' & provisioned system user login';
        } else if (linkRes.linkedExisting) {
          linkMessage = ' & linked to existing user account';
        }
      }

      if (!isCreatingNewEmployee && canAddEmployees && linkedUserId && isValidPocketBaseId(linkedUserId)) {
        const verifiedLinkedUserId = linkedUserId;
        const directUserSyncPatch: Record<string, any> = {
          ...(nextDobInput !== previousDobInput ? dobPersistencePayload : {}),
          branch_id: resolvedBranchMeta.id,
          branch_name: canonicalBranchName,
          branch: canonicalBranchName,
          ...(payload.job_title !== undefined ? { job_title: payload.job_title || '' } : {}),
          ...(!isFinanceAssistant
            ? {
                can_approve_leave: effectiveCanApproveLeave,
                is_level1_approver: effectiveL1,
                is_level2_approver: effectiveL2,
                is_final_approver: effectiveFinal,
              }
            : {}),
        };
        if (Object.keys(directUserSyncPatch).length > 0) {
          await writePocketBaseUserRecord(
            (p) => pb.collection('users').update(verifiedLinkedUserId, p),
            directUserSyncPatch
          ).catch(() => null);
        }
      }

      // Always sync saved employee record & Leave Approval Authority flags to the shared backend store
      // (even for employee-only records or when PocketBase `employees` silently drops unknown boolean fields).
      let serverMirrorSynced = persistedViaServer;
      if (!persistedViaServer) {
        const syncRes = await saveEmployeeViaServerApi({
          employeeId: persistedEmployeeId,
          userId: linkedUserId,
          email: cleanEmail || editingEmployee?.email || null,
          branchId: resolvedBranchMeta.id,
          roleId: isCreatingNewEmployee ? effectiveRoleIdForSave : undefined,
          payload: {
            ...payload,
            date_of_birth: returnedDob,
            ...(!isFinanceAssistant
              ? {
                  can_approve_leave: effectiveCanApproveLeave,
                  is_level1_approver: effectiveL1,
                  is_level2_approver: effectiveL2,
                  is_final_approver: effectiveFinal,
                }
              : {}),
          },
          isFinanceAssistant: isFinanceAssistantOnly,
          profileSyncOnly: true,
        });
        if (syncRes.ok) {
          serverMirrorSynced = true;
        }
        if (syncRes.ok && syncRes.linkedUserId && !linkedUserId) {
          linkedUserId = syncRes.linkedUserId;
        }
      }

      const pbEchoedCanApproveLeave = Boolean(
        persistedRecord &&
          typeof persistedRecord.can_approve_leave === 'boolean' &&
          persistedRecord.can_approve_leave === effectiveCanApproveLeave
      );
      const pbEchoedApproverFlags = Boolean(
        pbEchoedCanApproveLeave ||
          (persistedRecord &&
            persistedRecord.is_level1_approver !== undefined &&
            persistedRecord.is_level2_approver !== undefined &&
            persistedRecord.is_final_approver !== undefined &&
            Boolean(persistedRecord.is_level1_approver) === effectiveL1 &&
            Boolean(persistedRecord.is_level2_approver) === effectiveL2 &&
            Boolean(persistedRecord.is_final_approver) === effectiveFinal)
      );
      const savedFlagTimestamp = !isFinanceAssistant ? new Date().toISOString() : (editingEmployee?.approverFlagsUpdatedAt || null);

      invalidatePbCache('pb:list:employees');
      invalidatePbCache('pb:page:employees');
      invalidatePbCache('pb:list:users');
      invalidatePbCache('pb:page:users');
      invalidatePbCache('pb:unified:directory');

      const rowHasSystemAccount = isCreatingNewEmployee
        ? false
        : Boolean(
            effectiveHasUserAccount || (linkedUserId && isValidPocketBaseId(linkedUserId))
          );

      // Clear any stale deleted-user tombstone for this email/ID so re-added employees are never filtered out
      clearDeletedUserLocally({
        id: persistedEmployeeId || editingEmployee?.id || null,
        userId: linkedUserId,
        email: cleanEmail || editingEmployee?.email || null,
      });

      const updatedRow: HrEmployee = {
        id: persistedEmployeeId || editingEmployee?.id || `emp-${Date.now()}`,
        full_name: payload.full_name,
        first_name: payload.first_name,
        last_name: payload.last_name,
        email: payload.email,
        phone_number: payload.phone_number,
        date_of_birth: returnedDob,
        job_title: payload.job_title,
        department: payload.department,
        branch_id: resolvedBranchMeta.id,
        branch_name: canonicalBranchName,
        branch: canonicalBranchName,
        role: effectiveRoleForSave,
        role_id: effectiveRoleIdForSave,
        role_title: effectiveRoleTitleForSave,
        status: rowHasSystemAccount ? payload.status : 'Inactive',
        is_active: rowHasSystemAccount ? String(payload.status || 'Active').toLowerCase() !== 'inactive' : false,
        is_employee: effectiveIsEmployee,
        has_user_account: rowHasSystemAccount,
        is_system_user: rowHasSystemAccount,
        user_id: rowHasSystemAccount ? linkedUserId : null,
        linked_profile_id: rowHasSystemAccount ? linkedUserId : null,
        can_approve_leave: effectiveCanApproveLeave,
        is_level1_approver: effectiveL1,
        is_level2_approver: effectiveL2,
        is_final_approver: effectiveFinal,
        approverFlagsUpdatedAt: savedFlagTimestamp,
        source: rowHasSystemAccount ? 'hr_synced' : 'hr_only',
        created_at: editingEmployee?.created_at || new Date().toISOString(),
      };

      // Invalidate any pre-save in-flight loadHrData so it cannot overwrite the newly persisted employee
      hrLoadSeqRef.current += 1;
      recentlyConfirmedEmployeesRef.current.set(updatedRow.id, updatedRow);

      // Patch local state in place immediately so user sees updates without waiting
      setEmployees((prev) => {
        const matchExisting = (item: HrEmployee) =>
          (editingEmployee && item.id === editingEmployee.id) ||
          (persistedEmployeeId && item.id === persistedEmployeeId) ||
          (cleanEmail && item.email && item.email.toLowerCase() === cleanEmail);
        if (prev.some(matchExisting)) {
          return prev.map((item) => (matchExisting(item) ? updatedRow : item));
        }
        return [updatedRow, ...prev];
      });

      // If an active search/department/status filter would hide a newly added employee, clear the conflicting filter so it immediately reflects in the list
      if (isCreatingNewEmployee) {
        if (departmentFilter !== 'ALL' && (updatedRow.department || '') !== departmentFilter) {
          setDepartmentFilter('ALL');
        }
        if (statusFilter !== 'ALL' && (updatedRow.status || 'Active') !== statusFilter) {
          setStatusFilter('ALL');
        }
        const activeQuery = searchQuery.trim().toLowerCase();
        if (activeQuery) {
          const matchesQuery =
            `${updatedRow.first_name || ''} ${updatedRow.last_name || ''}`.toLowerCase().includes(activeQuery) ||
            (updatedRow.email || '').toLowerCase().includes(activeQuery) ||
            (updatedRow.job_title || '').toLowerCase().includes(activeQuery) ||
            (updatedRow.department || '').toLowerCase().includes(activeQuery) ||
            (updatedRow.phone_number || '').toLowerCase().includes(activeQuery);
          if (!matchesQuery) {
            setSearchQuery('');
          }
        }
      }

      // Clear stale browser-local overrides once shared backend or PocketBase persisted the flags;
      // if neither PocketBase echoed the columns nor the backend mirror was reachable (static preview),
      // persist the approver flags in local HR override so refreshes still preserve the toggled state.
      clearLocalHrOverride([
        cleanEmail,
        editingEmployee?.email,
        persistedEmployeeId,
        editingEmployee?.id,
        linkedUserId,
      ]);
      const pbEchoedAll = Boolean(
        persistedRecord &&
          String(persistedRecord.branch_id || '').trim() === resolvedBranchMeta.id &&
          (!isCreatingNewEmployee || String(persistedRecord.role_id || '').trim() === effectiveRoleIdForSave) &&
          (!payload.job_title || sanitizeRoleInputValue(persistedRecord.job_title) === String(payload.job_title || '')) &&
          (!payload.department || String(persistedRecord.department || '').trim() === String(payload.department || '')) &&
          (!rowHasSystemAccount || !payload.status || String(persistedRecord.status || '').trim() === String(payload.status))
      );
      if (!serverMirrorSynced && ((!isFinanceAssistant && !pbEchoedApproverFlags) || !pbEchoedAll)) {
        const fallbackOverride: Record<string, any> = {
          full_name: payload.full_name,
          first_name: payload.first_name,
          last_name: payload.last_name,
          phone_number: payload.phone_number,
          branch_id: resolvedBranchMeta.id,
          branch_name: canonicalBranchName,
          branch: canonicalBranchName,
          department: payload.department || '',
          status: rowHasSystemAccount ? payload.status : 'Inactive',
          is_active: rowHasSystemAccount ? String(payload.status || 'Active').toLowerCase() !== 'inactive' : false,
          ...(isCreatingNewEmployee
            ? {
                role: effectiveRoleForSave,
                role_id: effectiveRoleIdForSave,
                role_title: effectiveRoleTitleForSave,
              }
            : {}),
          job_title: effectiveJobTitleForSave || '',
          ...(!isFinanceAssistant
            ? {
                can_approve_leave: effectiveCanApproveLeave,
                is_level1_approver: effectiveL1,
                is_level2_approver: effectiveL2,
                is_final_approver: effectiveFinal,
              }
            : {}),
          updated_at: new Date().toISOString(),
        };
        if (cleanEmail) writeLocalHrOverride(cleanEmail, fallbackOverride);
        if (persistedEmployeeId) writeLocalHrOverride(persistedEmployeeId, fallbackOverride);
        if (linkedUserId) writeLocalHrOverride(linkedUserId, fallbackOverride);
      }

      const finalRoleMetaForCache = resolvedLinkRoleMeta || existingRoleMetaForPreserve;
      const finalRoleTitleForCache = resolvedLinkRoleTitle || effectiveRoleTitleForSave || 'Litigation Advocate';
      const cachedUnifiedMember: UnifiedStaffMember = {
        key: `emp:${updatedRow.id}`,
        id: updatedRow.id,
        employeeId: updatedRow.id,
        userId: rowHasSystemAccount ? linkedUserId : null,
        fullName: updatedRow.full_name || `${updatedRow.first_name} ${updatedRow.last_name}`.trim(),
        firstName: updatedRow.first_name,
        lastName: updatedRow.last_name,
        email: String(updatedRow.email || '').trim().toLowerCase(),
        phone: updatedRow.phone_number || null,
        dateOfBirth: returnedDob,
        advocateRollNo: '',
        role: (finalRoleMetaForCache.role || effectiveRoleForSave || 'lawyer') as any,
        roleId: finalRoleMetaForCache.roleId || effectiveRoleIdForSave,
        roleTitle: finalRoleTitleForCache,
        jobTitle: updatedRow.job_title || '',
        branchId: resolvedBranchMeta.id,
        branchName: canonicalBranchName,
        branch: canonicalBranchName,
        department: updatedRow.department || '',
        status: rowHasSystemAccount ? (updatedRow.status || 'Active') : 'Inactive',
        isActive: rowHasSystemAccount ? String(updatedRow.status || 'Active').toLowerCase() !== 'inactive' : false,
        isEmployee: effectiveIsEmployee,
        hasUserAccount: rowHasSystemAccount,
        isSystemUser: rowHasSystemAccount,
        isSuperAdmin: Boolean(finalRoleMetaForCache.isSuperAdmin),
        isBranchAdmin: Boolean(finalRoleMetaForCache.isBranchAdmin),
        isLevel1Approver: Boolean(updatedRow.is_level1_approver),
        isLevel2Approver: Boolean(updatedRow.is_level2_approver),
        isFinalApprover: Boolean(updatedRow.is_final_approver),
        canApproveLeave: effectiveCanApproveLeave,
        canImportMortgages: Boolean(finalRoleMetaForCache.isSuperAdmin),
        mustChangePassword: false,
        isSuspended: rowHasSystemAccount ? String(updatedRow.status || '').toLowerCase() === 'inactive' : false,
        createdAt: updatedRow.created_at || null,
        source: rowHasSystemAccount ? 'linked' : 'employee_only',
      };
      if (isCreatingNewEmployee) {
        const nextUnified = upsertCachedUnifiedDirectoryEntry(cachedUnifiedMember);
        setUnifiedStaffDirectory(nextUnified);
      } else {
        patchCachedUnifiedDirectoryEntry(
          {
            id: persistedEmployeeId || editingEmployee?.id,
            employeeId: persistedEmployeeId || editingEmployee?.id,
            userId: linkedUserId,
            email: payload.email,
          },
          {
            fullName: payload.full_name,
            firstName: payload.first_name,
            lastName: payload.last_name,
            phone: payload.phone_number,
            jobTitle: payload.job_title,
            branchId: resolvedBranchMeta.id,
            branchName: canonicalBranchName,
            branch: canonicalBranchName,
            department: payload.department,
            status: rowHasSystemAccount ? payload.status : 'Inactive',
            isActive: rowHasSystemAccount ? String(payload.status || 'Active').toLowerCase() !== 'inactive' : false,
            hasUserAccount: rowHasSystemAccount,
            isSystemUser: rowHasSystemAccount,
            source: rowHasSystemAccount ? 'linked' : 'employee_only',
            dateOfBirth: returnedDob,
            isLevel1Approver: effectiveL1,
            isLevel2Approver: effectiveL2,
            isFinalApprover: effectiveFinal,
            canApproveLeave: effectiveCanApproveLeave,
          }
        );
      }

      patchMonthlyStaffBirthdaysCacheFromEmployee({
        id: persistedEmployeeId || editingEmployee?.id,
        employeeId: persistedEmployeeId || editingEmployee?.id,
        userId: linkedUserId,
        email: payload.email,
        fullName: payload.full_name,
        firstName: payload.first_name,
        lastName: payload.last_name,
        role: payload.job_title,
        department: payload.department,
        dateOfBirth: returnedDob,
        status: payload.status,
      });

      const finalSavedEmployeeId = persistedEmployeeId || editingEmployee?.id || `emp-${Date.now()}`;

      // Persist individual initial leave days for the current year (mid-year onboarding / custom starting allocation)
      const activeLeaveTypePolicies = leaveTypes.filter((t) => t.isActive);
      if (activeLeaveTypePolicies.length > 0) {
        const allocationsToSave = activeLeaveTypePolicies.map((t) => {
          const rawVal = empInitialLeaveDays[t.code];
          const parsedDays = rawVal !== undefined && rawVal !== '' ? Number(rawVal) : t.permittedDays;
          const safeDays = Number.isFinite(parsedDays) && parsedDays >= 0 ? Math.round(parsedDays) : t.permittedDays;
          return {
            leaveTypeCode: t.code,
            leaveTypeName: t.name,
            allocatedDays: safeDays,
            standardDays: t.permittedDays,
          };
        });
        await saveStaffInitialLeaveAllocations({
          employeeId: finalSavedEmployeeId,
          employeeEmail: payload.email || '',
          employeeName: payload.full_name || `${payload.first_name} ${payload.last_name}`.trim(),
          year: currentEatYear,
          allocations: allocationsToSave,
          actorName: currentUser?.name || currentUser?.email || 'Super Admin',
          actorEmail: currentUser?.email || null,
        });
        if (linkedUserId && linkedUserId !== finalSavedEmployeeId) {
          await saveStaffInitialLeaveAllocations({
            employeeId: linkedUserId,
            employeeEmail: payload.email || '',
            employeeName: payload.full_name || `${payload.first_name} ${payload.last_name}`.trim(),
            year: currentEatYear,
            allocations: allocationsToSave,
            actorName: currentUser?.name || currentUser?.email || 'Super Admin',
            actorEmail: currentUser?.email || null,
          });
        }
      }

      // Complete UI actions immediately
      setIsEmpModalOpen(false);
      setSavingEmployee(false);
      showCleanMessage(
        `${editingEmployee ? 'Updated' : 'Added'} ${payload.first_name} ${payload.last_name}${linkMessage}.`,
        'success'
      );

      emitStaffBirthdaysUpdated();
      emitStaffEmployeesUpdated({
        source: 'hrSave',
        employeeId: persistedEmployeeId,
        userId: linkedUserId,
      });

      // Background non-blocking refresh
      void Promise.all([
        refreshStaffFromSupabase?.(true),
        loadHrData({ forceRefresh: true }),
      ]).catch((err) => {
        console.warn('Background staff refresh notice:', err);
      });
    } catch (err: any) {
      const msg = err?.message || 'Failed to save employee record.';
      setErrorMsg(msg);
      showCleanMessage(msg, 'error');
    } finally {
      setSavingEmployee(false);
    }
  };

  const handleDeleteEmployee = async (emp: HrEmployee) => {
    setErrorMsg(null);
    if (!canDeleteEmployees) {
      setConfirmDeleteId(null);
      showCleanMessage('Only Super Administrators can delete employee records.', 'warning');
      return;
    }
    const cleanEmpEmail = String(emp.email || '').trim().toLowerCase();
    if (cleanEmpEmail === 'infosightug@gmail.com' || emp.user_id === 'user-admin' || emp.id === 'user-admin') {
      setConfirmDeleteId(null);
      showCleanMessage('The primary Firm Owner account cannot be removed.', 'warning');
      return;
    }
    try {
      const targetUserId = String(emp.user_id || emp.id || '').trim();
      const delRes = await SupabaseService.deleteStaffWithResult(
        targetUserId,
        emp.email || undefined,
        emp.id
      );
      if (!delRes.success) {
        throw new Error(delRes.error || 'Failed to delete user and employee record from backend.');
      }
      const removedIds = new Set<string>(
        [emp.id, emp.user_id, ...(delRes.deletedEmployeeIds || [])]
          .map((v) => String(v || '').trim())
          .filter(Boolean)
      );
      recentlyConfirmedEmployeesRef.current.forEach((item, key) => {
        const em = String(item.email || '').trim().toLowerCase();
        const ids = [item.id, (item as any).employee_id, item.user_id]
          .map((v) => String(v || '').trim())
          .filter(Boolean);
        if ((cleanEmpEmail && em === cleanEmpEmail) || ids.some((id) => removedIds.has(id))) {
          recentlyConfirmedEmployeesRef.current.delete(key);
        }
      });
      setEmployees((prev) =>
        prev.filter((item) => {
          const em = String(item.email || '').trim().toLowerCase();
          if (cleanEmpEmail && em === cleanEmpEmail) return false;
          const ids = [item.id, (item as any).employee_id, item.user_id]
            .map((v) => String(v || '').trim())
            .filter(Boolean);
          return !ids.some((id) => removedIds.has(id));
        })
      );
      setUnifiedStaffDirectory((prev) =>
        prev.filter((member) => {
          const em = String(member.email || '').trim().toLowerCase();
          if (cleanEmpEmail && em === cleanEmpEmail) return false;
          const ids = [member.id, member.employeeId, member.userId]
            .map((v) => String(v || '').trim())
            .filter(Boolean);
          return !ids.some((id) => removedIds.has(id));
        })
      );
      setConfirmDeleteId(null);
      await refreshStaffFromSupabase?.(true);
      await loadHrData({ forceRefresh: true });
      showCleanMessage(`Permanently removed ${emp.first_name} ${emp.last_name} from the system.`, 'success');
    } catch (err: any) {
      const msg = err?.message || 'Failed to delete employee record.';
      setErrorMsg(msg);
      showCleanMessage(msg, 'error');
    }
  };

  const handleSyncFromFirmUsers = async () => {
    if (isFinanceAssistant) return;
    console.log('[HR Sync Debug] "Sync Firm Staff" button clicked', {
      isAuthorized,
      currentUser: currentUser ? { id: currentUser.id, email: currentUser.email, role: currentUser.role } : null,
      authStoreValid: pb.authStore.isValid,
      availableUsersCount: availableUsers.length,
      availableUsersEmails: availableUsers.map((u) => u.email),
      currentUiEmployeesCount: employees.length,
    });
    setSyncingStaff(true);
    setErrorMsg(null);
    try {
      invalidatePbCache('pb:list:users');
      invalidatePbCache('pb:page:users');
      invalidatePbCache('pb:list:employees');
      invalidatePbCache('pb:page:employees');
      console.log('[HR Sync Debug] Caches invalidated; refreshing AppContext staff list...');

      await refreshStaffFromSupabase?.(true);

      console.log('[HR Sync Debug] Calling syncFirmUsersToHrModule({ skipCache: true })...');
      const result = await syncFirmUsersToHrModule({
        fallbackUsers: availableUsers,
        skipCache: true,
      });

      console.log('[HR Sync Debug] syncFirmUsersToHrModule() returned to handleSyncFromFirmUsers:', {
        success: result.success,
        source: result.source,
        totalFetched: result.totalFetched,
        upsertedCount: result.upsertedCount,
        employeesReturned: result.employees.length,
        error: result.error,
      });

      if (Array.isArray(result.debugTrace)) {
        result.debugTrace.forEach((trace, idx) => {
          console.log(`[HR Sync Debug] Handler Trace [${idx + 1}/${result.debugTrace!.length}] (${trace.intermediateMapping.email || trace.rawUser.id}):`, {
            incomingRawUser: trace.rawUser,
            rawFullName: trace.rawUser.full_name,
            rawEmail: trace.rawUser.email,
            rawEmptyFields: trace.rawEmptyFields,
            intermediateMapping: trace.intermediateMapping,
            intermediateEmptyFields: trace.intermediateMapping.intermediateEmptyFields,
            finalEmployeesPayload: trace.finalCreatePayload,
            finalPayloadFullName: trace.finalCreatePayload?.full_name ?? trace.intermediateMapping.finalFullName,
            finalPayloadEmail: trace.finalCreatePayload?.email ?? trace.intermediateMapping.email,
            finalPayloadEmptyFields: trace.finalPayloadEmptyFields,
            createOutcome: trace.createOutcome,
            createError: trace.createError || null,
          });
        });
      }

      if (result.error && result.upsertedCount === 0 && result.employees.length === 0) {
        throw new Error(result.error);
      }

      if (result.upsertedCount > 0) {
        showCleanMessage(
          `Synced ${result.upsertedCount} firm user(s) from ${result.source} into the HR employees table.`,
          'success'
        );
      } else if (result.error) {
        setErrorMsg(result.error);
        showCleanMessage(result.error, 'warning');
      } else if (result.totalFetched > 0) {
        showCleanMessage(
          `All ${result.totalFetched} firm user accounts (${result.source}) are connected in the HR directory.`,
          'info'
        );
      } else {
        showCleanMessage('No firm user profiles found to sync.', 'warning');
      }

      console.log('[HR Sync Debug] Triggering loadHrData({ forceRefresh: true }) after sync...');
      await loadHrData({ forceRefresh: true });
      console.log('[HR Sync Debug] handleSyncFromFirmUsers() completed cleanly.');
    } catch (err: any) {
      const msg = err?.message || 'Failed to sync firm users into HR employees table.';
      console.error('[HR Sync Debug] handleSyncFromFirmUsers() failed:', {
        message: msg,
        error: err,
      });
      setErrorMsg(msg);
      showCleanMessage(msg, 'error');
    } finally {
      setSyncingStaff(false);
    }
  };

  // Leave request handlers
  const openNewLeaveModal = (preselectedEmployeeId?: string) => {
    setLeaveModalEmployeeId(preselectedEmployeeId || employees[0]?.id || '');
    setIsLeaveModalOpen(true);
  };

  const hrLeaveStaffOptions: LeaveModalStaffOption[] = useMemo(
    () =>
      employees.map((emp) => {
        const fullName =
          `${emp.first_name || ''} ${emp.last_name || ''}`.trim() ||
          emp.full_name ||
          emp.email ||
          'Staff Member';
        return {
          id: emp.id,
          userId: emp.user_id || null,
          employeeId: emp.id,
          email: emp.email || '',
          name: fullName,
          department: emp.department || null,
          jobTitle: emp.job_title || null,
          subtitle: emp.department || emp.job_title || null,
        };
      }),
    [employees]
  );

  const handleSaveLeave = async (payload: ProgressiveLeaveSubmitPayload) => {
    const targetEmp = employeeMap.get(payload.staffId);
    if (!payload.staffId) {
      showCleanMessage('Please select an employee first.', 'warning');
      return;
    }
    if (!payload.approver?.member || !isEligibleLeaveApproverMember(payload.approver.member)) {
      const msg = 'No eligible approver is configured yet. Contact HR or an administrator.';
      showCleanMessage(msg, 'warning');
      throw new Error(msg);
    }

    const empNameForCheck = targetEmp
      ? `${targetEmp.first_name} ${targetEmp.last_name}`.trim() || targetEmp.full_name || payload.name
      : payload.name || 'Staff Member';
    const isSelfTarget = Boolean(
      currentUser?.email &&
        (targetEmp?.email || payload.email) &&
        currentUser.email.toLowerCase() === String(targetEmp?.email || payload.email).toLowerCase()
    );
    const activeRestriction = checkActiveLeaveRequestRestriction({
      requester: {
        id: targetEmp?.user_id || payload.staffId,
        userId: targetEmp?.user_id || payload.userId || null,
        employeeId: payload.staffId,
        email: targetEmp?.email || payload.email || null,
        name: empNameForCheck,
      },
      leaveRequests,
      isSelf: isSelfTarget,
      subjectName: empNameForCheck,
    });
    if (activeRestriction.blocked) {
      const msg =
        activeRestriction.message ||
        'A new leave request cannot be submitted while an active pending or approved leave period exists.';
      showCleanMessage(msg, 'warning');
      throw new Error(msg);
    }

    setSavingLeave(true);
    setErrorMsg(null);
    try {
      let persistedEmployeeId = payload.staffId;
      if (targetEmp && targetEmp.source === 'firm_profile') {
        let syncTimer: ReturnType<typeof setTimeout> | null = null;
        const syncedId = await Promise.race([
          ensureEmployeePersisted(targetEmp).catch(() => null),
          new Promise<null>((resolve) => {
            syncTimer = setTimeout(() => resolve(null), 10000);
          }),
        ]).finally(() => {
          if (syncTimer) clearTimeout(syncTimer);
        });
        if (syncedId) {
          persistedEmployeeId = syncedId;
        }
      }

      const empFullName = targetEmp
        ? `${targetEmp.first_name} ${targetEmp.last_name}`.trim() || targetEmp.full_name || payload.name
        : payload.name || 'Staff Member';

      const initialLeavePayload = buildInitialLeaveSubmissionPayload({
        cleanReason: payload.reason.trim() || null,
        requester: {
          id: targetEmp?.user_id || persistedEmployeeId,
          userId: targetEmp?.user_id || payload.userId || null,
          employeeId: persistedEmployeeId,
          email: targetEmp?.email || payload.email || null,
          name: empFullName,
        },
        level1Approver: payload.approver,
        workingDays: payload.workingDays,
      });

      const res = await submitLeaveRequest({
        employee_id: persistedEmployeeId,
        employee_name: empFullName,
        employee_email: targetEmp?.email || payload.email || '',
        department: targetEmp?.department || payload.department || 'Kampala Central (Head Office)',
        job_title: targetEmp?.job_title || payload.jobTitle || 'Firm Staff',
        leave_type: payload.leaveType,
        start_date: payload.startDate,
        end_date: payload.endDate,
        reason: initialLeavePayload.embeddedReason,
        approved_by: initialLeavePayload.approvedBy,
        status: 'Pending',
        attachmentFile: payload.attachmentFile,
        attachmentFiles: payload.attachmentFiles,
        configuredHolidays,
      });

      if (!res.success && !res.data) {
        throw new Error(res.error || 'Failed to submit leave request.');
      }

      if (res.data?.id) {
        await submitLeaveWorkflowSubmission({
          requestRecord: {
            ...res.data,
            employee_id: persistedEmployeeId,
            employeeName: empFullName,
            employeeEmail: targetEmp?.email || payload.email || '',
          },
          requester: {
            id: targetEmp?.user_id || persistedEmployeeId,
            userId: targetEmp?.user_id || payload.userId || null,
            employeeId: persistedEmployeeId,
            email: targetEmp?.email || payload.email || null,
            name: empFullName,
          },
          level1Approver: payload.approver,
          workingDays: payload.workingDays,
          attachment: res.attachmentMeta || undefined,
        });
      }

      invalidatePbCache('pb:list:leave_requests');
      setIsLeaveModalOpen(false);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('mk_leave_status_changed'));
      }
      showCleanMessage(
        payload.balanceCheck.hasWarning
          ? `Leave request logged with balance notice: ${payload.balanceCheck.message}`
          : `Leave request submitted and routed to ${payload.approver.label}.`,
        payload.balanceCheck.hasWarning ? 'warning' : 'success'
      );
      void loadHrData({ forceRefresh: true }).catch(() => null);
    } catch (err: any) {
      const msg = err?.message || 'Failed to submit leave request.';
      setErrorMsg(msg);
      showCleanMessage(msg, 'error');
      throw err instanceof Error ? err : new Error(msg);
    } finally {
      setSavingLeave(false);
    }
  };

  const handleLeaveDecision = async (leave: HrLeaveRequest, decision: 'Approved' | 'Rejected') => {
    const leaveDisplay = getLeaveDisplayStatus(leave);
    if (leaveDisplay.statusBucket !== 'Pending') {
      showCleanMessage(
        leaveDisplay.statusBucket === 'Approved'
          ? 'Approved leave requests cannot be edited, withdrawn, or deleted.'
          : 'Only pending leave requests can be updated.',
        'warning'
      );
      return;
    }
    if (decision === 'Rejected') {
      // Always route declines through LeaveReviewModal so a Decline Reason / Comment is required and validated
      setReviewingLeaveId(leave.id);
      return;
    }
    const targetEmp = employeeMap.get(leave.employee_id);
    const enrichedLeave = {
      ...leave,
      employeeEmail: targetEmp?.email || undefined,
      employeeName: targetEmp ? `${targetEmp.first_name} ${targetEmp.last_name}`.trim() : undefined,
    };
    const actorIdentity = {
      id: currentUser?.id || null,
      userId: currentUser?.id || null,
      employeeId: currentUser?.employeeId || currentUser?.employee_id || null,
      email: currentUser?.email || null,
      name: currentUser?.name || null,
      role: (currentUser as any)?.role || null,
      roleId: (currentUser as any)?.roleId || (currentUser as any)?.role_id || null,
      roleTitle: (currentUser as any)?.roleTitle || (currentUser as any)?.role_title || null,
      isLevel1Approver: Boolean(currentUser?.isLevel1Approver ?? currentUser?.is_level1_approver),
      isLevel2Approver: Boolean(currentUser?.isLevel2Approver ?? currentUser?.is_level2_approver),
      isFinalApprover: Boolean(currentUser?.isFinalApprover ?? currentUser?.is_final_approver),
      isSuperAdmin,
      isManagingPartner,
      isBranchAdmin: Boolean(
        (currentUser as any)?.isBranchAdmin ?? (currentUser as any)?.is_branch_admin
      ),
      isAdminFinanceAssistant,
      branchId: currentUser?.branchId || null,
      branchName: currentUser?.branchName || null,
    };
    if (
      leaveDisplay.stage !== 'awaiting_final_approval' ||
      !canActorReviewFinal(actorIdentity, enrichedLeave)
    ) {
      setReviewingLeaveId(leave.id);
      return;
    }
    setUpdatingLeaveId(leave.id);
    setErrorMsg(null);
    try {
      assertCanReviewLeave({
        leave: enrichedLeave,
        actor: actorIdentity,
        stage: 'final',
        allowDirectFinal: true,
      });

      const updatedMeta = await decideLeaveFinal({
        leave: enrichedLeave,
        actor: actorIdentity,
        decision,
        configuredHolidays,
        allowDirectFinal: true,
      });

      const safeApproverId = await resolveSafeActorUuid(currentUser?.id);
      invalidatePbCache('pb:list:leave_requests');
      setLeaveRequests((prev) =>
        prev.map((item) =>
          item.id === leave.id
            ? {
                ...item,
                status: decision,
                workflow_stage: updatedMeta.workflowStage || 'approved',
                approved_by: safeApproverId || item.approved_by,
              }
            : item
        )
      );
      void getStaffLeaveBalances({ year: currentEatYear, configuredHolidays }).then((res) => {
        if (res.success) {
          setLeaveBalancesById(res.byEmployeeId);
          setLeaveBalancesByEmail(res.byEmail);
        }
      });
      showCleanMessage(`Leave request marked as ${decision}.`, 'success');
    } catch (err: any) {
      const msg = err?.message || `Failed to update leave request status.`;
      setErrorMsg(msg);
      showCleanMessage(msg, 'error');
    } finally {
      setUpdatingLeaveId(null);
    }
  };

  const selectedEmployee = useMemo(
    () => (selectedEmployeeId ? employees.find((e) => e.id === selectedEmployeeId) || null : null),
    [selectedEmployeeId, employees]
  );

  const hrWorkspaceLeaves: WorkspaceLeaveItem[] = useMemo(() => {
    const byId = new Map<string, HrEmployee>();
    employees.forEach((e) => {
      if (e.id) byId.set(String(e.id).trim(), e);
      if ((e as any).employee_id) byId.set(String((e as any).employee_id).trim(), e);
      if (e.user_id) byId.set(String(e.user_id).trim(), e);
      if (e.linked_profile_id) byId.set(String(e.linked_profile_id).trim(), e);
      if (e.email) byId.set(String(e.email).trim().toLowerCase(), e);
    });
    return leaveRequests.map((lr) => {
      const display = getLeaveDisplayStatus(lr);
      const rawLr = lr as any;
      const lookupKeys = [
        lr.employee_id,
        rawLr.requester_employee_id,
        rawLr.requester_user_id,
        display.meta.requesterEmployeeId,
        display.meta.requesterUserId,
        rawLr.employee_email,
        rawLr.requester_email,
        display.meta.requesterEmail,
      ]
        .map((k) => String(k || '').trim())
        .filter(Boolean);
      let emp: HrEmployee | undefined;
      for (const key of lookupKeys) {
        emp = byId.get(key) || byId.get(key.toLowerCase());
        if (emp) break;
      }
      const fullName = emp
        ? `${emp.first_name} ${emp.last_name}`.trim() || emp.full_name || 'Staff Member'
        : String(rawLr.employee_name || display.meta.requesterName || '').trim() || 'Staff Member';
      const resolvedAtt = resolveLeaveAttachment(lr, display.meta);
      const { startDate: resolvedStartDate, endDate: resolvedEndDate } = resolveLeaveDateRange(lr);
      return {
        id: lr.id,
        collectionId: lr.collectionId,
        collectionName: lr.collectionName || 'leave_requests',
        employee_id: lr.employee_id,
        employeeName: fullName,
        employeeEmail:
          emp?.email ||
          String(rawLr.employee_email || rawLr.requester_email || display.meta.requesterEmail || ''),
        branchName:
          emp?.department ||
          String(rawLr.branch_name || rawLr.branch || '').trim() ||
          'Kampala Central (Head Office)',
        leave_type: lr.leave_type || 'Annual Leave',
        start_date: resolvedStartDate,
        end_date: resolvedEndDate,
        days: resolveLeaveWorkingDays(lr, configuredHolidays),
        reason: extractCleanLeaveReason(lr.reason) || '',
        status: display.statusBucket,
        workflowStage: display.stage,
        stageLabel: display.stageLabel,
        rejectionReason: display.meta.rejectionReason || undefined,
        cancellationReason: display.meta.cancellationReason || undefined,
        supporting_document: lr.supporting_document ?? null,
        attachment: lr.attachment ?? null,
        attachmentName: resolvedAtt?.name || undefined,
        attachmentSize: resolvedAtt?.size ?? undefined,
        attachmentUrl: resolvedAtt?.url || undefined,
        created_at: lr.created_at || new Date().toISOString(),
        persistedInSupabase: true,
      };
    });
  }, [leaveRequests, employees, configuredHolidays]);

  const computedHrBalances = useMemo(
    () =>
      computeStaffLeaveBalances({
        year: currentEatYear,
        employees,
        leaveRequests,
        leaveTypes,
        snapshots: readCachedLeaveYearSnapshots(),
        initialAllocations: readCachedInitialLeaveAllocations(),
        adjustments: readCachedLeaveBalanceAdjustments(),
        configuredHolidays,
      }),
    [currentEatYear, employees, leaveRequests, leaveTypes, configuredHolidays]
  );

  const selectedWorkspaceProfile: WorkspaceStaffProfile | null = useMemo(() => {
    if (!selectedEmployee) return null;
    const fullName = `${selectedEmployee.first_name} ${selectedEmployee.last_name}`.trim();
    const em = (selectedEmployee.email || '').trim().toLowerCase();
    const empIdKey = selectedEmployee.id.toLowerCase();
    const userIdKey = String(selectedEmployee.user_id || selectedEmployee.linked_profile_id || '')
      .trim()
      .toLowerCase();
    const computedBal =
      computedHrBalances.byEmployeeId[empIdKey] ||
      (userIdKey ? computedHrBalances.byEmployeeId[userIdKey] : undefined) ||
      (em ? computedHrBalances.byEmail[em] : undefined);
    const fetchedBal =
      leaveBalancesById[empIdKey] ||
      (userIdKey ? leaveBalancesById[userIdKey] : undefined) ||
      (em ? leaveBalancesByEmail[em] : undefined);
    const bal = (leaveRequests.length > 0 ? computedBal : undefined) || fetchedBal || computedBal;
    const annualPolicy =
      leaveTypes.find((t) => t.code === 'annual' && t.isActive) ||
      leaveTypes.find((t) => t.code === 'annual');
    const annualEntitlement =
      bal?.annual_entitlement ??
      (annualPolicy?.permittedDays !== undefined
        ? annualPolicy.permittedDays + (bal?.carry_over_days ?? 0)
        : 21);
    const usedLeaveDays = bal?.used_days ?? 0;
    const pendingLeaveDays = bal?.pending_days ?? 0;
    const otherLeaveDays = bal?.other_used_days ?? 0;
    const leaveRemaining = bal?.remaining_days ?? Math.max(0, annualEntitlement - usedLeaveDays);
    const leaveRemainingPercent =
      bal?.remaining_percent ??
      (annualEntitlement > 0
        ? Math.min(100, Math.max(0, Math.round((leaveRemaining / annualEntitlement) * 100)))
        : 0);
    const statusNorm = (selectedEmployee.status || 'Active').toLowerCase();

    const matchedLinkedUser = findMatchingUser(availableUsers, {
      userId: selectedEmployee.user_id || selectedEmployee.linked_profile_id,
      employeeId: selectedEmployee.id,
      email: selectedEmployee.email,
    });
    const resolvedEmployeeRoleTitle = matchedLinkedUser
      ? resolveRoleDisplayTitle(
          matchedLinkedUser.role,
          selectedEmployee.job_title || matchedLinkedUser.roleTitle,
          matchedLinkedUser.roleId,
          'Firm Staff'
        )
      : formatFirmRoleTitle(null, selectedEmployee.job_title);

    return {
      id: selectedEmployee.id,
      employeeId: selectedEmployee.id,
      userId:
        selectedEmployee.user_id ||
        selectedEmployee.linked_profile_id ||
        matchedLinkedUser?.id ||
        undefined,
      name: fullName || selectedEmployee.email?.split('@')[0] || 'Staff Member',
      email: selectedEmployee.email || '',
      phone: selectedEmployee.phone_number || undefined,
      roleTitle: resolvedEmployeeRoleTitle,
      role: matchedLinkedUser?.role || selectedEmployee.job_title || 'lawyer',
      branchName: selectedEmployee.department || 'Kampala Central (Head Office)',
      department: selectedEmployee.department || undefined,
      isActive: statusNorm === 'active',
      statusLabel: selectedEmployee.status || 'Active',
      annualEntitlement,
      usedLeaveDays,
      pendingLeaveDays,
      otherLeaveDays,
      leaveRemaining,
      leaveRemainingPercent,
      dateOfBirth: extractDobFromRecord(selectedEmployee),
      joinedAt: selectedEmployee.created_at || null,
      isUuid: isValidPocketBaseId(selectedEmployee.id),
    };
  }, [selectedEmployee, leaveBalancesById, leaveBalancesByEmail, hrWorkspaceLeaves, leaveTypes, availableUsers]);

  // HR & Super Admin Gate
  if (!isAuthorized) {
    return (
      <div className="max-w-2xl mx-auto mt-10 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-8 text-center space-y-3 shadow-xs">
        <div className="w-12 h-12 rounded-2xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800/70 text-amber-600 dark:text-amber-400 flex items-center justify-center mx-auto">
          <ShieldAlert className="w-6 h-6" />
        </div>
        <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
          HR Management Authorization Required
        </h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Human Resources, Employee Records, and Leave Management are restricted to HR Managers, Managing Partners, and Super Administrators.
        </p>
      </div>
    );
  }

  if (leaveRequestsOnly) {
    return (
      <div className="space-y-3 text-slate-900 dark:text-slate-100">
        {errorMsg && (
          <div className="px-3.5 py-2.5 rounded-xl bg-[#FFEFEF] dark:bg-[#AA0808]/20 border border-[#F7B9B9] dark:border-[#AA0808]/40 text-xs font-medium text-[#AA0808] dark:text-[#FF7A7A] flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="p-1 rounded hover:bg-[#AA0808]/10 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        <HrLeaveManagementSection
          employees={employees}
          leaveRequests={leaveRequests}
          leaveTypes={leaveTypes}
          configuredHolidays={configuredHolidays}
          currentUser={currentUser}
          loading={leavesLoading && leaveRequests.length === 0}
          updatingLeaveId={updatingLeaveId}
          initialView="requests"
          requestsOnly={true}
          onOpenNewLeaveModal={openNewLeaveModal}
          onLeaveDecision={handleLeaveDecision}
          onReviewLeave={(leave) => setReviewingLeaveId(leave.id)}
          onLeaveTypesChanged={() => setLeaveTypes(readCachedLeaveTypes())}
        />

        <ProgressiveLeaveRequestModal
          isOpen={isLeaveModalOpen}
          title="Log Staff Leave Request"
          subtitle="Verify leave balance and submit a staff leave request"
          submitLabel="Submit Leave Request"
          onClose={() => setIsLeaveModalOpen(false)}
          onSubmit={handleSaveLeave}
          staffOptions={hrLeaveStaffOptions}
          initialStaffId={leaveModalEmployeeId}
          leaveTypes={leaveTypes}
          leaveRequests={leaveRequests}
          snapshots={readCachedLeaveYearSnapshots()}
          configuredHolidays={configuredHolidays}
          unifiedStaffDirectory={unifiedStaffDirectory}
          requireReason={true}
          submitting={savingLeave}
        />

        {reviewingLeaveId && (
          <LeaveReviewModal
            leaveId={reviewingLeaveId}
            initialLeave={leaveRequests.find((l) => l.id === reviewingLeaveId) || null}
            onClose={() => setReviewingLeaveId(null)}
            onDecisionComplete={() => {
              setReviewingLeaveId(null);
              void loadHrData({ forceRefresh: true });
            }}
          />
        )}
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto space-y-6 pb-12 text-slate-900 dark:text-slate-100">
      {selectedWorkspaceProfile && selectedEmployee ? (
        <StaffMemberWorkspace
          staff={selectedWorkspaceProfile}
          onBack={() => setSelectedEmployeeId(null)}
          leaveRequests={hrWorkspaceLeaves}
          onLeaveStatusChange={(record, nextStatus) => {
            const matched = leaveRequests.find((lr) => lr.id === record.id);
            if (matched) {
              void handleLeaveDecision(matched, nextStatus);
            }
          }}
          onOpenLeaveReview={(record) => setReviewingLeaveId(record.id)}
          approvals={INITIAL_APPROVAL_ITEMS}
          requisitions={requisitions}
          onApplyLeave={(empId) => openNewLeaveModal(empId)}
        />
      ) : (
      <>
      {/* Executive Header */}
      <div className="bg-[#1B2A38] text-white rounded-lg p-6 border border-[#2B3E50] shadow-[0_1px_2px_rgba(29,45,62,0.08)] flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-lg bg-[#24394E] border border-[#2B3E50] flex items-center justify-center text-[#4DB1FF] shrink-0">
            <Users className="w-6 h-6" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-bold tracking-tight">HR &amp; People Operations</h1>
              <span className="text-[10px] font-mono uppercase tracking-wider px-2 py-0.5 rounded-[4px] bg-[#0070F2] text-white font-semibold">
                {isSuperAdmin
                  ? 'Super Admin'
                  : isManagingPartner
                  ? 'Managing Partner'
                  : isAdminFinanceAssistant
                  ? 'Admin & Finance Assistant'
                  : isFinanceAssistantOnly
                  ? 'Finance Assistant'
                  : 'HR Manager'}
              </span>
            </div>
            <p className="text-xs text-[#A9B9CA] mt-1">
              Centralized staff directory, leave approvals, and birthday milestone tracking across MK Advocates
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => void loadHrData({ forceRefresh: true })}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#24394E] hover:bg-[#2E4863] border border-[#2B3E50] text-xs font-medium text-white transition cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#4DB1FF] ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          {!isFinanceAssistant && (
            <button
              type="button"
              onClick={handleSyncFromFirmUsers}
              disabled={syncingStaff}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#24394E] hover:bg-[#2E4863] border border-[#2B3E50] text-xs font-medium text-white transition cursor-pointer disabled:opacity-50"
              title="Import existing MK Firm user profiles into the HR employees directory"
            >
              {syncingStaff ? <Loader2 className="w-3.5 h-3.5 animate-spin text-[#4DB1FF]" /> : <Download className="w-3.5 h-3.5 text-[#4DB1FF]" />}
              <span>Sync Firm Staff</span>
            </button>
          )}
          {canAddEmployees && (
            <button
              type="button"
              onClick={openAddEmployee}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold transition cursor-pointer"
            >
              <UserPlus className="w-4 h-4" />
              <span>Add Employee</span>
            </button>
          )}
        </div>
      </div>

      {/* Error Alert */}
      {errorMsg && (
        <div className="p-4 rounded-lg bg-[#FFEFEF] dark:bg-[#AA0808]/20 border border-[#F7B9B9] dark:border-[#AA0808]/40 text-xs text-[#AA0808] dark:text-[#FF7A7A] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="p-1 rounded hover:bg-[#AA0808]/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-5 shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2]">
              Total Staff
            </span>
            <div className="w-8 h-8 rounded-md bg-[#EBF5FF] dark:bg-[#0070F2]/15 text-[#0070F2] dark:text-[#4DB1FF] flex items-center justify-center">
              <Users className="w-4 h-4" />
            </div>
          </div>
          <div className="text-2xl font-bold text-[#1D2D3E] dark:text-[#EAECEE] tabular-nums mt-3">
            {employees.length}
          </div>
          <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] mt-1">
            {firmProfilesCount > 0 ? `${firmProfilesCount} connected firm users` : 'Registered in HR directory'}
          </p>
        </div>

        <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-5 shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2]">
              Active Staff
            </span>
            <div className="w-8 h-8 rounded-md bg-[#EBF8EE] dark:bg-[#188918]/20 text-[#188918] dark:text-[#4CD964] flex items-center justify-center">
              <CheckCircle2 className="w-4 h-4" />
            </div>
          </div>
          <div className="text-2xl font-bold text-[#188918] dark:text-[#4CD964] tabular-nums mt-3">
            {activeStaffCount}
          </div>
          <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] mt-1">Currently on active duty</p>
        </div>

        <div
          onClick={() => setActiveSubTab('leaves')}
          className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-5 shadow-[0_1px_2px_rgba(29,45,62,0.04)] hover:border-[#0070F2] dark:hover:border-[#4DB1FF] transition cursor-pointer"
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2]">
              Pending Leave
            </span>
            <div className="w-8 h-8 rounded-md bg-[#FFF4E5] dark:bg-[#C35500]/20 text-[#C35500] dark:text-[#FFAC4B] flex items-center justify-center">
              <CalendarClock className="w-4 h-4" />
            </div>
          </div>
          <div className="text-2xl font-bold text-[#C35500] dark:text-[#FFAC4B] tabular-nums mt-3">
            {pendingLeaveCount}
          </div>
          <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] mt-1">Pending leave approval</p>
        </div>

        <div
          onClick={() => setActiveSubTab('birthdays')}
          className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-5 shadow-[0_1px_2px_rgba(29,45,62,0.04)] hover:border-[#0070F2] dark:hover:border-[#4DB1FF] transition cursor-pointer"
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2]">
              Monthly Birthdays
            </span>
            <div className="w-8 h-8 rounded-md bg-[#EBF5FF] dark:bg-[#0070F2]/15 text-[#0070F2] dark:text-[#4DB1FF] flex items-center justify-center">
              <Cake className="w-4 h-4" />
            </div>
          </div>
          <div className="text-2xl font-bold text-[#0070F2] dark:text-[#4DB1FF] tabular-nums mt-3">
            {upcomingBirthdaysCount}
          </div>
          <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] mt-1">In {currentEatMonthInfo.monthName}</p>
        </div>
      </div>

      {/* Section Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[#D9DFE6] dark:border-[#2E3742] pb-3">
        <button
          type="button"
          onClick={() => setActiveSubTab('employees')}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-semibold transition cursor-pointer ${
            activeSubTab === 'employees'
              ? 'bg-[#0070F2] text-white'
              : 'bg-white dark:bg-[#1D232A] text-[#556B82] dark:text-[#8A9DB2] border border-[#D9DFE6] dark:border-[#2E3742] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40'
          }`}
        >
          <Users className="w-4 h-4" />
          <span>Employee Directory ({employees.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSubTab('leaves')}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-semibold transition cursor-pointer ${
            activeSubTab === 'leaves'
              ? 'bg-[#0070F2] text-white'
              : 'bg-white dark:bg-[#1D232A] text-[#556B82] dark:text-[#8A9DB2] border border-[#D9DFE6] dark:border-[#2E3742] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40'
          }`}
        >
          <CalendarClock className="w-4 h-4" />
          <span>Leave Requests ({leaveRequests.length})</span>
          {pendingLeaveCount > 0 && (
            <span className="px-1.5 py-0.5 rounded-[4px] text-[10px] font-bold bg-[#FFF4E5] text-[#C35500] tabular-nums">
              {pendingLeaveCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveSubTab('policies')}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-semibold transition cursor-pointer ${
            activeSubTab === 'policies'
              ? 'bg-[#0070F2] text-white'
              : 'bg-white dark:bg-[#1D232A] text-[#556B82] dark:text-[#8A9DB2] border border-[#D9DFE6] dark:border-[#2E3742] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40'
          }`}
        >
          <Settings2 className="w-4 h-4" />
          <span>Leave Types &amp; Entitlements ({leaveTypes.filter((t) => t.isActive).length})</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSubTab('birthdays')}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-semibold transition cursor-pointer ${
            activeSubTab === 'birthdays'
              ? 'bg-[#0070F2] text-white'
              : 'bg-white dark:bg-[#1D232A] text-[#556B82] dark:text-[#8A9DB2] border border-[#D9DFE6] dark:border-[#2E3742] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40'
          }`}
        >
          <Cake className="w-4 h-4" />
          <span>Birthdays &amp; Wishes</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSubTab('erequisition')}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-semibold transition cursor-pointer ${
            activeSubTab === 'erequisition'
              ? 'bg-[#0070F2] text-white'
              : 'bg-white dark:bg-[#1D232A] text-[#556B82] dark:text-[#8A9DB2] border border-[#D9DFE6] dark:border-[#2E3742] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40'
          }`}
        >
          <Banknote className="w-4 h-4" />
          <span>eRequisition</span>
          {pendingRequisitionsCount > 0 && (
            <span className="px-1.5 py-0.5 rounded-[4px] text-[10px] font-bold bg-[#FFF4E5] text-[#C35500] tabular-nums">
              {pendingRequisitionsCount}
            </span>
          )}
        </button>
      </div>

      {/* TAB 1: EMPLOYEE DIRECTORY */}
      {activeSubTab === 'employees' && (
        <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg shadow-[0_1px_2px_rgba(29,45,62,0.04)] overflow-hidden">
          <div className="p-4 border-b border-[#E5E8EC] dark:border-[#2E3742] flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-[#556B82] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by name, email, role, or department..."
                className="w-full pl-9 pr-3 py-2 text-xs rounded-md bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] text-[#1D2D3E] dark:text-[#EAECEE] focus:ring-2 focus:ring-[#0070F2]/25 focus:border-[#0070F2] focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={departmentFilter}
                onChange={(e) => setDepartmentFilter(e.target.value)}
                className="px-3 py-2 text-xs rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium focus:outline-none"
              >
                <option value="ALL">All Departments</option>
                {departmentsList.map((dept) => (
                  <option key={dept} value={dept}>
                    {dept}
                  </option>
                ))}
              </select>

              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="px-3 py-2 text-xs rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium focus:outline-none"
              >
                <option value="ALL">All Statuses</option>
                {EMPLOYEE_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {loading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Loading employee directory...</span>
            </div>
          ) : filteredEmployees.length === 0 ? (
            <div className="py-14 px-6 text-center space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-400 flex items-center justify-center mx-auto">
                <Users className="w-6 h-6" />
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  {employees.length === 0 ? 'No employees added yet' : 'No matching employees found'}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                  {employees.length === 0
                    ? !canAddEmployees
                      ? 'No employee records are currently available in the HR directory.'
                      : !isFinanceAssistant
                        ? 'Add staff manually or click Sync Firm Staff to import existing MK Advocates user profiles.'
                        : 'Click Add First Employee to create a new HR employee record.'
                    : 'Try clearing your search query or adjusting the department/status filters.'}
                </p>
              </div>
              {employees.length === 0 && canAddEmployees && (
                <div className="flex items-center justify-center gap-2 pt-2">
                  {!isFinanceAssistant && (
                    <button
                      type="button"
                      onClick={handleSyncFromFirmUsers}
                      className="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition cursor-pointer"
                    >
                      Sync Firm Staff
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={openAddEmployee}
                    className="px-4 py-2 rounded-md bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold transition cursor-pointer"
                  >
                    + Add First Employee
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-[#F5F6F7] dark:bg-[#171C22] border-b border-[#D9DFE6] dark:border-[#2E3742] text-[11px] uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2]">
                  <tr>
                    <th className="py-3 px-4 font-semibold">Employee</th>
                    <th className="py-3 px-4 font-semibold">Job Title &amp; Branch</th>
                    <th className="py-3 px-4 font-semibold">Contact</th>
                    <th className="py-3 px-4 font-semibold">Date of Birth</th>
                    <th className="py-3 px-4 font-semibold">Status</th>
                    <th className="py-3 px-4 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E8EC] dark:divide-[#2E3742]">
                  {filteredEmployees.map((emp) => (
                    <tr
                      key={emp.id}
                      className="hover:bg-[#EBF5FF]/55 dark:hover:bg-[#24394E]/40 transition-colors"
                    >
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => setSelectedEmployeeId(emp.id)}
                            className="w-9 h-9 rounded-lg bg-[#1B2A38] text-[#4DB1FF] border border-[#2B3E50] flex items-center justify-center text-xs font-bold shrink-0 cursor-pointer hover:ring-2 hover:ring-[#0070F2] transition"
                            title="Open Staff Member Workspace"
                          >
                            {getInitials(emp.first_name, emp.last_name)}
                          </button>
                          <div>
                            <div className="font-bold text-[#1D2D3E] dark:text-[#EAECEE] flex items-center gap-1.5 flex-wrap">
                              <button
                                type="button"
                                onClick={() => setSelectedEmployeeId(emp.id)}
                                className="hover:text-[#0070F2] dark:hover:text-[#4DB1FF] hover:underline transition text-left cursor-pointer"
                              >
                                {emp.first_name} {emp.last_name}
                              </button>
                              {(() => {
                                const isRowSystemUser = isHrEmployeeSystemUser(emp, availableUsers);
                                return isRowSystemUser ? (
                                  <span
                                    className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded-md text-[10px] font-medium bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200/70 dark:border-blue-800/70"
                                    title={
                                      emp.user_id || emp.linked_profile_id
                                        ? `Linked System User ID: ${emp.user_id || emp.linked_profile_id}`
                                        : 'Connected firm system user account'
                                    }
                                  >
                                    <Link2 className="w-2.5 h-2.5" />
                                    System User
                                  </span>
                                ) : (
                                  <span
                                    className="inline-flex items-center px-1.5 py-0.2 rounded-md text-[10px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700"
                                    title="No System Account — HR employee without system login access"
                                  >
                                    Non-System User
                                  </span>
                                );
                              })()}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1">
                              <Mail className="w-3 h-3" />
                              <span>{emp.email || 'No email'}</span>
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        {(() => {
                          const displayJobTitle = resolveEmployeeJobTitleValue(emp);
                          const displayBranch = resolveEmployeeBranchValue(
                            emp,
                            canonicalBranchOptions
                          );
                          return (
                            <>
                              {displayJobTitle ? (
                                <div className="font-semibold text-slate-800 dark:text-slate-200">
                                  {displayJobTitle}
                                </div>
                              ) : null}
                              {displayBranch ? (
                                <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1 mt-0.5">
                                  <Building2 className="w-3 h-3 shrink-0" />
                                  <span>{displayBranch}</span>
                                </div>
                              ) : null}
                            </>
                          );
                        })()}
                      </td>
                      <td className="py-3.5 px-4 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        <span className="inline-flex items-center gap-1">
                          <Phone className="w-3 h-3 text-slate-400" />
                          {emp.phone_number || '—'}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        {formatHrBirthDate(extractBirthDateParts(extractDobFromRecord(emp)))}
                      </td>
                      <td className="py-3.5 px-4">
                        {(() => {
                          const displayStatus = resolveHrEmployeeDisplayStatus(emp, availableUsers);
                          return (
                            <span
                              className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${getStatusPillClasses(
                                displayStatus
                              )}`}
                            >
                              {displayStatus}
                            </span>
                          );
                        })()}
                      </td>
                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        {canDeleteEmployees && confirmDeleteId === emp.id ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleDeleteEmployee(emp)}
                              className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold cursor-pointer"
                            >
                              Confirm
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[11px] font-medium cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setSelectedEmployeeId(emp.id)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/50 transition cursor-pointer"
                              title="Open Staff Member Workspace"
                            >
                              <span>Workspace</span>
                              <ChevronRight className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => openNewLeaveModal(emp.id)}
                              className="p-1.5 rounded-lg text-slate-500 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-950/50 transition cursor-pointer"
                              title="Log leave request"
                            >
                              <CalendarClock className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditEmployee(emp)}
                              className="p-1.5 rounded-lg text-slate-500 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-950/50 transition cursor-pointer"
                              title="Edit employee"
                            >
                              <Edit3 className="w-4 h-4" />
                            </button>
                            {canDeleteEmployees && (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(emp.id)}
                                className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition cursor-pointer"
                                title="Delete employee"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: LEAVE MANAGEMENT (Requests, Taken vs. Remaining Report, Leave Types & Entitlements) */}
      {(activeSubTab === 'leaves' || activeSubTab === 'policies') && (
        <HrLeaveManagementSection
          employees={employees}
          leaveRequests={leaveRequests}
          leaveTypes={leaveTypes}
          configuredHolidays={configuredHolidays}
          currentUser={currentUser}
          loading={leavesLoading && leaveRequests.length === 0}
          updatingLeaveId={updatingLeaveId}
          initialView={activeSubTab === 'policies' ? 'policies' : 'requests'}
          onOpenNewLeaveModal={openNewLeaveModal}
          onLeaveDecision={handleLeaveDecision}
          onReviewLeave={(leave) => setReviewingLeaveId(leave.id)}
          onLeaveTypesChanged={() => setLeaveTypes(readCachedLeaveTypes())}
        />
      )}

      {/* TAB 3: BIRTHDAYS & WISHES */}
      {activeSubTab === 'birthdays' && (
        <BirthdayWidget currentUserId={currentUser?.id || ''} />
      )}

      {/* TAB 4: eREQUISITION */}
      {activeSubTab === 'erequisition' && (
        <CashRequisitionModule
          currentUserName={
            currentUser?.name ||
            String(currentUser?.email || '').split('@')[0] ||
            'Firm Staff'
          }
          currentUserRole={resolveRoleDisplayTitle(
            currentUser?.role,
            (currentUser as any)?.roleTitle,
            currentUser?.roleId || currentUser?.role_id
          )}
          currentUserId={currentUser?.id || currentUser?.employeeId || undefined}
          currentUserEmployeeId={
            currentUser?.employeeId || currentUser?.employee_id || undefined
          }
          currentUserEmail={currentUser?.email || undefined}
          activeBranchId={currentUser?.branchId || undefined}
          activeBranch={currentUser?.branchName || 'Kampala Central (Head Office)'}
          directoryUsers={availableUsers}
          standardItems={systemSettings?.requisitionSettings?.standardItems}
          isApprover={canApproveRequisitions}
          compactHeader={true}
          requisitions={requisitions}
          notifications={requisitionNotifications}
          onRefreshRequisitions={onRefreshRequisitions}
          onCreateRequisition={onCreateRequisition}
          onApplyDecision={onDecideRequisition}
          onMarkAllNotificationsRead={onMarkAllRequisitionNotificationsRead}
          onMarkNotificationRead={onMarkRequisitionNotificationRead}
        />
      )}
      </>
      )}

      {/* MODAL: ADD / EDIT EMPLOYEE */}
      {isEmpModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-start sm:items-center justify-center p-2 sm:p-4 overflow-y-auto">
          <div className="bg-white dark:bg-slate-900 rounded-xl sm:rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl w-full max-w-2xl max-h-[calc(100dvh-1rem)] sm:max-h-[90vh] flex flex-col min-w-0 overflow-hidden my-auto">
            <div className="bg-slate-950 px-4 sm:px-6 py-3.5 sm:py-4 text-white flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <h2 className="text-sm sm:text-base font-bold truncate">
                  {editingEmployee ? 'Edit Employee Profile' : 'Add New Employee'}
                </h2>
                <p className="text-[11px] text-slate-400 truncate">
                  Saved directly to the Supabase HR employees table
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsEmpModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={handleSaveEmployee}
              className="flex flex-col flex-1 min-h-0 min-w-0 overflow-hidden text-xs"
            >
              <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-4 sm:p-6 space-y-4 min-w-0">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 sm:gap-4 min-w-0">
                  <div className="min-w-0">
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      First Name <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      value={empForm.first_name}
                      onChange={(e) => setEmpForm((p) => ({ ...p, first_name: e.target.value }))}
                      className="w-full min-w-0 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                    />
                  </div>
                  <div className="min-w-0">
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Last Name <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      value={empForm.last_name}
                      onChange={(e) => setEmpForm((p) => ({ ...p, last_name: e.target.value }))}
                      className="w-full min-w-0 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                    />
                  </div>

                  <div className="min-w-0">
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Email Address
                    </label>
                    <input
                      type="email"
                      value={empForm.email}
                      onChange={(e) => setEmpForm((p) => ({ ...p, email: e.target.value }))}
                      placeholder="advocate@mkadvocates.ug"
                      className="w-full min-w-0 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                    />
                  </div>
                  <div className="min-w-0">
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Phone Number
                    </label>
                    <input
                      type="text"
                      value={empForm.phone_number}
                      onChange={(e) => setEmpForm((p) => ({ ...p, phone_number: e.target.value }))}
                      placeholder="+256 7XX XXX XXX"
                      className="w-full min-w-0 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                    />
                  </div>

                  <div className="min-w-0">
                    <label
                      htmlFor="hr-employee-branch-select"
                      className="block font-semibold text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Office / Branch Station <span className="text-rose-500">*</span>
                    </label>
                    <select
                      id="hr-employee-branch-select"
                      name="branch_id"
                      required
                      value={empForm.user_branch_id}
                      onChange={(e) => setEmpForm((p) => ({ ...p, user_branch_id: e.target.value }))}
                      className="w-full min-w-0 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 font-medium focus:ring-2 focus:ring-blue-500 focus:outline-none"
                    >
                      <option value="">Select Office / Branch Station...</option>
                      {canonicalBranchOptions.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="min-w-0">
                    <label
                      htmlFor="hr-employee-title-input"
                      className="block font-semibold text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Job Title / Position
                    </label>
                    <input
                      id="hr-employee-title-input"
                      type="text"
                      value={empForm.job_title}
                      onChange={(e) => setEmpForm((p) => ({ ...p, job_title: e.target.value }))}
                      placeholder="e.g. Legal Associate, Senior Counsel, Office Assistant"
                      className="w-full min-w-0 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                    />
                  </div>
                  <div className="min-w-0">
                    <label
                      htmlFor="hr-employee-department-select"
                      className="block font-semibold text-slate-700 dark:text-slate-300 mb-1"
                    >
                      Department
                    </label>
                    <select
                      id="hr-employee-department-select"
                      name="department"
                      value={empForm.department}
                      onChange={(e) => setEmpForm((p) => ({ ...p, department: e.target.value }))}
                      className="w-full min-w-0 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 font-medium focus:ring-2 focus:ring-blue-500 focus:outline-none"
                    >
                      {employeeDepartmentOptions.map((dept) => (
                        <option key={dept} value={dept}>
                          {dept}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="min-w-0">
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Date of Birth
                    </label>
                    <input
                      type="date"
                      value={empForm.date_of_birth}
                      onChange={(e) => setEmpForm((p) => ({ ...p, date_of_birth: e.target.value }))}
                      className="w-full min-w-0 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                    />
                  </div>
                  <div className="min-w-0">
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Employment Status
                    </label>
                    <select
                      value={!editingEmployee || !empForm.has_user_account ? 'Inactive' : empForm.status}
                      disabled={!editingEmployee || !empForm.has_user_account}
                      onChange={(e) => setEmpForm((p) => ({ ...p, status: e.target.value }))}
                      className="w-full min-w-0 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 font-medium focus:ring-2 focus:ring-blue-500 focus:outline-none disabled:opacity-70 disabled:bg-slate-100 dark:disabled:bg-slate-800/70"
                    >
                      {EMPLOYEE_STATUSES.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                    {(!editingEmployee || !empForm.has_user_account) && (
                      <p className="mt-1 text-[10px] text-violet-700 dark:text-violet-300">
                        Non-system employees default to Inactive until provisioned as a System User.
                      </p>
                    )}
                  </div>
                </div>

                {/* Employee & System User Linking Flags */}
                {!isFinanceAssistant && (
                  <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl p-3.5 space-y-3 min-w-0">
                    <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                      <span className="font-bold text-slate-800 dark:text-slate-200">
                        HR &amp; System Access Flags
                      </span>
                      {empForm.user_id && (
                        <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-blue-100 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 truncate max-w-full">
                          user_id: {empForm.user_id}
                        </span>
                      )}
                    </div>

                    <label className="flex items-start gap-2.5 cursor-pointer select-none text-[11px] text-slate-700 dark:text-slate-300 min-w-0">
                      <input
                        type="checkbox"
                        checked={empForm.is_employee}
                        onChange={(e) => setEmpForm((p) => ({ ...p, is_employee: e.target.checked }))}
                        className="mt-0.5 w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-600 shrink-0"
                      />
                      <div className="min-w-0">
                        <span className="font-semibold text-slate-900 dark:text-slate-100 block break-words">
                          Active HR Employee Record (<code className="font-mono text-[10px]">is_employee</code>)
                        </span>
                        <span className="text-slate-500 dark:text-slate-400 break-words">
                          Maintains this staff member inside the HR Employee Directory &amp; leave registry.
                        </span>
                      </div>
                    </label>

                    {editingEmployee && isSuperAdmin ? (
                      <label className="flex items-start gap-2.5 cursor-pointer select-none text-[11px] text-slate-700 dark:text-slate-300 min-w-0">
                        <input
                          type="checkbox"
                          checked={empForm.has_user_account}
                          onChange={(e) => {
                            const nextHasAccount = e.target.checked;
                            setEmpForm((p) => ({
                              ...p,
                              has_user_account: nextHasAccount,
                              status: nextHasAccount ? 'Active' : 'Inactive',
                            }));
                          }}
                          className="mt-0.5 w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-emerald-600 focus:ring-emerald-600 shrink-0"
                        />
                        <div className="min-w-0">
                          <span className="font-semibold text-slate-900 dark:text-slate-100 block break-words">
                            Turn into System User / Link Account (<code className="font-mono text-[10px]">has_user_account</code> / <code className="font-mono text-[10px]">is_system_user</code>)
                          </span>
                          <span className="text-slate-500 dark:text-slate-400 break-words">
                            Super Admin only: check to turn this employee into a system user with portal login in PocketBase <code className="font-mono text-[10px]">users</code>.
                          </span>
                        </div>
                      </label>
                    ) : !editingEmployee ? (
                      <div className="text-[11px] text-slate-600 dark:text-slate-400 bg-white/80 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2">
                        New entries are saved as <strong>Employees</strong> (not system users). A Super Admin can convert an employee into a system user anytime by editing their record.
                      </div>
                    ) : null}

                    <div className="pt-2 border-t border-slate-200 dark:border-slate-700 space-y-2 min-w-0">
                      <span className="font-semibold text-slate-800 dark:text-slate-200 block text-[11px]">
                        Leave Approval Authority Flags
                      </span>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 min-w-0">
                        <label className="flex items-center gap-2 cursor-pointer select-none text-[11px] text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={empForm.is_level1_approver}
                            onChange={(e) => setEmpForm((p) => ({ ...p, is_level1_approver: e.target.checked }))}
                            className="w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-600 shrink-0"
                          />
                          <span className="font-medium truncate">Level 1 Approver</span>
                        </label>
                        <label className="flex items-center gap-2 cursor-pointer select-none text-[11px] text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={empForm.is_level2_approver}
                            onChange={(e) => setEmpForm((p) => ({ ...p, is_level2_approver: e.target.checked }))}
                            className="w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-600 shrink-0"
                          />
                          <span className="font-medium truncate">Level 2 Approver</span>
                        </label>
                        <label className="flex items-center gap-2 cursor-pointer select-none text-[11px] text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={empForm.is_final_approver}
                            onChange={(e) => setEmpForm((p) => ({ ...p, is_final_approver: e.target.checked }))}
                            className="w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-600 shrink-0"
                          />
                          <span className="font-medium truncate">Final Approver</span>
                        </label>
                      </div>
                    </div>

                    {editingEmployee && isSuperAdmin && empForm.has_user_account && (() => {
                      const matchedExisting = findMatchingUser(availableUsers, {
                        userId: empForm.user_id,
                        employeeId: editingEmployee?.id,
                        email: empForm.email,
                      });
                      return (
                        <div className="space-y-2.5 pt-2 border-t border-slate-200 dark:border-slate-700 min-w-0">
                          {matchedExisting && (
                            <div className="p-2.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 text-[11px] text-emerald-800 dark:text-emerald-200 break-words">
                              Matched existing system user account <strong>{matchedExisting.email}</strong> (ID: <code className="font-mono">{matchedExisting.id}</code>) — saving will sync the employee's Office / Branch Station and job details without altering their System Access Role.
                            </div>
                          )}
                          {!matchedExisting && (
                            <div className="min-w-0 max-w-xs">
                              <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                                Initial Password (8+ chars)
                              </label>
                              <input
                                type="text"
                                value={empForm.user_password}
                                onChange={(e) => setEmpForm((p) => ({ ...p, user_password: e.target.value }))}
                                placeholder="MK@Law2026"
                                className="w-full min-w-0 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-2 text-[11px] font-mono text-slate-900 dark:text-slate-100"
                              />
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                )}

                {/* Individual Leave Days Setup (Mid-Year Onboarding / Current Year Starting Balance) */}
                {leaveTypes.filter((t) => t.isActive).length > 0 && (
                  <div className="bg-blue-50/60 dark:bg-blue-950/20 border border-blue-200/80 dark:border-blue-800/60 rounded-xl p-3.5 space-y-2.5 min-w-0">
                    <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                      <div className="min-w-0">
                        <span className="font-bold text-slate-900 dark:text-slate-100 block">
                          Individual Leave Days Setup ({currentEatYear} Starting Balance)
                        </span>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">
                          Configure starting leave days for mid-year onboarding. Immediately sets {currentEatYear} balance and resets on 31 Dec (0 carry-forward).
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          const resetMap: Record<string, string> = {};
                          leaveTypes
                            .filter((t) => t.isActive)
                            .forEach((t) => {
                              resetMap[t.code] = String(t.permittedDays);
                            });
                          setEmpInitialLeaveDays(resetMap);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-slate-800 transition cursor-pointer shrink-0"
                      >
                        Reset to Standard
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 min-w-0">
                      {leaveTypes
                        .filter((t) => t.isActive)
                        .map((lt) => {
                          const val =
                            empInitialLeaveDays[lt.code] !== undefined
                              ? empInitialLeaveDays[lt.code]
                              : String(lt.permittedDays);
                          return (
                            <div
                              key={lt.code}
                              className="flex items-center justify-between gap-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 min-w-0"
                            >
                              <div className="min-w-0">
                                <div className="font-semibold text-slate-800 dark:text-slate-100 truncate">
                                  {lt.name}
                                </div>
                                <div className="text-[10px] text-slate-500 dark:text-slate-400">
                                  Standard: {lt.permittedDays}d
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <input
                                  type="number"
                                  min={0}
                                  max={365}
                                  value={val}
                                  onChange={(e) =>
                                    setEmpInitialLeaveDays((prev) => ({
                                      ...prev,
                                      [lt.code]: e.target.value,
                                    }))
                                  }
                                  className="w-16 bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-md px-2 py-1 text-right font-mono font-bold text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                                />
                                <span className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">
                                  days
                                </span>
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  </div>
                )}
              </div>

              <div className="shrink-0 px-4 sm:px-6 py-3.5 sm:py-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50/95 dark:bg-slate-900/95 flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2 sm:gap-2.5">
                <button
                  type="button"
                  onClick={() => setIsEmpModalOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 font-medium text-center cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEmployee}
                  className="px-5 py-2 rounded-md bg-[#0070F2] hover:bg-[#0057D2] text-white font-semibold disabled:opacity-50 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {savingEmployee && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{editingEmployee ? 'Save Changes' : 'Create Employee'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: NEW LEAVE REQUEST */}
      <ProgressiveLeaveRequestModal
        isOpen={isLeaveModalOpen}
        title="Log Staff Leave Request"
        subtitle="Verify leave balance and submit a staff leave request"
        submitLabel="Submit Leave Request"
        onClose={() => setIsLeaveModalOpen(false)}
        onSubmit={handleSaveLeave}
        staffOptions={hrLeaveStaffOptions}
        initialStaffId={leaveModalEmployeeId}
        leaveTypes={leaveTypes}
        leaveRequests={leaveRequests}
        snapshots={readCachedLeaveYearSnapshots()}
        configuredHolidays={configuredHolidays}
        unifiedStaffDirectory={unifiedStaffDirectory}
        requireReason={true}
        submitting={savingLeave}
      />

      {reviewingLeaveId && (
        <LeaveReviewModal
          leaveId={reviewingLeaveId}
          initialLeave={leaveRequests.find((l) => l.id === reviewingLeaveId) || null}
          onClose={() => setReviewingLeaveId(null)}
          onDecisionComplete={() => {
            setReviewingLeaveId(null);
            void loadHrData({ forceRefresh: true });
          }}
        />
      )}
    </div>
  );
};

export default HrModuleEntry;
