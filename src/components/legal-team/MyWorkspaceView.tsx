import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { getEffectiveUser } from '../../lib/supabase';
import {
  pb,
  isValidPocketBaseId,
} from '../../lib/pocketbase';
import {
  submitLeaveRequest,
} from '../../lib/hrSupabase';
import {
  loadUnifiedDirectory,
  readCachedUnifiedDirectory,
  type UnifiedStaffMember,
} from '../../lib/staffDirectory';
import { STAFF_EMPLOYEES_UPDATED_EVENT } from '../../lib/staffEmployeeLink';
import { resolveRoleDisplayTitle } from '../../types';
import { extractBirthDateParts, formatBirthdayCardDate } from '../../utils/dob';
import { calculateUgandaWorkingDays } from '../../utils/ugandaHolidays';
import {
  LEAVE_ADJUSTMENTS_UPDATED_EVENT,
  LEAVE_SNAPSHOTS_UPDATED_EVENT,
  LEAVE_TYPES_UPDATED_EVENT,
  buildLeaveBalanceReport,
  getCurrentEatIsoDate,
  getCurrentEatYear,
  loadInitialLeaveAllocations,
  loadLeaveBalanceAdjustments,
  loadLeaveTypes,
  loadLeaveYearSnapshots,
  readCachedInitialLeaveAllocations,
  readCachedLeaveBalanceAdjustments,
  readCachedLeaveTypes,
  readCachedLeaveYearSnapshots,
  type LeaveBalanceAdjustmentRecord,
  type LeaveTypePolicy,
  type LeaveYearSnapshotRecord,
  type StaffInitialLeaveAllocationRecord,
} from '../../utils/leavePolicy';
import { showCleanMessage } from '../../utils/notification';
import {
  CASH_REQUISITIONS_UPDATED_EVENT,
  createRequisitionInPocketBase,
  fetchRequisitionsFromPocketBase,
  formatRequisitionMoney,
  loadLocalRequisitions,
  normalizeRequisitionStatus,
  saveLocalRequisitions,
  updateRequisitionStatusInPocketBase,
  type ApprovalActionType,
  type CashRequisitionItem,
  type CreateCashRequisitionInput,
} from '../../lib/cashRequisitionStore';
import type { ApprovalWorkflowItem } from '../ErpWorkspaceViews';
import {
  StaffMemberWorkspace,
  type WorkspaceLeaveItem,
  type WorkspaceStaffProfile,
  type WorkspaceTaskItem,
} from './StaffMemberWorkspace';
import {
  buildInitialLeaveSubmissionPayload,
  checkActiveLeaveRequestRestriction,
  extractCleanLeaveReason,
  getLeaveDisplayStatus,
  isLeaveFullyApproved,
  LEAVE_STATUS_CHANGED_EVENT,
  LEAVE_WORKFLOW_UPDATED_EVENT,
  loadAllLeaveRequestsMerged,
  normalizeLeaveCalendarDate,
  normalizeLeaveRecord,
  resolveLeaveAttachment,
  submitLeaveWorkflowSubmission,
} from '../../lib/leaveWorkflow';
import {
  ProgressiveLeaveRequestModal,
  type ProgressiveLeaveSubmitPayload,
} from '../leave/ProgressiveLeaveRequestModal';

const TASKS_STORAGE_KEY = 'mk_staff_dashboard_tasks_v1';
const LOCAL_LEAVES_STORAGE_KEY = 'mk_staff_leave_requests_v1';
const LEGACY_DEMO_TASK_IDS = new Set(['tsk-1', 'tsk-2', 'tsk-3', 'tsk-4', 'tsk-5']);

export interface RequisitionRefreshIdentity {
  requesterId?: string;
  requesterIds?: Array<string | null | undefined>;
  requesterEmail?: string;
  requesterName?: string;
}

export interface MyWorkspaceViewProps {
  approvals?: ApprovalWorkflowItem[];
  requisitions?: CashRequisitionItem[];
  onRefreshRequisitions?: (identity?: RequisitionRefreshIdentity) => Promise<void> | void;
  onWithdrawRequisition?: (req: CashRequisitionItem, reason: string) => Promise<unknown> | unknown;
  onCreateRequisition?: (
    input: CreateCashRequisitionInput
  ) => Promise<CashRequisitionItem | null> | CashRequisitionItem | null;
  onDecideRequisition?: (
    req: CashRequisitionItem,
    action: ApprovalActionType,
    reason: string
  ) => Promise<unknown> | unknown;
}

function getNextTaskStatus(
  current: WorkspaceTaskItem['status']
): WorkspaceTaskItem['status'] {
  if (current === 'Todo') return 'In Progress';
  if (current === 'In Progress') return 'Completed';
  return 'Todo';
}

function normalizeLeaveStatus(raw?: string | null): 'Pending' | 'Approved' | 'Rejected' {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'approved') return 'Approved';
  if (s === 'rejected' || s === 'declined' || s === 'denied') return 'Rejected';
  return 'Pending';
}

