import React, { useEffect, useMemo, useState } from 'react';
import {
  CalendarClock,
  CheckCircle2,
  XCircle,
  Clock,
  Loader2,
  BarChart3,
  Settings2,
  Download,
  Plus,
  Edit3,
  Trash2,
  AlertTriangle,
  Archive,
  Search,
  X,
  RotateCcw,
  Paperclip,
  SlidersHorizontal,
  History,
} from 'lucide-react';
import {
  calculateUgandaLeaveBreakdown,
  calculateUgandaWorkingDays,
  type PublicHolidayConfig,
} from '../../utils/ugandaHolidays';
import {
  LEAVE_ADJUSTMENTS_UPDATED_EVENT,
  LEAVE_SNAPSHOTS_UPDATED_EVENT,
  archiveLeaveYearSnapshot,
  buildLeaveBalanceReport,
  deleteLeaveTypePolicy,
  doesLeaveOverlapYear,
  exportLeaveReportToCsv,
  getAvailableLeaveReportYears,
  getCurrentEatYear,
  loadInitialLeaveAllocations,
  loadLeaveBalanceAdjustments,
  loadLeaveYearSnapshots,
  matchLeaveTypePolicy,
  readCachedInitialLeaveAllocations,
  readCachedLeaveBalanceAdjustments,
  readCachedLeaveYearSnapshots,
  recordSuperAdminLeaveAdjustment,
  saveLeaveTypePolicy,
  splitLeaveWorkingDaysByYear,
  type EmployeeLeaveTypeBalanceRow,
  type LeaveBalanceAdjustmentRecord,
  type LeaveTypePolicy,
  type LeaveYearSnapshotRecord,
  type SaveLeaveTypeInput,
  type StaffInitialLeaveAllocationRecord,
} from '../../utils/leavePolicy';
import { formatDobDisplay } from '../../utils/dob';
import {
  type ActiveUser,
  canAccessHrManagement,
  formatLeaveAttachmentSize,
  isAdminFinanceAssistantUser,
  isHrManagerUser,
  isManagingPartnerUser,
  isSuperAdminUser,
} from '../../lib/hrSupabase';
import { getEffectiveUser } from '../../lib/supabase';
import { showCleanMessage } from '../../utils/notification';
import { useApp } from '../../context/AppContext';
import {
  buildHrisLeaveStatusMessage,
  canActorReviewFinal,
  canActorReviewLevel1,
  canActorRouteLevel1,
  canActorViewAllLeaveRequests,
  computeStaffLeaveBalances,
  enrichLeaveActorIdentity,
  extractCleanLeaveReason,
  formatLeaveExclusionsClause,
  getLeaveAssignedApproverName,
  getLeaveDisplayStatus,
  isLeaveRequester,
  isLeaveRoutedToOrVisibleToActor,
  LEAVE_WORKFLOW_UPDATED_EVENT,
  resolveLeaveAttachments,
  resolveLeaveDateRange,
  resolveLeaveRequestBalanceImpact,
  resolveLeaveWorkingDays,
} from '../../lib/leaveWorkflow';

export interface HrLeaveSectionEmployee {
  id: string;
  user_id?: string | null;
  full_name?: string;
  first_name: string;
  last_name: string;
  email: string | null;
  job_title: string | null;
  department: string | null;
  status: string;
}

export interface HrLeaveSectionRequest {
  id: string;
  employee_id: string;
  leave_type: string;
  start_date: string;
  end_date: string;
  reason: string | null;
  status: string;
  approved_by: string | null;
  created_at?: string;
  workflow_stage?: string | null;
  rejection_reason?: string | null;
  cancellation_reason?: string | null;
  collectionId?: string;
  collectionName?: string;
  supporting_document?: string | string[] | null;
  attachment?: string | string[] | null;
  attachment_name?: string | null;
  attachment_size?: number | null;
  attachment_url?: string | null;
  attachmentName?: string | null;
  attachmentSize?: number | null;
  attachmentUrl?: string | null;
}

export type LeaveSectionView = 'requests' | 'report' | 'policies';

export interface HrLeaveManagementSectionProps {
  employees: HrLeaveSectionEmployee[];
  leaveRequests: HrLeaveSectionRequest[];
  leaveTypes: LeaveTypePolicy[];
  configuredHolidays?: PublicHolidayConfig[];
  currentUser?: ActiveUser | null;
  loading: boolean;
  updatingLeaveId: string | null;
  initialView?: LeaveSectionView;
  requestsOnly?: boolean;
  onOpenNewLeaveModal: (preselectedEmployeeId?: string) => void;
  onLeaveDecision: (leave: HrLeaveSectionRequest, decision: 'Approved' | 'Rejected') => void;
  onReviewLeave?: (leave: HrLeaveSectionRequest) => void;
  onLeaveTypesChanged: () => void;
}

function getStatusPillClasses(status: string): string {
  const s = (status || '').toLowerCase();
  if (s === 'approved') {
    return 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70';
  }
  if (s === 'pending') {
    return 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/70';
  }
  if (s === 'rejected' || s === 'declined') {
    return 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/70';
  }
  return 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700';
}

