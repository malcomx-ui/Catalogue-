import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  CheckCircle2,
  XCircle,
  Send,
  CalendarDays,
  AlertTriangle,
  ShieldAlert,
  Loader2,
  UserCheck,
  Paperclip,
  ExternalLink,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import {
  assertCanReviewLeave,
  buildHrisLeaveStatusMessage,
  canActorReviewFinal,
  canActorReviewLevel1,
  canActorRouteLevel1,
  cancelLeaveRequest,
  decideLeaveFinal,
  decideLeaveLevel1,
  extractLevel1Identity,
  extractRequesterIdentity,
  findLeaveRequestById,
  formatLeaveExclusionsClause,
  getEligibleFinalApprovers,
  getEligibleKampalaPartnerAdmins,
  getLeaveAssignedApproverName,
  getLeaveDisplayStatus,
  isLeaveLevel1Approver,
  isLeaveRequester,
  loadUnifiedStaffDirectorySafe,
  resolveLeaveAttachments,
  routeLevel1ApprovedLeave,
  type LeaveFinalRouteType,
} from '../../lib/leaveWorkflow';
import { formatLeaveAttachmentSize, isAdminFinanceAssistantUser } from '../../lib/hrSupabase';
import type { UnifiedStaffMember } from '../../lib/staffDirectory';
import {
  checkLeaveBalanceWarning,
  getCurrentEatYear,
  readCachedLeaveTypes,
  readCachedLeaveYearSnapshots,
  type LeaveReportRequestInput,
} from '../../utils/leavePolicy';
import { calculateUgandaLeaveBreakdown } from '../../utils/ugandaHolidays';
import { safePbGetFullList } from '../../lib/pocketbase';

export interface LeaveReviewModalProps {
  leaveId: string;
  initialLeave?: Record<string, any> | null;
  onClose: () => void;
  onDecisionComplete?: () => void;
}

const REVIEW_SHORT_MONTHS = [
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

function formatHrisDate(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(isoDate || '').trim());
  if (!match) return String(isoDate || '').slice(0, 10);
  const year = match[1];
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);
  const monthLabel = REVIEW_SHORT_MONTHS[monthIdx];
  if (!monthLabel || Number.isNaN(day)) return String(isoDate || '').slice(0, 10);
  return `${monthLabel} ${day}, ${year}`;
}

