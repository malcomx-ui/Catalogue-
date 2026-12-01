import {
  pb,
  isValidPocketBaseId,
  safePbCreate,
  safePbGetFullList,
  safePbUpdate,
  invalidatePbCache,
} from './pocketbase';
import {
  loadUnifiedDirectory,
  type UnifiedStaffMember,
} from './staffDirectory';
import { personNameMatchesStrict } from '../utils/staffCaseMatching';
import { getCurrentEatIsoDate } from '../utils/leavePolicy';
import {
  calculateUgandaWorkingDays,
  getNextWorkingReturnDate,
  type PublicHolidayConfig,
} from '../utils/ugandaHolidays';

export type LeaveWorkflowStage =
  | 'pending_level1'
  | 'level1_approved'
  | 'awaiting_final_approval'
  | 'approved'
  | 'rejected'
  | 'cancelled';

export type LeaveFinalRouteType = 'final_approver' | 'kampala_admin_partner_proxy';

export interface LeaveActorIdentity {
  id?: string | null;
  userId?: string | null;
  employeeId?: string | null;
  email?: string | null;
  name?: string | null;
  isAdminFinanceAssistant?: boolean;
}

export interface LeaveWorkflowMetadata {
  leaveId: string;
  workflowStage: LeaveWorkflowStage;
  requesterUserId?: string | null;
  requesterEmployeeId?: string | null;
  requesterEmail?: string | null;
  requesterName?: string | null;
  level1ApproverId?: string | null;
  level1ApproverUserId?: string | null;
  level1ApproverEmployeeId?: string | null;
  level1ApproverEmail?: string | null;
  level1ApproverName?: string | null;
  level1Decision?: 'Approved' | 'Rejected' | null;
  level1Note?: string | null;
  level1DecidedAt?: string | null;
  finalRouteType?: LeaveFinalRouteType | null;
  finalApproverId?: string | null;
  finalApproverUserId?: string | null;
  finalApproverEmployeeId?: string | null;
  finalApproverEmail?: string | null;
  finalApproverName?: string | null;
  actingOnBehalfOfPartner?: boolean;
  finalDecision?: 'Approved' | 'Rejected' | null;
  finalNote?: string | null;
  finalDecidedAt?: string | null;
  rejectionReason?: string | null;
  rejectedBy?: string | null;
  rejectedStage?: 'level1' | 'final' | null;
  cancellationReason?: string | null;
  cancelledBy?: string | null;
  cancelledAt?: string | null;
  requestedWorkingDays?: number | null;
  countedWorkingDays?: number | null;
  attachmentName?: string | null;
  attachmentSize?: number | null;
  attachmentType?: string | null;
  attachmentUrl?: string | null;
  attachmentStoredInPocketBase?: boolean;
  attachments?: ResolvedLeaveAttachment[] | null;
  updatedAt?: string;
}

export interface ResolvedLeaveAttachment {
  name: string;
  size?: number | null;
  type?: string | null;
  url?: string | null;
  storedInPocketBase: boolean;
}

export type LeaveNotificationType =
  | 'level1_review_requested'
  | 'level1_approved'
  | 'final_review_requested'
  | 'final_approved'
  | 'leave_rejected'
  | 'leave_cancelled'
  | 'staff_on_leave_started';

export interface LeaveNotificationItem {
  id: string;
  type: LeaveNotificationType;
  leaveRequestId: string;
  employeeId?: string | null;
  employeeName: string;
  leaveType: string;
  startDate: string;
  endDate: string;
  workingDays?: number;
  title: string;
  subtitle: string;
  body: string;
  badgeLabel: string;
  badgeTone: 'gold' | 'navy' | 'success' | 'danger' | 'warning';
  audience: 'targeted' | 'all_staff';
  recipientUserIds?: string[];
  recipientEmployeeIds?: string[];
  recipientEmails?: string[];
  recipientNames?: string[];
  actorName?: string;
  createdAt: string;
  createdAtMs: number;
  readByKeys: string[];
  dedupeKey?: string;
}

export interface CleanApproverOption {
  /** Primary identifier (UnifiedStaffMember.id) */
  id: string;
  userId?: string | null;
  employeeId?: string | null;
  email?: string | null;
  /** Strictly clean staff name — never contains stage words */
  label: string;
  member: UnifiedStaffMember;
}

export const LEAVE_WORKFLOW_META_STORAGE_KEY = 'mk_leave_workflow_meta_v1';
export const LEAVE_NOTIFICATIONS_STORAGE_KEY = 'mk_leave_notifications_v1';
export const LEAVE_WORKFLOW_UPDATED_EVENT = 'mk_leave_workflow_updated';
export const LEAVE_STATUS_CHANGED_EVENT = 'mk_leave_status_changed';

const LOCAL_LEAVES_STORAGE_KEYS = [
  'mk_staff_leave_requests_v1',
  'mk_clio_quick_leave_requests_v1',
];

function cleanToken(v?: string | null): string {
  return String(v || '').trim().toLowerCase();
}

export function emitLeaveWorkflowUpdated(detail?: Record<string, any>): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(LEAVE_WORKFLOW_UPDATED_EVENT, { detail }));
    window.dispatchEvent(new CustomEvent(LEAVE_STATUS_CHANGED_EVENT, { detail }));
  } catch {
    // ignore event dispatch errors
  }
}