export const HrLeaveManagementSection: React.FC<HrLeaveManagementSectionProps> = ({
  employees,
  leaveRequests,
  leaveTypes,
  configuredHolidays,
  currentUser: propCurrentUser,
  loading,
  updatingLeaveId,
  initialView,
  requestsOnly = false,
  onOpenNewLeaveModal,
  onLeaveDecision,
  onReviewLeave,
  onLeaveTypesChanged,
}) => {
  const { currentUser: appCurrentUser } = useApp();
  const effectiveUser = useMemo(
    () => getEffectiveUser((propCurrentUser || appCurrentUser) as any) || propCurrentUser || appCurrentUser,
    [propCurrentUser, appCurrentUser]
  );
  const isSuperAdmin = useMemo(() => isSuperAdminUser(effectiveUser as any), [effectiveUser]);
  const isManagingPartner = useMemo(() => isManagingPartnerUser(effectiveUser as any), [effectiveUser]);
  const isHrManager = useMemo(() => isHrManagerUser(effectiveUser as any), [effectiveUser]);
  const isAdminFinanceAssistant = useMemo(
    () => isAdminFinanceAssistantUser(effectiveUser as any),
    [effectiveUser]
  );
  const isFirmHrViewer = useMemo(
    () =>
      Boolean(
        isSuperAdmin ||
          canAccessHrManagement(effectiveUser as any) ||
          canActorViewAllLeaveRequests(effectiveUser as any)
      ),
    [effectiveUser, isSuperAdmin]
  );
  const currentActor = useMemo(() => {
    if (!effectiveUser) return null;
    const lowerEmail = String(effectiveUser.email || '').trim().toLowerCase();
    const matchedEmp = employees.find(
      (e) =>
        (e.user_id && String(e.user_id) === String(effectiveUser.id)) ||
        (e.id &&
          String(e.id) ===
            String((effectiveUser as any).employeeId || (effectiveUser as any).employee_id || '')) ||
        (lowerEmail && String(e.email || '').trim().toLowerCase() === lowerEmail)
    );
    return enrichLeaveActorIdentity({
      id: effectiveUser.id,
      userId: effectiveUser.id,
      employeeId:
        (effectiveUser as any).employeeId ||
        (effectiveUser as any).employee_id ||
        matchedEmp?.id ||
        null,
      email: effectiveUser.email || matchedEmp?.email || null,
      name:
        effectiveUser.name ||
        (matchedEmp ? `${matchedEmp.first_name} ${matchedEmp.last_name}`.trim() : null),
      role: (effectiveUser as any).role || null,
      roleId: (effectiveUser as any).roleId || (effectiveUser as any).role_id || null,
      roleTitle:
        (effectiveUser as any).roleTitle ||
        (effectiveUser as any).role_title ||
        matchedEmp?.job_title ||
        null,
      jobTitle: (effectiveUser as any).jobTitle || matchedEmp?.job_title || null,
      canApproveLeave: Boolean(
        (effectiveUser as any).canApproveLeave ??
          (effectiveUser as any).can_approve_leave ??
          (matchedEmp as any)?.can_approve_leave ??
          (matchedEmp as any)?.canApproveLeave
      ),
      isLevel1Approver: Boolean(
        (effectiveUser as any).isLevel1Approver ??
          (effectiveUser as any).is_level1_approver ??
          (matchedEmp as any)?.is_level1_approver
      ),
      isLevel2Approver: Boolean(
        (effectiveUser as any).isLevel2Approver ??
          (effectiveUser as any).is_level2_approver ??
          (matchedEmp as any)?.is_level2_approver
      ),
      isFinalApprover: Boolean(
        (effectiveUser as any).isFinalApprover ??
          (effectiveUser as any).is_final_approver ??
          (matchedEmp as any)?.is_final_approver
      ),
      isBranchAdmin: Boolean(
        (effectiveUser as any).isBranchAdmin ?? (effectiveUser as any).is_branch_admin
      ),
      isSuperAdmin,
      isManagingPartner,
      isHrManager,
      isAdminFinanceAssistant,
      branchId: (effectiveUser as any).branchId || null,
      branchName: (effectiveUser as any).branchName || matchedEmp?.department || null,
    });
  }, [
    effectiveUser,
    employees,
    isSuperAdmin,
    isManagingPartner,
    isHrManager,
    isAdminFinanceAssistant,
  ]);
  const [workflowTick, setWorkflowTick] = useState(0);
  const currentEatYear = useMemo(() => getCurrentEatYear(), []);
  const [leaveSnapshots, setLeaveSnapshots] = useState<LeaveYearSnapshotRecord[]>(() =>
    readCachedLeaveYearSnapshots()
  );
  const [initialAllocations, setInitialAllocations] = useState<StaffInitialLeaveAllocationRecord[]>(
    () => readCachedInitialLeaveAllocations()
  );
  const [leaveAdjustments, setLeaveAdjustments] = useState<LeaveBalanceAdjustmentRecord[]>(() =>
    readCachedLeaveBalanceAdjustments()
  );

  useEffect(() => {
    let active = true;
    const hydrateSnapshots = async (forceRefresh = false) => {
      const [snapRes, adjList, allocList] = await Promise.all([
        loadLeaveYearSnapshots({ forceRefresh }),
        loadLeaveBalanceAdjustments({ forceRefresh }),
        loadInitialLeaveAllocations({ forceRefresh }),
      ]);
      if (active) {
        setLeaveSnapshots(snapRes.snapshots);
        setLeaveAdjustments(adjList);
        setInitialAllocations(allocList);
      }
    };
    void hydrateSnapshots(false);
    const onSnapshotsChanged = () => {
      void hydrateSnapshots(true);
    };
    const onAdjustmentsChanged = () => {
      setInitialAllocations(readCachedInitialLeaveAllocations());
      setLeaveAdjustments(readCachedLeaveBalanceAdjustments());
      void hydrateSnapshots(true);
    };
    const onWorkflowChanged = () => {
      setWorkflowTick((v) => v + 1);
    };
    if (typeof window !== 'undefined') {
      window.addEventListener(LEAVE_SNAPSHOTS_UPDATED_EVENT, onSnapshotsChanged);
      window.addEventListener(LEAVE_ADJUSTMENTS_UPDATED_EVENT, onAdjustmentsChanged);
      window.addEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, onWorkflowChanged);
    }
    return () => {
      active = false;
      if (typeof window !== 'undefined') {
        window.removeEventListener(LEAVE_SNAPSHOTS_UPDATED_EVENT, onSnapshotsChanged);
        window.removeEventListener(LEAVE_ADJUSTMENTS_UPDATED_EVENT, onAdjustmentsChanged);
        window.removeEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, onWorkflowChanged);
      }
    };
  }, []);

  const availableYears = useMemo(
    () => getAvailableLeaveReportYears(leaveRequests, currentEatYear, leaveSnapshots),
    [leaveRequests, currentEatYear, leaveSnapshots]
  );

  const [sectionView, setSectionView] = useState<LeaveSectionView>(
    requestsOnly ? 'requests' : initialView || 'requests'
  );

  useEffect(() => {
    if (requestsOnly) {
      setSectionView('requests');
    } else if (initialView) {
      setSectionView(initialView);
    }
  }, [initialView, requestsOnly]);

  // Requests view filters
  const [leaveStatusFilter, setLeaveStatusFilter] = useState<
    'ALL' | 'Pending' | 'Approved' | 'Rejected' | 'Cancelled'
  >('ALL');
  const [requestsYearFilter, setRequestsYearFilter] = useState<number | 'ALL'>('ALL');

  // Balance report filters
  const [reportYear, setReportYear] = useState<number>(currentEatYear);
  const [reportLeaveTypeCode, setReportLeaveTypeCode] = useState<string>('ALL');
  const [reportSearch, setReportSearch] = useState<string>('');
  const [archivingSnapshot, setArchivingSnapshot] = useState<boolean>(false);

  // Super Admin Manual Balance Adjustment Modal State
  const [isAdjustModalOpen, setIsAdjustModalOpen] = useState<boolean>(false);
  const [savingAdjustment, setSavingAdjustment] = useState<boolean>(false);
  const [adjustError, setAdjustError] = useState<string | null>(null);
  const [adjustForm, setAdjustForm] = useState<{
    employeeId: string;
    leaveTypeCode: string;
    year: number;
    direction: 'increase' | 'decrease';
    days: string;
    reason: string;
  }>({
    employeeId: '',
    leaveTypeCode: 'annual',
    year: currentEatYear,
    direction: 'increase',
    days: '1',
    reason: '',
  });

  // Leave Types & Entitlements modal state
  const [isPolicyModalOpen, setIsPolicyModalOpen] = useState<boolean>(false);
  const [editingPolicy, setEditingPolicy] = useState<LeaveTypePolicy | null>(null);
  const [savingPolicy, setSavingPolicy] = useState<boolean>(false);
  const [deletingPolicyId, setDeletingPolicyId] = useState<string | null>(null);
  const [confirmDeletePolicyId, setConfirmDeletePolicyId] = useState<string | null>(null);
  const [policyForm, setPolicyForm] = useState<{
    name: string;
    permittedDays: string;
    sortOrder: string;
    isPaid: boolean;
    resetOnDec31: boolean;
    allowCarryOver: boolean;
    maxCarryOverDays: string;
    enforceLimit: boolean;
    isActive: boolean;
    notes: string;
    aliasesText: string;
  }>({
    name: '',
    permittedDays: '14',
    sortOrder: '10',
    isPaid: true,
    resetOnDec31: true,
    allowCarryOver: false,
    maxCarryOverDays: '0',
    enforceLimit: true,
    isActive: true,
    notes: '',
    aliasesText: '',
  });

  const employeeMap = useMemo(() => {
    const map = new Map<string, HrLeaveSectionEmployee>();
    employees.forEach((e) => {
      if (e.id) map.set(e.id, e);
      if ((e as any).employee_id) map.set(String((e as any).employee_id), e);
      if (e.user_id) map.set(e.user_id, e);
      if ((e as any).linked_profile_id) map.set(String((e as any).linked_profile_id), e);
      if (e.email) map.set(e.email.trim().toLowerCase(), e);
    });
    return map;
  }, [employees]);

  const visibleBaseRequests = useMemo(() => {
    void workflowTick;
    if (!requestsOnly || isFirmHrViewer || canActorViewAllLeaveRequests(currentActor)) {
      return leaveRequests;
    }
    return leaveRequests.filter((l) =>
      isLeaveRoutedToOrVisibleToActor(currentActor, l as any, isFirmHrViewer)
    );
  }, [currentActor, isFirmHrViewer, leaveRequests, requestsOnly, workflowTick]);

  const filteredRequests = useMemo(() => {
    void workflowTick;
    return visibleBaseRequests.filter((l) => {
      const display = getLeaveDisplayStatus(l);
      if (
        leaveStatusFilter !== 'ALL' &&
        display.statusBucket.toLowerCase() !== leaveStatusFilter.toLowerCase()
      ) {
        return false;
      }
      const { startDate: filterStart, endDate: filterEnd } = resolveLeaveDateRange(l);
      if (
        requestsYearFilter !== 'ALL' &&
        !doesLeaveOverlapYear(filterStart, filterEnd, requestsYearFilter)
      ) {
        return false;
      }
      return true;
    });
  }, [
    visibleBaseRequests,
    leaveStatusFilter,
    requestsYearFilter,
    workflowTick,
  ]);

  const reportSummary = useMemo(
    () =>
      computeStaffLeaveBalances({
        year: reportYear,
        employees,
        leaveRequests,
        leaveTypes,
        snapshots: leaveSnapshots,
        initialAllocations,
        adjustments: leaveAdjustments,
        configuredHolidays,
      }).report,
    [
      reportYear,
      employees,
      leaveRequests,
      leaveTypes,
      leaveSnapshots,
      initialAllocations,
      leaveAdjustments,
      configuredHolidays,
    ]
  );

  const requestYearBalanceRows = useMemo(() => {
    const yearsNeeded = new Set<number>();
    filteredRequests.forEach((lr) => {
      const { startDate } = resolveLeaveDateRange(lr);
      const yr = Number(String(startDate || '').slice(0, 4));
      if (Number.isFinite(yr) && yr >= 2000 && yr <= 2100) yearsNeeded.add(yr);
    });
    const byYear = new Map<number, EmployeeLeaveTypeBalanceRow[]>();
    yearsNeeded.forEach((yr) => {
      if (yr === reportYear) {
        byYear.set(yr, reportSummary.rows);
      } else {
        byYear.set(
          yr,
          computeStaffLeaveBalances({
            year: yr,
            employees,
            leaveRequests,
            leaveTypes,
            snapshots: leaveSnapshots,
            initialAllocations,
            adjustments: leaveAdjustments,
            configuredHolidays,
          }).report.rows
        );
      }
    });
    return byYear;
  }, [
    filteredRequests,
    reportYear,
    reportSummary.rows,
    employees,
    leaveRequests,
    leaveTypes,
    leaveSnapshots,
    initialAllocations,
    leaveAdjustments,
    configuredHolidays,
  ]);

  const filteredReportRows = useMemo(() => {
    const q = reportSearch.trim().toLowerCase();
    return reportSummary.rows.filter((row) => {
      if (reportLeaveTypeCode !== 'ALL' && row.leaveTypeCode !== reportLeaveTypeCode) {
        return false;
      }
      if (!q) return true;
      return (
        row.employeeName.toLowerCase().includes(q) ||
        row.employeeEmail.toLowerCase().includes(q) ||
        row.department.toLowerCase().includes(q) ||
        row.leaveTypeName.toLowerCase().includes(q)
      );
    });
  }, [reportSummary.rows, reportLeaveTypeCode, reportSearch]);

  const filteredAdjustmentsForYear = useMemo(() => {
    const q = reportSearch.trim().toLowerCase();
    return leaveAdjustments.filter((adj) => {
      if (adj.year !== reportYear) return false;
      if (reportLeaveTypeCode !== 'ALL' && adj.leave_type_code !== reportLeaveTypeCode) {
        return false;
      }
      if (!q) return true;
      return (
        adj.employee_name.toLowerCase().includes(q) ||
        String(adj.employee_email || '').toLowerCase().includes(q) ||
        adj.leave_type_name.toLowerCase().includes(q) ||
        adj.reason.toLowerCase().includes(q) ||
        adj.adjusted_by_name.toLowerCase().includes(q)
      );
    });
  }, [leaveAdjustments, reportYear, reportLeaveTypeCode, reportSearch]);

  const selectedAdjustmentRow = useMemo((): EmployeeLeaveTypeBalanceRow | null => {
    if (!adjustForm.employeeId || !adjustForm.leaveTypeCode) return null;
    return (
      reportSummary.rows.find(
        (r) =>
          r.employeeId === adjustForm.employeeId &&
          r.leaveTypeCode === adjustForm.leaveTypeCode &&
          r.year === adjustForm.year
      ) || null
    );
  }, [reportSummary.rows, adjustForm.employeeId, adjustForm.leaveTypeCode, adjustForm.year]);

  const openAdjustBalanceModal = (row?: EmployeeLeaveTypeBalanceRow) => {
    const defaultEmpId = row?.employeeId || employees[0]?.id || '';
    const defaultTypeCode =
      row?.leaveTypeCode ||
      leaveTypes.find((t) => t.isActive && t.code === 'annual')?.code ||
      leaveTypes[0]?.code ||
      'annual';
    setAdjustError(null);
    setAdjustForm({
      employeeId: defaultEmpId,
      leaveTypeCode: defaultTypeCode,
      year: row?.year || reportYear || currentEatYear,
      direction: 'increase',
      days: '1',
      reason: '',
    });
    setIsAdjustModalOpen(true);
  };

  const handleSaveAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdjustError(null);

    if (!isSuperAdmin) {
      setAdjustError('Only the Super Admin can manually adjust staff leave balances.');
      return;
    }

    const cleanReason = adjustForm.reason.trim();
    if (!cleanReason) {
      setAdjustError('A mandatory reason is required for every leave balance adjustment.');
      return;
    }

    const parsedDays = Math.round(Number(adjustForm.days));
    if (!Number.isFinite(parsedDays) || parsedDays <= 0 || parsedDays > 365) {
      setAdjustError('Please enter a valid number of working days between 1 and 365.');
      return;
    }

    const emp = employees.find((item) => item.id === adjustForm.employeeId);
    if (!emp) {
      setAdjustError('Please select a staff member.');
      return;
    }

    const matchedPolicy =
      leaveTypes.find((t) => t.code === adjustForm.leaveTypeCode) || leaveTypes[0];
    const leaveTypeCode = matchedPolicy?.code || adjustForm.leaveTypeCode;
    const leaveTypeName = matchedPolicy?.name || adjustForm.leaveTypeCode;
    const deltaDays = adjustForm.direction === 'increase' ? parsedDays : -parsedDays;
    const empFullName =
      emp.full_name || `${emp.first_name || ''} ${emp.last_name || ''}`.trim() || emp.email || 'Staff Member';

    setSavingAdjustment(true);
    try {
      const res = await recordSuperAdminLeaveAdjustment({
        employeeId: emp.id,
        employeeEmail: emp.email,
        employeeName: empFullName,
        year: adjustForm.year,
        leaveTypeCode,
        leaveTypeName,
        deltaDays,
        reason: cleanReason,
        adjustedById: effectiveUser?.id || null,
        adjustedByName: effectiveUser?.name || 'Super Admin',
        adjustedByEmail: effectiveUser?.email || null,
      });

      if (!res.success) {
        setAdjustError(res.error || 'Failed to record leave balance adjustment.');
        return;
      }

      setLeaveAdjustments(readCachedLeaveBalanceAdjustments());
      onLeaveTypesChanged();

      setIsAdjustModalOpen(false);
      showCleanMessage(
        `Adjusted ${empFullName}'s ${leaveTypeName} balance by ${
          deltaDays > 0 ? `+${deltaDays} day(s) (Refund/Increase)` : `${deltaDays} day(s) (Deduction)`
        }.`,
        'success'
      );
    } finally {
      setSavingAdjustment(false);
    }
  };

  const openAddPolicyModal = () => {
    setEditingPolicy(null);
    setPolicyForm({
      name: '',
      permittedDays: '10',
      sortOrder: String(leaveTypes.length + 1),
      isPaid: true,
      resetOnDec31: true,
      allowCarryOver: false,
      maxCarryOverDays: '0',
      enforceLimit: true,
      isActive: true,
      notes: '',
      aliasesText: '',
    });
    setIsPolicyModalOpen(true);
  };

  const openEditPolicyModal = (policy: LeaveTypePolicy) => {
    setEditingPolicy(policy);
    setPolicyForm({
      name: policy.name,
      permittedDays: String(policy.permittedDays),
      sortOrder: String(policy.sortOrder ?? 1),
      isPaid: policy.isPaid,
      resetOnDec31: true,
      allowCarryOver: false,
      maxCarryOverDays: '0',
      enforceLimit: policy.enforceLimit,
      isActive: policy.isActive,
      notes: policy.notes || policy.description || '',
      aliasesText: (policy.aliases || []).join(', '),
    });
    setIsPolicyModalOpen(true);
  };

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = policyForm.name.trim();
    if (!cleanName) {
      showCleanMessage('Leave type name is required.', 'warning');
      return;
    }

    const parsedDays = Number(policyForm.permittedDays);
    if (!Number.isFinite(parsedDays) || parsedDays < 0 || parsedDays > 365) {
      showCleanMessage('Permitted days must be between 0 and 365.', 'warning');
      return;
    }

    const parsedSortOrder = Number(policyForm.sortOrder);

    setSavingPolicy(true);
    try {
      const input: SaveLeaveTypeInput = {
        id: editingPolicy?.id,
        code: editingPolicy?.code,
        name: cleanName,
        permittedDays: Math.round(parsedDays),
        sortOrder: Number.isFinite(parsedSortOrder) && parsedSortOrder >= 0 ? Math.round(parsedSortOrder) : leaveTypes.length + 1,
        isPaid: policyForm.isPaid,
        resetOnDec31: true,
        allowCarryOver: false,
        maxCarryOverDays: 0,
        enforceLimit: policyForm.enforceLimit,
        isActive: policyForm.isActive,
        notes: policyForm.notes.trim(),
        description: policyForm.notes.trim(),
        aliases: policyForm.aliasesText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      };

      const res = await saveLeaveTypePolicy(input);
      setIsPolicyModalOpen(false);
      onLeaveTypesChanged();
      if (res.notice) {
        showCleanMessage(`${cleanName} updated. ${res.notice}`, 'info');
      } else {
        showCleanMessage(
          `${editingPolicy ? 'Updated' : 'Created'} leave type "${cleanName}" (${input.permittedDays}d/yr).`,
          'success'
        );
      }
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleDeletePolicy = async (policy: LeaveTypePolicy) => {
    setDeletingPolicyId(policy.id);
    try {
      await deleteLeaveTypePolicy(policy.id, policy.code);
      setConfirmDeletePolicyId(null);
      onLeaveTypesChanged();
      showCleanMessage(
        `Removed leave type "${policy.name}". Available leave types and balances updated immediately.`,
        'success'
      );
    } finally {
      setDeletingPolicyId(null);
    }
  };

  const handleArchiveSnapshot = async () => {
    setArchivingSnapshot(true);
    try {
      const res = await archiveLeaveYearSnapshot(reportSummary, {
        closeYear: reportYear < currentEatYear,
      });
      const refreshed = await loadLeaveYearSnapshots({ forceRefresh: true });
      setLeaveSnapshots(refreshed.snapshots);
      showCleanMessage(
        res.persistedToPocketBase
          ? `Saved ${res.savedCount} ${reportYear} leave balance snapshot row(s) to the central database (${res.status}).`
          : `Saved ${res.savedCount} ${reportYear} leave balance snapshot row(s) locally for historical reference.`,
        'success'
      );
    } finally {
      setArchivingSnapshot(false);
    }
  };

  const handleExportCsv = () => {
    const label =
      reportLeaveTypeCode === 'ALL'
        ? 'All_Leave_Types'
        : leaveTypes.find((t) => t.code === reportLeaveTypeCode)?.name || reportLeaveTypeCode;
    exportLeaveReportToCsv(filteredReportRows, reportYear, label);
    showCleanMessage(`Exported ${reportYear} leave report (${filteredReportRows.length} rows).`, 'success');
  };

  return (
    <div className="space-y-4">
      {/* Sub-navigation bar inside Leave Management */}
      {!requestsOnly && (
        <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl p-2.5 shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSectionView('requests')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition cursor-pointer ${
                sectionView === 'requests'
                  ? 'bg-[#0070F2] text-white'
                  : 'text-[#556B82] dark:text-[#8A9DB2] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40'
              }`}
            >
              <CalendarClock className="w-3.5 h-3.5" />
              <span>Requests &amp; Approvals ({visibleBaseRequests.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setSectionView('report')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition cursor-pointer ${
                sectionView === 'report'
                  ? 'bg-[#0070F2] text-white'
                  : 'text-[#556B82] dark:text-[#8A9DB2] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40'
              }`}
            >
              <BarChart3 className="w-3.5 h-3.5" />
              <span>Taken vs. Remaining Report</span>
            </button>

            <button
              type="button"
              onClick={() => setSectionView('policies')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition cursor-pointer ${
                sectionView === 'policies'
                  ? 'bg-[#0070F2] text-white'
                  : 'text-[#556B82] dark:text-[#8A9DB2] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40'
              }`}
            >
              <Settings2 className="w-3.5 h-3.5" />
              <span>Leave Types &amp; Entitlements ({leaveTypes.filter((t) => t.isActive).length})</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isSuperAdmin && (
              <button
                type="button"
                onClick={() => openAdjustBalanceModal()}
                disabled={employees.length === 0}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#1D2D3E] hover:bg-[#15222E] dark:bg-slate-800 dark:hover:bg-slate-700 text-white text-xs font-semibold transition disabled:opacity-50 cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-white" />
                <span>Adjust Staff Balance</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onOpenNewLeaveModal()}
              disabled={employees.length === 0}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold transition disabled:opacity-50 cursor-pointer"
            >
              <CalendarClock className="w-3.5 h-3.5 text-white" />
              <span>Log Leave Request</span>
            </button>
          </div>
        </div>
      )}

      {/* SUB-VIEW 1: REQUESTS & APPROVALS */}
      {sectionView === 'requests' && (
        <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl shadow-[0_1px_2px_rgba(29,45,62,0.04)] overflow-hidden">
          <div className="p-4 border-b border-[#E5E8EC] dark:border-[#2E3742] flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(['ALL', 'Pending', 'Approved', 'Rejected', 'Cancelled'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setLeaveStatusFilter(st)}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold transition cursor-pointer ${
                    leaveStatusFilter === st
                      ? 'bg-[#0070F2] text-white'
                      : 'bg-[#F5F6F7] dark:bg-[#171C22] text-[#556B82] dark:text-[#8A9DB2] hover:bg-[#EBEEF2] dark:hover:bg-[#24394E]/40'
                  }`}
                >
                  {st === 'ALL'
                    ? 'All Requests'
                    : st === 'Pending'
                    ? 'Pending Approval'
                    : st === 'Rejected'
                    ? 'Declined'
                    : st === 'Cancelled'
                    ? 'Withdrawn'
                    : 'Approved'}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <label htmlFor="hr-requests-year" className="font-semibold text-[#556B82] dark:text-[#8A9DB2]">
                Year:
              </label>
              <select
                id="hr-requests-year"
                value={requestsYearFilter}
                onChange={(e) =>
                  setRequestsYearFilter(e.target.value === 'ALL' ? 'ALL' : Number(e.target.value))
                }
                className="bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] rounded-md px-2.5 py-1.5 text-xs font-semibold text-[#1D2D3E] dark:text-slate-100 focus:outline-none focus:border-[#0070F2]"
              >
                <option value="ALL">All Years (History)</option>
                {availableYears.map((yr) => (
                  <option key={yr} value={yr}>
                    {yr} {yr === currentEatYear ? '(Current)' : '(Archive)'}
                  </option>
                ))}
              </select>
              {requestsOnly && (
                <button
                  type="button"
                  onClick={() => onOpenNewLeaveModal()}
                  disabled={employees.length === 0}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold transition disabled:opacity-50 cursor-pointer"
                >
                  <CalendarClock className="w-3.5 h-3.5 text-white" />
                  <span>Log Leave Request</span>
                </button>
              )}
            </div>
          </div>

          {loading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Loading leave requests...</span>
            </div>
          ) : filteredRequests.length === 0 ? (
            <div className="py-14 px-6 text-center space-y-2">
              <Clock className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                No leave requests found
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {requestsYearFilter !== 'ALL'
                  ? `No leave records match ${requestsYearFilter} with the selected status filter.`
                  : 'Submit a staff leave application to track schedules and approvals.'}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200/80 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="py-3 px-4 font-semibold">Employee</th>
                    <th className="py-3 px-4 font-semibold">Leave Type</th>
                    <th className="py-3 px-4 font-semibold">Period</th>
                    <th className="py-3 px-4 font-semibold">Reason</th>
                    <th className="py-3 px-4 font-semibold">Status</th>
                    <th className="py-3 px-4 font-semibold text-right">Decision</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredRequests.map((leave) => {
                    const display = getLeaveDisplayStatus(leave);
                    const leaveEmail = String(
                      (leave as any).employee_email ||
                        (leave as any).requester_email ||
                        display.meta.requesterEmail ||
                        ''
                    )
                      .trim()
                      .toLowerCase();
                    const emp =
                      employeeMap.get(leave.employee_id) ||
                      ((leave as any).requester_employee_id
                        ? employeeMap.get(String((leave as any).requester_employee_id))
                        : undefined) ||
                      ((leave as any).requester_user_id
                        ? employeeMap.get(String((leave as any).requester_user_id))
                        : undefined) ||
                      (display.meta.requesterEmployeeId
                        ? employeeMap.get(display.meta.requesterEmployeeId)
                        : undefined) ||
                      (display.meta.requesterUserId
                        ? employeeMap.get(display.meta.requesterUserId)
                        : undefined) ||
                      (leaveEmail ? employeeMap.get(leaveEmail) : undefined);
                    const { startDate: resolvedStartDate, endDate: resolvedEndDate } =
                      resolveLeaveDateRange(leave);
                    const breakdown = calculateUgandaLeaveBreakdown(
                      resolvedStartDate,
                      resolvedEndDate,
                      configuredHolidays
                    );
                    const days = resolveLeaveWorkingDays(leave, configuredHolidays);
                    const exclusionsClause = formatLeaveExclusionsClause(
                      breakdown.weekendDays,
                      breakdown.excludedHolidays
                    );
                    const splitYears = splitLeaveWorkingDaysByYear(
                      resolvedStartDate,
                      resolvedEndDate,
                      configuredHolidays
                    );
                    const splitEntries = Object.entries(splitYears);
                    const isCrossYear = splitEntries.length > 1;
                    const isPending = display.statusBucket === 'Pending';
                    const primaryYear =
                      Number(String(resolvedStartDate || '').slice(0, 4)) || currentEatYear;
                    const matchedPolicy = matchLeaveTypePolicy(leave.leave_type, leaveTypes);
                    const yearRows = requestYearBalanceRows.get(primaryYear) || [];
                    const empBalanceRow =
                      yearRows.find(
                        (r) =>
                          (r.employeeId === leave.employee_id ||
                            (emp?.id && r.employeeId === emp.id) ||
                            (emp?.email &&
                              r.employeeEmail.toLowerCase() === emp.email.toLowerCase()) ||
                            (leaveEmail && r.employeeEmail.toLowerCase() === leaveEmail)) &&
                          (matchedPolicy
                            ? r.leaveTypeCode === matchedPolicy.code
                            : r.leaveTypeName.toLowerCase() === leave.leave_type.toLowerCase())
                      ) || null;
                    const fallbackImpact = !empBalanceRow
                      ? resolveLeaveRequestBalanceImpact({
                          leave,
                          year: primaryYear,
                          employees,
                          leaveRequests,
                          leaveTypes,
                          snapshots: leaveSnapshots,
                          initialAllocations,
                          adjustments: leaveAdjustments,
                          configuredHolidays,
                        })
                      : null;
                    const projectedRemainingDays = empBalanceRow
                      ? empBalanceRow.projectedRemainingDays
                      : fallbackImpact?.projectedRemainingDays ?? null;
                    const updatedRemainingDays = empBalanceRow
                      ? empBalanceRow.remainingDays
                      : fallbackImpact?.updatedRemainingDays ?? null;
                    const approverName = getLeaveAssignedApproverName(display.meta);
                    const statusMessage = buildHrisLeaveStatusMessage({
                      statusBucket: display.statusBucket,
                      approverName,
                      forwardedByName: isPending ? display.meta.forwardedByName || null : null,
                      projectedRemainingDays,
                      updatedRemainingDays,
                      declineReason: display.meta.rejectionReason || leave.rejection_reason || null,
                      cancellationReason:
                        display.meta.cancellationReason || leave.cancellation_reason || null,
                    });
                    const leaveForIdentity = {
                      ...leave,
                      employeeEmail: emp?.email || undefined,
                      employeeName: emp ? `${emp.first_name} ${emp.last_name}` : undefined,
                    };
                    const isSelfRequest = isLeaveRequester(currentActor, leaveForIdentity);
                    const canReviewThisLeave = Boolean(
                      isPending &&
                        !isSelfRequest &&
                        currentActor &&
                        (canActorReviewLevel1(currentActor, leaveForIdentity) ||
                          canActorRouteLevel1(currentActor, leaveForIdentity) ||
                          canActorReviewFinal(currentActor, leaveForIdentity))
                    );

                    return (
                      <tr
                        key={leave.id}
                        className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                      >
                        <td className="py-3.5 px-4">
                          <div className="font-bold text-slate-900 dark:text-slate-100">
                            {emp
                              ? `${emp.first_name} ${emp.last_name}`.trim() || emp.full_name || 'Staff Member'
                              : (leave as any).employee_name ||
                                display.meta.requesterName ||
                                'Staff Member'}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {emp?.department || emp?.job_title || '—'}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 font-semibold text-slate-800 dark:text-slate-200">
                          {leave.leave_type}
                        </td>
                        <td className="py-3.5 px-4 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          <div className="whitespace-nowrap">
                            {formatDobDisplay(leave.start_date)} → {formatDobDisplay(leave.end_date)}
                          </div>
                          {days > 0 && (
                            <div className="text-[10px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-1.5 mt-0.5 font-sans">
                              <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                                {days} {days === 1 ? 'day' : 'days'} requested
                              </span>
                              {exclusionsClause && <span>{exclusionsClause}</span>}
                              {isCrossYear && (
                                <span className="px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 font-semibold">
                                  Split: {splitEntries.map(([yr, d]) => `${yr}: ${d}d`).join(' · ')}
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-slate-600 dark:text-slate-300 max-w-xs">
                          <div>
                            {extractCleanLeaveReason(leave.reason) || (
                              <span className="italic text-slate-400">No notes</span>
                            )}
                          </div>
                          {(() => {
                            const attachments = resolveLeaveAttachments(leave, display.meta);
                            if (attachments.length === 0) return null;
                            return (
                              <div className="mt-1 flex flex-col gap-1">
                                {attachments.map((attachment, idx) =>
                                  attachment.url ? (
                                    <a
                                      key={`${attachment.name}-${idx}`}
                                      href={attachment.url}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline"
                                    >
                                      <Paperclip className="w-3 h-3 shrink-0" />
                                      <span className="truncate max-w-[180px]">{attachment.name}</span>
                                      {attachment.size ? (
                                        <span className="text-slate-400 dark:text-slate-500 tabular-nums">
                                          ({formatLeaveAttachmentSize(attachment.size)})
                                        </span>
                                      ) : null}
                                    </a>
                                  ) : (
                                    <span
                                      key={`${attachment.name}-${idx}`}
                                      className="inline-flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400"
                                    >
                                      <Paperclip className="w-3 h-3 shrink-0" />
                                      <span className="truncate max-w-[180px]">{attachment.name}</span>
                                      {attachment.size ? (
                                        <span className="tabular-nums">
                                          ({formatLeaveAttachmentSize(attachment.size)})
                                        </span>
                                      ) : null}
                                    </span>
                                  )
                                )}
                              </div>
                            );
                          })()}
                        </td>
                        <td className="py-3.5 px-4 max-w-xs">
                          <span
                            className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold border whitespace-nowrap ${getStatusPillClasses(
                              display.statusBucket
                            )}`}
                          >
                            {display.badgeLabel}
                          </span>
                          <div
                            className={`text-[11px] mt-1 leading-snug ${
                              display.statusBucket === 'Approved'
                                ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                : display.statusBucket === 'Rejected'
                                ? 'text-rose-600 dark:text-rose-400 font-medium'
                                : display.statusBucket === 'Cancelled'
                                ? 'text-slate-500 dark:text-slate-400 font-medium'
                                : 'text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {statusMessage}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 text-right whitespace-nowrap">
                          {isSelfRequest ? (
                            isPending && onReviewLeave ? (
                              <button
                                type="button"
                                onClick={() => onReviewLeave(leave)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-semibold transition cursor-pointer"
                              >
                                <span>View / Withdraw</span>
                              </button>
                            ) : (
                              <span className="text-[11px] text-slate-400 font-medium">
                                Your Request
                              </span>
                            )
                          ) : isPending && canReviewThisLeave ? (
                            onReviewLeave ? (
                              <button
                                type="button"
                                onClick={() => onReviewLeave(leave)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white text-[11px] font-semibold transition cursor-pointer"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>{display.stage === 'level1_approved' ? 'Approve / Forward' : 'Review'}</span>
                              </button>
                            ) : (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={updatingLeaveId === leave.id}
                                  onClick={() => onLeaveDecision(leave, 'Approved')}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold transition disabled:opacity-50 cursor-pointer"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  <span>Approve</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={updatingLeaveId === leave.id}
                                  onClick={() => onLeaveDecision(leave, 'Rejected')}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold transition disabled:opacity-50 cursor-pointer"
                                >
                                  <XCircle className="w-3.5 h-3.5" />
                                  <span>Decline</span>
                                </button>
                              </div>
                            )
                          ) : isPending ? (
                            <span className="text-[11px] text-slate-400 font-medium">
                              {approverName ? `With ${approverName}` : 'Pending Approval'}
                            </span>
                          ) : (
                            <span className="text-[11px] text-slate-400 font-medium">
                              {display.statusBucket === 'Cancelled' ? 'Withdrawn' : 'Reviewed'}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* SUB-VIEW 2: LEAVES TAKEN VS. REMAINING BALANCE REPORT (WITH PAST-YEAR RETRIEVAL) */}
      {sectionView === 'report' && (
        <div className="space-y-4">
          {/* Year context & Dec 31 Reset Banner */}
          <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-bold text-[#1D2D3E] dark:text-white">
                  Leaves Taken vs. Remaining Balance — {reportYear}
                </h3>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold border ${
                    reportSummary.isHistoricalYear
                      ? 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                      : 'bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800/70'
                  }`}
                >
                  <RotateCcw className="w-3 h-3" />
                  {reportSummary.isHistoricalYear
                    ? reportSummary.hasArchivedSnapshots
                      ? `Archived Snapshot · Closed ${reportSummary.resetDateLabel}`
                      : `Past-Year Archive · Closed ${reportSummary.resetDateLabel}`
                    : `Active Cycle · Resets ${reportSummary.resetDateLabel} (0 Carry-Forward)`}
                </span>
              </div>
              <p className="text-xs text-[#556B82] dark:text-[#8A9DB2]">
                At year-end (31 Dec), 0 unused days carry forward and all balances reset for the new year based on the standard entitled days set by the Super Admin. Historical records and audit logs remain preserved.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Report Year"
                value={reportYear}
                onChange={(e) => setReportYear(Number(e.target.value))}
                className="bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg px-3 py-2 text-xs font-bold text-[#1D2D3E] dark:text-white focus:outline-none focus:border-[#0070F2]"
              >
                {availableYears.map((yr) => (
                  <option key={yr} value={yr}>
                    {yr} {yr === currentEatYear ? '(Current Year)' : '(Past Year)'}
                  </option>
                ))}
              </select>

              {isSuperAdmin && (
                <button
                  type="button"
                  onClick={() => openAdjustBalanceModal()}
                  disabled={employees.length === 0}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold transition disabled:opacity-50 cursor-pointer"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>Adjust Balance</span>
                </button>
              )}

              <button
                type="button"
                onClick={handleArchiveSnapshot}
                disabled={archivingSnapshot || filteredReportRows.length === 0}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#F5F6F7] dark:bg-[#171C22] hover:bg-[#EBEEF2] dark:hover:bg-[#24394E]/40 border border-[#D9DFE6] dark:border-[#2E3742] text-xs font-semibold text-[#1D2D3E] dark:text-slate-200 transition disabled:opacity-50 cursor-pointer"
                title="Persist per-employee leave balance rows to leave_year_snapshots"
              >
                {archivingSnapshot ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Archive className="w-3.5 h-3.5" />}
                <span>{reportYear < currentEatYear ? `Close & Archive ${reportYear}` : `Save ${reportYear} Snapshot`}</span>
              </button>

              <button
                type="button"
                onClick={handleExportCsv}
                disabled={filteredReportRows.length === 0}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#1D2D3E] hover:bg-[#15222E] dark:bg-slate-800 dark:hover:bg-slate-700 text-white text-xs font-semibold transition disabled:opacity-50 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export CSV</span>
              </button>
            </div>
          </div>

          {/* Filter Bar + Table */}
          <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl shadow-[0_1px_2px_rgba(29,45,62,0.04)] overflow-hidden">
            <div className="p-4 border-b border-[#E5E8EC] dark:border-[#2E3742] flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
              <div className="relative flex-1 max-w-sm">
                <Search className="w-4 h-4 text-[#556B82] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={reportSearch}
                  onChange={(e) => setReportSearch(e.target.value)}
                  placeholder="Filter by employee, department, or leave type..."
                  className="w-full pl-9 pr-3 py-1.5 rounded-lg bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] text-xs text-[#1D2D3E] dark:text-slate-100 focus:outline-none focus:border-[#0070F2]"
                />
              </div>

              <div className="flex items-center gap-2 text-xs">
                <label htmlFor="hr-report-leave-type" className="font-semibold text-[#556B82] dark:text-[#8A9DB2]">
                  Leave Type:
                </label>
                <select
                  id="hr-report-leave-type"
                  value={reportLeaveTypeCode}
                  onChange={(e) => setReportLeaveTypeCode(e.target.value)}
                  className="bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg px-3 py-1.5 text-xs font-semibold text-[#1D2D3E] dark:text-slate-100 focus:outline-none focus:border-[#0070F2]"
                >
                  <option value="ALL">All Leave Types</option>
                  {leaveTypes
                    .filter((t) => t.isActive)
                    .map((t) => (
                      <option key={t.id} value={t.code}>
                        {t.name} ({t.permittedDays}d)
                      </option>
                    ))}
                </select>
              </div>
            </div>

            {filteredReportRows.length === 0 ? (
              <div className="py-12 px-6 text-center text-xs text-slate-500 dark:text-slate-400">
                No staff balance records match the selected filters for {reportYear}.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200/80 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="py-3 px-4 font-semibold">Employee</th>
                      <th className="py-3 px-4 font-semibold">Leave Type</th>
                      <th className="py-3 px-4 font-semibold text-right">Entitlement</th>
                      <th className="py-3 px-4 font-semibold text-right">Approved Taken</th>
                      <th className="py-3 px-4 font-semibold text-right">Pending</th>
                      <th className="py-3 px-4 font-semibold text-right">Available / Projected</th>
                      <th className="py-3 px-4 font-semibold">Utilization</th>
                      {isSuperAdmin && (
                        <th className="py-3 px-4 font-semibold text-right">Super Admin</th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredReportRows.map((row) => {
                      const barColor = row.exceedsLimit
                        ? 'bg-rose-600'
                        : row.utilizationPercent >= 80
                        ? 'bg-amber-500'
                        : 'bg-[#0070F2]';
                      return (
                        <tr
                          key={`${row.employeeId}-${row.leaveTypeCode}-${row.year}`}
                          className={`transition-colors ${
                            row.exceedsLimit
                              ? 'bg-rose-50/40 dark:bg-rose-950/15 hover:bg-rose-50/70 dark:hover:bg-rose-950/25'
                              : 'hover:bg-slate-50/80 dark:hover:bg-slate-800/40'
                          }`}
                        >
                          <td className="py-3 px-4">
                            <div className="font-bold text-slate-900 dark:text-slate-100">
                              {row.employeeName}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {row.department}
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <div className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                              <span>{row.leaveTypeName}</span>
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                  row.isPaid
                                    ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                                }`}
                              >
                                {row.isPaid ? 'Paid' : 'Unpaid'}
                              </span>
                            </div>
                            <div className="text-[10px] text-slate-500 dark:text-slate-400">
                              Resets 31 Dec · 0 carry-forward
                            </div>
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-800 dark:text-slate-200">
                            <div>{row.totalEntitlement}d</div>
                            {(row.hasInitialAllocation || row.adjustedDays !== 0) && (
                              <div className="text-[10px] font-sans flex flex-wrap justify-end gap-1 mt-0.5">
                                {row.hasInitialAllocation && (
                                  <span className="text-indigo-600 dark:text-indigo-400 font-medium">
                                    Init: {row.permittedDays}d
                                  </span>
                                )}
                                {row.adjustedDays !== 0 && (
                                  <span
                                    className={`font-semibold ${
                                      row.adjustedDays > 0
                                        ? 'text-emerald-600 dark:text-emerald-400'
                                        : 'text-rose-600 dark:text-rose-400'
                                    }`}
                                  >
                                    Adj: {row.adjustedDays > 0 ? `+${row.adjustedDays}d` : `${row.adjustedDays}d`}
                                  </span>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-400">
                            {row.approvedDays}d
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-amber-700 dark:text-amber-400">
                            {row.pendingDays}d
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-bold">
                            <div>
                              <span
                                className={
                                  row.exceedsLimit
                                    ? 'text-rose-600 dark:text-rose-400'
                                    : row.remainingDays === 0
                                    ? 'text-amber-600 dark:text-amber-400'
                                    : 'text-[#0070F2] dark:text-[#4DB1FF]'
                                }
                              >
                                {row.remainingDays}d available
                              </span>
                              {row.exceedsLimit && (
                                <span className="inline-flex items-center gap-0.5 text-[10px] text-rose-600 dark:text-rose-400 font-sans font-semibold ml-1">
                                  <AlertTriangle className="w-3 h-3" />
                                  Over
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] font-sans font-medium text-slate-500 dark:text-slate-400 mt-0.5">
                              {Math.max(0, row.remainingDays - row.pendingDays)}d remaining after pending
                            </div>
                          </td>
                          <td className="py-3 px-4 min-w-[130px]">
                            <div className="flex items-center gap-2">
                              <div className="flex-1 h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                                <div
                                  className={`h-full rounded-full ${barColor}`}
                                  style={{ width: `${row.utilizationPercent}%` }}
                                />
                              </div>
                              <span className="text-[10px] font-mono tabular-nums text-slate-600 dark:text-slate-300 w-8 text-right">
                                {row.utilizationPercent}%
                              </span>
                            </div>
                          </td>
                          {isSuperAdmin && (
                            <td className="py-3 px-4 text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => openAdjustBalanceModal(row)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-blue-50 dark:hover:bg-blue-950/40 text-[#0070F2] dark:text-blue-400 text-[11px] font-semibold transition cursor-pointer"
                                title="Manually adjust or refund leave days for this staff member (requires mandatory reason)"
                              >
                                <SlidersHorizontal className="w-3 h-3" />
                                <span>Adjust</span>
                              </button>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Super Admin Leave Balance Adjustments & Audit History Table */}
          <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl shadow-[0_1px_2px_rgba(29,45,62,0.04)] overflow-hidden">
            <div className="p-4 border-b border-[#E5E8EC] dark:border-[#2E3742] flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <History className="w-4 h-4 text-[#0070F2]" />
                <div>
                  <h4 className="text-xs font-bold text-[#1D2D3E] dark:text-white">
                    Super Admin Balance Adjustments &amp; Audit Log ({reportYear})
                  </h4>
                  <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2]">
                    Every manual balance increase/refund (e.g., staff called back early from leave) or deduction requires a mandatory reason and is permanently logged.
                  </p>
                </div>
              </div>
              {isSuperAdmin && (
                <button
                  type="button"
                  onClick={() => openAdjustBalanceModal()}
                  disabled={employees.length === 0}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold transition disabled:opacity-50 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>New Balance Adjustment</span>
                </button>
              )}
            </div>

            {filteredAdjustmentsForYear.length === 0 ? (
              <div className="py-8 px-6 text-center text-xs text-slate-500 dark:text-slate-400">
                No manual leave balance adjustments recorded for {reportYear}.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200/80 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="py-2.5 px-4 font-semibold">Date &amp; Time</th>
                      <th className="py-2.5 px-4 font-semibold">Staff Member</th>
                      <th className="py-2.5 px-4 font-semibold">Leave Type</th>
                      <th className="py-2.5 px-4 font-semibold text-right">Day Delta</th>
                      <th className="py-2.5 px-4 font-semibold">Mandatory Reason</th>
                      <th className="py-2.5 px-4 font-semibold">Adjusted By</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredAdjustmentsForYear.map((adj) => {
                      const isPositive = adj.delta_days > 0;
                      const formattedDate = (() => {
                        try {
                          return new Date(adj.created_at).toLocaleString('en-GB', {
                            day: '2-digit',
                            month: 'short',
                            year: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          });
                        } catch {
                          return adj.created_at;
                        }
                      })();

                      return (
                        <tr
                          key={adj.id}
                          className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                        >
                          <td className="py-3 px-4 font-mono text-[11px] text-slate-600 dark:text-slate-300 whitespace-nowrap">
                            {formattedDate}
                          </td>
                          <td className="py-3 px-4">
                            <div className="font-bold text-slate-900 dark:text-slate-100">
                              {adj.employee_name}
                            </div>
                            {adj.employee_email && (
                              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                {adj.employee_email}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 font-semibold text-slate-800 dark:text-slate-200">
                            {adj.leave_type_name}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-full font-mono text-[11px] font-bold border ${
                                isPositive
                                  ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70'
                                  : 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/70'
                              }`}
                            >
                              {isPositive ? `+${adj.delta_days}d Refund / Add` : `${adj.delta_days}d Deduct`}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-slate-700 dark:text-slate-200 max-w-md">
                            {adj.reason}
                          </td>
                          <td className="py-3 px-4 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                            <div className="font-semibold text-slate-800 dark:text-slate-200">
                              {adj.adjusted_by_name}
                            </div>
                            {adj.adjusted_by_email && (
                              <div className="text-[10px] text-slate-500 dark:text-slate-400">
                                {adj.adjusted_by_email}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* SUB-VIEW 3: CONFIGURABLE LEAVE TYPES & ENTITLEMENTS */}
      {sectionView === 'policies' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-[#1D2D3E] dark:text-white">
                Leave Types &amp; Entitlement Days Setup
              </h3>
              <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] mt-0.5">
                Add, edit, or delete firm leave types and standard annual day entitlements. At year-end (<strong>31 December</strong>), 0 unused days carry forward and all balances reset to these standard entitled days for the new year.
              </p>
            </div>

            <button
              type="button"
              onClick={openAddPolicyModal}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold transition cursor-pointer shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Leave Type</span>
            </button>
          </div>

          <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl shadow-[0_1px_2px_rgba(29,45,62,0.04)] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200/80 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="py-3 px-4 font-semibold">Leave Type</th>
                    <th className="py-3 px-4 font-semibold text-right">Standard Entitlement (Days / Yr)</th>
                    <th className="py-3 px-4 font-semibold">Pay Rule</th>
                    <th className="py-3 px-4 font-semibold">Year-End Reset Policy</th>
                    <th className="py-3 px-4 font-semibold">Limit Check</th>
                    <th className="py-3 px-4 font-semibold">Status</th>
                    <th className="py-3 px-4 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {leaveTypes.map((policy) => (
                    <tr
                      key={policy.id}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-3.5 px-4">
                        <div className="font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                          <span>{policy.name}</span>
                          <span className="font-mono text-[10px] font-medium text-slate-400">
                            #{policy.sortOrder} · {policy.code}
                          </span>
                        </div>
                        {(policy.notes || policy.description) && (
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 max-w-md">
                            {policy.notes || policy.description}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums font-bold text-[#0070F2] dark:text-[#4DB1FF]">
                        {policy.permittedDays} {policy.permittedDays === 1 ? 'day' : 'days'}
                      </td>
                      <td className="py-3.5 px-4">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold ${
                            policy.isPaid
                              ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          {policy.isPaid ? 'Paid' : 'Unpaid'}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-slate-700 dark:text-slate-300">
                        <div>Resets 31 Dec annually</div>
                        <div className="text-[10px] text-slate-500 dark:text-slate-400">
                          0 carry-forward (resets to standard entitled days on Jan 1)
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300">
                          Strict Block
                        </span>
                      </td>
                      <td className="py-3.5 px-4">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                            policy.isActive
                              ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-500 border-slate-200 dark:border-slate-700'
                          }`}
                        >
                          {policy.isActive ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        {confirmDeletePolicyId === policy.id ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={deletingPolicyId === policy.id}
                              onClick={() => handleDeletePolicy(policy)}
                              className="px-2 py-1 rounded bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold disabled:opacity-50 cursor-pointer"
                            >
                              {deletingPolicyId === policy.id ? 'Removing...' : 'Confirm'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeletePolicyId(null)}
                              className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => openEditPolicyModal(policy)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                              title="Edit leave type & entitlement days"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                              <span className="text-[11px] font-medium">Edit</span>
                            </button>
                            <button
                              type="button"
                              disabled={deletingPolicyId === policy.id}
                              onClick={() => setConfirmDeletePolicyId(policy.id)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-50 cursor-pointer"
                              title="Delete leave type"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span className="text-[11px] font-medium">Delete</span>
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: SUPER ADMIN LEAVE BALANCE ADJUSTMENT (WITH MANDATORY REASON) */}
      {isAdjustModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs"
          onClick={() => setIsAdjustModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden"
          >
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Super Admin Leave Balance Adjustment
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Manually refund/increase or deduct leave days for an individual staff member. A reason is mandatory and logged to audit history.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsAdjustModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveAdjustment} className="p-6 space-y-4 text-xs">
              {adjustError && (
                <div className="rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/70 p-3 text-rose-700 dark:text-rose-300 font-medium flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{adjustError}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Staff Member <span className="text-rose-500">*</span>
                  </label>
                  <select
                    required
                    value={adjustForm.employeeId}
                    onChange={(e) => setAdjustForm((p) => ({ ...p, employeeId: e.target.value }))}
                    className="w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  >
                    {employees.map((emp) => {
                      const label =
                        emp.full_name ||
                        `${emp.first_name || ''} ${emp.last_name || ''}`.trim() ||
                        emp.email ||
                        emp.id;
                      return (
                        <option key={emp.id} value={emp.id}>
                          {label} {emp.department ? `(${emp.department})` : ''}
                        </option>
                      );
                    })}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Leave Type <span className="text-rose-500">*</span>
                  </label>
                  <select
                    required
                    value={adjustForm.leaveTypeCode}
                    onChange={(e) => setAdjustForm((p) => ({ ...p, leaveTypeCode: e.target.value }))}
                    className="w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  >
                    {leaveTypes
                      .filter((t) => t.isActive)
                      .map((t) => (
                        <option key={t.id} value={t.code}>
                          {t.name} ({t.permittedDays}d standard)
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              {selectedAdjustmentRow && (
                <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-3.5 grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                  <div>
                    <div className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400">
                      Base / Initial
                    </div>
                    <div className="text-sm font-bold font-mono text-slate-800 dark:text-slate-100 mt-0.5">
                      {selectedAdjustmentRow.permittedDays}d
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400">
                      Net Adjustments
                    </div>
                    <div className="text-sm font-bold font-mono text-indigo-600 dark:text-indigo-400 mt-0.5">
                      {selectedAdjustmentRow.adjustedDays > 0
                        ? `+${selectedAdjustmentRow.adjustedDays}d`
                        : `${selectedAdjustmentRow.adjustedDays}d`}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400">
                      Approved Taken
                    </div>
                    <div className="text-sm font-bold font-mono text-emerald-700 dark:text-emerald-400 mt-0.5">
                      {selectedAdjustmentRow.approvedDays}d
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400">
                      Current Remaining
                    </div>
                    <div className="text-sm font-bold font-mono text-[#0070F2] dark:text-[#4DB1FF] mt-0.5">
                      {selectedAdjustmentRow.remainingDays}d
                    </div>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Adjustment Action <span className="text-rose-500">*</span>
                  </label>
                  <select
                    value={adjustForm.direction}
                    onChange={(e) =>
                      setAdjustForm((p) => ({
                        ...p,
                        direction: e.target.value as 'increase' | 'decrease',
                      }))
                    }
                    className="w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 font-semibold text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  >
                    <option value="increase">Increase / Refund Days (+)</option>
                    <option value="decrease">Decrease / Deduct Days (-)</option>
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Working Days to {adjustForm.direction === 'increase' ? 'Add / Refund' : 'Deduct'}{' '}
                    <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={365}
                    required
                    value={adjustForm.days}
                    onChange={(e) => setAdjustForm((p) => ({ ...p, days: e.target.value }))}
                    className="w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Mandatory Reason for Adjustment <span className="text-rose-500">*</span>
                </label>
                <textarea
                  rows={3}
                  required
                  value={adjustForm.reason}
                  onChange={(e) => setAdjustForm((p) => ({ ...p, reason: e.target.value }))}
                  placeholder="Required: Explain why this balance adjustment is being made (e.g., Staff member called back from leave 3 days early for urgent Court of Appeal hearing)..."
                  className="w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setIsAdjustModalOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingAdjustment || !adjustForm.reason.trim()}
                  className="px-5 py-2 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white font-semibold disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {savingAdjustment && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Save Balance Adjustment</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: ADD / EDIT LEAVE TYPE POLICY */}
      {isPolicyModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs"
          onClick={() => setIsPolicyModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden"
          >
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  {editingPolicy ? `Edit "${editingPolicy.name}" Rules` : 'Create Leave Type'}
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Configure standard entitled working days per calendar year (resets Dec 31 with 0 carry-forward).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsPolicyModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSavePolicy} className="p-6 space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Leave Type Name <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={policyForm.name}
                    onChange={(e) => setPolicyForm((p) => ({ ...p, name: e.target.value }))}
                    placeholder="e.g., Annual Leave, Sabbatical Leave"
                    className="w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Entitlement Days / Yr <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={365}
                    required
                    value={policyForm.permittedDays}
                    onChange={(e) => setPolicyForm((p) => ({ ...p, permittedDays: e.target.value }))}
                    className="w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Sort Order
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={999}
                    value={policyForm.sortOrder}
                    onChange={(e) => setPolicyForm((p) => ({ ...p, sortOrder: e.target.value }))}
                    className="w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-800 rounded-xl p-3.5">
                <label className="flex items-center gap-2 cursor-pointer font-medium text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={policyForm.isPaid}
                    onChange={(e) => setPolicyForm((p) => ({ ...p, isPaid: e.target.checked }))}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <span>Paid Leave</span>
                </label>

                <label className="flex items-center gap-2 cursor-pointer font-medium text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={policyForm.isActive}
                    onChange={(e) => setPolicyForm((p) => ({ ...p, isActive: e.target.checked }))}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <span>Active (selectable in leave request forms)</span>
                </label>

                <div className="sm:col-span-2 text-[11px] text-slate-500 dark:text-slate-400 pt-1 border-t border-slate-200/70 dark:border-slate-700/70">
                  Year-End Reset Rule: Resets automatically on <strong>31 December</strong> with <strong>0 carry-forward</strong> into the new calendar year.
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Policy Notes
                </label>
                <textarea
                  rows={2}
                  value={policyForm.notes}
                  onChange={(e) => setPolicyForm((p) => ({ ...p, notes: e.target.value }))}
                  placeholder="Optional HR rule notes (e.g., medical certificate required for >2 days)..."
                  className="w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setIsPolicyModalOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingPolicy}
                  className="px-5 py-2 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white font-semibold disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {savingPolicy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{editingPolicy ? 'Save Rules' : 'Create Leave Type'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
