import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  Clock,
  FileText,
  Loader2,
  Lock,
  Trash2,
  UploadCloud,
  User,
  UserCheck,
  X,
} from 'lucide-react';
import type { PublicHolidayConfig } from '../../utils/ugandaHolidays';
import { calculateUgandaLeaveBreakdown } from '../../utils/ugandaHolidays';
import {
  LEAVE_ADJUSTMENTS_UPDATED_EVENT,
  LEAVE_TYPES_UPDATED_EVENT,
  buildLeaveBalanceReport,
  checkLeaveBalanceWarning,
  getCurrentEatIsoDate,
  getCurrentEatYear,
  loadInitialLeaveAllocations,
  loadLeaveBalanceAdjustments,
  loadLeaveTypes,
  matchLeaveTypePolicy,
  readCachedInitialLeaveAllocations,
  readCachedLeaveBalanceAdjustments,
  readCachedLeaveTypes,
  sanitizeSharedLeaveTypes,
  validateLeaveDatesCurrentForward,
  type LeaveBalanceAdjustmentRecord,
  type LeaveBalanceCheckResult,
  type LeaveReportRequestInput,
  type LeaveTypePolicy,
  type LeaveYearSnapshotRecord,
  type StaffInitialLeaveAllocationRecord,
} from '../../utils/leavePolicy';
import {
  formatLeaveAttachmentSize,
  LEAVE_ATTACHMENT_ALLOWED_EXTENSIONS,
  LEAVE_ATTACHMENT_MAX_FILES,
  validateLeaveAttachmentFile,
  validateLeaveAttachmentFiles,
} from '../../lib/hrSupabase';
import {
  checkActiveLeaveRequestRestriction,
  computeStaffLeaveBalances,
  fetchLiveLeaveRequests,
  getEligibleLevel1Approvers,
  loadUnifiedStaffDirectorySafe,
  mergeLeaveRecordsDeterministic,
  normalizeLeaveRecord,
  type CleanApproverOption,
  type LeaveActorIdentity,
} from '../../lib/leaveWorkflow';
import type { UnifiedStaffMember } from '../../lib/staffDirectory';

export interface LeaveModalStaffOption {
  id: string;
  userId?: string | null;
  employeeId?: string | null;
  email: string;
  name: string;
  department?: string | null;
  jobTitle?: string | null;
  subtitle?: string | null;
}

export interface ProgressiveLeaveSubmitPayload {
  staffId: string;
  employeeId: string;
  userId?: string | null;
  email: string;
  name: string;
  department?: string | null;
  jobTitle?: string | null;
  leaveType: string;
  startDate: string;
  endDate: string;
  workingDays: number;
  reason: string;
  approver: CleanApproverOption;
  attachmentFile: File | null;
  attachmentFiles: File[];
  balanceCheck: ReturnType<typeof checkLeaveBalanceWarning>;
}

export interface ProgressiveLeaveRequestModalProps {
  isOpen: boolean;
  title?: string;
  subtitle?: string;
  submitLabel?: string;
  onClose: () => void;
  onSubmit: (payload: ProgressiveLeaveSubmitPayload) => Promise<void> | void;
  /** Optional staff directory options when admins/HR apply on behalf of a staff member */
  staffOptions?: LeaveModalStaffOption[];
  initialStaffId?: string;
  /** Fixed requester identity used when staffOptions is not supplied (self-service) */
  fixedRequester?: {
    id: string;
    userId?: string | null;
    employeeId?: string | null;
    email: string;
    name: string;
    department?: string | null;
    jobTitle?: string | null;
  };
  initialLeaveType?: string;
  leaveTypes: LeaveTypePolicy[];
  leaveRequests: LeaveReportRequestInput[];
  snapshots?: LeaveYearSnapshotRecord[];
  configuredHolidays?: PublicHolidayConfig[];
  unifiedStaffDirectory: UnifiedStaffMember[];
  requireReason?: boolean;
  submitting?: boolean;
}

const LEAVE_APPLICATION_NOTES = [
  {
    key: 'advance_notice',
    text: 'This Application must be submitted at least 5 working days in advance.',
  },
  {
    key: 'matters_report',
    text: 'Attach a full report of the status of matters being handled.',
  },
  {
    key: 'medical_certificate',
    text: 'Attach you Medical Certificate for Sick Leave.',
  },
  {
    key: 'emergency_admin',
    text: 'Notify admin for Emergency Leave.',
  },
  {
    key: 'mandate_approval',
    text: 'Leave is Only deemed approved when all signing mandates have approved.',
  },
  {
    key: 'misconduct',
    text: 'Leave without approval will be deemed misconduct.',
  },
] as const;

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

function formatReviewDate(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(isoDate || '').trim());
  if (!match) return isoDate;
  const year = match[1];
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);
  const monthLabel = SHORT_MONTHS[monthIdx];
  if (!monthLabel || Number.isNaN(day)) return isoDate;
  return `${monthLabel} ${day}, ${year}`;
}