export function readLeaveWorkflowMetaMap(): Record<string, LeaveWorkflowMetadata> {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(LEAVE_WORKFLOW_META_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeLeaveWorkflowMetaMap(map: Record<string, LeaveWorkflowMetadata>): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(LEAVE_WORKFLOW_META_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore quota errors
  }
}

export function saveLeaveWorkflowMeta(
  leaveId: string,
  patch: Partial<LeaveWorkflowMetadata>
): LeaveWorkflowMetadata {
  const key = String(leaveId || '').trim();
  const map = readLeaveWorkflowMetaMap();
  const existing = map[key] || { leaveId: key, workflowStage: 'pending_level1' as LeaveWorkflowStage };
  const merged: LeaveWorkflowMetadata = {
    ...existing,
    ...patch,
    leaveId: key,
    updatedAt: new Date().toISOString(),
  };
  if (key) {
    map[key] = merged;
    writeLeaveWorkflowMetaMap(map);
  }
  return merged;
}

export function inferStageFromRow(
  row?: Record<string, any> | null,
  meta?: LeaveWorkflowMetadata | null
): LeaveWorkflowStage {
  const rowStage = cleanToken(row?.workflow_stage || row?.workflowStage);
  const metaStage = cleanToken(meta?.workflowStage);
  const rawStatus = cleanToken(row?.status);

  // 1. Explicit Canceled / Withdrawn always releases lock & balance
  if (
    rowStage === 'cancelled' ||
    rowStage === 'canceled' ||
    rowStage === 'withdrawn' ||
    rawStatus === 'cancelled' ||
    rawStatus === 'canceled' ||
    rawStatus === 'withdrawn'
  ) {
    return 'cancelled';
  }
  // Honor locally persisted cancellation even if PocketBase status enum fell back to Rejected/Pending
  if (
    (metaStage === 'cancelled' || metaStage === 'canceled' || metaStage === 'withdrawn') &&
    rawStatus !== 'approved' &&
    rawStatus !== 'active' &&
    rawStatus !== 'on leave'
  ) {
    return 'cancelled';
  }

  // 2. Explicit terminal PocketBase row statuses take precedence over stale local pending cache
  if (
    rowStage === 'approved' ||
    ((rawStatus === 'approved' || rawStatus === 'active' || rawStatus === 'on leave') &&
      rowStage !== 'level1_approved' &&
      rowStage !== 'awaiting_final_approval')
  ) {
    return 'approved';
  }
  if (
    rowStage === 'rejected' ||
    rowStage === 'declined' ||
    rawStatus === 'rejected' ||
    rawStatus === 'declined' ||
    rawStatus === 'denied'
  ) {
    return 'rejected';
  }

  // 3. Explicit multi-stage workflow states from row or metadata
  const stageCandidate = rowStage || metaStage;
  if (
    stageCandidate === 'pending_level1' ||
    stageCandidate === 'level1_approved' ||
    stageCandidate === 'awaiting_final_approval' ||
    stageCandidate === 'approved' ||
    stageCandidate === 'rejected' ||
    stageCandidate === 'cancelled'
  ) {
    return stageCandidate as LeaveWorkflowStage;
  }

  if (rawStatus === 'level 1 approved' || rawStatus === 'level1_approved') return 'level1_approved';
  if (rawStatus === 'awaiting final approval' || rawStatus === 'awaiting_final_approval') {
    return 'awaiting_final_approval';
  }
  return 'pending_level1';
}

export function getLeaveWorkflowMeta(
  leaveId: string,
  row?: Record<string, any> | null
): LeaveWorkflowMetadata {
  const key = String(leaveId || '').trim();
  const stored = key ? readLeaveWorkflowMetaMap()[key] : undefined;
  const stage = inferStageFromRow(row, stored);

  return {
    leaveId: key,
    workflowStage: stage,
    requesterUserId: stored?.requesterUserId ?? row?.requester_user_id ?? row?.user_id ?? null,
    requesterEmployeeId: stored?.requesterEmployeeId ?? row?.requester_employee_id ?? row?.employee_id ?? row?.employeeId ?? null,
    requesterEmail: stored?.requesterEmail ?? row?.requester_email ?? row?.employeeEmail ?? row?.employee_email ?? null,
    requesterName: stored?.requesterName ?? row?.requester_name ?? row?.employeeName ?? row?.employee_name ?? null,
    level1ApproverId: stored?.level1ApproverId ?? row?.level1_approver_id ?? null,
    level1ApproverUserId: stored?.level1ApproverUserId ?? row?.level1_approver_user_id ?? null,
    level1ApproverEmployeeId: stored?.level1ApproverEmployeeId ?? row?.level1_approver_employee_id ?? null,
    level1ApproverEmail: stored?.level1ApproverEmail ?? row?.level1_approver_email ?? null,
    level1ApproverName: stored?.level1ApproverName ?? row?.level1_approver_name ?? null,
    level1Decision: stored?.level1Decision ?? row?.level1_decision ?? null,
    level1Note: stored?.level1Note ?? row?.level1_note ?? null,
    level1DecidedAt: stored?.level1DecidedAt ?? row?.level1_decided_at ?? null,
    finalRouteType: stored?.finalRouteType ?? row?.final_route_type ?? null,
    finalApproverId: stored?.finalApproverId ?? row?.final_approver_id ?? null,
    finalApproverUserId: stored?.finalApproverUserId ?? row?.final_approver_user_id ?? null,
    finalApproverEmployeeId: stored?.finalApproverEmployeeId ?? row?.final_approver_employee_id ?? null,
    finalApproverEmail: stored?.finalApproverEmail ?? row?.final_approver_email ?? null,
    finalApproverName: stored?.finalApproverName ?? row?.final_approver_name ?? null,
    actingOnBehalfOfPartner: Boolean(
      stored?.actingOnBehalfOfPartner ?? row?.acting_on_behalf_of_partner
    ),
    finalDecision: stored?.finalDecision ?? row?.final_decision ?? null,
    finalNote: stored?.finalNote ?? row?.final_note ?? null,
    finalDecidedAt: stored?.finalDecidedAt ?? row?.final_decided_at ?? null,
    rejectionReason: stored?.rejectionReason ?? row?.rejection_reason ?? null,
    rejectedBy: stored?.rejectedBy ?? row?.rejected_by ?? null,
    rejectedStage: stored?.rejectedStage ?? row?.rejected_stage ?? null,
    cancellationReason: stored?.cancellationReason ?? row?.cancellation_reason ?? row?.cancellationReason ?? null,
    cancelledBy: stored?.cancelledBy ?? row?.cancelled_by ?? row?.cancelledBy ?? null,
    cancelledAt: stored?.cancelledAt ?? row?.cancelled_at ?? row?.cancelledAt ?? null,
    requestedWorkingDays: stored?.requestedWorkingDays ?? row?.requested_working_days ?? null,
    countedWorkingDays: stored?.countedWorkingDays ?? row?.counted_working_days ?? row?.days ?? null,
    attachmentName:
      stored?.attachmentName ??
      row?.attachment_name ??
      row?.attachmentName ??
      (Array.isArray(row?.supporting_document)
        ? row?.supporting_document[0]
        : row?.supporting_document) ??
      (Array.isArray(row?.attachment) ? row?.attachment[0] : row?.attachment) ??
      null,
    attachmentSize: stored?.attachmentSize ?? row?.attachment_size ?? row?.attachmentSize ?? null,
    attachmentType: stored?.attachmentType ?? row?.attachment_type ?? row?.attachmentType ?? null,
    attachmentUrl: stored?.attachmentUrl ?? row?.attachment_url ?? row?.attachmentUrl ?? null,
    attachmentStoredInPocketBase: Boolean(
      stored?.attachmentStoredInPocketBase ??
        (row?.supporting_document || row?.attachment)
    ),
    attachments: stored?.attachments ?? row?.attachments ?? null,
    updatedAt: stored?.updatedAt ?? row?.updated ?? row?.created,
  };
}

function resolvePbAttachmentUrl(leave: Record<string, any>, filename: string): string | null {
  if (!leave?.id || !filename || !isValidPocketBaseId(String(leave.id))) return null;
  const targetRec = { ...leave, collectionName: leave.collectionName || 'leave_requests' };
  try {
    const filesApi = pb.files as any;
    if (typeof filesApi?.getURL === 'function') {
      return filesApi.getURL(targetRec, filename) || null;
    }
    if (typeof filesApi?.getUrl === 'function') {
      return filesApi.getUrl(targetRec, filename) || null;
    }
  } catch {
    // ignore URL resolution failure
  }
  return null;
}

export function resolveLeaveAttachments(
  leave?: Record<string, any> | null,
  meta?: LeaveWorkflowMetadata | null
): ResolvedLeaveAttachment[] {
  if (!leave && !meta) return [];
  const resolvedMeta = meta || (leave?.id ? getLeaveWorkflowMeta(String(leave.id), leave) : null);

  const rawPbFile = leave?.supporting_document ?? leave?.attachment;
  const pbFileNames: string[] = Array.isArray(rawPbFile)
    ? rawPbFile.map((f) => String(f || '').trim()).filter(Boolean)
    : rawPbFile
    ? [String(rawPbFile).trim()].filter(Boolean)
    : [];

  const metaAttachments: any[] = Array.isArray(resolvedMeta?.attachments)
    ? resolvedMeta.attachments
    : Array.isArray(leave?.attachments)
    ? leave.attachments
    : [];

  if (pbFileNames.length > 0 && leave) {
    return pbFileNames.slice(0, 5).map((pbName, idx) => {
      const pbUrl = resolvePbAttachmentUrl(leave, pbName);
      const matchedMeta = metaAttachments[idx];
      return {
        name: String(matchedMeta?.name || pbName || `Staff Leave Report ${idx + 1}`).trim(),
        size: typeof matchedMeta?.size === 'number' ? matchedMeta.size : null,
        type: matchedMeta?.type || null,
        url: pbUrl || matchedMeta?.url || matchedMeta?.dataUrl || null,
        storedInPocketBase: Boolean(pbUrl || matchedMeta?.storedInPocketBase),
      };
    });
  }

  if (metaAttachments.length > 0) {
    return metaAttachments
      .slice(0, 5)
      .map((item, idx) => ({
        name: String(item?.name || `Staff Leave Report ${idx + 1}`).trim(),
        size: typeof item?.size === 'number' ? item.size : null,
        type: item?.type || null,
        url: String(item?.url || item?.dataUrl || '').trim() || null,
        storedInPocketBase: Boolean(item?.storedInPocketBase),
      }))
      .filter((item) => Boolean(item.name || item.url));
  }

  const singleName = String(
    resolvedMeta?.attachmentName ||
      leave?.attachment_name ||
      leave?.attachmentName ||
      ''
  ).trim();
  const singleUrl =
    String(
      leave?.attachment_url ||
        leave?.attachmentUrl ||
        resolvedMeta?.attachmentUrl ||
        ''
    ).trim() || null;

  if (!singleName && !singleUrl) return [];

  return [
    {
      name: singleName || 'Staff Leave Report',
      size:
        resolvedMeta?.attachmentSize ??
        (typeof leave?.attachment_size === 'number' ? leave.attachment_size : null),
      type: resolvedMeta?.attachmentType ?? leave?.attachment_type ?? null,
      url: singleUrl,
      storedInPocketBase: Boolean(resolvedMeta?.attachmentStoredInPocketBase),
    },
  ];
}

export function resolveLeaveAttachment(
  leave?: Record<string, any> | null,
  meta?: LeaveWorkflowMetadata | null
): ResolvedLeaveAttachment | null {
  const list = resolveLeaveAttachments(leave, meta);
  return list[0] || null;
}

export function isCancelledLeaveStatus(
  status?: string | null,
  workflowStage?: string | null,
  leaveId?: string | null
): boolean {
  const stored = leaveId ? readLeaveWorkflowMetaMap()[String(leaveId).trim()] : undefined;
  const stage = cleanToken(workflowStage || stored?.workflowStage);
  const s = cleanToken(status);
  if (
    stage === 'cancelled' ||
    stage === 'canceled' ||
    stage === 'withdrawn' ||
    s === 'cancelled' ||
    s === 'canceled' ||
    s === 'withdrawn'
  ) {
    return true;
  }
  return false;
}

export function isApprovedLeaveStatus(
  status?: string | null,
  workflowStage?: string | null,
  leaveId?: string | null
): boolean {
  if (isCancelledLeaveStatus(status, workflowStage, leaveId)) return false;
  const stored = leaveId ? readLeaveWorkflowMetaMap()[String(leaveId).trim()] : undefined;
  const s = cleanToken(status);
  const rowStage = cleanToken(workflowStage);
  if (rowStage === 'approved') return true;
  if (
    (s === 'approved' || s === 'active' || s === 'on leave') &&
    rowStage !== 'level1_approved' &&
    rowStage !== 'awaiting_final_approval'
  ) {
    return true;
  }
  const stage = cleanToken(workflowStage || stored?.workflowStage);
  if (stage === 'approved') return true;
  if (
    stage === 'pending_level1' ||
    stage === 'level1_approved' ||
    stage === 'awaiting_final_approval' ||
    stage === 'rejected' ||
    stage === 'cancelled'
  ) {
    return false;
  }
  return false;
}

export function isRejectedLeaveStatus(
  status?: string | null,
  workflowStage?: string | null,
  leaveId?: string | null
): boolean {
  if (isCancelledLeaveStatus(status, workflowStage, leaveId)) return false;
  const stored = leaveId ? readLeaveWorkflowMetaMap()[String(leaveId).trim()] : undefined;
  const stage = cleanToken(workflowStage || stored?.workflowStage);
  const s = cleanToken(status);
  if (stage === 'rejected' || stage === 'declined') return true;
  return s === 'rejected' || s === 'declined' || s === 'denied';
}

export function isPendingLeaveStatus(
  status?: string | null,
  workflowStage?: string | null,
  leaveId?: string | null
): boolean {
  if (isCancelledLeaveStatus(status, workflowStage, leaveId)) return false;
  if (isApprovedLeaveStatus(status, workflowStage, leaveId)) return false;
  if (isRejectedLeaveStatus(status, workflowStage, leaveId)) return false;
  return true;
}

export function formatLeaveExclusionsClause(
  weekendDays?: number,
  excludedHolidays?: Array<{ name: string }>
): string {
  const excludedItems: string[] = [];
  if (typeof weekendDays === 'number' && weekendDays > 0) {
    excludedItems.push(`${weekendDays} weekend day${weekendDays === 1 ? '' : 's'}`);
  }
  if (Array.isArray(excludedHolidays) && excludedHolidays.length > 0) {
    const uniqueNames = Array.from(
      new Set(excludedHolidays.map((h) => String(h?.name || '').trim()).filter(Boolean))
    );
    excludedItems.push(...uniqueNames);
  }
  if (excludedItems.length === 0) return '';
  if (excludedItems.length === 1) return `(excludes ${excludedItems[0]})`;
  if (excludedItems.length === 2) return `(excludes ${excludedItems[0]} and ${excludedItems[1]})`;
  return `(excludes ${excludedItems.slice(0, -1).join(', ')}, and ${
    excludedItems[excludedItems.length - 1]
  })`;
}

export function getLeaveAssignedApproverName(
  meta: LeaveWorkflowMetadata,
  fallbackApproverName?: string | null
): string | null {
  const stage = meta.workflowStage;
  const candidate =
    stage === 'approved' || stage === 'awaiting_final_approval'
      ? meta.finalApproverName || meta.level1ApproverName || fallbackApproverName
      : stage === 'rejected'
      ? meta.rejectedBy || meta.finalApproverName || meta.level1ApproverName || fallbackApproverName
      : meta.level1ApproverName || meta.finalApproverName || fallbackApproverName;
  const cleaned = String(candidate || '').trim();
  return cleaned || null;
}

export interface BuildHrisLeaveStatusMessageParams {
  statusBucket: 'Approved' | 'Rejected' | 'Cancelled' | 'Pending';
  approverName?: string | null;
  projectedRemainingDays?: number | null;
  updatedRemainingDays?: number | null;
  declineReason?: string | null;
  cancellationReason?: string | null;
  weekendDays?: number;
  excludedHolidays?: Array<{ name: string }>;
  includeExclusions?: boolean;
}

export function buildHrisLeaveStatusMessage(params: BuildHrisLeaveStatusMessageParams): string {
  const {
    statusBucket,
    approverName,
    projectedRemainingDays,
    updatedRemainingDays,
    declineReason,
    cancellationReason,
    weekendDays,
    excludedHolidays,
    includeExclusions = false,
  } = params;

  const cleanApprover = String(approverName || '').trim();
  const exclusionsClause = includeExclusions
    ? formatLeaveExclusionsClause(weekendDays, excludedHolidays)
    : '';
  const exclusionsSuffix = exclusionsClause ? ` ${exclusionsClause}` : '';

  if (statusBucket === 'Approved') {
    const parts: string[] = [
      cleanApprover ? `Approved by ${cleanApprover}${exclusionsSuffix}.` : `Approved${exclusionsSuffix}.`,
    ];
    if (typeof updatedRemainingDays === 'number' && Number.isFinite(updatedRemainingDays)) {
      const safeDays = Math.max(0, updatedRemainingDays);
      parts.push(`Remaining balance: ${safeDays} day${safeDays === 1 ? '' : 's'}.`);
    }
    return parts.join(' ');
  }

  if (statusBucket === 'Cancelled') {
    const cleanReason = String(cancellationReason || '')
      .trim()
      .replace(/\.+$/, '');
    if (cleanReason) {
      return `Withdrawn: ${cleanReason}. No leave balance deducted.`;
    }
    return 'Withdrawn. No leave balance deducted.';
  }

  if (statusBucket === 'Rejected') {
    const cleanReason = String(declineReason || '')
      .trim()
      .replace(/\.+$/, '');
    if (cleanReason) {
      return `Declined: ${cleanReason}. No leave balance deducted.`;
    }
    return 'Declined. No leave balance deducted.';
  }

  const pendingParts: string[] = [
    cleanApprover
      ? `Pending approval from ${cleanApprover}${exclusionsSuffix}.`
      : `Pending approval${exclusionsSuffix}.`,
  ];
  if (typeof projectedRemainingDays === 'number' && Number.isFinite(projectedRemainingDays)) {
    const safeDays = Math.max(0, projectedRemainingDays);
    pendingParts.push(`Projected remaining balance: ${safeDays} day${safeDays === 1 ? '' : 's'}.`);
  }
  return pendingParts.join(' ');
}

const SHORT_HRIS_MONTHS = [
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

function formatHrisRestrictionDate(isoDate?: string | null): string {
  const raw = String(isoDate || '').trim().slice(0, 10);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!match) return raw || 'N/A';
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);
  const monthLabel = SHORT_HRIS_MONTHS[monthIdx];
  if (!monthLabel || Number.isNaN(day)) return raw;
  return `${monthLabel} ${day}, ${match[1]}`;
}

