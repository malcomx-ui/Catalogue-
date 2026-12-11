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
  User,
  UserCheck,
  Paperclip,
  ExternalLink,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import {
  assertCanReviewLeave,
  buildHrisLeaveStatusMessage,
  canActorActOnPendingLeave,
  canActorReviewFinal,
  canActorReviewLevel1,
  canActorRouteLevel1,
  cancelLeaveRequest,
  decideLeaveFinal,
  decideLeaveLevel1,
  extractCleanLeaveReason,
  extractFinalIdentity,
  extractRequesterIdentity,
  fetchLiveLeaveRequests,
  findLeaveRequestById,
  formatLeaveExclusionsClause,
  forwardLeaveRequest,
  getEligibleForwardApprovers,
  getLeaveAssignedApproverName,
  getLeaveDisplayStatus,
  isLeaveLevel1Approver,
  isLeaveRequester,
  isSameLeaveIdentity,
  loadUnifiedStaffDirectorySafe,
  normalizeLeaveRecord,
  resolveLeaveAttachments,
  resolveLeaveDateRange,
  resolveLeaveRequestBalanceImpact,
  resolveLeaveWorkingDays,
  type LeaveFinalRouteType,
} from '../../lib/leaveWorkflow';
import {
  formatLeaveAttachmentSize,
  isAdminFinanceAssistantUser,
  isHrManagerUser,
  isManagingPartnerUser,
  isSuperAdminUser,
} from '../../lib/hrSupabase';
import type { UnifiedStaffMember } from '../../lib/staffDirectory';
import {
  checkLeaveBalanceWarning,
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
  type LeaveReportRequestInput,
  type LeaveTypePolicy,
  type LeaveYearSnapshotRecord,
  type StaffInitialLeaveAllocationRecord,
} from '../../utils/leavePolicy';
import { calculateUgandaLeaveBreakdown } from '../../utils/ugandaHolidays';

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

  const [leaveTypes, setLeaveTypes] = useState<LeaveTypePolicy[]>(() => readCachedLeaveTypes());
  const [snapshots, setSnapshots] = useState<LeaveYearSnapshotRecord[]>(() =>
    readCachedLeaveYearSnapshots()
  );
  const [initialAllocations, setInitialAllocations] = useState<StaffInitialLeaveAllocationRecord[]>(
    () => readCachedInitialLeaveAllocations()
  );
  const [adjustments, setAdjustments] = useState<LeaveBalanceAdjustmentRecord[]>(() =>
    readCachedLeaveBalanceAdjustments()
  );
  const [reviewNote, setReviewNote] = useState<string>('');
  const [rejectMode, setRejectMode] = useState<boolean>(false);
  const [withdrawReason, setWithdrawReason] = useState<string>('');
  const [approvalActionMode, setApprovalActionMode] = useState<'final_approve' | 'forward'>(
    'final_approve'
  );
  const [routeType, setRouteType] = useState<LeaveFinalRouteType>('final_approver');
  const [selectedForwardApproverId, setSelectedForwardApproverId] = useState<string>('');

  useEffect(() => {
    let active = true;
    const hydrate = async () => {
      setLoading(true);
      try {
        const [dir, leavesRes, resolvedLeave, typesRes, snapsRes, allocList, adjList] =
          await Promise.all([
            loadUnifiedStaffDirectorySafe(availableUsers, true),
            fetchLiveLeaveRequests({ forceRefresh: true, pageSize: 200 }),
            findLeaveRequestById(leaveId, initialLeave ? [initialLeave] : undefined),
            loadLeaveTypes({ forceRefresh: true }).catch(() => null),
            loadLeaveYearSnapshots({ forceRefresh: true }).catch(() => null),
            loadInitialLeaveAllocations({ forceRefresh: true }).catch(() =>
              readCachedInitialLeaveAllocations()
            ),
            loadLeaveBalanceAdjustments({ forceRefresh: true }).catch(() =>
              readCachedLeaveBalanceAdjustments()
            ),
          ]);
        if (!active) return;
        setStaffDirectory(dir);
        setAllLeaves(
          Array.isArray(leavesRes.data)
            ? leavesRes.data.map((r) => normalizeLeaveRecord(r, configuredHolidays))
            : []
        );
        if (typesRes?.policies?.length) setLeaveTypes(typesRes.policies);
        if (snapsRes?.snapshots) setSnapshots(snapsRes.snapshots);
        setInitialAllocations(allocList);
        setAdjustments(adjList);
        const targetLeave = resolvedLeave || initialLeave;
        setLeave(targetLeave ? normalizeLeaveRecord(targetLeave, configuredHolidays) : null);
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
  }, [leaveId, initialLeave, availableUsers, configuredHolidays]);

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
      role: (currentUser as any)?.role || matched?.role || null,
      roleId: (currentUser as any)?.roleId || (currentUser as any)?.role_id || matched?.roleId || null,
      roleTitle:
        (currentUser as any)?.roleTitle ||
        (currentUser as any)?.role_title ||
        matched?.roleTitle ||
        matched?.jobTitle ||
        null,
      jobTitle: (currentUser as any)?.jobTitle || matched?.jobTitle || null,
      canApproveLeave: Boolean(
        (currentUser as any)?.canApproveLeave ??
          (currentUser as any)?.can_approve_leave ??
          matched?.canApproveLeave
      ),
      isLevel1Approver: Boolean(
        currentUser?.isLevel1Approver ?? currentUser?.is_level1_approver ?? matched?.isLevel1Approver
      ),
      isLevel2Approver: Boolean(
        currentUser?.isLevel2Approver ?? currentUser?.is_level2_approver ?? matched?.isLevel2Approver
      ),
      isFinalApprover: Boolean(
        currentUser?.isFinalApprover ?? currentUser?.is_final_approver ?? matched?.isFinalApprover
      ),
      isSuperAdmin: Boolean(currentUser?.isSuperAdmin || isSuperAdminUser(currentUser as any)),
      isManagingPartner: isManagingPartnerUser(currentUser as any),
      isHrManager: isHrManagerUser(currentUser as any),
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

  const isRequesterSelf = useMemo(
    () => Boolean(leave && isLeaveRequester(currentActor, leave)),
    [currentActor, leave]
  );

  const isSameAsLevel1 = useMemo(
    () => Boolean(leave && isLeaveLevel1Approver(currentActor, leave)),
    [currentActor, leave]
  );

  const isCurrentAssignedFinal = useMemo(() => {
    if (!displayInfo) return false;
    const assignedFinal = extractFinalIdentity(displayInfo.meta);
    return Boolean(assignedFinal && isSameLeaveIdentity(currentActor, assignedFinal));
  }, [currentActor, displayInfo]);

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

  const canActOnPending = useMemo(
    () => Boolean(leave && canActorActOnPendingLeave(currentActor, leave)),
    [currentActor, leave]
  );

  const eligibleForwardApprovers = useMemo(
    () => getEligibleForwardApprovers(staffDirectory, requesterIdentity, currentActor),
    [staffDirectory, requesterIdentity, currentActor]
  );

  useEffect(() => {
    if (
      selectedForwardApproverId &&
      !eligibleForwardApprovers.some((opt) => opt.id === selectedForwardApproverId)
    ) {
      setSelectedForwardApproverId('');
    }
  }, [eligibleForwardApprovers, selectedForwardApproverId]);

  const resolvedLeaveDates = useMemo(() => {
    if (!leave) return { startDate: '', endDate: '' };
    return resolveLeaveDateRange(leave);
  }, [leave]);

  const dateBreakdown = useMemo(() => {
    if (!leave) return null;
    return calculateUgandaLeaveBreakdown(
      resolvedLeaveDates.startDate,
      resolvedLeaveDates.endDate,
      configuredHolidays
    );
  }, [leave, resolvedLeaveDates.startDate, resolvedLeaveDates.endDate, configuredHolidays]);

  const balanceImpact = useMemo(() => {
    if (!leave) return null;
    return resolveLeaveRequestBalanceImpact({
      leave,
      employees: staffDirectory.map((m) => ({
        id: m.employeeId || m.id || m.userId || m.email,
        user_id: m.userId || null,
        full_name: m.fullName,
        email: m.email || null,
        department: m.department || m.branchName || null,
        job_title: m.jobTitle || m.roleTitle || null,
      })),
      leaveRequests: allLeaves,
      leaveTypes,
      snapshots,
      initialAllocations,
      adjustments,
      configuredHolidays,
    });
  }, [
    leave,
    staffDirectory,
    allLeaves,
    leaveTypes,
    snapshots,
    initialAllocations,
    adjustments,
    configuredHolidays,
  ]);

  const balanceCheck = useMemo(() => {
    if (!leave || !requesterIdentity) return null;
    const otherLeaves: LeaveReportRequestInput[] = allLeaves
      .filter((r) => String(r?.id || '') !== String(leave?.id || ''))
      .map((r) => {
        const range = resolveLeaveDateRange(r);
        return {
          id: String(r?.id || ''),
          employee_id: String(r?.employee_id || r?.employeeId || ''),
          requester_employee_id: r?.requester_employee_id ?? null,
          requester_user_id: r?.requester_user_id ?? null,
          user_id: r?.user_id ?? null,
          leave_type: String(r?.leave_type || r?.leaveType || 'Annual Leave'),
          start_date: range.startDate,
          end_date: range.endDate,
          status: String(r?.status || 'Pending'),
          workflow_stage: r?.workflow_stage ?? null,
          employeeEmail: r?.employeeEmail ?? r?.employee_email ?? r?.requester_email ?? null,
        };
      });
    return checkLeaveBalanceWarning({
      employeeId: requesterIdentity.employeeId || requesterIdentity.id,
      employeeUserId: requesterIdentity.userId,
      employeeEmail: requesterIdentity.email,
      leaveTypeName: leave.leave_type || leave.leaveType || 'Annual Leave',
      startDate: resolvedLeaveDates.startDate,
      endDate: resolvedLeaveDates.endDate,
      leaveRequests: otherLeaves,
      leaveTypes,
      snapshots,
      initialAllocations,
      adjustments,
      configuredHolidays,
    });
  }, [
    leave,
    requesterIdentity,
    resolvedLeaveDates.startDate,
    resolvedLeaveDates.endDate,
    allLeaves,
    leaveTypes,
    snapshots,
    initialAllocations,
    adjustments,
    configuredHolidays,
  ]);

  const activeEatYear = getCurrentEatYear();
  const activeYearBreakdown = balanceCheck?.yearBreakdowns.find((b) => b.year === activeEatYear) ||
    balanceCheck?.yearBreakdowns[0] ||
    null;

  const reviewSummaryParts = useMemo(() => {
    const startIso = resolvedLeaveDates.startDate;
    const endIso = resolvedLeaveDates.endDate;
    const workingDays = leave ? resolveLeaveWorkingDays(leave, configuredHolidays) : 0;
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

    const remainingAfterApproval =
      balanceImpact?.projectedRemainingDays !== null &&
      balanceImpact?.projectedRemainingDays !== undefined
        ? Math.max(0, balanceImpact.projectedRemainingDays)
        : activeYearBreakdown
        ? Math.max(0, activeYearBreakdown.projectedRemaining)
        : null;
    const updatedRemainingWhenApproved =
      balanceImpact?.updatedRemainingDays !== null &&
      balanceImpact?.updatedRemainingDays !== undefined
        ? Math.max(0, balanceImpact.updatedRemainingDays)
        : activeYearBreakdown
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
          forwardedByName:
            displayInfo.statusBucket === 'Pending' ? displayInfo.meta.forwardedByName || null : null,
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

  const selectedForwardOption =
    eligibleForwardApprovers.find((o) => o.id === selectedForwardApproverId) || null;

  // Read-only visual metadata for the eRequisition-style Approval Process timeline
  const approvalTimelineMeta = useMemo(() => {
    const findStaff = (identity?: {
      id?: string | null;
      userId?: string | null;
      employeeId?: string | null;
      email?: string | null;
      name?: string | null;
    } | null) => {
      if (!identity) return null;
      return (
        staffDirectory.find(
          (m) =>
            (identity.userId && m.userId === identity.userId) ||
            (identity.employeeId && m.employeeId === identity.employeeId) ||
            (identity.id && m.id === identity.id) ||
            (identity.email &&
              m.email &&
              m.email.toLowerCase() === identity.email.toLowerCase()) ||
            (identity.name &&
              m.fullName &&
              m.fullName.toLowerCase() === identity.name.toLowerCase())
        ) || null
      );
    };

    const requesterMember = findStaff(requesterIdentity);
    const level1Member = displayInfo
      ? findStaff({
          id: displayInfo.meta.level1ApproverId,
          userId: displayInfo.meta.level1ApproverUserId,
          employeeId: displayInfo.meta.level1ApproverEmployeeId,
          email: displayInfo.meta.level1ApproverEmail,
          name: displayInfo.meta.level1ApproverName,
        })
      : null;
    const finalMember = selectedForwardOption?.member
      ? selectedForwardOption.member
      : displayInfo
      ? findStaff({
          id: displayInfo.meta.finalApproverId,
          userId: displayInfo.meta.finalApproverUserId,
          employeeId: displayInfo.meta.finalApproverEmployeeId,
          email: displayInfo.meta.finalApproverEmail,
          name: displayInfo.meta.finalApproverName,
        })
      : null;
    const ccPartnerMember =
      staffDirectory.find((m) => {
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

    return {
      requesterLocation:
        requesterMember?.branchName || requesterMember?.department || requesterMember?.jobTitle || null,
      level1Role:
        level1Member?.roleTitle || level1Member?.jobTitle || 'Designated Approver',
      finalRole:
        finalMember?.roleTitle || finalMember?.jobTitle || 'Approver',
      ccPartnerName: ccPartnerMember?.fullName || 'Managing Partner (Firm Partner)',
      ccPartnerSubtitle: `${ccPartnerMember?.roleTitle || 'Firm Partner'} in Copy (CC) on leave workflow`,
    };
  }, [staffDirectory, requesterIdentity, displayInfo, selectedForwardOption]);

  const handleForwardToApprover = async () => {
    if (!leave) return;
    if (eligibleForwardApprovers.length === 0) {
      setErrorMsg('No eligible approver is configured yet. Contact HR or an administrator.');
      return;
    }
    if (!selectedForwardOption) {
      setErrorMsg('Please select an eligible approver to forward this leave request to.');
      return;
    }
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      const updatedMeta = await forwardLeaveRequest({
        leave,
        actor: currentActor,
        forwardTo: selectedForwardOption,
        note: reviewNote,
        routeType,
      });
      setLeave((prev) =>
        prev
          ? {
              ...prev,
              status: 'Pending',
              workflow_stage: updatedMeta.workflowStage,
              final_approver_name: updatedMeta.finalApproverName,
              final_approver_email: updatedMeta.finalApproverEmail,
              forwarded_by_name: updatedMeta.forwardedByName,
              forwarded_by_email: updatedMeta.forwardedByEmail,
              forwarded_at: updatedMeta.forwardedAt,
              forwarded_note: updatedMeta.forwardedNote,
              forward_history: updatedMeta.forwardHistory,
              acting_on_behalf_of_partner: updatedMeta.actingOnBehalfOfPartner,
            }
          : prev
      );
      setSuccessMsg(`Forwarded to ${selectedForwardOption.label} for approval.`);
      onDecisionComplete?.();
      setTimeout(onClose, 700);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Could not forward leave request.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReject = async () => {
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
      const useLevel1Reject =
        displayInfo?.stage !== 'awaiting_final_approval' && canReviewL1;
      if (useLevel1Reject) {
        assertCanReviewLeave({ leave, actor: currentActor, stage: 'level1' });
        await decideLeaveLevel1({
          leave,
          actor: currentActor,
          decision: 'Rejected',
          noteOrReason: reviewNote,
        });
      } else {
        assertCanReviewLeave({
          leave,
          actor: currentActor,
          stage: 'final',
          allowDirectFinal: true,
        });
        await decideLeaveFinal({
          leave,
          actor: currentActor,
          decision: 'Rejected',
          noteOrReason: reviewNote,
          configuredHolidays,
          allowDirectFinal: true,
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
      assertCanReviewLeave({
        leave,
        actor: currentActor,
        stage: 'final',
        allowDirectFinal: true,
      });
      const updatedMeta = await decideLeaveFinal({
        leave,
        actor: currentActor,
        decision: 'Approved',
        noteOrReason: reviewNote,
        configuredHolidays,
        allowDirectFinal: true,
      });
      setLeave((prev) =>
        prev
          ? {
              ...prev,
              status: 'Approved',
              workflow_stage: updatedMeta.workflowStage || 'approved',
              final_approver_name: updatedMeta.finalApproverName,
              final_decision: 'Approved',
              final_note: updatedMeta.finalNote,
              final_decided_at: updatedMeta.finalDecidedAt,
              direct_final_approval: updatedMeta.directFinalApproval,
            }
          : prev
      );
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
    if (displayInfo?.statusBucket !== 'Pending') {
      setErrorMsg(
        displayInfo?.statusBucket === 'Approved'
          ? 'Approved leave requests cannot be withdrawn, edited, or deleted. Only pending requests can be withdrawn.'
          : 'Only pending leave requests can be withdrawn.'
      );
      return;
    }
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
                  {extractCleanLeaveReason(leave.reason) || 'None provided'}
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
              {displayInfo.meta.forwardedByName && (
                <p className="text-[11px] text-[#556B82] dark:text-slate-400">
                  <span className="font-semibold">Forwarded:</span> By {displayInfo.meta.forwardedByName}
                  {displayInfo.meta.finalApproverName
                    ? ` to ${displayInfo.meta.finalApproverName}`
                    : ''}
                  {displayInfo.meta.forwardedNote ? ` — "${displayInfo.meta.forwardedNote}"` : ''}
                </p>
              )}
              {displayInfo.meta.level1Note &&
                displayInfo.meta.level1Note !== displayInfo.meta.forwardedNote && (
                  <p className="text-[11px] text-[#556B82] dark:text-slate-400">
                    <span className="font-semibold">Reviewer Comment:</span>{' '}
                    {displayInfo.meta.level1Note}
                  </p>
                )}
              {displayInfo.meta.finalNote &&
                displayInfo.meta.finalNote !== displayInfo.meta.level1Note && (
                  <p className="text-[11px] text-[#556B82] dark:text-slate-400">
                    <span className="font-semibold">Final Decision Note:</span>{' '}
                    {displayInfo.meta.finalNote}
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

            {/* Forwarded-away notice when this user already forwarded the request to another approver */}
            {!isRequesterSelf &&
              !canActOnPending &&
              !isCurrentAssignedFinal &&
              (isSameAsLevel1 ||
                Boolean(
                  displayInfo.meta.forwardedByEmail &&
                    currentActor.email &&
                    displayInfo.meta.forwardedByEmail.toLowerCase() ===
                      currentActor.email.toLowerCase()
                )) &&
              displayInfo.stage === 'awaiting_final_approval' && (
                <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200 flex items-start gap-2">
                  <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    You forwarded this request to{' '}
                    <strong>{displayInfo.meta.finalApproverName || 'another approver'}</strong> for
                    approval. It is currently awaiting their decision.
                  </span>
                </div>
              )}

            {/* Approval Process (Matches MK eRequisition Approval Process layout) */}
            <section className="space-y-3 pt-3 border-t border-[#E5E8EC] dark:border-[#2E3742]">
              <h3 className="text-xs font-bold text-[#1D2D3E] dark:text-[#EAECEE] uppercase tracking-wider">
                Approval Process
              </h3>

              {/* Vertical Workflow Timeline */}
              {(() => {
                const l1Name = displayInfo.meta.level1ApproverName || null;
                const l1Decision = displayInfo.meta.level1Decision || null;
                const finalName =
                  (approvalActionMode === 'forward' ? selectedForwardOption?.label : null) ||
                  displayInfo.meta.finalApproverName ||
                  null;
                const finalDecision = displayInfo.meta.finalDecision || null;
                const forwardHistory = Array.isArray(displayInfo.meta.forwardHistory)
                  ? displayInfo.meta.forwardHistory
                  : [];
                const showFinalRow = Boolean(
                  finalName ||
                    displayInfo.stage === 'level1_approved' ||
                    displayInfo.stage === 'awaiting_final_approval' ||
                    (canActOnPending && approvalActionMode === 'forward')
                );
                const isProxyRoute = Boolean(
                  displayInfo.meta.actingOnBehalfOfPartner ||
                    (approvalActionMode === 'forward' &&
                      selectedForwardOption &&
                      routeType === 'kampala_admin_partner_proxy')
                );

                return (
                  <ol className="relative border-l-2 border-[#D0D7DE] dark:border-[#394553] ml-2.5 pl-4 space-y-3">
                    {/* Node 1: Requester / Submitter */}
                    <li className="relative">
                      <span className="absolute -left-[23px] top-0.5 w-4 h-4 rounded-full bg-[#3370FF] text-white flex items-center justify-center">
                        <User className="w-2.5 h-2.5" />
                      </span>
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div>
                          <div className="font-semibold text-[#1D2D3E] dark:text-white">
                            {reviewSummaryParts.employeeName}
                          </div>
                          <div className="text-[11px] text-[#556B82] dark:text-[#8A9DB2]">
                            Requester
                            {approvalTimelineMeta.requesterLocation
                              ? ` · ${approvalTimelineMeta.requesterLocation}`
                              : ''}
                          </div>
                        </div>
                        <span className="text-[11px] font-semibold text-[#188918] dark:text-emerald-400 shrink-0">
                          Submit
                        </span>
                      </div>
                    </li>

                    {/* Node 2: Initial / Assigned Approver */}
                    {(l1Name || displayInfo.stage === 'pending_level1') && (
                      <li className="relative">
                        <span
                          className={`absolute -left-[23px] top-0.5 w-4 h-4 rounded-full text-white flex items-center justify-center ${
                            l1Decision === 'Approved'
                              ? 'bg-[#188918]'
                              : l1Decision === 'Rejected'
                              ? 'bg-[#AA0808]'
                              : 'bg-[#F59E0B]'
                          }`}
                        >
                          {l1Decision === 'Approved' ? (
                            <CheckCircle2 className="w-2.5 h-2.5" />
                          ) : l1Decision === 'Rejected' ? (
                            <XCircle className="w-2.5 h-2.5" />
                          ) : (
                            <UserCheck className="w-2.5 h-2.5" />
                          )}
                        </span>
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <div>
                            <div className="font-semibold text-[#1D2D3E] dark:text-white">
                              {l1Name || 'Assigned Approver'}
                            </div>
                            <div className="text-[11px] text-[#556B82] dark:text-[#8A9DB2]">
                              Initial Review · {approvalTimelineMeta.level1Role}
                            </div>
                          </div>
                          <span
                            className={`text-[11px] font-semibold shrink-0 ${
                              l1Decision === 'Approved'
                                ? 'text-[#188918] dark:text-emerald-400'
                                : l1Decision === 'Rejected'
                                ? 'text-[#AA0808] dark:text-rose-400'
                                : 'text-[#C35500] dark:text-amber-300'
                            }`}
                          >
                            {displayInfo.meta.directFinalApproval && displayInfo.stage === 'approved'
                              ? 'Final Approved'
                              : l1Decision === 'Approved'
                              ? displayInfo.meta.forwardedByName
                                ? 'Forwarded'
                                : 'Reviewed'
                              : l1Decision === 'Rejected'
                              ? 'Declined'
                              : 'Assigned Approver'}
                          </span>
                        </div>
                      </li>
                    )}

                    {/* Forwarding History Trail Nodes */}
                    {forwardHistory.map((hop, idx) => (
                      <li key={`fwd-${idx}-${hop.at}`} className="relative">
                        <span className="absolute -left-[23px] top-0.5 w-4 h-4 rounded-full bg-[#0070F2] text-white flex items-center justify-center">
                          <Send className="w-2.5 h-2.5" />
                        </span>
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <div className="font-semibold text-[#1D2D3E] dark:text-white">
                              {hop.fromName} → {hop.toName}
                            </div>
                            {hop.note && (
                              <div className="text-[11px] text-[#556B82] dark:text-[#8A9DB2] truncate">
                                Note: {hop.note}
                              </div>
                            )}
                          </div>
                          <span className="text-[11px] font-semibold text-[#0070F2] dark:text-[#4DB1FF] shrink-0">
                            Forwarded
                          </span>
                        </div>
                      </li>
                    ))}

                    {/* Node 3: Current / Final Approver */}
                    {showFinalRow && !displayInfo.meta.directFinalApproval && (
                      <li className="relative">
                        <span
                          className={`absolute -left-[23px] top-0.5 w-4 h-4 rounded-full text-white flex items-center justify-center ${
                            finalDecision === 'Approved' || displayInfo.stage === 'approved'
                              ? 'bg-[#188918]'
                              : finalDecision === 'Rejected'
                              ? 'bg-[#AA0808]'
                              : 'bg-[#F59E0B]'
                          }`}
                        >
                          {finalDecision === 'Approved' || displayInfo.stage === 'approved' ? (
                            <CheckCircle2 className="w-2.5 h-2.5" />
                          ) : finalDecision === 'Rejected' ? (
                            <XCircle className="w-2.5 h-2.5" />
                          ) : (
                            <UserCheck className="w-2.5 h-2.5" />
                          )}
                        </span>
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <div>
                            <div className="font-semibold text-[#1D2D3E] dark:text-white">
                              {finalName || 'Select Approver to Forward To'}
                            </div>
                            <div className="text-[11px] text-[#556B82] dark:text-[#8A9DB2]">
                              {isProxyRoute
                                ? 'Acting on Behalf of Partner'
                                : approvalTimelineMeta.finalRole}
                            </div>
                          </div>
                          <span
                            className={`text-[11px] font-semibold shrink-0 ${
                              finalDecision === 'Approved' || displayInfo.stage === 'approved'
                                ? 'text-[#188918] dark:text-emerald-400'
                                : finalDecision === 'Rejected'
                                ? 'text-[#AA0808] dark:text-rose-400'
                                : 'text-[#C35500] dark:text-amber-300'
                            }`}
                          >
                            {finalDecision === 'Approved' || displayInfo.stage === 'approved'
                              ? 'Approved'
                              : finalDecision === 'Rejected'
                              ? 'Declined'
                              : 'Assigned Approver'}
                          </span>
                        </div>
                      </li>
                    )}

                    {/* Node 4: Firm Partner Kept in Copy (CC) */}
                    <li className="relative">
                      <span className="absolute -left-[23px] top-0.5 w-4 h-4 rounded-full bg-[#0F766E] text-white flex items-center justify-center text-[9px] font-bold">
                        CC
                      </span>
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div>
                          <div className="font-semibold text-[#1D2D3E] dark:text-white">
                            {approvalTimelineMeta.ccPartnerName}
                          </div>
                          <div className="text-[11px] text-[#556B82] dark:text-[#8A9DB2]">
                            {approvalTimelineMeta.ccPartnerSubtitle}
                          </div>
                        </div>
                        <span className="text-[11px] font-semibold text-[#0F766E] dark:text-teal-400 shrink-0">
                          In Copy (CC)
                        </span>
                      </div>
                    </li>
                  </ol>
                );
              })()}

              {/* Unified Pending Approval Decision Controls: Final Approval vs. Forward to Approver */}
              {!isRequesterSelf &&
                displayInfo.statusBucket === 'Pending' &&
                (canActOnPending || canReviewL1 || canRouteL1 || canReviewFinal) && (
                  <div className="space-y-3 pt-2 border-t border-[#E5E8EC] dark:border-[#2E3742]">
                    <div className="space-y-1.5">
                      <span className="block text-[11px] font-semibold text-[#1D2D3E] dark:text-[#EAECEE]">
                        Choose Approval Action
                      </span>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <label
                          className={`flex items-start gap-2 p-2.5 rounded-lg border cursor-pointer transition ${
                            approvalActionMode === 'final_approve'
                              ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/30 dark:border-emerald-700'
                              : 'border-[#D0D7DE] dark:border-[#394553] bg-white dark:bg-[#171C22]'
                          }`}
                        >
                          <input
                            type="radio"
                            name="leave_approval_action_mode"
                            className="mt-0.5"
                            checked={approvalActionMode === 'final_approve'}
                            onChange={() => {
                              setApprovalActionMode('final_approve');
                              setErrorMsg(null);
                            }}
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-[#1D2D3E] dark:text-white">
                              Final Approval
                            </div>
                            <div className="text-[11px] text-[#556B82] dark:text-[#8A9DB2]">
                              Immediately approve and finalize this leave request.
                            </div>
                          </div>
                        </label>

                        <label
                          className={`flex items-start gap-2 p-2.5 rounded-lg border cursor-pointer transition ${
                            approvalActionMode === 'forward'
                              ? 'border-[#0070F2] bg-blue-50/70 dark:bg-blue-950/30 dark:border-blue-700'
                              : 'border-[#D0D7DE] dark:border-[#394553] bg-white dark:bg-[#171C22]'
                          }`}
                        >
                          <input
                            type="radio"
                            name="leave_approval_action_mode"
                            className="mt-0.5"
                            checked={approvalActionMode === 'forward'}
                            onChange={() => {
                              setApprovalActionMode('forward');
                              setErrorMsg(null);
                            }}
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-[#1D2D3E] dark:text-white">
                              Forward to Approver
                            </div>
                            <div className="text-[11px] text-[#556B82] dark:text-[#8A9DB2]">
                              Route to another staff member/approver for approval.
                            </div>
                          </div>
                        </label>
                      </div>
                    </div>

                    {approvalActionMode === 'forward' && (
                      <div className="space-y-2.5 p-3 rounded-lg bg-[#F5F6F7] dark:bg-[#242C35] border border-[#D9DFE6] dark:border-[#2E3742]">
                        <div>
                          <label
                            htmlFor="leave-review-forward-approver"
                            className="block text-xs font-semibold text-[#1D2D3E] dark:text-[#EAECEE] mb-1"
                          >
                            <span className="text-[#AA0808] mr-0.5">*</span>
                            Forward to Staff Member / Approver
                          </label>
                          <select
                            id="leave-review-forward-approver"
                            disabled={eligibleForwardApprovers.length === 0}
                            value={selectedForwardApproverId}
                            onChange={(e) => {
                              setSelectedForwardApproverId(e.target.value);
                              if (errorMsg) setErrorMsg(null);
                            }}
                            className="w-full px-3 py-2 rounded-md border border-[#D0D7DE] dark:border-[#394553] bg-white dark:bg-[#171C22] text-sm text-[#1D2D3E] dark:text-[#EAECEE] focus:outline-none focus:ring-2 focus:ring-[#3370FF]/25 focus:border-[#3370FF] disabled:opacity-60 disabled:cursor-not-allowed transition"
                          >
                            <option value="">Select eligible approver...</option>
                            {eligibleForwardApprovers.map((opt) => {
                              const roleHint =
                                opt.member.roleTitle || opt.member.jobTitle || opt.member.branchName || '';
                              return (
                                <option key={opt.id} value={opt.id}>
                                  {roleHint ? `${opt.label} — ${roleHint}` : opt.label}
                                </option>
                              );
                            })}
                          </select>
                          {eligibleForwardApprovers.length === 0 && (
                            <p className="text-[11px] text-amber-700 dark:text-amber-300 mt-1">
                              No eligible approver is configured yet. Contact HR or an administrator.
                            </p>
                          )}
                        </div>

                        <label className="inline-flex items-center gap-2 text-[11px] font-medium text-[#556B82] dark:text-[#8A9DB2] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={routeType === 'kampala_admin_partner_proxy'}
                            onChange={(e) =>
                              setRouteType(
                                e.target.checked ? 'kampala_admin_partner_proxy' : 'final_approver'
                              )
                            }
                          />
                          <span>Mark as Kampala Admin acting on behalf of Partner (Partner Proxy)</span>
                        </label>
                      </div>
                    )}

                    <div>
                      <label className="block text-[11px] font-semibold text-[#556B82] dark:text-slate-300 mb-1">
                        {rejectMode
                          ? 'Comment / Reason for Declining (Required) *'
                          : approvalActionMode === 'forward'
                          ? 'Forwarding Note (Optional) / Decline Reason (Required if declining)'
                          : 'Approval Note (Optional) / Decline Reason (Required if declining)'}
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
                            : approvalActionMode === 'forward'
                            ? 'Add an optional note for the next approver...'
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
                        onClick={() => void handleReject()}
                        className={`px-3.5 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60 ${
                          rejectMode
                            ? 'bg-rose-600 hover:bg-rose-700 text-white'
                            : 'border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40'
                        }`}
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>{rejectMode ? 'Confirm Decline' : 'Decline'}</span>
                      </button>

                      {approvalActionMode === 'forward' ? (
                        <button
                          type="button"
                          disabled={
                            submitting ||
                            eligibleForwardApprovers.length === 0 ||
                            !selectedForwardOption
                          }
                          onClick={() => void handleForwardToApprover()}
                          className="px-4 py-1.5 rounded-lg bg-[#0070F2] hover:bg-[#0057D2] text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>Forward for Approval</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => void handleFinalApprove()}
                          className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Final Approval</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}
            </section>
          </div>
        )}
      </div>
    </div>
  );
};