export const ProgressiveLeaveRequestModal: React.FC<ProgressiveLeaveRequestModalProps> = ({
  isOpen,
  title = 'Request Leave',
  submitLabel = 'Submit Leave Request',
  onClose,
  onSubmit,
  staffOptions,
  initialStaffId = '',
  fixedRequester,
  initialLeaveType = '',
  leaveTypes,
  leaveRequests,
  snapshots = [],
  configuredHolidays,
  unifiedStaffDirectory,
  requireReason = true,
  submitting = false,
}) => {
  const safeStaffOptions = useMemo(
    () => (Array.isArray(staffOptions) ? staffOptions : []),
    [staffOptions]
  );
  const [sharedLeaveTypes, setSharedLeaveTypes] = useState<LeaveTypePolicy[]>(() =>
    sanitizeSharedLeaveTypes(
      Array.isArray(leaveTypes) && leaveTypes.length > 0
        ? leaveTypes
        : readCachedLeaveTypes()
    )
  );

  const [sharedInitialAllocations, setSharedInitialAllocations] = useState<
    StaffInitialLeaveAllocationRecord[]
  >(() => readCachedInitialLeaveAllocations());
  const [sharedAdjustments, setSharedAdjustments] = useState<
    LeaveBalanceAdjustmentRecord[]
  >(() => readCachedLeaveBalanceAdjustments());

  useEffect(() => {
    if (Array.isArray(leaveTypes) && leaveTypes.length > 0) {
      setSharedLeaveTypes(sanitizeSharedLeaveTypes(leaveTypes));
    } else {
      setSharedLeaveTypes(readCachedLeaveTypes());
    }
  }, [leaveTypes]);

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') return;
    const syncSharedTypes = () => setSharedLeaveTypes(readCachedLeaveTypes());
    const syncSharedAdjustments = () => {
      setSharedInitialAllocations(readCachedInitialLeaveAllocations());
      setSharedAdjustments(readCachedLeaveBalanceAdjustments());
    };
    window.addEventListener(LEAVE_TYPES_UPDATED_EVENT, syncSharedTypes);
    window.addEventListener(LEAVE_ADJUSTMENTS_UPDATED_EVENT, syncSharedAdjustments);
    return () => {
      window.removeEventListener(LEAVE_TYPES_UPDATED_EVENT, syncSharedTypes);
      window.removeEventListener(LEAVE_ADJUSTMENTS_UPDATED_EVENT, syncSharedAdjustments);
    };
  }, [isOpen]);

  const safeLeaveTypes = useMemo(
    () => sanitizeSharedLeaveTypes(sharedLeaveTypes),
    [sharedLeaveTypes]
  );
  const [liveLeaveRequests, setLiveLeaveRequests] = useState<Record<string, any>[] | null>(null);
  const safeLeaveRequests = useMemo(() => {
    const incoming = Array.isArray(leaveRequests) ? leaveRequests : [];
    const live = Array.isArray(liveLeaveRequests) ? liveLeaveRequests : [];
    const byId = new Map<string, any>();
    const noId: any[] = [];
    const upsert = (row: any) => {
      if (!row || typeof row !== 'object') return;
      const norm = normalizeLeaveRecord(row, configuredHolidays);
      const id = String(norm.id || '').trim();
      if (!id) {
        noId.push(norm);
        return;
      }
      const prev = byId.get(id);
      byId.set(
        id,
        prev ? mergeLeaveRecordsDeterministic(prev, norm, configuredHolidays) : norm
      );
    };
    incoming.forEach(upsert);
    live.forEach(upsert);
    return [...Array.from(byId.values()), ...noId];
  }, [leaveRequests, liveLeaveRequests, configuredHolidays]);
  const safeSnapshots = useMemo(
    () => (Array.isArray(snapshots) ? snapshots : []),
    [snapshots]
  );
  const [liveDirectory, setLiveDirectory] = useState<UnifiedStaffMember[] | null>(null);
  const safeDirectory = useMemo(
    () =>
      Array.isArray(liveDirectory)
        ? liveDirectory
        : Array.isArray(unifiedStaffDirectory)
        ? unifiedStaffDirectory
        : [],
    [liveDirectory, unifiedStaffDirectory]
  );

  const isStaffSelectable = safeStaffOptions.length > 0;
  const currentEatYear = useMemo(() => getCurrentEatYear(), []);
  const todayIso = useMemo(() => getCurrentEatIsoDate(), [isOpen]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [selectedStaffId, setSelectedStaffId] = useState<string>(initialStaffId);
  const [leaveType, setLeaveType] = useState<string>(initialLeaveType);
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  const [approverId, setApproverId] = useState<string>('');
  const [reason, setReason] = useState<string>('');
  const [attachmentFiles, setAttachmentFiles] = useState<File[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isDragActive, setIsDragActive] = useState<boolean>(false);
  const [localSubmitting, setLocalSubmitting] = useState<boolean>(false);
  const [submitTimedOut, setSubmitTimedOut] = useState<boolean>(false);

  const wasOpenRef = useRef<boolean>(false);
  const isSubmittingRef = useRef<boolean>(false);
  const isMountedRef = useRef<boolean>(true);
  const formScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!submitting) {
      setSubmitTimedOut(false);
    }
  }, [submitting]);

  const effectiveSubmitting = localSubmitting || (submitting && !submitTimedOut);

  // Reset form cleanly only when modal transitions from closed -> open and sync shared leave types from PocketBase
  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      isSubmittingRef.current = false;
      setLocalSubmitting(false);
      setSubmitTimedOut(false);
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;

    let cancelled = false;
    void Promise.all([
      loadLeaveTypes({ forceRefresh: true }).catch(() => null),
      loadInitialLeaveAllocations({ forceRefresh: true }).catch(() =>
        readCachedInitialLeaveAllocations()
      ),
      loadLeaveBalanceAdjustments({ forceRefresh: true }).catch(() =>
        readCachedLeaveBalanceAdjustments()
      ),
      loadUnifiedStaffDirectorySafe(undefined, true).catch(() => null),
      fetchLiveLeaveRequests({ forceRefresh: true, pageSize: 200 }).catch(() => null),
    ]).then(([typesRes, allocs, adjs, freshDir, liveLeavesRes]) => {
      if (cancelled) return;
      if (typesRes?.policies?.length) {
        setSharedLeaveTypes(sanitizeSharedLeaveTypes(typesRes.policies));
      }
      if (Array.isArray(allocs)) {
        setSharedInitialAllocations(allocs);
      }
      if (Array.isArray(adjs)) {
        setSharedAdjustments(adjs);
      }
      if (Array.isArray(freshDir) && freshDir.length > 0) {
        setLiveDirectory(freshDir);
      }
      if (liveLeavesRes && Array.isArray(liveLeavesRes.data) && liveLeavesRes.data.length > 0) {
        setLiveLeaveRequests(liveLeavesRes.data);
      }
    });

    const defaultStaff = isStaffSelectable
      ? initialStaffId || (safeStaffOptions.length === 1 ? safeStaffOptions[0].id : '')
      : fixedRequester?.id || '';
    setSelectedStaffId(defaultStaff);
    const cleanedInitialLeaveType =
      initialLeaveType &&
      safeLeaveTypes.some(
        (lt) =>
          lt.isActive &&
          lt.name.toLowerCase() === initialLeaveType.trim().toLowerCase()
      )
        ? initialLeaveType
        : '';
    setLeaveType(cleanedInitialLeaveType);
    setStartDate('');
    setEndDate('');
    setApproverId('');
    setReason('');
    setAttachmentFiles([]);
    setFileError(null);
    setSubmitError(null);
    setIsDragActive(false);
    isSubmittingRef.current = false;
    setLocalSubmitting(false);
    setSubmitTimedOut(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    return () => {
      cancelled = true;
    };
  }, [isOpen, isStaffSelectable, initialStaffId, initialLeaveType, fixedRequester?.id, safeStaffOptions]);

  // Escape key close
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !effectiveSubmitting) {
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isOpen, effectiveSubmitting, onClose]);

  const activeLeaveTypes = useMemo(
    () => safeLeaveTypes.filter((lt) => lt && lt.isActive),
    [safeLeaveTypes]
  );

  // Clear selection if leave type was removed from the shared list
  useEffect(() => {
    if (
      leaveType &&
      !activeLeaveTypes.some(
        (lt) => lt.name.toLowerCase() === leaveType.trim().toLowerCase()
      )
    ) {
      setLeaveType('');
    }
  }, [activeLeaveTypes, leaveType]);

  const activeRequester = useMemo(() => {
    if (isStaffSelectable) {
      const matched = safeStaffOptions.find((s) => s.id === selectedStaffId) || null;
      if (!matched) return null;
      return {
        staffId: matched.id,
        employeeId: matched.employeeId || matched.id,
        userId: matched.userId || null,
        email: matched.email || '',
        name: matched.name || 'Staff Member',
        department: matched.department || null,
        jobTitle: matched.jobTitle || null,
      };
    }
    if (!fixedRequester) return null;
    return {
      staffId: fixedRequester.id,
      employeeId: fixedRequester.employeeId || fixedRequester.id,
      userId: fixedRequester.userId || null,
      email: fixedRequester.email || '',
      name: fixedRequester.name || 'Staff Member',
      department: fixedRequester.department || null,
      jobTitle: fixedRequester.jobTitle || null,
    };
  }, [isStaffSelectable, safeStaffOptions, selectedStaffId, fixedRequester]);

  const currentYearReport = useMemo(() => {
    if (!activeRequester) return null;
    return computeStaffLeaveBalances({
      year: currentEatYear,
      employees: [
        {
          id: activeRequester.employeeId || activeRequester.userId || activeRequester.email || 'requester',
          user_id: activeRequester.userId || undefined,
          full_name: activeRequester.name,
          email: activeRequester.email,
          department: activeRequester.department || undefined,
          job_title: activeRequester.jobTitle || undefined,
        },
      ],
      leaveRequests: safeLeaveRequests,
      leaveTypes: safeLeaveTypes,
      snapshots: safeSnapshots,
      initialAllocations: sharedInitialAllocations,
      adjustments: sharedAdjustments,
      configuredHolidays,
    }).report;
  }, [
    activeRequester,
    currentEatYear,
    safeLeaveRequests,
    safeLeaveTypes,
    safeSnapshots,
    sharedInitialAllocations,
    sharedAdjustments,
    configuredHolidays,
  ]);

  const selectedPolicy = useMemo(
    () => (leaveType ? matchLeaveTypePolicy(leaveType, safeLeaveTypes) : undefined),
    [leaveType, safeLeaveTypes]
  );

  const selectedBalanceRow = useMemo(() => {
    if (!selectedPolicy || !currentYearReport) return null;
    return (
      currentYearReport.rows.find((row) => row.leaveTypeCode === selectedPolicy.code) || null
    );
  }, [selectedPolicy, currentYearReport]);

  const hasBothDates = Boolean(startDate && endDate);
  const dateRestriction = useMemo(
    () => validateLeaveDatesCurrentForward(startDate, endDate, todayIso),
    [startDate, endDate, todayIso]
  );
  const dateBreakdown = useMemo(
    () =>
      hasBothDates && dateRestriction.valid
        ? calculateUgandaLeaveBreakdown(startDate, endDate, configuredHolidays)
        : {
            isValidRange: false,
            totalCalendarDays: 0,
            workingDays: 0,
            weekendDays: 0,
            excludedHolidays: [],
          },
    [hasBothDates, dateRestriction.valid, startDate, endDate, configuredHolidays]
  );

  const balanceCheck = useMemo<LeaveBalanceCheckResult>(() => {
    if (!activeRequester || !leaveType) {
      return {
        hasWarning: false,
        isHardBlocked: false,
        spansMultipleYears: false,
        requestedDaysTotal: 0,
        yearBreakdowns: [],
        message: null,
        policy: selectedPolicy ?? null,
      };
    }
    return checkLeaveBalanceWarning({
      employeeId: activeRequester.employeeId || activeRequester.staffId,
      employeeUserId: activeRequester.userId,
      employeeEmail: activeRequester.email,
      leaveTypeName: leaveType,
      startDate: hasBothDates ? startDate : `${currentEatYear}-01-01`,
      endDate: hasBothDates ? endDate : `${currentEatYear}-01-01`,
      leaveRequests: safeLeaveRequests,
      leaveTypes: safeLeaveTypes,
      snapshots: safeSnapshots,
      initialAllocations: sharedInitialAllocations,
      adjustments: sharedAdjustments,
      configuredHolidays,
    });
  }, [
    activeRequester,
    leaveType,
    selectedPolicy,
    hasBothDates,
    startDate,
    endDate,
    currentEatYear,
    safeLeaveRequests,
    safeLeaveTypes,
    safeSnapshots,
    sharedInitialAllocations,
    sharedAdjustments,
    configuredHolidays,
  ]);

  const activeLeaveRestriction = useMemo(() => {
    if (!activeRequester) {
      return checkActiveLeaveRequestRestriction({ requester: null, leaveRequests: [] });
    }
    return checkActiveLeaveRequestRestriction({
      requester: {
        id: activeRequester.userId || activeRequester.employeeId || activeRequester.staffId,
        userId: activeRequester.userId || null,
        employeeId: activeRequester.employeeId || activeRequester.staffId || null,
        email: activeRequester.email || null,
        name: activeRequester.name || null,
      },
      leaveRequests: safeLeaveRequests as Array<Record<string, any>>,
      staffDirectory: safeDirectory as Array<Record<string, any>>,
      todayIso,
      isSelf: !isStaffSelectable,
      subjectName: activeRequester.name,
    });
  }, [activeRequester, safeLeaveRequests, safeDirectory, todayIso, isStaffSelectable]);

  const eligibleApprovers = useMemo(() => {
    const requesterIdentity: LeaveActorIdentity | null = activeRequester
      ? {
          id: activeRequester.userId || activeRequester.employeeId || activeRequester.staffId,
          userId: activeRequester.userId || null,
          employeeId: activeRequester.employeeId || null,
          email: activeRequester.email || null,
          name: activeRequester.name || null,
        }
      : null;
    return getEligibleLevel1Approvers(safeDirectory, requesterIdentity);
  }, [safeDirectory, activeRequester]);

  useEffect(() => {
    if (approverId && !eligibleApprovers.some((opt) => opt.id === approverId)) {
      setApproverId('');
    }
  }, [eligibleApprovers, approverId]);

  if (!isOpen) return null;

  // Balance formatting helpers for Step 1 card
  const totalEntitlement =
    selectedBalanceRow?.totalEntitlement ?? selectedPolicy?.permittedDays ?? 0;
  const carryOverDays = selectedBalanceRow?.carryOverDays ?? 0;
  const approvedDays = selectedBalanceRow?.approvedDays ?? 0;
  const pendingDays = selectedBalanceRow?.pendingDays ?? 0;
  const remainingDays = selectedBalanceRow?.remainingDays ?? totalEntitlement;
  const availableRemainingAfterPending = Math.max(0, remainingDays - pendingDays);

  const currentYearRequestedDays = hasBothDates && dateBreakdown.isValidRange
    ? balanceCheck.yearBreakdowns.find((b) => b.year === currentEatYear)?.requestedDays ?? 0
    : 0;
  const exceedsCurrentYearRemaining =
    currentYearRequestedDays > 0 &&
    (currentYearRequestedDays > remainingDays ||
      currentYearRequestedDays > availableRemainingAfterPending);
  const exceedsRemainingBalance = Boolean(
    hasBothDates &&
      dateBreakdown.isValidRange &&
      dateBreakdown.workingDays > 0 &&
      (balanceCheck.isHardBlocked ||
        balanceCheck.hasWarning ||
        exceedsCurrentYearRemaining ||
        dateBreakdown.workingDays > remainingDays)
  );
  const projectedAfterRequest = Math.max(
    0,
    availableRemainingAfterPending - currentYearRequestedDays
  );
  const remainingAfterApproval =
    currentYearRequestedDays > 0
      ? projectedAfterRequest
      : balanceCheck.yearBreakdowns.length > 0
      ? Math.max(0, balanceCheck.yearBreakdowns[0].projectedRemaining)
      : Math.max(0, availableRemainingAfterPending - dateBreakdown.workingDays);
  const excludedSummaryParts: string[] = [];
  if (dateBreakdown.weekendDays > 0) {
    excludedSummaryParts.push(
      `${dateBreakdown.weekendDays} weekend day${dateBreakdown.weekendDays === 1 ? '' : 's'}`
    );
  }
  if (dateBreakdown.excludedHolidays.length > 0) {
    const uniqueHolidayNames = Array.from(
      new Set(dateBreakdown.excludedHolidays.map((h) => h.name).filter(Boolean))
    );
    excludedSummaryParts.push(...uniqueHolidayNames);
  }
  const excludedSummaryClause =
    excludedSummaryParts.length === 0
      ? ''
      : excludedSummaryParts.length === 1
      ? ` (excludes ${excludedSummaryParts[0]})`
      : excludedSummaryParts.length === 2
      ? ` (excludes ${excludedSummaryParts[0]} and ${excludedSummaryParts[1]})`
      : ` (excludes ${excludedSummaryParts.slice(0, -1).join(', ')}, and ${
          excludedSummaryParts[excludedSummaryParts.length - 1]
        })`;
  const balanceIsBlocked = exceedsRemainingBalance || balanceCheck.isHardBlocked;
  const balanceIsWarning =
    !balanceIsBlocked && (balanceCheck.hasWarning || exceedsCurrentYearRemaining);

  // Step gating conditions
  const step1Complete = Boolean(
    activeRequester && leaveType && !activeLeaveRestriction.blocked
  );
  const hasDateRestrictionViolation = Boolean(
    (startDate || endDate) &&
      (dateRestriction.hasPastMonth ||
        dateRestriction.hasBackdate ||
        dateRestriction.hasInvalidOrder)
  );
  const hasInvalidDateOrder = Boolean(
    hasBothDates && (dateRestriction.hasInvalidOrder || (!dateRestriction.hasPastMonth && !dateRestriction.hasBackdate && !dateBreakdown.isValidRange))
  );
  const hasZeroWorkingDays = Boolean(
    hasBothDates &&
      dateRestriction.valid &&
      dateBreakdown.isValidRange &&
      dateBreakdown.workingDays === 0
  );
  const step2Complete = Boolean(
    step1Complete &&
      hasBothDates &&
      dateRestriction.valid &&
      dateBreakdown.isValidRange &&
      dateBreakdown.workingDays > 0 &&
      !exceedsRemainingBalance &&
      !fileError
  );
  const chosenApprover = eligibleApprovers.find((opt) => opt.id === approverId) || null;
  const step3Complete = Boolean(
    step2Complete &&
      dateRestriction.valid &&
      !exceedsRemainingBalance &&
      chosenApprover &&
      (!requireReason || reason.trim().length > 0) &&
      !fileError
  );

  // Read-only visual metadata for the Approval Process timeline (uses existing workflow directory data)
  const requesterDirectoryEntry = activeRequester
    ? safeDirectory.find(
        (m) =>
          (activeRequester.userId && m.userId === activeRequester.userId) ||
          (activeRequester.employeeId && m.employeeId === activeRequester.employeeId) ||
          (activeRequester.email &&
            m.email &&
            m.email.toLowerCase() === activeRequester.email.toLowerCase())
      ) || null
    : null;
  const requesterLocationLabel =
    requesterDirectoryEntry?.branchName ||
    activeRequester?.department ||
    activeRequester?.jobTitle ||
    null;
  const chosenApproverRoleNorm = String(chosenApprover?.member.role || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  const chosenApproverIsFinal = Boolean(
    chosenApprover?.member.isFinalApprover ||
      chosenApprover?.member.isSuperAdmin ||
      chosenApproverRoleNorm === 'managing_partner' ||
      chosenApproverRoleNorm === 'partner'
  );
  const chosenApproverRoleLabel =
    chosenApprover?.member.roleTitle ||
    chosenApprover?.member.jobTitle ||
    (chosenApproverIsFinal ? 'Final Approver' : 'Designated Approver');
  const ccPartnerMember =
    safeDirectory.find((m) => {
      const roleNorm = String(m.role || '')
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, '_');
      const titleNorm = String(m.roleTitle || m.jobTitle || '')
        .trim()
        .toLowerCase();
      return (
        roleNorm === 'managing_partner' ||
        roleNorm === 'partner' ||
        titleNorm.includes('managing partner')
      );
    }) || null;
  const approvalMissingLabels: string[] = [];
  if (requireReason && !reason.trim()) approvalMissingLabels.push('Handover Notes / Reason');
  if (!chosenApprover) approvalMissingLabels.push('Approver');

  const primaryExceededBreakdown =
    balanceCheck.yearBreakdowns.find((b) => b.exceedsBy > 0) || null;
  const warningAvailableDays = primaryExceededBreakdown
    ? primaryExceededBreakdown.remainingBeforeRequest
    : remainingDays;
  const warningPendingDays = primaryExceededBreakdown
    ? primaryExceededBreakdown.alreadyPending
    : pendingDays;
  const warningRequestedDays = primaryExceededBreakdown
    ? primaryExceededBreakdown.requestedDays
    : currentYearRequestedDays || dateBreakdown.workingDays;
  const shortfallDays = primaryExceededBreakdown
    ? primaryExceededBreakdown.exceedsBy
    : Math.max(
        0,
        warningRequestedDays - Math.max(0, warningAvailableDays - warningPendingDays)
      );
  const balanceExceededMessage =
    balanceCheck.message ||
    (warningPendingDays > 0
      ? `Insufficient Balance: ${warningRequestedDays} day${
          warningRequestedDays === 1 ? '' : 's'
        } requested${excludedSummaryClause} plus ${warningPendingDays} pending day${
          warningPendingDays === 1 ? '' : 's'
        } exceeds your ${warningAvailableDays} day${
          warningAvailableDays === 1 ? '' : 's'
        } available balance by ${shortfallDays} day${
          shortfallDays === 1 ? '' : 's'
        }. Adjust your dates or leave type before submitting.`
      : `Insufficient Balance: ${warningRequestedDays} day${
          warningRequestedDays === 1 ? '' : 's'
        } requested${excludedSummaryClause} exceeds your ${warningAvailableDays} day${
          warningAvailableDays === 1 ? '' : 's'
        } available balance by ${shortfallDays} day${
          shortfallDays === 1 ? '' : 's'
        }. Adjust your dates or leave type before submitting.`);

  const normalizedLeaveType = leaveType.trim().toLowerCase();
  const isSickLeave =
    normalizedLeaveType.includes('sick') || normalizedLeaveType.includes('medical');
  const isEmergencyLeave = normalizedLeaveType.includes('emergency');

  const handleFilesSelection = (incoming: FileList | File[] | null | undefined) => {
    setSubmitError(null);
    const picked = incoming ? Array.from(incoming).filter(Boolean) : [];
    if (picked.length === 0) return;

    const merged: File[] = [...attachmentFiles];
    for (const file of picked) {
      const validation = validateLeaveAttachmentFile(file);
      if (!validation.valid) {
        setFileError(validation.error || 'Invalid attachment file.');
        if (fileInputRef.current) fileInputRef.current.value = '';
        return;
      }
      const alreadyExists = merged.some(
        (existing) =>
          existing.name === file.name &&
          existing.size === file.size &&
          existing.lastModified === file.lastModified
      );
      if (!alreadyExists) {
        merged.push(file);
      }
    }

    if (merged.length > LEAVE_ATTACHMENT_MAX_FILES) {
      setFileError(
        `You can attach up to ${LEAVE_ATTACHMENT_MAX_FILES} files maximum (${merged.length} selected).`
      );
      setAttachmentFiles(merged.slice(0, LEAVE_ATTACHMENT_MAX_FILES));
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    setFileError(null);
    setAttachmentFiles(merged);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleRemoveFileAtIndex = (indexToRemove: number) => {
    setAttachmentFiles((prev) => prev.filter((_, idx) => idx !== indexToRemove));
    setFileError(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (effectiveSubmitting || isSubmittingRef.current) {
      return;
    }
    setSubmitError(null);

    if (!activeRequester || !leaveType) {
      setSubmitError('Select a staff member and leave category first.');
      return;
    }
    if (activeLeaveRestriction.blocked) {
      setSubmitError(
        activeLeaveRestriction.message ||
          'You cannot submit a new leave request while you already have an active pending or approved leave period.'
      );
      return;
    }
    if (!dateRestriction.valid) {
      setSubmitError(
        dateRestriction.error ||
          'Backdated leave and past months are not permitted. Please select today or a future date.'
      );
      return;
    }
    if (!hasBothDates || !dateBreakdown.isValidRange || dateBreakdown.workingDays <= 0) {
      setSubmitError('Select a valid working-day date range.');
      return;
    }
    if (exceedsRemainingBalance) {
      setSubmitError(balanceExceededMessage);
      return;
    }
    if (eligibleApprovers.length === 0) {
      setSubmitError('No eligible approver is configured yet. Contact HR or an administrator.');
      return;
    }
    if (!chosenApprover) {
      setSubmitError('Select an approver before submitting your request.');
      return;
    }
    if (requireReason && !reason.trim()) {
      setSubmitError('Provide a handover note or reason for this leave request.');
      return;
    }
    const filesValidation = validateLeaveAttachmentFiles(attachmentFiles);
    if (!filesValidation.valid) {
      setFileError(filesValidation.error);
      setSubmitError(filesValidation.error || 'Invalid attachment files.');
      return;
    }
    if (fileError) {
      setSubmitError(fileError);
      return;
    }

    isSubmittingRef.current = true;
    setLocalSubmitting(true);
    setSubmitTimedOut(false);

    const MODAL_SUBMIT_TIMEOUT_MS = 45000;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const timeoutSentinel = Symbol('LEAVE_MODAL_SUBMIT_TIMEOUT');

    try {
      const submitPromise = Promise.resolve().then(() =>
        onSubmit({
          staffId: activeRequester.staffId,
          employeeId: activeRequester.employeeId,
          userId: activeRequester.userId,
          email: activeRequester.email,
          name: activeRequester.name,
          department: activeRequester.department,
          jobTitle: activeRequester.jobTitle,
          leaveType,
          startDate,
          endDate,
          workingDays: dateBreakdown.workingDays,
          reason: reason.trim(),
          approver: chosenApprover,
          attachmentFile: attachmentFiles[0] || null,
          attachmentFiles,
          balanceCheck,
        })
      );

      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => reject(timeoutSentinel), MODAL_SUBMIT_TIMEOUT_MS);
      });

      await Promise.race([submitPromise, timeoutPromise]);
    } catch (err: any) {
      if (!isMountedRef.current) return;
      if (err === timeoutSentinel) {
        setSubmitTimedOut(true);
        setSubmitError(
          'Submitting your leave request timed out. Please check your internet connection and try again.'
        );
      } else {
        const message =
          (err instanceof Error && err.message) ||
          (typeof err?.message === 'string' && err.message.trim()) ||
          'Unable to submit leave request. Please try again.';
        setSubmitError(message);
      }
      if (formScrollRef.current) {
        formScrollRef.current.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      isSubmittingRef.current = false;
      if (isMountedRef.current) {
        setLocalSubmitting(false);
      }
    }
  };

  const acceptedString = LEAVE_ATTACHMENT_ALLOWED_EXTENSIONS.join(',');

  const activeStep: 1 | 2 | 3 = !step1Complete ? 1 : !step2Complete ? 2 : 3;
  const step2IsBlocked = Boolean(
    balanceIsBlocked || activeLeaveRestriction.blocked || hasDateRestrictionViolation
  );
  const step2IsWarning = Boolean(
    !step2IsBlocked && (balanceIsWarning || hasZeroWorkingDays)
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#15222E]/65 backdrop-blur-xs"
      onClick={() => {
        if (!effectiveSubmitting) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="progressive-leave-modal-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl rounded-xl bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] shadow-2xl overflow-hidden flex flex-col max-h-[92vh]"
      >
        {/* Header */}
        <div className="bg-[#1B2A38] px-5 py-4 text-white flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#24394E] border border-[#2B3E50] flex items-center justify-center text-[#4DB1FF] shrink-0">
              <CalendarDays className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2
                id="progressive-leave-modal-title"
                className="text-sm font-bold text-white truncate"
              >
                {title}
              </h2>
            </div>
          </div>
          <button
            type="button"
            disabled={effectiveSubmitting}
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#A9B9CA] hover:text-white hover:bg-white/10 transition cursor-pointer disabled:opacity-50"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleFormSubmit} className="flex flex-col flex-1 min-h-0">
          <div ref={formScrollRef} className="p-5 space-y-4 text-xs overflow-y-auto flex-1">
            {submitError && (
              <div className="p-3 rounded-lg bg-[#FFF2F2] dark:bg-rose-950/40 border border-[#F7C4C4] dark:border-rose-800/70 text-[#AA0808] dark:text-rose-300 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{submitError}</span>
              </div>
            )}

            {/* CATEGORY & BALANCE VERIFICATION */}
            <section
              data-leave-step="1"
              className={`rounded-lg border overflow-hidden bg-white dark:bg-[#1D232A] transition-colors duration-200 ${
                activeStep === 1
                  ? 'border-[#4338CA]/45 dark:border-[#4338CA]/70'
                  : 'border-[#D9DFE6] dark:border-[#2E3742]'
              }`}
            >
              <div
                className={`px-4 py-2.5 transition-colors duration-200 ${
                  activeStep === 1
                    ? 'bg-gradient-to-r from-[#4338CA] to-[#3730A3] text-[#FFFFFF]'
                    : 'bg-[#4338CA]/10 dark:bg-[#3730A3]/25 border-b border-[#4338CA]/20 dark:border-[#4338CA]/40 text-[#3730A3] dark:text-[#C7D2FE]'
                }`}
              >
                <h3 className="text-xs font-bold leading-snug">Leave type and balance</h3>
              </div>
              <div className="p-4 space-y-3.5">

              {isStaffSelectable && (
                <div>
                  <label className="block font-semibold text-[#1D2D3E] dark:text-slate-200 mb-1.5">
                    Staff Member <span className="text-rose-500">*</span>
                  </label>
                  <select
                    required
                    value={selectedStaffId}
                    onChange={(e) => {
                      setSelectedStaffId(e.target.value);
                      setApproverId('');
                      setSubmitError(null);
                    }}
                    className="w-full h-10 px-3 rounded-md bg-white dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#374350] text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:ring-2 focus:ring-[#0070F2]/25 focus:border-[#0070F2]"
                  >
                    <option value="">Select staff member...</option>
                    {safeStaffOptions.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                        {s.subtitle ? ` — ${s.subtitle}` : s.department ? ` (${s.department})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {activeLeaveRestriction.blocked && (
                <div
                  role="alert"
                  className="p-3.5 rounded-lg border bg-[#FFF2F2] dark:bg-rose-950/40 border-[#F7C4C4] dark:border-rose-800/70 text-[#AA0808] dark:text-rose-200 flex items-start gap-2.5"
                >
                  <AlertTriangle className="w-4 h-4 text-[#AA0808] dark:text-rose-400 shrink-0 mt-0.5" />
                  <div className="space-y-1 min-w-0">
                    <p className="text-xs font-bold">
                      {activeLeaveRestriction.reasonType === 'pending_approval'
                        ? 'Pending Approval Request Already Active'
                        : 'Approved Leave Period Already Active'}
                    </p>
                    <p className="text-xs leading-relaxed">
                      {activeLeaveRestriction.message}
                    </p>
                  </div>
                </div>
              )}

              <div>
                <label className="block font-semibold text-[#1D2D3E] dark:text-slate-200 mb-1.5">
                  Leave Type <span className="text-rose-500">*</span>
                </label>
                <select
                  required
                  disabled={(isStaffSelectable && !activeRequester) || activeLeaveRestriction.blocked}
                  value={leaveType}
                  onChange={(e) => {
                    setLeaveType(e.target.value);
                    setSubmitError(null);
                  }}
                  className="w-full h-10 px-3 rounded-md bg-white dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#374350] text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:ring-2 focus:ring-[#0070F2]/25 focus:border-[#0070F2] disabled:opacity-55 disabled:cursor-not-allowed"
                >
                  <option value="">Select leave type...</option>
                  {activeLeaveTypes.map((lt) => {
                    const row = currentYearReport?.rows.find(
                      (r) => r.leaveTypeCode === lt.code
                    );
                    const remLabel =
                      row !== undefined
                        ? `${row.remainingDays}d left / ${row.totalEntitlement}d`
                        : `${lt.permittedDays}d/yr`;
                    return (
                      <option key={lt.id} value={lt.name}>
                        {lt.name} ({remLabel})
                      </option>
                    );
                  })}
                </select>
              </div>

              {/* Conditional Active EAT Calendar Year Balance Preview */}
              {step1Complete && (
                <div
                  className={`p-3.5 rounded-lg border space-y-2 transition-colors ${
                    balanceIsBlocked || availableRemainingAfterPending === 0
                      ? 'bg-[#FFF2F2] dark:bg-rose-950/30 border-[#F7C4C4] dark:border-rose-800/60'
                      : balanceIsWarning
                      ? 'bg-[#FFF4E5] dark:bg-amber-950/35 border-[#FAD6A5] dark:border-amber-800/70'
                      : 'bg-[#F5F9FF] dark:bg-[#17212E] border-[#CFE3FC] dark:border-[#263B54]'
                  }`}
                >
                  <p className="text-xs leading-relaxed text-[#1D2D3E] dark:text-[#EAECEE] tabular-nums">
                    <strong className="font-bold">
                      {selectedPolicy?.name || leaveType}:
                    </strong>{' '}
                    <strong className="font-semibold text-[#0070F2] dark:text-[#4DB1FF]">
                      {remainingDays} day{remainingDays === 1 ? '' : 's'} available
                    </strong>
                    {' · '}
                    <strong className="font-semibold text-[#C35500] dark:text-amber-300">
                      {pendingDays} day{pendingDays === 1 ? '' : 's'} pending
                    </strong>
                  </p>

                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pt-1.5 border-t border-[#D9E6F7] dark:border-[#2A3B4F] text-[11px] text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
                    <span>
                      Entitlement:{' '}
                      <strong className="text-[#1D2D3E] dark:text-[#EAECEE]">
                        {totalEntitlement}d
                      </strong>
                      {carryOverDays > 0 ? ` (+${carryOverDays}d c/o)` : ''}
                      {' · '}
                      Approved:{' '}
                      <strong className="text-[#1D2D3E] dark:text-[#EAECEE]">
                        {approvedDays}d
                      </strong>
                    </span>
                    {currentYearRequestedDays > 0 && (
                      <span
                        className={`font-semibold ${
                          balanceIsBlocked
                            ? 'text-[#AA0808] dark:text-rose-400'
                            : exceedsCurrentYearRemaining
                            ? 'text-[#C35500] dark:text-amber-300'
                            : 'text-[#188918] dark:text-emerald-300'
                        }`}
                      >
                        {exceedsCurrentYearRemaining
                          ? `Exceeds available by ${Math.max(
                              1,
                              currentYearRequestedDays - availableRemainingAfterPending
                            )}d`
                          : `Remaining after approval: ${projectedAfterRequest}d`}
                      </span>
                    )}
                  </div>
                </div>
              )}

              {/* Policy & Application Notes shown only while on Step 1 before advancing */}
              {!step1Complete && !activeLeaveRestriction.blocked && (
                <div className="rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] bg-[#F5F6F7] dark:bg-[#171C22] px-3.5 py-3 space-y-1.5">
                  <p className="text-[11px] font-bold text-[#1D2D3E] dark:text-[#EAECEE]">
                    Please note:
                  </p>
                  <ul className="list-disc pl-4 space-y-1 text-[11px] leading-relaxed text-[#475467] dark:text-slate-300">
                    {LEAVE_APPLICATION_NOTES.map((item) => (
                      <li key={item.key}>{item.text}</li>
                    ))}
                  </ul>
                </div>
              )}
              </div>
            </section>

            {/* DATES, WORKING DAYS, BALANCE CHECK & ATTACH STAFF LEAVE REPORT */}
            {step1Complete && (
              <section
                data-leave-step="2"
                className={`rounded-lg border overflow-hidden bg-white dark:bg-[#1D232A] transition-colors duration-200 ${
                  step2IsBlocked || step2IsWarning
                    ? 'border-[#B45309]/50 dark:border-[#B45309]/70'
                    : activeStep === 2
                    ? 'border-[#0F766E]/45 dark:border-[#0F766E]/70'
                    : 'border-[#D9DFE6] dark:border-[#2E3742]'
                }`}
              >
                <div
                  className={`px-4 py-2.5 transition-colors duration-200 ${
                    step2IsBlocked || step2IsWarning
                      ? 'bg-gradient-to-r from-[#B45309] to-[#92400E] text-[#FFFFFF]'
                      : activeStep === 2
                      ? 'bg-gradient-to-r from-[#0F766E] to-[#115E59] text-[#FFFFFF]'
                      : 'bg-[#0F766E]/10 dark:bg-[#115E59]/25 border-b border-[#0F766E]/20 dark:border-[#0F766E]/40 text-[#115E59] dark:text-[#99F6E4]'
                  }`}
                >
                  <h3 className="text-xs font-bold leading-snug">
                    Dates, Duration and upload
                  </h3>
                </div>
                <div className="p-4 space-y-3.5">

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-semibold text-[#1D2D3E] dark:text-slate-200 mb-1.5">
                      Start Date <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="date"
                      required
                      min={todayIso}
                      value={startDate}
                      onChange={(e) => {
                        const next = e.target.value;
                        setStartDate(next);
                        if (endDate && next && next > endDate) {
                          setEndDate(next);
                        }
                        setSubmitError(null);
                      }}
                      className="w-full h-10 px-3 rounded-md bg-white dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#374350] text-[#1D2D3E] dark:text-[#EAECEE] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#0070F2]/25 focus:border-[#0070F2]"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-[#1D2D3E] dark:text-slate-200 mb-1.5">
                      End Date <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="date"
                      required
                      min={startDate && startDate >= todayIso ? startDate : todayIso}
                      value={endDate}
                      onChange={(e) => {
                        setEndDate(e.target.value);
                        setSubmitError(null);
                      }}
                      className="w-full h-10 px-3 rounded-md bg-white dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#374350] text-[#1D2D3E] dark:text-[#EAECEE] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#0070F2]/25 focus:border-[#0070F2]"
                    />
                  </div>
                </div>

                {hasDateRestrictionViolation && (
                  <div
                    role="alert"
                    className="p-3 rounded-lg bg-[#FFF2F2] dark:bg-rose-950/40 border border-[#F7C4C4] dark:border-rose-800/70 text-[#AA0808] dark:text-rose-300 flex items-start gap-2"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span className="font-medium">
                      {dateRestriction.error ||
                        (hasInvalidDateOrder
                          ? 'End date must be on or after the start date.'
                          : 'Backdated leave and past months are not permitted. Please select today or a future date.')}
                    </span>
                  </div>
                )}

                {hasBothDates && !hasDateRestrictionViolation && (
                  <div
                    className={`p-3 rounded-lg border space-y-1.5 transition-colors ${
                      hasZeroWorkingDays
                        ? 'bg-[#FFF4E5] dark:bg-amber-950/35 border-[#FAD6A5] dark:border-amber-800/70 text-[#8A3D00] dark:text-amber-200'
                        : 'bg-[#F5F6F7] dark:bg-[#171C22] border-[#D9DFE6] dark:border-[#2E3742] text-[#1D2D3E] dark:text-[#EAECEE]'
                    }`}
                  >
                    <p className="text-xs leading-relaxed text-[#1D2D3E] dark:text-[#EAECEE] tabular-nums">
                      <strong
                        className={
                          hasZeroWorkingDays
                            ? 'text-[#C35500] dark:text-amber-300'
                            : 'text-[#0070F2] dark:text-[#4DB1FF]'
                        }
                      >
                        {dateBreakdown.workingDays} day
                        {dateBreakdown.workingDays === 1 ? '' : 's'} requested
                      </strong>
                      {excludedSummaryClause && (
                        <span className="text-[#475467] dark:text-slate-300">
                          {excludedSummaryClause}
                        </span>
                      )}
                      .
                      {!hasZeroWorkingDays && !exceedsRemainingBalance && (
                        <>
                          {' '}
                          Remaining balance after approval:{' '}
                          <strong className="text-[#1D2D3E] dark:text-[#EAECEE]">
                            {remainingAfterApproval} day
                            {remainingAfterApproval === 1 ? '' : 's'}
                          </strong>
                          .
                        </>
                      )}
                    </p>

                    {balanceCheck.spansMultipleYears && (
                      <p className="text-[11px] font-semibold text-[#0070F2] dark:text-[#4DB1FF] tabular-nums">
                        Cross-year split:{' '}
                        {balanceCheck.yearBreakdowns
                          .map((b) => `${b.year}: ${b.requestedDays}d`)
                          .join(' · ')}
                      </p>
                    )}

                    {hasZeroWorkingDays && (
                      <p className="text-[11px] font-semibold text-[#C35500] dark:text-amber-300 pt-0.5">
                        These dates fall exclusively on weekends or public holidays. Adjust your dates to continue.
                      </p>
                    )}
                  </div>
                )}

                {isEmergencyLeave && (
                  <div className="p-3 rounded-lg border bg-[#F5F9FF] dark:bg-[#17212E] border-[#CFE3FC] dark:border-[#263B54] text-[#0057D2] dark:text-[#4DB1FF] flex items-start gap-2.5">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <p className="text-[11px] font-medium leading-relaxed">
                      Emergency Leave selected: please ensure you also notify admin directly in addition to submitting this form.
                    </p>
                  </div>
                )}

                {hasBothDates &&
                  dateBreakdown.isValidRange &&
                  dateBreakdown.workingDays > 0 &&
                  exceedsRemainingBalance && (
                    <div
                      role="alert"
                      className="p-3.5 rounded-lg border bg-[#FFF2F2] dark:bg-rose-950/40 border-[#F7C4C4] dark:border-rose-800/70 text-[#AA0808] dark:text-rose-200 flex items-start gap-2.5"
                    >
                      <AlertTriangle className="w-4 h-4 text-[#AA0808] dark:text-rose-400 shrink-0 mt-0.5" />
                      <div className="space-y-1.5 min-w-0">
                        <p className="text-xs leading-relaxed font-medium">
                          {balanceExceededMessage}
                        </p>
                        <p className="text-[11px] font-semibold tabular-nums">
                          Available: {warningAvailableDays} day{warningAvailableDays === 1 ? '' : 's'}
                          {warningPendingDays > 0
                            ? ` · Pending: ${warningPendingDays} day${warningPendingDays === 1 ? '' : 's'}`
                            : ''}
                          {' · '}Requested: {warningRequestedDays} day
                          {warningRequestedDays === 1 ? '' : 's'}
                          {' · '}Shortfall: {shortfallDays} day{shortfallDays === 1 ? '' : 's'}
                        </p>
                      </div>
                    </div>
                  )}

                {/* Attach staff leave report Upload (Step 2) */}
                <div className="space-y-1.5 pt-1">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="progressive-leave-attachment-input"
                      className="block font-semibold text-[#1D2D3E] dark:text-slate-200"
                    >
                      Attach staff leave report
                    </label>
                    {attachmentFiles.length > 0 && (
                      <span className="text-[10px] font-semibold text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
                        {attachmentFiles.length} / {LEAVE_ATTACHMENT_MAX_FILES} attached
                      </span>
                    )}
                  </div>

                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept={acceptedString}
                    onChange={(e) => handleFilesSelection(e.target.files)}
                    className="sr-only"
                    id="progressive-leave-attachment-input"
                  />

                  {attachmentFiles.length < LEAVE_ATTACHMENT_MAX_FILES && (
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => fileInputRef.current?.click()}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          fileInputRef.current?.click();
                        }
                      }}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setIsDragActive(true);
                      }}
                      onDragLeave={() => setIsDragActive(false)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setIsDragActive(false);
                        handleFilesSelection(e.dataTransfer.files);
                      }}
                      className={`rounded-lg border border-dashed p-3.5 text-center transition cursor-pointer ${
                        isDragActive
                          ? 'border-[#0070F2] bg-[#EBF5FF] dark:bg-[#0070F2]/15'
                          : fileError
                          ? 'border-[#F7C4C4] dark:border-rose-800 bg-[#FFF2F2]/60 dark:bg-rose-950/20'
                          : isSickLeave
                          ? 'border-[#FAD6A5] dark:border-amber-700 bg-[#FFF4E5]/55 dark:bg-amber-950/20 hover:border-[#0070F2] hover:bg-[#F5F9FF] dark:hover:bg-[#1C2735]'
                          : 'border-[#BCC6D2] dark:border-[#374350] bg-[#F5F6F7]/70 dark:bg-[#171C22] hover:border-[#0070F2] hover:bg-[#F5F9FF] dark:hover:bg-[#1C2735]'
                      }`}
                    >
                      <div className="flex items-center justify-center gap-2 text-[#1D2D3E] dark:text-[#EAECEE] font-semibold">
                        <UploadCloud className="w-4 h-4 text-[#0070F2] dark:text-[#4DB1FF]" />
                        <span>
                          {attachmentFiles.length > 0
                            ? `Add another attachment (${attachmentFiles.length}/${LEAVE_ATTACHMENT_MAX_FILES})`
                            : 'Click or drag files to attach staff leave report'}
                        </span>
                      </div>
                    </div>
                  )}

                  {attachmentFiles.length > 0 && (
                    <div className="space-y-1.5">
                      {attachmentFiles.map((file, idx) => (
                        <div
                          key={`${file.name}-${file.size}-${file.lastModified}-${idx}`}
                          className="rounded-lg border border-[#CFE3FC] dark:border-[#2B415C] bg-[#F5F9FF] dark:bg-[#17212E] p-2.5 flex items-center justify-between gap-3"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div className="w-7 h-7 rounded-md bg-white dark:bg-[#1D232A] border border-[#CFE3FC] dark:border-[#2B415C] flex items-center justify-center text-[#0070F2] dark:text-[#4DB1FF] shrink-0">
                              <FileText className="w-3.5 h-3.5" />
                            </div>
                            <div className="min-w-0">
                              <p className="font-semibold text-[#1D2D3E] dark:text-white truncate">
                                {file.name}
                              </p>
                              <p className="text-[10px] text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
                                {formatLeaveAttachmentSize(file.size)} · Ready to upload
                              </p>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleRemoveFileAtIndex(idx)}
                            className="p-1.5 rounded border border-[#F7C4C4] dark:border-rose-800/70 bg-white dark:bg-[#1D232A] text-[#AA0808] dark:text-rose-400 hover:bg-[#FFF2F2] dark:hover:bg-rose-950/40 cursor-pointer shrink-0"
                            aria-label={`Remove ${file.name}`}
                            title="Remove file"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {fileError && (
                    <div className="p-2.5 rounded-md bg-[#FFF2F2] dark:bg-rose-950/40 border border-[#F7C4C4] dark:border-rose-800/70 text-[#AA0808] dark:text-rose-300 text-[11px] flex items-start gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{fileError}</span>
                    </div>
                  )}
                </div>
                </div>
              </section>
            )}

            {/* HANDOVER NOTES & DESIGNATED APPROVER */}
            {step1Complete && step2Complete && (
              <section
                data-leave-step="3"
                className={`rounded-lg border overflow-hidden bg-white dark:bg-[#1D232A] transition-colors duration-200 ${
                  activeStep === 3
                    ? 'border-[#6D28D9]/45 dark:border-[#6D28D9]/70'
                    : 'border-[#D9DFE6] dark:border-[#2E3742]'
                }`}
              >
                <div
                  className={`px-4 py-2.5 transition-colors duration-200 ${
                    activeStep === 3
                      ? 'bg-gradient-to-r from-[#6D28D9] to-[#5B21B6] text-[#FFFFFF]'
                      : 'bg-[#6D28D9]/10 dark:bg-[#5B21B6]/25 border-b border-[#6D28D9]/20 dark:border-[#6D28D9]/40 text-[#5B21B6] dark:text-[#DDD6FE]'
                  }`}
                >
                  <h3 className="text-xs font-bold leading-snug">Review &amp; Submit</h3>
                </div>
                <div className="p-4 space-y-3.5">

                <div>
                  <label className="block font-semibold text-[#1D2D3E] dark:text-slate-200 mb-1.5">
                    Handover Notes / Reason{' '}
                    {requireReason ? (
                      <span className="text-rose-500">*</span>
                    ) : (
                      <span className="font-normal text-[#556B82] dark:text-[#8A9DB2]">
                        (Optional)
                      </span>
                    )}
                  </label>
                  <textarea
                    rows={3}
                    required={requireReason}
                    value={reason}
                    onChange={(e) => {
                      setReason(e.target.value);
                      setSubmitError(null);
                    }}
                    placeholder="Provide covering advocate details and brief handover summary..."
                    className="w-full p-3 rounded-md bg-white dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#374350] text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:ring-2 focus:ring-[#0070F2]/25 focus:border-[#0070F2]"
                  />
                </div>

                {/* Approval Process (Matches MK eRequisition Approval Process layout) */}
                <div className="space-y-3 pt-3 border-t border-[#E5E8EC] dark:border-[#2E3742]">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-xs font-bold text-[#1D2D3E] dark:text-[#EAECEE] uppercase tracking-wider">
                      Approval Process
                    </h4>
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] border text-[11px] font-semibold ${
                        step3Complete
                          ? 'bg-[#FFF4E5] dark:bg-amber-950/60 text-[#C35500] dark:text-amber-300 border-[#FAD6A5] dark:border-amber-800/60'
                          : 'bg-[#F5F6F7] dark:bg-[#171C22] text-[#556B82] dark:text-[#8A9DB2] border-[#D9DFE6] dark:border-[#2E3742]'
                      }`}
                    >
                      {step3Complete ? (
                        <>
                          <Clock className="w-3 h-3 text-[#C35500] dark:text-amber-300" />
                          <span>Pending Approval</span>
                        </>
                      ) : (
                        <>
                          <Clock className="w-3 h-3" />
                          <span>Pending Required Fields</span>
                        </>
                      )}
                    </span>
                  </div>

                  <div>
                    <label
                      htmlFor="progressive-leave-approver"
                      className="block text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] mb-1"
                    >
                      <span className="text-[#AA0808] mr-0.5">*</span>Level 1 / Initial Approver
                    </label>
                    <select
                      id="progressive-leave-approver"
                      required
                      disabled={eligibleApprovers.length === 0}
                      value={approverId}
                      onChange={(e) => {
                        setApproverId(e.target.value);
                        setSubmitError(null);
                      }}
                      className="w-full px-3 py-2 rounded-md border border-[#D0D7DE] dark:border-[#394553] bg-white dark:bg-[#171C22] text-sm text-[#1D2D3E] dark:text-[#EAECEE] placeholder:text-[#8A9DB2] focus:outline-none focus:ring-2 focus:ring-[#3370FF]/25 focus:border-[#3370FF] disabled:opacity-60 disabled:cursor-not-allowed transition"
                    >
                      <option value="">Select approver...</option>
                      {eligibleApprovers.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    {eligibleApprovers.length === 0 && (
                      <p className="text-[11px] text-[#C35500] dark:text-amber-300 mt-1">
                        No eligible approver is configured yet. Contact HR or an administrator.
                      </p>
                    )}
                  </div>

                  {!chosenApprover ? (
                    <div className="flex flex-wrap gap-1.5">
                      {approvalMissingLabels.map((label) => (
                        <span
                          key={label}
                          className="inline-flex items-center px-2 py-0.5 rounded bg-[#F5F6F7] dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#2E3742] text-[11px] font-medium text-[#556B82] dark:text-[#A9B7C6]"
                        >
                          {label}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <ol className="relative border-l-2 border-[#D0D7DE] dark:border-[#394553] ml-2.5 pl-4 space-y-3">
                      {/* Node 1: Requester / Submitter */}
                      <li className="relative">
                        <span className="absolute -left-[23px] top-0.5 w-4 h-4 rounded-full bg-[#3370FF] text-white flex items-center justify-center">
                          <User className="w-2.5 h-2.5" />
                        </span>
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <div>
                            <div className="font-semibold text-[#1D2D3E] dark:text-white">
                              {activeRequester?.name || 'Staff Member'}
                            </div>
                            <div className="text-[11px] text-[#556B82] dark:text-[#8A9DB2]">
                              Requester
                              {requesterLocationLabel ? ` · ${requesterLocationLabel}` : ''}
                              {startDate && endDate
                                ? ` · ${
                                    startDate === endDate
                                      ? formatReviewDate(startDate)
                                      : `${formatReviewDate(startDate)} – ${formatReviewDate(endDate)}`
                                  }`
                                : ''}
                            </div>
                          </div>
                          <span className="text-[11px] font-semibold text-[#188918] dark:text-emerald-400 shrink-0">
                            Submit
                          </span>
                        </div>
                      </li>

                      {/* Node 2: Selected Approver */}
                      <li className="relative">
                        <span className="absolute -left-[23px] top-0.5 w-4 h-4 rounded-full bg-[#F59E0B] text-white flex items-center justify-center">
                          <UserCheck className="w-2.5 h-2.5" />
                        </span>
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <div>
                            <div className="font-semibold text-[#1D2D3E] dark:text-white">
                              {chosenApprover.label}
                            </div>
                            <div className="text-[11px] text-[#556B82] dark:text-[#8A9DB2]">
                              {chosenApproverIsFinal ? 'Final Review' : 'Level 1 Review'} ·{' '}
                              {chosenApproverRoleLabel}
                            </div>
                          </div>
                          <span className="text-[11px] font-semibold text-[#C35500] dark:text-amber-300 shrink-0">
                            {chosenApproverIsFinal ? 'Final Approver' : 'Level 1 Approver'}
                          </span>
                        </div>
                      </li>

                      {/* Node 3: Firm Partner / Managing Partner in Copy (CC) */}
                      <li className="relative">
                        <span className="absolute -left-[23px] top-0.5 w-4 h-4 rounded-full bg-[#0F766E] text-white flex items-center justify-center text-[9px] font-bold">
                          CC
                        </span>
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <div>
                            <div className="font-semibold text-[#1D2D3E] dark:text-white">
                              {ccPartnerMember?.fullName || 'Managing Partner (Firm Partner)'}
                            </div>
                            <div className="text-[11px] text-[#556B82] dark:text-[#8A9DB2]">
                              {ccPartnerMember?.roleTitle || 'Firm Partner'} in Copy (CC) on leave workflow
                            </div>
                          </div>
                          <span className="text-[11px] font-semibold text-[#0F766E] dark:text-teal-400 shrink-0">
                            In Copy (CC)
                          </span>
                        </div>
                      </li>
                    </ol>
                  )}
                </div>
                </div>
              </section>
            )}
          </div>

          {/* Footer */}
          <div className="px-5 py-3.5 bg-[#F5F6F7] dark:bg-[#171C22] border-t border-[#E5E8EC] dark:border-[#2E3742] flex items-center justify-end gap-2 shrink-0">
            {activeLeaveRestriction.blocked &&
              activeLeaveRestriction.reasonType === 'running_approved' && (
                <p className="mr-auto text-xs font-medium text-[#AA0808] dark:text-rose-300">
                  {activeLeaveRestriction.message}
                </p>
              )}
            <button
              type="button"
              disabled={effectiveSubmitting}
              onClick={onClose}
              className="h-9 px-3.5 rounded-md border border-[#D9DFE6] dark:border-[#374350] bg-white dark:bg-[#1D232A] text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40 cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={
                effectiveSubmitting ||
                eligibleApprovers.length === 0 ||
                !step3Complete ||
                activeLeaveRestriction.blocked
              }
              className="inline-flex items-center gap-1.5 h-9 px-4 rounded-md bg-[#0070F2] hover:bg-[#0057D2] disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold cursor-pointer transition"
            >
              {effectiveSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{effectiveSubmitting ? 'Submitting...' : submitLabel}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default ProgressiveLeaveRequestModal;