function formatHrisRestrictionRange(startIso: string, endIso: string): string {
  if (!startIso && !endIso) return '';
  if (!endIso || startIso === endIso) {
    return `on ${formatHrisRestrictionDate(startIso || endIso)}`;
  }
  return `from ${formatHrisRestrictionDate(startIso)} to ${formatHrisRestrictionDate(endIso)}`;
}

export type ActiveLeaveRestrictionResult =
  | {
      blocked: false;
      reasonType: null;
      blockingLeave: null;
      startDate: null;
      endDate: null;
      leaveType: null;
      message: null;
    }
  | {
      blocked: true;
      reasonType: 'pending_approval' | 'running_approved' | 'upcoming_approved';
      blockingLeave: Record<string, any>;
      startDate: string;
      endDate: string;
      leaveType: string;
      message: string;
    };

/**
 * Checks whether an employee is blocked from applying for or submitting a new leave request
 * because they already have an active Pending Approval request or an Approved / Running leave period.
 */
export function checkActiveLeaveRequestRestriction(params: {
  requester?: LeaveActorIdentity | null;
  leaveRequests?: Array<Record<string, any>> | null;
  todayIso?: string;
  isSelf?: boolean;
  subjectName?: string | null;
}): ActiveLeaveRestrictionResult {
  const empty: ActiveLeaveRestrictionResult = {
    blocked: false,
    reasonType: null,
    blockingLeave: null,
    startDate: null,
    endDate: null,
    leaveType: null,
    message: null,
  };

  const requester = params.requester;
  const requests = Array.isArray(params.leaveRequests) ? params.leaveRequests : [];
  if (!requester || requests.length === 0) return empty;

  const todayIso = String(params.todayIso || getCurrentEatIsoDate()).slice(0, 10);
  const isSelf = params.isSelf !== false;
  const subjectName = String(params.subjectName || requester.name || 'This employee').trim();

  const requesterIds = new Set<string>();
  [requester.id, requester.userId, requester.employeeId].forEach((v) => {
    const t = cleanToken(v);
    if (t) requesterIds.add(t);
  });
  const requesterEmail = cleanToken(requester.email);
  const requesterName = String(requester.name || '').trim();

  const belongsToRequester = (lr: Record<string, any>): boolean => {
    if (!lr || typeof lr !== 'object') return false;
    const idCandidates = [
      lr.employee_id,
      lr.employeeId,
      lr.user_id,
      lr.userId,
      lr.requester_employee_id,
      lr.requester_user_id,
    ];
    for (const candidate of idCandidates) {
      const tok = cleanToken(candidate);
      if (tok && requesterIds.has(tok)) return true;
    }
    const emailCandidates = [
      lr.employeeEmail,
      lr.employee_email,
      lr.requester_email,
      lr.email,
    ];
    if (requesterEmail) {
      for (const candidate of emailCandidates) {
        const tok = cleanToken(candidate);
        if (tok && tok === requesterEmail) return true;
      }
    }
    const meta = getLeaveWorkflowMeta(String(lr.id || ''), lr);
    const metaIds = [meta.requesterEmployeeId, meta.requesterUserId].map(cleanToken).filter(Boolean);
    if (metaIds.some((id) => requesterIds.has(id))) return true;
    const metaEmail = cleanToken(meta.requesterEmail);
    if (requesterEmail && metaEmail && metaEmail === requesterEmail) return true;

    const hasAnyIdOrEmailOnRecord =
      idCandidates.some((v) => Boolean(cleanToken(v))) ||
      emailCandidates.some((v) => Boolean(cleanToken(v))) ||
      metaIds.length > 0 ||
      Boolean(metaEmail);
    if (!hasAnyIdOrEmailOnRecord && requesterName) {
      const recName = String(
        lr.employeeName || lr.employee_name || meta.requesterName || ''
      ).trim();
      if (recName && personNameMatchesStrict(recName, requesterName)) return true;
    }
    return false;
  };

  let pendingMatch: {
    lr: Record<string, any>;
    startIso: string;
    endIso: string;
    leaveType: string;
  } | null = null;
  let runningApprovedMatch: {
    lr: Record<string, any>;
    startIso: string;
    endIso: string;
    leaveType: string;
  } | null = null;
  let upcomingApprovedMatch: {
    lr: Record<string, any>;
    startIso: string;
    endIso: string;
    leaveType: string;
  } | null = null;

  for (const lr of requests) {
    if (!belongsToRequester(lr)) continue;
    const display = getLeaveDisplayStatus(lr);
    const startIso = String(lr.start_date || lr.startDate || '').trim().slice(0, 10);
    const endIso = String(lr.end_date || lr.endDate || startIso).trim().slice(0, 10);
    const leaveType = String(lr.leave_type || lr.leaveType || 'Leave').trim();

    if (display.statusBucket === 'Approved') {
      if (startIso && endIso && startIso <= todayIso && todayIso <= endIso) {
        if (!runningApprovedMatch) {
          runningApprovedMatch = { lr, startIso, endIso, leaveType };
        }
      } else if (startIso && endIso && endIso >= todayIso && startIso > todayIso) {
        if (!upcomingApprovedMatch) {
          upcomingApprovedMatch = { lr, startIso, endIso, leaveType };
        }
      }
    } else if (display.statusBucket === 'Pending') {
      if (!pendingMatch) {
        pendingMatch = { lr, startIso, endIso, leaveType };
      }
    }
  }

  if (runningApprovedMatch) {
    const range = formatHrisRestrictionRange(
      runningApprovedMatch.startIso,
      runningApprovedMatch.endIso
    );
    return {
      blocked: true,
      reasonType: 'running_approved',
      blockingLeave: runningApprovedMatch.lr,
      startDate: runningApprovedMatch.startIso,
      endDate: runningApprovedMatch.endIso,
      leaveType: runningApprovedMatch.leaveType,
      message: isSelf
        ? `You are currently on approved leave ${range}. You cannot submit a new leave request while a leave period is running.`
        : `${subjectName} is currently on approved leave ${range}. A new leave request cannot be submitted while a leave period is running.`,
    };
  }

  if (pendingMatch) {
    const range = formatHrisRestrictionRange(pendingMatch.startIso, pendingMatch.endIso);
    return {
      blocked: true,
      reasonType: 'pending_approval',
      blockingLeave: pendingMatch.lr,
      startDate: pendingMatch.startIso,
      endDate: pendingMatch.endIso,
      leaveType: pendingMatch.leaveType,
      message: isSelf
        ? `You already have a Pending Approval leave request ${range}. You cannot submit another leave request until that request is approved, declined, or withdrawn.`
        : `${subjectName} already has a Pending Approval leave request ${range}. Another leave request cannot be submitted until that request is approved, declined, or withdrawn.`,
    };
  }

  if (upcomingApprovedMatch) {
    const range = formatHrisRestrictionRange(
      upcomingApprovedMatch.startIso,
      upcomingApprovedMatch.endIso
    );
    return {
      blocked: true,
      reasonType: 'upcoming_approved',
      blockingLeave: upcomingApprovedMatch.lr,
      startDate: upcomingApprovedMatch.startIso,
      endDate: upcomingApprovedMatch.endIso,
      leaveType: upcomingApprovedMatch.leaveType,
      message: isSelf
        ? `You already have an approved leave period ${range}. You cannot submit a new leave request until that approved leave period has ended.`
        : `${subjectName} already has an approved leave period ${range}. A new leave request cannot be submitted until that approved leave period has ended.`,
    };
  }

  return empty;
}

export function getLeaveDisplayStatus(leave: Record<string, any>): {
  stage: LeaveWorkflowStage;
  statusBucket: 'Approved' | 'Rejected' | 'Cancelled' | 'Pending';
  badgeLabel: 'Pending Approval' | 'Approved' | 'Declined' | 'Withdrawn';
  stageLabel: string;
  meta: LeaveWorkflowMetadata;
} {
  const id = String(leave?.id || '').trim();
  const meta = getLeaveWorkflowMeta(id, leave);
  const stage = meta.workflowStage;

  if (stage === 'approved') {
    const approver = getLeaveAssignedApproverName(meta, leave?.finalApproverName || leave?.level1ApproverName);
    return {
      stage,
      statusBucket: 'Approved',
      badgeLabel: 'Approved',
      stageLabel: approver ? `Approved by ${approver}.` : 'Approved.',
      meta,
    };
  }
  if (stage === 'cancelled') {
    const cleanReason = String(
      meta.cancellationReason || leave?.cancellation_reason || leave?.cancellationReason || ''
    )
      .trim()
      .replace(/\.+$/, '');
    return {
      stage,
      statusBucket: 'Cancelled',
      badgeLabel: 'Withdrawn',
      stageLabel: cleanReason
        ? `Withdrawn: ${cleanReason}. No leave balance deducted.`
        : 'Withdrawn. No leave balance deducted.',
      meta,
    };
  }
  if (stage === 'rejected') {
    const cleanReason = String(meta.rejectionReason || leave?.rejectionReason || '')
      .trim()
      .replace(/\.+$/, '');
    return {
      stage,
      statusBucket: 'Rejected',
      badgeLabel: 'Declined',
      stageLabel: cleanReason
        ? `Declined: ${cleanReason}. No leave balance deducted.`
        : 'Declined. No leave balance deducted.',
      meta,
    };
  }
  if (stage === 'awaiting_final_approval') {
    const approver = getLeaveAssignedApproverName(meta, leave?.finalApproverName || leave?.level1ApproverName);
    return {
      stage,
      statusBucket: 'Pending',
      badgeLabel: 'Pending Approval',
      stageLabel: approver ? `Pending approval from ${approver}.` : 'Pending approval.',
      meta,
    };
  }
  if (stage === 'level1_approved') {
    const approver = meta.finalApproverName || meta.level1ApproverName || null;
    return {
      stage,
      statusBucket: 'Pending',
      badgeLabel: 'Pending Approval',
      stageLabel: approver
        ? `Pending approval from ${approver}.`
        : 'Pending final approval.',
      meta,
    };
  }
  const approver = getLeaveAssignedApproverName(meta, leave?.level1ApproverName || leave?.finalApproverName);
  return {
    stage: 'pending_level1',
    statusBucket: 'Pending',
    badgeLabel: 'Pending Approval',
    stageLabel: approver ? `Pending approval from ${approver}.` : 'Pending approval.',
    meta,
  };
}

function collectIdentityTokens(actor?: LeaveActorIdentity | null): {
  ids: Set<string>;
  emails: Set<string>;
  name: string;
} {
  const ids = new Set<string>();
  const emails = new Set<string>();
  [actor?.id, actor?.userId, actor?.employeeId].forEach((val) => {
    const t = cleanToken(val);
    if (t) ids.add(t);
  });
  const em = cleanToken(actor?.email);
  if (em) emails.add(em);
  return {
    ids,
    emails,
    name: String(actor?.name || '').trim(),
  };
}

export function isSameLeaveIdentity(
  a?: LeaveActorIdentity | null,
  b?: LeaveActorIdentity | null
): boolean {
  if (!a || !b) return false;
  const tokA = collectIdentityTokens(a);
  const tokB = collectIdentityTokens(b);

  for (const id of tokA.ids) {
    if (tokB.ids.has(id)) return true;
  }
  for (const em of tokA.emails) {
    if (tokB.emails.has(em)) return true;
  }
  if (tokA.name && tokB.name && personNameMatchesStrict(tokA.name, tokB.name)) {
    return true;
  }
  return false;
}