function matchUnifiedStaffForUser(
  list: UnifiedStaffMember[],
  user: any
): UnifiedStaffMember | null {
  if (!Array.isArray(list) || list.length === 0 || !user) return null;
  const userEmpId = String(user.employeeId || user.employee_id || '').trim();
  const userId = String(user.id || '').trim();
  const userEmail = String(user.email || '').trim().toLowerCase();

  if (userEmpId) {
    const byEmp = list.find(
      (m) => m.employeeId === userEmpId || m.id === userEmpId
    );
    if (byEmp) return byEmp;
  }
  if (userId) {
    const byUser = list.find(
      (m) => m.userId === userId || m.id === userId || m.employeeId === userId
    );
    if (byUser) return byUser;
  }
  if (userEmail) {
    const byEmail = list.find(
      (m) => String(m.email || '').trim().toLowerCase() === userEmail
    );
    if (byEmail) return byEmail;
  }
  return null;
}

function readLocalPersonalTasks(): WorkspaceTaskItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(TASKS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (t: any) => t && t.id && !LEGACY_DEMO_TASK_IDS.has(String(t.id))
    );
  } catch {
    return [];
  }
}

function readLocalPersonalLeaves(): WorkspaceLeaveItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(LOCAL_LEAVES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export const MyWorkspaceView: React.FC<MyWorkspaceViewProps> = ({
  approvals = [],
  requisitions: controlledRequisitions,
  onRefreshRequisitions,
  onWithdrawRequisition,
  onCreateRequisition,
  onDecideRequisition,
}) => {
  const { currentUser, availableUsers, systemSettings, setActiveTab } = useApp();
  const effectiveUser = useMemo(() => getEffectiveUser(currentUser), [currentUser]);
  const configuredHolidays = systemSettings?.publicHolidays;
  const currentEatYear = useMemo(() => getCurrentEatYear(), []);

  // Resolve linked employee/staff record immediately from cache, then hydrate from PocketBase
  const [matchedUnified, setMatchedUnified] = useState<UnifiedStaffMember | null>(() => {
    const cached = readCachedUnifiedDirectory();
    return cached ? matchUnifiedStaffForUser(cached, effectiveUser) : null;
  });

  const [personalLeaves, setPersonalLeaves] = useState<WorkspaceLeaveItem[]>(() =>
    readLocalPersonalLeaves()
  );
  const [leaveTypePolicies, setLeaveTypePolicies] = useState<LeaveTypePolicy[]>(() =>
    readCachedLeaveTypes()
  );
  const [snapshots, setSnapshots] = useState<LeaveYearSnapshotRecord[]>(() =>
    readCachedLeaveYearSnapshots()
  );
  const [initialLeaveAllocations, setInitialLeaveAllocations] = useState<
    StaffInitialLeaveAllocationRecord[]
  >(() => readCachedInitialLeaveAllocations());
  const [leaveBalanceAdjustments, setLeaveBalanceAdjustments] = useState<
    LeaveBalanceAdjustmentRecord[]
  >(() => readCachedLeaveBalanceAdjustments());
  const [tasks, setTasks] = useState<WorkspaceTaskItem[]>(() => readLocalPersonalTasks());
  const [fallbackRequisitions, setFallbackRequisitions] = useState<CashRequisitionItem[]>(() =>
    loadLocalRequisitions()
  );
  const activeRequisitions = Array.isArray(controlledRequisitions)
    ? controlledRequisitions
    : fallbackRequisitions;

  const [unifiedStaffDirectory, setUnifiedStaffDirectory] = useState<UnifiedStaffMember[]>(
    () => readCachedUnifiedDirectory() || []
  );

  // Self-service Request Leave Modal state
  const [isLeaveModalOpen, setIsLeaveModalOpen] = useState(false);
  const [initialModalLeaveType, setInitialModalLeaveType] = useState<string>('');
  const [submittingLeave, setSubmittingLeave] = useState(false);

  const activeLeaveTypes = useMemo(
    () => leaveTypePolicies.filter((p) => p.isActive),
    [leaveTypePolicies]
  );

  // Fallback match from availableUsers if unified cache hasn't hydrated yet
  const matchedUserRecord = useMemo(() => {
    if (!effectiveUser) return null;
    const empId = String((effectiveUser as any).employeeId || (effectiveUser as any).employee_id || '').trim();
    const uid = String(effectiveUser.id || '').trim();
    const email = String(effectiveUser.email || '').trim().toLowerCase();
    return (
      availableUsers.find(
        (u) =>
          (empId && (u.employeeId === empId || u.id === empId)) ||
          (uid && u.id === uid) ||
          (email && String(u.email || '').trim().toLowerCase() === email)
      ) || effectiveUser
    );
  }, [availableUsers, effectiveUser]);

  const resolvedEmployeeId = useMemo(
    () =>
      String(
        matchedUnified?.employeeId ||
          matchedUnified?.id ||
          (matchedUserRecord as any)?.employeeId ||
          (matchedUserRecord as any)?.employee_id ||
          effectiveUser?.id ||
          ''
      ).trim(),
    [matchedUnified, matchedUserRecord, effectiveUser?.id]
  );

  const pbAuthRecord = (pb?.authStore?.record as Record<string, any> | null) || null;
  const pbAuthUserId = String(pbAuthRecord?.id || '').trim();
  const pbAuthUserEmail = String(pbAuthRecord?.email || '').trim().toLowerCase();
  const pbAuthUserName = String(pbAuthRecord?.name || pbAuthRecord?.full_name || '').trim();

  const resolvedUserId = useMemo(
    () =>
      String(
        matchedUnified?.userId ||
          (isValidPocketBaseId(effectiveUser?.id) ? effectiveUser?.id : '') ||
          (isValidPocketBaseId(pbAuthUserId) ? pbAuthUserId : '') ||
          effectiveUser?.id ||
          ''
      ).trim(),
    [matchedUnified?.userId, effectiveUser?.id, pbAuthUserId]
  );

  const resolvedEmail = useMemo(
    () =>
      String(
        matchedUnified?.email ||
          matchedUserRecord?.email ||
          effectiveUser?.email ||
          pbAuthUserEmail ||
          ''
      ).trim(),
    [matchedUnified?.email, matchedUserRecord?.email, effectiveUser?.email, pbAuthUserEmail]
  );

  const resolvedName = useMemo(
    () =>
      String(
        matchedUnified?.fullName ||
          matchedUserRecord?.name ||
          effectiveUser?.name ||
          pbAuthUserName ||
          'Staff Member'
      ).trim(),
    [matchedUnified?.fullName, matchedUserRecord?.name, effectiveUser?.name, pbAuthUserName]
  );

  const resolvedBranchName = useMemo(
    () =>
      String(
        matchedUnified?.branchName ||
          matchedUserRecord?.branchName ||
          effectiveUser?.branchName ||
          'Kampala Central (Head Office)'
      ).trim(),
    [matchedUnified?.branchName, matchedUserRecord?.branchName, effectiveUser?.branchName]
  );

  // Hydrate unified staff profile, personal leave requests, leave types & snapshots
  const hydratePersonalData = useCallback(
    async (forceRefresh = false) => {
      try {
        const unifiedList = await loadUnifiedDirectory({ forceRefresh }).catch(() => null);
        if (Array.isArray(unifiedList) && unifiedList.length > 0) {
          setUnifiedStaffDirectory(unifiedList);
        }
        const foundUnified = Array.isArray(unifiedList)
          ? matchUnifiedStaffForUser(unifiedList, effectiveUser)
          : null;
        if (foundUnified) {
          setMatchedUnified(foundUnified);
        }

        const empId = String(
          foundUnified?.employeeId ||
            foundUnified?.id ||
            (effectiveUser as any)?.employeeId ||
            (effectiveUser as any)?.employee_id ||
            effectiveUser?.id ||
            ''
        ).trim();
        const userId = String(foundUnified?.userId || effectiveUser?.id || pbAuthUserId || '').trim();
        const email = String(foundUnified?.email || effectiveUser?.email || pbAuthUserEmail || '')
          .trim()
          .toLowerCase();

        const [typesRes, snapsRes, allocsRes, adjRes, allMergedLeaves] = await Promise.all([
          loadLeaveTypes({ forceRefresh }),
          loadLeaveYearSnapshots({ employeeId: empId || undefined, forceRefresh }),
          loadInitialLeaveAllocations({ forceRefresh }).catch(() =>
            readCachedInitialLeaveAllocations()
          ),
          loadLeaveBalanceAdjustments({ forceRefresh }).catch(() =>
            readCachedLeaveBalanceAdjustments()
          ),
          loadAllLeaveRequestsMerged(forceRefresh).catch(() => []),
        ]);

        if (typesRes?.policies) {
          setLeaveTypePolicies(typesRes.policies);
        }
        if (snapsRes?.snapshots) {
          setSnapshots(snapsRes.snapshots);
        }
        if (Array.isArray(allocsRes)) {
          setInitialLeaveAllocations(allocsRes);
        }
        if (Array.isArray(adjRes)) {
          setLeaveBalanceAdjustments(adjRes);
        }

        const localAll = readLocalPersonalLeaves();
        const idSet = new Set(
          [
            empId,
            userId,
            pbAuthUserId,
            effectiveUser?.id,
            (effectiveUser as any)?.employeeId,
            (effectiveUser as any)?.employee_id,
            foundUnified?.id,
            foundUnified?.employeeId,
            foundUnified?.userId,
          ]
            .filter(Boolean)
            .map((v) => String(v).trim().toLowerCase())
        );

        const isMyLeave = (lr: {
          employee_id?: string;
          employeeEmail?: string;
          employee_email?: string;
          requester_email?: string;
          requester_user_id?: string;
          requester_employee_id?: string;
          user_id?: string;
          requesterUserId?: string;
          requesterEmployeeId?: string;
        }) => {
          const idFields = [
            lr.employee_id,
            lr.requester_user_id,
            lr.requester_employee_id,
            lr.user_id,
            lr.requesterUserId,
            lr.requesterEmployeeId,
          ]
            .map((v) => String(v || '').trim().toLowerCase())
            .filter(Boolean);
          if (idFields.some((v) => idSet.has(v))) return true;
          const emailFields = [lr.employeeEmail, lr.employee_email, lr.requester_email]
            .map((v) => String(v || '').trim().toLowerCase())
            .filter(Boolean);
          if (email && emailFields.some((v) => v === email)) return true;
          return false;
        };

        const mappedRemote: WorkspaceLeaveItem[] = Array.isArray(allMergedLeaves)
          ? allMergedLeaves
              .map((rawRow: any) => {
                const row = normalizeLeaveRecord(rawRow);
                const display = getLeaveDisplayStatus(row);
                return { row, display };
              })
              .filter(({ row, display }) =>
                isMyLeave({
                  employee_id: row.employee_id,
                  employeeEmail: row.employeeEmail || row.employee_email,
                  employee_email: row.employee_email,
                  requester_email: row.requester_email || display.meta.requesterEmail,
                  requester_user_id: row.requester_user_id || display.meta.requesterUserId,
                  requester_employee_id:
                    row.requester_employee_id || display.meta.requesterEmployeeId,
                  user_id: row.user_id,
                })
              )
              .map(({ row, display }) => {
                const resolvedAtt = resolveLeaveAttachment(row, display.meta);
                const rawStartDate = String(row.start_date || row.from_date || '').slice(0, 10);
                const rawEndDate = String(row.end_date || row.return_date || '').slice(0, 10);
                return {
                  ...row,
                  id: String(row.id),
                  employee_id: String(row.employee_id || empId),
                  employeeName: String(row.employee_name || foundUnified?.fullName || effectiveUser?.name || ''),
                  employeeEmail: String(row.employee_email || row.employeeEmail || email),
                  branchName: String(row.branch_name || foundUnified?.branchName || effectiveUser?.branchName || ''),
                  leave_type: String(row.leave_type || 'Annual Leave'),
                  start_date: rawStartDate,
                  end_date: rawEndDate,
                  days: Number(row.days) || calculateUgandaWorkingDays(rawStartDate, rawEndDate, configuredHolidays),
                  reason: extractCleanLeaveReason(row.reason),
                  status: display.statusBucket,
                  workflowStage: display.stage,
                  stageLabel: display.stageLabel,
                  rejectionReason: display.meta.rejectionReason || undefined,
                  cancellationReason: display.meta.cancellationReason || undefined,
                  level1ApproverName: display.meta.level1ApproverName || undefined,
                  finalApproverName: display.meta.finalApproverName || undefined,
                  attachmentName: resolvedAtt?.name || undefined,
                  attachmentSize: resolvedAtt?.size ?? undefined,
                  attachmentUrl: resolvedAtt?.url || undefined,
                  created_at: String(row.created_at || row.created || new Date().toISOString()),
                  persistedInSupabase: true,
                };
              })
          : [];

        const remoteIds = new Set(mappedRemote.map((r) => r.id));
        const localUnsynced = localAll.filter(
          (l) => isMyLeave(l) && !remoteIds.has(String(l.id))
        );

        const combined = [...mappedRemote, ...localUnsynced].sort((a, b) =>
          String(b.start_date || b.created_at || '').localeCompare(
            String(a.start_date || a.created_at || '')
          )
        );
        setPersonalLeaves(combined);

        // Keep requisitions synced with PocketBase & shared module state
        const refreshIdentity: RequisitionRefreshIdentity = {
          requesterId: userId || empId || pbAuthUserId,
          requesterIds: [userId, empId, pbAuthUserId, effectiveUser?.id],
          requesterEmail: email || pbAuthUserEmail,
          requesterName: foundUnified?.fullName || effectiveUser?.name || pbAuthUserName,
        };
        if (onRefreshRequisitions) {
          void onRefreshRequisitions(refreshIdentity);
        } else {
          const remoteReqs = await fetchRequisitionsFromPocketBase(refreshIdentity).catch(() => null);
          if (remoteReqs !== null) {
            setFallbackRequisitions(remoteReqs);
          } else {
            setFallbackRequisitions(loadLocalRequisitions());
          }
        }
      } catch {
        // Keep cached/local state on transient failure
      }
    },
    [effectiveUser, configuredHolidays, onRefreshRequisitions, pbAuthUserId, pbAuthUserEmail, pbAuthUserName]
  );

  useEffect(() => {
    void hydratePersonalData(false);

    const onRefresh = () => {
      setLeaveTypePolicies(readCachedLeaveTypes());
      setInitialLeaveAllocations(readCachedInitialLeaveAllocations());
      setLeaveBalanceAdjustments(readCachedLeaveBalanceAdjustments());
      void hydratePersonalData(true);
    };
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        onRefresh();
      }
    };
    const onRequisitionsUpdated = () => {
      if (!Array.isArray(controlledRequisitions)) {
        setFallbackRequisitions(loadLocalRequisitions());
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener(LEAVE_TYPES_UPDATED_EVENT, onRefresh);
      window.addEventListener(LEAVE_SNAPSHOTS_UPDATED_EVENT, onRefresh);
      window.addEventListener(LEAVE_ADJUSTMENTS_UPDATED_EVENT, onRefresh);
      window.addEventListener(STAFF_EMPLOYEES_UPDATED_EVENT, onRefresh);
      window.addEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, onRefresh);
      window.addEventListener(LEAVE_STATUS_CHANGED_EVENT, onRefresh);
      window.addEventListener('focus', onRefresh);
      window.addEventListener(CASH_REQUISITIONS_UPDATED_EVENT, onRequisitionsUpdated);
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', onVisibilityChange);
      }
      return () => {
        window.removeEventListener(LEAVE_TYPES_UPDATED_EVENT, onRefresh);
        window.removeEventListener(LEAVE_SNAPSHOTS_UPDATED_EVENT, onRefresh);
        window.removeEventListener(LEAVE_ADJUSTMENTS_UPDATED_EVENT, onRefresh);
        window.removeEventListener(STAFF_EMPLOYEES_UPDATED_EVENT, onRefresh);
        window.removeEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, onRefresh);
        window.removeEventListener(LEAVE_STATUS_CHANGED_EVENT, onRefresh);
        window.removeEventListener('focus', onRefresh);
        window.removeEventListener(CASH_REQUISITIONS_UPDATED_EVENT, onRequisitionsUpdated);
        if (typeof document !== 'undefined') {
          document.removeEventListener('visibilitychange', onVisibilityChange);
        }
      };
    }
    return undefined;
  }, [hydratePersonalData, controlledRequisitions]);

  // Compute live current-year leave balance metrics for the resolved staff profile
  const currentYearBalanceSummary = useMemo(
    () =>
      buildLeaveBalanceReport({
        year: currentEatYear,
        employees: [
          {
            id: resolvedEmployeeId || resolvedUserId || resolvedEmail || 'me',
            user_id: resolvedUserId || undefined,
            full_name: resolvedName,
            email: resolvedEmail,
            department: matchedUnified?.department || resolvedBranchName,
            job_title:
              matchedUnified?.jobTitle ||
              resolveRoleDisplayTitle(
                effectiveUser?.role,
                effectiveUser?.roleTitle,
                effectiveUser?.roleId
              ),
          },
        ],
        leaveRequests: personalLeaves,
        leaveTypes: leaveTypePolicies,
        snapshots,
        initialAllocations: initialLeaveAllocations,
        adjustments: leaveBalanceAdjustments,
        configuredHolidays,
      }),
    [
      currentEatYear,
      resolvedEmployeeId,
      resolvedUserId,
      resolvedEmail,
      resolvedName,
      matchedUnified?.department,
      matchedUnified?.jobTitle,
      resolvedBranchName,
      effectiveUser?.role,
      effectiveUser?.roleTitle,
      effectiveUser?.roleId,
      personalLeaves,
      leaveTypePolicies,
      snapshots,
      initialLeaveAllocations,
      leaveBalanceAdjustments,
      configuredHolidays,
    ]
  );

  const staffProfile: WorkspaceStaffProfile = useMemo(() => {
    const annualRow =
      currentYearBalanceSummary.rows.find((r) => r.leaveTypeCode === 'annual') ||
      currentYearBalanceSummary.rows[0];
    const otherLeaveDays = currentYearBalanceSummary.rows
      .filter((r) => r.leaveTypeCode !== 'annual')
      .reduce((sum, r) => sum + r.approvedDays, 0);

    const annualPolicy =
      leaveTypePolicies.find((t) => t.code === 'annual' && t.isActive) ||
      leaveTypePolicies.find((t) => t.code === 'annual');
    const annualEntitlement = annualRow?.totalEntitlement ?? (annualPolicy?.permittedDays ?? 21);
    const usedLeaveDays = annualRow?.approvedDays ?? 0;
    const pendingLeaveDays = annualRow?.pendingDays ?? 0;
    const leaveRemaining = annualRow?.remainingDays ?? Math.max(0, annualEntitlement - usedLeaveDays);
    const leaveRemainingPercent =
      annualEntitlement > 0
        ? Math.min(100, Math.max(0, Math.round((leaveRemaining / annualEntitlement) * 100)))
        : 0;

    const dob =
      matchedUnified?.dateOfBirth ||
      (matchedUserRecord as any)?.dateOfBirth ||
      (matchedUserRecord as any)?.date_of_birth ||
      null;
    const dobParts = extractBirthDateParts(dob);
    const birthdayLabel = formatBirthdayCardDate(dobParts, 'long') || undefined;

    const roleTitle =
      matchedUnified?.roleTitle ||
      matchedUnified?.jobTitle ||
      resolveRoleDisplayTitle(
        effectiveUser?.role,
        effectiveUser?.roleTitle,
        effectiveUser?.roleId
      );

    const aliases = Array.from(
      new Set(
        [
          matchedUnified?.fullName,
          matchedUserRecord?.name,
          (matchedUserRecord as any)?.full_name,
          effectiveUser?.name,
          (effectiveUser as any)?.full_name,
          currentUser?.name,
          pbAuthUserName,
        ]
          .map((v) => String(v || '').trim())
          .filter((v) => Boolean(v) && v !== resolvedName)
      )
    );

    const todayIso = getCurrentEatIsoDate();
    const hasActiveApprovedLeave = personalLeaves.some((lr) => {
      if (!isLeaveFullyApproved(lr)) return false;
      const startIso = normalizeLeaveCalendarDate(lr.start_date);
      const endIso = normalizeLeaveCalendarDate(lr.end_date) || startIso;
      return Boolean(startIso && endIso && startIso <= todayIso && endIso >= todayIso);
    });
    const unifiedStatusNorm = String(matchedUnified?.status || '').trim().toLowerCase();

    return {
      id: resolvedEmployeeId || resolvedUserId || resolvedEmail || 'me',
      employeeId: resolvedEmployeeId || undefined,
      userId: resolvedUserId || undefined,
      name: resolvedName,
      aliases,
      email: resolvedEmail,
      phone: matchedUnified?.phone || (matchedUserRecord as any)?.phone || undefined,
      roleTitle,
      role: String(matchedUnified?.role || effectiveUser?.role || 'staff'),
      branchId: matchedUnified?.branchId || effectiveUser?.branchId,
      branchName: resolvedBranchName,
      department: matchedUnified?.department || undefined,
      avatarUrl: matchedUnified?.avatarUrl || (matchedUserRecord as any)?.avatarUrl || undefined,
      isActive: matchedUnified ? !matchedUnified.isSuspended && matchedUnified.status !== 'inactive' : true,
      statusLabel:
        hasActiveApprovedLeave ||
        unifiedStatusNorm === 'on_leave' ||
        unifiedStatusNorm === 'on leave'
          ? 'On Leave'
          : 'Active Staff',
      isCurrentUser: true,
      annualEntitlement,
      usedLeaveDays,
      pendingLeaveDays,
      otherLeaveDays,
      leaveRemaining,
      leaveRemainingPercent,
      dateOfBirth: dob,
      birthdayEligible: Boolean(dobParts),
      birthdayLabel,
      joinedAt: matchedUnified?.createdAt || null,
      isUuid: isValidPocketBaseId(resolvedEmployeeId),
    };
  }, [
    currentYearBalanceSummary.rows,
    matchedUnified,
    matchedUserRecord,
    effectiveUser,
    currentUser?.name,
    resolvedEmployeeId,
    resolvedUserId,
    resolvedEmail,
    resolvedName,
    resolvedBranchName,
    personalLeaves,
  ]);

  const handleCycleTaskStatus = useCallback((taskId: string) => {
    setTasks((prev) => {
      const updated = prev.map((t) =>
        t.id === taskId ? { ...t, status: getNextTaskStatus(t.status) } : t
      );
      if (typeof window !== 'undefined') {
        try {
          window.localStorage.setItem(TASKS_STORAGE_KEY, JSON.stringify(updated));
        } catch {
          // ignore quota errors
        }
      }
      return updated;
    });
  }, []);

  const handleOpenLeaveModal = useCallback(
    (_staffId?: string, preferredLeaveType?: string) => {
      setInitialModalLeaveType(preferredLeaveType || '');
      setIsLeaveModalOpen(true);
      void loadUnifiedDirectory({ fallbackUsers: availableUsers }).then((list) => {
        if (Array.isArray(list) && list.length > 0) {
          setUnifiedStaffDirectory(list);
        }
      });
    },
    [availableUsers]
  );

  const handleSubmitPersonalLeave = async (payload: ProgressiveLeaveSubmitPayload) => {
    const activeRestriction = checkActiveLeaveRequestRestriction({
      requester: {
        id: resolvedEmployeeId || resolvedUserId || resolvedEmail || 'me',
        userId: resolvedUserId || null,
        employeeId: resolvedEmployeeId || null,
        email: resolvedEmail,
        name: resolvedName,
      },
      leaveRequests: personalLeaves,
      isSelf: true,
    });
    if (activeRestriction.blocked) {
      const msg =
        activeRestriction.message ||
        'You cannot submit a new leave request while you already have an active pending or approved leave period.';
      showCleanMessage(msg, 'warning');
      throw new Error(msg);
    }

    setSubmittingLeave(true);
    try {
      const initialLeavePayload = buildInitialLeaveSubmissionPayload({
        cleanReason: payload.reason || null,
        requester: {
          id: resolvedEmployeeId,
          userId: resolvedUserId,
          employeeId: resolvedEmployeeId,
          email: resolvedEmail,
          name: resolvedName,
        },
        level1Approver: payload.approver,
        workingDays: payload.workingDays,
      });

      const res = await submitLeaveRequest({
        employee_id: resolvedEmployeeId || resolvedUserId,
        employee_name: resolvedName,
        employee_email: resolvedEmail,
        department: matchedUnified?.department || resolvedBranchName,
        job_title: staffProfile.roleTitle,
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

      if (!res.success && !res.data && !(res.error && res.error.includes('not yet created'))) {
        const msg = res.error || 'Could not submit leave request.';
        showCleanMessage(msg, 'warning');
        throw new Error(msg);
      }

      const createdRecordId = res.data?.id || `lv-${Date.now()}`;
      const newRecord: WorkspaceLeaveItem = {
        id: createdRecordId,
        employee_id: res.data?.employee_id || resolvedEmployeeId || resolvedUserId,
        employeeName: resolvedName,
        employeeEmail: resolvedEmail,
        branchName: resolvedBranchName,
        leave_type: payload.leaveType,
        start_date: payload.startDate,
        end_date: payload.endDate,
        days: payload.workingDays,
        reason: payload.reason,
        status: 'Pending',
        workflowStage: 'pending_level1',
        stageLabel: `Pending approval from ${payload.approver.label}.`,
        level1ApproverName: payload.approver.label,
        attachmentName: res.attachmentMeta?.name || undefined,
        attachmentSize: res.attachmentMeta?.size ?? undefined,
        attachmentUrl: res.attachmentMeta?.url || undefined,
        created_at: new Date().toISOString(),
        persistedInSupabase: res.persistedInSupabase,
      };

      await submitLeaveWorkflowSubmission({
        requestRecord: { ...res.data, ...newRecord },
        requester: {
          id: resolvedEmployeeId,
          userId: resolvedUserId,
          employeeId: resolvedEmployeeId,
          email: resolvedEmail,
          name: resolvedName,
        },
        level1Approver: payload.approver,
        workingDays: payload.workingDays,
        attachment: res.attachmentMeta || undefined,
      });

      setPersonalLeaves((prev) => [newRecord, ...prev.filter((item) => item.id !== newRecord.id)]);

      if (!res.persistedInSupabase && typeof window !== 'undefined') {
        try {
          const existingLocal = readLocalPersonalLeaves();
          window.localStorage.setItem(
            LOCAL_LEAVES_STORAGE_KEY,
            JSON.stringify([newRecord, ...existingLocal])
          );
        } catch {
          // ignore storage quota errors
        }
      }

      setIsLeaveModalOpen(false);
      showCleanMessage(
        `Leave request submitted (${payload.leaveType} · ${payload.workingDays} working day${payload.workingDays === 1 ? '' : 's'}).`,
        'success'
      );
      void hydratePersonalData(true);
    } catch (err: any) {
      const msg = err?.message || 'Unable to submit leave request. Please try again.';
      showCleanMessage(msg, 'error');
      throw err instanceof Error ? err : new Error(msg);
    } finally {
      setSubmittingLeave(false);
    }
  };

  const handleWithdrawPersonalRequisition = useCallback(
    async (req: CashRequisitionItem, reason: string) => {
      const currentStatus = normalizeRequisitionStatus(req.status || req.stage);
      if (currentStatus !== 'Pending Approval') {
        showCleanMessage(
          currentStatus === 'Approved'
            ? 'Approved requisitions cannot be withdrawn, edited, or deleted. Only pending requests can be withdrawn.'
            : 'Only pending requisitions can be withdrawn.',
          'warning'
        );
        return null;
      }
      if (onWithdrawRequisition) {
        return onWithdrawRequisition(req, reason);
      }
      const pbRes = await updateRequisitionStatusInPocketBase(
        req,
        'Canceled',
        reason || 'Withdrawn by requester.',
        resolvedName,
        staffProfile.roleTitle
      );
      if (!pbRes.ok || !pbRes.requisition) {
        showCleanMessage(
          pbRes.error || `Unable to withdraw ${req.referenceCode}.`,
          'warning'
        );
        return null;
      }
      setFallbackRequisitions((prev) => {
        const next = prev.map((item) => (item.id === req.id ? pbRes.requisition! : item));
        saveLocalRequisitions(next);
        return next;
      });
      showCleanMessage(`${req.referenceCode} withdrawn.`, 'warning');
      return pbRes.requisition;
    },
    [onWithdrawRequisition, resolvedName, staffProfile.roleTitle]
  );

  const handleCreatePersonalRequisition = useCallback(
    async (input: CreateCashRequisitionInput): Promise<CashRequisitionItem | null> => {
      if (onCreateRequisition) {
        return await onCreateRequisition(input);
      }
      const enrichedInput: CreateCashRequisitionInput = {
        ...input,
        branchId: input.branchId || staffProfile.branchId || undefined,
        branchName: input.branchName || input.branch || resolvedBranchName,
        requesterId: input.requesterId || resolvedUserId || resolvedEmployeeId || undefined,
        requesterEmail: input.requesterEmail || resolvedEmail || undefined,
      };
      const pbRes = await createRequisitionInPocketBase(enrichedInput, activeRequisitions);
      if (!pbRes.ok || !pbRes.requisition) {
        showCleanMessage(
          pbRes.error || 'Failed to submit requisition to PocketBase.',
          'warning'
        );
        return null;
      }
      const created = pbRes.requisition;
      setFallbackRequisitions((prev) => {
        const next = [created, ...prev.filter((item) => item.id !== created.id)];
        saveLocalRequisitions(next);
        return next;
      });
      showCleanMessage(
        `MK eRequisition ${created.referenceCode} submitted (${formatRequisitionMoney(
          created.totalAmount,
          'UGX'
        )}).`,
        'success'
      );
      return created;
    },
    [
      onCreateRequisition,
      staffProfile.branchId,
      resolvedBranchName,
      resolvedUserId,
      resolvedEmployeeId,
      resolvedEmail,
      activeRequisitions,
    ]
  );

  const handleDecideFirmRequisition = useCallback(
    async (req: CashRequisitionItem, action: ApprovalActionType, reason: string) => {
      const currentStatus = normalizeRequisitionStatus(req.status || req.stage);
      if (currentStatus !== 'Pending Approval') {
        showCleanMessage(
          currentStatus === 'Approved'
            ? 'Approved requisitions cannot be withdrawn, edited, or deleted. Only pending requests can be withdrawn.'
            : 'Only pending requisitions can be updated.',
          'warning'
        );
        return null;
      }
      if (onDecideRequisition) {
        return await onDecideRequisition(req, action, reason);
      }
      const cleanReason = reason.trim();
      const normalizedAction: 'Approved' | 'Declined' | 'Canceled' =
        action === 'Approved' ? 'Approved' : action === 'Canceled' ? 'Canceled' : 'Declined';
      if (normalizedAction === 'Declined' && !cleanReason) {
        showCleanMessage('Decline reason is required.', 'warning');
        return null;
      }
      const pbRes = await updateRequisitionStatusInPocketBase(
        req,
        normalizedAction,
        cleanReason,
        resolvedName,
        staffProfile.roleTitle
      );
      if (!pbRes.ok || !pbRes.requisition) {
        showCleanMessage(
          pbRes.error || `Unable to update ${req.referenceCode}.`,
          'warning'
        );
        return null;
      }
      setFallbackRequisitions((prev) => {
        const next = prev.map((item) => (item.id === req.id ? pbRes.requisition! : item));
        saveLocalRequisitions(next);
        return next;
      });
      showCleanMessage(`${req.referenceCode} marked as ${normalizedAction}.`, 'success');
      return pbRes.requisition;
    },
    [onDecideRequisition, resolvedName, staffProfile.roleTitle]
  );

  const handleManualRequisitionRefresh = useCallback(() => {
    return hydratePersonalData(true);
  }, [hydratePersonalData]);

  return (
    <>
      <StaffMemberWorkspace
        mode="personal"
        staff={staffProfile}
        onBack={() => setActiveTab('dashboard')}
        tasks={tasks}
        onCycleTaskStatus={handleCycleTaskStatus}
        leaveRequests={personalLeaves}
        approvals={approvals}
        requisitions={activeRequisitions}
        onRefreshRequisitions={handleManualRequisitionRefresh}
        onWithdrawRequisition={handleWithdrawPersonalRequisition}
        onCreateRequisition={handleCreatePersonalRequisition}
        onDecideRequisition={handleDecideFirmRequisition}
        onApplyLeave={handleOpenLeaveModal}
      />

      <ProgressiveLeaveRequestModal
        isOpen={isLeaveModalOpen}
        title="Request Personal Leave"
        subtitle="Verify your leave balance and submit your leave request"
        submitLabel="Submit Request"
        onClose={() => setIsLeaveModalOpen(false)}
        onSubmit={handleSubmitPersonalLeave}
        fixedRequester={{
          id: resolvedEmployeeId || resolvedUserId || resolvedEmail || 'me',
          userId: resolvedUserId || null,
          employeeId: resolvedEmployeeId || null,
          email: resolvedEmail,
          name: resolvedName,
          department: matchedUnified?.department || resolvedBranchName,
          jobTitle: staffProfile.roleTitle,
        }}
        initialLeaveType={initialModalLeaveType}
        leaveTypes={activeLeaveTypes.length > 0 ? leaveTypePolicies : []}
        leaveRequests={personalLeaves}
        snapshots={snapshots}
        configuredHolidays={configuredHolidays}
        unifiedStaffDirectory={unifiedStaffDirectory}
        requireReason={true}
        submitting={submittingLeave}
      />
    </>
  );
};
