import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  FileText,
  Loader2,
  Lock,
  Paperclip,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import type { PublicHolidayConfig } from '../../utils/ugandaHolidays';
import {
  calculateUgandaLeaveBreakdown,
  calculateUgandaWorkingDays,
  formatHolidayShortDate,
} from '../../utils/ugandaHolidays';
import {
  buildLeaveBalanceReport,
  checkLeaveBalanceWarning,
  getCurrentEatIsoDate,
  getCurrentEatYear,
  matchLeaveTypePolicy,
  type LeaveBalanceCheckResult,
  type LeaveReportRequestInput,
  type LeaveTypePolicy,
  type LeaveYearSnapshotRecord,
} from '../../utils/leavePolicy';
import {
  formatLeaveAttachmentSize,
  LEAVE_ATTACHMENT_ALLOWED_EXTENSIONS,
  validateLeaveAttachmentFile,
  type EmployeeAllowanceRecord,
} from '../../lib/hrSupabase';
import {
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
  employeeAllowances?: EmployeeAllowanceRecord[];
  snapshots?: LeaveYearSnapshotRecord[];
  configuredHolidays?: PublicHolidayConfig[];
  unifiedStaffDirectory: UnifiedStaffMember[];
  requireReason?: boolean;
  submitting?: boolean;
}

function isDocumentRecommendedForLeaveType(leaveType: string): boolean {
  const norm = leaveType.trim().toLowerCase();
  return (
    norm.includes('sick') ||
    norm.includes('medical') ||
    norm.includes('study') ||
    norm.includes('exam') ||
    norm.includes('compassionate') ||
    norm.includes('bereavement') ||
    norm.includes('maternity') ||
    norm.includes('paternity')
  );
}

function addOneCalendarDayIso(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return iso;
  const dt = new Date(y, m - 1, d + 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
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
    text: 'Leave is Only deemed approved when all signing mandates have approved. Leave without approval will be deemed misconduct.',
  },
] as const;