export function extractRequesterIdentity(
  leave: Record<string, any>,
  meta?: LeaveWorkflowMetadata | null
): LeaveActorIdentity {
  const resolvedMeta = meta || getLeaveWorkflowMeta(String(leave?.id || ''), leave);
  return {
    id: leave?.employee_id || leave?.employeeId || resolvedMeta.requesterEmployeeId || null,
    userId: resolvedMeta.requesterUserId || leave?.user_id || leave?.requester_user_id || null,
    employeeId:
      resolvedMeta.requesterEmployeeId || leave?.employee_id || leave?.employeeId || null,
    email:
      resolvedMeta.requesterEmail ||
      leave?.employeeEmail ||
      leave?.employee_email ||
      leave?.requester_email ||
      null,
    name:
      resolvedMeta.requesterName ||
      leave?.employeeName ||
      leave?.employee_name ||
      leave?.requester_name ||
      null,
  };
}

export function extractLevel1Identity(meta: LeaveWorkflowMetadata): LeaveActorIdentity | null {
  if (
    !meta.level1ApproverId &&
    !meta.level1ApproverUserId &&
    !meta.level1ApproverEmployeeId &&
    !meta.level1ApproverEmail &&
    !meta.level1ApproverName
  ) {
    return null;
  }
  return {
    id: meta.level1ApproverId,
    userId: meta.level1ApproverUserId,
    employeeId: meta.level1ApproverEmployeeId,
    email: meta.level1ApproverEmail,
    name: meta.level1ApproverName,
  };
}

export function extractFinalIdentity(meta: LeaveWorkflowMetadata): LeaveActorIdentity | null {
  if (
    !meta.finalApproverId &&
    !meta.finalApproverUserId &&
    !meta.finalApproverEmployeeId &&
    !meta.finalApproverEmail &&
    !meta.finalApproverName
  ) {
    return null;
  }
  return {
    id: meta.finalApproverId,
    userId: meta.finalApproverUserId,
    employeeId: meta.finalApproverEmployeeId,
    email: meta.finalApproverEmail,
    name: meta.finalApproverName,
  };
}

export function isLeaveRequester(
  actor?: LeaveActorIdentity | null,
  leave?: Record<string, any> | null
): boolean {
  if (!actor || !leave) return false;
  return isSameLeaveIdentity(actor, extractRequesterIdentity(leave));
}

export function isLeaveLevel1Approver(
  actor?: LeaveActorIdentity | null,
  leave?: Record<string, any> | null
): boolean {
  if (!actor || !leave) return false;
  const meta = getLeaveWorkflowMeta(String(leave?.id || ''), leave);
  const l1 = extractLevel1Identity(meta);
  return l1 ? isSameLeaveIdentity(actor, l1) : false;
}

function memberToIdentity(member: UnifiedStaffMember): LeaveActorIdentity {
  return {
    id: member.id,
    userId: member.userId,
    employeeId: member.employeeId,
    email: member.email,
    name: member.fullName,
  };
}

function isMemberActive(member: UnifiedStaffMember): boolean {
  if (member.isSuspended) return false;
  const st = cleanToken(member.status);
  if (st === 'inactive' || st === 'terminated' || st === 'suspended') return false;
  return true;
}

function isAdminFinanceAssistantMember(member: UnifiedStaffMember): boolean {
  const roleNorm = cleanToken(member.role).replace(/[\s-]+/g, '_');
  const roleIdNorm = cleanToken(member.roleId).replace(/[\s-]+/g, '_');
  const roleTitleNorm = cleanToken(member.roleTitle);
  const jobTitleNorm = cleanToken(member.jobTitle);
  return Boolean(
    roleNorm === 'admin_finance_assistant' ||
      roleNorm === 'finance_assistant' ||
      roleIdNorm === 'role_admin_finance_assistant' ||
      roleIdNorm === 'admin_finance_assistant' ||
      (roleTitleNorm.includes('admin') &&
        roleTitleNorm.includes('finance') &&
        roleTitleNorm.includes('assistant')) ||
      (jobTitleNorm.includes('admin') &&
        jobTitleNorm.includes('finance') &&
        jobTitleNorm.includes('assistant'))
  );
}

function isEligibleLeaveApproverMember(member: UnifiedStaffMember): boolean {
  if (!isMemberActive(member)) return false;
  if (
    member.isLevel1Approver ||
    member.isLevel2Approver ||
    member.isFinalApprover ||
    member.isSuperAdmin ||
    member.isBranchAdmin
  ) {
    return true;
  }
  if (isAdminFinanceAssistantMember(member)) return true;

  const roleNorm = cleanToken(member.role).replace(/[\s-]+/g, '_');
  const roleIdNorm = cleanToken(member.roleId).replace(/[\s-]+/g, '_');
  const roleTitleNorm = cleanToken(member.roleTitle);
  const jobTitleNorm = cleanToken(member.jobTitle);

  return Boolean(
    roleNorm === 'super_admin' ||
      roleNorm === 'superadmin' ||
      roleNorm === 'managing_partner' ||
      roleNorm === 'partner' ||
      roleNorm === 'branch_admin' ||
      roleNorm === 'hr_manager' ||
      roleNorm === 'hr_admin' ||
      roleNorm === 'team_lead' ||
      roleIdNorm === 'role_super_admin' ||
      roleIdNorm === 'role_partner' ||
      roleIdNorm === 'role_managing_partner' ||
      roleIdNorm === 'role_branch_admin' ||
      roleIdNorm === 'role_team_lead' ||
      roleTitleNorm.includes('managing partner') ||
      roleTitleNorm.includes('super admin') ||
      roleTitleNorm.includes('branch admin') ||
      roleTitleNorm.includes('hr manager') ||
      roleTitleNorm.includes('team lead') ||
      jobTitleNorm.includes('managing partner') ||
      jobTitleNorm.includes('branch admin') ||
      jobTitleNorm.includes('hr manager') ||
      roleTitleNorm === 'partner' ||
      jobTitleNorm === 'partner'
  );
}

export function isKampalaAdminPartnerProxyMember(member: UnifiedStaffMember): boolean {
  if (!isMemberActive(member)) return false;
  const branchTokens = [
    member.branchId,
    member.branchName,
    member.branch,
    member.department,
  ]
    .map((v) => cleanToken(v))
    .join(' ');
  const isKampala =
    cleanToken(member.branchId) === 'kla-hq' || branchTokens.includes('kampala');
  if (!isKampala) return false;

  const roleNorm = cleanToken(member.role).replace(/[\s-]+/g, '_');
  const roleIdNorm = cleanToken(member.roleId).replace(/[\s-]+/g, '_');
  const roleTitleNorm = cleanToken(member.roleTitle);
  const jobTitleNorm = cleanToken(member.jobTitle);
  return Boolean(
    member.isBranchAdmin ||
      member.isSuperAdmin ||
      isAdminFinanceAssistantMember(member) ||
      roleNorm === 'branch_admin' ||
      roleNorm === 'super_admin' ||
      roleNorm === 'partner' ||
      roleNorm === 'managing_partner' ||
      roleIdNorm === 'role_branch_admin' ||
      roleIdNorm === 'role_super_admin' ||
      roleTitleNorm.includes('branch admin') ||
      jobTitleNorm.includes('branch admin') ||
      roleTitleNorm.includes('managing partner')
  );
}

function toCleanApproverOption(member: UnifiedStaffMember): CleanApproverOption {
  const cleanName = String(member.fullName || member.email || 'Staff Member').trim();
  return {
    id: member.id,
    userId: member.userId,
    employeeId: member.employeeId,
    email: member.email,
    label: cleanName,
    member,
  };
}

function dedupeApproverOptions(options: CleanApproverOption[]): CleanApproverOption[] {
  const seen = new Set<string>();
  const out: CleanApproverOption[] = [];
  for (const opt of options) {
    const emailKey = cleanToken(opt.email);
    const uidKey = cleanToken(opt.userId || opt.id);
    const key = emailKey ? `email:${emailKey}` : `id:${uidKey}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(opt);
  }
  return out;
}

/**
 * Clean-name Level 1 approver options.
 * Includes active approvers (`isLevel1Approver`, `admin_finance_assistant`, partners,
 * super/branch admins, HR managers, team leads) and excludes the requester.
 */
export function getEligibleLevel1Approvers(
  staff: UnifiedStaffMember[],
  requester?: LeaveActorIdentity | null
): CleanApproverOption[] {
  const raw = (staff || [])
    .filter((m) => isEligibleLeaveApproverMember(m))
    .filter((m) => !requester || !isSameLeaveIdentity(memberToIdentity(m), requester))
    .map(toCleanApproverOption)
    .sort((a, b) => a.label.localeCompare(b.label));
  return dedupeApproverOptions(raw);
}

/**
 * Clean-name Final approver options (staff flagged as Final or Level 2 approvers,
 * Super Admins, Managing Partners / Partners, or Admin & Finance Assistants).
 * Strictly excludes BOTH the requester AND the Level 1 approver.
 */
export function getEligibleFinalApprovers(
  staff: UnifiedStaffMember[],
  requester?: LeaveActorIdentity | null,
  level1Approver?: LeaveActorIdentity | null
): CleanApproverOption[] {
  const raw = (staff || [])
    .filter((m) => {
      if (!isMemberActive(m)) return false;
      const roleNorm = cleanToken(m.role).replace(/[\s-]+/g, '_');
      return Boolean(
        m.isFinalApprover ||
          m.isLevel2Approver ||
          m.isSuperAdmin ||
          isAdminFinanceAssistantMember(m) ||
          roleNorm === 'partner' ||
          roleNorm === 'managing_partner'
      );
    })
    .filter((m) => !requester || !isSameLeaveIdentity(memberToIdentity(m), requester))
    .filter((m) => !level1Approver || !isSameLeaveIdentity(memberToIdentity(m), level1Approver))
    .map(toCleanApproverOption)
    .sort((a, b) => a.label.localeCompare(b.label));
  return dedupeApproverOptions(raw);
}

/**
 * Clean-name Admin from Kampala (acting on behalf of the partner) options.
 * Strictly excludes BOTH the requester AND the Level 1 approver.
 */
export function getEligibleKampalaPartnerAdmins(
  staff: UnifiedStaffMember[],
  requester?: LeaveActorIdentity | null,
  level1Approver?: LeaveActorIdentity | null
): CleanApproverOption[] {
  const raw = (staff || [])
    .filter((m) => isKampalaAdminPartnerProxyMember(m))
    .filter((m) => !requester || !isSameLeaveIdentity(memberToIdentity(m), requester))
    .filter((m) => !level1Approver || !isSameLeaveIdentity(memberToIdentity(m), level1Approver))
    .map(toCleanApproverOption)
    .sort((a, b) => a.label.localeCompare(b.label));
  return dedupeApproverOptions(raw);
}

export function canActorReviewLevel1(
  actor: (LeaveActorIdentity & {
    isLevel1Approver?: boolean;
    isSuperAdmin?: boolean;
    isBranchAdmin?: boolean;
    isAdminFinanceAssistant?: boolean;
  }) | null | undefined,
  leave: Record<string, any>
): boolean {
  if (!actor) return false;
  if (isLeaveRequester(actor, leave)) return false;
  const meta = getLeaveWorkflowMeta(String(leave?.id || ''), leave);
  if (meta.workflowStage !== 'pending_level1') return false;
  if (actor.isSuperAdmin || actor.isAdminFinanceAssistant) return true;
  const assignedL1 = extractLevel1Identity(meta);
  if (assignedL1) {
    return isSameLeaveIdentity(actor, assignedL1);
  }
  return Boolean(actor.isLevel1Approver || actor.isBranchAdmin);
}

export function canActorRouteLevel1(
  actor: (LeaveActorIdentity & {
    isLevel1Approver?: boolean;
    isSuperAdmin?: boolean;
    isAdminFinanceAssistant?: boolean;
  }) | null | undefined,
  leave: Record<string, any>
): boolean {
  if (!actor) return false;
  if (isLeaveRequester(actor, leave)) return false;
  const meta = getLeaveWorkflowMeta(String(leave?.id || ''), leave);
  if (meta.workflowStage !== 'level1_approved') return false;
  if (actor.isSuperAdmin || actor.isAdminFinanceAssistant) return true;
  const assignedL1 = extractLevel1Identity(meta);
  if (assignedL1) {
    return isSameLeaveIdentity(actor, assignedL1);
  }
  return Boolean(actor.isLevel1Approver);
}

export function canActorReviewFinal(
  actor: (LeaveActorIdentity & {
    isFinalApprover?: boolean;
    isLevel2Approver?: boolean;
    isSuperAdmin?: boolean;
    isBranchAdmin?: boolean;
    isAdminFinanceAssistant?: boolean;
    branchId?: string | null;
    branchName?: string | null;
  }) | null | undefined,
  leave: Record<string, any>
): boolean {
  if (!actor) return false;
  if (isLeaveRequester(actor, leave)) return false;
  if (isLeaveLevel1Approver(actor, leave)) return false;

  const meta = getLeaveWorkflowMeta(String(leave?.id || ''), leave);
  if (meta.workflowStage !== 'awaiting_final_approval') return false;

  if (actor.isSuperAdmin || actor.isAdminFinanceAssistant) return true;
  const assignedFinal = extractFinalIdentity(meta);
  if (assignedFinal) {
    return isSameLeaveIdentity(actor, assignedFinal);
  }
  return Boolean(
    actor.isFinalApprover ||
      actor.isLevel2Approver ||
      (actor.isBranchAdmin &&
        (cleanToken(actor.branchId) === 'kla-hq' ||
          cleanToken(actor.branchName).includes('kampala')))
  );
}

export function assertCanReviewLeave(params: {
  leave: Record<string, any>;
  actor: LeaveActorIdentity;
  stage: 'level1' | 'final';
}): void {
  const { leave, actor, stage } = params;
  const display = getLeaveDisplayStatus(leave);
  if (display.statusBucket === 'Approved') {
    throw new Error('Approved leave requests cannot be edited, withdrawn, or modified.');
  }
  if (display.statusBucket !== 'Pending') {
    throw new Error('Only pending leave requests can be reviewed or updated.');
  }
  if (isLeaveRequester(actor, leave)) {
    throw new Error('Self-approval is not permitted. You cannot approve or reject your own leave request.');
  }
  if (stage === 'final' && isLeaveLevel1Approver(actor, leave)) {
    throw new Error('The Level 1 approver cannot also perform Final approval on the same leave request.');
  }
}

export function loadLeaveNotifications(): LeaveNotificationItem[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(LEAVE_NOTIFICATIONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveLeaveNotifications(items: LeaveNotificationItem[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const sorted = [...items]
      .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0))
      .slice(0, 200);
    window.localStorage.setItem(LEAVE_NOTIFICATIONS_STORAGE_KEY, JSON.stringify(sorted));
  } catch {
    // ignore storage quota errors
  }
}

function pushLeaveNotification(
  input: Omit<LeaveNotificationItem, 'id' | 'createdAt' | 'createdAtMs' | 'readByKeys'>
): LeaveNotificationItem {
  const current = loadLeaveNotifications();
  if (input.dedupeKey && current.some((n) => n.dedupeKey === input.dedupeKey)) {
    return current.find((n) => n.dedupeKey === input.dedupeKey)!;
  }
  const now = new Date();
  const created: LeaveNotificationItem = {
    ...input,
    id: `leave_notif_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    createdAt: now.toISOString(),
    createdAtMs: now.getTime(),
    readByKeys: [],
  };
  saveLeaveNotifications([created, ...current]);

  // Best-effort sync to optional PocketBase collection (silently ignores if absent)
  void safePbCreate('leave_notifications', {
    notification_id: created.id,
    type: created.type,
    leave_request_id: created.leaveRequestId,
    employee_id: created.employeeId || null,
    employee_name: created.employeeName,
    leave_type: created.leaveType,
    start_date: created.startDate,
    end_date: created.endDate,
    title: created.title,
    subtitle: created.subtitle,
    body: created.body,
    audience: created.audience,
    dedupe_key: created.dedupeKey || null,
  }).catch(() => {});

  return created;
}

