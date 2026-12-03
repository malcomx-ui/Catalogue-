import React, { useEffect, useMemo, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { getEffectiveUser, isUserAdmin } from '../../lib/supabase';
import {
  pb,
  isValidPocketBaseId,
  escapePbFilterValue,
  safePbGetPage,
  safePbCreate,
} from '../../lib/pocketbase';
import { showCleanMessage } from '../../utils/notification';
import {
  calculateUgandaLeaveBreakdown,
  calculateUgandaWorkingDays,
} from '../../utils/ugandaHolidays';
import { extractBirthDateParts, formatBirthdayCardDate } from '../../utils/dob';
import { computeEatBirthdayStatus } from '../../utils/monthlyBirthdayCache';
import {
  LEAVE_ADJUSTMENTS_UPDATED_EVENT,
  LEAVE_SNAPSHOTS_UPDATED_EVENT,
  LEAVE_TYPES_UPDATED_EVENT,
  buildLeaveBalanceReport,
  doesLeaveOverlapYear,
  getAvailableLeaveReportYears,
  getCurrentEatYear,
  getMatchingLeaveAdjustments,
  loadInitialLeaveAllocations,
  loadLeaveBalanceAdjustments,
  loadLeaveTypes,
  loadLeaveYearSnapshots,
  matchLeaveTypePolicy,
  readCachedInitialLeaveAllocations,
  readCachedLeaveBalanceAdjustments,
  readCachedLeaveTypes,
  readCachedLeaveYearSnapshots,
  recordSuperAdminLeaveAdjustment,
  splitLeaveWorkingDaysByYear,
  type LeaveBalanceAdjustmentRecord,
  type LeaveTypePolicy,
  type LeaveYearSnapshotRecord,
  type StaffInitialLeaveAllocationRecord,
} from '../../utils/leavePolicy';
import type { CaseItem, CourtHearing } from '../../types';
import {
  formatLeaveAttachmentSize,
  canAccessHrManagement,
  canAccessApprovalsNav,
  canApproveCashRequisitions,
  isAdminFinanceAssistantUser,
  isFinanceAssistantUser,
  isAdminFinanceAssistantOnLeave,
  ADMIN_FINANCE_LEAVE_UPDATED_EVENT,
} from '../../lib/hrSupabase';
import type { ApprovalWorkflowItem } from '../ErpWorkspaceViews';
import { formatCalendarDateReadable } from '../../utils/personalTasks';
import {
  caseMatchesStaffMember,
  extractCaseAdvocateNames,
  hearingMatchesStaffMember,
  isCaseConcludedOrClosed,
  personNameMatchesStrict,
  sortCasesForStaffWorkspace,
  type StaffCaseIdentity,
} from '../../utils/staffCaseMatching';
import { getTodayEatDateKey } from '../../utils/upcomingCases';
import {
  CASH_REQUISITIONS_UPDATED_EVENT,
  canUserApproveRequisition,
  computeRequisitionCommitments,
  createRequisitionInPocketBase,
  fetchRequisitionsFromPocketBase,
  formatRequisitionMoney,
  getRequisitionApprovalSummary,
  hasRequisitionSuperAdminParityAccess,
  isUserInRequisitionApprovalProcess,
  loadLocalRequisitions,
  matchesRequisitionStatusFilter,
  requisitionBelongsToStaff,
  resolveRequisitionItemStatus,
  REQUISITION_STATUS_FILTER_TABS,
  saveLocalRequisitions,
  updateRequisitionStatusInPocketBase,
  type ApprovalActionType,
  type CashRequisitionItem,
  type CreateCashRequisitionInput,
  type RequisitionStaffIdentity,
  type RequisitionStatus,
  type RequisitionStatusFilterKey,
} from '../../lib/cashRequisitionStore';
import MkERequisitionForm from '../requisition/MkERequisitionForm';
import {
  buildHrisLeaveStatusMessage,
  canActorReviewFinal,
  canActorReviewLevel1,
  canActorRouteLevel1,
  cancelLeaveRequest,
  checkActiveLeaveRequestRestriction,
  extractCleanLeaveReason,
  formatLeaveExclusionsClause,
  getLeaveAssignedApproverName,
  getLeaveDisplayStatus,
  isLeaveRequester,
  LEAVE_WORKFLOW_UPDATED_EVENT,
  resolveLeaveAttachment,
} from '../../lib/leaveWorkflow';
import { LeaveReviewModal } from '../leave/LeaveReviewModal';
import {
  AlertTriangle,
  ArrowLeft,
  Ban,
  Banknote,
  Briefcase,
  Building2,
  Cake,
  Calendar,
  CalendarClock,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  ExternalLink,
  Gavel,
  Gift,
  ListChecks,
  Loader2,
  Lock,
  Mail,
  MessageSquareQuote,
  Paperclip,
  Phone,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  UserCheck,
  UserCircle2,
  UserCog,
  X,
  XCircle,
} from 'lucide-react';

export interface WorkspaceStaffProfile {
  id: string;
  employeeId?: string;
  userId?: string;
  name: string;
  aliases?: string[];
  email: string;
  phone?: string;
  roleTitle: string;
  role: string;
  branchId?: string;
  branchName: string;
  department?: string;
  avatarUrl?: string;
  isActive: boolean;
  statusLabel?: string;
  isCurrentUser?: boolean;
  annualEntitlement: number;
  usedLeaveDays: number;
  pendingLeaveDays: number;
  otherLeaveDays: number;
  leaveRemaining: number;
  leaveRemainingPercent: number;
  dateOfBirth?: string | null;
  birthdayEligible?: boolean;
  birthdayLabel?: string;
  joinedAt?: string | null;
  isUuid?: boolean;
}

export interface WorkspaceLeaveItem {
  id: string;
  employee_id: string;
  employeeName: string;
  employeeEmail: string;
  branchName: string;
  leave_type: string;
  start_date: string;
  end_date: string;
  days: number;
  reason: string;
  status: 'Pending' | 'Approved' | 'Rejected' | 'Cancelled';
  created_at: string;
  persistedInSupabase?: boolean;
  workflowStage?: string;
  stageLabel?: string;
  rejectionReason?: string;
  cancellationReason?: string;
  level1ApproverName?: string;
  finalApproverName?: string;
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

export interface WorkspaceTaskItem {
  id: string;
  priority: 'URGENT' | 'HIGH' | 'MEDIUM';
  title: string;
  caseCode: string;
  assignee: string;
  assigneeEmail?: string;
  branchName?: string;
  dueDate: string;
  createdAt?: string;
  status: 'Todo' | 'In Progress' | 'Completed';
}

export interface WorkspaceWishItem {
  id: string;
  sender: string;
  message: string;
  createdAt: string;
}

export interface StaffMemberWorkspaceProps {
  staff: WorkspaceStaffProfile;
  onBack: () => void;
  /** 'directory' preserves existing admin/team inspection view; 'personal' renders strictly personal My Workspace */
  mode?: 'directory' | 'personal';
  tasks?: WorkspaceTaskItem[];
  onCycleTaskStatus?: (taskId: string) => void;
  leaveRequests?: WorkspaceLeaveItem[];
  onLeaveStatusChange?: (record: WorkspaceLeaveItem, nextStatus: 'Approved' | 'Rejected') => void;
  onOpenLeaveReview?: (record: WorkspaceLeaveItem) => void;
  approvals?: ApprovalWorkflowItem[];
  requisitions?: CashRequisitionItem[];
  onRefreshRequisitions?: () => Promise<void> | void;
  onWithdrawRequisition?: (req: CashRequisitionItem, reason: string) => Promise<unknown> | unknown;
  onCreateRequisition?: (
    input: CreateCashRequisitionInput
  ) => Promise<CashRequisitionItem | null> | CashRequisitionItem | null;
  onDecideRequisition?: (
    req: CashRequisitionItem,
    action: ApprovalActionType,
    reason: string
  ) => Promise<unknown> | unknown;
  onDecideApproval?: (id: string, decision: 'Approved' | 'Rejected') => void;
  wishes?: WorkspaceWishItem[];
  onSendWish?: (message: string) => Promise<void> | void;
  onApplyLeave?: (staffId: string, preferredLeaveType?: string) => void;
  onDelegateTask?: (staffName: string) => void;
}

// PocketBase ID validation provided via isValidPocketBaseId

function getInitials(name?: string | null): string {
  const parts = String(name || 'MK')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }
  return (parts[0] || 'MK').slice(0, 2).toUpperCase();
}

function normalizeToken(val?: string | null): string {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function matchesPerson(
  candidate: string | null | undefined,
  staffName: string,
  staffEmail?: string
): boolean {
  return personNameMatchesStrict(candidate, staffName, staffEmail);
}

function formatReadableDate(raw?: string | null): string {
  if (!raw) return 'Not recorded';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return String(raw);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function computeBirthdayMeta(dob?: string | null): {
  formattedDate: string;
  daysUntil: number | null;
  isToday: boolean;
} {
  if (!dob) return { formattedDate: 'Not recorded', daysUntil: null, isToday: false };
  const parts = extractBirthDateParts(dob);
  const formattedDate = formatBirthdayCardDate(parts, 'long') || 'Not recorded';
  const status = computeEatBirthdayStatus(dob);
  if (!status.isValid) {
    return { formattedDate, daysUntil: null, isToday: false };
  }
  return {
    formattedDate,
    daysUntil: status.daysUntil,
    isToday: status.isToday,
  };
}

function isCaseClosed(c: CaseItem): boolean {
  return isCaseConcludedOrClosed(c);
}

function formatApprovalStatusBadge(status: string) {
  const s = normalizeToken(status);
  if (s === 'approved') {
    return {
      label: 'Approved',
      className:
        'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
      Icon: CheckCircle2,
    };
  }
  if (s === 'rejected' || s === 'declined') {
    return {
      label: 'Declined',
      className:
        'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800',
      Icon: XCircle,
    };
  }
  if (s === 'cancelled' || s === 'canceled' || s === 'withdrawn') {
    return {
      label: 'Withdrawn',
      className:
        'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700',
      Icon: XCircle,
    };
  }
  return {
    label: 'Pending Approval',
    className:
      'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800',
    Icon: Clock,
  };
}

export const StaffMemberWorkspace: React.FC<StaffMemberWorkspaceProps> = ({
  staff,
  onBack,
  mode = 'directory',
  tasks = [],
  onCycleTaskStatus,
  leaveRequests = [],
  onLeaveStatusChange,
  onOpenLeaveReview,
  approvals = [],
  requisitions: requisitionsProp,
  onRefreshRequisitions,
  onWithdrawRequisition,
  onCreateRequisition,
  onDecideRequisition,
  onDecideApproval,
  wishes = [],
  onSendWish,
  onApplyLeave,
  onDelegateTask,
}) => {
  const isPersonalMode = mode === 'personal';
  const [fallbackRequisitions, setFallbackRequisitions] = useState<CashRequisitionItem[]>(() =>
    requisitionsProp === undefined ? loadLocalRequisitions() : []
  );

  useEffect(() => {
    if (requisitionsProp !== undefined) return undefined;
    let active = true;
    void fetchRequisitionsFromPocketBase({
      requesterId: staff.userId || staff.id,
      requesterIds: [staff.userId, staff.id, staff.employeeId],
      requesterEmail: staff.email,
      requesterName: staff.name,
      onPreliminary: (preliminary) => {
        if (active) setFallbackRequisitions(preliminary);
      },
    }).then((remote) => {
      if (!active || remote === null) return;
      setFallbackRequisitions(remote);
    });
    const onReqUpdated = () => {
      setFallbackRequisitions(loadLocalRequisitions());
    };
    if (typeof window !== 'undefined') {
      window.addEventListener(CASH_REQUISITIONS_UPDATED_EVENT, onReqUpdated);
    }
    return () => {
      active = false;
      if (typeof window !== 'undefined') {
        window.removeEventListener(CASH_REQUISITIONS_UPDATED_EVENT, onReqUpdated);
      }
    };
  }, [requisitionsProp, staff.userId, staff.id, staff.employeeId, staff.email, staff.name]);

  const requisitions = requisitionsProp !== undefined ? requisitionsProp : fallbackRequisitions;
  const {
    cases,
    hearings,
    branches,
    availableUsers,
    setSelectedCase,
    setActiveTab,
    navigateToRoute,
    currentUser,
    systemSettings,
  } = useApp();
  const configuredHolidays = systemSettings?.publicHolidays;
  const effectiveUser = useMemo(() => getEffectiveUser(currentUser), [currentUser]);
  const isAdmin = !isPersonalMode && isUserAdmin(effectiveUser);
  const pbAuthForRequisitionRole = (pb?.authStore?.record as Record<string, any> | null) || null;
  const hasRequisitionParityAccess = useMemo(
    () =>
      hasRequisitionSuperAdminParityAccess(
        {
          id: effectiveUser?.id || pbAuthForRequisitionRole?.id || null,
          userId:
            (effectiveUser as any)?.userId || effectiveUser?.id || pbAuthForRequisitionRole?.id || null,
          employeeId:
            (effectiveUser as any)?.employeeId ||
            (effectiveUser as any)?.employee_id ||
            pbAuthForRequisitionRole?.employee_id ||
            null,
          email: effectiveUser?.email || pbAuthForRequisitionRole?.email || null,
          name:
            effectiveUser?.name ||
            pbAuthForRequisitionRole?.name ||
            pbAuthForRequisitionRole?.full_name ||
            null,
          role: effectiveUser?.role || pbAuthForRequisitionRole?.role || null,
          roleId:
            (effectiveUser as any)?.roleId ||
            (effectiveUser as any)?.role_id ||
            pbAuthForRequisitionRole?.role_id ||
            null,
          roleTitle:
            (effectiveUser as any)?.roleTitle ||
            (effectiveUser as any)?.role_title ||
            pbAuthForRequisitionRole?.role_title ||
            (effectiveUser as any)?.title ||
            pbAuthForRequisitionRole?.title ||
            null,
          jobTitle:
            (effectiveUser as any)?.jobTitle ||
            (effectiveUser as any)?.job_title ||
            pbAuthForRequisitionRole?.job_title ||
            null,
          isSuperAdmin: Boolean(
            (effectiveUser as any)?.isSuperAdmin || pbAuthForRequisitionRole?.is_super_admin
          ),
        },
        availableUsers
      ),
    [effectiveUser, pbAuthForRequisitionRole, availableUsers]
  );
  const isCashApprover = Boolean(
    canApproveCashRequisitions(effectiveUser) || hasRequisitionParityAccess
  );
  const hasBaseApprovalsAccess = canAccessApprovalsNav(effectiveUser) || isCashApprover;
  const isOnlyFinanceAssistant = useMemo(
    () =>
      isFinanceAssistantUser(effectiveUser) ||
      staff.role === 'finance_assistant' ||
      staff.roleTitle.trim().toLowerCase() === 'finance assistant',
    [effectiveUser, staff.role, staff.roleTitle]
  );
  const [internalReviewingLeave, setInternalReviewingLeave] = useState<WorkspaceLeaveItem | null>(null);
  const [leaveWorkflowTick, setLeaveWorkflowTick] = useState(0);
  const [adminFinanceOnLeaveTick, setAdminFinanceOnLeaveTick] = useState(0);
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onLeaveUpdate = () => setAdminFinanceOnLeaveTick((v) => v + 1);
    window.addEventListener(ADMIN_FINANCE_LEAVE_UPDATED_EVENT, onLeaveUpdate);
    window.addEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, onLeaveUpdate);
    return () => {
      window.removeEventListener(ADMIN_FINANCE_LEAVE_UPDATED_EVENT, onLeaveUpdate);
      window.removeEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, onLeaveUpdate);
    };
  }, []);
  const adminFinanceOnLeaveNow = useMemo(() => {
    void adminFinanceOnLeaveTick;
    void leaveWorkflowTick;
    return isAdminFinanceAssistantOnLeave();
  }, [adminFinanceOnLeaveTick, leaveWorkflowTick]);
  const canOpenHrNow = useMemo(() => {
    void adminFinanceOnLeaveTick;
    return canAccessHrManagement(effectiveUser);
  }, [effectiveUser, adminFinanceOnLeaveTick]);
  const [isNewRequisitionOpen, setIsNewRequisitionOpen] = useState(false);
  const [personalWorkspaceTab, setPersonalWorkspaceTab] = useState<
    'overview' | 'leaves' | 'requisitions' | 'cases' | 'milestones'
  >('overview');
  const [personalLeaveStatusTab, setPersonalLeaveStatusTab] = useState<
    'ALL' | 'Pending' | 'Approved' | 'Rejected' | 'Cancelled'
  >('ALL');
  const currentActorIdentity = useMemo(
    () =>
      effectiveUser
        ? {
            id: effectiveUser.id,
            userId: effectiveUser.id,
            employeeId: (effectiveUser as any).employeeId || (effectiveUser as any).employee_id || null,
            email: effectiveUser.email,
            name: effectiveUser.name,
            isLevel1Approver: Boolean(
              (effectiveUser as any).isLevel1Approver ?? (effectiveUser as any).is_level1_approver
            ),
            isLevel2Approver: Boolean(
              (effectiveUser as any).isLevel2Approver ?? (effectiveUser as any).is_level2_approver
            ),
            isFinalApprover: Boolean(
              (effectiveUser as any).isFinalApprover ?? (effectiveUser as any).is_final_approver
            ),
            isSuperAdmin: Boolean((effectiveUser as any).isSuperAdmin),
            isAdminFinanceAssistant: isAdminFinanceAssistantUser(effectiveUser),
            isBranchAdmin: Boolean((effectiveUser as any).isBranchAdmin),
            branchId: effectiveUser.branchId,
            branchName: effectiveUser.branchName,
          }
        : null,
    [effectiveUser]
  );

  // Local wish composer + cloud wishes hydration for this specific staff member
  const [wishDraft, setWishDraft] = useState('');
  const [sendingWish, setSendingWish] = useState(false);
  const [cloudWishes, setCloudWishes] = useState<WorkspaceWishItem[]>([]);
  const [loadingWishes, setLoadingWishes] = useState(false);

  // Leave Types & Year-End Snapshots for this staff member (Dec 31 reset + past-year retrieval)
  const currentEatYear = useMemo(() => getCurrentEatYear(), []);
  const [selectedLeaveYear, setSelectedLeaveYear] = useState<number>(currentEatYear);
  const [leaveTypePolicies, setLeaveTypePolicies] = useState<LeaveTypePolicy[]>(() =>
    readCachedLeaveTypes()
  );
  const [staffSnapshots, setStaffSnapshots] = useState<LeaveYearSnapshotRecord[]>(() =>
    readCachedLeaveYearSnapshots().filter(
      (s) => s.employee_id.trim().toLowerCase() === staff.id.trim().toLowerCase()
    )
  );
  const [initialLeaveAllocations, setInitialLeaveAllocations] = useState<
    StaffInitialLeaveAllocationRecord[]
  >(() => readCachedInitialLeaveAllocations());
  const [leaveBalanceAdjustments, setLeaveBalanceAdjustments] = useState<
    LeaveBalanceAdjustmentRecord[]
  >(() => readCachedLeaveBalanceAdjustments());
  const [adjustmentsTick, setAdjustmentsTick] = useState(0);
  const [isAdjustModalOpen, setIsAdjustModalOpen] = useState(false);
  const [adjustLeaveTypeCode, setAdjustLeaveTypeCode] = useState('annual');
  const [adjustDirection, setAdjustDirection] = useState<'increase' | 'decrease'>('increase');
  const [adjustDaysInput, setAdjustDaysInput] = useState('1');
  const [adjustReason, setAdjustReason] = useState('');
  const [savingAdjustment, setSavingAdjustment] = useState(false);
  const [withdrawingLeaveId, setWithdrawingLeaveId] = useState<string | null>(null);
  const [withdrawReasonDraft, setWithdrawReasonDraft] = useState('');
  const [submittingWithdrawId, setSubmittingWithdrawId] = useState<string | null>(null);
  const [requisitionStatusFilter, setRequisitionStatusFilter] =
    useState<RequisitionStatusFilterKey>('All');
  const [withdrawingReqTarget, setWithdrawingReqTarget] = useState<{
    id: string;
    section: 'status';
  } | null>(null);
  const [withdrawReqReasonDraft, setWithdrawReqReasonDraft] = useState('');
  const [submittingWithdrawReqId, setSubmittingWithdrawReqId] = useState<string | null>(null);
  const [refreshingReqs, setRefreshingReqs] = useState(false);
  const [assignedDecisionNotes, setAssignedDecisionNotes] = useState<Record<string, string>>({});
  const [assignedDecisionErrors, setAssignedDecisionErrors] = useState<Record<string, string>>({});
  const [decidingAssignedReqId, setDecidingAssignedReqId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const hydrateLeaveConfig = async (forceRefresh = false) => {
      const [typesRes, snapsRes, allocsRes, adjRes] = await Promise.all([
        loadLeaveTypes({ forceRefresh }),
        loadLeaveYearSnapshots({ employeeId: staff.id, forceRefresh }),
        loadInitialLeaveAllocations({ forceRefresh }).catch(() =>
          readCachedInitialLeaveAllocations()
        ),
        loadLeaveBalanceAdjustments({ forceRefresh }).catch(() =>
          readCachedLeaveBalanceAdjustments()
        ),
      ]);
      if (!active) return;
      if (typesRes?.policies?.length) {
        setLeaveTypePolicies(typesRes.policies);
      }
      if (snapsRes?.snapshots) {
        setStaffSnapshots(snapsRes.snapshots);
      }
      if (Array.isArray(allocsRes)) {
        setInitialLeaveAllocations(allocsRes);
      }
      if (Array.isArray(adjRes)) {
        setLeaveBalanceAdjustments(adjRes);
      }
    };
    void hydrateLeaveConfig(false);

    const handleTypesChanged = () => {
      setLeaveTypePolicies(readCachedLeaveTypes());
      setInitialLeaveAllocations(readCachedInitialLeaveAllocations());
      setLeaveBalanceAdjustments(readCachedLeaveBalanceAdjustments());
      setAdjustmentsTick((v) => v + 1);
      void hydrateLeaveConfig(true);
    };
    const handleSnapshotsChanged = () => {
      setAdjustmentsTick((v) => v + 1);
      void hydrateLeaveConfig(true);
    };
    const handleAdjustmentsChanged = () => {
      setInitialLeaveAllocations(readCachedInitialLeaveAllocations());
      setLeaveBalanceAdjustments(readCachedLeaveBalanceAdjustments());
      setAdjustmentsTick((v) => v + 1);
      void hydrateLeaveConfig(true);
    };
    const handleWorkflowChanged = () => {
      setLeaveWorkflowTick((v) => v + 1);
    };
    if (typeof window !== 'undefined') {
      window.addEventListener(LEAVE_TYPES_UPDATED_EVENT, handleTypesChanged);
      window.addEventListener(LEAVE_SNAPSHOTS_UPDATED_EVENT, handleSnapshotsChanged);
      window.addEventListener(LEAVE_ADJUSTMENTS_UPDATED_EVENT, handleAdjustmentsChanged);
      window.addEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, handleWorkflowChanged);
    }
    return () => {
      active = false;
      if (typeof window !== 'undefined') {
        window.removeEventListener(LEAVE_TYPES_UPDATED_EVENT, handleTypesChanged);
        window.removeEventListener(LEAVE_SNAPSHOTS_UPDATED_EVENT, handleSnapshotsChanged);
        window.removeEventListener(LEAVE_ADJUSTMENTS_UPDATED_EVENT, handleAdjustmentsChanged);
        window.removeEventListener(LEAVE_WORKFLOW_UPDATED_EVENT, handleWorkflowChanged);
      }
    };
  }, [staff.id]);

  // Hydrate persisted birthday_wishes for this staff member when they have a Supabase UUID
  useEffect(() => {
    let active = true;
    const loadCloudWishes = async () => {
      if (!staff.id || !isValidPocketBaseId(staff.id)) {
        setCloudWishes([]);
        return;
      }
      setLoadingWishes(true);
      try {
        const { items, error } = await safePbGetPage<any>('birthday_wishes', 1, 20, {
          filter: `celebrant_id="${escapePbFilterValue(staff.id)}"`,
          sort: '-created',
        });

        if (!active || error || !Array.isArray(items)) return;

        setCloudWishes(
          items.slice(0, 10).map((row: any) => ({
            id: String(row.id),
            sender: 'Firm Colleague',
            message: String(row.message || ''),
            createdAt: row.created_at || row.created
              ? new Date(row.created_at || row.created).toLocaleDateString('en-GB', {
                  day: 'numeric',
                  month: 'short',
                })
              : 'Recent',
          }))
        );
      } catch {
        // gracefully fall back to passed local wishes
      } finally {
        if (active) setLoadingWishes(false);
      }
    };

    void loadCloudWishes();
    return () => {
      active = false;
    };
  }, [staff.id]);

  // Combined deduplicated wish log
  const combinedWishes = useMemo(() => {
    const seen = new Set<string>();
    const list: WorkspaceWishItem[] = [];
    [...wishes, ...cloudWishes].forEach((item) => {
      const key = `${item.id}:${item.message.trim().toLowerCase()}`;
      if (!seen.has(key) && item.message.trim()) {
        seen.add(key);
        list.push(item);
      }
    });
    return list;
  }, [wishes, cloudWishes]);

  // 1. Cases & Matters handled by / assigned to this staff member (IDs + name/email + aliases)
  const pbAuthRecord = isPersonalMode
    ? ((pb?.authStore?.record as Record<string, any> | null) ?? null)
    : null;
  const pbAuthUserId = String(pbAuthRecord?.id || '').trim();
  const pbAuthUserEmail = String(pbAuthRecord?.email || '').trim().toLowerCase();
  const pbAuthUserName = String(pbAuthRecord?.name || pbAuthRecord?.full_name || '').trim();
  const staffCaseIdentity = useMemo<StaffCaseIdentity>(
    () => ({
      id: staff.id,
      employeeId: staff.employeeId || (staff.isUuid ? staff.id : undefined),
      userId: staff.userId || pbAuthUserId || (isPersonalMode ? effectiveUser?.id : undefined),
      name: staff.name,
      email: staff.email || (isPersonalMode ? effectiveUser?.email || pbAuthUserEmail : undefined),
      aliases: staff.aliases,
    }),
    [
      staff.id,
      staff.employeeId,
      staff.isUuid,
      staff.userId,
      staff.name,
      staff.email,
      staff.aliases,
      pbAuthUserId,
      pbAuthUserEmail,
      isPersonalMode,
      effectiveUser?.id,
      effectiveUser?.email,
    ]
  );

  const requisitionStaffIdentity = useMemo<RequisitionStaffIdentity>(
    () => ({
      ...staffCaseIdentity,
      ids: [
        staff.id,
        staff.employeeId,
        staff.userId,
        pbAuthUserId,
        isPersonalMode ? effectiveUser?.id : undefined,
        isPersonalMode ? (effectiveUser as any)?.employeeId : undefined,
        isPersonalMode ? (effectiveUser as any)?.employee_id : undefined,
      ],
      emails: [
        staff.email,
        isPersonalMode ? effectiveUser?.email : undefined,
        pbAuthUserEmail,
      ],
      aliases: [
        ...(Array.isArray(staff.aliases) ? staff.aliases : []),
        isPersonalMode ? effectiveUser?.name : undefined,
        pbAuthUserName,
      ],
    }),
    [
      staffCaseIdentity,
      staff.id,
      staff.employeeId,
      staff.userId,
      staff.email,
      staff.aliases,
      pbAuthUserId,
      pbAuthUserEmail,
      pbAuthUserName,
      isPersonalMode,
      effectiveUser,
    ]
  );

  const staffCases = useMemo(() => {
    return cases.filter((c) => caseMatchesStaffMember(c, staffCaseIdentity));
  }, [cases, staffCaseIdentity]);

  const activeStaffCases = useMemo(() => staffCases.filter((c) => !isCaseClosed(c)), [staffCases]);
  const closedStaffCases = useMemo(() => staffCases.filter((c) => isCaseClosed(c)), [staffCases]);

  const staffCaseIdSet = useMemo(() => new Set(staffCases.map((c) => c.id)), [staffCases]);

  // 4 & 5. Hearings split into Upcoming vs Completed / Closed
  const { upcomingHearings, completedHearings } = useMemo(() => {
    const staffHearings: CourtHearing[] = hearings.filter((h) =>
      hearingMatchesStaffMember(h, staffCaseIdentity, staffCaseIdSet)
    );

    const todayIso = getTodayEatDateKey();
    const upcoming: Array<{
      id: string;
      suitNumber: string;
      caseTitle: string;
      date: string;
      time: string;
      court: string;
      purpose: string;
      status: string;
      linkedCase?: CaseItem;
    }> = [];

    const completed: Array<{
      id: string;
      suitNumber: string;
      caseTitle: string;
      date: string;
      court: string;
      summary: string;
      status: string;
      linkedCase?: CaseItem;
    }> = [];

    const coveredCaseDates = new Set<string>();

    staffHearings.forEach((h) => {
      const linkedCase = cases.find((c) => c.id === h.caseId || c.suitNumber === h.suitNumber);
      const isDone = h.status === 'Completed' || (linkedCase ? isCaseClosed(linkedCase) : false);
      coveredCaseDates.add(`${h.caseId}:${h.hearingDate}`);

      if (isDone) {
        completed.push({
          id: h.id,
          suitNumber: h.suitNumber || linkedCase?.suitNumber || 'Matter',
          caseTitle: h.caseTitle || linkedCase?.title || 'Court Hearing',
          date: h.hearingDate,
          court: h.courtName || h.division || 'High Court',
          summary: h.courtNotes || h.hearingPurpose || 'Hearing concluded',
          status: 'Completed',
          linkedCase,
        });
      } else {
        upcoming.push({
          id: h.id,
          suitNumber: h.suitNumber || linkedCase?.suitNumber || 'Matter',
          caseTitle: h.caseTitle || linkedCase?.title || 'Scheduled Appearance',
          date: h.hearingDate,
          time: h.hearingTime || '09:00',
          court: h.courtName || h.division || 'High Court',
          purpose: h.hearingPurpose || 'Court Mention / Hearing',
          status: h.status || 'Scheduled',
          linkedCase,
        });
      }
    });

    // Also include upcoming nextHearingDate from assigned active cases if not already in hearings
    activeStaffCases.forEach((c) => {
      const nextDate = c.nextHearingDate || c.hearing_date;
      if (nextDate && !coveredCaseDates.has(`${c.id}:${nextDate}`)) {
        if (nextDate >= todayIso) {
          upcoming.push({
            id: `case-next-${c.id}`,
            suitNumber: c.suitNumber || c.firmRefNumber || 'Case File',
            caseTitle: c.title,
            date: nextDate,
            time: '09:00',
            court: c.court || c.division || 'High Court',
            purpose: c.nextHearingPurpose || c.stage || 'Scheduled Court Date',
            status: 'Scheduled',
            linkedCase: c,
          });
        }
      }
    });

    // Include closed/disposed assigned matters in Completed / Closed Hearings block
    closedStaffCases.forEach((c) => {
      const alreadyListed = completed.some((item) => item.linkedCase?.id === c.id);
      if (!alreadyListed) {
        completed.push({
          id: `closed-case-${c.id}`,
          suitNumber: c.suitNumber || c.firmRefNumber || 'Closed Matter',
          caseTitle: c.title,
          date: c.lastUpdated || c.filingDate || '',
          court: c.court || c.division || c.branchName || 'High Court',
          summary: c.stage || 'Disposed & Closed',
          status: 'Closed Matter',
          linkedCase: c,
        });
      }
    });

    upcoming.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
    completed.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

    return { upcomingHearings: upcoming, completedHearings: completed };
  }, [hearings, cases, activeStaffCases, closedStaffCases, staffCaseIdentity, staffCaseIdSet]);

  // 2. Staff-specific Leave Requests & Workflow Approvals
  const staffLeaves = useMemo(() => {
    const idCandidates = new Set(
      [staff.id, staff.employeeId, staff.userId]
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean)
    );
    const emailLower = normalizeToken(staff.email);
    return leaveRequests.filter((lr) => {
      const lrEmp = String(lr.employee_id || '').trim().toLowerCase();
      if (lrEmp && idCandidates.has(lrEmp)) return true;
      if (emailLower && normalizeToken(lr.employeeEmail) === emailLower) return true;
      if (matchesPerson(lr.employeeName, staff.name, staff.email)) return true;
      return false;
    });
  }, [leaveRequests, staff.id, staff.employeeId, staff.userId, staff.name, staff.email]);

  const staffWorkflowApprovals = useMemo(() => {
    return approvals.filter((a) => matchesPerson(a.requester, staff.name, staff.email));
  }, [approvals, staff.name, staff.email]);

  const unifiedApprovals = useMemo(() => {
    void leaveWorkflowTick;
    const items: Array<{
      id: string;
      kind: 'leave' | 'workflow';
      code: string;
      title: string;
      subtitle: string;
      status: 'Pending' | 'Approved' | 'Rejected' | 'Cancelled';
      badgeLabel?: string;
      stageLabel?: string;
      rejectionReason?: string | null;
      rawLeave?: WorkspaceLeaveItem;
      rawApproval?: ApprovalWorkflowItem;
    }> = [];

    staffLeaves.forEach((lr) => {
      const breakdown = calculateUgandaLeaveBreakdown(
        lr.start_date,
        lr.end_date,
        configuredHolidays
      );
      const workingDays = breakdown.workingDays;
      const exclusionsClause = formatLeaveExclusionsClause(
        breakdown.weekendDays,
        breakdown.excludedHolidays
      );
      const display = getLeaveDisplayStatus(lr);
      const approverName = getLeaveAssignedApproverName(
        display.meta,
        lr.finalApproverName || lr.level1ApproverName || null
      );
      const matchedPolicy = matchLeaveTypePolicy(lr.leave_type, leaveTypePolicies);
      const primaryYear = Number(String(lr.start_date || '').slice(0, 4)) || currentEatYear;
      const yearSummary = buildLeaveBalanceReport({
        year: primaryYear,
        employees: [
          {
            id: staff.id,
            user_id: staff.userId || null,
            full_name: staff.name,
            email: staff.email,
            department: staff.department || staff.branchName,
            job_title: staff.roleTitle,
          },
        ],
        leaveRequests: staffLeaves,
        leaveTypes: leaveTypePolicies,
        snapshots: staffSnapshots,
        initialAllocations: initialLeaveAllocations,
        adjustments: leaveBalanceAdjustments,
        configuredHolidays,
      });
      const matchedBalanceRow =
        yearSummary.rows.find((row) =>
          matchedPolicy
            ? row.leaveTypeCode === matchedPolicy.code
            : row.leaveTypeName.toLowerCase() === lr.leave_type.toLowerCase()
        ) || null;
      const splitByYear = splitLeaveWorkingDaysByYear(
        lr.start_date,
        lr.end_date,
        configuredHolidays
      );
      const daysInPrimaryYear = splitByYear[primaryYear] ?? workingDays;
      const totalPendingImpact =
        display.statusBucket === 'Pending'
          ? Math.max(daysInPrimaryYear, matchedBalanceRow?.pendingDays ?? 0)
          : matchedBalanceRow?.pendingDays ?? 0;
      const projectedRemainingDays = matchedBalanceRow
        ? Math.max(0, matchedBalanceRow.remainingDays - totalPendingImpact)
        : null;
      const updatedRemainingDays = matchedBalanceRow
        ? Math.max(0, matchedBalanceRow.remainingDays)
        : null;
      const statusMessage = buildHrisLeaveStatusMessage({
        statusBucket: display.statusBucket,
        approverName,
        projectedRemainingDays,
        updatedRemainingDays,
        declineReason: lr.rejectionReason || display.meta.rejectionReason || null,
        cancellationReason: lr.cancellationReason || display.meta.cancellationReason || null,
      });
      items.push({
        id: `lv-${lr.id}`,
        kind: 'leave',
        code: lr.leave_type,
        title: `${formatCalendarDateReadable(lr.start_date)} – ${formatCalendarDateReadable(
          lr.end_date
        )} · ${workingDays} day${workingDays === 1 ? '' : 's'} requested${
          exclusionsClause ? ` ${exclusionsClause}` : ''
        }`,
        subtitle: extractCleanLeaveReason(lr.reason) || 'Leave request submitted via staff portal',
        status: display.statusBucket,
        badgeLabel: display.badgeLabel,
        stageLabel: statusMessage,
        rejectionReason: null,
        rawLeave: lr,
      });
    });

    staffWorkflowApprovals.forEach((apr) => {
      items.push({
        id: `apr-${apr.id}`,
        kind: 'workflow',
        code: `${apr.code} · ${apr.category}`,
        title: apr.title,
        subtitle: `${apr.amountOrDetail} · ${apr.submittedAt}`,
        status: apr.status,
        rawApproval: apr,
      });
    });

    return items;
  }, [
    staffLeaves,
    staffWorkflowApprovals,
    configuredHolidays,
    leaveWorkflowTick,
    leaveTypePolicies,
    staffSnapshots,
    currentEatYear,
    adjustmentsTick,
    staff.id,
    staff.userId,
    staff.name,
    staff.email,
    staff.department,
    staff.branchName,
    staff.roleTitle,
  ]);

  // 6. Assigned Tasks for this staff member
  const staffTasks = useMemo(() => {
    return tasks.filter(
      (t) =>
        matchesPerson(t.assignee, staff.name, staff.email) ||
        (t.assigneeEmail && normalizeToken(t.assigneeEmail) === normalizeToken(staff.email))
    );
  }, [tasks, staff.name, staff.email]);

  const openTasksCount = useMemo(
    () => staffTasks.filter((t) => t.status !== 'Completed').length,
    [staffTasks]
  );

  // Personal Cash Requisitions belonging to this staff member (Pending Approval first)
  const staffRequisitions = useMemo(() => {
    const statusOrder: Record<RequisitionStatus, number> = {
      'Pending Approval': 0,
      Approved: 1,
      Declined: 2,
      Canceled: 3,
    };
    return requisitions
      .filter((req) => requisitionBelongsToStaff(req, requisitionStaffIdentity))
      .sort((a, b) => {
        const orderDiff =
          (statusOrder[resolveRequisitionItemStatus(a)] ?? 9) -
          (statusOrder[resolveRequisitionItemStatus(b)] ?? 9);
        if (orderDiff !== 0) return orderDiff;
        return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
      });
  }, [requisitions, requisitionStaffIdentity]);

  const currentRequisitionApprovalActor = useMemo(
    () => ({
      id: (isPersonalMode ? effectiveUser?.id : staff.userId || staff.id) || pbAuthUserId || null,
      userId:
        (isPersonalMode ? effectiveUser?.id : staff.userId) ||
        staff.userId ||
        pbAuthUserId ||
        null,
      employeeId:
        staff.employeeId ||
        (isPersonalMode
          ? (effectiveUser as any)?.employeeId || (effectiveUser as any)?.employee_id
          : null) ||
        null,
      email:
        (isPersonalMode ? effectiveUser?.email : staff.email) ||
        staff.email ||
        pbAuthUserEmail ||
        null,
      name:
        (isPersonalMode ? effectiveUser?.name : staff.name) ||
        staff.name ||
        pbAuthUserName ||
        null,
      role:
        (isPersonalMode ? effectiveUser?.role || pbAuthRecord?.role : staff.role) ||
        staff.role ||
        null,
      roleId:
        (isPersonalMode
          ? (effectiveUser as any)?.roleId ||
            (effectiveUser as any)?.role_id ||
            pbAuthRecord?.role_id
          : null) || null,
      roleTitle:
        (isPersonalMode
          ? (effectiveUser as any)?.roleTitle ||
            (effectiveUser as any)?.role_title ||
            pbAuthRecord?.role_title ||
            (effectiveUser as any)?.title
          : null) ||
        staff.roleTitle ||
        null,
      jobTitle:
        (isPersonalMode
          ? (effectiveUser as any)?.jobTitle ||
            (effectiveUser as any)?.job_title ||
            pbAuthRecord?.job_title
          : null) || null,
      isSuperAdmin: Boolean(
        isPersonalMode && ((effectiveUser as any)?.isSuperAdmin || pbAuthRecord?.is_super_admin)
      ),
      isApproverRole: isCashApprover,
      directoryUsers: availableUsers,
    }),
    [
      isPersonalMode,
      effectiveUser,
      pbAuthRecord,
      staff.userId,
      staff.id,
      staff.employeeId,
      staff.email,
      staff.name,
      staff.role,
      staff.roleTitle,
      pbAuthUserId,
      pbAuthUserEmail,
      pbAuthUserName,
      isCashApprover,
      availableUsers,
    ]
  );

  const assignedPendingRequisitions = useMemo(() => {
    if (!isPersonalMode && !staff.isCurrentUser) return [] as CashRequisitionItem[];
    return requisitions
      .filter(
        (req) =>
          resolveRequisitionItemStatus(req) === 'Pending Approval' &&
          !requisitionBelongsToStaff(req, requisitionStaffIdentity) &&
          (isUserInRequisitionApprovalProcess(req, currentRequisitionApprovalActor) ||
            (isCashApprover && canUserApproveRequisition(req, currentRequisitionApprovalActor)))
      )
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  }, [
    isPersonalMode,
    staff.isCurrentUser,
    requisitions,
    requisitionStaffIdentity,
    currentRequisitionApprovalActor,
    isCashApprover,
  ]);

  const canAccessApprovals = hasBaseApprovalsAccess || assignedPendingRequisitions.length > 0;
  const showApprovalsNav = Boolean(hasRequisitionParityAccess);

  const handleAssignedRequisitionDecision = async (
    req: CashRequisitionItem,
    action: 'Approved' | 'Declined'
  ) => {
    const note = (assignedDecisionNotes[req.id] || '').trim();
    if (action === 'Declined' && !note) {
      setAssignedDecisionErrors((prev) => ({
        ...prev,
        [req.id]: 'Please provide a decline reason.',
      }));
      return;
    }
    setAssignedDecisionErrors((prev) => {
      const next = { ...prev };
      delete next[req.id];
      return next;
    });
    setDecidingAssignedReqId(req.id);
    try {
      if (onDecideRequisition) {
        const result = await onDecideRequisition(req, action, note);
        if (result === null || result === false) return;
      } else {
        const pbRes = await updateRequisitionStatusInPocketBase(
          req,
          action,
          note,
          effectiveUser?.name || staff.name,
          staff.roleTitle
        );
        if (!pbRes.ok || !pbRes.requisition) {
          showCleanMessage(
            pbRes.error || `Unable to update ${req.referenceCode}.`,
            'warning'
          );
          return;
        }
        setFallbackRequisitions((prev) => {
          const next = prev.map((item) => (item.id === req.id ? pbRes.requisition! : item));
          saveLocalRequisitions(next);
          return next;
        });
        showCleanMessage(`${req.referenceCode} marked as ${action}.`, 'success');
      }
      setAssignedDecisionNotes((prev) => {
        const next = { ...prev };
        delete next[req.id];
        return next;
      });
    } finally {
      setDecidingAssignedReqId(null);
    }
  };

  const requisitionCounts = useMemo(() => {
    const commitments = computeRequisitionCommitments(staffRequisitions);
    return {
      total: staffRequisitions.length,
      inProgress: commitments.counts['Pending Approval'],
      approved: commitments.counts['Approved'],
      denied: commitments.counts['Declined'],
      withdrawn: commitments.counts['Canceled'],
      pendingCommitmentUgx: commitments.pendingCommitmentUgx,
      approvedUgx: commitments.approvedUgx,
    };
  }, [staffRequisitions]);

  const filteredStaffRequisitions = useMemo(
    () =>
      staffRequisitions.filter((req) =>
        matchesRequisitionStatusFilter(req, requisitionStatusFilter)
      ),
    [staffRequisitions, requisitionStatusFilter]
  );

  const approvedStaffRequisitions = useMemo(
    () =>
      staffRequisitions.filter(
        (req) => resolveRequisitionItemStatus(req) === 'Approved'
      ),
    [staffRequisitions]
  );

  const handleManualRequisitionsRefresh = async () => {
    if (refreshingReqs) return;
    setRefreshingReqs(true);
    try {
      if (onRefreshRequisitions) {
        await onRefreshRequisitions();
      } else {
        const remote = await fetchRequisitionsFromPocketBase({
          requesterId: staff.userId || staff.id,
          requesterIds: [staff.userId, staff.id, staff.employeeId, pbAuthUserId],
          requesterEmail: staff.email || pbAuthUserEmail,
          requesterName: staff.name || pbAuthUserName,
        });
        if (remote !== null) {
          setFallbackRequisitions(remote);
        }
      }
    } finally {
      setRefreshingReqs(false);
    }
  };

  const handleConfirmWithdrawRequisition = async (req: CashRequisitionItem) => {
    const currentStatus = resolveRequisitionItemStatus(req);
    if (currentStatus !== 'Pending Approval') {
      showCleanMessage(
        currentStatus === 'Approved'
          ? 'Approved requisitions cannot be withdrawn, edited, or deleted. Only pending requests can be withdrawn.'
          : 'Only pending requisitions can be withdrawn.',
        'warning'
      );
      setWithdrawingReqTarget(null);
      setWithdrawReqReasonDraft('');
      return;
    }
    const reason = withdrawReqReasonDraft.trim() || 'Withdrawn by requester.';
    setSubmittingWithdrawReqId(req.id);
    try {
      if (onWithdrawRequisition) {
        const result = await onWithdrawRequisition(req, reason);
        if (result === null || result === false) return;
      } else {
        const pbRes = await updateRequisitionStatusInPocketBase(
          req,
          'Canceled',
          reason,
          staff.name,
          staff.roleTitle
        );
        if (!pbRes.ok || !pbRes.requisition) {
          showCleanMessage(
            pbRes.error || `Unable to withdraw ${req.referenceCode}.`,
            'warning'
          );
          return;
        }
        setFallbackRequisitions((prev) => {
          const next = prev.map((item) => (item.id === req.id ? pbRes.requisition! : item));
          saveLocalRequisitions(next);
          return next;
        });
        showCleanMessage(`${req.referenceCode} withdrawn.`, 'warning');
      }
      setWithdrawingReqTarget(null);
      setWithdrawReqReasonDraft('');
    } finally {
      setSubmittingWithdrawReqId(null);
    }
  };

  // Firm-wide requisition metrics (for finance_assistant header tile)
  const firmRequisitionCommitments = useMemo(
    () => computeRequisitionCommitments(requisitions),
    [requisitions]
  );

  const firmWideCaseStatistics = useMemo(() => {
    const totalMatters = cases.length;
    const closedMatters = cases.filter((c) => isCaseClosed(c)).length;
    const activeMatters = Math.max(0, totalMatters - closedMatters);
    const branchSummaryMap = new Map<
      string,
      { branchName: string; totalMatters: number; activeMatters: number; closedMatters: number }
    >();

    if (Array.isArray(branches)) {
      for (const b of branches) {
        if (!b?.name) continue;
        branchSummaryMap.set(b.name, {
          branchName: b.name,
          totalMatters: 0,
          activeMatters: 0,
          closedMatters: 0,
        });
      }
    }

    for (const c of cases) {
      const bName = String(c.branchName || c.branch || 'Kampala Central (Head Office)').trim();
      const entry = branchSummaryMap.get(bName) || {
        branchName: bName,
        totalMatters: 0,
        activeMatters: 0,
        closedMatters: 0,
      };
      entry.totalMatters += 1;
      if (isCaseClosed(c)) {
        entry.closedMatters += 1;
      } else {
        entry.activeMatters += 1;
      }
      branchSummaryMap.set(bName, entry);
    }

    return {
      totalMatters,
      activeMatters,
      closedMatters,
      totalScheduledHearings: hearings.length,
      byBranch: Array.from(branchSummaryMap.values()).sort(
        (a, b) => b.totalMatters - a.totalMatters
      ),
    };
  }, [cases, branches, hearings.length]);

  const handleSubmitPersonalRequisition = async (
    input: CreateCashRequisitionInput
  ): Promise<boolean> => {
    if (onCreateRequisition) {
      const created = await onCreateRequisition(input);
      if (created) {
        setIsNewRequisitionOpen(false);
        return true;
      }
      return false;
    }
    const pbRes = await createRequisitionInPocketBase(input, requisitions);
    if (!pbRes.ok || !pbRes.requisition) {
      showCleanMessage(
        pbRes.error || 'Failed to submit requisition to PocketBase.',
        'warning'
      );
      return false;
    }
    const created = pbRes.requisition;
    setFallbackRequisitions((prev) => {
      const next = [created, ...prev.filter((item) => item.id !== created.id)];
      saveLocalRequisitions(next);
      return next;
    });
    setIsNewRequisitionOpen(false);
    showCleanMessage(
      `MK eRequisition ${created.referenceCode} submitted (${formatRequisitionMoney(
        created.totalAmount,
        'UGX'
      )}).`,
      'success'
    );
    return true;
  };

  // Ordered cases for personal view: active matters first (soonest hearing / most recent), then concluded
  const prioritizedStaffCases = useMemo(
    () => sortCasesForStaffWorkspace(staffCases),
    [staffCases]
  );

  const visiblePersonalCases = useMemo(
    () => prioritizedStaffCases.slice(0, 5),
    [prioritizedStaffCases]
  );

  const handleViewAllPersonalCases = () => {
    navigateToRoute('catalogue', {
      branchId: 'all',
      staffFilter: staffCaseIdentity,
    });
  };

  // Birthday milestone calculation
  const birthdayMeta = useMemo(() => computeBirthdayMeta(staff.dateOfBirth), [staff.dateOfBirth]);

  // Available years & per-leave-type balance summary for this staff member (current + past years)
  const availableLeaveYears = useMemo(
    () => getAvailableLeaveReportYears(staffLeaves, currentEatYear, staffSnapshots),
    [staffLeaves, currentEatYear, staffSnapshots]
  );

  const staffLeaveYearSummary = useMemo(() => {
    void adjustmentsTick;
    return buildLeaveBalanceReport({
      year: selectedLeaveYear,
      employees: [
        {
          id: staff.id,
          user_id: staff.userId || null,
          full_name: staff.name,
          email: staff.email,
          department: staff.department || staff.branchName,
          job_title: staff.roleTitle,
        },
      ],
      leaveRequests: staffLeaves,
      leaveTypes: leaveTypePolicies,
      snapshots: staffSnapshots,
      initialAllocations: initialLeaveAllocations,
      adjustments: leaveBalanceAdjustments,
      configuredHolidays,
    });
  }, [
    adjustmentsTick,
    selectedLeaveYear,
    staff.id,
    staff.userId,
    staff.name,
    staff.email,
    staff.department,
    staff.branchName,
    staff.roleTitle,
    staffLeaves,
    leaveTypePolicies,
    staffSnapshots,
    initialLeaveAllocations,
    leaveBalanceAdjustments,
    configuredHolidays,
  ]);

  const staffAdjustmentsForYear = useMemo<LeaveBalanceAdjustmentRecord[]>(() => {
    void adjustmentsTick;
    const candidateKeys = [staff.id, staff.employeeId || '', staff.userId || '', staff.email].filter(
      Boolean
    );
    return getMatchingLeaveAdjustments(
      leaveBalanceAdjustments,
      candidateKeys,
      selectedLeaveYear
    );
  }, [adjustmentsTick, leaveBalanceAdjustments, staff.id, staff.employeeId, staff.userId, staff.email, selectedLeaveYear]);

  const selectedYearAnnualRow = useMemo(
    () =>
      staffLeaveYearSummary.rows.find((r) => r.leaveTypeCode === 'annual') ||
      staffLeaveYearSummary.rows[0] ||
      null,
    [staffLeaveYearSummary.rows]
  );

  const leavesForSelectedYear = useMemo(
    () =>
      staffLeaves.filter((lr) =>
        doesLeaveOverlapYear(lr.start_date, lr.end_date, selectedLeaveYear)
      ),
    [staffLeaves, selectedLeaveYear]
  );

  const personalLeaveCounts = useMemo(() => {
    void leaveWorkflowTick;
    let pending = 0;
    let approved = 0;
    let rejected = 0;
    let cancelled = 0;
    for (const lr of leavesForSelectedYear) {
      const bucket = getLeaveDisplayStatus(lr).statusBucket;
      if (bucket === 'Pending') pending += 1;
      else if (bucket === 'Approved') approved += 1;
      else if (bucket === 'Rejected') rejected += 1;
      else if (bucket === 'Cancelled') cancelled += 1;
    }
    return {
      all: leavesForSelectedYear.length,
      pending,
      approved,
      rejected,
      cancelled,
    };
  }, [leavesForSelectedYear, leaveWorkflowTick]);

  const filteredLeavesForSelectedYear = useMemo(() => {
    void leaveWorkflowTick;
    if (personalLeaveStatusTab === 'ALL') return leavesForSelectedYear;
    return leavesForSelectedYear.filter(
      (lr) => getLeaveDisplayStatus(lr).statusBucket === personalLeaveStatusTab
    );
  }, [leavesForSelectedYear, personalLeaveStatusTab, leaveWorkflowTick]);

  const displayedEntitlement =
    selectedYearAnnualRow?.totalEntitlement ?? staff.annualEntitlement;
  const displayedUsed =
    selectedLeaveYear === currentEatYear
      ? staff.usedLeaveDays
      : selectedYearAnnualRow?.approvedDays ?? 0;
  const displayedPending =
    selectedLeaveYear === currentEatYear
      ? staff.pendingLeaveDays
      : selectedYearAnnualRow?.pendingDays ?? 0;
  const displayedRemaining =
    selectedLeaveYear === currentEatYear
      ? selectedYearAnnualRow
        ? Math.max(0, displayedEntitlement - displayedUsed)
        : staff.leaveRemaining
      : selectedYearAnnualRow?.remainingDays ?? displayedEntitlement;
  const displayedRemainingAfterPending = Math.max(0, displayedRemaining - displayedPending);

  const activeLeaveRestriction = useMemo(() => {
    void leaveWorkflowTick;
    return checkActiveLeaveRequestRestriction({
      requester: {
        id: staff.id,
        userId: staff.userId || null,
        employeeId: staff.employeeId || staff.id,
        email: staff.email,
        name: staff.name,
      },
      leaveRequests: staffLeaves,
      isSelf: isPersonalMode || Boolean(staff.isCurrentUser),
      subjectName: staff.name,
    });
  }, [
    leaveWorkflowTick,
    staff.id,
    staff.userId,
    staff.employeeId,
    staff.email,
    staff.name,
    staff.isCurrentUser,
    staffLeaves,
    isPersonalMode,
  ]);

  const handleSaveAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    const parsedDays = Number(adjustDaysInput);
    if (!Number.isFinite(parsedDays) || parsedDays <= 0) {
      showCleanMessage('Enter a valid positive number of working days to adjust.', 'warning');
      return;
    }
    const cleanReason = adjustReason.trim();
    if (!cleanReason) {
      showCleanMessage('A reason is required for every leave balance adjustment.', 'warning');
      return;
    }
    const deltaDays =
      adjustDirection === 'increase' ? Math.round(parsedDays) : -Math.round(parsedDays);
    const policy = leaveTypePolicies.find((t) => t.code === adjustLeaveTypeCode);

    setSavingAdjustment(true);
    try {
      const res = await recordSuperAdminLeaveAdjustment({
        employeeId: staff.id,
        employeeEmail: staff.email,
        employeeName: staff.name,
        year: selectedLeaveYear,
        leaveTypeCode: adjustLeaveTypeCode,
        leaveTypeName: policy?.name || adjustLeaveTypeCode,
        deltaDays,
        reason: cleanReason,
        adjustedById: effectiveUser?.id || 'super-admin',
        adjustedByName: effectiveUser?.name || 'Super Admin',
        adjustedByEmail: effectiveUser?.email || '',
      });
      if (!res.success) {
        showCleanMessage(res.error || 'Could not record balance adjustment.', 'error');
        return;
      }
      setAdjustmentsTick((v) => v + 1);
      setIsAdjustModalOpen(false);
      setAdjustReason('');
      showCleanMessage(
        `Adjusted ${staff.name}'s ${policy?.name || adjustLeaveTypeCode} balance by ${
          deltaDays > 0 ? `+${deltaDays}` : deltaDays
        } working day(s).`,
        'success'
      );
    } finally {
      setSavingAdjustment(false);
    }
  };

  // Leave progress styling
  const leavePct =
    displayedEntitlement > 0
      ? Math.min(100, Math.max(0, Math.round((displayedRemaining / displayedEntitlement) * 100)))
      : 0;
  const leaveBarColor =
    leavePct >= 50
      ? 'bg-[#0070F2] dark:bg-[#4DB1FF]'
      : leavePct >= 20
      ? 'bg-[#C35500] dark:bg-[#FFAC4B]'
      : 'bg-[#AA0808] dark:bg-[#FF7A7A]';
  const leaveAccentColor =
    leavePct >= 50
      ? 'text-[#0070F2] dark:text-[#4DB1FF]'
      : leavePct >= 20
      ? 'text-[#C35500] dark:text-[#FFAC4B]'
      : 'text-[#AA0808] dark:text-[#FF7A7A]';

  const handleSubmitWish = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = wishDraft.trim();
    if (!cleaned) return;
    setSendingWish(true);
    try {
      if (onSendWish) {
        await onSendWish(cleaned);
      } else {
        // Standalone fallback persistence via PocketBase
        if (staff.id && isValidPocketBaseId(staff.id)) {
          const senderUuid =
            effectiveUser?.id && isValidPocketBaseId(String(effectiveUser.id))
              ? String(effectiveUser.id)
              : null;
          await safePbCreate('birthday_wishes', {
            celebrant_id: staff.id,
            sender_id: senderUuid,
            message: cleaned,
            wish_year: new Date().getFullYear(),
          });
        }
        setCloudWishes((prev) => [
          {
            id: `wish-${Date.now()}`,
            sender: effectiveUser?.name || 'Colleague',
            message: cleaned,
            createdAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          },
          ...prev,
        ]);
        showCleanMessage(`Birthday wish sent to ${staff.name}!`, 'success');
      }
      setWishDraft('');
    } finally {
      setSendingWish(false);
    }
  };

  if (isPersonalMode) {
    const personalTabs: Array<{
      id: 'overview' | 'leaves' | 'requisitions' | 'cases' | 'milestones';
      label: string;
      badge?: number;
      badgeTone?: 'amber' | 'neutral';
    }> = [
      { id: 'overview', label: 'Overview' },
      {
        id: 'leaves',
        label: 'Leave Requests',
        badge: personalLeaveCounts.pending > 0 ? personalLeaveCounts.pending : personalLeaveCounts.all,
        badgeTone: personalLeaveCounts.pending > 0 ? 'amber' : 'neutral',
      },
      {
        id: 'requisitions',
        label: 'Requisitions',
        badge:
          requisitionCounts.inProgress + assignedPendingRequisitions.length > 0
            ? requisitionCounts.inProgress + assignedPendingRequisitions.length
            : requisitionCounts.total,
        badgeTone:
          requisitionCounts.inProgress + assignedPendingRequisitions.length > 0
            ? 'amber'
            : 'neutral',
      },
      {
        id: 'cases',
        label: isOnlyFinanceAssistant ? 'Firm Statistics' : 'Cases & Hearings',
        badge: isOnlyFinanceAssistant
          ? firmWideCaseStatistics.totalMatters
          : staffCases.length,
        badgeTone: 'neutral',
      },
      {
        id: 'milestones',
        label: 'Milestones & Wishes',
        badge: combinedWishes.length > 0 ? combinedWishes.length : undefined,
        badgeTone: 'neutral',
      },
    ];

    const renderAssignedRequisitionApprovalsSection = () => {
      if (assignedPendingRequisitions.length === 0) return null;
      const assignedTotalUgx = assignedPendingRequisitions.reduce(
        (sum, req) => sum + (Number(req.totalAmount || req.amount) || 0),
        0
      );
      return (
        <section className="bg-white dark:bg-[#1D232A] border border-[#FAD6A5] dark:border-amber-800/70 rounded-lg overflow-hidden shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
          <div className="px-5 py-4 border-b border-[#F3DFC1] dark:border-amber-900/50 bg-[#FFFBF2] dark:bg-amber-950/20 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <ClipboardCheck className="w-4 h-4 text-[#C35500] dark:text-amber-400 shrink-0" />
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-[#1D2D3E] dark:text-[#EAECEE] truncate">
                  Pending Requisition Approvals
                </h2>
                <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
                  {assignedPendingRequisitions.length} awaiting your review ·{' '}
                  {formatRequisitionMoney(assignedTotalUgx, 'UGX')}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {showApprovalsNav && (
                <button
                  type="button"
                  onClick={() => setActiveTab('approvals')}
                  className="inline-flex items-center gap-1 h-7 px-2.5 py-0.5 rounded-[4px] border border-[#D9DFE6] dark:border-[#374350] bg-white dark:bg-[#171C22] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40 text-[11px] font-semibold text-[#0070F2] dark:text-[#4DB1FF] cursor-pointer"
                >
                  <span>Open Approvals Queue</span>
                  <ExternalLink className="w-3 h-3" />
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleManualRequisitionsRefresh()}
                disabled={refreshingReqs}
                title="Sync pending approvals from PocketBase"
                className="inline-flex items-center gap-1 h-7 px-2.5 py-0.5 rounded-[4px] border border-[#D9DFE6] dark:border-[#374350] bg-white dark:bg-[#171C22] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40 text-[11px] font-semibold text-[#556B82] dark:text-[#A9B7C6] cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${refreshingReqs ? 'animate-spin' : ''}`} />
                <span>Sync</span>
              </button>
            </div>
          </div>

          <div className="divide-y divide-[#E5E8EC] dark:divide-[#2E3742]">
            {assignedPendingRequisitions.map((req) => {
              const summary = getRequisitionApprovalSummary(req);
              const isBusy = decidingAssignedReqId === req.id;
              const noteDraft = assignedDecisionNotes[req.id] || '';
              const errorText = assignedDecisionErrors[req.id];
              const canAction = canUserApproveRequisition(req, currentRequisitionApprovalActor);
              return (
                <div key={`assigned-req-${req.id}`} className="px-5 py-4 space-y-2.5">
                  <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2.5">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                        <span className="font-mono font-semibold text-[#0070F2] dark:text-[#4DB1FF]">
                          {req.referenceCode}
                        </span>
                        <span aria-hidden="true" className="text-[#BCC6D2] dark:text-slate-600">
                          ·
                        </span>
                        <span className="font-bold text-[#1D2D3E] dark:text-[#EAECEE] tabular-nums">
                          {formatRequisitionMoney(req.totalAmount || req.amount, req.currency)}
                        </span>
                        {req.dateRequired && (
                          <>
                            <span aria-hidden="true" className="text-[#BCC6D2] dark:text-slate-600">
                              ·
                            </span>
                            <span className="text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
                              Required: {req.dateRequired}
                            </span>
                          </>
                        )}
                      </div>
                      <p className="text-sm font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
                        {req.activityName || req.purpose}
                      </p>
                      <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2]">
                        Requested by{' '}
                        <span className="font-semibold text-[#1D2D3E] dark:text-[#D5DCE3]">
                          {req.requesterName || 'Staff Member'}
                        </span>
                        {req.branch ? ` · ${req.branch}` : ''}
                        {summary.stageSummary ? ` · ${summary.stageSummary}` : ''}
                      </p>
                    </div>
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#FFF4E5] dark:bg-amber-950/60 border border-[#FAD6A5] dark:border-amber-800/60 text-xs font-semibold text-[#C35500] dark:text-amber-300 whitespace-nowrap self-start">
                      <Clock className="w-3.5 h-3.5 shrink-0" />
                      <span>Pending Approval</span>
                    </span>
                  </div>

                  {canAction && (
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-1">
                      <input
                        type="text"
                        value={noteDraft}
                        onChange={(e) => {
                          const value = e.target.value;
                          setAssignedDecisionNotes((prev) => ({ ...prev, [req.id]: value }));
                          if (assignedDecisionErrors[req.id]) {
                            setAssignedDecisionErrors((prev) => {
                              const next = { ...prev };
                              delete next[req.id];
                              return next;
                            });
                          }
                        }}
                        placeholder="Optional approval note (required if declining)..."
                        className="flex-1 min-w-0 h-8 px-2.5 rounded-md border border-[#D9DFE6] dark:border-[#374350] bg-white dark:bg-[#171C22] text-xs text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:border-[#0070F2]"
                      />
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleAssignedRequisitionDecision(req, 'Approved')}
                          className="inline-flex items-center gap-1 h-8 px-3 rounded-md bg-[#188918] hover:bg-[#136E13] disabled:opacity-50 text-white text-xs font-semibold cursor-pointer transition"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>{isBusy ? 'Saving...' : 'Approve'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleAssignedRequisitionDecision(req, 'Declined')}
                          className="inline-flex items-center gap-1 h-8 px-3 rounded-md bg-[#AA0808] hover:bg-[#8A0606] disabled:opacity-50 text-white text-xs font-semibold cursor-pointer transition"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>Decline</span>
                        </button>
                      </div>
                    </div>
                  )}
                  {errorText && (
                    <p className="text-[11px] font-medium text-[#AA0808] dark:text-rose-400">
                      {errorText}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      );
    };

    const renderRequisitionStatusSection = () => (
      <section className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg overflow-hidden shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
        <div className="px-5 py-4 border-b border-[#E5E8EC] dark:border-[#2E3742]">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <Banknote className="w-4 h-4 text-[#0070F2] dark:text-[#4DB1FF] shrink-0" />
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-[#1D2D3E] dark:text-[#EAECEE] truncate">
                  Requisition Status
                </h2>
                <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
                  {requisitionCounts.total === 0
                    ? '0 requisitions submitted'
                    : `${requisitionCounts.inProgress} pending · ${requisitionCounts.approved} approved${
                        requisitionCounts.denied > 0 ? ` · ${requisitionCounts.denied} declined` : ''
                      }${
                        requisitionCounts.withdrawn > 0
                          ? ` · ${requisitionCounts.withdrawn} withdrawn`
                          : ''
                      }${
                        requisitionCounts.pendingCommitmentUgx > 0
                          ? ` · Pending ${formatRequisitionMoney(
                              requisitionCounts.pendingCommitmentUgx,
                              'UGX'
                            )}`
                          : ''
                      }`}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold">
              <select
                aria-label="Filter personal requisitions by status"
                value={requisitionStatusFilter}
                onChange={(e) =>
                  setRequisitionStatusFilter(e.target.value as RequisitionStatusFilterKey)
                }
                className="h-7 px-2.5 py-0.5 rounded-[4px] border border-[#D9DFE6] dark:border-[#374350] bg-white dark:bg-[#171C22] text-[#1D2D3E] dark:text-[#EAECEE] text-[11px] font-semibold focus:outline-none focus:border-[#0070F2] cursor-pointer tabular-nums"
              >
                {REQUISITION_STATUS_FILTER_TABS.map((tab) => {
                  const tabCount =
                    tab.key === 'All'
                      ? requisitionCounts.total
                      : tab.key === 'Pending Approval'
                      ? requisitionCounts.inProgress
                      : tab.key === 'Approved'
                      ? requisitionCounts.approved
                      : tab.key === 'Declined'
                      ? requisitionCounts.denied
                      : requisitionCounts.withdrawn;
                  const tabLabel = tab.key === 'Declined' ? 'Declined / Rejected' : tab.label;
                  return (
                    <option key={tab.key} value={tab.key}>
                      {tabLabel} ({tabCount})
                    </option>
                  );
                })}
              </select>

              <button
                type="button"
                onClick={() => void handleManualRequisitionsRefresh()}
                disabled={refreshingReqs}
                title="Sync requisitions from PocketBase"
                className="inline-flex items-center gap-1 h-7 px-2.5 py-0.5 rounded-[4px] border border-[#D9DFE6] dark:border-[#374350] bg-white dark:bg-[#171C22] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40 text-[#556B82] dark:text-[#A9B7C6] cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${refreshingReqs ? 'animate-spin' : ''}`} />
                <span>Sync</span>
              </button>
            </div>
          </div>
        </div>

        {staffRequisitions.length === 0 ? (
          <div className="p-8 text-center space-y-1.5">
            <Banknote className="w-7 h-7 text-slate-300 dark:text-slate-600 mx-auto" />
            <p className="text-sm font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
              No requisitions submitted yet
            </p>
            <p className="text-xs text-[#556B82] dark:text-[#8A9DB2]">
              Cash requisitions you submit appear here with their live approval level, status, and reviewer notes.
            </p>
          </div>
        ) : filteredStaffRequisitions.length === 0 ? (
          <div className="p-8 text-center space-y-2">
            <Banknote className="w-6 h-6 text-slate-300 dark:text-slate-600 mx-auto" />
            <p className="text-sm font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
              No requisitions match this status filter
            </p>
            <button
              type="button"
              onClick={() => setRequisitionStatusFilter('All')}
              className="text-xs font-semibold text-[#0070F2] dark:text-[#4DB1FF] hover:underline cursor-pointer"
            >
              Show all requests ({staffRequisitions.length})
            </button>
          </div>
        ) : (
          <div className="divide-y divide-[#E5E8EC] dark:divide-[#2E3742] max-h-[520px] overflow-y-auto">
            {filteredStaffRequisitions.map((req) => {
              const summary = getRequisitionApprovalSummary(req);
              const normalizedStatus = resolveRequisitionItemStatus(req);

              const statusBadgeStyle =
                normalizedStatus === 'Approved'
                  ? 'bg-[#EBF8EE] dark:bg-emerald-950/50 text-[#188918] dark:text-emerald-300 border-[#B7E4C0] dark:border-emerald-800/60'
                  : normalizedStatus === 'Declined'
                  ? 'bg-[#FFEFEF] dark:bg-rose-950/60 text-[#AA0808] dark:text-rose-300 border-[#F7B9B9] dark:border-rose-800/60'
                  : normalizedStatus === 'Canceled'
                  ? 'bg-[#F1F3F5] dark:bg-[#242C35] text-[#556B82] dark:text-[#A9B7C6] border-[#D9DFE6] dark:border-[#394553]'
                  : 'bg-[#FFF4E5] dark:bg-amber-950/60 text-[#C35500] dark:text-amber-300 border-[#FAD6A5] dark:border-amber-800/60';

              const StatusIcon =
                normalizedStatus === 'Approved'
                  ? CheckCircle2
                  : normalizedStatus === 'Declined'
                  ? XCircle
                  : normalizedStatus === 'Canceled'
                  ? Ban
                  : Clock;

              const canWithdrawThis = normalizedStatus === 'Pending Approval';
              const isWithdrawingThis =
                canWithdrawThis &&
                withdrawingReqTarget?.id === req.id &&
                withdrawingReqTarget.section === 'status';
              const standardTags = Array.from(
                new Set(
                  (req.budgetDetails || [])
                    .map((row) => String(row.standardItems || '').trim())
                    .filter(Boolean)
                )
              );

              return (
                <div key={req.id} className="px-5 py-3.5 space-y-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                        <span className="font-mono font-semibold text-[#0070F2] dark:text-[#4DB1FF]">
                          {req.referenceCode}
                        </span>
                        <span aria-hidden="true" className="text-[#BCC6D2] dark:text-slate-600">
                          ·
                        </span>
                        <span className="font-bold text-[#1D2D3E] dark:text-[#EAECEE] tabular-nums">
                          {formatRequisitionMoney(req.totalAmount || req.amount, req.currency)}
                        </span>
                        {req.caseRef && (
                          <>
                            <span aria-hidden="true" className="text-[#BCC6D2] dark:text-slate-600">
                              ·
                            </span>
                            <span className="font-mono text-[11px] text-[#556B82] dark:text-[#8A9DB2]">
                              {req.caseRef}
                            </span>
                          </>
                        )}
                      </div>
                      <p className="text-sm font-semibold text-[#1D2D3E] dark:text-[#EAECEE] leading-snug line-clamp-2">
                        {req.activityName || req.purpose}
                      </p>
                      <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
                        Submitted {req.createdAt}
                        {req.dateRequired ? ` · Date required: ${req.dateRequired}` : ''}
                        {req.branchName || req.branch ? ` · ${req.branchName || req.branch}` : ''}
                      </p>
                      {standardTags.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1 pt-0.5">
                          {standardTags.map((tag) => (
                            <span
                              key={tag}
                              className="inline-flex items-center px-1.5 py-0.5 rounded bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] text-[10px] font-medium text-[#556B82] dark:text-[#A9B7C6]"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {canWithdrawThis && !isWithdrawingThis && (
                        <button
                          type="button"
                          onClick={() => {
                            setWithdrawingReqTarget({ id: req.id, section: 'status' });
                            setWithdrawReqReasonDraft('');
                          }}
                          className="px-2 py-1 rounded-[4px] border border-[#D9DFE6] dark:border-[#374350] bg-white dark:bg-[#171C22] hover:bg-[#FFF2F2] hover:border-[#F7C4C4] hover:text-[#AA0808] dark:hover:bg-rose-950/30 dark:hover:text-rose-300 text-[#556B82] dark:text-slate-300 text-[11px] font-semibold transition cursor-pointer whitespace-nowrap"
                        >
                          Withdraw
                        </button>
                      )}
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] border text-[11px] font-semibold whitespace-nowrap ${statusBadgeStyle}`}
                      >
                        <StatusIcon className="w-3 h-3 shrink-0" />
                        <span>
                          {normalizedStatus === 'Canceled'
                            ? 'Withdrawn'
                            : normalizedStatus === 'Declined'
                            ? 'Declined'
                            : summary.statusLabel}
                        </span>
                      </span>
                    </div>
                  </div>

                  {/* Summary Line (single clean CC display, no duplicate badges) */}
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-md bg-[#F5F6F7]/80 dark:bg-[#171C22] border border-[#E5E8EC] dark:border-[#2E3742] text-[11px]">
                    <span className="font-semibold text-[#1D2D3E] dark:text-[#D5DCE3]">
                      {summary.stageSummary}
                      {summary.lastTimestamp ? ` · ${summary.lastTimestamp}` : ''}
                    </span>
                    {Array.isArray(req.notifiedRecipients) &&
                      req.notifiedRecipients.length > 0 && (
                        <span
                          title={summary.notifiedOnlySummary || undefined}
                          className="px-1.5 py-0.5 rounded-[3px] border bg-white dark:bg-[#1D232A] text-[#556B82] dark:text-[#8A9DB2] border-[#D9DFE6] dark:border-[#2E3742] font-mono text-[10px] font-semibold"
                        >
                          Notified Only ({req.notifiedRecipients.length})
                        </span>
                      )}
                  </div>

                  {/* Reviewer Notes / Decline or Withdrawal Reason (non-duplicated details only) */}
                  {(() => {
                    const rawReason = String(summary.latestApproverNote?.reason || '').trim();
                    const isRedundantApprovedNote =
                      normalizedStatus === 'Approved' && /^approved\.?$/i.test(rawReason);
                    if (!rawReason || isRedundantApprovedNote) return null;
                    return (
                      <div
                        className={`px-3 py-2 rounded-md border flex items-start gap-2 text-[11px] leading-relaxed ${
                          summary.isDenied
                            ? 'bg-[#FFEFEF]/60 dark:bg-rose-950/25 border-[#F7B9B9] dark:border-rose-900/60 text-[#7A0909] dark:text-rose-200'
                            : normalizedStatus === 'Canceled'
                            ? 'bg-[#F5F6F7] dark:bg-[#171C22] border-[#D9DFE6] dark:border-[#2E3742] text-[#556B82] dark:text-[#A9B7C6]'
                            : 'bg-[#F5F9FF] dark:bg-[#17212E] border-[#D9E6F7] dark:border-[#263B54] text-[#1D2D3E] dark:text-[#D5DCE3]'
                        }`}
                      >
                        <MessageSquareQuote className="w-3.5 h-3.5 text-[#0070F2] dark:text-[#4DB1FF] shrink-0 mt-0.5" />
                        <p className="min-w-0 line-clamp-2">{rawReason}</p>
                      </div>
                    );
                  })()}

                  {/* Inline Withdraw Confirmation (strictly Pending Approval only) */}
                  {canWithdrawThis && isWithdrawingThis && (
                    <div className="rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] bg-[#F5F6F7] dark:bg-[#171C22] p-3 space-y-2">
                      <p className="text-[11px] font-semibold text-[#1D2D3E] dark:text-slate-200">
                        Withdraw {req.referenceCode}? It will move to Withdrawn and be excluded from active pending commitments.
                      </p>
                      <input
                        type="text"
                        value={withdrawReqReasonDraft}
                        onChange={(e) => setWithdrawReqReasonDraft(e.target.value)}
                        placeholder="Optional reason for withdrawing..."
                        className="w-full h-8 px-2.5 rounded-md bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#374350] text-xs text-[#1D2D3E] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0070F2]/25"
                      />
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          disabled={submittingWithdrawReqId === req.id}
                          onClick={() => {
                            setWithdrawingReqTarget(null);
                            setWithdrawReqReasonDraft('');
                          }}
                          className="h-7 px-2.5 rounded-md border border-[#D9DFE6] dark:border-[#374350] bg-white dark:bg-[#1D232A] text-[11px] font-semibold text-[#556B82] dark:text-slate-300 cursor-pointer"
                        >
                          Keep Request
                        </button>
                        <button
                          type="button"
                          disabled={submittingWithdrawReqId === req.id}
                          onClick={() => void handleConfirmWithdrawRequisition(req)}
                          className="h-7 px-3 rounded-md bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                        >
                          {submittingWithdrawReqId === req.id
                            ? 'Withdrawing...'
                            : 'Confirm Withdraw'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    );

    const renderCasesOrFirmStatsSection = () =>
      isOnlyFinanceAssistant ? (
        <section className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg overflow-hidden shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
          <div className="px-4 py-3 border-b border-[#E5E8EC] dark:border-[#2E3742] flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <Building2 className="w-4 h-4 text-[#0070F2] dark:text-[#4DB1FF] shrink-0" />
              <div className="min-w-0">
                <h2 className="text-[14px] leading-[1.35] font-bold text-[#1D2D3E] dark:text-[#EAECEE] truncate">
                  Firm-Wide Statistics &amp; Branch Overview
                </h2>
                <p className="text-xs leading-[1.4] text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
                  {firmWideCaseStatistics.activeMatters} active · {firmWideCaseStatistics.closedMatters} concluded · All branches (No case record exposure)
                </p>
              </div>
            </div>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#EBF5FF] dark:bg-[#0070F2]/20 border border-[#B3D7FF] dark:border-[#0070F2]/40 text-[11px] font-semibold text-[#0057D2] dark:text-[#4DB1FF] shrink-0">
              Firm-Wide Scope
            </span>
          </div>

          <div className="p-4 space-y-4">
            <div className="grid grid-cols-3 gap-2.5">
              <div className="p-3 rounded-lg bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742]">
                <p className="text-[11px] font-medium text-[#556B82] dark:text-[#8A9DB2]">Total Firm Matters</p>
                <p className="text-lg font-bold text-[#1D2D3E] dark:text-[#EAECEE] mt-0.5 tabular-nums">
                  {firmWideCaseStatistics.totalMatters}
                </p>
              </div>
              <div className="p-3 rounded-lg bg-[#EBF8EE]/60 dark:bg-emerald-950/20 border border-[#B7E4C0] dark:border-emerald-900/50">
                <p className="text-[11px] font-medium text-[#188918] dark:text-emerald-300">Active Docket</p>
                <p className="text-lg font-bold text-[#1D2D3E] dark:text-[#EAECEE] mt-0.5 tabular-nums">
                  {firmWideCaseStatistics.activeMatters}
                </p>
              </div>
              <div className="p-3 rounded-lg bg-[#EBF5FF]/70 dark:bg-[#0070F2]/10 border border-[#B3D7FF] dark:border-[#0070F2]/30">
                <p className="text-[11px] font-medium text-[#0057D2] dark:text-[#4DB1FF]">Concluded</p>
                <p className="text-lg font-bold text-[#1D2D3E] dark:text-[#EAECEE] mt-0.5 tabular-nums">
                  {firmWideCaseStatistics.closedMatters}
                </p>
              </div>
            </div>

            {/* Branch Statistical Aggregates (No individual case details) */}
            <div className="space-y-1.5">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#556B82] dark:text-[#8A9DB2]">
                Branch Aggregate Statistics (Attached Branch: {staff.branchName})
              </p>
              <div className="divide-y divide-[#E5E8EC] dark:divide-[#2E3742] rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] max-h-[210px] overflow-y-auto">
                {firmWideCaseStatistics.byBranch.map((b) => (
                  <div
                    key={b.branchName}
                    className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
                  >
                    <span className="font-semibold text-[#1D2D3E] dark:text-[#EAECEE] truncate">
                      {b.branchName}
                    </span>
                    <span className="font-mono text-[11px] text-[#556B82] dark:text-[#8A9DB2] tabular-nums shrink-0">
                      {b.totalMatters} total · {b.activeMatters} active · {b.closedMatters} closed
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Conditional HR Management Access Status for Finance Assistant */}
            <div
              className={`p-3.5 rounded-lg border flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 ${
                adminFinanceOnLeaveNow
                  ? 'bg-[#EBF8EE]/70 dark:bg-emerald-950/30 border-[#B7E4C0] dark:border-emerald-800/60'
                  : 'bg-[#F5F6F7] dark:bg-[#171C22] border-[#D9DFE6] dark:border-[#2E3742]'
              }`}
            >
              <div className="flex items-start gap-2.5 min-w-0">
                {adminFinanceOnLeaveNow ? (
                  <UserCog className="w-4 h-4 text-[#188918] dark:text-emerald-400 shrink-0 mt-0.5" />
                ) : (
                  <Lock className="w-4 h-4 text-[#556B82] dark:text-[#8A9DB2] shrink-0 mt-0.5" />
                )}
                <div className="min-w-0 space-y-0.5">
                  <p className="text-xs font-bold text-[#1D2D3E] dark:text-[#EAECEE]">
                    {adminFinanceOnLeaveNow
                      ? 'HR Management Unlocked (Admin & Finance Assistant on Leave)'
                      : 'HR Management Locked (Active only when Admin & Finance Assistant is on Leave)'}
                  </p>
                  <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2]">
                    {adminFinanceOnLeaveNow
                      ? 'Acting delegation active: you have temporary access to HR Management while Admin & Finance Assistant is on leave.'
                      : 'Your Finance Assistant role has full firm-wide requisition approval and financial report access; HR Management unlocks automatically whenever Admin & Finance Assistant is on leave.'}
                  </p>
                </div>
              </div>
              {canOpenHrNow && (
                <button
                  type="button"
                  onClick={() => setActiveTab('hr')}
                  className="px-3 py-1.5 rounded-md bg-[#188918] hover:bg-[#136B13] text-white text-xs font-semibold transition cursor-pointer whitespace-nowrap shrink-0"
                >
                  Open HR Management
                </button>
              )}
            </div>
          </div>
        </section>
      ) : (
        <section className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg overflow-hidden shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
          <div className="px-4 py-2.5 border-b border-[#E5E8EC] dark:border-[#2E3742] flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <Briefcase className="w-4 h-4 text-[#0070F2] dark:text-[#4DB1FF] shrink-0" />
              <div className="min-w-0">
                <h2 className="text-[14px] leading-[1.35] font-bold text-[#1D2D3E] dark:text-[#EAECEE] truncate">
                  My Cases &amp; Matters
                </h2>
                <p className="text-xs leading-[1.4] text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
                  {activeStaffCases.length} active · {closedStaffCases.length} concluded
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleViewAllPersonalCases}
              className="text-xs leading-[1.4] font-semibold text-[#0070F2] dark:text-[#4DB1FF] hover:underline cursor-pointer whitespace-nowrap shrink-0"
            >
              View all
            </button>
          </div>

          {visiblePersonalCases.length === 0 ? (
            <div className="p-6 text-center space-y-1">
              <Briefcase className="w-6 h-6 text-slate-300 dark:text-slate-600 mx-auto" />
              <p className="text-[14px] leading-[1.35] font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
                No case files assigned yet
              </p>
              <p className="text-xs leading-[1.4] text-[#556B82] dark:text-[#8A9DB2]">
                Matters handled by or assigned to you appear here automatically.
              </p>
            </div>
          ) : (
            <>
              <div className="divide-y divide-[#E5E8EC] dark:divide-[#2E3742]">
                {visiblePersonalCases.map((c) => {
                  const closed = isCaseClosed(c);
                  const nextDate = c.nextHearingDate || c.hearing_date;
                  const dateFallback = !nextDate ? (c.lastUpdated || c.filingDate) : undefined;
                  const clientLabel = c.clientName || c.client;
                  const fileRef = c.suitNumber || c.case_number || c.firmRefNumber || 'Case File';
                  const suitNo = c.suit_no && c.suit_no !== fileRef ? c.suit_no : '';
                  const advocates = extractCaseAdvocateNames(c);
                  const advocatesLabel = advocates.join(', ');
                  const stageOrCourt = [c.stage, c.court].filter(Boolean).join(' · ') || 'Active Litigation';
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setSelectedCase(c)}
                      className="w-full text-left px-4 py-2 hover:bg-[#F5F6F7]/90 dark:hover:bg-[#24394E]/30 transition cursor-pointer flex items-center justify-between gap-2.5 group"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-1.5 min-w-0 text-xs leading-[1.4] text-[#556B82] dark:text-[#8A9DB2]">
                          <span className="font-mono tabular-nums font-semibold text-[#0070F2] dark:text-[#4DB1FF] shrink-0 max-w-[140px] truncate">
                            {fileRef}
                          </span>
                          {suitNo && (
                            <>
                              <span aria-hidden="true" className="text-[#BCC6D2] dark:text-slate-600 shrink-0">
                                ·
                              </span>
                              <span className="font-mono tabular-nums shrink-0 max-w-[120px] truncate">
                                {suitNo}
                              </span>
                            </>
                          )}
                          <span aria-hidden="true" className="text-[#BCC6D2] dark:text-slate-600 shrink-0">
                            ·
                          </span>
                          <span className="truncate shrink-0 max-w-[125px]">
                            {c.branchName || c.branch || staff.branchName}
                          </span>
                          {clientLabel && (
                            <>
                              <span aria-hidden="true" className="text-[#BCC6D2] dark:text-slate-600 shrink-0">
                                ·
                              </span>
                              <span className="truncate min-w-0">
                                {clientLabel}
                              </span>
                            </>
                          )}
                        </div>

                        <p className="text-[14px] leading-[1.35] font-semibold text-[#1D2D3E] dark:text-[#EAECEE] group-hover:text-[#0070F2] dark:group-hover:text-[#4DB1FF] transition truncate">
                          {c.title}
                        </p>

                        <div className="flex items-center gap-1.5 min-w-0 text-xs leading-[1.4] text-[#556B82] dark:text-[#8A9DB2]">
                          <span className="truncate min-w-0" title={stageOrCourt}>
                            {stageOrCourt}
                          </span>
                          {advocatesLabel && (
                            <>
                              <span aria-hidden="true" className="text-[#BCC6D2] dark:text-slate-600 shrink-0">
                                ·
                              </span>
                              <span
                                className="truncate min-w-0 text-[#556B82] dark:text-[#8A9DB2]"
                                title={advocatesLabel}
                              >
                                {advocatesLabel}
                              </span>
                            </>
                          )}
                          {nextDate && !closed ? (
                            <>
                              <span aria-hidden="true" className="text-[#BCC6D2] dark:text-slate-600 shrink-0">
                                ·
                              </span>
                              <span className="font-mono tabular-nums text-[#0064D9] dark:text-[#4DB1FF] shrink-0">
                                Next: {formatCalendarDateReadable(nextDate)}
                              </span>
                            </>
                          ) : dateFallback ? (
                            <>
                              <span aria-hidden="true" className="text-[#BCC6D2] dark:text-slate-600 shrink-0">
                                ·
                              </span>
                              <span className="font-mono tabular-nums shrink-0">
                                {formatCalendarDateReadable(dateFallback)}
                              </span>
                            </>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className={`px-2 py-0.5 rounded-[4px] border text-xs leading-[1.4] font-semibold whitespace-nowrap ${
                            closed
                              ? 'bg-[#F5F6F7] dark:bg-slate-800 text-[#556B82] dark:text-slate-300 border-[#D9DFE6] dark:border-slate-700'
                              : 'bg-[#EBF8EE] dark:bg-emerald-950/50 text-[#188918] dark:text-emerald-300 border-[#B7E4C0] dark:border-emerald-800/60'
                          }`}
                        >
                          {c.status || (closed ? 'Concluded' : 'Active')}
                        </span>
                        <ExternalLink className="w-3.5 h-3.5 text-[#556B82] group-hover:text-[#0070F2] transition shrink-0" />
                      </div>
                    </button>
                  );
                })}
              </div>
              {prioritizedStaffCases.length > 5 && (
                <div className="px-4 py-2 bg-[#F5F6F7]/70 dark:bg-[#171C22] border-t border-[#E5E8EC] dark:border-[#2E3742] flex items-center justify-between gap-2 text-xs leading-[1.4]">
                  <span className="text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
                    Showing 5 of {prioritizedStaffCases.length} matters
                  </span>
                  <button
                    type="button"
                    onClick={handleViewAllPersonalCases}
                    className="font-semibold text-[#0070F2] dark:text-[#4DB1FF] hover:underline cursor-pointer tabular-nums"
                  >
                    View all ({prioritizedStaffCases.length})
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      );

    return (
      <div className="space-y-5 max-w-7xl mx-auto">
        {/* PERSONAL HEADER CARD (Strictly Personal — No HR Admin or System Settings) */}
        <section className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-5 sm:p-6 space-y-4 shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
          {/* Top Row: Identity & Primary Actions */}
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 md:gap-6">
            <div className="flex items-start sm:items-center gap-3.5 sm:gap-4 min-w-0 flex-1">
              {staff.avatarUrl ? (
                <img
                  src={staff.avatarUrl}
                  alt={staff.name}
                  referrerPolicy="no-referrer"
                  className="w-14 h-14 sm:w-16 sm:h-16 rounded-xl object-cover shrink-0 border border-[#D9DFE6] dark:border-[#2E3742]"
                />
              ) : (
                <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-xl bg-[#1B2A38] border border-[#2B3E50] text-[#4DB1FF] font-bold text-base sm:text-lg flex items-center justify-center shrink-0">
                  {getInitials(staff.name)}
                </div>
              )}

              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <h1 className="text-xl sm:text-2xl font-bold text-[#1D2D3E] dark:text-[#EAECEE] tracking-tight leading-tight truncate max-w-full">
                    {staff.name}
                  </h1>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] bg-[#EBF5FF] dark:bg-[#0070F2]/20 border border-[#B3D7FF] dark:border-[#0070F2]/40 text-[#0057D2] dark:text-[#4DB1FF] text-[11px] font-semibold whitespace-nowrap shrink-0">
                    <UserCircle2 className="w-3 h-3 shrink-0" />
                    <span>My Workspace</span>
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 text-xs font-semibold whitespace-nowrap shrink-0 ${
                      staff.isActive
                        ? 'text-[#188918] dark:text-[#4CD964]'
                        : 'text-[#556B82] dark:text-[#8A9DB2]'
                    }`}
                  >
                    <UserCheck className="w-3.5 h-3.5 shrink-0" />
                    <span>{staff.statusLabel || (staff.isActive ? 'Active Staff' : 'Inactive')}</span>
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs sm:text-sm text-[#556B82] dark:text-[#8A9DB2] leading-snug">
                  <span className="font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">{staff.roleTitle}</span>
                  <span aria-hidden="true" className="text-[#BCC6D2] dark:text-[#3E4C59]">
                    ·
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Building2 className="w-3.5 h-3.5 text-[#556B82] dark:text-[#8A9DB2] shrink-0" />
                    <span>{staff.branchName}</span>
                  </span>
                  {staff.department && staff.department !== staff.branchName && (
                    <>
                      <span aria-hidden="true" className="text-[#BCC6D2] dark:text-[#3E4C59]">
                        ·
                      </span>
                      <span>{staff.department}</span>
                    </>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#556B82] dark:text-[#8A9DB2]">
                  {staff.email && (
                    <span className="inline-flex items-center gap-1.5 min-w-0 max-w-full">
                      <Mail className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{staff.email}</span>
                    </span>
                  )}
                  {staff.phone && (
                    <span className="inline-flex items-center gap-1.5 font-mono tabular-nums whitespace-nowrap">
                      <Phone className="w-3.5 h-3.5 shrink-0" />
                      <span>{staff.phone}</span>
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 min-[420px]:grid-cols-2 sm:flex sm:flex-wrap md:flex-nowrap items-center gap-2.5 w-full md:w-auto shrink-0">
              <button
                type="button"
                onClick={() => setIsNewRequisitionOpen((v) => !v)}
                className="inline-flex items-center justify-center gap-1.5 h-10 px-4 rounded-md bg-white dark:bg-[#171C22] hover:bg-[#EBF5FF] dark:hover:bg-[#0070F2]/20 border border-[#0070F2] text-[#0070F2] dark:text-[#4DB1FF] text-xs font-semibold transition cursor-pointer whitespace-nowrap"
              >
                <Banknote className="w-4 h-4 shrink-0" />
                <span>{isNewRequisitionOpen ? 'Close eRequisition' : '+ New eRequisition'}</span>
              </button>

              {onApplyLeave && (
                <button
                  type="button"
                  disabled={activeLeaveRestriction.blocked}
                  title={activeLeaveRestriction.message || undefined}
                  onClick={() => {
                    if (activeLeaveRestriction.blocked) return;
                    onApplyLeave(staff.id);
                  }}
                  className="inline-flex items-center justify-center gap-2 h-10 px-4 rounded-md bg-[#0070F2] hover:bg-[#0057D2] disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold transition cursor-pointer whitespace-nowrap shrink-0"
                >
                  <CalendarDays className="w-4 h-4 shrink-0" />
                  <span>Request Leave</span>
                </button>
              )}
            </div>
          </div>

          {/* Metric Summary Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-3 pt-4 border-t border-[#E5E8EC] dark:border-[#2E3742]">
            <button
              type="button"
              onClick={() => setPersonalWorkspaceTab('requisitions')}
              className="flex flex-col justify-between text-left px-3.5 py-3 rounded-lg bg-[#F5F6F7] dark:bg-[#171C22] hover:border-[#0070F2] border border-[#D9DFE6] dark:border-[#2E3742] transition cursor-pointer"
            >
              <p className="text-[11px] font-semibold text-[#556B82] dark:text-[#8A9DB2] truncate">
                Requisitions
              </p>
              <p className="text-xl font-bold text-[#1D2D3E] dark:text-[#EAECEE] mt-1.5 leading-none tabular-nums">
                {requisitionCounts.total}
              </p>
            </button>
            <button
              type="button"
              onClick={() => setPersonalWorkspaceTab('cases')}
              className="flex flex-col justify-between text-left px-3.5 py-3 rounded-lg bg-[#F5F6F7] dark:bg-[#171C22] hover:border-[#0070F2] border border-[#D9DFE6] dark:border-[#2E3742] transition cursor-pointer"
            >
              <p className="text-[11px] font-semibold text-[#556B82] dark:text-[#8A9DB2] truncate">
                {isOnlyFinanceAssistant ? 'Firm Matters' : 'My Cases'}
              </p>
              <p className="text-xl font-bold text-[#1D2D3E] dark:text-[#EAECEE] mt-1.5 leading-none tabular-nums">
                {isOnlyFinanceAssistant ? firmWideCaseStatistics.totalMatters : staffCases.length}
              </p>
            </button>
            <button
              type="button"
              onClick={() =>
                setPersonalWorkspaceTab(isOnlyFinanceAssistant ? 'requisitions' : 'cases')
              }
              className="flex flex-col justify-between text-left px-3.5 py-3 rounded-lg bg-[#F5F6F7] dark:bg-[#171C22] hover:border-[#0070F2] border border-[#D9DFE6] dark:border-[#2E3742] transition cursor-pointer"
            >
              <p className="text-[11px] font-semibold text-[#556B82] dark:text-[#8A9DB2] truncate">
                {isOnlyFinanceAssistant ? 'Firm Queue' : 'Court Dates'}
              </p>
              <p className="text-xl font-bold text-[#1D2D3E] dark:text-[#EAECEE] mt-1.5 leading-none tabular-nums">
                {isOnlyFinanceAssistant
                  ? firmRequisitionCommitments.counts['Pending Approval']
                  : upcomingHearings.length}
              </p>
            </button>
            <button
              type="button"
              onClick={() => setPersonalWorkspaceTab('leaves')}
              className="flex flex-col justify-between text-left px-3.5 py-3 rounded-lg bg-[#EBF5FF] dark:bg-[#0070F2]/15 hover:border-[#0070F2] border border-[#B3D7FF] dark:border-[#0070F2]/30 transition cursor-pointer"
            >
              <p className="text-[11px] font-semibold text-[#0070F2] dark:text-[#4DB1FF] truncate">
                Leave Left
              </p>
              <p className={`text-xl font-bold mt-1.5 leading-none tabular-nums ${leaveAccentColor}`}>
                {displayedRemaining}d
              </p>
            </button>
          </div>

          {/* CLEAN WORKSPACE NAVIGATION TABS */}
          <div
            role="tablist"
            aria-label="My Workspace sections"
            className="-mx-5 sm:-mx-6 px-5 sm:px-6 pt-1 border-t border-[#E5E8EC] dark:border-[#2E3742] flex items-center gap-1 overflow-x-auto"
          >
            {personalTabs.map((tab) => {
              const isActive = personalWorkspaceTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => setPersonalWorkspaceTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold border-b-2 transition whitespace-nowrap cursor-pointer ${
                    isActive
                      ? 'border-[#0070F2] text-[#0070F2] dark:text-[#4DB1FF]'
                      : 'border-transparent text-[#556B82] dark:text-[#8A9DB2] hover:text-[#1D2D3E] dark:hover:text-[#EAECEE]'
                  }`}
                >
                  <span>{tab.label}</span>
                  {typeof tab.badge === 'number' && tab.badge > 0 && (
                    <span
                      className={`px-1.5 py-0.5 rounded-[4px] text-[10px] font-bold tabular-nums ${
                        tab.badgeTone === 'amber'
                          ? 'bg-[#FFF4E5] dark:bg-amber-950/60 text-[#C35500] dark:text-amber-300'
                          : isActive
                          ? 'bg-[#EBF5FF] dark:bg-[#0070F2]/20 text-[#0057D2] dark:text-[#4DB1FF]'
                          : 'bg-[#F5F6F7] dark:bg-[#171C22] text-[#556B82] dark:text-[#8A9DB2]'
                      }`}
                    >
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </section>

        {isNewRequisitionOpen && (
          <section className="bg-white dark:bg-[#1D232A] border border-[#0070F2]/50 rounded-lg p-5 shadow-xs">
            <MkERequisitionForm
              requesterName={staff.name}
              requesterRole={staff.roleTitle}
              requesterId={staff.userId || staff.id}
              requesterEmail={staff.email}
              branchId={staff.branchId}
              branch={staff.branchName}
              directoryUsers={availableUsers}
              standardItems={systemSettings?.requisitionSettings?.standardItems}
              onSubmit={(payload: CreateCashRequisitionInput) =>
                handleSubmitPersonalRequisition(payload)
              }
              onCancel={() => setIsNewRequisitionOpen(false)}
            />
          </section>
        )}

        {/* TAB: OVERVIEW */}
        {personalWorkspaceTab === 'overview' && (
          <div className="space-y-6">
            {renderAssignedRequisitionApprovalsSection()}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
              {renderRequisitionStatusSection()}
              {renderCasesOrFirmStatsSection()}
            </div>
          </div>
        )}

        {/* TAB: LEAVE REQUESTS */}
        {personalWorkspaceTab === 'leaves' && (
          <div className="space-y-6">
            {/* PERSONAL LEAVE STATUS, REMAINING DAYS & PER-LEAVE-TYPE ENTITLEMENTS */}
            <section className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-5 sm:p-6 space-y-5 shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <CalendarClock className="w-4 h-4 text-[#0070F2] dark:text-[#4DB1FF] shrink-0" />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-sm font-bold text-[#1D2D3E] dark:text-[#EAECEE]">
                        Personal Leave Status &amp; Remaining Days
                      </h2>
                      {selectedLeaveYear < currentEatYear && (
                        <span className="px-2 py-0.5 rounded-[4px] text-[10px] font-semibold bg-[#F5F6F7] dark:bg-slate-800 text-[#556B82] dark:text-slate-300 border border-[#D9DFE6] dark:border-slate-700">
                          {staffLeaveYearSummary.hasArchivedSnapshots
                            ? `Archived Snapshot · ${selectedLeaveYear}`
                            : `Past Year · ${selectedLeaveYear}`}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] mt-0.5">
                      Calendar year 01 Jan {selectedLeaveYear} – 31 Dec {selectedLeaveYear}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <select
                    aria-label="Personal Leave Year"
                    value={selectedLeaveYear}
                    onChange={(e) => setSelectedLeaveYear(Number(e.target.value))}
                    className="bg-white dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#374350] rounded-md px-2.5 py-1.5 text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:ring-2 focus:ring-[#0070F2]/25"
                  >
                    {availableLeaveYears.map((yr) => (
                      <option key={yr} value={yr}>
                        {yr} {yr === currentEatYear ? '(Current Year)' : '(Archive)'}
                      </option>
                    ))}
                  </select>

                  {onApplyLeave && (
                    <button
                      type="button"
                      disabled={activeLeaveRestriction.blocked}
                      title={activeLeaveRestriction.message || undefined}
                      onClick={() => {
                        if (activeLeaveRestriction.blocked) return;
                        onApplyLeave(staff.id);
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0070F2] hover:bg-[#0057D2] disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold transition cursor-pointer whitespace-nowrap"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Request Leave</span>
                    </button>
                  )}
                </div>
              </div>

              {activeLeaveRestriction.blocked && (
                <div
                  role="alert"
                  className="px-4 py-3 rounded-lg bg-[#FFF2F2] dark:bg-rose-950/35 border border-[#F7C4C4] dark:border-rose-800/70 text-[#AA0808] dark:text-rose-200 flex items-start gap-2.5 text-xs"
                >
                  <AlertTriangle className="w-4 h-4 text-[#AA0808] dark:text-rose-400 shrink-0 mt-0.5" />
                  <p className="leading-relaxed font-medium">{activeLeaveRestriction.message}</p>
                </div>
              )}

              {/* Top Summary: Available Balance, Pending Days, Remaining After Pending */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                <div className="p-4 rounded-lg bg-[#EBF5FF]/70 dark:bg-[#0070F2]/10 border border-[#B3D7FF] dark:border-[#0070F2]/30">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#0057D2] dark:text-[#4DB1FF]">
                      Available Balance
                    </span>
                    <span className="text-[11px] font-mono tabular-nums text-[#556B82] dark:text-[#8A9DB2]">
                      {leavePct}% available
                    </span>
                  </div>
                  <p className={`text-2xl font-bold mt-1.5 tabular-nums ${leaveAccentColor}`}>
                    {displayedRemaining}{' '}
                    <span className="text-xs font-semibold text-[#556B82] dark:text-[#8A9DB2]">
                      / {displayedEntitlement}d entitlement
                    </span>
                  </p>
                  <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] mt-1 tabular-nums">
                    {displayedUsed}d approved in {selectedLeaveYear}
                    {selectedYearAnnualRow && selectedYearAnnualRow.hasInitialAllocation
                      ? ` · Initial: ${selectedYearAnnualRow.permittedDays}d`
                      : ''}
                    {selectedYearAnnualRow && selectedYearAnnualRow.adjustedDays !== 0
                      ? ` · Adjusted ${
                          selectedYearAnnualRow.adjustedDays > 0
                            ? `+${selectedYearAnnualRow.adjustedDays}d`
                            : `${selectedYearAnnualRow.adjustedDays}d`
                        }`
                      : ''}
                  </p>
                </div>

                <div className="p-4 rounded-lg bg-[#FFF4E5]/70 dark:bg-amber-950/20 border border-[#FAD6A5] dark:border-amber-900/50">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#C35500] dark:text-amber-300">
                      Pending Days
                    </span>
                    <Clock className="w-4 h-4 text-[#C35500] dark:text-amber-400 shrink-0" />
                  </div>
                  <p className="text-2xl font-bold text-[#1D2D3E] dark:text-[#EAECEE] mt-1.5 tabular-nums">
                    {displayedPending}{' '}
                    <span className="text-xs font-semibold text-[#556B82] dark:text-[#8A9DB2]">
                      day{displayedPending === 1 ? '' : 's'}
                    </span>
                  </p>
                  <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] mt-1">
                    {displayedPending > 0 ? 'Pending approval' : 'No pending requests'}
                  </p>
                </div>

                <div className="p-4 rounded-lg bg-[#EBF8EE]/60 dark:bg-emerald-950/20 border border-[#B7E4C0] dark:border-emerald-900/50">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#188918] dark:text-emerald-300">
                      Remaining After Pending
                    </span>
                    <CheckCircle2 className="w-4 h-4 text-[#188918] dark:text-emerald-400 shrink-0" />
                  </div>
                  <p className="text-2xl font-bold text-[#1D2D3E] dark:text-[#EAECEE] mt-1.5 tabular-nums">
                    {displayedRemainingAfterPending}{' '}
                    <span className="text-xs font-semibold text-[#556B82] dark:text-[#8A9DB2]">
                      day{displayedRemainingAfterPending === 1 ? '' : 's'}
                    </span>
                  </p>
                  <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] mt-1">
                    Projected remaining balance
                    {selectedLeaveYear === currentEatYear && staff.otherLeaveDays > 0
                      ? ` · ${staff.otherLeaveDays}d other types`
                      : ''}
                  </p>
                </div>
              </div>

              {/* Progress bar */}
              <div className="space-y-1.5">
                <div
                  role="progressbar"
                  aria-label="Available annual leave balance"
                  aria-valuenow={displayedRemaining}
                  aria-valuemin={0}
                  aria-valuemax={displayedEntitlement}
                  className="h-2.5 w-full rounded-full bg-[#EBEEF2] dark:bg-slate-800 overflow-hidden"
                >
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${leaveBarColor}`}
                    style={{ width: `${leavePct}%` }}
                  />
                </div>
              </div>
            </section>

            {/* PERSONAL LEAVE HISTORY WITH STATUS FILTER TABS */}
            <section className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg overflow-hidden shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
              <div className="px-5 pt-4 border-b border-[#E5E8EC] dark:border-[#2E3742] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <ClipboardCheck className="w-4 h-4 text-[#0070F2] dark:text-[#4DB1FF] shrink-0" />
                    <div className="min-w-0">
                      <h2 className="text-sm font-bold text-[#1D2D3E] dark:text-[#EAECEE] truncate">
                        My Leave History ({selectedLeaveYear})
                      </h2>
                      <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
                        {leavesForSelectedYear.length} request{leavesForSelectedYear.length === 1 ? '' : 's'} in {selectedLeaveYear} · {staffLeaves.length} total
                      </p>
                    </div>
                  </div>
                </div>

                {/* Leave Request Status Tabs */}
                <div
                  role="tablist"
                  aria-label="Filter leave requests by status"
                  className="flex items-center gap-1 overflow-x-auto"
                >
                  {(
                    [
                      { key: 'ALL', label: 'All Requests', count: personalLeaveCounts.all },
                      { key: 'Pending', label: 'Pending', count: personalLeaveCounts.pending },
                      { key: 'Approved', label: 'Approved', count: personalLeaveCounts.approved },
                      { key: 'Rejected', label: 'Declined', count: personalLeaveCounts.rejected },
                      { key: 'Cancelled', label: 'Withdrawn', count: personalLeaveCounts.cancelled },
                    ] as const
                  ).map((tab) => {
                    const isActive = personalLeaveStatusTab === tab.key;
                    return (
                      <button
                        key={tab.key}
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        onClick={() => setPersonalLeaveStatusTab(tab.key)}
                        className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border-b-2 transition whitespace-nowrap cursor-pointer ${
                          isActive
                            ? 'border-[#0070F2] text-[#0070F2] dark:text-[#4DB1FF]'
                            : 'border-transparent text-[#556B82] dark:text-[#8A9DB2] hover:text-[#1D2D3E] dark:hover:text-[#EAECEE]'
                        }`}
                      >
                        <span>{tab.label}</span>
                        <span
                          className={`px-1.5 py-0.5 rounded-[4px] text-[10px] font-bold tabular-nums ${
                            isActive
                              ? 'bg-[#EBF5FF] dark:bg-[#0070F2]/20 text-[#0057D2] dark:text-[#4DB1FF]'
                              : 'bg-[#F5F6F7] dark:bg-[#171C22] text-[#556B82] dark:text-[#8A9DB2]'
                          }`}
                        >
                          {tab.count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {leavesForSelectedYear.length === 0 ? (
                <div className="p-8 text-center space-y-2">
                  <CalendarDays className="w-7 h-7 text-slate-300 dark:text-slate-600 mx-auto" />
                  <p className="text-sm font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
                    No leave requests recorded in {selectedLeaveYear}
                  </p>
                  <p className="text-xs text-[#556B82] dark:text-[#8A9DB2]">
                    Your approved, pending, and declined leave requests for {selectedLeaveYear} appear here.
                  </p>
                </div>
              ) : filteredLeavesForSelectedYear.length === 0 ? (
                <div className="p-8 text-center space-y-2">
                  <CalendarDays className="w-6 h-6 text-slate-300 dark:text-slate-600 mx-auto" />
                  <p className="text-sm font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
                    No leave requests match this status filter
                  </p>
                  <button
                    type="button"
                    onClick={() => setPersonalLeaveStatusTab('ALL')}
                    className="text-xs font-semibold text-[#0070F2] dark:text-[#4DB1FF] hover:underline cursor-pointer"
                  >
                    Show all requests ({leavesForSelectedYear.length})
                  </button>
                </div>
              ) : (
                <div className="divide-y divide-[#E5E8EC] dark:divide-[#2E3742] max-h-[520px] overflow-y-auto">
                  {filteredLeavesForSelectedYear.map((lr) => {
                    const display = getLeaveDisplayStatus(lr);
                    const badge = formatApprovalStatusBadge(display.statusBucket);
                    const StatusIcon = badge.Icon;
                    const breakdown = calculateUgandaLeaveBreakdown(
                      lr.start_date,
                      lr.end_date,
                      configuredHolidays
                    );
                    const workingDays = breakdown.workingDays;
                    const exclusionsClause = formatLeaveExclusionsClause(
                      breakdown.weekendDays,
                      breakdown.excludedHolidays
                    );
                    const splitByYear = splitLeaveWorkingDaysByYear(
                      lr.start_date,
                      lr.end_date,
                      configuredHolidays
                    );
                    const splitEntries = Object.entries(splitByYear);
                    const isCrossYear = splitEntries.length > 1;
                    const matchedPolicy = matchLeaveTypePolicy(lr.leave_type, leaveTypePolicies);
                    const matchedBalanceRow =
                      staffLeaveYearSummary.rows.find((row) =>
                        matchedPolicy
                          ? row.leaveTypeCode === matchedPolicy.code
                          : row.leaveTypeName.toLowerCase() === lr.leave_type.toLowerCase()
                      ) || null;
                    const daysInSelectedYear = splitByYear[selectedLeaveYear] ?? workingDays;
                    const totalPendingImpact =
                      display.statusBucket === 'Pending'
                        ? Math.max(daysInSelectedYear, matchedBalanceRow?.pendingDays ?? 0)
                        : matchedBalanceRow?.pendingDays ?? 0;
                    const projectedRemainingDays = matchedBalanceRow
                      ? Math.max(0, matchedBalanceRow.remainingDays - totalPendingImpact)
                      : null;
                    const updatedRemainingDays = matchedBalanceRow
                      ? Math.max(0, matchedBalanceRow.remainingDays)
                      : null;
                    const approverName = getLeaveAssignedApproverName(
                      display.meta,
                      lr.finalApproverName || lr.level1ApproverName || null
                    );
                    const rejectionReason = lr.rejectionReason || display.meta.rejectionReason || null;
                    const cancellationReason =
                      lr.cancellationReason || display.meta.cancellationReason || null;
                    const statusMessage = buildHrisLeaveStatusMessage({
                      statusBucket: display.statusBucket,
                      approverName,
                      projectedRemainingDays,
                      updatedRemainingDays,
                      declineReason: rejectionReason,
                      cancellationReason,
                    });
                    const attachment = resolveLeaveAttachment(lr, display.meta);
                    const isWithdrawingThis = withdrawingLeaveId === lr.id;
                    const canWithdrawThis =
                      display.statusBucket === 'Pending' &&
                      (isPersonalMode || Boolean(staff.isCurrentUser) || isAdmin);
                    return (
                      <div key={lr.id} className="px-5 py-3.5 space-y-2.5">
                        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                              <span className="font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
                                {lr.leave_type}
                              </span>
                              <span aria-hidden="true" className="text-[#BCC6D2] dark:text-slate-600">
                                ·
                              </span>
                              <span className="font-mono font-semibold text-[#0070F2] dark:text-[#4DB1FF] tabular-nums">
                                {workingDays} day{workingDays === 1 ? '' : 's'} requested
                              </span>
                              {exclusionsClause && (
                                <span className="text-[11px] text-[#556B82] dark:text-[#8A9DB2]">
                                  {exclusionsClause}
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
                              {formatCalendarDateReadable(lr.start_date)} – {formatCalendarDateReadable(lr.end_date)}
                              {isCrossYear
                                ? ` (${splitEntries.map(([y, d]) => `${y}: ${d}d`).join(' · ')})`
                                : ''}
                            </p>
                            {statusMessage && (
                              <p
                                className={`text-[11px] font-medium ${
                                  display.statusBucket === 'Approved'
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : display.statusBucket === 'Rejected'
                                    ? 'text-rose-600 dark:text-rose-400'
                                    : display.statusBucket === 'Cancelled'
                                    ? 'text-slate-600 dark:text-slate-400'
                                    : 'text-amber-700 dark:text-amber-300'
                                }`}
                              >
                                {statusMessage}
                              </p>
                            )}
                            {extractCleanLeaveReason(lr.reason) && (
                              <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] line-clamp-2">
                                {extractCleanLeaveReason(lr.reason)}
                              </p>
                            )}
                            {attachment && (
                              <div className="pt-0.5">
                                {attachment.url ? (
                                  <a
                                    href={attachment.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#0070F2] dark:text-[#4DB1FF] hover:underline"
                                  >
                                    <Paperclip className="w-3 h-3 shrink-0" />
                                    <span className="truncate max-w-[220px]">{attachment.name}</span>
                                    {attachment.size ? (
                                      <span className="text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
                                        ({formatLeaveAttachmentSize(attachment.size)})
                                      </span>
                                    ) : null}
                                  </a>
                                ) : (
                                  <span className="inline-flex items-center gap-1.5 text-[11px] text-[#556B82] dark:text-[#8A9DB2]">
                                    <Paperclip className="w-3 h-3 shrink-0" />
                                    <span className="truncate max-w-[220px]">{attachment.name}</span>
                                    {attachment.size ? (
                                      <span className="tabular-nums">
                                        ({formatLeaveAttachmentSize(attachment.size)})
                                      </span>
                                    ) : null}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-2 self-start sm:self-center shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                if (onOpenLeaveReview) {
                                  onOpenLeaveReview(lr);
                                } else {
                                  setInternalReviewingLeave(lr);
                                }
                              }}
                              className="px-2.5 py-1 rounded-md border border-[#D9DFE6] dark:border-[#374350] bg-white dark:bg-[#171C22] hover:bg-[#EBF5FF] hover:border-[#B3D7FF] hover:text-[#0070F2] dark:hover:bg-[#0070F2]/15 dark:hover:text-[#4DB1FF] text-[#1D2D3E] dark:text-slate-200 text-[11px] font-semibold transition cursor-pointer whitespace-nowrap"
                            >
                              View
                            </button>
                            {canWithdrawThis && !isWithdrawingThis && (
                              <button
                                type="button"
                                onClick={() => {
                                  setWithdrawingLeaveId(lr.id);
                                  setWithdrawReasonDraft('');
                                }}
                                className="px-2.5 py-1 rounded-md border border-[#D9DFE6] dark:border-[#374350] bg-white dark:bg-[#171C22] hover:bg-[#FFF2F2] hover:border-[#F7C4C4] hover:text-[#AA0808] dark:hover:bg-rose-950/30 dark:hover:text-rose-300 text-[#556B82] dark:text-slate-300 text-[11px] font-semibold transition cursor-pointer whitespace-nowrap"
                              >
                                Withdraw
                              </button>
                            )}
                            <span
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-semibold whitespace-nowrap ${badge.className}`}
                            >
                              <StatusIcon className="w-3.5 h-3.5 shrink-0" />
                              <span>{display.badgeLabel}</span>
                            </span>
                          </div>
                        </div>

                        {canWithdrawThis && isWithdrawingThis && (
                          <div className="rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] bg-[#F5F6F7] dark:bg-[#171C22] p-3 space-y-2">
                            <p className="text-[11px] font-semibold text-[#1D2D3E] dark:text-slate-200">
                              Withdraw this pending leave request? Its dates and pending balance will be released immediately.
                            </p>
                            <input
                              type="text"
                              value={withdrawReasonDraft}
                              onChange={(e) => setWithdrawReasonDraft(e.target.value)}
                              placeholder="Optional reason for withdrawing..."
                              className="w-full h-8 px-2.5 rounded-md bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#374350] text-xs text-[#1D2D3E] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0070F2]/25"
                            />
                            <div className="flex items-center justify-end gap-2">
                              <button
                                type="button"
                                disabled={submittingWithdrawId === lr.id}
                                onClick={() => {
                                  setWithdrawingLeaveId(null);
                                  setWithdrawReasonDraft('');
                                }}
                                className="h-7 px-2.5 rounded-md border border-[#D9DFE6] dark:border-[#374350] bg-white dark:bg-[#1D232A] text-[11px] font-semibold text-[#556B82] dark:text-slate-300 cursor-pointer"
                              >
                                Keep Request
                              </button>
                              <button
                                type="button"
                                disabled={submittingWithdrawId === lr.id}
                                onClick={async () => {
                                  setSubmittingWithdrawId(lr.id);
                                  try {
                                    await cancelLeaveRequest({
                                      leave: lr,
                                      actor: {
                                        ...(currentActorIdentity || {
                                          id: staff.id,
                                          userId: staff.userId || null,
                                          employeeId: staff.employeeId || staff.id,
                                          email: staff.email,
                                          name: staff.name,
                                        }),
                                        isSuperAdmin: Boolean(effectiveUser?.isSuperAdmin),
                                        isHrAdmin: isAdmin,
                                      },
                                      reason: withdrawReasonDraft.trim() || undefined,
                                    });
                                    setWithdrawingLeaveId(null);
                                    setWithdrawReasonDraft('');
                                    setLeaveWorkflowTick((v) => v + 1);
                                    showCleanMessage(
                                      'Leave request withdrawn and dates released.',
                                      'success'
                                    );
                                  } catch (err: any) {
                                    showCleanMessage(
                                      err?.message || 'Unable to withdraw leave request.',
                                      'error'
                                    );
                                  } finally {
                                    setSubmittingWithdrawId(null);
                                  }
                                }}
                                className="h-7 px-3 rounded-md bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                              >
                                {submittingWithdrawId === lr.id ? 'Withdrawing...' : 'Confirm Withdraw'}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}

        {/* TAB: REQUISITIONS */}
        {personalWorkspaceTab === 'requisitions' && (
          <div className="space-y-6">
            {renderAssignedRequisitionApprovalsSection()}
            {renderRequisitionStatusSection()}

            {/* APPROVED REQUISITIONS MODULE (Synced from Approvals & eRequisition) */}
            <section className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg overflow-hidden shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
              <div className="px-5 py-4 border-b border-[#E5E8EC] dark:border-[#2E3742] flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <CheckCircle2 className="w-4 h-4 text-[#188918] dark:text-emerald-400 shrink-0" />
                  <div className="min-w-0">
                    <h2 className="text-sm font-bold text-[#1D2D3E] dark:text-[#EAECEE] truncate">
                      Approved Requisitions
                    </h2>
                    <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
                      {approvedStaffRequisitions.length} approved · Total{' '}
                      {formatRequisitionMoney(requisitionCounts.approvedUgx, 'UGX')}
                    </p>
                  </div>
                </div>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[4px] bg-[#EBF8EE] dark:bg-emerald-950/50 border border-[#B7E4C0] dark:border-emerald-800/60 text-[11px] font-semibold text-[#188918] dark:text-emerald-300">
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                  <span>Synced with eRequisition Approvals</span>
                </span>
              </div>

              {approvedStaffRequisitions.length === 0 ? (
                <div className="p-6 text-center space-y-1.5">
                  <CheckCircle2 className="w-6 h-6 text-slate-300 dark:text-slate-600 mx-auto" />
                  <p className="text-sm font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
                    No approved requisitions yet
                  </p>
                  <p className="text-xs text-[#556B82] dark:text-[#8A9DB2]">
                    Requisitions approved by Admin &amp; Finance Assistant or Management appear here with budget details and reviewer notes.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-[#E5E8EC] dark:divide-[#2E3742]">
                  {approvedStaffRequisitions.map((req) => {
                    const summary = getRequisitionApprovalSummary(req);
                    return (
                      <div key={`approved-${req.id}`} className="px-5 py-4 space-y-2.5">
                        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                              <span className="font-mono font-semibold text-[#0070F2] dark:text-[#4DB1FF]">
                                {req.referenceCode}
                              </span>
                              <span aria-hidden="true" className="text-[#BCC6D2] dark:text-slate-600">
                                ·
                              </span>
                              <span className="font-bold text-[#1D2D3E] dark:text-[#EAECEE] tabular-nums">
                                {formatRequisitionMoney(req.totalAmount || req.amount, req.currency)}
                              </span>
                              {req.dateRequired && (
                                <>
                                  <span aria-hidden="true" className="text-[#BCC6D2] dark:text-slate-600">
                                    ·
                                  </span>
                                  <span className="text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
                                    Required: {req.dateRequired}
                                  </span>
                                </>
                              )}
                            </div>
                            <p className="text-sm font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
                              {req.activityName || req.purpose}
                            </p>
                            <p className="text-[11px] text-[#188918] dark:text-emerald-400 font-medium">
                              {summary.stageSummary}
                              {summary.lastTimestamp ? ` · ${summary.lastTimestamp}` : ''}
                            </p>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#EBF8EE] dark:bg-emerald-950/50 border border-[#B7E4C0] dark:border-emerald-800/60 text-xs font-semibold text-[#188918] dark:text-emerald-300 whitespace-nowrap">
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                              <span>Approved</span>
                            </span>
                          </div>
                        </div>

                        {Array.isArray(req.budgetDetails) && req.budgetDetails.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {req.budgetDetails.map((row) => (
                              <span
                                key={row.id}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#F5F6F7] dark:bg-[#171C22] border border-[#E5E8EC] dark:border-[#2E3742] text-[11px] text-[#1D2D3E] dark:text-[#D5DCE3]"
                              >
                                <span className="font-medium">{row.standardItems || row.content || 'Item'}</span>
                                {row.content && row.standardItems && row.content !== row.standardItems ? (
                                  <span className="text-[#556B82] dark:text-[#8A9DB2]">· {row.content}</span>
                                ) : null}
                                <span className="font-mono font-semibold text-[#0070F2] dark:text-[#4DB1FF] tabular-nums">
                                  {formatRequisitionMoney(row.amount, req.currency)}
                                </span>
                              </span>
                            ))}
                          </div>
                        )}

                        {(() => {
                          const rawReason = String(summary.latestApproverNote?.reason || '').trim();
                          if (!rawReason || /^approved\.?$/i.test(rawReason)) return null;
                          return (
                            <div className="px-3 py-2 rounded-md bg-[#F5F9FF] dark:bg-[#17212E] border border-[#D9E6F7] dark:border-[#263B54] flex items-start gap-2 text-[11px] text-[#1D2D3E] dark:text-[#D5DCE3]">
                              <MessageSquareQuote className="w-3.5 h-3.5 text-[#0070F2] dark:text-[#4DB1FF] shrink-0 mt-0.5" />
                              <span className="min-w-0">{rawReason}</span>
                            </div>
                          );
                        })()}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}

        {/* TAB: CASES & HEARINGS (OR FIRM STATISTICS FOR FINANCE ASSISTANT) */}
        {personalWorkspaceTab === 'cases' && (
          <div className="space-y-6">
            {renderCasesOrFirmStatsSection()}

            {!isOnlyFinanceAssistant && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
                {/* UPCOMING COURT DATES & DEADLINES */}
                <section className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg overflow-hidden shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
                  <div className="px-5 py-4 border-b border-[#E5E8EC] dark:border-[#2E3742] flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Calendar className="w-4 h-4 text-[#0070F2] dark:text-[#4DB1FF] shrink-0" />
                      <div className="min-w-0">
                        <h2 className="text-sm font-bold text-[#1D2D3E] dark:text-[#EAECEE] truncate">
                          Upcoming Hearings &amp; Deadlines
                        </h2>
                        <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
                          {upcomingHearings.length} scheduled appearance{upcomingHearings.length === 1 ? '' : 's'}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab('causelist')}
                      className="text-xs font-semibold text-[#0070F2] dark:text-[#4DB1FF] hover:underline cursor-pointer whitespace-nowrap shrink-0"
                    >
                      Cause List
                    </button>
                  </div>

                  {upcomingHearings.length === 0 ? (
                    <div className="p-8 text-center space-y-1.5">
                      <Calendar className="w-7 h-7 text-slate-300 dark:text-slate-600 mx-auto" />
                      <p className="text-sm font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
                        No upcoming court dates scheduled
                      </p>
                      <p className="text-xs text-[#556B82] dark:text-[#8A9DB2]">
                        Hearings and mentions assigned to you appear here once calendared.
                      </p>
                    </div>
                  ) : (
                    <div className="divide-y divide-[#E5E8EC] dark:divide-[#2E3742] max-h-[360px] overflow-y-auto">
                      {upcomingHearings.map((h) => (
                        <button
                          key={h.id}
                          type="button"
                          onClick={() => {
                            if (h.linkedCase) setSelectedCase(h.linkedCase);
                            else setActiveTab('causelist');
                          }}
                          className="w-full text-left px-5 py-3.5 hover:bg-[#F5F6F7]/90 dark:hover:bg-[#24394E]/30 transition cursor-pointer space-y-1.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className="inline-flex items-center gap-1.5 font-semibold text-[#0070F2] dark:text-[#4DB1FF]">
                              <Gavel className="w-3.5 h-3.5 shrink-0" />
                              <span>{h.purpose}</span>
                            </span>
                            <span className="inline-flex items-center gap-1 text-[#556B82] dark:text-slate-300 font-mono tabular-nums">
                              <Clock className="w-3.5 h-3.5 shrink-0" />
                              <span>
                                {formatCalendarDateReadable(h.date)} · {h.time}
                              </span>
                            </span>
                          </div>
                          <p className="text-sm font-semibold text-[#1D2D3E] dark:text-[#EAECEE] leading-snug">
                            {h.caseTitle}
                          </p>
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#556B82] dark:text-[#8A9DB2]">
                            <span className="font-mono font-semibold text-[#1D2D3E] dark:text-slate-300">
                              {h.suitNumber}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="truncate">{h.court}</span>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </section>

                {/* COMPLETED / CLOSED HEARINGS */}
                <section className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg overflow-hidden shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
                  <div className="px-5 py-4 border-b border-[#E5E8EC] dark:border-[#2E3742] flex items-center gap-2.5">
                    <ShieldCheck className="w-4 h-4 text-[#188918] dark:text-emerald-400 shrink-0" />
                    <div className="min-w-0">
                      <h2 className="text-sm font-bold text-[#1D2D3E] dark:text-[#EAECEE] truncate">
                        Completed &amp; Closed Hearings
                      </h2>
                      <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
                        {completedHearings.length} concluded record{completedHearings.length === 1 ? '' : 's'}
                      </p>
                    </div>
                  </div>

                  {completedHearings.length === 0 ? (
                    <div className="p-8 text-center space-y-1.5">
                      <CheckCircle2 className="w-7 h-7 text-slate-300 dark:text-slate-600 mx-auto" />
                      <p className="text-sm font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
                        No concluded hearings recorded yet
                      </p>
                      <p className="text-xs text-[#556B82] dark:text-[#8A9DB2]">
                        Completed appearances and disposed matters assigned to you are archived here.
                      </p>
                    </div>
                  ) : (
                    <div className="divide-y divide-[#E5E8EC] dark:divide-[#2E3742] max-h-[360px] overflow-y-auto">
                      {completedHearings.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            if (item.linkedCase) setSelectedCase(item.linkedCase);
                            else setActiveTab('causelist');
                          }}
                          className="w-full text-left px-5 py-3.5 hover:bg-[#F5F6F7]/90 dark:hover:bg-[#24394E]/30 transition cursor-pointer space-y-1"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className="inline-flex items-center gap-1.5 font-semibold text-[#188918] dark:text-emerald-400">
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                              <span>{item.status}</span>
                            </span>
                            <span className="text-[#556B82] dark:text-[#8A9DB2] font-mono tabular-nums">
                              {formatCalendarDateReadable(item.date)}
                            </span>
                          </div>
                          <p className="text-sm font-semibold text-[#1D2D3E] dark:text-[#EAECEE] leading-snug">
                            {item.caseTitle}
                          </p>
                          <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] truncate">
                            {item.suitNumber} · {item.court}
                          </p>
                        </button>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            )}
          </div>
        )}

        {/* TAB: MILESTONES & WISHES */}
        {personalWorkspaceTab === 'milestones' && (
          <section className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-5 space-y-4 shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <Cake className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                <div className="min-w-0">
                  <h2 className="text-sm font-bold text-[#1D2D3E] dark:text-[#EAECEE] truncate">
                    Personal Milestones &amp; Wishes
                  </h2>
                  <p className="text-xs text-[#556B82] dark:text-[#8A9DB2]">
                    Your birthday countdown and notes from colleagues
                  </p>
                </div>
              </div>
              {birthdayMeta.isToday && (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-rose-700 dark:text-rose-400 shrink-0">
                  <Gift className="w-3.5 h-3.5" />
                  <span>Happy Birthday!</span>
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="p-3.5 rounded-lg bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742]">
                <p className="text-[11px] font-medium text-[#556B82] dark:text-[#8A9DB2]">Birthday</p>
                <p className="text-sm font-bold text-[#1D2D3E] dark:text-[#EAECEE] mt-1">
                  {birthdayMeta.formattedDate !== 'Not recorded'
                    ? birthdayMeta.formattedDate
                    : staff.birthdayLabel || 'Not recorded'}
                </p>
                <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] mt-0.5 tabular-nums">
                  {birthdayMeta.isToday
                    ? 'Celebrating today'
                    : birthdayMeta.daysUntil !== null
                    ? `In ${birthdayMeta.daysUntil} day${birthdayMeta.daysUntil === 1 ? '' : 's'}`
                    : 'Date of birth not set'}
                </p>
              </div>

              <div className="p-3.5 rounded-lg bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742]">
                <p className="text-[11px] font-medium text-[#556B82] dark:text-[#8A9DB2]">Firm Profile</p>
                <p className="text-sm font-bold text-[#1D2D3E] dark:text-[#EAECEE] mt-1 truncate">
                  {staff.roleTitle}
                </p>
                <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] mt-0.5 tabular-nums">
                  {staff.joinedAt
                    ? `Member since ${formatCalendarDateReadable(staff.joinedAt)}`
                    : staff.branchName}
                </p>
              </div>
            </div>

            <div className="pt-2 border-t border-[#E5E8EC] dark:border-[#2E3742] space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">Colleague Wishes</span>
                <span className="text-[#556B82] dark:text-[#8A9DB2] tabular-nums">{combinedWishes.length}</span>
              </div>
              {loadingWishes ? (
                <p className="text-xs text-[#556B82] py-2">Loading wishes...</p>
              ) : combinedWishes.length === 0 ? (
                <p className="text-xs text-[#556B82] dark:text-[#8A9DB2] py-1">
                  No wishes posted yet.
                </p>
              ) : (
                <div className="space-y-2 max-h-36 overflow-y-auto pr-1">
                  {combinedWishes.map((w) => (
                    <div
                      key={w.id}
                      className="p-2.5 rounded-lg bg-[#F5F6F7] dark:bg-[#171C22] border border-[#E5E8EC] dark:border-[#2E3742] text-xs"
                    >
                      <p className="text-[#1D2D3E] dark:text-[#EAECEE]">{w.message}</p>
                      <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] mt-1 tabular-nums">
                        {w.sender} · {w.createdAt}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        )}
        {internalReviewingLeave && (
          <LeaveReviewModal
            leaveId={internalReviewingLeave.id}
            initialLeave={internalReviewingLeave}
            onClose={() => setInternalReviewingLeave(null)}
            onDecisionComplete={() => {
              setLeaveWorkflowTick((v) => v + 1);
              setInternalReviewingLeave(null);
            }}
          />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      {/* TOP BAR: BACK TO DIRECTORY + WORKSPACE ACTIONS */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40 text-[#1D2D3E] dark:text-[#EAECEE] text-xs sm:text-sm font-semibold transition cursor-pointer whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-4 h-4 shrink-0" />
            <span>Back to Directory</span>
          </button>

          <nav
            aria-label="Breadcrumb"
            className="hidden md:flex items-center gap-2 text-xs text-[#556B82] dark:text-[#8A9DB2] truncate"
          >
            <span>Staff Directory</span>
            <span aria-hidden="true">/</span>
            <span className="font-semibold text-[#1D2D3E] dark:text-[#EAECEE] truncate">{staff.name}</span>
          </nav>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {isAdmin && (
            <button
              type="button"
              onClick={() => {
                setAdjustLeaveTypeCode('annual');
                setAdjustDirection('increase');
                setAdjustDaysInput('1');
                setAdjustReason('');
                setIsAdjustModalOpen(true);
              }}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-bold transition cursor-pointer whitespace-nowrap"
            >
              <SlidersHorizontal className="w-4 h-4 shrink-0" />
              <span>Adjust Leave Balance</span>
            </button>
          )}

          {onApplyLeave && (
            <button
              type="button"
              disabled={activeLeaveRestriction.blocked}
              title={activeLeaveRestriction.message || undefined}
              onClick={() => {
                if (activeLeaveRestriction.blocked) return;
                onApplyLeave(staff.id);
              }}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40 disabled:opacity-50 disabled:cursor-not-allowed text-[#1D2D3E] dark:text-[#EAECEE] text-xs font-semibold transition cursor-pointer whitespace-nowrap"
            >
              <CalendarDays className="w-4 h-4 text-[#0070F2] dark:text-[#4DB1FF] shrink-0" />
              <span>Apply for Leave</span>
            </button>
          )}

          {onDelegateTask && (
            <button
              type="button"
              onClick={() => onDelegateTask(staff.name)}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold transition cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-4 h-4 text-white shrink-0" />
              <span>Delegate Task</span>
            </button>
          )}
        </div>
      </div>

      {/* STAFF MEMBER HEADER CARD */}
      <section className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-5 sm:p-6 space-y-5 shadow-[0_1px_2px_rgba(29,45,62,0.04)]">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-5">
          <div className="flex items-start sm:items-center gap-4 min-w-0">
            {staff.avatarUrl ? (
              <img
                src={staff.avatarUrl}
                alt={staff.name}
                referrerPolicy="no-referrer"
                className="w-16 h-16 rounded-lg object-cover shrink-0 border border-[#D9DFE6] dark:border-[#2E3742]"
              />
            ) : (
              <div className="w-16 h-16 rounded-lg bg-[#1B2A38] border border-[#2B3E50] text-[#4DB1FF] font-bold text-lg flex items-center justify-center shrink-0">
                {getInitials(staff.name)}
              </div>
            )}

            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <h1 className="text-xl sm:text-2xl font-bold text-[#1D2D3E] dark:text-[#EAECEE] tracking-tight truncate">
                  {staff.name}
                  {staff.isCurrentUser ? ' (You)' : ''}
                </h1>
                <span
                  className={`inline-flex items-center gap-1 text-xs font-semibold ${
                    staff.isActive
                      ? 'text-[#188918] dark:text-[#4CD964]'
                      : 'text-[#556B82] dark:text-[#8A9DB2]'
                  }`}
                >
                  <UserCheck className="w-3.5 h-3.5 shrink-0" />
                  <span>{staff.statusLabel || (staff.isActive ? 'Active Staff' : 'Inactive')}</span>
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs sm:text-sm text-[#556B82] dark:text-[#8A9DB2]">
                <span className="font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">{staff.roleTitle}</span>
                <span aria-hidden="true" className="text-[#D9DFE6] dark:text-[#2E3742]">
                  ·
                </span>
                <span className="inline-flex items-center gap-1">
                  <Building2 className="w-3.5 h-3.5 text-[#556B82] dark:text-[#8A9DB2] shrink-0" />
                  <span>{staff.department || staff.branchName}</span>
                </span>
                {staff.department && staff.branchName && staff.department !== staff.branchName && (
                  <>
                    <span aria-hidden="true" className="text-[#D9DFE6] dark:text-[#2E3742]">
                      ·
                    </span>
                    <span className="text-[#556B82] dark:text-[#8A9DB2]">{staff.branchName}</span>
                  </>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5 text-xs text-[#556B82] dark:text-[#8A9DB2]">
                <a
                  href={`mailto:${staff.email}`}
                  className="inline-flex items-center gap-1.5 hover:text-[#0070F2] dark:hover:text-[#4DB1FF] transition"
                >
                  <Mail className="w-3.5 h-3.5 text-[#556B82] dark:text-[#8A9DB2] shrink-0" />
                  <span className="truncate">{staff.email}</span>
                </a>
                {staff.phone && (
                  <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
                    <Phone className="w-3.5 h-3.5 text-[#556B82] dark:text-[#8A9DB2] shrink-0" />
                    <span>{staff.phone}</span>
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Key Non-Rate Workspace Metrics Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-4 lg:pt-0 border-t lg:border-t-0 border-[#E5E8EC] dark:border-[#2E3742] shrink-0">
            <div className="px-3.5 py-2.5 rounded-lg bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] min-w-[105px]">
              <p className="text-[11px] font-medium text-[#556B82] dark:text-[#8A9DB2]">Assigned Cases</p>
              <p className="text-lg font-bold text-[#1D2D3E] dark:text-[#EAECEE] mt-0.5 tabular-nums">
                {staffCases.length}
              </p>
            </div>
            <div className="px-3.5 py-2.5 rounded-lg bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] min-w-[105px]">
              <p className="text-[11px] font-medium text-[#556B82] dark:text-[#8A9DB2]">Upcoming Dates</p>
              <p className="text-lg font-bold text-[#1D2D3E] dark:text-[#EAECEE] mt-0.5 tabular-nums">
                {upcomingHearings.length}
              </p>
            </div>
            <div className="px-3.5 py-2.5 rounded-lg bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] min-w-[105px]">
              <p className="text-[11px] font-medium text-[#556B82] dark:text-[#8A9DB2]">Open Tasks</p>
              <p className="text-lg font-bold text-[#1D2D3E] dark:text-[#EAECEE] mt-0.5 tabular-nums">
                {openTasksCount}
              </p>
            </div>
            <div className="px-3.5 py-2.5 rounded-lg bg-[#EBF5FF] dark:bg-[#0070F2]/15 border border-[#B3D7FF] dark:border-[#0070F2]/30 min-w-[105px]">
              <p className="text-[11px] font-medium text-[#0070F2] dark:text-[#4DB1FF]">Leave Remaining</p>
              <p className={`text-lg font-bold mt-0.5 tabular-nums ${leaveAccentColor}`}>
                {displayedRemaining}d
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* 6 RESPONSIVE WORKSPACE BLOCKS */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* BLOCK 1: ASSIGNED CASES & MATTERS */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <Briefcase className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                  Assigned Cases &amp; Matters
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {activeStaffCases.length} active · {closedStaffCases.length} concluded
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('catalogue')}
              className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap shrink-0"
            >
              All Cases
            </button>
          </div>

          {staffCases.length === 0 ? (
            <div className="p-8 text-center space-y-1.5">
              <Briefcase className="w-7 h-7 text-slate-300 dark:text-slate-600 mx-auto" />
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                No case files assigned yet
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Matters where {staff.name} is listed as lead or assisting counsel appear here automatically.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[360px] overflow-y-auto">
              {staffCases.map((c) => {
                const closed = isCaseClosed(c);
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setSelectedCase(c)}
                    className="w-full text-left px-5 py-3.5 hover:bg-slate-50/90 dark:hover:bg-slate-800/50 transition cursor-pointer flex items-start justify-between gap-3 group"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                        <span className="font-mono font-semibold text-blue-700 dark:text-blue-400">
                          {c.suitNumber || c.firmRefNumber || 'Case File'}
                        </span>
                        <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                          ·
                        </span>
                        <span className="text-slate-500 dark:text-slate-400 truncate">
                          {c.branchName || c.branch || staff.branchName}
                        </span>
                      </div>
                      <p className="text-sm font-semibold text-slate-900 dark:text-white group-hover:text-blue-600 dark:group-hover:text-blue-400 transition line-clamp-2">
                        {c.title}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {c.stage || 'Active Litigation'}
                      </p>
                    </div>

                    <div className="flex flex-col items-end gap-1.5 shrink-0">
                      <span
                        className={`text-xs font-semibold ${
                          closed
                            ? 'text-slate-500 dark:text-slate-400'
                            : 'text-emerald-700 dark:text-emerald-400'
                        }`}
                      >
                        {c.status || (closed ? 'Closed' : 'Active')}
                      </span>
                      <ExternalLink className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-600 transition" />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* BLOCK 2: APPROVAL REQUESTS STATUS */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <ClipboardCheck className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                  Approval Requests Status
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {unifiedApprovals.filter((a) => a.status === 'Pending').length} pending ·{' '}
                  {unifiedApprovals.length} total items
                </p>
              </div>
            </div>
            {showApprovalsNav && (
              <button
                type="button"
                onClick={() => setActiveTab('approvals')}
                className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap shrink-0"
              >
                Approvals Queue
              </button>
            )}
          </div>

          {unifiedApprovals.length === 0 ? (
            <div className="p-8 text-center space-y-2">
              <ClipboardCheck className="w-7 h-7 text-slate-300 dark:text-slate-600 mx-auto" />
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                No approval requests on file
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Leave applications, vault releases, and workflow requests submitted by {staff.name} will be tracked here.
              </p>
              {onApplyLeave && (
                <button
                  type="button"
                  disabled={activeLeaveRestriction.blocked}
                  title={activeLeaveRestriction.message || undefined}
                  onClick={() => {
                    if (activeLeaveRestriction.blocked) return;
                    onApplyLeave(staff.id);
                  }}
                  className="mt-2 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#0070F2] hover:bg-[#0057D2] disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Submit Leave Request
                </button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[360px] overflow-y-auto">
              {unifiedApprovals.map((item) => {
                const badge = formatApprovalStatusBadge(item.status);
                const StatusIcon = badge.Icon;
                const isSelfLeave = Boolean(
                  item.kind === 'leave' &&
                    item.rawLeave &&
                    isLeaveRequester(currentActorIdentity, item.rawLeave)
                );
                const canReviewLeave = Boolean(
                  item.kind === 'leave' &&
                    item.rawLeave &&
                    item.status === 'Pending' &&
                    !isSelfLeave &&
                    (canActorReviewLevel1(currentActorIdentity, item.rawLeave) ||
                      canActorRouteLevel1(currentActorIdentity, item.rawLeave) ||
                      canActorReviewFinal(currentActorIdentity, item.rawLeave))
                );
                const canDecideWorkflow = Boolean(
                  item.kind === 'workflow' &&
                    item.status === 'Pending' &&
                    isAdmin &&
                    onDecideApproval &&
                    item.rawApproval
                );

                return (
                  <div
                    key={item.id}
                    className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                        <span className="font-mono font-semibold text-blue-700 dark:text-blue-400">
                          {item.code}
                        </span>
                        {item.stageLabel && (
                          <span
                            className={`text-[11px] font-medium ${
                              item.status === 'Approved'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : item.status === 'Rejected'
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-amber-700 dark:text-amber-300'
                            }`}
                          >
                            · {item.stageLabel}
                          </span>
                        )}
                      </div>
                      <p className="text-sm font-semibold text-slate-900 dark:text-white leading-snug">
                        {item.title}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 line-clamp-2">
                        {item.subtitle}
                      </p>
                      {item.rejectionReason && (
                        <p className="text-[11px] font-medium text-rose-600 dark:text-rose-400">
                          Declined: {item.rejectionReason}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {canReviewLeave && item.rawLeave ? (
                        <button
                          type="button"
                          onClick={() => {
                            if (onOpenLeaveReview) {
                              onOpenLeaveReview(item.rawLeave!);
                            } else {
                              setInternalReviewingLeave(item.rawLeave!);
                            }
                          }}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white text-xs font-semibold cursor-pointer"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Review
                        </button>
                      ) : canDecideWorkflow ? (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              if (item.rawApproval && onDecideApproval) {
                                onDecideApproval(item.rawApproval.id, 'Approved');
                              }
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Approve
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (item.rawApproval && onDecideApproval) {
                                onDecideApproval(item.rawApproval.id, 'Rejected');
                              }
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-rose-50 hover:text-rose-700 text-slate-700 dark:text-slate-300 text-xs font-semibold cursor-pointer"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            Decline
                          </button>
                        </>
                      ) : (
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-semibold whitespace-nowrap ${badge.className}`}
                        >
                          <StatusIcon className="w-3.5 h-3.5 shrink-0" />
                          <span>{item.badgeLabel || badge.label}</span>
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* BLOCK 3: CALENDAR & UPCOMING HEARINGS */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <Calendar className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                  Calendar &amp; Upcoming Hearings
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {upcomingHearings.length} scheduled appearance{upcomingHearings.length === 1 ? '' : 's'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('causelist')}
              className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap shrink-0"
            >
              Cause List Diary
            </button>
          </div>

          {upcomingHearings.length === 0 ? (
            <div className="p-8 text-center space-y-1.5">
              <Calendar className="w-7 h-7 text-slate-300 dark:text-slate-600 mx-auto" />
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                No upcoming court dates scheduled
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Hearings, mentions, and filing deadlines involving {staff.name} appear here once calendared.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[340px] overflow-y-auto">
              {upcomingHearings.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  onClick={() => {
                    if (h.linkedCase) setSelectedCase(h.linkedCase);
                    else setActiveTab('causelist');
                  }}
                  className="w-full text-left px-5 py-3.5 hover:bg-slate-50/90 dark:hover:bg-slate-800/50 transition cursor-pointer space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-blue-700 dark:text-blue-400">
                      <Gavel className="w-3.5 h-3.5 shrink-0" />
                      <span>{h.purpose}</span>
                    </span>
                    <span className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300 font-mono tabular-nums">
                      <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span>
                        {formatReadableDate(h.date)} · {h.time}
                      </span>
                    </span>
                  </div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-white leading-snug">
                    {h.caseTitle}
                  </p>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                    <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">
                      {h.suitNumber}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="truncate">{h.court}</span>
                    <span aria-hidden="true">·</span>
                    <span className="text-amber-700 dark:text-amber-400 font-medium">{h.status}</span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>

        {/* BLOCK 4: COMPLETED / CLOSED HEARINGS */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                  Completed &amp; Closed Hearings
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {completedHearings.length} concluded record{completedHearings.length === 1 ? '' : 's'}
                </p>
              </div>
            </div>
          </div>

          {completedHearings.length === 0 ? (
            <div className="p-8 text-center space-y-1.5">
              <CheckCircle2 className="w-7 h-7 text-slate-300 dark:text-slate-600 mx-auto" />
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                No concluded hearings recorded yet
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Completed appearances and disposed matters for {staff.name} will be archived here.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[340px] overflow-y-auto">
              {completedHearings.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    if (item.linkedCase) setSelectedCase(item.linkedCase);
                    else setActiveTab('causelist');
                  }}
                  className="w-full text-left px-5 py-3.5 hover:bg-slate-50/90 dark:hover:bg-slate-800/50 transition cursor-pointer space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-400">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span>{item.status}</span>
                    </span>
                    <span className="text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                      {formatReadableDate(item.date)}
                    </span>
                  </div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-white leading-snug">
                    {item.caseTitle}
                  </p>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                    <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">
                      {item.suitNumber}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="truncate">{item.court}</span>
                  </div>
                  {item.summary && (
                    <p className="text-xs text-slate-600 dark:text-slate-400 line-clamp-2">{item.summary}</p>
                  )}
                </button>
              ))}
            </div>
          )}
        </section>

        {/* BLOCK 5: BIRTHDAY & MILESTONES */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <Cake className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                  Birthday &amp; Milestones
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Celebration dates and colleague wishes
                </p>
              </div>
            </div>
            {birthdayMeta.isToday && (
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-rose-700 dark:text-rose-400 shrink-0">
                <Gift className="w-3.5 h-3.5" />
                <span>Birthday Today</span>
              </span>
            )}
          </div>

          {/* Milestone Details Row */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70">
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Birthday</p>
              <p className="text-sm font-bold text-slate-900 dark:text-white mt-1">
                {birthdayMeta.formattedDate !== 'Not recorded'
                  ? birthdayMeta.formattedDate
                  : staff.birthdayLabel || 'Not recorded'}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                {birthdayMeta.isToday
                  ? 'Celebrating today'
                  : birthdayMeta.daysUntil !== null
                  ? `In ${birthdayMeta.daysUntil} day${birthdayMeta.daysUntil === 1 ? '' : 's'}`
                  : 'Update DOB in HR profile to enable countdown'}
              </p>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70">
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Firm Milestone</p>
              <p className="text-sm font-bold text-slate-900 dark:text-white mt-1 truncate">
                {staff.roleTitle}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                {staff.joinedAt
                  ? `Member since ${formatReadableDate(staff.joinedAt)}`
                  : `${staff.branchName}`}
              </p>
            </div>
          </div>

          {/* Inline Wish Sender */}
          <form onSubmit={handleSubmitWish} className="space-y-2 pt-1">
            <label
              htmlFor="workspace-wish-input"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              Send a Birthday or Milestone Wish
            </label>
            <div className="flex items-center gap-2">
              <input
                id="workspace-wish-input"
                type="text"
                value={wishDraft}
                onChange={(e) => setWishDraft(e.target.value)}
                placeholder={`Write a warm note for ${staff.name.split(' ')[0]}...`}
                className="flex-1 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl px-3.5 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
              <button
                type="submit"
                disabled={sendingWish || !wishDraft.trim()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-semibold transition cursor-pointer shrink-0"
              >
                {sendingWish ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
                <span>Send</span>
              </button>
            </div>
          </form>

          {/* Wish Log */}
          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-700 dark:text-slate-300">Wish Log</span>
              <span className="text-slate-400 tabular-nums">{combinedWishes.length} posted</span>
            </div>
            {loadingWishes ? (
              <p className="text-xs text-slate-400 py-2">Loading wishes...</p>
            ) : combinedWishes.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 py-1">
                No wishes posted yet. Be the first to celebrate {staff.name.split(' ')[0]}.
              </p>
            ) : (
              <div className="space-y-2 max-h-40 overflow-y-auto pr-1">
                {combinedWishes.map((w) => (
                  <div
                    key={w.id}
                    className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800 text-xs"
                  >
                    <p className="text-slate-700 dark:text-slate-200">{w.message}</p>
                    <p className="text-[11px] text-slate-400 mt-1 tabular-nums">
                      {w.sender} · {w.createdAt}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* BLOCK 6: STAFF HR MODULES (LEAVE ENTITLEMENT + ASSIGNED TASKS) */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <CalendarClock className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                  Staff HR Modules &amp; Workload
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Leave entitlement progress, leave history, and assigned tasks
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    setAdjustLeaveTypeCode('annual');
                    setAdjustDirection('increase');
                    setAdjustDaysInput('1');
                    setAdjustReason('');
                    setIsAdjustModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-bold cursor-pointer whitespace-nowrap"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>Adjust Balance</span>
                </button>
              )}
              {onApplyLeave && (
                <button
                  type="button"
                  disabled={activeLeaveRestriction.blocked}
                  title={activeLeaveRestriction.message || undefined}
                  onClick={() => {
                    if (activeLeaveRestriction.blocked) return;
                    onApplyLeave(staff.id);
                  }}
                  className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline disabled:opacity-50 disabled:cursor-not-allowed disabled:no-underline cursor-pointer whitespace-nowrap shrink-0"
                >
                  + Apply for Leave
                </button>
              )}
            </div>
          </div>

          {activeLeaveRestriction.blocked && (
            <div
              role="alert"
              className="p-3 rounded-lg bg-[#FFF2F2] dark:bg-rose-950/35 border border-[#F7C4C4] dark:border-rose-800/70 text-[#AA0808] dark:text-rose-200 flex items-start gap-2 text-xs"
            >
              <AlertTriangle className="w-4 h-4 text-[#AA0808] dark:text-rose-400 shrink-0 mt-0.5" />
              <p className="leading-relaxed font-medium">{activeLeaveRestriction.message}</p>
            </div>
          )}

          {/* Annual Leave Progress Bar & Year Selector (Current Cycle + Past-Year Snapshots) */}
          <div className="p-4 rounded-xl bg-slate-50/80 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700/80 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <p className="text-xs font-bold text-slate-900 dark:text-white">
                  Annual Leave Balance ({selectedLeaveYear})
                </p>
                {selectedLeaveYear < currentEatYear && (
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-200/80 dark:bg-slate-700 text-slate-700 dark:text-slate-200">
                    {staffLeaveYearSummary.hasArchivedSnapshots
                      ? 'Archived Snapshot'
                      : 'Past Year'}
                  </span>
                )}
              </div>
              <select
                aria-label="Leave Balance Year"
                value={selectedLeaveYear}
                onChange={(e) => setSelectedLeaveYear(Number(e.target.value))}
                className="bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2 py-1 text-[11px] font-semibold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-blue-500"
              >
                {availableLeaveYears.map((yr) => (
                  <option key={yr} value={yr}>
                    {yr} {yr === currentEatYear ? '(Current)' : '(Archive)'}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-2">
              <div className="space-y-0.5">
                <p className="text-xs text-slate-800 dark:text-slate-100 tabular-nums leading-relaxed">
                  <strong className="font-semibold">Annual Leave:</strong>{' '}
                  <strong className="text-[#0070F2] dark:text-[#4DB1FF]">
                    {displayedRemaining} day{displayedRemaining === 1 ? '' : 's'} available
                  </strong>
                  {' · '}
                  <strong className="text-amber-700 dark:text-amber-300">
                    {displayedPending} day{displayedPending === 1 ? '' : 's'} pending
                  </strong>
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                  Approved: {displayedUsed}d
                  {selectedLeaveYear === currentEatYear && staff.otherLeaveDays > 0
                    ? ` · Other: ${staff.otherLeaveDays}d`
                    : ''}
                  {selectedYearAnnualRow && selectedYearAnnualRow.hasInitialAllocation
                    ? ` · Initial setup: ${selectedYearAnnualRow.permittedDays}d`
                    : ''}
                  {selectedYearAnnualRow && selectedYearAnnualRow.adjustedDays !== 0
                    ? ` · Adjusted: ${
                        selectedYearAnnualRow.adjustedDays > 0
                          ? `+${selectedYearAnnualRow.adjustedDays}d`
                          : `${selectedYearAnnualRow.adjustedDays}d`
                      }`
                    : ''}
                </p>
              </div>
              <div className="text-right tabular-nums shrink-0">
                <span className={`text-base font-bold ${leaveAccentColor}`}>{displayedRemaining}</span>
                <span className="text-xs font-semibold text-slate-400"> / {displayedEntitlement}d</span>
                <p className="text-[10px] text-slate-500 dark:text-slate-400">{leavePct}% available</p>
              </div>
            </div>

            <div
              role="progressbar"
              aria-label={`${staff.name} available annual leave days`}
              aria-valuenow={displayedRemaining}
              aria-valuemin={0}
              aria-valuemax={displayedEntitlement}
              className="h-2.5 w-full rounded-full bg-slate-200 dark:bg-slate-700/80 overflow-hidden"
            >
              <div
                className={`h-full rounded-full transition-all duration-500 ${leaveBarColor}`}
                style={{ width: `${leavePct}%` }}
              />
            </div>

            {/* Per-Leave-Type Entitlements Breakdown */}
            {staffLeaveYearSummary.rows.length > 0 && (
              <div className="pt-2 border-t border-slate-200/70 dark:border-slate-700/70 grid grid-cols-1 sm:grid-cols-2 gap-2">
                {staffLeaveYearSummary.rows.map((row) => (
                    <div
                      key={`${row.leaveTypeCode}-${row.year}`}
                      className="px-3 py-2 rounded-lg bg-white dark:bg-slate-900/80 border border-slate-200/70 dark:border-slate-700/70"
                    >
                      <p className="text-[11px] font-semibold text-slate-800 dark:text-slate-100 truncate">
                        {row.leaveTypeName}
                      </p>
                      <p className="text-[11px] text-slate-700 dark:text-slate-200 tabular-nums mt-0.5 leading-snug">
                        <strong className="text-[#0070F2] dark:text-[#4DB1FF]">
                          {row.remainingDays}d available
                        </strong>
                        {' · '}
                        <strong className="text-amber-700 dark:text-amber-300">
                          {row.pendingDays}d pending
                        </strong>
                      </p>
                      <p className="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                        Entitlement: {row.totalEntitlement}d · Approved: {row.approvedDays}d
                        {row.adjustedDays !== 0
                          ? ` · Adj: ${row.adjustedDays > 0 ? `+${row.adjustedDays}d` : `${row.adjustedDays}d`}`
                          : ''}
                      </p>
                    </div>
                  ))}
              </div>
            )}

            {/* Super Admin Balance Adjustments Log for this Staff Member */}
            {staffAdjustmentsForYear.length > 0 && (
              <div className="pt-2 border-t border-slate-200/70 dark:border-slate-700/70 space-y-1.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Super Admin Balance Adjustments ({selectedLeaveYear})
                </p>
                <div className="space-y-1 max-h-36 overflow-y-auto">
                  {staffAdjustmentsForYear.map((adj) => (
                    <div
                      key={adj.id}
                      className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-700/80 text-[11px] flex items-start justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {adj.leave_type_name}:
                        </span>{' '}
                        <span className="text-slate-600 dark:text-slate-300">{adj.reason}</span>
                        <div className="text-[10px] text-slate-400">
                          By {adj.adjusted_by_name} ·{' '}
                          {new Date(adj.created_at).toLocaleDateString('en-GB', {
                            day: '2-digit',
                            month: 'short',
                            year: 'numeric',
                          })}
                        </div>
                      </div>
                      <span
                        className={`px-1.5 py-0.5 rounded font-mono font-bold text-[10px] shrink-0 ${
                          adj.delta_days > 0
                            ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                            : 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800'
                        }`}
                      >
                        {adj.delta_days > 0 ? `+${adj.delta_days}d` : `${adj.delta_days}d`}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Leave History for Selected Year */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-700 dark:text-slate-300">
                Leave History ({selectedLeaveYear})
              </span>
              <span className="text-slate-400 tabular-nums">
                {leavesForSelectedYear.length} in {selectedLeaveYear} · {staffLeaves.length} total
              </span>
            </div>
            {leavesForSelectedYear.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No leave entries logged for {staff.name.split(' ')[0]} in {selectedLeaveYear}.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-100 dark:border-slate-800 rounded-xl overflow-hidden">
                {leavesForSelectedYear.slice(0, 8).map((lr) => {
                  const display = getLeaveDisplayStatus(lr);
                  const badge = formatApprovalStatusBadge(display.statusBucket);
                  const breakdown = calculateUgandaLeaveBreakdown(
                    lr.start_date,
                    lr.end_date,
                    configuredHolidays
                  );
                  const workingDays = breakdown.workingDays;
                  const exclusionsClause = formatLeaveExclusionsClause(
                    breakdown.weekendDays,
                    breakdown.excludedHolidays
                  );
                  const splitByYear = splitLeaveWorkingDaysByYear(
                    lr.start_date,
                    lr.end_date,
                    configuredHolidays
                  );
                  const splitEntries = Object.entries(splitByYear);
                  const isCrossYear = splitEntries.length > 1;
                  const approverName = getLeaveAssignedApproverName(
                    display.meta,
                    lr.finalApproverName || lr.level1ApproverName || null
                  );
                  const statusMessage = buildHrisLeaveStatusMessage({
                    statusBucket: display.statusBucket,
                    approverName,
                    declineReason: lr.rejectionReason || display.meta.rejectionReason || null,
                    cancellationReason:
                      lr.cancellationReason || display.meta.cancellationReason || null,
                  });
                  const attachment = resolveLeaveAttachment(lr, display.meta);
                  return (
                    <div
                      key={lr.id}
                      className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs bg-white dark:bg-slate-900"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <p className="font-semibold text-slate-900 dark:text-white truncate">
                          {lr.leave_type} ·{' '}
                          <span className="tabular-nums">
                            {workingDays} day{workingDays === 1 ? '' : 's'} requested
                          </span>
                          {exclusionsClause ? (
                            <span className="font-normal text-slate-500 dark:text-slate-400">
                              {' '}
                              {exclusionsClause}
                            </span>
                          ) : null}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                          {lr.start_date} to {lr.end_date}
                          {isCrossYear
                            ? ` (${splitEntries.map(([y, d]) => `${y}: ${d}d`).join(' · ')})`
                            : ''}
                        </p>
                        {statusMessage && (
                          <p
                            className={`text-[11px] font-medium ${
                              display.statusBucket === 'Approved'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : display.statusBucket === 'Rejected'
                                ? 'text-rose-600 dark:text-rose-400'
                                : display.statusBucket === 'Cancelled'
                                ? 'text-slate-500 dark:text-slate-400'
                                : 'text-amber-700 dark:text-amber-300'
                            }`}
                          >
                            {statusMessage}
                          </p>
                        )}
                        {attachment && (
                          <div className="mt-0.5">
                            {attachment.url ? (
                              <a
                                href={attachment.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline"
                              >
                                <Paperclip className="w-3 h-3 shrink-0" />
                                <span className="truncate max-w-[200px]">{attachment.name}</span>
                              </a>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                                <Paperclip className="w-3 h-3 shrink-0" />
                                <span className="truncate max-w-[200px]">{attachment.name}</span>
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold shrink-0 ${badge.className}`}
                      >
                        {display.badgeLabel}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Assigned Tasks & Workload */}
          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200">
                <ListChecks className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                <span>Assigned Tasks &amp; Workload ({staffTasks.length})</span>
              </div>
              {onDelegateTask && (
                <button
                  type="button"
                  onClick={() => onDelegateTask(staff.name)}
                  className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  + Assign Task
                </button>
              )}
            </div>

            {staffTasks.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No active workflow tasks delegated to {staff.name.split(' ')[0]}.
              </p>
            ) : (
              <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
                {staffTasks.map((task) => {
                  const prioColor =
                    task.priority === 'URGENT'
                      ? 'text-rose-700 dark:text-rose-400'
                      : task.priority === 'HIGH'
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-blue-700 dark:text-blue-400';
                  const statusColor =
                    task.status === 'Completed'
                      ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                      : task.status === 'In Progress'
                      ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700';

                  return (
                    <div
                      key={task.id}
                      className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70 flex items-start justify-between gap-3"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-x-2 text-[11px]">
                          <span className={`font-bold ${prioColor}`}>{task.priority}</span>
                          <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                            ·
                          </span>
                          <span className="font-mono font-semibold text-slate-600 dark:text-slate-300">
                            {task.caseCode}
                          </span>
                          <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                            ·
                          </span>
                          <span className="text-slate-500 dark:text-slate-400 tabular-nums">
                            Due {task.dueDate}
                          </span>
                        </div>
                        <p
                          className={`text-xs font-semibold leading-snug ${
                            task.status === 'Completed'
                              ? 'line-through text-slate-400'
                              : 'text-slate-900 dark:text-white'
                          }`}
                        >
                          {task.title}
                        </p>
                      </div>

                      {onCycleTaskStatus ? (
                        <button
                          type="button"
                          onClick={() => onCycleTaskStatus(task.id)}
                          title="Click to cycle status (Todo → In Progress → Completed)"
                          className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold cursor-pointer whitespace-nowrap shrink-0 ${statusColor}`}
                        >
                          {task.status}
                        </button>
                      ) : (
                        <span
                          className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold whitespace-nowrap shrink-0 ${statusColor}`}
                        >
                          {task.status}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      </div>

      {internalReviewingLeave && (
        <LeaveReviewModal
          leaveId={internalReviewingLeave.id}
          initialLeave={internalReviewingLeave}
          onClose={() => setInternalReviewingLeave(null)}
          onDecisionComplete={() => {
            setLeaveWorkflowTick((v) => v + 1);
            setInternalReviewingLeave(null);
          }}
        />
      )}

      {isAdjustModalOpen && isAdmin && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl w-full max-w-lg overflow-hidden">
            <div className="bg-slate-950 px-6 py-4 text-white flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold">
                  Adjust Leave Balance · {staff.name}
                </h2>
                <p className="text-[11px] text-slate-400">
                  Manual Super Admin balance adjustment ({selectedLeaveYear}) with mandatory audit reason
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsAdjustModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveAdjustment} className="p-6 space-y-4 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Leave Category <span className="text-rose-500">*</span>
                </label>
                <select
                  required
                  value={adjustLeaveTypeCode}
                  onChange={(e) => setAdjustLeaveTypeCode(e.target.value)}
                  className="w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 font-medium focus:ring-2 focus:ring-blue-500 focus:outline-none"
                >
                  {leaveTypePolicies
                    .filter((t) => t.isActive)
                    .map((t) => (
                      <option key={t.code} value={t.code}>
                        {t.name} (Standard: {t.permittedDays}d)
                      </option>
                    ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Adjustment Action <span className="text-rose-500">*</span>
                  </label>
                  <select
                    value={adjustDirection}
                    onChange={(e) =>
                      setAdjustDirection(e.target.value as 'increase' | 'decrease')
                    }
                    className="w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 font-semibold focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  >
                    <option value="increase">Increase / Refund Days (+)</option>
                    <option value="decrease">Decrease / Deduct Days (-)</option>
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Working Days <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="number"
                    required
                    min={1}
                    max={365}
                    value={adjustDaysInput}
                    onChange={(e) => setAdjustDaysInput(e.target.value)}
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
                  value={adjustReason}
                  onChange={(e) => setAdjustReason(e.target.value)}
                  placeholder="e.g. Recalled from annual leave 3 days early for urgent Commercial Court hearing."
                  className="w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setIsAdjustModalOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingAdjustment || !adjustReason.trim()}
                  className="px-5 py-2 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white font-semibold disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {savingAdjustment && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Record Balance Adjustment</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