export const ProgressiveLeaveRequestModal: React.FC<ProgressiveLeaveRequestModalProps> = ({
  isOpen,
  title = 'Request Leave',
  subtitle = 'Complete each step to verify your EAT balance and submit',
  submitLabel = 'Submit Leave Request',
  onClose,
  onSubmit,
  staffOptions,
  initialStaffId = '',
  fixedRequester,
  initialLeaveType = '',
  leaveTypes,
  leaveRequests,
  employeeAllowances = [],
  snapshots = [],
  configuredHolidays,
  unifiedStaffDirectory,
  requireReason = false,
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
  const safeAllowances = useMemo(
    () => (Array.isArray(employeeAllowances) ? employeeAllowances : []),
    [employeeAllowances]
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
  const todayEatIso = useMemo(() => getCurrentEatIsoDate(), [isOpen]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [selectedStaffId, setSelectedStaffId] = useState<string>(initialStaffId);
  const [leaveType, setLeaveType] = useState<string>(initialLeaveType);
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  const [approverId, setApproverId] = useState<string>('');
  const [reason, setReason] = useState<string>('');
  const [attachmentFile, setAttachmentFile] = useState<File | null>(null);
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
    setAttachmentFile(null);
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
      employeeAllowances: safeAllowances,
      snapshots: safeSnapshots,
      configuredHolidays,
    });
  }, [
    activeRequester,
    currentEatYear,
    safeLeaveRequests,
    safeLeaveTypes,
    safeAllowances,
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
  const dateBreakdown = useMemo(
    () =>
      hasBothDates
        ? calculateUgandaLeaveBreakdown(startDate, endDate, configuredHolidays)
        : {
            isValidRange: false,
            totalCalendarDays: 0,
            workingDays: 0,
            weekendDays: 0,
            excludedHolidays: [],
          },
    [hasBothDates, startDate, endDate, configuredHolidays]
  );

  const workingDaysInAdvance = useMemo(() => {
    if (!startDate) return null;
    if (startDate < todayEatIso) return -1;
    if (startDate === todayEatIso) return 0;
    const tomorrowIso = addOneCalendarDayIso(todayEatIso);
    return calculateUgandaWorkingDays(tomorrowIso, startDate, configuredHolidays);
  }, [startDate, todayEatIso, configuredHolidays]);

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
      employeeAllowances: safeAllowances,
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
    safeAllowances,
    safeSnapshots,
    configuredHolidays,
  ]);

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

  // Step gating conditions
  const step1Complete = Boolean(activeRequester && leaveType);
  const hasInvalidDateOrder = Boolean(hasBothDates && !dateBreakdown.isValidRange);
  const hasZeroWorkingDays = Boolean(
    hasBothDates && dateBreakdown.isValidRange && dateBreakdown.workingDays === 0
  );
  const step2Complete = Boolean(
    step1Complete &&
      hasBothDates &&
      dateBreakdown.isValidRange &&
      dateBreakdown.workingDays > 0 &&
      !balanceCheck.isHardBlocked
  );
  const chosenApprover = eligibleApprovers.find((opt) => opt.id === approverId) || null;
  const step3Complete = Boolean(
    step2Complete &&
      chosenApprover &&
      (!requireReason || reason.trim().length > 0) &&
      !fileError
  );

  // Balance formatting helpers for Step 1 card
  const totalEntitlement =
    selectedBalanceRow?.totalEntitlement ?? selectedPolicy?.permittedDays ?? 0;
  const carryOverDays = selectedBalanceRow?.carryOverDays ?? 0;
  const approvedDays = selectedBalanceRow?.approvedDays ?? 0;
  const pendingDays = selectedBalanceRow?.pendingDays ?? 0;
  const remainingDays = selectedBalanceRow?.remainingDays ?? totalEntitlement;
  const isPaid = selectedBalanceRow?.isPaid ?? selectedPolicy?.isPaid ?? true;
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
    currentYearRequestedDays > 0 && currentYearRequestedDays > remainingDays;
  const projectedAfterRequest = Math.max(0, remainingDays - currentYearRequestedDays);
  const balanceIsBlocked = balanceCheck.isHardBlocked;
  const balanceIsWarning =
    !balanceIsBlocked && (balanceCheck.hasWarning || exceedsCurrentYearRemaining);

  const normalizedLeaveType = leaveType.trim().toLowerCase();
  const isSickLeave =
    normalizedLeaveType.includes('sick') || normalizedLeaveType.includes('medical');
  const isEmergencyLeave = normalizedLeaveType.includes('emergency');

  const isShortAdvanceNotice = Boolean(
    startDate &&
      workingDaysInAdvance !== null &&
      workingDaysInAdvance < 5 &&
      !isEmergencyLeave &&
      !isSickLeave
  );

  const handleFileSelection = (file: File | null | undefined) => {
    setSubmitError(null);
    if (!file) return;
    const validation = validateLeaveAttachmentFile(file);
    if (!validation.valid) {
      setAttachmentFile(null);
      setFileError(validation.error || 'Invalid attachment file.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    setFileError(null);
    setAttachmentFile(file);
  };

  const handleRemoveFile = () => {
    setAttachmentFile(null);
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
    if (!hasBothDates || !dateBreakdown.isValidRange || dateBreakdown.workingDays <= 0) {
      setSubmitError('Select a valid working-day date range in EAT.');
      return;
    }
    if (balanceCheck.isHardBlocked) {
      setSubmitError(
        balanceCheck.message || 'Requested days exceed permitted leave balance.'
      );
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
      attachmentFile,
      balanceCheck,
    });
  };

  const docRecommended = Boolean(leaveType && isDocumentRecommendedForLeaveType(leaveType));
  const acceptedString = LEAVE_ATTACHMENT_ALLOWED_EXTENSIONS.join(',');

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

        {/* Progressive Stepper Strip */}
        <div className="px-5 py-2.5 bg-[#F5F6F7] dark:bg-[#171C22] border-b border-[#E5E8EC] dark:border-[#2E3742] grid grid-cols-3 gap-2 text-[11px] shrink-0">
          {[
            { num: 1, label: 'Category & Balance', done: step1Complete, unlocked: true },
            { num: 2, label: 'Dates & Days', done: step2Complete, unlocked: step1Complete },
            { num: 3, label: 'Approver & Upload', done: step3Complete, unlocked: step2Complete },
          ].map((step) => (
            <div
              key={step.num}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border transition-colors ${
                step.done
                  ? 'bg-[#EBF8EE] dark:bg-emerald-950/35 border-[#B7E4C0] dark:border-emerald-800/60 text-[#188918] dark:text-emerald-300'
                  : step.unlocked
                  ? 'bg-white dark:bg-[#1D232A] border-[#0070F2]/40 text-[#0057D2] dark:text-[#4DB1FF]'
                  : 'bg-transparent border-transparent text-[#556B82]/70 dark:text-slate-500'
              }`}
            >
              {step.done ? (
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              ) : step.unlocked ? (
                <span className="w-4 h-4 rounded-full bg-[#0070F2] text-white text-[10px] font-bold flex items-center justify-center shrink-0">
                  {step.num}
                </span>
              ) : (
                <Lock className="w-3 h-3 shrink-0 opacity-70" />
              )}
              <span className="font-semibold truncate">{step.label}</span>
            </div>
          ))}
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

            {/* STEP 1: CATEGORY & BALANCE VERIFICATION */}
            <section className="rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] bg-white dark:bg-[#1D232A] p-4 space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="w-5 h-5 rounded-full bg-[#0070F2] text-white text-[11px] font-bold flex items-center justify-center shrink-0">
                    1
                  </span>
                  <h3 className="text-xs font-bold text-[#1D2D3E] dark:text-[#EAECEE]">
                    Leave Category &amp; EAT Balance
                  </h3>
                </div>
                {step1Complete && (
                  <span className="text-[10px] font-semibold text-[#188918] dark:text-emerald-300">
                    Verified
                  </span>
                )}
              </div>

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

              <div>
                <label className="block font-semibold text-[#1D2D3E] dark:text-slate-200 mb-1.5">
                  Leave Type <span className="text-rose-500">*</span>
                </label>
                <select
                  required
                  disabled={isStaffSelectable && !activeRequester}
                  value={leaveType}
                  onChange={(e) => {
                    setLeaveType(e.target.value);
                    setSubmitError(null);
                  }}
                  className="w-full h-10 px-3 rounded-md bg-white dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#374350] text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:ring-2 focus:ring-[#0070F2]/25 focus:border-[#0070F2] disabled:opacity-55"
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
                  className={`p-3 rounded-lg border space-y-2 transition-colors ${
                    balanceIsBlocked || remainingDays === 0
                      ? 'bg-[#FFF2F2] dark:bg-rose-950/30 border-[#F7C4C4] dark:border-rose-800/60'
                      : balanceIsWarning
                      ? 'bg-[#FFF4E5] dark:bg-amber-950/35 border-[#FAD6A5] dark:border-amber-800/70'
                      : 'bg-[#F5F9FF] dark:bg-[#17212E] border-[#CFE3FC] dark:border-[#263B54]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[11px] font-bold uppercase tracking-wide text-[#556B82] dark:text-[#8A9DB2]">
                          {currentEatYear} Balance (Africa/Kampala · EAT)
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
                        {selectedPolicy?.name || leaveType}
                      </p>
                    </div>
                    <div className="text-right shrink-0 tabular-nums">
                      <p
                        className={`text-base font-bold leading-tight ${
                          balanceIsBlocked || remainingDays === 0
                            ? 'text-[#AA0808] dark:text-rose-400'
                            : balanceIsWarning
                            ? 'text-[#C35500] dark:text-amber-300'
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
                      Taken:{' '}
                      <strong className="text-[#1D2D3E] dark:text-[#EAECEE]">
                        {approvedDays}d
                      </strong>
                      {' · '}
                      Pending:{' '}
                      <strong className="text-[#1D2D3E] dark:text-[#EAECEE]">
                        {pendingDays}d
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
                          ? `Exceeds by ${currentYearRequestedDays - remainingDays}d`
                          : `After request: ${projectedAfterRequest}d left`}
                      </span>
                    )}
                  </div>
                </div>
              )}

              {/* Policy & Application Notes directly under Category & Balance */}
              <div className="rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] bg-[#F5F6F7] dark:bg-[#171C22] px-3.5 py-3 space-y-1.5">
                <p className="text-[11px] font-bold text-[#1D2D3E] dark:text-[#EAECEE]">
                  Please note:
                </p>
                <ul className="list-disc pl-4 space-y-1 text-[11px] leading-relaxed text-[#475467] dark:text-slate-300">
                  {LEAVE_APPLICATION_NOTES.map((item) => {
                    const isHighlighted =
                      (item.key === 'advance_notice' && isShortAdvanceNotice) ||
                      (item.key === 'medical_certificate' && isSickLeave) ||
                      (item.key === 'emergency_admin' && isEmergencyLeave) ||
                      (item.key === 'matters_report' && Boolean(step1Complete && !attachmentFile));
                    const isWarningHighlight =
                      (item.key === 'advance_notice' && isShortAdvanceNotice) ||
                      (item.key === 'medical_certificate' && isSickLeave && !attachmentFile) ||
                      (item.key === 'emergency_admin' && isEmergencyLeave);
                    return (
                      <li
                        key={item.key}
                        className={
                          isWarningHighlight
                            ? 'font-semibold text-[#8A3D00] dark:text-amber-300'
                            : isHighlighted
                            ? 'font-medium text-[#1D2D3E] dark:text-[#EAECEE]'
                            : undefined
                        }
                      >
                        {item.text}
                      </li>
                    );
                  })}
                </ul>
              </div>
            </section>

            {/* STEP 2: DATES, UGANDA WORKING DAYS & POLICY CHECK (DYNAMICALLY GATED) */}
            {step1Complete ? (
              <section className="rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] bg-white dark:bg-[#1D232A] p-4 space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className={`w-5 h-5 rounded-full text-[11px] font-bold flex items-center justify-center shrink-0 ${
                        step2Complete
                          ? 'bg-[#188918] text-white'
                          : 'bg-[#0070F2] text-white'
                      }`}
                    >
                      2
                    </span>
                    <h3 className="text-xs font-bold text-[#1D2D3E] dark:text-[#EAECEE]">
                      Leave Dates &amp; Working Days
                    </h3>
                  </div>
                  {step2Complete && (
                    <span className="text-[10px] font-semibold text-[#188918] dark:text-emerald-300 tabular-nums">
                      {dateBreakdown.workingDays} working day
                      {dateBreakdown.workingDays === 1 ? '' : 's'}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-semibold text-[#1D2D3E] dark:text-slate-200 mb-1.5">
                      Start Date <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="date"
                      required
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
                      min={startDate || undefined}
                      value={endDate}
                      onChange={(e) => {
                        setEndDate(e.target.value);
                        setSubmitError(null);
                      }}
                      className="w-full h-10 px-3 rounded-md bg-white dark:bg-[#171C22] border border-[#D9DFE6] dark:border-[#374350] text-[#1D2D3E] dark:text-[#EAECEE] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#0070F2]/25 focus:border-[#0070F2]"
                    />
                  </div>
                </div>

                {!hasBothDates ? (
                  <p className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] bg-[#F5F6F7] dark:bg-[#171C22] border border-[#E5E8EC] dark:border-[#2E3742] rounded-md px-3 py-2">
                    Select both start and end dates to calculate deductible Uganda working days (EAT) and unlock approver &amp; document upload.
                  </p>
                ) : hasInvalidDateOrder ? (
                  <div className="p-3 rounded-lg bg-[#FFF2F2] dark:bg-rose-950/40 border border-[#F7C4C4] dark:border-rose-800/70 text-[#AA0808] dark:text-rose-300 flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span className="font-medium">
                      End date must be on or after the start date.
                    </span>
                  </div>
                ) : (
                  <div
                    className={`p-3 rounded-lg border space-y-1.5 transition-colors ${
                      hasZeroWorkingDays
                        ? 'bg-[#FFF4E5] dark:bg-amber-950/35 border-[#FAD6A5] dark:border-amber-800/70 text-[#8A3D00] dark:text-amber-200'
                        : 'bg-[#F5F6F7] dark:bg-[#171C22] border-[#D9DFE6] dark:border-[#2E3742] text-[#1D2D3E] dark:text-[#EAECEE]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold">
                        Deductible Working Days (Uganda Calendar)
                      </span>
                      <span
                        className={`font-mono font-bold text-sm tabular-nums ${
                          hasZeroWorkingDays
                            ? 'text-[#C35500] dark:text-amber-300'
                            : 'text-[#0070F2] dark:text-[#4DB1FF]'
                        }`}
                      >
                        {dateBreakdown.workingDays} day
                        {dateBreakdown.workingDays === 1 ? '' : 's'}
                      </span>
                    </div>

                    <div className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
                      <span>{dateBreakdown.totalCalendarDays} calendar day(s)</span>
                      {dateBreakdown.weekendDays > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            {dateBreakdown.weekendDays} weekend day
                            {dateBreakdown.weekendDays === 1 ? '' : 's'} excluded
                          </span>
                        </>
                      )}
                      {dateBreakdown.excludedHolidays.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            Uganda holiday{dateBreakdown.excludedHolidays.length === 1 ? '' : 's'} skipped:{' '}
                            <strong>
                              {dateBreakdown.excludedHolidays
                                .map((h) => `${h.name} (${formatHolidayShortDate(h.date)})`)
                                .join(', ')}
                            </strong>
                          </span>
                        </>
                      )}
                    </div>

                    {balanceCheck.spansMultipleYears && (
                      <p className="text-[11px] font-semibold text-[#0070F2] dark:text-[#4DB1FF] tabular-nums">
                        Cross-year Dec 31 split:{' '}
                        {balanceCheck.yearBreakdowns
                          .map((b) => `${b.year}: ${b.requestedDays}d`)
                          .join(' · ')}
                      </p>
                    )}

                    {hasZeroWorkingDays && (
                      <p className="text-[11px] font-semibold text-[#C35500] dark:text-amber-300 pt-0.5">
                        Selected dates fall exclusively on weekends or Uganda public holidays. Adjust your dates to continue.
                      </p>
                    )}
                  </div>
                )}

                {isShortAdvanceNotice && workingDaysInAdvance !== null && (
                  <div className="p-3 rounded-lg border bg-[#FFF4E5] dark:bg-amber-950/35 border-[#FAD6A5] dark:border-amber-800/70 text-[#8A3D00] dark:text-amber-200 flex items-start gap-2.5">
                    <AlertTriangle className="w-4 h-4 text-[#C35500] dark:text-amber-400 shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <p className="font-semibold">
                        Less Than 5 Working Days Advance Notice
                      </p>
                      <p className="text-[11px] leading-relaxed">
                        {workingDaysInAdvance < 0
                          ? 'The selected start date is earlier than today (EAT). Applications must normally be submitted at least 5 working days in advance.'
                          : workingDaysInAdvance === 0
                          ? 'The selected start date is today (0 working days in advance). Applications must normally be submitted at least 5 working days in advance.'
                          : `The selected start date is ${workingDaysInAdvance} working day${
                              workingDaysInAdvance === 1 ? '' : 's'
                            } in advance. Applications must normally be submitted at least 5 working days in advance.`}
                      </p>
                    </div>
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
                  balanceCheck.hasWarning &&
                  balanceCheck.message && (
                    <div
                      className={`p-3 rounded-lg border flex items-start gap-2.5 ${
                        balanceCheck.isHardBlocked
                          ? 'bg-[#FFF2F2] dark:bg-rose-950/40 border-[#F7C4C4] dark:border-rose-800/70 text-[#AA0808] dark:text-rose-200'
                          : 'bg-[#FFF4E5] dark:bg-amber-950/40 border-[#FAD6A5] dark:border-amber-800/70 text-[#8A3D00] dark:text-amber-200'
                      }`}
                    >
                      {balanceCheck.isHardBlocked ? (
                        <AlertCircle className="w-4 h-4 text-[#AA0808] dark:text-rose-400 shrink-0 mt-0.5" />
                      ) : (
                        <AlertTriangle className="w-4 h-4 text-[#C35500] dark:text-amber-400 shrink-0 mt-0.5" />
                      )}
                      <div className="space-y-0.5">
                        <p className="font-semibold">
                          {balanceCheck.isHardBlocked
                            ? 'Leave Limit Exceeded (Blocked by Policy)'
                            : 'Leave Balance Warning'}
                        </p>
                        <p className="text-[11px] leading-relaxed">{balanceCheck.message}</p>
                      </div>
                    </div>
                  )}
              </section>
            ) : (
              <div className="rounded-lg border border-dashed border-[#D9DFE6] dark:border-[#2E3742] px-4 py-3 text-[11px] text-[#556B82] dark:text-slate-400 flex items-center gap-2">
                <Lock className="w-3.5 h-3.5 shrink-0 opacity-75" />
                <span>
                  Step 2 (Leave Dates &amp; Working Days) opens once you select a leave category.
                </span>
              </div>
            )}

            {/* STEP 3: DESIGNATED APPROVER, HANDOVER NOTES & SUPPORTING DOCUMENT UPLOAD (DYNAMICALLY GATED) */}
            {step2Complete ? (
              <section className="rounded-lg border border-[#D9DFE6] dark:border-[#2E3742] bg-white dark:bg-[#1D232A] p-4 space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className={`w-5 h-5 rounded-full text-[11px] font-bold flex items-center justify-center shrink-0 ${
                        step3Complete
                          ? 'bg-[#188918] text-white'
                          : 'bg-[#0070F2] text-white'
                      }`}
                    >
                      3
                    </span>
                    <h3 className="text-xs font-bold text-[#1D2D3E] dark:text-[#EAECEE]">
                      Approver, Handover Notes &amp; Document Upload
                    </h3>
                  </div>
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

                {/* Supporting Document Upload */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="block font-semibold text-[#1D2D3E] dark:text-slate-200">
                      Supporting Document{' '}
                      <span
                        className={
                          isSickLeave
                            ? 'font-semibold text-[#C35500] dark:text-amber-300'
                            : 'font-normal text-[#556B82] dark:text-[#8A9DB2]'
                        }
                      >
                        (
                        {isSickLeave
                          ? 'Medical Certificate & matter status report'
                          : docRecommended
                          ? 'Recommended for this category'
                          : 'Matter status report / supporting file'}
                        )
                      </span>
                    </label>
                    <span className="text-[10px] text-[#556B82] dark:text-[#8A9DB2]">
                      PDF, Word, or Image · Max 5 MB
                    </span>
                  </div>

                  <input
                    ref={fileInputRef}
                    type="file"
                    accept={acceptedString}
                    onChange={(e) => handleFileSelection(e.target.files?.[0] || null)}
                    className="sr-only"
                    id="progressive-leave-attachment-input"
                  />

                  {!attachmentFile ? (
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
                        handleFileSelection(e.dataTransfer.files?.[0] || null);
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
                          {isSickLeave
                            ? 'Click to attach Medical Certificate or matter report'
                            : 'Click to attach matter status report or supporting document'}
                        </span>
                      </div>
                      <p className="text-[10px] text-[#556B82] dark:text-[#8A9DB2] mt-1">
                        Matter status report, Medical Certificate for Sick Leave, or supporting memo (.pdf, .doc, .docx, .png, .jpg)
                      </p>
                    </div>
                  ) : (
                    <div className="rounded-lg border border-[#CFE3FC] dark:border-[#2B415C] bg-[#F5F9FF] dark:bg-[#17212E] p-3 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-8 h-8 rounded-md bg-white dark:bg-[#1D232A] border border-[#CFE3FC] dark:border-[#2B415C] flex items-center justify-center text-[#0070F2] dark:text-[#4DB1FF] shrink-0">
                          <FileText className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <p className="font-semibold text-[#1D2D3E] dark:text-white truncate">
                            {attachmentFile.name}
                          </p>
                          <p className="text-[10px] text-[#556B82] dark:text-[#8A9DB2] tabular-nums">
                            {formatLeaveAttachmentSize(attachmentFile.size)} · Ready to upload
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="px-2 py-1 rounded border border-[#D9DFE6] dark:border-[#374350] bg-white dark:bg-[#1D232A] text-[10px] font-semibold text-[#1D2D3E] dark:text-slate-200 hover:border-[#0070F2] cursor-pointer"
                        >
                          Replace
                        </button>
                        <button
                          type="button"
                          onClick={handleRemoveFile}
                          className="p-1.5 rounded border border-[#F7C4C4] dark:border-rose-800/70 bg-white dark:bg-[#1D232A] text-[#AA0808] dark:text-rose-400 hover:bg-[#FFF2F2] dark:hover:bg-rose-950/40 cursor-pointer"
                          aria-label="Remove attached file"
                          title="Remove file"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )}

                  {fileError && (
                    <div className="p-2.5 rounded-md bg-[#FFF2F2] dark:bg-rose-950/40 border border-[#F7C4C4] dark:border-rose-800/70 text-[#AA0808] dark:text-rose-300 text-[11px] flex items-start gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{fileError}</span>
                    </div>
                  )}
                </div>
              </section>
            ) : (
              <div className="rounded-lg border border-dashed border-[#D9DFE6] dark:border-[#2E3742] px-4 py-3 text-[11px] text-[#556B82] dark:text-slate-400 flex items-center gap-2">
                <Paperclip className="w-3.5 h-3.5 shrink-0 opacity-75" />
                <span>
                  Step 3 (Approver Selection, Notes &amp; Document Upload) opens once valid working dates are selected.
                </span>
              </div>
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
              disabled={submitting || !step3Complete}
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
