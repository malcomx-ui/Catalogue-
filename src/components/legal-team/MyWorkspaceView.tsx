import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { getEffectiveUser } from '../../lib/supabase';
import {
  escapePbFilterValue,
  isCollectionKnownMissing,
  isValidPocketBaseId,
  safePbGetFullList,
} from '../../lib/pocketbase';
import {
  submitLeaveRequest,
  type EmployeeAllowanceRecord,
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
  LEAVE_SNAPSHOTS_UPDATED_EVENT,
  LEAVE_TYPES_UPDATED_EVENT,
  buildLeaveBalanceReport,
  checkLeaveBalanceWarning,
  getCurrentEatIsoDate,
  getCurrentEatYear,
  loadLeaveTypes,
  loadLeaveYearSnapshots,
  matchLeaveTypePolicy,
  readCachedLeaveTypes,
  readCachedLeaveYearSnapshots,
  splitLeaveWorkingDaysByYear,
  type LeaveTypePolicy,
  type LeaveYearSnapshotRecord,
} from '../../utils/leavePolicy';
import { showCleanMessage } from '../../utils/notification';
import {
  CASH_REQUISITIONS_UPDATED_EVENT,
  fetchCashRequisitionsFromSupabase,
  loadLocalRequisitions,
  type CashRequisitionItem,
} from '../../lib/cashRequisitionStore';
import type { ApprovalWorkflowItem } from '../ErpWorkspaceViews';
import {
  StaffMemberWorkspace,
  type WorkspaceLeaveItem,
  type WorkspaceStaffProfile,
  type WorkspaceTaskItem,
} from './StaffMemberWorkspace';
import {
  getEligibleLevel1Approvers,
  getLeaveDisplayStatus,
  LEAVE_WORKFLOW_UPDATED_EVENT,
  submitLeaveWorkflowSubmission,
} from '../../lib/leaveWorkflow';
import { AlertTriangle, CalendarDays, Loader2, X } from 'lucide-react';

const TASKS_STORAGE_KEY = 'mk_staff_dashboard_tasks_v1';
const LOCAL_LEAVES_STORAGE_KEY = 'mk_staff_leave_requests_v1';
const LEGACY_DEMO_TASK_IDS = new Set(['tsk-1', 'tsk-2', 'tsk-3', 'tsk-4', 'tsk-5']);

export interface MyWorkspaceViewProps {
  approvals?: ApprovalWorkflowItem[];
  requisitions?: CashRequisitionItem[];
  onRefreshRequisitions?: () => Promise<void> | void;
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
  const [employeeAllowances, setEmployeeAllowances] = useState<EmployeeAllowanceRecord[]>([]);
  const [leaveTypePolicies, setLeaveTypePolicies] = useState<LeaveTypePolicy[]>(() =>
    readCachedLeaveTypes()
  );
  const [snapshots, setSnapshots] = useState<LeaveYearSnapshotRecord[]>(() =>
    readCachedLeaveYearSnapshots()
  );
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
  const [leaveType, setLeaveType] = useState<string>('Annual Leave');
  const [leaveStart, setLeaveStart] = useState<string>(() => getCurrentEatIsoDate());
  const [leaveEnd, setLeaveEnd] = useState<string>(() => getCurrentEatIsoDate());
  const [leaveReason, setLeaveReason] = useState<string>('');
  const [selectedApproverId, setSelectedApproverId] = useState<string>('');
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

  const resolvedUserId = useMemo(
    () => String(matchedUnified?.userId || effectiveUser?.id || '').trim(),
    [matchedUnified?.userId, effectiveUser?.id]
  );

  const resolvedEmail = useMemo(
    () => String(matchedUnified?.email || matchedUserRecord?.email || effectiveUser?.email || '').trim(),
    [matchedUnified?.email, matchedUserRecord?.email, effectiveUser?.email]
  );