function getUserReadKeys(user?: LeaveActorIdentity | null): string[] {
  const keys = new Set<string>();
  [user?.id, user?.userId, user?.employeeId, user?.email]
    .filter(Boolean)
    .forEach((v) => keys.add(cleanToken(v)));
  if (keys.size === 0) keys.add('anonymous');
  return Array.from(keys);
}

export function isLeaveNotificationReadByUser(
  notif: LeaveNotificationItem,
  user?: LeaveActorIdentity | null
): boolean {
  const userKeys = getUserReadKeys(user);
  const readSet = new Set((notif.readByKeys || []).map((k) => cleanToken(k)));
  return userKeys.some((k) => readSet.has(k));
}

export function isLeaveNotificationForUser(
  notif: LeaveNotificationItem,
  user?: LeaveActorIdentity | null
): boolean {
  if (!user) return false;
  if (notif.audience === 'all_staff') return true;
  const tok = collectIdentityTokens(user);
  if ((notif.recipientUserIds || []).some((id) => tok.ids.has(cleanToken(id)))) return true;
  if ((notif.recipientEmployeeIds || []).some((id) => tok.ids.has(cleanToken(id)))) return true;
  if ((notif.recipientEmails || []).some((em) => tok.emails.has(cleanToken(em)))) return true;
  if (
    tok.name &&
    (notif.recipientNames || []).some((name) => personNameMatchesStrict(tok.name, name))
  ) {
    return true;
  }
  return false;
}

export function markLeaveNotificationRead(
  notificationId: string,
  user?: LeaveActorIdentity | null
): void {
  const keys = getUserReadKeys(user);
  const list = loadLeaveNotifications();
  let changed = false;
  const next = list.map((n) => {
    if (n.id !== notificationId) return n;
    const readSet = new Set(n.readByKeys || []);
    keys.forEach((k) => {
      if (!readSet.has(k)) {
        readSet.add(k);
        changed = true;
      }
    });
    return { ...n, readByKeys: Array.from(readSet) };
  });
  if (changed) {
    saveLeaveNotifications(next);
    emitLeaveWorkflowUpdated({ source: 'notification_read' });
  }
}

export function markAllLeaveNotificationsRead(
  notificationIds: string[],
  user?: LeaveActorIdentity | null
): void {
  if (notificationIds.length === 0) return;
  const targetSet = new Set(notificationIds);
  const keys = getUserReadKeys(user);
  const list = loadLeaveNotifications();
  let changed = false;
  const next = list.map((n) => {
    if (!targetSet.has(n.id)) return n;
    const readSet = new Set(n.readByKeys || []);
    keys.forEach((k) => {
      if (!readSet.has(k)) {
        readSet.add(k);
        changed = true;
      }
    });
    return { ...n, readByKeys: Array.from(readSet) };
  });
  if (changed) {
    saveLeaveNotifications(next);
    emitLeaveWorkflowUpdated({ source: 'notification_read_all' });
  }
}

function buildRecipientFields(target: LeaveActorIdentity | UnifiedStaffMember) {
  const isUnified = 'fullName' in target;
  const userIds = [
    isUnified ? target.userId : target.userId,
    isUnified ? target.id : target.id,
  ].filter(Boolean) as string[];
  const employeeIds = [
    isUnified ? target.employeeId : target.employeeId,
    isUnified ? target.id : target.id,
  ].filter(Boolean) as string[];
  const emails = [target.email].filter(Boolean) as string[];
  const names = [isUnified ? target.fullName : target.name].filter(Boolean) as string[];
  return {
    recipientUserIds: Array.from(new Set(userIds)),
    recipientEmployeeIds: Array.from(new Set(employeeIds)),
    recipientEmails: Array.from(new Set(emails)),
    recipientNames: Array.from(new Set(names)),
  };
}

async function persistLeaveFieldsToPocketBase(
  leaveId: string,
  fullPayload: Record<string, any>,
  coreFallbackPayload: Record<string, any>,
  secondaryFallbackPayload?: Record<string, any>
): Promise<void> {
  if (!leaveId) return;
  // Also patch any local storage leave arrays first
  if (typeof window !== 'undefined' && window.localStorage) {
    LOCAL_LEAVES_STORAGE_KEYS.forEach((storageKey) => {
      try {
        const raw = window.localStorage.getItem(storageKey);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return;
        let touched = false;
        const next = parsed.map((row: any) => {
          if (String(row?.id || '') !== String(leaveId)) return row;
          touched = true;
          return { ...row, ...fullPayload };
        });
        if (touched) {
          window.localStorage.setItem(storageKey, JSON.stringify(next));
        }
      } catch {
        // ignore local storage issues
      }
    });
  }

  // Try updating PocketBase with full metadata; retry core fields if PB rejects unknown columns or status enum
  if (!isValidPocketBaseId(leaveId)) {
    return;
  }

  const sanitizeForPb = (payload: Record<string, any>) => {
    const clean: Record<string, any> = { ...payload };
    if ('approved_by' in clean && clean.approved_by && !isValidPocketBaseId(String(clean.approved_by))) {
      delete clean.approved_by;
    }
    return clean;
  };

  const safePbUpdateWithTimeout = async (
    payload: Record<string, any>,
    timeoutMs: number = 10000
  ): Promise<{ data: any | null; error: any | null; missingCollection?: boolean }> => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      return await Promise.race([
        safePbUpdate('leave_requests', leaveId, payload),
        new Promise<{ data: null; error: { status: number; message: string } }>((resolve) => {
          timer = setTimeout(
            () =>
              resolve({
                data: null,
                error: {
                  status: 408,
                  message: 'PocketBase leave workflow metadata sync timed out.',
                },
              }),
            timeoutMs
          );
        }),
      ]);
    } catch (err: any) {
      return { data: null, error: err };
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  try {
    const firstRes = await safePbUpdateWithTimeout(sanitizeForPb(fullPayload));
    if (firstRes.error) {
      const code = Number(firstRes.error?.status ?? firstRes.error?.response?.code ?? 0);
      if (code === 400) {
        const retryPayload = sanitizeForPb(coreFallbackPayload);
        const retryRes = await safePbUpdateWithTimeout(retryPayload);
        if (retryRes.error) {
          if (retryPayload.approved_by) {
            // If approved_by relation target doesn't exist in `users`, update status without approved_by
            const { approved_by: _omitted, ...statusOnly } = retryPayload;
            const thirdRes = await safePbUpdateWithTimeout(statusOnly);
            if (thirdRes.error && secondaryFallbackPayload) {
              await safePbUpdateWithTimeout(sanitizeForPb(secondaryFallbackPayload));
            }
          } else if (secondaryFallbackPayload) {
            await safePbUpdateWithTimeout(sanitizeForPb(secondaryFallbackPayload));
          }
        }
      } else if (code !== 404) {
        console.warn('[LeaveWorkflow] PocketBase update notice:', firstRes.error);
      }
    }
  } catch (err) {
    console.warn('[LeaveWorkflow] PocketBase metadata sync notice:', err);
  }
  invalidatePbCache('pb:list:leave_requests');
  invalidatePbCache('pb:page:leave_requests');
}

