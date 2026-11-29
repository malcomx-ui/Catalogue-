import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  FileText,
  Loader2,
  Lock,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import type { PublicHolidayConfig } from '../../utils/ugandaHolidays';
import { calculateUgandaLeaveBreakdown } from '../../utils/ugandaHolidays';
import {
  buildLeaveBalanceReport,
  checkLeaveBalanceWarning,
  getCurrentEatIsoDate,
  getCurrentEatYear,
  matchLeaveTypePolicy,
  validateLeaveDatesCurrentForward,
  type LeaveBalanceCheckResult,
  type LeaveReportRequestInput,
  type LeaveTypePolicy,
  type LeaveYearSnapshotRecord,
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
  getEligibleLevel1Approvers,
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
  subtitle = 'Verify your leave balance and submit your request',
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
  const safeLeaveTypes = useMemo(
    () => (Array.isArray(leaveTypes) ? leaveTypes : []),
    [leaveTypes]
  );
  const safeLeaveRequests = useMemo(
    () => (Array.isArray(leaveRequests) ? leaveRequests : []),
    [leaveRequests]
  );
  const safeSnapshots = useMemo(
    () => (Array.isArray(snapshots) ? snapshots : []),
    [snapshots]
  );
  const safeDirectory = useMemo(
    () => (Array.isArray(unifiedStaffDirectory) ? unifiedStaffDirectory : []),
    [unifiedStaffDirectory]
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

  const wasOpenRef = useRef<boolean>(false);

  // Reset form cleanly only when modal transitions from closed -> open
  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;

    const defaultStaff = isStaffSelectable
      ? initialStaffId || (safeStaffOptions.length === 1 ? safeStaffOptions[0].id : '')
      : fixedRequester?.id || '';
    setSelectedStaffId(defaultStaff);
    setLeaveType(initialLeaveType || '');
    setStartDate('');
    setEndDate('');
    setApproverId('');
    setReason('');
    setAttachmentFiles([]);
    setFileError(null);
    setSubmitError(null);
    setIsDragActive(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }, [isOpen, isStaffSelectable, initialStaffId, initialLeaveType, fixedRequester?.id, safeStaffOptions]);

  // Escape key close
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isOpen, submitting, onClose]);

  const activeLeaveTypes = useMemo(
    () => safeLeaveTypes.filter((lt) => lt && lt.isActive),
    [safeLeaveTypes]
  );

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
    return buildLeaveBalanceReport({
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
      configuredHolidays,
    });
  }, [
    activeRequester,
    currentEatYear,
    safeLeaveRequests,
    safeLeaveTypes,
    safeSnapshots,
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
      todayIso,
      isSelf: !isStaffSelectable,
      subjectName: activeRequester.name,
    });
  }, [activeRequester, safeLeaveRequests, todayIso, isStaffSelectable]);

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
  const ruleHint = selectedPolicy?.allowCarryOver
    ? selectedPolicy.maxCarryOverDays > 0
      ? `Carry-over up to ${selectedPolicy.maxCarryOverDays}d`
      : 'Carry-over allowed'
    : selectedPolicy?.resetOnDec31 ?? true
    ? `Resets 31 Dec ${currentEatYear}`
    : 'Annual policy';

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

    await onSubmit({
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
    });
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
        if (!submitting) onClose();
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
              <p className="text-[11px] text-[#A9B9CA] truncate">{subtitle}</p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#A9B9CA] hover:text-white hover:bg-white/10 transition cursor-pointer disabled:opacity-50"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleFormSubmit} className="flex flex-col flex-1 min-h-0">
          <div className="p-5 space-y-4 text-xs overflow-y-auto flex-1">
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
                  ? 'border-indigo-300 dark:border-indigo-700/70'
                  : 'border-[#D9DFE6] dark:border-[#2E3742]'
              }`}
            >
              <div
                className={`px-4 py-2.5 transition-colors duration-200 ${
                  activeStep === 1
                    ? 'bg-gradient-to-r from-indigo-600 to-blue-600 text-white'
                    : 'bg-indigo-50/90 dark:bg-indigo-950/35 border-b border-indigo-200/80 dark:border-indigo-800/50 text-indigo-950 dark:text-indigo-100'
                }`}
              >
                <h3 className="text-xs font-bold leading-snug">Leave Type &amp; Dates</h3>
                <p
                  className={`text-[11px] leading-snug mt-0.5 ${
                    activeStep === 1
                      ? 'text-indigo-100'
                      : 'text-indigo-700/85 dark:text-indigo-300/85'
                  }`}
                >
                  Choose leave type, dates, and working days
                </p>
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
                        {lt.name} ({remLabel}
                        {lt.isPaid ? '' : ' · Unpaid'})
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
                    {' · '}
                    <strong
                      className={`font-semibold ${
                        balanceIsBlocked || availableRemainingAfterPending === 0
                          ? 'text-[#AA0808] dark:text-rose-400'
                          : 'text-[#1D2D3E] dark:text-white'
                      }`}
                    >
                      {availableRemainingAfterPending} day
                      {availableRemainingAfterPending === 1 ? '' : 's'} remaining after pending
                    </strong>
                    .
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
                      {' · '}
                      {ruleHint}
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
                  step2IsBlocked
                    ? 'border-rose-300 dark:border-rose-800/70'
                    : step2IsWarning
                    ? 'border-amber-300 dark:border-amber-700/70'
                    : activeStep === 2
                    ? 'border-teal-300 dark:border-teal-700/70'
                    : 'border-[#D9DFE6] dark:border-[#2E3742]'
                }`}
              >
                <div
                  className={`px-4 py-2.5 transition-colors duration-200 ${
                    step2IsBlocked
                      ? 'bg-gradient-to-r from-red-600 to-rose-600 text-white'
                      : step2IsWarning
                      ? 'bg-gradient-to-r from-amber-500 to-amber-600 text-white'
                      : activeStep === 2
                      ? 'bg-gradient-to-r from-teal-600 to-emerald-600 text-white'
                      : 'bg-emerald-50/90 dark:bg-emerald-950/35 border-b border-emerald-200/80 dark:border-emerald-800/50 text-emerald-950 dark:text-emerald-100'
                  }`}
                >
                  <h3 className="text-xs font-bold leading-snug">
                    Balance &amp; Handover Details
                  </h3>
                  <p
                    className={`text-[11px] leading-snug mt-0.5 ${
                      step2IsBlocked
                        ? 'text-rose-100'
                        : step2IsWarning
                        ? 'text-amber-50'
                        : activeStep === 2
                        ? 'text-teal-50'
                        : 'text-emerald-700/85 dark:text-emerald-300/85'
                    }`}
                  >
                    Check available, pending, and remaining balance and add handover notes
                  </p>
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
                    ? 'border-violet-300 dark:border-violet-700/70'
                    : 'border-[#D9DFE6] dark:border-[#2E3742]'
                }`}
              >
                <div
                  className={`px-4 py-2.5 transition-colors duration-200 ${
                    activeStep === 3
                      ? 'bg-gradient-to-r from-violet-600 to-indigo-600 text-white'
                      : 'bg-violet-50/90 dark:bg-violet-950/35 border-b border-violet-200/80 dark:border-violet-800/50 text-violet-950 dark:text-violet-100'
                  }`}
                >
                  <h3 className="text-xs font-bold leading-snug">Review &amp; Submit</h3>
                  <p
                    className={`text-[11px] leading-snug mt-0.5 ${
                      activeStep === 3
                        ? 'text-violet-100'
                        : 'text-violet-700/85 dark:text-violet-300/85'
                    }`}
                  >
                    Review request summary and submit for approval
                  </p>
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

                <div>
                  <label className="block font-semibold text-[#1D2D3E] dark:text-slate-200 mb-1.5">
                    Approver <span className="text-rose-500">*</span>
                  </label>
                  <select
                    required
                    value={approverId}
                    onChange={(e) => {
                      setApproverId(e.target.value);
                      setSubmitError(null);
                    }}
                    className="w-full h-10 px-3 rounded-md bg-white dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#374350] text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:ring-2 focus:ring-[#0070F2]/25 focus:border-[#0070F2]"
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

                {chosenApprover && (
                  <div className="rounded-lg border border-[#CFE3FC] dark:border-[#263B54] bg-[#F5F9FF] dark:bg-[#17212E] p-3.5 space-y-2.5">
                    <p className="text-xs leading-relaxed text-[#1D2D3E] dark:text-[#EAECEE] tabular-nums">
                      <strong className="text-[#0057D2] dark:text-[#4DB1FF]">
                        Review Leave Request:
                      </strong>{' '}
                      <strong>
                        {dateBreakdown.workingDays} day
                        {dateBreakdown.workingDays === 1 ? '' : 's'} requested
                      </strong>{' '}
                      {startDate === endDate
                        ? `on ${formatReviewDate(startDate)}`
                        : `from ${formatReviewDate(startDate)} to ${formatReviewDate(endDate)}`}
                      {excludedSummaryClause && (
                        <span className="text-[#475467] dark:text-slate-300">
                          {excludedSummaryClause}
                        </span>
                      )}
                      . Projected balance after approval:{' '}
                      <strong>
                        {remainingAfterApproval} day
                        {remainingAfterApproval === 1 ? '' : 's'}
                      </strong>
                      . Routing to{' '}
                      <strong>{chosenApprover.label}</strong> for approval.
                    </p>

                    <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5 pt-2 border-t border-[#D9E6F7] dark:border-[#2A3B4F] text-[11px]">
                      <div>
                        <dt className="text-[#556B82] dark:text-[#8A9DB2] font-medium">
                          Leave Type
                        </dt>
                        <dd className="font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
                          {selectedPolicy?.name || leaveType}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#556B82] dark:text-[#8A9DB2] font-medium">
                          Assigned Approver
                        </dt>
                        <dd className="font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
                          {chosenApprover.label}
                        </dd>
                      </div>
                      <div className="sm:col-span-2">
                        <dt className="text-[#556B82] dark:text-[#8A9DB2] font-medium">
                          Handover Notes / Reason
                        </dt>
                        <dd className="text-[#1D2D3E] dark:text-[#EAECEE] whitespace-pre-wrap break-words">
                          {reason.trim()
                            ? reason.trim()
                            : requireReason
                            ? 'Required before submission'
                            : 'None provided'}
                        </dd>
                      </div>
                    </dl>
                  </div>
                )}
                </div>
              </section>
            )}
          </div>

          {/* Footer */}
          <div className="px-5 py-3.5 bg-[#F5F6F7] dark:bg-[#171C22] border-t border-[#E5E8EC] dark:border-[#2E3742] flex items-center justify-end gap-2 shrink-0">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="h-9 px-3.5 rounded-md border border-[#D9DFE6] dark:border-[#374350] bg-white dark:bg-[#1D232A] text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] hover:bg-[#F5F6F7] dark:hover:bg-[#24394E]/40 cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || !step3Complete || activeLeaveRestriction.blocked}
              className="inline-flex items-center gap-1.5 h-9 px-4 rounded-md bg-[#0070F2] hover:bg-[#0057D2] disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold cursor-pointer transition"
            >
              {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{submitting ? 'Submitting...' : submitLabel}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default ProgressiveLeaveRequestModal;