  const resolvedName = useMemo(
    () =>
      String(
        matchedUnified?.fullName ||
          matchedUserRecord?.name ||
          effectiveUser?.name ||
          'Staff Member'
      ).trim(),
    [matchedUnified?.fullName, matchedUserRecord?.name, effectiveUser?.name]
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

  // Hydrate unified staff profile, personal leave requests, allowances, leave types & snapshots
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
        const userId = String(foundUnified?.userId || effectiveUser?.id || '').trim();
        const email = String(foundUnified?.email || effectiveUser?.email || '').trim().toLowerCase();

        const idCandidates = Array.from(
          new Set([empId, userId].filter((id) => id && isValidPocketBaseId(id)))
        );

        const leaveFilter =
          idCandidates.length > 0
            ? idCandidates
                .map((id) => `employee_id="${escapePbFilterValue(id)}"`)
                .join(' || ')
            : undefined;

        const allowanceFilter =
          idCandidates.length > 0
            ? idCandidates
                .map((id) => `employee_id="${escapePbFilterValue(id)}"`)
                .join(' || ')
            : undefined;

        const [typesRes, snapsRes, pbLeavesRes, pbAllowancesRes] = await Promise.all([
          loadLeaveTypes({ forceRefresh }),
          loadLeaveYearSnapshots({ employeeId: empId || undefined, forceRefresh }),
          !isCollectionKnownMissing('leave_requests')
            ? safePbGetFullList<any>('leave_requests', {
                filter: leaveFilter,
                sort: '-created',
                pageSize: 200,
                cacheTtlMs: forceRefresh ? 0 : 30000,
              })
            : Promise.resolve({ data: null, error: null, missingCollection: true }),
          !isCollectionKnownMissing('employee_allowances')
            ? safePbGetFullList<EmployeeAllowanceRecord>('employee_allowances', {
                filter: allowanceFilter,
                pageSize: 100,
                cacheTtlMs: forceRefresh ? 0 : 60000,
              })
            : Promise.resolve({ data: null, error: null, missingCollection: true }),
        ]);

        if (typesRes?.policies?.length) {
          setLeaveTypePolicies(typesRes.policies);
        }
        if (snapsRes?.snapshots) {
          setSnapshots(snapsRes.snapshots);
        }
        if (Array.isArray(pbAllowancesRes?.data)) {
          setEmployeeAllowances(pbAllowancesRes.data);
        }

        const localAll = readLocalPersonalLeaves();
        const idSet = new Set([empId, userId].filter(Boolean).map((v) => v.toLowerCase()));

        const isMyLeave = (lr: { employee_id?: string; employeeEmail?: string; employeeName?: string }) => {
          const lrEmp = String(lr.employee_id || '').trim().toLowerCase();
          const lrEmail = String(lr.employeeEmail || '').trim().toLowerCase();
          if (lrEmp && idSet.has(lrEmp)) return true;
          if (email && lrEmail && lrEmail === email) return true;
          return false;
        };

        const mappedRemote: WorkspaceLeaveItem[] = Array.isArray(pbLeavesRes?.data)
          ? pbLeavesRes.data
              .filter((row: any) => {
                if (leaveFilter) return true;
                return isMyLeave({
                  employee_id: row.employee_id,
                  employeeEmail: row.employee_email,
                });
              })
              .map((row: any) => {
                const display = getLeaveDisplayStatus(row);
                return {
                  id: String(row.id),
                  employee_id: String(row.employee_id || empId),
                  employeeName: String(row.employee_name || foundUnified?.fullName || effectiveUser?.name || ''),
                  employeeEmail: String(row.employee_email || email),
                  branchName: String(row.branch_name || foundUnified?.branchName || effectiveUser?.branchName || ''),
                  leave_type: String(row.leave_type || 'Annual Leave'),
                  start_date: String(row.start_date || '').slice(0, 10),
                  end_date: String(row.end_date || '').slice(0, 10),
                  days: Number(row.days) || calculateUgandaWorkingDays(String(row.start_date || ''), String(row.end_date || ''), configuredHolidays),
                  reason: String(row.reason || ''),
                  status: display.statusBucket,
                  workflowStage: display.stage,
                  stageLabel: display.stageLabel,
                  rejectionReason: display.meta.rejectionReason || undefined,
                  level1ApproverName: display.meta.level1ApproverName || undefined,
                  finalApproverName: display.meta.finalApproverName || undefined,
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
        if (onRefreshRequisitions) {
          void onRefreshRequisitions();
        } else {
          const remoteReqs = await fetchCashRequisitionsFromSupabase().catch(() => null);
          if (remoteReqs && remoteReqs.length > 0) {
            setFallbackRequisitions((prev) => {
              const seenIds = new Set(remoteReqs.map((r) => r.id));
              const seenRefs = new Set(remoteReqs.map((r) => r.referenceCode));
              const localOnly = prev.filter(
                (p) => !seenIds.has(p.id) && !seenRefs.has(p.referenceCode)
              );
              return [...remoteReqs, ...localOnly];
            });
          } else {
            setFallbackRequisitions(loadLocalRequisitions());
          }
        }
      } catch {
        // Keep cached/local state on transient failure
      }
    },
    [effectiveUser, configuredHolidays, onRefreshRequisitions]
  );

  useEffect(() => {
    void hydratePersonalData(false);

    const onRefresh = () => void hydratePersonalData(true);
    const onRequisitionsUpdated = () => {
      if (!Array.isArray(controlledRequisitions)) {
        setFallbackRequisitions(loadLocalRequisitions());
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener(LEAVE_TYPES_UPDATED_EVENT, onRefresh);
      window.addEventListener(LEAVE_SNAPSHOTS_UPDATED_EVENT, onRefresh);
      window.addEventListener(STAFF_EMPLOYEES_UPDATED_EVENT, onRefresh);
      window.addEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, onRefresh);
      window.addEventListener(CASH_REQUISITIONS_UPDATED_EVENT, onRequisitionsUpdated);
      return () => {
        window.removeEventListener(LEAVE_TYPES_UPDATED_EVENT, onRefresh);
        window.removeEventListener(LEAVE_SNAPSHOTS_UPDATED_EVENT, onRefresh);
        window.removeEventListener(STAFF_EMPLOYEES_UPDATED_EVENT, onRefresh);
        window.removeEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, onRefresh);
        window.removeEventListener(CASH_REQUISITIONS_UPDATED_EVENT, onRequisitionsUpdated);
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
        employeeAllowances,
        snapshots,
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
      employeeAllowances,
      snapshots,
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

    const annualAllowance = annualRow?.totalEntitlement ?? 21;
    const usedLeaveDays = annualRow?.approvedDays ?? 0;
    const pendingLeaveDays = annualRow?.pendingDays ?? 0;
    const leaveRemaining = annualRow?.remainingDays ?? Math.max(0, annualAllowance - usedLeaveDays);
    const leaveRemainingPercent =
      annualAllowance > 0
        ? Math.min(100, Math.max(0, Math.round((leaveRemaining / annualAllowance) * 100)))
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
        ]
          .map((v) => String(v || '').trim())
          .filter((v) => Boolean(v) && v !== resolvedName)
      )
    );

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
      statusLabel: matchedUnified?.status === 'on_leave' ? 'On Leave' : 'Active Staff',
      isCurrentUser: true,
      annualAllowance,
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
      const fallbackType = activeLeaveTypes[0]?.name || 'Annual Leave';
      setLeaveType(preferredLeaveType || fallbackType);
      const todayIso = getCurrentEatIsoDate();
      setLeaveStart(todayIso);
      setLeaveEnd(todayIso);
      setLeaveReason('');
      setIsLeaveModalOpen(true);
    },
    [activeLeaveTypes]
  );

  // Live Uganda working days & balance overflow warning check inside Request Leave modal
  const requestedWorkingDays = useMemo(
    () => calculateUgandaWorkingDays(leaveStart, leaveEnd, configuredHolidays),
    [leaveStart, leaveEnd, configuredHolidays]
  );

  const requestedSplitByYear = useMemo(
    () => splitLeaveWorkingDaysByYear(leaveStart, leaveEnd, configuredHolidays),
    [leaveStart, leaveEnd, configuredHolidays]
  );

  const leaveBalanceCheck = useMemo(
    () =>
      checkLeaveBalanceWarning({
        employeeId: resolvedEmployeeId,
        employeeUserId: resolvedUserId,
        employeeEmail: resolvedEmail,
        leaveTypeName: leaveType,
        startDate: leaveStart,
        endDate: leaveEnd,
        leaveRequests: personalLeaves,
        leaveTypes: leaveTypePolicies,
        employeeAllowances,
        snapshots,
        configuredHolidays,
      }),
    [
      resolvedEmployeeId,
      resolvedUserId,
      resolvedEmail,
      leaveType,
      leaveStart,
      leaveEnd,
      personalLeaves,
      leaveTypePolicies,
      employeeAllowances,
      snapshots,
      configuredHolidays,
    ]
  );

  const selectedLeavePolicy = useMemo(
    () => matchLeaveTypePolicy(leaveType, leaveTypePolicies),
    [leaveType, leaveTypePolicies]
  );

  const selectedLeaveBalanceRow = useMemo(() => {
    if (!selectedLeavePolicy) return null;
    return (
      currentYearBalanceSummary.rows.find(
        (row) => row.leaveTypeCode === selectedLeavePolicy.code
      ) || null
    );
  }, [currentYearBalanceSummary.rows, selectedLeavePolicy]);

  const eligibleApprovers = useMemo(
    () =>
      getEligibleLevel1Approvers(unifiedStaffDirectory, {
        id: resolvedEmployeeId,
        userId: resolvedUserId,
        employeeId: resolvedEmployeeId,
        email: resolvedEmail,
        name: resolvedName,
      }),
    [unifiedStaffDirectory, resolvedEmployeeId, resolvedUserId, resolvedEmail, resolvedName]
  );

  const handleSubmitPersonalLeave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!leaveStart || !leaveEnd) {
      showCleanMessage('Select both start and end dates.', 'warning');
      return;
    }
    if (leaveEnd < leaveStart) {
      showCleanMessage('End date cannot be earlier than start date.', 'warning');
      return;
    }
    if (requestedWorkingDays <= 0) {
      showCleanMessage(
        'Selected dates fall only on weekends or Uganda public holidays (0 working days).',
        'warning'
      );
      return;
    }
    const chosenApprover = eligibleApprovers.find((opt) => opt.id === selectedApproverId);
    if (!chosenApprover) {
      showCleanMessage('Please select an approver for your leave request.', 'warning');
      return;
    }
    if (leaveBalanceCheck.isHardBlocked) {
      showCleanMessage(
        leaveBalanceCheck.message || 'Requested days exceed your remaining balance for this leave type.',
        'warning'
      );
      return;
    }

    setSubmittingLeave(true);
    try {
      const res = await submitLeaveRequest({
        employee_id: resolvedEmployeeId || resolvedUserId,
        employee_name: resolvedName,
        employee_email: resolvedEmail,
        department: matchedUnified?.department || resolvedBranchName,
        job_title: staffProfile.roleTitle,
        leave_type: leaveType,
        start_date: leaveStart,
        end_date: leaveEnd,
        reason: leaveReason.trim() || undefined,
        status: 'Pending',
      });

      if (!res.success) {
        showCleanMessage(res.error || 'Could not submit leave request.', 'warning');
        return;
      }

      const createdRecordId = res.data?.id || `lv-${Date.now()}`;
      const newRecord: WorkspaceLeaveItem = {
        id: createdRecordId,
        employee_id: res.data?.employee_id || resolvedEmployeeId || resolvedUserId,
        employeeName: resolvedName,
        employeeEmail: resolvedEmail,
        branchName: resolvedBranchName,
        leave_type: leaveType,
        start_date: leaveStart,
        end_date: leaveEnd,
        days: requestedWorkingDays,
        reason: leaveReason.trim(),
        status: 'Pending',
        workflowStage: 'pending_level1',
        stageLabel: `Awaiting Review (${chosenApprover.label})`,
        level1ApproverName: chosenApprover.label,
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
        level1Approver: chosenApprover,
        workingDays: requestedWorkingDays,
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
      setLeaveReason('');
      setSelectedApproverId('');
      showCleanMessage(
        `Leave request submitted (${leaveType} · ${requestedWorkingDays} working day${requestedWorkingDays === 1 ? '' : 's'}).`,
        'success'
      );
      void hydratePersonalData(true);
    } finally {
      setSubmittingLeave(false);
    }
  };

  const splitYearEntries = Object.entries(requestedSplitByYear);

  return (
    <>
      <StaffMemberWorkspace
        mode="personal"
        staff={staffProfile}
        onBack={() => setActiveTab('dashboard')}
        tasks={tasks}
        onCycleTaskStatus={handleCycleTaskStatus}
        leaveRequests={personalLeaves}
        employeeAllowances={employeeAllowances}
        approvals={approvals}
        requisitions={activeRequisitions}
        onApplyLeave={handleOpenLeaveModal}
      />

      {/* Self-Service Personal Request Leave Modal */}
      {isLeaveModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-2xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl shadow-xl max-w-md w-full overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E5E8EC] dark:border-[#2E3742] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CalendarDays className="w-4 h-4 text-[#0070F2] dark:text-[#4DB1FF]" />
                <h3 className="text-sm font-bold text-[#1D2D3E] dark:text-[#EAECEE]">
                  Request Personal Leave
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsLeaveModalOpen(false)}
                className="p-1 rounded-md text-[#556B82] hover:text-[#1D2D3E] dark:hover:text-white cursor-pointer"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitPersonalLeave} className="p-5 space-y-4 text-xs">
              <div>
                <label className="block font-semibold text-[#1D2D3E] dark:text-slate-200 mb-1.5">
                  Leave Type
                </label>
                <select
                  value={leaveType}
                  onChange={(e) => setLeaveType(e.target.value)}
                  className="w-full h-10 px-3 rounded-md bg-white dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#374350] text-[#1D2D3E] dark:text-[#EAECEE]"
                >
                  {activeLeaveTypes.map((lt) => {
                    const row = currentYearBalanceSummary.rows.find(
                      (r) => r.leaveTypeCode === lt.code
                    );
                    const remLabel =
                      row !== undefined ? `${row.remainingDays}d left / ${row.totalEntitlement}d` : `${lt.permittedDays}d/yr`;
                    return (
                      <option key={lt.id} value={lt.name}>
                        {lt.name} ({remLabel}{lt.isPaid ? '' : ' · Unpaid'})
                      </option>
                    );
                  })}
                </select>
              </div>

              {/* Selected Leave Type Remaining Balance (Active EAT Year) */}
              {(() => {
                const totalEntitlement =
                  selectedLeaveBalanceRow?.totalEntitlement ?? selectedLeavePolicy?.permittedDays ?? 0;
                const carryOverDays = selectedLeaveBalanceRow?.carryOverDays ?? 0;
                const approvedDays = selectedLeaveBalanceRow?.approvedDays ?? 0;
                const pendingDays = selectedLeaveBalanceRow?.pendingDays ?? 0;
                const remainingDays = selectedLeaveBalanceRow?.remainingDays ?? totalEntitlement;
                const isPaid = selectedLeaveBalanceRow?.isPaid ?? selectedLeavePolicy?.isPaid ?? true;
                const ruleHint = selectedLeavePolicy?.allowCarryOver
                  ? selectedLeavePolicy.maxCarryOverDays > 0
                    ? `Carry-over up to ${selectedLeavePolicy.maxCarryOverDays}d`
                    : 'Carry-over allowed'
                  : selectedLeavePolicy?.resetOnDec31 ?? true
                  ? `Resets 31 Dec ${currentEatYear}`
                  : 'Annual policy';
                const currentYearRequestedDays =
                  requestedSplitByYear[currentEatYear] ??
                  (Object.keys(requestedSplitByYear).length === 0 ? requestedWorkingDays : 0);
                const exceedsCurrentYearRemaining =
                  currentYearRequestedDays > 0 && currentYearRequestedDays > remainingDays;
                const projectedAfterRequest = Math.max(0, remainingDays - currentYearRequestedDays);
                const hasOverflow = leaveBalanceCheck.hasWarning || exceedsCurrentYearRemaining;

                return (
                  <div
                    className={`p-3 rounded-lg border space-y-2 transition-colors ${
                      hasOverflow
                        ? 'bg-[#FFF4E5] dark:bg-amber-950/35 border-[#FAD6A5] dark:border-amber-800/70'
                        : remainingDays === 0
                        ? 'bg-[#FFF2F2] dark:bg-rose-950/30 border-[#F7C4C4] dark:border-rose-800/60'
                        : 'bg-[#F5F9FF] dark:bg-[#17212E] border-[#CFE3FC] dark:border-[#263B54]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[11px] font-bold uppercase tracking-wide text-[#556B82] dark:text-[#8A9DB2]">
                            {currentEatYear} Balance (EAT)
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded-[4px] text-[10px] font-semibold border ${
                              isPaid
                                ? 'bg-[#EBF8EE] dark:bg-emerald-950/50 text-[#188918] dark:text-emerald-300 border-[#B7E4C0] dark:border-emerald-800/60'
                                : 'bg-[#F5F6F7] dark:bg-slate-800 text-[#556B82] dark:text-slate-300 border-[#D9DFE6] dark:border-slate-700'
                            }`}
                          >
                            {isPaid ? 'Paid' : 'Unpaid'}
                          </span>
                        </div>
                        <p className="text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] truncate mt-0.5">
                          {selectedLeavePolicy?.name || leaveType}
                        </p>
                      </div>
                      <div className="text-right shrink-0 tabular-nums">
                        <p
                          className={`text-base font-bold leading-tight ${
                            hasOverflow
                              ? 'text-[#C35500] dark:text-amber-300'
                              : remainingDays === 0
                              ? 'text-[#AA0808] dark:text-rose-400'
                              : 'text-[#0070F2] dark:text-[#4DB1FF]'
                          }`}
                        >
                          {remainingDays}d{' '}
                          <span className="text-[11px] font-medium text-[#556B82] dark:text-[#8A9DB2]">
                            remaining
                          </span>
                        </p>
                        <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2]">
                          of {totalEntitlement}d permitted
                          {carryOverDays > 0 ? ` (+${carryOverDays}d c/o)` : ''}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pt-1.5 border-t border-[#D9E6F7] dark:border-[#2A3B4F] text-[11px] text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
                      <span>
                        Taken: <strong className="text-[#1D2D3E] dark:text-[#EAECEE]">{approvedDays}d</strong>
                        {' · '}
                        Pending: <strong className="text-[#1D2D3E] dark:text-[#EAECEE]">{pendingDays}d</strong>
                        {' · '}
                        {ruleHint}
                      </span>
                      {currentYearRequestedDays > 0 && (
                        <span
                          className={`font-semibold ${
                            exceedsCurrentYearRemaining
                              ? 'text-[#C35500] dark:text-amber-300'
                              : 'text-[#188918] dark:text-emerald-300'
                          }`}
                        >
                          {exceedsCurrentYearRemaining
                            ? `Exceeds by ${currentYearRequestedDays - remainingDays}d`
                            : `After request: ${projectedAfterRequest}d left`}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })()}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-[#1D2D3E] dark:text-slate-200 mb-1.5">
                    Start Date
                  </label>
                  <input
                    type="date"
                    required
                    value={leaveStart}
                    onChange={(e) => {
                      const next = e.target.value;
                      setLeaveStart(next);
                      if (leaveEnd && next > leaveEnd) setLeaveEnd(next);
                    }}
                    className="w-full h-10 px-3 rounded-md bg-white dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#374350] text-[#1D2D3E] dark:text-[#EAECEE]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#1D2D3E] dark:text-slate-200 mb-1.5">
                    End Date
                  </label>
                  <input
                    type="date"
                    required
                    min={leaveStart}
                    value={leaveEnd}
                    onChange={(e) => setLeaveEnd(e.target.value)}
                    className="w-full h-10 px-3 rounded-md bg-white dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#374350] text-[#1D2D3E] dark:text-[#EAECEE]"
                  />
                </div>
              </div>

              {/* Working Days Summary */}
              <div className="p-3 rounded-lg bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] flex items-center justify-between gap-2">
                <div>
                  <span className="font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
                    Working Days (Uganda Calendar)
                  </span>
                  {splitYearEntries.length > 1 && (
                    <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] mt-0.5 tabular-nums">
                      Split across years: {splitYearEntries.map(([y, d]) => `${y}: ${d}d`).join(' · ')}
                    </p>
                  )}
                </div>
                <span className="font-mono font-bold text-sm text-[#0070F2] dark:text-[#4DB1FF] tabular-nums">
                  {requestedWorkingDays}d
                </span>
              </div>

              {/* Remaining Balance Overflow Warning */}
              {leaveBalanceCheck.hasWarning && leaveBalanceCheck.message && (
                <div className="p-3 rounded-lg bg-[#FFF4E5] dark:bg-amber-950/40 border border-[#FAD6A5] dark:border-amber-800/60 flex items-start gap-2.5 text-[#8A3D00] dark:text-amber-200">
                  <AlertTriangle className="w-4 h-4 text-[#C35500] dark:text-amber-400 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <p className="font-semibold">Exceeds Remaining Leave Balance</p>
                    <p className="text-[11px] leading-relaxed">{leaveBalanceCheck.message}</p>
                  </div>
                </div>
              )}

              <div>
                <label className="block font-semibold text-[#1D2D3E] dark:text-slate-200 mb-1.5">
                  Approver <span className="text-rose-500">*</span>
                </label>
                <select
                  required
                  value={selectedApproverId}
                  onChange={(e) => setSelectedApproverId(e.target.value)}
                  className="w-full h-10 px-3 rounded-md bg-white dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#374350] text-[#1D2D3E] dark:text-[#EAECEE]"
                >
                  <option value="">Select approver...</option>
                  {eligibleApprovers.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                {eligibleApprovers.length === 0 && (
                  <p className="text-[11px] text-amber-700 dark:text-amber-300 mt-1">
                    No eligible approver is currently configured. Contact HR or an administrator.
                  </p>
                )}
              </div>

              <div>
                <label className="block font-semibold text-[#1D2D3E] dark:text-slate-200 mb-1.5">
                  Reason / Handover Notes (Optional)
                </label>
                <textarea
                  rows={3}
                  value={leaveReason}
                  onChange={(e) => setLeaveReason(e.target.value)}
                  placeholder="Provide brief context or colleague cover details..."
                  className="w-full p-3 rounded-md bg-white dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#374350] text-[#1D2D3E] dark:text-[#EAECEE]"
                />
              </div>

              <div className="pt-2 flex justify-end gap-2 border-t border-[#E5E8EC] dark:border-[#2E3742]">
                <button
                  type="button"
                  onClick={() => setIsLeaveModalOpen(false)}
                  className="h-9 px-3.5 rounded-md border border-[#D9DFE6] dark:border-[#374350] bg-white dark:bg-[#171C22] text-[#1D2D3E] dark:text-[#EAECEE] font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    submittingLeave ||
                    requestedWorkingDays <= 0 ||
                    !selectedApproverId ||
                    leaveBalanceCheck.isHardBlocked
                  }
                  className="inline-flex items-center gap-1.5 h-9 px-4 rounded-md bg-[#0070F2] hover:bg-[#0057D2] disabled:opacity-50 text-white font-semibold cursor-pointer"
                >
                  {submittingLeave && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{submittingLeave ? 'Submitting...' : 'Submit Request'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
};