export async function submitLeaveWorkflowSubmission(params: {
  requestRecord: Record<string, any>;
  requester: LeaveActorIdentity;
  level1Approver: CleanApproverOption | UnifiedStaffMember | LeaveActorIdentity;
  workingDays: number;
  attachment?: {
    name?: string | null;
    size?: number | null;
    type?: string | null;
    url?: string | null;
    dataUrl?: string | null;
    storedInPocketBase?: boolean;
  } | null;
}): Promise<LeaveWorkflowMetadata> {
  const { requestRecord, requester, workingDays, attachment } = params;
  const leaveId = String(requestRecord?.id || `local_leave_${Date.now()}`).trim();
  const approverMember = 'member' in params.level1Approver ? params.level1Approver.member : null;
  const approverId =
    approverMember?.id ||
    ('id' in params.level1Approver ? params.level1Approver.id : null) ||
    null;
  const approverUserId =
    approverMember?.userId ||
    ('userId' in params.level1Approver ? params.level1Approver.userId : null) ||
    null;
  const approverEmpId =
    approverMember?.employeeId ||
    ('employeeId' in params.level1Approver ? params.level1Approver.employeeId : null) ||
    null;
  const approverEmail =
    approverMember?.email ||
    ('email' in params.level1Approver ? params.level1Approver.email : null) ||
    null;
  const approverName =
    approverMember?.fullName ||
    ('label' in params.level1Approver ? params.level1Approver.label : null) ||
    ('name' in params.level1Approver ? params.level1Approver.name : null) ||
    'Designated Approver';

  if (
    isSameLeaveIdentity(requester, {
      id: approverId,
      userId: approverUserId,
      employeeId: approverEmpId,
      email: approverEmail,
      name: approverName,
    })
  ) {
    throw new Error('You cannot select yourself as the approver on your own leave request.');
  }

  const requesterName = String(
    requester.name || requestRecord.employeeName || requestRecord.employee_name || 'Firm Staff'
  ).trim();
  const leaveType = String(requestRecord.leave_type || requestRecord.leaveType || 'Leave').trim();
  const startDate = String(requestRecord.start_date || requestRecord.startDate || '').slice(0, 10);
  const endDate = String(requestRecord.end_date || requestRecord.endDate || '').slice(0, 10);

  const resolvedAttachmentName =
    attachment?.name ?? requestRecord.attachment_name ?? requestRecord.supporting_document ?? null;
  const resolvedAttachmentSize =
    attachment?.size ?? requestRecord.attachment_size ?? null;
  const resolvedAttachmentType =
    attachment?.type ?? requestRecord.attachment_type ?? null;
  const resolvedAttachmentUrl =
    attachment?.url ?? attachment?.dataUrl ?? requestRecord.attachment_url ?? null;
  const resolvedAttachmentStored = Boolean(
    attachment?.storedInPocketBase ||
      requestRecord.supporting_document ||
      requestRecord.attachment
  );

  const rawAttachmentsList: ResolvedLeaveAttachment[] | null = Array.isArray(
    requestRecord.attachments
  )
    ? requestRecord.attachments.map((item: any, idx: number) => ({
        name: String(item?.name || `Staff Leave Report ${idx + 1}`).trim(),
        size: typeof item?.size === 'number' ? item.size : null,
        type: item?.type || null,
        url: item?.url || item?.dataUrl || null,
        storedInPocketBase: Boolean(item?.storedInPocketBase),
      }))
    : null;

  const meta = saveLeaveWorkflowMeta(leaveId, {
    workflowStage: 'pending_level1',
    requesterUserId: requester.userId || requester.id || null,
    requesterEmployeeId: requester.employeeId || requestRecord.employee_id || null,
    requesterEmail: requester.email || null,
    requesterName,
    level1ApproverId: approverId,
    level1ApproverUserId: approverUserId,
    level1ApproverEmployeeId: approverEmpId,
    level1ApproverEmail: approverEmail,
    level1ApproverName: approverName,
    requestedWorkingDays: workingDays,
    attachmentName: resolvedAttachmentName,
    attachmentSize: resolvedAttachmentSize,
    attachmentType: resolvedAttachmentType,
    attachmentUrl: resolvedAttachmentUrl,
    attachmentStoredInPocketBase: resolvedAttachmentStored,
    attachments: rawAttachmentsList,
  });

  await persistLeaveFieldsToPocketBase(
    leaveId,
    {
      workflow_stage: 'pending_level1',
      requester_user_id: meta.requesterUserId,
      requester_employee_id: meta.requesterEmployeeId,
      requester_email: meta.requesterEmail,
      requester_name: meta.requesterName,
      level1_approver_id: approverId,
      level1_approver_user_id: approverUserId,
      level1_approver_employee_id: approverEmpId,
      level1_approver_email: approverEmail,
      level1_approver_name: approverName,
      requested_working_days: workingDays,
      ...(resolvedAttachmentName ? { attachment_name: resolvedAttachmentName } : {}),
      ...(resolvedAttachmentSize ? { attachment_size: resolvedAttachmentSize } : {}),
      ...(resolvedAttachmentType ? { attachment_type: resolvedAttachmentType } : {}),
    },
    { status: 'Pending' }
  );

  const recipientTarget: LeaveActorIdentity = {
    id: approverId,
    userId: approverUserId,
    employeeId: approverEmpId,
    email: approverEmail,
    name: approverName,
  };

  pushLeaveNotification({
    type: 'level1_review_requested',
    leaveRequestId: leaveId,
    employeeId: meta.requesterEmployeeId,
    employeeName: requesterName,
    leaveType,
    startDate,
    endDate,
    workingDays,
    title: `Leave Approval Needed: ${requesterName}`,
    subtitle: `${leaveType} · ${startDate} to ${endDate} (${workingDays}d)`,
    body: `${requesterName} submitted a ${leaveType} request (${workingDays} working day${
      workingDays === 1 ? '' : 's'
    }) awaiting your review.`,
    badgeLabel: 'Pending Approval',
    badgeTone: 'gold',
    audience: 'targeted',
    ...buildRecipientFields(recipientTarget),
    actorName: requesterName,
    dedupeKey: `l1_req::${leaveId}::${approverEmail || approverId}`,
  });

  emitLeaveWorkflowUpdated({ source: 'leave_submitted', leaveId });
  return meta;
}

export async function decideLeaveLevel1(params: {
  leave: Record<string, any>;
  actor: LeaveActorIdentity;
  decision: 'Approved' | 'Rejected';
  noteOrReason?: string;
  routeType?: LeaveFinalRouteType | null;
  finalApprover?: CleanApproverOption | UnifiedStaffMember | LeaveActorIdentity | null;
}): Promise<LeaveWorkflowMetadata> {
  const { leave, actor, decision, noteOrReason, routeType, finalApprover } = params;
  assertCanReviewLeave({ leave, actor, stage: 'level1' });

  const leaveId = String(leave?.id || '').trim();
  const existingMeta = getLeaveWorkflowMeta(leaveId, leave);
  const requester = extractRequesterIdentity(leave, existingMeta);
  const requesterName = String(requester.name || 'Firm Staff').trim();
  const leaveType = String(leave.leave_type || leave.leaveType || 'Leave').trim();
  const startDate = String(leave.start_date || leave.startDate || '').slice(0, 10);
  const endDate = String(leave.end_date || leave.endDate || '').slice(0, 10);
  const nowIso = new Date().toISOString();
  const actorName = String(actor.name || actor.email || 'Approver').trim();
  const cleanNote = String(noteOrReason || '').trim();

  if (decision === 'Rejected') {
    if (!cleanNote) {
      throw new Error('Please provide a reason for rejecting this leave request.');
    }
    const meta = saveLeaveWorkflowMeta(leaveId, {
      ...existingMeta,
      workflowStage: 'rejected',
      level1ApproverId: existingMeta.level1ApproverId || actor.id || null,
      level1ApproverUserId: existingMeta.level1ApproverUserId || actor.userId || null,
      level1ApproverEmployeeId: existingMeta.level1ApproverEmployeeId || actor.employeeId || null,
      level1ApproverEmail: existingMeta.level1ApproverEmail || actor.email || null,
      level1ApproverName: existingMeta.level1ApproverName || actorName,
      level1Decision: 'Rejected',
      level1Note: cleanNote,
      level1DecidedAt: nowIso,
      rejectionReason: cleanNote,
      rejectedBy: actorName,
      rejectedStage: 'level1',
    });

    await persistLeaveFieldsToPocketBase(
      leaveId,
      {
        status: 'Rejected',
        workflow_stage: 'rejected',
        approved_by: actor.userId || actor.id || null,
        level1_decision: 'Rejected',
        level1_note: cleanNote,
        level1_decided_at: nowIso,
        rejection_reason: cleanNote,
        rejected_by: actorName,
        rejected_stage: 'level1',
      },
      {
        status: 'Rejected',
        approved_by: actor.userId || actor.id || undefined,
      }
    );

    pushLeaveNotification({
      type: 'leave_rejected',
      leaveRequestId: leaveId,
      employeeId: requester.employeeId,
      employeeName: requesterName,
      leaveType,
      startDate,
      endDate,
      title: `Leave Request Declined: ${leaveType}`,
      subtitle: `Declined by ${actorName} · ${startDate} to ${endDate}`,
      body: `Declined: ${cleanNote.replace(/\.+$/, '')}. No leave balance deducted.`,
      badgeLabel: 'Declined',
      badgeTone: 'danger',
      audience: 'targeted',
      ...buildRecipientFields(requester),
      actorName,
      dedupeKey: `l1_rejected::${leaveId}`,
    });

    emitLeaveWorkflowUpdated({ source: 'level1_rejected', leaveId });
    return meta;
  }

  // Approved at Level 1
  const resolvedLevel1: LeaveActorIdentity = {
    id: existingMeta.level1ApproverId || actor.id,
    userId: existingMeta.level1ApproverUserId || actor.userId,
    employeeId: existingMeta.level1ApproverEmployeeId || actor.employeeId,
    email: existingMeta.level1ApproverEmail || actor.email,
    name: existingMeta.level1ApproverName || actorName,
  };

  let nextStage: LeaveWorkflowStage = 'level1_approved';
  let finalMetaPatch: Partial<LeaveWorkflowMetadata> = {};
  let finalRecipient: LeaveActorIdentity | null = null;
  let actingProxy = false;

  if (finalApprover) {
    const finalMember = 'member' in finalApprover ? finalApprover.member : null;
    finalRecipient = {
      id: finalMember?.id || ('id' in finalApprover ? finalApprover.id : null),
      userId: finalMember?.userId || ('userId' in finalApprover ? finalApprover.userId : null),
      employeeId:
        finalMember?.employeeId ||
        ('employeeId' in finalApprover ? finalApprover.employeeId : null),
      email: finalMember?.email || ('email' in finalApprover ? finalApprover.email : null),
      name:
        finalMember?.fullName ||
        ('label' in finalApprover ? finalApprover.label : null) ||
        ('name' in finalApprover ? finalApprover.name : null) ||
        'Final Approver',
    };

    if (isSameLeaveIdentity(finalRecipient, requester)) {
      throw new Error('The requester cannot be selected as the Final Approver on their own leave request.');
    }
    if (
      isSameLeaveIdentity(finalRecipient, actor) ||
      isSameLeaveIdentity(finalRecipient, resolvedLevel1)
    ) {
      throw new Error('The Level 1 approver cannot also be selected as the Final Approver on the same request.');
    }

    nextStage = 'awaiting_final_approval';
    actingProxy = routeType === 'kampala_admin_partner_proxy';
    finalMetaPatch = {
      finalRouteType: routeType || 'final_approver',
      finalApproverId: finalRecipient.id || null,
      finalApproverUserId: finalRecipient.userId || null,
      finalApproverEmployeeId: finalRecipient.employeeId || null,
      finalApproverEmail: finalRecipient.email || null,
      finalApproverName: finalRecipient.name || null,
      actingOnBehalfOfPartner: actingProxy,
    };
  }

  const meta = saveLeaveWorkflowMeta(leaveId, {
    ...existingMeta,
    workflowStage: nextStage,
    level1ApproverId: resolvedLevel1.id || null,
    level1ApproverUserId: resolvedLevel1.userId || null,
    level1ApproverEmployeeId: resolvedLevel1.employeeId || null,
    level1ApproverEmail: resolvedLevel1.email || null,
    level1ApproverName: resolvedLevel1.name || actorName,
    level1Decision: 'Approved',
    level1Note: cleanNote || null,
    level1DecidedAt: nowIso,
    ...finalMetaPatch,
  });

  await persistLeaveFieldsToPocketBase(
    leaveId,
    {
      status: 'Pending',
      workflow_stage: nextStage,
      level1_approver_id: meta.level1ApproverId,
      level1_approver_user_id: meta.level1ApproverUserId,
      level1_approver_employee_id: meta.level1ApproverEmployeeId,
      level1_approver_email: meta.level1ApproverEmail,
      level1_approver_name: meta.level1ApproverName,
      level1_decision: 'Approved',
      level1_note: meta.level1Note,
      level1_decided_at: nowIso,
      final_route_type: meta.finalRouteType || null,
      final_approver_id: meta.finalApproverId || null,
      final_approver_user_id: meta.finalApproverUserId || null,
      final_approver_employee_id: meta.finalApproverEmployeeId || null,
      final_approver_email: meta.finalApproverEmail || null,
      final_approver_name: meta.finalApproverName || null,
      acting_on_behalf_of_partner: Boolean(meta.actingOnBehalfOfPartner),
    },
    { status: 'Pending' }
  );

  // Notify requester immediately that Level 1 approved
  pushLeaveNotification({
    type: 'level1_approved',
    leaveRequestId: leaveId,
    employeeId: requester.employeeId,
    employeeName: requesterName,
    leaveType,
    startDate,
    endDate,
    title: `Level 1 Approved: ${leaveType}`,
    subtitle: `Approved by ${actorName} · ${startDate} to ${endDate}`,
    body: finalRecipient
      ? `${actorName} approved your ${leaveType} request and routed it to ${finalRecipient.name}${
          actingProxy ? ' (acting on behalf of the partner)' : ''
        } for final approval.`
      : `${actorName} approved your ${leaveType} request at initial review. Next: routing to final approval.`,
    badgeLabel: 'Pending Approval',
    badgeTone: 'navy',
    audience: 'targeted',
    ...buildRecipientFields(requester),
    actorName,
    dedupeKey: `l1_approved::${leaveId}`,
  });

  // Notify Final Approver / Kampala Admin Partner Proxy if already selected
  if (finalRecipient) {
    pushLeaveNotification({
      type: 'final_review_requested',
      leaveRequestId: leaveId,
      employeeId: requester.employeeId,
      employeeName: requesterName,
      leaveType,
      startDate,
      endDate,
      title: `Final Leave Approval Needed: ${requesterName}`,
      subtitle: `${leaveType} · ${startDate} to ${endDate}${
        actingProxy ? ' · Partner Proxy' : ''
      }`,
      body: `${actorName} approved initial review and forwarded ${requesterName}'s ${leaveType} request to you${
        actingProxy ? ' as Kampala Admin acting on behalf of the partner' : ''
      } for final sign-off.`,
      badgeLabel: 'Pending Approval',
      badgeTone: 'gold',
      audience: 'targeted',
      ...buildRecipientFields(finalRecipient),
      actorName,
      dedupeKey: `final_req::${leaveId}::${finalRecipient.email || finalRecipient.id}`,
    });
  }

  emitLeaveWorkflowUpdated({ source: 'level1_approved', leaveId });
  return meta;
}