export const LeaveReviewModal: React.FC<LeaveReviewModalProps> = ({
  leaveId,
  initialLeave = null,
  onClose,
  onDecisionComplete,
}) => {
  const { currentUser, availableUsers, systemSettings } = useApp();
  const configuredHolidays = systemSettings?.publicHolidays;

  const [leave, setLeave] = useState<Record<string, any> | null>(initialLeave);
  const [staffDirectory, setStaffDirectory] = useState<UnifiedStaffMember[]>([]);
  const [allLeaves, setAllLeaves] = useState<Record<string, any>[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [reviewNote, setReviewNote] = useState<string>('');
  const [rejectMode, setRejectMode] = useState<boolean>(false);
  const [withdrawReason, setWithdrawReason] = useState<string>('');
  const [routeType, setRouteType] = useState<LeaveFinalRouteType>('final_approver');
  const [selectedFinalApproverId, setSelectedFinalApproverId] = useState<string>('');

  useEffect(() => {
    let active = true;
    const hydrate = async () => {
      setLoading(true);
      try {
        const [dir, leavesRes, resolvedLeave] = await Promise.all([
          loadUnifiedStaffDirectorySafe(availableUsers),
          safePbGetFullList<any>('leave_requests', { pageSize: 150, cacheTtlMs: 15000 }),
          findLeaveRequestById(leaveId, initialLeave ? [initialLeave] : undefined),
        ]);
        if (!active) return;
        setStaffDirectory(dir);
        setAllLeaves(Array.isArray(leavesRes.data) ? leavesRes.data : []);
        setLeave(resolvedLeave || initialLeave);
      } catch (err: any) {
        if (active) {
          setErrorMsg(err?.message || 'Unable to load leave request details.');
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void hydrate();
    return () => {
      active = false;
    };
  }, [leaveId, initialLeave, availableUsers]);

  const currentActor = useMemo(() => {
    const matched = staffDirectory.find(
      (m) =>
        (currentUser?.id && m.userId === currentUser.id) ||
        (currentUser?.employeeId && m.employeeId === currentUser.employeeId) ||
        (currentUser?.email && m.email.toLowerCase() === currentUser.email.toLowerCase())
    );
    return {
      id: currentUser?.id || matched?.id || null,
      userId: currentUser?.id || matched?.userId || null,
      employeeId: currentUser?.employeeId || currentUser?.employee_id || matched?.employeeId || null,
      email: currentUser?.email || matched?.email || null,
      name: currentUser?.name || matched?.fullName || 'Staff Member',
      isLevel1Approver: Boolean(
        currentUser?.isLevel1Approver ?? currentUser?.is_level1_approver ?? matched?.isLevel1Approver
      ),
      isLevel2Approver: Boolean(
        currentUser?.isLevel2Approver ?? currentUser?.is_level2_approver ?? matched?.isLevel2Approver
      ),
      isFinalApprover: Boolean(
        currentUser?.isFinalApprover ?? currentUser?.is_final_approver ?? matched?.isFinalApprover
      ),
      isSuperAdmin: Boolean(currentUser?.isSuperAdmin),
      isBranchAdmin: Boolean(currentUser?.isBranchAdmin),
      isAdminFinanceAssistant: isAdminFinanceAssistantUser(currentUser),
      branchId: currentUser?.branchId || matched?.branchId || null,
      branchName: currentUser?.branchName || matched?.branchName || null,
    };
  }, [currentUser, staffDirectory]);

  const displayInfo = useMemo(() => {
    if (!leave) return null;
    return getLeaveDisplayStatus(leave);
  }, [leave]);

  const requesterIdentity = useMemo(() => {
    if (!leave || !displayInfo) return null;
    return extractRequesterIdentity(leave, displayInfo.meta);
  }, [leave, displayInfo]);

  const level1Identity = useMemo(() => {
    if (!displayInfo) return null;
    return extractLevel1Identity(displayInfo.meta) || {
      id: currentActor.id,
      userId: currentActor.userId,
      employeeId: currentActor.employeeId,
      email: currentActor.email,
      name: currentActor.name,
    };
  }, [displayInfo, currentActor]);

  const isRequesterSelf = useMemo(
    () => Boolean(leave && isLeaveRequester(currentActor, leave)),
    [currentActor, leave]
  );

  const isSameAsLevel1 = useMemo(
    () => Boolean(leave && isLeaveLevel1Approver(currentActor, leave)),
    [currentActor, leave]
  );

  const canReviewL1 = useMemo(
    () => Boolean(leave && canActorReviewLevel1(currentActor, leave)),
    [currentActor, leave]
  );

  const canRouteL1 = useMemo(
    () => Boolean(leave && canActorRouteLevel1(currentActor, leave)),
    [currentActor, leave]
  );

  const canReviewFinal = useMemo(
    () => Boolean(leave && canActorReviewFinal(currentActor, leave)),
    [currentActor, leave]
  );

  const eligibleFinalApprovers = useMemo(
    () => getEligibleFinalApprovers(staffDirectory, requesterIdentity, level1Identity),
    [staffDirectory, requesterIdentity, level1Identity]
  );

  const eligibleKampalaAdmins = useMemo(
    () => getEligibleKampalaPartnerAdmins(staffDirectory, requesterIdentity, level1Identity),
    [staffDirectory, requesterIdentity, level1Identity]
  );

  const activeRouteOptions =
    routeType === 'kampala_admin_partner_proxy' ? eligibleKampalaAdmins : eligibleFinalApprovers;

  useEffect(() => {
    if (
      selectedFinalApproverId &&
      !activeRouteOptions.some((opt) => opt.id === selectedFinalApproverId)
    ) {
      setSelectedFinalApproverId('');
    }
  }, [activeRouteOptions, selectedFinalApproverId]);

  const dateBreakdown = useMemo(() => {
    if (!leave) return null;
    return calculateUgandaLeaveBreakdown(
      leave.start_date || leave.startDate,
      leave.end_date || leave.endDate,
      configuredHolidays
    );
  }, [leave, configuredHolidays]);

  const balanceCheck = useMemo(() => {
    if (!leave || !requesterIdentity) return null;
    const otherLeaves: LeaveReportRequestInput[] = allLeaves
      .filter((r) => String(r?.id || '') !== String(leave?.id || ''))
      .map((r) => ({
        id: String(r?.id || ''),
        employee_id: String(r?.employee_id || r?.employeeId || ''),
        leave_type: String(r?.leave_type || r?.leaveType || 'Annual Leave'),
        start_date: String(r?.start_date || r?.startDate || ''),
        end_date: String(r?.end_date || r?.endDate || ''),
        status: String(r?.status || 'Pending'),
        workflow_stage: r?.workflow_stage ?? null,
        employeeEmail: r?.employeeEmail ?? r?.employee_email ?? null,
      }));
    return checkLeaveBalanceWarning({
      employeeId: requesterIdentity.employeeId || requesterIdentity.id,
      employeeUserId: requesterIdentity.userId,
      employeeEmail: requesterIdentity.email,
      leaveTypeName: leave.leave_type || leave.leaveType || 'Annual Leave',
      startDate: leave.start_date || leave.startDate,
      endDate: leave.end_date || leave.endDate,
      leaveRequests: otherLeaves,
      leaveTypes: readCachedLeaveTypes(),
      snapshots: readCachedLeaveYearSnapshots(),
      configuredHolidays,
    });
  }, [leave, requesterIdentity, allLeaves, configuredHolidays]);

  const activeEatYear = getCurrentEatYear();
  const activeYearBreakdown = balanceCheck?.yearBreakdowns.find((b) => b.year === activeEatYear) ||
    balanceCheck?.yearBreakdowns[0] ||
    null;

  const reviewSummaryParts = useMemo(() => {
    const startIso = String(leave?.start_date || leave?.startDate || '').slice(0, 10);
    const endIso = String(leave?.end_date || leave?.endDate || '').slice(0, 10);
    const workingDays = dateBreakdown?.workingDays ?? (Number(leave?.days) || 0);
    const weekendDays = dateBreakdown?.weekendDays ?? 0;
    const excludedHolidays = dateBreakdown?.excludedHolidays ?? [];
    const exclusionsRaw = formatLeaveExclusionsClause(weekendDays, excludedHolidays);
    const excludedClause = exclusionsRaw ? ` ${exclusionsRaw}` : '';

    const dateRangeText =
      startIso && endIso
        ? startIso === endIso
          ? `on ${formatHrisDate(startIso)}`
          : `from ${formatHrisDate(startIso)} to ${formatHrisDate(endIso)}`
        : '';

    const remainingAfterApproval = activeYearBreakdown
      ? Math.max(0, activeYearBreakdown.projectedRemaining)
      : null;
    const updatedRemainingWhenApproved = activeYearBreakdown
      ? Math.max(0, activeYearBreakdown.remainingBeforeRequest - activeYearBreakdown.requestedDays)
      : null;

    const assignedApproverName = displayInfo
      ? getLeaveAssignedApproverName(
          displayInfo.meta,
          leave?.finalApproverName || leave?.level1ApproverName || null
        )
      : null;

    const statusMessage = displayInfo
      ? buildHrisLeaveStatusMessage({
          statusBucket: displayInfo.statusBucket,
          approverName: assignedApproverName,
          projectedRemainingDays: remainingAfterApproval,
          updatedRemainingDays: updatedRemainingWhenApproved,
          declineReason: displayInfo.meta.rejectionReason || leave?.rejectionReason || null,
          cancellationReason:
            displayInfo.meta.cancellationReason ||
            leave?.cancellation_reason ||
            leave?.cancellationReason ||
            null,
        })
      : '';

    return {
      workingDays,
      excludedClause,
      dateRangeText,
      remainingAfterApproval,
      updatedRemainingWhenApproved,
      assignedApproverName,
      statusMessage,
      leaveTypeLabel: String(leave?.leave_type || leave?.leaveType || 'Leave'),
      employeeName: requesterIdentity?.name || 'Firm Staff',
    };
  }, [leave, dateBreakdown, activeYearBreakdown, requesterIdentity, displayInfo]);

  const selectedRouteOption = activeRouteOptions.find((o) => o.id === selectedFinalApproverId) || null;

  const handleLevel1Approve = async () => {
    if (!leave) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      assertCanReviewLeave({ leave, actor: currentActor, stage: 'level1' });
      const updatedMeta = await decideLeaveLevel1({
        leave,
        actor: currentActor,
        decision: 'Approved',
        noteOrReason: reviewNote,
        routeType: selectedRouteOption ? routeType : null,
        finalApprover: selectedRouteOption || null,
      });
      setLeave((prev) =>
        prev
          ? {
              ...prev,
              workflow_stage: updatedMeta.workflowStage,
              level1_decision: 'Approved',
              level1_note: updatedMeta.level1Note,
              final_approver_name: updatedMeta.finalApproverName,
              acting_on_behalf_of_partner: updatedMeta.actingOnBehalfOfPartner,
            }
          : prev
      );
      setSuccessMsg(
        selectedRouteOption
          ? `Approved and routed to ${selectedRouteOption.label}.`
          : 'Initial approval recorded. Select a final reviewer below to route this request.'
      );
      onDecisionComplete?.();
      if (selectedRouteOption) {
        setTimeout(onClose, 700);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to record approval.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRouteToFinal = async () => {
    if (!leave) return;
    if (!selectedRouteOption) {
      setErrorMsg('Please select a staff member to forward this request for final approval.');
      return;
    }
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      const updatedMeta = await routeLevel1ApprovedLeave({
        leave,
        actor: currentActor,
        routeType,
        finalApprover: selectedRouteOption,
      });
      setLeave((prev) =>
        prev
          ? {
              ...prev,
              workflow_stage: updatedMeta.workflowStage,
              final_approver_name: updatedMeta.finalApproverName,
              acting_on_behalf_of_partner: updatedMeta.actingOnBehalfOfPartner,
            }
          : prev
      );
      setSuccessMsg(`Forwarded to ${selectedRouteOption.label} for final review.`);
      onDecisionComplete?.();
      setTimeout(onClose, 700);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Could not forward leave request.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReject = async (stage: 'level1' | 'final') => {
    if (!leave) return;
    if (!reviewNote.trim()) {
      setRejectMode(true);
      setErrorMsg('A comment or reason is required before declining a leave request.');
      return;
    }
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      assertCanReviewLeave({ leave, actor: currentActor, stage });
      if (stage === 'level1') {
        await decideLeaveLevel1({
          leave,
          actor: currentActor,
          decision: 'Rejected',
          noteOrReason: reviewNote,
        });
      } else {
        await decideLeaveFinal({
          leave,
          actor: currentActor,
          decision: 'Rejected',
          noteOrReason: reviewNote,
          configuredHolidays,
        });
      }
      setSuccessMsg('Leave request declined and requester notified.');
      onDecisionComplete?.();
      setTimeout(onClose, 700);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to decline leave request.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleFinalApprove = async () => {
    if (!leave) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      assertCanReviewLeave({ leave, actor: currentActor, stage: 'final' });
      await decideLeaveFinal({
        leave,
        actor: currentActor,
        decision: 'Approved',
        noteOrReason: reviewNote,
        configuredHolidays,
      });
      setSuccessMsg('Final approval granted. Leave days counted and requester notified.');
      onDecisionComplete?.();
      setTimeout(onClose, 700);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to grant final approval.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleWithdrawRequest = async () => {
    if (!leave) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      const updatedMeta = await cancelLeaveRequest({
        leave,
        actor: {
          ...currentActor,
          isHrAdmin: Boolean(
            currentActor.isSuperAdmin ||
              currentActor.isBranchAdmin ||
              currentActor.isAdminFinanceAssistant
          ),
        },
        reason: withdrawReason.trim() || undefined,
      });
      setLeave((prev) =>
        prev
          ? {
              ...prev,
              status: 'Cancelled',
              workflow_stage: 'cancelled',
              cancellation_reason: updatedMeta.cancellationReason,
            }
          : prev
      );
      setSuccessMsg(
        'Leave request withdrawn. Dates and balance have been released so you can submit a new request if needed.'
      );
      onDecisionComplete?.();
      setTimeout(onClose, 700);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to withdraw leave request.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded-xl shadow-2xl w-full max-w-xl overflow-hidden">
        {/* Header */}
        <div className="bg-[#1B2A38] px-5 py-4 text-white flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <CalendarDays className="w-5 h-5 text-[#4DB1FF] shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-bold truncate">Leave Application Review</h2>
              <p className="text-[11px] text-[#A9B9CA] truncate">
                {displayInfo ? displayInfo.stageLabel : 'Checking workflow status'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#A9B9CA] hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {loading ? (
          <div className="p-8 flex items-center justify-center gap-2 text-xs text-[#556B82] dark:text-slate-400">
            <Loader2 className="w-4 h-4 animate-spin text-[#0070F2]" />
            <span>Loading leave details...</span>
          </div>
        ) : !leave || !displayInfo ? (
          <div className="p-6 text-center text-xs text-rose-600 dark:text-rose-400">
            Leave application could not be found.
          </div>
        ) : (
          <div className="p-5 space-y-4 text-xs max-h-[82vh] overflow-y-auto">
            {errorMsg && (
              <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}
            {successMsg && (
              <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{successMsg}</span>
              </div>
            )}

            {/* Standard HRIS Leave Request Summary Card */}
            <div className="bg-[#F5F6F7] dark:bg-[#242C35] border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-4 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <p className="text-xs sm:text-[13px] leading-relaxed text-[#1D2D3E] dark:text-[#EAECEE] tabular-nums">
                  <strong className="font-bold text-[#1D2D3E] dark:text-white">
                    {reviewSummaryParts.employeeName}
                  </strong>{' '}
                  requested{' '}
                  <strong className="font-bold text-[#0070F2] dark:text-[#4DB1FF]">
                    {reviewSummaryParts.workingDays} day
                    {reviewSummaryParts.workingDays === 1 ? '' : 's'}
                  </strong>{' '}
                  of{' '}
                  <strong className="font-semibold text-[#1D2D3E] dark:text-white">
                    {reviewSummaryParts.leaveTypeLabel}
                  </strong>
                  {reviewSummaryParts.dateRangeText ? ` ${reviewSummaryParts.dateRangeText}` : ''}
                  {reviewSummaryParts.excludedClause && (
                    <span className="text-[#475467] dark:text-slate-300">
                      {reviewSummaryParts.excludedClause}
                    </span>
                  )}
                  .
                  {displayInfo.statusBucket === 'Pending' &&
                    reviewSummaryParts.remainingAfterApproval !== null && (
                      <>
                        {' '}
                        Remaining balance after approval:{' '}
                        <strong className="font-bold text-[#1D2D3E] dark:text-white">
                          {reviewSummaryParts.remainingAfterApproval} day
                          {reviewSummaryParts.remainingAfterApproval === 1 ? '' : 's'}
                        </strong>
                        .
                      </>
                    )}
                </p>
                <span
                  className={`px-2.5 py-0.5 rounded-[4px] text-[10px] font-bold border whitespace-nowrap shrink-0 ${
                    displayInfo.statusBucket === 'Approved'
                      ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                      : displayInfo.statusBucket === 'Rejected'
                      ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                      : displayInfo.statusBucket === 'Cancelled'
                      ? 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                      : 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                  }`}
                >
                  {displayInfo.badgeLabel}
                </span>
              </div>

              {reviewSummaryParts.statusMessage && (
                <div
                  className={`px-3 py-2 rounded-md border text-[11px] font-medium leading-relaxed ${
                    displayInfo.statusBucket === 'Approved'
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
                      : displayInfo.statusBucket === 'Rejected'
                      ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
                      : displayInfo.statusBucket === 'Cancelled'
                      ? 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                      : 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200'
                  }`}
                >
                  {reviewSummaryParts.statusMessage}
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-0.5 text-[11px]">
                <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded px-2.5 py-1.5">
                  <span className="text-[#556B82] dark:text-slate-400 block text-[10px]">
                    Days Requested
                  </span>
                  <span className="font-bold text-[#1D2D3E] dark:text-white tabular-nums">
                    {reviewSummaryParts.workingDays} working day
                    {reviewSummaryParts.workingDays === 1 ? '' : 's'}
                  </span>
                </div>
                {activeYearBreakdown && (
                  <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded px-2.5 py-1.5">
                    <span className="text-[#556B82] dark:text-slate-400 block text-[10px]">
                      Current {activeYearBreakdown.year} Balance
                    </span>
                    <span className="font-bold text-[#1D2D3E] dark:text-white tabular-nums">
                      {activeYearBreakdown.remainingBeforeRequest}d of {activeYearBreakdown.permittedDays}d
                    </span>
                  </div>
                )}
                {displayInfo.meta.level1ApproverName && (
                  <div className="bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] rounded px-2.5 py-1.5">
                    <span className="text-[#556B82] dark:text-slate-400 block text-[10px]">
                      Assigned Approver
                    </span>
                    <span className="font-semibold text-[#1D2D3E] dark:text-white truncate block">
                      {displayInfo.meta.level1ApproverName}
                    </span>
                  </div>
                )}
              </div>

              <div className="pt-1 text-[11px] text-[#1D2D3E]/90 dark:text-slate-300">
                <span className="font-semibold">Handover Notes / Reason:</span>{' '}
                <span className="whitespace-pre-wrap break-words">
                  {leave.reason ? leave.reason : 'None provided'}
                </span>
              </div>

              {(() => {
                const attachments = resolveLeaveAttachments(leave, displayInfo.meta);
                if (attachments.length === 0) return null;
                return (
                  <div className="pt-1 flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="font-semibold text-[#1D2D3E]/90 dark:text-slate-300 shrink-0">
                      Attachments{attachments.length > 1 ? ` (${attachments.length})` : ''}:
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      {attachments.map((attachment, idx) =>
                        attachment.url ? (
                          <a
                            key={`${attachment.name}-${idx}`}
                            href={attachment.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] text-[#0070F2] dark:text-[#4DB1FF] font-medium hover:underline min-w-0"
                          >
                            <Paperclip className="w-3 h-3 shrink-0" />
                            <span className="truncate max-w-[200px]">{attachment.name}</span>
                            {attachment.size ? (
                              <span className="text-[#556B82] dark:text-slate-400 tabular-nums shrink-0">
                                ({formatLeaveAttachmentSize(attachment.size)})
                              </span>
                            ) : null}
                            <ExternalLink className="w-3 h-3 shrink-0" />
                          </a>
                        ) : (
                          <span
                            key={`${attachment.name}-${idx}`}
                            className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-white dark:bg-[#1D232A] border border-[#D9DFE6] dark:border-[#2E3742] text-[#1D2D3E] dark:text-slate-200 min-w-0"
                          >
                            <Paperclip className="w-3 h-3 shrink-0 text-[#556B82]" />
                            <span className="truncate max-w-[200px]">{attachment.name}</span>
                            {attachment.size ? (
                              <span className="text-[#556B82] dark:text-slate-400 tabular-nums shrink-0">
                                ({formatLeaveAttachmentSize(attachment.size)})
                              </span>
                            ) : null}
                          </span>
                        )
                      )}
                    </div>
                  </div>
                );
              })()}
              {displayInfo.meta.level1Note && (
                <p className="text-[11px] text-[#556B82] dark:text-slate-400">
                  <span className="font-semibold">Reviewer Comment:</span> {displayInfo.meta.level1Note}
                </p>
              )}
            </div>

            {balanceCheck?.hasWarning && (
              <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200 text-[11px] flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <div className="space-y-1 min-w-0">
                  <p className="leading-relaxed font-medium">{balanceCheck.message}</p>
                  {(() => {
                    const exceeded = balanceCheck.yearBreakdowns.find((b) => b.exceedsBy > 0);
                    if (!exceeded) return null;
                    return (
                      <p className="font-semibold tabular-nums">
                        Available: {exceeded.remainingBeforeRequest} day
                        {exceeded.remainingBeforeRequest === 1 ? '' : 's'}
                        {exceeded.alreadyPending > 0
                          ? ` · Pending: ${exceeded.alreadyPending} day${
                              exceeded.alreadyPending === 1 ? '' : 's'
                            }`
                          : ''}
                        {' · '}Requested: {exceeded.requestedDays} day
                        {exceeded.requestedDays === 1 ? '' : 's'}
                        {' · '}Shortfall: {exceeded.exceedsBy} day
                        {exceeded.exceedsBy === 1 ? '' : 's'}
                      </p>
                    );
                  })()}
                </div>
              </div>
            )}

            {/* Self-approval block notice & requester withdrawal control */}
            {isRequesterSelf && (
              <div className="space-y-3">
                <div className="p-3 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[#1D2D3E] dark:text-slate-200 flex items-start gap-2">
                  <ShieldAlert className="w-4 h-4 text-[#0070F2] shrink-0 mt-0.5" />
                  <span>
                    Your leave request — you cannot approve or decline your own application.
                  </span>
                </div>

                {displayInfo.statusBucket === 'Pending' && (
                  <div className="border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-3.5 space-y-2.5">
                    <p className="text-xs font-bold text-[#1D2D3E] dark:text-white">
                      Withdraw Pending Request
                    </p>
                    <p className="text-[11px] text-[#556B82] dark:text-slate-400">
                      Withdrawing this request immediately releases the dates and pending balance so you can submit a new leave request if needed.
                    </p>
                    <textarea
                      rows={2}
                      value={withdrawReason}
                      onChange={(e) => setWithdrawReason(e.target.value)}
                      placeholder="Optional reason for withdrawing this request..."
                      className="w-full bg-white dark:bg-slate-800 border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg px-3 py-2 text-xs text-[#1D2D3E] dark:text-white"
                    />
                    <div className="flex justify-end">
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void handleWithdrawRequest()}
                        className="px-3.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>Withdraw Request</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Same-person L1 -> Final block notice */}
            {!isRequesterSelf &&
              isSameAsLevel1 &&
              displayInfo.stage === 'awaiting_final_approval' && (
                <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200 flex items-start gap-2">
                  <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    You performed the initial approval on this request, so another designated approver or Kampala Admin must complete the final sign-off.
                  </span>
                </div>
              )}

            {/* Level 1 Review or Routing Controls */}
            {!isRequesterSelf && (canReviewL1 || canRouteL1) && (
              <div className="border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-3.5 space-y-3">
                <div className="flex items-center gap-2 text-xs font-bold text-[#1D2D3E] dark:text-white">
                  <UserCheck className="w-4 h-4 text-[#0070F2]" />
                  <span>
                    {canRouteL1 ? 'Forward Request for Final Sign-Off' : 'Review & Route Leave Request'}
                  </span>
                </div>

                {/* Final Route Selection */}
                <div className="space-y-2">
                  <label className="block text-[11px] font-semibold text-[#556B82] dark:text-slate-300">
                    Route Destination {canReviewL1 ? '(optional now, or approve then route)' : '*'}
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <label className="flex items-center gap-2 p-2 rounded border border-[#D9DFE6] dark:border-[#2E3742] cursor-pointer text-[11px]">
                      <input
                        type="radio"
                        name="leave_final_route"
                        checked={routeType === 'final_approver'}
                        onChange={() => setRouteType('final_approver')}
                      />
                      <span>Final Approver</span>
                    </label>
                    <label className="flex items-center gap-2 p-2 rounded border border-[#D9DFE6] dark:border-[#2E3742] cursor-pointer text-[11px]">
                      <input
                        type="radio"
                        name="leave_final_route"
                        checked={routeType === 'kampala_admin_partner_proxy'}
                        onChange={() => setRouteType('kampala_admin_partner_proxy')}
                      />
                      <span>Kampala Admin (Partner Proxy)</span>
                    </label>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-[#556B82] dark:text-slate-300 mb-1">
                      Select Recipient
                    </label>
                    <select
                      value={selectedFinalApproverId}
                      onChange={(e) => setSelectedFinalApproverId(e.target.value)}
                      className="w-full bg-white dark:bg-slate-800 border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg px-3 py-2 text-xs text-[#1D2D3E] dark:text-white"
                    >
                      <option value="">Select staff member...</option>
                      {activeRouteOptions.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    {activeRouteOptions.length === 0 && (
                      <p className="text-[11px] text-amber-700 dark:text-amber-300 mt-1">
                        No eligible non-self staff found for this route.
                      </p>
                    )}
                  </div>
                </div>

                {canReviewL1 && (
                  <div>
                    <label className="block text-[11px] font-semibold text-[#556B82] dark:text-slate-300 mb-1">
                      {rejectMode
                        ? 'Comment / Reason for Declining (Required) *'
                        : 'Comment / Reason for Declining (Required if declining)'}
                    </label>
                    <textarea
                      rows={2}
                      value={reviewNote}
                      onChange={(e) => {
                        setReviewNote(e.target.value);
                        if (errorMsg) setErrorMsg(null);
                      }}
                      placeholder={
                        rejectMode
                          ? 'Enter the reason for declining this leave request...'
                          : 'Add an optional approval comment, or enter a reason if declining...'
                      }
                      className={`w-full bg-white dark:bg-slate-800 border rounded-lg px-3 py-2 text-xs text-[#1D2D3E] dark:text-white ${
                        rejectMode && !reviewNote.trim()
                          ? 'border-rose-400 dark:border-rose-700 focus:outline-none focus:ring-2 focus:ring-rose-500/25'
                          : 'border-[#D9DFE6] dark:border-[#2E3742]'
                      }`}
                    />
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                  {canReviewL1 && (
                    <>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void handleReject('level1')}
                        className={`px-3.5 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60 ${
                          rejectMode
                            ? 'bg-rose-600 hover:bg-rose-700 text-white'
                            : 'border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40'
                        }`}
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>{rejectMode ? 'Confirm Decline' : 'Decline'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void handleLevel1Approve()}
                        className="px-4 py-1.5 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>{selectedRouteOption ? 'Approve & Route' : 'Approve'}</span>
                      </button>
                    </>
                  )}
                  {canRouteL1 && (
                    <button
                      type="button"
                      disabled={submitting || !selectedRouteOption}
                      onClick={() => void handleRouteToFinal()}
                      className="px-4 py-1.5 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>Send for Final Decision</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Final Approval Controls */}
            {!isRequesterSelf && !isSameAsLevel1 && canReviewFinal && (
              <div className="border border-[#D9DFE6] dark:border-[#2E3742] rounded-lg p-3.5 space-y-3">
                <div className="flex items-center gap-2 text-xs font-bold text-[#1D2D3E] dark:text-white">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  <span>
                    {displayInfo.meta.actingOnBehalfOfPartner
                      ? 'Final Sign-Off (Acting on Behalf of Partner)'
                      : 'Final Leave Decision'}
                  </span>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-[#556B82] dark:text-slate-300 mb-1">
                    {rejectMode
                      ? 'Comment / Reason for Declining (Required) *'
                      : 'Comment / Reason for Declining (Required if declining)'}
                  </label>
                  <textarea
                    rows={2}
                    value={reviewNote}
                    onChange={(e) => {
                      setReviewNote(e.target.value);
                      if (errorMsg) setErrorMsg(null);
                    }}
                    placeholder={
                      rejectMode
                        ? 'Enter the reason for declining this leave request...'
                        : 'Add an optional approval comment, or enter a reason if declining...'
                    }
                    className={`w-full bg-white dark:bg-slate-800 border rounded-lg px-3 py-2 text-xs text-[#1D2D3E] dark:text-white ${
                      rejectMode && !reviewNote.trim()
                        ? 'border-rose-400 dark:border-rose-700 focus:outline-none focus:ring-2 focus:ring-rose-500/25'
                        : 'border-[#D9DFE6] dark:border-[#2E3742]'
                    }`}
                  />
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleReject('final')}
                    className={`px-3.5 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60 ${
                      rejectMode
                        ? 'bg-rose-600 hover:bg-rose-700 text-white'
                        : 'border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40'
                    }`}
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    <span>{rejectMode ? 'Confirm Decline' : 'Decline'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleFinalApprove()}
                    className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Approve</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