export async function routeLevel1ApprovedLeave(params: {
  leave: Record<string, any>;
  actor: LeaveActorIdentity;
  routeType: LeaveFinalRouteType;
  finalApprover: CleanApproverOption | UnifiedStaffMember | LeaveActorIdentity;
}): Promise<LeaveWorkflowMetadata> {
  const { leave, actor, routeType, finalApprover } = params;
  assertCanReviewLeave({ leave, actor, stage: 'level1' });

  const leaveId = String(leave?.id || '').trim();
  const existingMeta = getLeaveWorkflowMeta(leaveId, leave);
  const requester = extractRequesterIdentity(leave, existingMeta);
  const level1Identity = extractLevel1Identity(existingMeta) || actor;

  const finalMember = 'member' in finalApprover ? finalApprover.member : null;
  const finalRecipient: LeaveActorIdentity = {
    id: finalMember?.id || ('id' in finalApprover ? finalApprover.id : null),
    userId: finalMember?.userId || ('userId' in finalApprover ? finalApprover.userId : null),
    employeeId:
      finalMember?.employeeId || ('employeeId' in finalApprover ? finalApprover.employeeId : null),
    email: finalMember?.email || ('email' in finalApprover ? finalApprover.email : null),
    name:
      finalMember?.fullName ||
      ('label' in finalApprover ? finalApprover.label : null) ||
      ('name' in finalApprover ? finalApprover.name : null) ||
      'Final Approver',
  };

  if (isSameLeaveIdentity(finalRecipient, requester)) {
    throw new Error('The requester cannot be selected as the Final Approver on their own leave request.');
  }
  if (
    isSameLeaveIdentity(finalRecipient, actor) ||
    isSameLeaveIdentity(finalRecipient, level1Identity)
  ) {
    throw new Error('The Level 1 approver cannot also be selected as the Final Approver on the same request.');
  }

  const actingProxy = routeType === 'kampala_admin_partner_proxy';
  const meta = saveLeaveWorkflowMeta(leaveId, {
    ...existingMeta,
    workflowStage: 'awaiting_final_approval',
    finalRouteType: routeType,
    finalApproverId: finalRecipient.id || null,
    finalApproverUserId: finalRecipient.userId || null,
    finalApproverEmployeeId: finalRecipient.employeeId || null,
    finalApproverEmail: finalRecipient.email || null,
    finalApproverName: finalRecipient.name || null,
    actingOnBehalfOfPartner: actingProxy,
  });

  await persistLeaveFieldsToPocketBase(
    leaveId,
    {
      status: 'Pending',
      workflow_stage: 'awaiting_final_approval',
      final_route_type: routeType,
      final_approver_id: meta.finalApproverId,
      final_approver_user_id: meta.finalApproverUserId,
      final_approver_employee_id: meta.finalApproverEmployeeId,
      final_approver_email: meta.finalApproverEmail,
      final_approver_name: meta.finalApproverName,
      acting_on_behalf_of_partner: actingProxy,
    },
    { status: 'Pending' }
  );

  const requesterName = String(requester.name || 'Firm Staff').trim();
  const leaveType = String(leave.leave_type || leave.leaveType || 'Leave').trim();
  const startDate = String(leave.start_date || leave.startDate || '').slice(0, 10);
  const endDate = String(leave.end_date || leave.endDate || '').slice(0, 10);
  const actorName = String(actor.name || actor.email || 'Approver').trim();

  pushLeaveNotification({
    type: 'final_review_requested',
    leaveRequestId: leaveId,
    employeeId: requester.employeeId,
    employeeName: requesterName,
    leaveType,
    startDate,
    endDate,
    title: `Final Leave Approval Needed: ${requesterName}`,
    subtitle: `${leaveType} · ${startDate} to ${endDate}${
      actingProxy ? ' · Partner Proxy' : ''
    }`,
    body: `${actorName} forwarded ${requesterName}'s ${leaveType} request to you${
      actingProxy ? ' as Kampala Admin acting on behalf of the partner' : ''
    } for final decision.`,
    badgeLabel: 'Pending Approval',
    badgeTone: 'gold',
    audience: 'targeted',
    ...buildRecipientFields(finalRecipient),
    actorName,
    dedupeKey: `final_req::${leaveId}::${finalRecipient.email || finalRecipient.id}`,
  });

  emitLeaveWorkflowUpdated({ source: 'level1_routed', leaveId });
  return meta;
}

export async function decideLeaveFinal(params: {
  leave: Record<string, any>;
  actor: LeaveActorIdentity;
  decision: 'Approved' | 'Rejected';
  noteOrReason?: string;
  configuredHolidays?: PublicHolidayConfig[];
}): Promise<LeaveWorkflowMetadata> {
  const { leave, actor, decision, noteOrReason, configuredHolidays } = params;
  assertCanReviewLeave({ leave, actor, stage: 'final' });

  const leaveId = String(leave?.id || '').trim();
  const existingMeta = getLeaveWorkflowMeta(leaveId, leave);
  const requester = extractRequesterIdentity(leave, existingMeta);
  const requesterName = String(requester.name || 'Firm Staff').trim();
  const leaveType = String(leave.leave_type || leave.leaveType || 'Leave').trim();
  const startDate = String(leave.start_date || leave.startDate || '').slice(0, 10);
  const endDate = String(leave.end_date || leave.endDate || '').slice(0, 10);
  const nowIso = new Date().toISOString();
  const actorName = String(actor.name || actor.email || 'Final Approver').trim();
  const cleanNote = String(noteOrReason || '').trim();

  if (decision === 'Rejected') {
    if (!cleanNote) {
      throw new Error('Please provide a reason for rejecting this leave request.');
    }
    const meta = saveLeaveWorkflowMeta(leaveId, {
      ...existingMeta,
      workflowStage: 'rejected',
      finalApproverId: existingMeta.finalApproverId || actor.id || null,
      finalApproverUserId: existingMeta.finalApproverUserId || actor.userId || null,
      finalApproverEmployeeId: existingMeta.finalApproverEmployeeId || actor.employeeId || null,
      finalApproverEmail: existingMeta.finalApproverEmail || actor.email || null,
      finalApproverName: existingMeta.finalApproverName || actorName,
      finalDecision: 'Rejected',
      finalNote: cleanNote,
      finalDecidedAt: nowIso,
      rejectionReason: cleanNote,
      rejectedBy: actorName,
      rejectedStage: 'final',
    });

    await persistLeaveFieldsToPocketBase(
      leaveId,
      {
        status: 'Rejected',
        workflow_stage: 'rejected',
        approved_by: actor.userId || actor.id || null,
        final_decision: 'Rejected',
        final_note: cleanNote,
        final_decided_at: nowIso,
        rejection_reason: cleanNote,
        rejected_by: actorName,
        rejected_stage: 'final',
      },
      {
        status: 'Rejected',
        approved_by: actor.userId || actor.id || undefined,
      }
    );

    pushLeaveNotification({
      type: 'leave_rejected',
      leaveRequestId: leaveId,
      employeeId: requester.employeeId,
      employeeName: requesterName,
      leaveType,
      startDate,
      endDate,
      title: `Leave Request Declined: ${leaveType}`,
      subtitle: `Declined by ${actorName} · ${startDate} to ${endDate}`,
      body: `Declined: ${cleanNote.replace(/\.+$/, '')}. No leave balance deducted.`,
      badgeLabel: 'Declined',
      badgeTone: 'danger',
      audience: 'targeted',
      ...buildRecipientFields(requester),
      actorName,
      dedupeKey: `final_rejected::${leaveId}`,
    });

    emitLeaveWorkflowUpdated({ source: 'final_rejected', leaveId });
    return meta;
  }

  // Final Approval: count leave days accurately in EAT
  const countedWorkingDays = calculateUgandaWorkingDays(startDate, endDate, configuredHolidays);
  const actingProxy = Boolean(existingMeta.actingOnBehalfOfPartner);

  const meta = saveLeaveWorkflowMeta(leaveId, {
    ...existingMeta,
    workflowStage: 'approved',
    finalApproverId: existingMeta.finalApproverId || actor.id || null,
    finalApproverUserId: existingMeta.finalApproverUserId || actor.userId || null,
    finalApproverEmployeeId: existingMeta.finalApproverEmployeeId || actor.employeeId || null,
    finalApproverEmail: existingMeta.finalApproverEmail || actor.email || null,
    finalApproverName: existingMeta.finalApproverName || actorName,
    finalDecision: 'Approved',
    finalNote: cleanNote || null,
    finalDecidedAt: nowIso,
    countedWorkingDays,
  });

  await persistLeaveFieldsToPocketBase(
    leaveId,
    {
      status: 'Approved',
      workflow_stage: 'approved',
      approved_by: actor.userId || actor.id || null,
      final_approver_id: meta.finalApproverId,
      final_approver_user_id: meta.finalApproverUserId,
      final_approver_employee_id: meta.finalApproverEmployeeId,
      final_approver_email: meta.finalApproverEmail,
      final_approver_name: meta.finalApproverName,
      acting_on_behalf_of_partner: actingProxy,
      final_decision: 'Approved',
      final_note: meta.finalNote,
      final_decided_at: nowIso,
      counted_working_days: countedWorkingDays,
    },
    {
      status: 'Approved',
      approved_by: actor.userId || actor.id || undefined,
    }
  );

  pushLeaveNotification({
    type: 'final_approved',
    leaveRequestId: leaveId,
    employeeId: requester.employeeId,
    employeeName: requesterName,
    leaveType,
    startDate,
    endDate,
    workingDays: countedWorkingDays,
    title: `Leave Approved: ${leaveType}`,
    subtitle: `${countedWorkingDays} working day${
      countedWorkingDays === 1 ? '' : 's'
    } · ${startDate} to ${endDate}`,
    body: `${actorName}${
      actingProxy ? ' (acting on behalf of the partner)' : ''
    } granted final approval for your ${leaveType} (${countedWorkingDays} working day${
      countedWorkingDays === 1 ? '' : 's'
    }).`,
    badgeLabel: 'Approved',
    badgeTone: 'success',
    audience: 'targeted',
    ...buildRecipientFields(requester),
    actorName,
    dedupeKey: `final_approved::${leaveId}`,
  });

  // Immediately evaluate whether the leave period has already started in EAT
  syncStartedLeaveNotifications({
    leaveRequests: [{ ...leave, id: leaveId, status: 'Approved', workflow_stage: 'approved' }],
    configuredHolidays,
  });

  emitLeaveWorkflowUpdated({ source: 'final_approved', leaveId });
  return meta;
}

/**
 * Withdraws an active Pending Approval leave request, releasing its dates and
 * pending balance impact while preserving the historical record and reason.
 * Approved leave requests cannot be withdrawn, edited, or deleted by any user.
 */
export async function cancelLeaveRequest(params: {
  leave: Record<string, any>;
  actor: LeaveActorIdentity & { isSuperAdmin?: boolean; isHrAdmin?: boolean };
  reason?: string;
}): Promise<LeaveWorkflowMetadata> {
  const { leave, actor, reason } = params;
  const leaveId = String(leave?.id || '').trim();
  if (!leaveId) {
    throw new Error('Leave request ID is required to withdraw or cancel this request.');
  }

  const display = getLeaveDisplayStatus(leave);
  const existingMeta = display.meta;

  if (display.statusBucket === 'Cancelled') {
    throw new Error('This leave request has already been withdrawn.');
  }
  if (display.statusBucket === 'Rejected') {
    throw new Error('A declined leave request cannot be withdrawn.');
  }
  if (display.statusBucket === 'Approved') {
    throw new Error(
      'Approved leave requests cannot be withdrawn, edited, or deleted. Only pending requests can be withdrawn.'
    );
  }
  if (display.statusBucket !== 'Pending') {
    throw new Error('Only pending leave requests can be withdrawn.');
  }

  const isRequester = isLeaveRequester(actor, leave);
  const isAdminActor = Boolean(actor.isSuperAdmin || actor.isHrAdmin);

  if (!isRequester && !isAdminActor) {
    throw new Error('You do not have permission to withdraw this leave request.');
  }

  const requester = extractRequesterIdentity(leave, existingMeta);
  const requesterName = String(requester.name || 'Firm Staff').trim();
  const leaveType = String(leave.leave_type || leave.leaveType || 'Leave').trim();
  const startDate = String(leave.start_date || leave.startDate || '').slice(0, 10);
  const endDate = String(leave.end_date || leave.endDate || startDate).slice(0, 10);
  const actorName = String(actor.name || actor.email || 'Staff Member').trim();
  const nowIso = new Date().toISOString();
  const cleanReason =
    String(reason || '').trim() ||
    (isRequester ? 'Withdrawn by requester' : `Canceled by ${actorName}`);

  const meta = saveLeaveWorkflowMeta(leaveId, {
    ...existingMeta,
    workflowStage: 'cancelled',
    cancellationReason: cleanReason,
    cancelledBy: actorName,
    cancelledAt: nowIso,
  });

  await persistLeaveFieldsToPocketBase(
    leaveId,
    {
      status: 'Cancelled',
      workflow_stage: 'cancelled',
      cancellation_reason: cleanReason,
      cancelled_by: actorName,
      cancelled_at: nowIso,
    },
    { status: 'Cancelled' },
    { status: 'Rejected' }
  );

  const approverTarget = extractFinalIdentity(existingMeta) || extractLevel1Identity(existingMeta);
  if (approverTarget) {
    pushLeaveNotification({
      type: 'leave_cancelled',
      leaveRequestId: leaveId,
      employeeId: requester.employeeId,
      employeeName: requesterName,
      leaveType,
      startDate,
      endDate,
      title: `Leave Request Withdrawn: ${requesterName}`,
      subtitle: `${leaveType} · ${startDate} to ${endDate}`,
      body: `Withdrawn: ${cleanReason.replace(/\.+$/, '')}. No leave balance deducted.`,
      badgeLabel: 'Withdrawn',
      badgeTone: 'warning',
      audience: 'targeted',
      ...buildRecipientFields(approverTarget),
      actorName,
      dedupeKey: `leave_cancelled::${leaveId}`,
    });
  }

  emitLeaveWorkflowUpdated({ source: 'leave_cancelled', leaveId });
  return meta;
}

export function syncStartedLeaveNotifications(params?: {
  leaveRequests?: Record<string, any>[];
  staffDirectory?: UnifiedStaffMember[];
  currentDateEat?: string;
  configuredHolidays?: PublicHolidayConfig[];
}): LeaveNotificationItem[] {
  const todayEat = params?.currentDateEat || getCurrentEatIsoDate();
  const created: LeaveNotificationItem[] = [];
  const staffMap = new Map<string, UnifiedStaffMember>();
  (params?.staffDirectory || []).forEach((m) => {
    if (m.id) staffMap.set(cleanToken(m.id), m);
    if (m.employeeId) staffMap.set(cleanToken(m.employeeId), m);
    if (m.userId) staffMap.set(cleanToken(m.userId), m);
    if (m.email) staffMap.set(cleanToken(m.email), m);
  });

  const candidates: Record<string, any>[] = [...(params?.leaveRequests || [])];
  if (typeof window !== 'undefined' && window.localStorage) {
    LOCAL_LEAVES_STORAGE_KEYS.forEach((key) => {
      try {
        const raw = window.localStorage.getItem(key);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          candidates.push(...parsed);
        }
      } catch {
        // ignore parse errors
      }
    });
  }

  const seenLeaveIds = new Set<string>();
  candidates.forEach((row) => {
    const leaveId = String(row?.id || '').trim();
    if (!leaveId || seenLeaveIds.has(leaveId)) return;
    seenLeaveIds.add(leaveId);

    const meta = getLeaveWorkflowMeta(leaveId, row);
    if (!isApprovedLeaveStatus(row?.status, meta.workflowStage, leaveId)) return;

    const startDate = String(row?.start_date || row?.startDate || '').trim().slice(0, 10);
    const endDate = String(row?.end_date || row?.endDate || '').trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      return;
    }

    if (startDate <= todayEat && endDate >= todayEat) {
      const empId = String(row?.employee_id || row?.employeeId || meta.requesterEmployeeId || '').trim();
      const empEmail = String(row?.employee_email || row?.employeeEmail || meta.requesterEmail || '').trim();
      const matchedStaff =
        staffMap.get(cleanToken(empId)) ||
        staffMap.get(cleanToken(empEmail));
      const employeeName = String(
        matchedStaff?.fullName ||
          meta.requesterName ||
          row?.employeeName ||
          row?.employee_name ||
          'Staff Member'
      ).trim();
      const leaveType = String(row?.leave_type || row?.leaveType || 'Leave').trim();
      const returnDate = getNextWorkingReturnDate(endDate);
      const workingDays = calculateUgandaWorkingDays(
        startDate,
        endDate,
        params?.configuredHolidays
      );
      const dedupeKey = `started::${leaveId}::${startDate}`;
      const existing = loadLeaveNotifications().some((n) => n.dedupeKey === dedupeKey);
      if (!existing) {
        const item = pushLeaveNotification({
          type: 'staff_on_leave_started',
          leaveRequestId: leaveId,
          employeeId: empId || null,
          employeeName,
          leaveType,
          startDate,
          endDate,
          workingDays,
          title: `${employeeName} is now on ${leaveType}`,
          subtitle: `${startDate} to ${endDate}${returnDate ? ` · Returns ${returnDate}` : ''}`,
          body: `${employeeName} commenced ${leaveType} (${workingDays} working day${
            workingDays === 1 ? '' : 's'
          })${returnDate ? ` and is scheduled to resume on ${returnDate}.` : '.'}`,
          badgeLabel: 'On Leave',
          badgeTone: 'navy',
          audience: 'all_staff',
          dedupeKey,
        });
        created.push(item);
      }
    }
  });

  if (created.length > 0) {
    emitLeaveWorkflowUpdated({ source: 'leave_started_all_staff', count: created.length });
  }
  return created;
}

export async function loadAllLeaveRequestsMerged(forceRefresh: boolean = false): Promise<Record<string, any>[]> {
  const res = await safePbGetFullList<any>('leave_requests', {
    sort: '-created',
    pageSize: 150,
    cacheTtlMs: 15000,
    skipCache: forceRefresh,
  });

  const merged: Record<string, any>[] = [];
  const seen = new Set<string>();
  if (!res.error && Array.isArray(res.data)) {
    res.data.forEach((row) => {
      const id = String(row?.id || '').trim();
      if (id && !seen.has(id)) {
        seen.add(id);
        merged.push(row);
      }
    });
  }

  if (typeof window !== 'undefined' && window.localStorage) {
    LOCAL_LEAVES_STORAGE_KEYS.forEach((key) => {
      try {
        const raw = window.localStorage.getItem(key);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          parsed.forEach((row: any) => {
            const id = String(row?.id || '').trim();
            if (id && !seen.has(id)) {
              seen.add(id);
              merged.push(row);
            }
          });
        }
      } catch {
        // ignore parse issues
      }
    });
  }

  const metaMap = readLeaveWorkflowMetaMap();
  return merged.map((row) => {
    const id = String(row?.id || '').trim();
    const meta = id ? metaMap[id] : undefined;
    if (!meta) return row;
    return {
      ...row,
      workflow_stage: meta.workflowStage || row.workflow_stage,
      level1_approver_id: meta.level1ApproverId ?? row.level1_approver_id,
      level1_approver_name: meta.level1ApproverName ?? row.level1_approver_name,
      level1_approver_email: meta.level1ApproverEmail ?? row.level1_approver_email,
      level1_decision: meta.level1Decision ?? row.level1_decision,
      level1_note: meta.level1Note ?? row.level1_note,
      final_route_type: meta.finalRouteType ?? row.final_route_type,
      final_approver_id: meta.finalApproverId ?? row.final_approver_id,
      final_approver_name: meta.finalApproverName ?? row.final_approver_name,
      final_approver_email: meta.finalApproverEmail ?? row.final_approver_email,
      acting_on_behalf_of_partner: meta.actingOnBehalfOfPartner ?? row.acting_on_behalf_of_partner,
      rejection_reason: meta.rejectionReason ?? row.rejection_reason,
      rejected_by: meta.rejectedBy ?? row.rejected_by,
      cancellation_reason: meta.cancellationReason ?? row.cancellation_reason,
      cancelled_by: meta.cancelledBy ?? row.cancelled_by,
      cancelled_at: meta.cancelledAt ?? row.cancelled_at,
      requester_user_id: meta.requesterUserId ?? row.requester_user_id,
      requester_employee_id: meta.requesterEmployeeId ?? row.requester_employee_id,
      requester_email: meta.requesterEmail ?? row.requester_email,
      requester_name: meta.requesterName ?? row.requester_name,
      status:
        meta.workflowStage === 'approved'
          ? 'Approved'
          : meta.workflowStage === 'cancelled'
          ? 'Cancelled'
          : meta.workflowStage === 'rejected'
          ? 'Rejected'
          : row.status,
    };
  });
}

export async function findLeaveRequestById(
  leaveId: string,
  candidates?: Record<string, any>[]
): Promise<Record<string, any> | null> {
  const key = String(leaveId || '').trim();
  if (!key) return null;
  const fromCandidates = (candidates || []).find((r) => String(r?.id || '').trim() === key);
  if (fromCandidates) return fromCandidates;
  const all = await loadAllLeaveRequestsMerged(true);
  return all.find((r) => String(r?.id || '').trim() === key) || null;
}

export async function loadUnifiedStaffDirectorySafe(
  fallbackUsers?: any[]
): Promise<UnifiedStaffMember[]> {
  return loadUnifiedDirectory({
    forceRefresh: false,
    reconcile: false,
    fallbackUsers,
  });
}
