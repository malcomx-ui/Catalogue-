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
  readCachedUnifiedDirectory,
  type UnifiedStaffMember,
} from './staffDirectory';
import { personNameMatchesStrict } from '../utils/staffCaseMatching';
import {
  buildLeaveBalanceReport,
  calculateWorkingDaysInYear,
  getCurrentEatIsoDate,
  getCurrentEatYear,
  isAnnualLeaveType,
  loadInitialLeaveAllocations,
  loadLeaveBalanceAdjustments,
  loadLeaveTypes,
  loadLeaveYearSnapshots,
  matchLeaveTypePolicy,
  readCachedInitialLeaveAllocations,
  readCachedLeaveBalanceAdjustments,
  readCachedLeaveTypes,
  readCachedLeaveYearSnapshots,
  splitLeaveWorkingDaysByYear,
  type EmployeeLeaveTypeBalanceRow,
  type LeaveBalanceAdjustmentRecord,
  type LeaveBalanceReportSummary,
  type LeaveReportEmployeeInput,
  type LeaveReportRequestInput,
  type LeaveTypePolicy,
  type LeaveYearSnapshotRecord,
  type StaffInitialLeaveAllocationRecord,
} from '../utils/leavePolicy';
import { extractBirthDateParts, formatCalendarIsoDate } from '../utils/dob';
import {
  calculateUgandaLeaveBreakdown,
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
  role?: string | null;
  roleId?: string | null;
  roleTitle?: string | null;
  jobTitle?: string | null;
  isSuperAdmin?: boolean;
  isManagingPartner?: boolean;
  isHrManager?: boolean;
  isAdminFinanceAssistant?: boolean;
}

export interface LeaveForwardHistoryEntry {
  fromName: string;
  fromEmail?: string | null;
  toName: string;
  toEmail?: string | null;
  note?: string | null;
  at: string;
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
  forwardedById?: string | null;
  forwardedByUserId?: string | null;
  forwardedByEmployeeId?: string | null;
  forwardedByEmail?: string | null;
  forwardedByName?: string | null;
  forwardedAt?: string | null;
  forwardedNote?: string | null;
  forwardHistory?: LeaveForwardHistoryEntry[] | null;
  directFinalApproval?: boolean;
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
export const LEAVE_NOTIF_READ_KEYS_STORAGE_KEY = 'mk_leave_notif_read_keys_v1';
export const LEAVE_WORKFLOW_UPDATED_EVENT = 'mk_leave_workflow_updated';
export const LEAVE_STATUS_CHANGED_EVENT = 'mk_leave_status_changed';
export const LEAVE_META_MARKER = '[MK_LEAVE_META]:';
export const LIVE_LEAVES_SNAPSHOT_STORAGE_KEY = 'mk_leave_requests_live_cache_v1';

const LOCAL_LEAVES_STORAGE_KEYS = [
  'mk_staff_leave_requests_v1',
  'mk_clio_quick_leave_requests_v1',
];

let memoryLiveLeaveRequestsSnapshot: { items: Record<string, any>[]; savedAt: number } | null = null;
const LIVE_LEAVES_SNAPSHOT_MAX_AGE_MS = 10 * 60 * 1000;

export function readCachedLeaveRequestsSnapshot(
  maxAgeMs: number = LIVE_LEAVES_SNAPSHOT_MAX_AGE_MS
): Record<string, any>[] {
  if (
    memoryLiveLeaveRequestsSnapshot &&
    Date.now() - memoryLiveLeaveRequestsSnapshot.savedAt <= maxAgeMs
  ) {
    return memoryLiveLeaveRequestsSnapshot.items;
  }
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(LIVE_LEAVES_SNAPSHOT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.items)) return [];
    if (typeof parsed.savedAt === 'number' && Date.now() - parsed.savedAt > maxAgeMs) {
      return [];
    }
    memoryLiveLeaveRequestsSnapshot = {
      items: parsed.items,
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now(),
    };
    return parsed.items;
  } catch {
    return [];
  }
}

function writeCachedLeaveRequestsSnapshot(items: Record<string, any>[]): void {
  const payload = { items, savedAt: Date.now() };
  memoryLiveLeaveRequestsSnapshot = payload;
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(LIVE_LEAVES_SNAPSHOT_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage quota errors
  }
}

function cleanToken(v?: string | null): string {
  return String(v || '').trim().toLowerCase();
}

/**
 * Extracts a canonical calendar `YYYY-MM-DD` string from date-only strings,
 * PocketBase timestamps (including non-midnight UTC timestamps representing EAT midnight),
 * or `Date` values without timezone day-shift bugs.
 */
export function normalizeLeaveCalendarDate(raw?: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return '';
    // Non-midnight timestamp with explicit timezone offset (e.g. "2026-12-02 21:00:00.000Z" = "2026-12-03 00:00 EAT")
    const tzTimestamp = trimmed.match(
      /^(\d{4}-\d{2}-\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i
    );
    if (tzTimestamp) {
      const hh = Number(tzTimestamp[2]);
      const mm = Number(tzTimestamp[3]);
      const ss = Number(tzTimestamp[4] || 0);
      const zone = tzTimestamp[5].toUpperCase();
      // Midnight UTC (00:00:00Z) is how PocketBase stores date-only strings; preserve the calendar date directly
      if (zone === 'Z' && hh === 0 && mm === 0 && ss === 0) {
        return tzTimestamp[1];
      }
      const isoForDate = trimmed.includes('T') ? trimmed : trimmed.replace(' ', 'T');
      const parsed = new Date(isoForDate);
      if (!Number.isNaN(parsed.getTime())) {
        const eatIso = formatCalendarIsoDate(extractBirthDateParts(parsed));
        if (eatIso) return eatIso;
      }
    }
  }
  const parts = extractBirthDateParts(raw);
  const iso = formatCalendarIsoDate(parts);
  if (iso) return iso;
  const fallback = String(raw).trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(fallback) ? fallback : '';
}

/**
 * Resolves canonical start, end, and optional explicit return-to-duty ISO dates
 * across PocketBase/local leave field variants (`start_date`/`from_date`, `end_date`/`to_date`/`return_date`).
 */
export function resolveLeaveDateRange(row?: Record<string, any> | null): {
  startDate: string;
  endDate: string;
  explicitReturnDate: string | null;
} {
  if (!row || typeof row !== 'object') {
    return { startDate: '', endDate: '', explicitReturnDate: null };
  }
  const startDate = normalizeLeaveCalendarDate(
    row.start_date ||
      row.startDate ||
      row.from_date ||
      row.fromDate ||
      row.leave_start_date ||
      row.date_from
  );
  const rawEndDate = normalizeLeaveCalendarDate(
    row.end_date ||
      row.endDate ||
      row.to_date ||
      row.toDate ||
      row.leave_end_date ||
      row.date_to
  );
  const rawReturnDate = normalizeLeaveCalendarDate(
    row.return_date || row.returnDate || row.resumption_date || row.resumptionDate
  );

  let endDate = rawEndDate || rawReturnDate || startDate;
  if (startDate && endDate && endDate < startDate) {
    endDate = startDate;
  }

  // Only treat `return_date` as an explicit return-to-duty date when it is strictly after `endDate`
  const explicitReturnDate =
    rawReturnDate && endDate && rawReturnDate > endDate ? rawReturnDate : null;

  return { startDate, endDate, explicitReturnDate };
}

/**
 * Single source of truth for working-day counts on any leave record.
 * Always computes Uganda working days from canonical `start_date`/`from_date` and
 * `end_date`/`to_date`/`return_date` whenever valid dates exist, overriding missing,
 * zero, or stale `days_count`/`days` values.
 */
export function resolveLeaveWorkingDays(
  row?: Record<string, any> | null,
  configuredHolidays?: PublicHolidayConfig[]
): number {
  if (!row || typeof row !== 'object') return 0;
  const { startDate, endDate } = resolveLeaveDateRange(row);
  if (startDate && endDate) {
    return calculateUgandaWorkingDays(startDate, endDate, configuredHolidays);
  }
  const stored = Number(
    row.days_count ?? row.daysCount ?? row.counted_working_days ?? row.requested_working_days ?? row.days ?? 0
  );
  return Number.isFinite(stored) && stored > 0 ? Math.round(stored) : 0;
}

/**
 * Single source of truth for working-day counts occurring strictly inside `targetYear`.
 */
export function resolveLeaveWorkingDaysInYear(
  row?: Record<string, any> | null,
  targetYear?: number,
  configuredHolidays?: PublicHolidayConfig[]
): number {
  if (!row || typeof row !== 'object') return 0;
  const { startDate, endDate } = resolveLeaveDateRange(row);
  if (!startDate || !endDate) return 0;
  return calculateWorkingDaysInYear(startDate, endDate, targetYear, configuredHolidays);
}

export function extractCleanLeaveReason(rawReason?: string | null): string {
  const text = String(rawReason || '');
  const idx = text.indexOf(LEAVE_META_MARKER);
  if (idx === -1) return text.trim();
  return text.slice(0, idx).trim();
}

function extractBalancedJsonObject(input: string): string | null {
  const startIdx = input.indexOf('{');
  if (startIdx === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = startIdx; i < input.length; i += 1) {
    const ch = input[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return input.slice(startIdx, i + 1);
      }
    }
  }
  return null;
}

function parseEmbeddedLeaveMeta(rawInput?: any): Partial<LeaveWorkflowMetadata> | null {
  if (!rawInput) return null;
  if (typeof rawInput === 'object' && !Array.isArray(rawInput)) {
    return mapCompactOrFullMeta(rawInput);
  }
  const text = String(rawInput).trim();
  if (!text) return null;
  const markerIdx = text.lastIndexOf(LEAVE_META_MARKER);
  let jsonPart = '';
  if (markerIdx !== -1) {
    jsonPart = text.slice(markerIdx + LEAVE_META_MARKER.length).trim();
  } else if (text.startsWith('{') && text.endsWith('}')) {
    jsonPart = text;
  } else {
    return null;
  }
  const tryParse = (candidate: string): Partial<LeaveWorkflowMetadata> | null => {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return mapCompactOrFullMeta(parsed);
      }
    } catch {
      // ignore malformed json
    }
    return null;
  };
  const direct = tryParse(jsonPart);
  if (direct) return direct;
  const balanced = extractBalancedJsonObject(jsonPart);
  return balanced ? tryParse(balanced) : null;
}

function getStageProgressionRank(stage?: string | null): number {
  const s = cleanToken(stage);
  if (s === 'cancelled' || s === 'canceled' || s === 'withdrawn') return 4;
  if (s === 'rejected' || s === 'declined' || s === 'denied') return 4;
  if (s === 'approved' || s === 'final_approved' || s === 'final approved') return 4;
  if (s === 'awaiting_final_approval' || s === 'awaiting final approval') return 2;
  if (s === 'level1_approved' || s === 'level 1 approved') return 1;
  if (s === 'pending_level1' || s === 'pending') return 0;
  return -1;
}

function extractBestEmbeddedLeaveMeta(
  row?: Record<string, any> | null
): Partial<LeaveWorkflowMetadata> | null {
  if (!row || typeof row !== 'object') return null;
  const candidates = [
    parseEmbeddedLeaveMeta(row.reason),
    parseEmbeddedLeaveMeta(row.notes),
    parseEmbeddedLeaveMeta(row.workflow_meta),
  ].filter(Boolean) as Partial<LeaveWorkflowMetadata>[];
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];

  // Merge all embedded sources, ensuring the most progressed workflow stage wins
  candidates.sort(
    (a, b) => getStageProgressionRank(a.workflowStage) - getStageProgressionRank(b.workflowStage)
  );
  const merged: Partial<LeaveWorkflowMetadata> = {};
  for (const cand of candidates) {
    for (const [k, v] of Object.entries(cand)) {
      if (v !== undefined && v !== null && v !== '') {
        (merged as any)[k] = v;
      }
    }
  }
  return merged;
}

function mapCompactOrFullMeta(raw: Record<string, any>): Partial<LeaveWorkflowMetadata> {
  if ('workflowStage' in raw || 'level1ApproverEmail' in raw || 'finalApproverEmail' in raw) {
    return raw as Partial<LeaveWorkflowMetadata>;
  }
  const parsedForwardHistory: LeaveForwardHistoryEntry[] | undefined = Array.isArray(raw.fh)
    ? raw.fh
        .map((entry: any) => ({
          fromName: String(entry?.fn || entry?.fromName || '').trim(),
          fromEmail: entry?.fe ?? entry?.fromEmail ?? null,
          toName: String(entry?.tn || entry?.toName || '').trim(),
          toEmail: entry?.te ?? entry?.toEmail ?? null,
          note: entry?.nt ?? entry?.note ?? null,
          at: String(entry?.at || '').trim(),
        }))
        .filter((e: LeaveForwardHistoryEntry) => Boolean(e.fromName || e.toName))
    : undefined;
  return {
    ...(raw.st ? { workflowStage: raw.st } : {}),
    ...(raw.ru !== undefined ? { requesterUserId: raw.ru } : {}),
    ...(raw.re !== undefined ? { requesterEmployeeId: raw.re } : {}),
    ...(raw.rem !== undefined ? { requesterEmail: raw.rem } : {}),
    ...(raw.rn !== undefined ? { requesterName: raw.rn } : {}),
    ...(raw.l1i !== undefined ? { level1ApproverId: raw.l1i } : {}),
    ...(raw.l1u !== undefined ? { level1ApproverUserId: raw.l1u } : {}),
    ...(raw.l1e !== undefined ? { level1ApproverEmployeeId: raw.l1e } : {}),
    ...(raw.l1em !== undefined ? { level1ApproverEmail: raw.l1em } : {}),
    ...(raw.l1n !== undefined ? { level1ApproverName: raw.l1n } : {}),
    ...(raw.l1d !== undefined ? { level1Decision: raw.l1d } : {}),
    ...(raw.l1nt !== undefined ? { level1Note: raw.l1nt } : {}),
    ...(raw.l1at !== undefined ? { level1DecidedAt: raw.l1at } : {}),
    ...(raw.frt !== undefined ? { finalRouteType: raw.frt } : {}),
    ...(raw.fi !== undefined ? { finalApproverId: raw.fi } : {}),
    ...(raw.fu !== undefined ? { finalApproverUserId: raw.fu } : {}),
    ...(raw.fe !== undefined ? { finalApproverEmployeeId: raw.fe } : {}),
    ...(raw.fem !== undefined ? { finalApproverEmail: raw.fem } : {}),
    ...(raw.fn !== undefined ? { finalApproverName: raw.fn } : {}),
    ...(raw.px !== undefined ? { actingOnBehalfOfPartner: Boolean(raw.px) } : {}),
    ...(raw.fbi !== undefined ? { forwardedById: raw.fbi } : {}),
    ...(raw.fbu !== undefined ? { forwardedByUserId: raw.fbu } : {}),
    ...(raw.fbe !== undefined ? { forwardedByEmployeeId: raw.fbe } : {}),
    ...(raw.fbem !== undefined ? { forwardedByEmail: raw.fbem } : {}),
    ...(raw.fbn !== undefined ? { forwardedByName: raw.fbn } : {}),
    ...(raw.fbat !== undefined ? { forwardedAt: raw.fbat } : {}),
    ...(raw.fbnt !== undefined ? { forwardedNote: raw.fbnt } : {}),
    ...(parsedForwardHistory && parsedForwardHistory.length > 0
      ? { forwardHistory: parsedForwardHistory }
      : {}),
    ...(raw.dfa !== undefined ? { directFinalApproval: Boolean(raw.dfa) } : {}),
    ...(raw.fd !== undefined ? { finalDecision: raw.fd } : {}),
    ...(raw.fnt !== undefined ? { finalNote: raw.fnt } : {}),
    ...(raw.fat !== undefined ? { finalDecidedAt: raw.fat } : {}),
    ...(raw.rr !== undefined ? { rejectionReason: raw.rr } : {}),
    ...(raw.rb !== undefined ? { rejectedBy: raw.rb } : {}),
    ...(raw.rs !== undefined ? { rejectedStage: raw.rs } : {}),
    ...(raw.cr !== undefined ? { cancellationReason: raw.cr } : {}),
    ...(raw.cb !== undefined ? { cancelledBy: raw.cb } : {}),
    ...(raw.ca !== undefined ? { cancelledAt: raw.ca } : {}),
    ...(raw.rwd !== undefined ? { requestedWorkingDays: raw.rwd } : {}),
    ...(raw.cwd !== undefined ? { countedWorkingDays: raw.cwd } : {}),
  };
}

function serializeCompactLeaveMeta(meta: Partial<LeaveWorkflowMetadata>): string {
  const compactForwardHistory =
    Array.isArray(meta.forwardHistory) && meta.forwardHistory.length > 0
      ? meta.forwardHistory.slice(-5).map((entry) => ({
          fn: String(entry.fromName || '').slice(0, 80),
          ...(entry.fromEmail ? { fe: String(entry.fromEmail).toLowerCase().slice(0, 80) } : {}),
          tn: String(entry.toName || '').slice(0, 80),
          ...(entry.toEmail ? { te: String(entry.toEmail).toLowerCase().slice(0, 80) } : {}),
          ...(entry.note ? { nt: String(entry.note).slice(0, 160) } : {}),
          at: entry.at,
        }))
      : undefined;
  const payload: Record<string, any> = {
    v: 1,
    ...(meta.workflowStage ? { st: meta.workflowStage } : {}),
    ...(meta.requesterUserId ? { ru: meta.requesterUserId } : {}),
    ...(meta.requesterEmployeeId ? { re: meta.requesterEmployeeId } : {}),
    ...(meta.requesterEmail ? { rem: String(meta.requesterEmail).toLowerCase() } : {}),
    ...(meta.requesterName ? { rn: meta.requesterName } : {}),
    ...(meta.level1ApproverId ? { l1i: meta.level1ApproverId } : {}),
    ...(meta.level1ApproverUserId ? { l1u: meta.level1ApproverUserId } : {}),
    ...(meta.level1ApproverEmployeeId ? { l1e: meta.level1ApproverEmployeeId } : {}),
    ...(meta.level1ApproverEmail ? { l1em: String(meta.level1ApproverEmail).toLowerCase() } : {}),
    ...(meta.level1ApproverName ? { l1n: meta.level1ApproverName } : {}),
    ...(meta.level1Decision ? { l1d: meta.level1Decision } : {}),
    ...(meta.level1Note ? { l1nt: String(meta.level1Note).slice(0, 300) } : {}),
    ...(meta.level1DecidedAt ? { l1at: meta.level1DecidedAt } : {}),
    ...(meta.finalRouteType ? { frt: meta.finalRouteType } : {}),
    ...(meta.finalApproverId ? { fi: meta.finalApproverId } : {}),
    ...(meta.finalApproverUserId ? { fu: meta.finalApproverUserId } : {}),
    ...(meta.finalApproverEmployeeId ? { fe: meta.finalApproverEmployeeId } : {}),
    ...(meta.finalApproverEmail ? { fem: String(meta.finalApproverEmail).toLowerCase() } : {}),
    ...(meta.finalApproverName ? { fn: meta.finalApproverName } : {}),
    ...(meta.actingOnBehalfOfPartner ? { px: 1 } : {}),
    ...(meta.forwardedById ? { fbi: meta.forwardedById } : {}),
    ...(meta.forwardedByUserId ? { fbu: meta.forwardedByUserId } : {}),
    ...(meta.forwardedByEmployeeId ? { fbe: meta.forwardedByEmployeeId } : {}),
    ...(meta.forwardedByEmail ? { fbem: String(meta.forwardedByEmail).toLowerCase() } : {}),
    ...(meta.forwardedByName ? { fbn: meta.forwardedByName } : {}),
    ...(meta.forwardedAt ? { fbat: meta.forwardedAt } : {}),
    ...(meta.forwardedNote ? { fbnt: String(meta.forwardedNote).slice(0, 300) } : {}),
    ...(compactForwardHistory ? { fh: compactForwardHistory } : {}),
    ...(meta.directFinalApproval ? { dfa: 1 } : {}),
    ...(meta.finalDecision ? { fd: meta.finalDecision } : {}),
    ...(meta.finalNote ? { fnt: String(meta.finalNote).slice(0, 300) } : {}),
    ...(meta.finalDecidedAt ? { fat: meta.finalDecidedAt } : {}),
    ...(meta.rejectionReason ? { rr: String(meta.rejectionReason).slice(0, 300) } : {}),
    ...(meta.rejectedBy ? { rb: meta.rejectedBy } : {}),
    ...(meta.rejectedStage ? { rs: meta.rejectedStage } : {}),
    ...(meta.cancellationReason ? { cr: String(meta.cancellationReason).slice(0, 300) } : {}),
    ...(meta.cancelledBy ? { cb: meta.cancelledBy } : {}),
    ...(meta.cancelledAt ? { ca: meta.cancelledAt } : {}),
    ...(meta.requestedWorkingDays != null ? { rwd: meta.requestedWorkingDays } : {}),
    ...(meta.countedWorkingDays != null ? { cwd: meta.countedWorkingDays } : {}),
  };
  return JSON.stringify(payload);
}

export function normalizeLeaveRecord<T extends Record<string, any>>(
  row: T,
  configuredHolidays?: PublicHolidayConfig[]
): T {
  if (!row || typeof row !== 'object') return row;
  const embedded = extractBestEmbeddedLeaveMeta(row);
  const cleanReason = extractCleanLeaveReason(row.reason);
  const { startDate, endDate } = resolveLeaveDateRange(row);
  const computedWorkingDays =
    startDate && endDate
      ? calculateUgandaWorkingDays(startDate, endDate, configuredHolidays)
      : 0;
  const existingDaysCount = Number(row.days_count ?? row.daysCount ?? 0);
  const existingDays = Number(row.days ?? 0);
  const effectiveWorkingDays =
    computedWorkingDays > 0
      ? computedWorkingDays
      : Number.isFinite(existingDaysCount) && existingDaysCount > 0
      ? Math.round(existingDaysCount)
      : Number.isFinite(existingDays) && existingDays > 0
      ? Math.round(existingDays)
      : 0;

  const datePatch: Record<string, any> = {
    ...(startDate && String(row.start_date || '').trim() !== startDate ? { start_date: startDate } : {}),
    ...(endDate && String(row.end_date || '').trim() !== endDate ? { end_date: endDate } : {}),
    ...(startDate && !row.from_date ? { from_date: startDate } : {}),
    ...(endDate && !row.return_date ? { return_date: endDate } : {}),
    ...(effectiveWorkingDays > 0 &&
    (existingDaysCount !== effectiveWorkingDays || existingDays !== effectiveWorkingDays)
      ? {
          days_count: effectiveWorkingDays,
          days: effectiveWorkingDays,
        }
      : effectiveWorkingDays > 0 && (row.days_count === undefined || row.days_count === null || row.days_count === 0)
      ? {
          days_count: effectiveWorkingDays,
          days: effectiveWorkingDays,
        }
      : {}),
  };
  if (!embedded) {
    if (cleanReason !== String(row.reason || '').trim() || Object.keys(datePatch).length > 0) {
      return { ...row, ...datePatch, reason: cleanReason } as T;
    }
    return row;
  }
  const rawStatus = cleanToken(row.status);
  const explicitRowStage = cleanToken(row.workflow_stage || row.workflowStage);
  const embeddedStage = cleanToken(embedded.workflowStage);
  const isApprovedStatus =
    rawStatus === 'approved' ||
    rawStatus === 'final approved' ||
    rawStatus === 'final_approved' ||
    rawStatus === 'active' ||
    rawStatus === 'on leave';
  // Never let a stale embedded intermediate stage overwrite an authoritative Approved DB status
  const mergedStage =
    explicitRowStage ||
    (isApprovedStatus &&
    (embeddedStage === 'pending_level1' ||
      embeddedStage === 'level1_approved' ||
      embeddedStage === 'awaiting_final_approval')
      ? 'approved'
      : embedded.workflowStage);
  return {
    ...row,
    ...datePatch,
    reason: cleanReason,
    ...(mergedStage ? { workflow_stage: mergedStage } : {}),
    requester_user_id: row.requester_user_id ?? embedded.requesterUserId ?? null,
    requester_employee_id: row.requester_employee_id ?? embedded.requesterEmployeeId ?? null,
    requester_email: row.requester_email ?? embedded.requesterEmail ?? null,
    requester_name: row.requester_name ?? embedded.requesterName ?? null,
    level1_approver_id: row.level1_approver_id ?? embedded.level1ApproverId ?? null,
    level1_approver_user_id: row.level1_approver_user_id ?? embedded.level1ApproverUserId ?? null,
    level1_approver_employee_id:
      row.level1_approver_employee_id ?? embedded.level1ApproverEmployeeId ?? null,
    level1_approver_email: row.level1_approver_email ?? embedded.level1ApproverEmail ?? null,
    level1_approver_name: row.level1_approver_name ?? embedded.level1ApproverName ?? null,
    level1_decision: row.level1_decision ?? embedded.level1Decision ?? null,
    level1_note: row.level1_note ?? embedded.level1Note ?? null,
    level1_decided_at: row.level1_decided_at ?? embedded.level1DecidedAt ?? null,
    final_route_type: row.final_route_type ?? embedded.finalRouteType ?? null,
    final_approver_id: row.final_approver_id ?? embedded.finalApproverId ?? null,
    final_approver_user_id: row.final_approver_user_id ?? embedded.finalApproverUserId ?? null,
    final_approver_employee_id:
      row.final_approver_employee_id ?? embedded.finalApproverEmployeeId ?? null,
    final_approver_email: row.final_approver_email ?? embedded.finalApproverEmail ?? null,
    final_approver_name: row.final_approver_name ?? embedded.finalApproverName ?? null,
    acting_on_behalf_of_partner:
      row.acting_on_behalf_of_partner ?? embedded.actingOnBehalfOfPartner ?? false,
    forwarded_by_id: row.forwarded_by_id ?? embedded.forwardedById ?? null,
    forwarded_by_user_id: row.forwarded_by_user_id ?? embedded.forwardedByUserId ?? null,
    forwarded_by_employee_id: row.forwarded_by_employee_id ?? embedded.forwardedByEmployeeId ?? null,
    forwarded_by_email: row.forwarded_by_email ?? embedded.forwardedByEmail ?? null,
    forwarded_by_name: row.forwarded_by_name ?? embedded.forwardedByName ?? null,
    forwarded_at: row.forwarded_at ?? embedded.forwardedAt ?? null,
    forwarded_note: row.forwarded_note ?? embedded.forwardedNote ?? null,
    forward_history: row.forward_history ?? embedded.forwardHistory ?? null,
    direct_final_approval: row.direct_final_approval ?? embedded.directFinalApproval ?? false,
    final_decision: row.final_decision ?? embedded.finalDecision ?? null,
    final_note: row.final_note ?? embedded.finalNote ?? null,
    final_decided_at: row.final_decided_at ?? embedded.finalDecidedAt ?? null,
    rejection_reason: row.rejection_reason ?? embedded.rejectionReason ?? null,
    rejected_by: row.rejected_by ?? embedded.rejectedBy ?? null,
    rejected_stage: row.rejected_stage ?? embedded.rejectedStage ?? null,
    cancellation_reason: row.cancellation_reason ?? embedded.cancellationReason ?? null,
    cancelled_by: row.cancelled_by ?? embedded.cancelledBy ?? null,
    cancelled_at: row.cancelled_at ?? embedded.cancelledAt ?? null,
    requested_working_days:
      effectiveWorkingDays > 0
        ? effectiveWorkingDays
        : row.requested_working_days ?? embedded.requestedWorkingDays ?? null,
    counted_working_days:
      effectiveWorkingDays > 0
        ? effectiveWorkingDays
        : row.counted_working_days ?? embedded.countedWorkingDays ?? null,
    ...(effectiveWorkingDays > 0
      ? {
          days_count: effectiveWorkingDays,
          days: effectiveWorkingDays,
        }
      : {}),
  } as T;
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
  const embedded = extractBestEmbeddedLeaveMeta(row);
  const explicitColumnStage = cleanToken(row?.workflow_stage || row?.workflowStage);
  const embeddedStage = cleanToken(embedded?.workflowStage);
  const rowStage =
    getStageProgressionRank(embeddedStage) > getStageProgressionRank(explicitColumnStage)
      ? embeddedStage
      : explicitColumnStage || embeddedStage;
  const metaStage = cleanToken(meta?.workflowStage);
  const rawStatus = cleanToken(row?.status);
  const finalDecision = cleanToken(
    row?.final_decision || embedded?.finalDecision || meta?.finalDecision
  );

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
    rawStatus !== 'final approved' &&
    rawStatus !== 'final_approved' &&
    rawStatus !== 'active' &&
    rawStatus !== 'on leave'
  ) {
    return 'cancelled';
  }

  // 2. Explicit terminal PocketBase row statuses / final decisions take precedence over stale pending cache
  const isApprovedRowStage =
    rowStage === 'approved' || rowStage === 'final_approved' || rowStage === 'final approved';
  const isApprovedRawStatus =
    rawStatus === 'approved' ||
    rawStatus === 'final approved' ||
    rawStatus === 'final_approved' ||
    rawStatus === 'active' ||
    rawStatus === 'on leave';
  if (
    isApprovedRowStage ||
    finalDecision === 'approved' ||
    (isApprovedRawStatus &&
      explicitColumnStage !== 'level1_approved' &&
      explicitColumnStage !== 'awaiting_final_approval')
  ) {
    return 'approved';
  }
  if (
    rowStage === 'rejected' ||
    rowStage === 'declined' ||
    finalDecision === 'rejected' ||
    rawStatus === 'rejected' ||
    rawStatus === 'declined' ||
    rawStatus === 'denied'
  ) {
    return 'rejected';
  }

  // 3. Explicit multi-stage workflow states from row or metadata (prefer more progressed stage)
  const stageCandidate =
    getStageProgressionRank(metaStage) > getStageProgressionRank(rowStage)
      ? metaStage
      : rowStage || metaStage;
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

function matchUnifiedDirectoryMember(
  identity: {
    id?: string | null;
    userId?: string | null;
    employeeId?: string | null;
    email?: string | null;
    name?: string | null;
  } | null | undefined
): UnifiedStaffMember | null {
  if (!identity) return null;
  const cached = readCachedUnifiedDirectory();
  if (!Array.isArray(cached) || cached.length === 0) return null;

  const idSet = new Set(
    [identity.id, identity.userId, identity.employeeId]
      .map((v) => cleanToken(v))
      .filter(Boolean)
  );
  const emailNorm = cleanToken(identity.email);
  const nameNorm = cleanToken(identity.name);

  if (idSet.size > 0) {
    const byId = cached.find(
      (m) =>
        (m.id && idSet.has(cleanToken(m.id))) ||
        (m.userId && idSet.has(cleanToken(m.userId))) ||
        (m.employeeId && idSet.has(cleanToken(m.employeeId)))
    );
    if (byId) return byId;
  }
  if (emailNorm) {
    const byEmail = cached.find((m) => cleanToken(m.email) === emailNorm);
    if (byEmail) return byEmail;
  }
  if (nameNorm && nameNorm.split(/\s+/).length >= 2) {
    const byName = cached.find((m) => personNameMatchesStrict(m.fullName, identity.name));
    if (byName) return byName;
  }
  return null;
}

export function enrichLeaveActorIdentity<T extends LeaveActorIdentity>(
  actor?: T | null
): T | null {
  if (!actor) return null;
  const pbRecord = (pb?.authStore?.record as Record<string, any> | null) || null;
  const pbId = cleanToken(pbRecord?.id);
  const pbEmail = cleanToken(pbRecord?.email);
  const actorEmail = cleanToken(actor.email);
  const actorId = cleanToken(actor.id);
  const actorUserId = cleanToken(actor.userId);
  const isCurrentSessionUser = Boolean(
    pbRecord &&
      ((pbEmail && actorEmail && pbEmail === actorEmail) ||
        (pbId && ((actorId && pbId === actorId) || (actorUserId && pbId === actorUserId))))
  );

  const matched = matchUnifiedDirectoryMember({
    id: actor.id || (isCurrentSessionUser ? pbRecord?.id : null),
    userId: actor.userId || (isCurrentSessionUser ? pbRecord?.id : null),
    employeeId: actor.employeeId || (isCurrentSessionUser ? pbRecord?.employee_id : null),
    email: actor.email || (isCurrentSessionUser ? pbRecord?.email : null),
    name: actor.name || (isCurrentSessionUser ? pbRecord?.full_name || pbRecord?.name : null),
  });

  if (!matched && !isCurrentSessionUser) return actor;

  const enriched: Record<string, any> = {
    ...actor,
    id: actor.id || matched?.userId || matched?.id || (isCurrentSessionUser ? pbRecord?.id : null) || null,
    userId:
      actor.userId ||
      matched?.userId ||
      (isCurrentSessionUser ? pbRecord?.id : null) ||
      (actor.id && isValidPocketBaseId(String(actor.id)) ? actor.id : null) ||
      null,
    employeeId:
      actor.employeeId ||
      matched?.employeeId ||
      matched?.id ||
      (isCurrentSessionUser ? pbRecord?.employee_id || pbRecord?.employeeId : null) ||
      null,
    email: actor.email || matched?.email || (isCurrentSessionUser ? pbRecord?.email : null) || null,
    name:
      actor.name ||
      matched?.fullName ||
      (isCurrentSessionUser ? pbRecord?.full_name || pbRecord?.name : null) ||
      null,
    role:
      actor.role ||
      matched?.role ||
      (isCurrentSessionUser ? pbRecord?.role : null) ||
      null,
    roleId:
      actor.roleId ||
      (actor as any).role_id ||
      matched?.roleId ||
      (isCurrentSessionUser ? pbRecord?.role_id || pbRecord?.roleId : null) ||
      null,
    roleTitle:
      actor.roleTitle ||
      (actor as any).role_title ||
      matched?.roleTitle ||
      matched?.jobTitle ||
      (isCurrentSessionUser ? pbRecord?.role_title || pbRecord?.roleTitle || pbRecord?.job_title : null) ||
      null,
    jobTitle:
      actor.jobTitle ||
      (actor as any).job_title ||
      matched?.jobTitle ||
      (isCurrentSessionUser ? pbRecord?.job_title || pbRecord?.jobTitle : null) ||
      null,
  };

  const hasCanApprove = Boolean(
    (actor as any).canApproveLeave ||
      (actor as any).can_approve_leave ||
      matched?.canApproveLeave ||
      (isCurrentSessionUser && (pbRecord?.can_approve_leave || pbRecord?.canApproveLeave))
  );
  if ('canApproveLeave' in enriched || matched?.canApproveLeave || hasCanApprove) {
    enriched.canApproveLeave = hasCanApprove;
  }
  if ('isLevel1Approver' in enriched || matched?.isLevel1Approver || hasCanApprove) {
    enriched.isLevel1Approver = Boolean(
      (actor as any).isLevel1Approver ||
        matched?.isLevel1Approver ||
        hasCanApprove ||
        (isCurrentSessionUser && (pbRecord?.is_level1_approver || pbRecord?.isLevel1Approver))
    );
  }
  if ('isLevel2Approver' in enriched || matched?.isLevel2Approver || hasCanApprove) {
    enriched.isLevel2Approver = Boolean(
      (actor as any).isLevel2Approver ||
        matched?.isLevel2Approver ||
        hasCanApprove ||
        (isCurrentSessionUser && (pbRecord?.is_level2_approver || pbRecord?.isLevel2Approver))
    );
  }
  if ('isFinalApprover' in enriched || matched?.isFinalApprover || hasCanApprove) {
    enriched.isFinalApprover = Boolean(
      (actor as any).isFinalApprover ||
        matched?.isFinalApprover ||
        hasCanApprove ||
        (isCurrentSessionUser && (pbRecord?.is_final_approver || pbRecord?.isFinalApprover))
    );
  }

  return enriched as T;
}

export function buildInitialLeaveSubmissionPayload(params: {
  reason?: string | null;
  cleanReason?: string | null;
  requester: LeaveActorIdentity;
  level1Approver?: CleanApproverOption | UnifiedStaffMember | LeaveActorIdentity | null;
  workingDays?: number | null;
}): {
  embeddedReason: string;
  approvedBy: string | null;
  approvedByPbId: string | null;
  compactMeta: LeaveWorkflowMetadata | null;
} {
  const cleanReason = extractCleanLeaveReason(params.cleanReason ?? params.reason);
  if (!params.level1Approver) {
    return {
      embeddedReason: cleanReason,
      approvedBy: null,
      approvedByPbId: null,
      compactMeta: null,
    };
  }

  const approverMember =
    'member' in params.level1Approver ? params.level1Approver.member : null;
  const rawApproverId =
    approverMember?.id ||
    ('id' in params.level1Approver ? params.level1Approver.id : null) ||
    null;
  const rawApproverUserId =
    approverMember?.userId ||
    ('userId' in params.level1Approver ? params.level1Approver.userId : null) ||
    null;
  const rawApproverEmpId =
    approverMember?.employeeId ||
    ('employeeId' in params.level1Approver ? params.level1Approver.employeeId : null) ||
    null;
  const rawApproverEmail =
    approverMember?.email ||
    ('email' in params.level1Approver ? params.level1Approver.email : null) ||
    null;
  const rawApproverName =
    approverMember?.fullName ||
    ('label' in params.level1Approver ? params.level1Approver.label : null) ||
    ('name' in params.level1Approver ? params.level1Approver.name : null) ||
    'Designated Approver';

  const matchedDir = matchUnifiedDirectoryMember({
    id: rawApproverId,
    userId: rawApproverUserId,
    employeeId: rawApproverEmpId,
    email: rawApproverEmail,
    name: rawApproverName,
  });

  const resolvedApproverEmpId =
    rawApproverEmpId || matchedDir?.employeeId || matchedDir?.id || rawApproverId || null;
  const resolvedApproverUserId =
    (rawApproverUserId && isValidPocketBaseId(String(rawApproverUserId))
      ? String(rawApproverUserId)
      : null) ||
    (matchedDir?.userId && isValidPocketBaseId(String(matchedDir.userId))
      ? String(matchedDir.userId)
      : null) ||
    (rawApproverId &&
    isValidPocketBaseId(String(rawApproverId)) &&
    rawApproverId !== rawApproverEmpId &&
    rawApproverId !== matchedDir?.employeeId
      ? String(rawApproverId)
      : null) ||
    rawApproverUserId ||
    null;
  const resolvedApproverEmail = rawApproverEmail || matchedDir?.email || null;
  const resolvedApproverName =
    rawApproverName && rawApproverName !== 'Designated Approver'
      ? rawApproverName
      : matchedDir?.fullName || rawApproverName;

  const matchedRequesterDir = matchUnifiedDirectoryMember(params.requester);
  const compactMeta: LeaveWorkflowMetadata = {
    leaveId: 'pending',
    workflowStage: 'pending_level1',
    requesterUserId:
      params.requester.userId ||
      matchedRequesterDir?.userId ||
      params.requester.id ||
      null,
    requesterEmployeeId:
      params.requester.employeeId ||
      matchedRequesterDir?.employeeId ||
      params.requester.id ||
      null,
    requesterEmail: params.requester.email || matchedRequesterDir?.email || null,
    requesterName: params.requester.name || matchedRequesterDir?.fullName || null,
    level1ApproverId: rawApproverId || resolvedApproverUserId || resolvedApproverEmpId,
    level1ApproverUserId: resolvedApproverUserId,
    level1ApproverEmployeeId: resolvedApproverEmpId,
    level1ApproverEmail: resolvedApproverEmail,
    level1ApproverName: resolvedApproverName,
    requestedWorkingDays: params.workingDays ?? null,
  };

  const serialized = serializeCompactLeaveMeta(compactMeta);
  const embeddedReason = cleanReason
    ? `${cleanReason}\n\n${LEAVE_META_MARKER}${serialized}`
    : `${LEAVE_META_MARKER}${serialized}`;
  const approvedByPbId =
    resolvedApproverUserId && isValidPocketBaseId(String(resolvedApproverUserId))
      ? String(resolvedApproverUserId)
      : null;

  return {
    embeddedReason,
    approvedBy: approvedByPbId,
    approvedByPbId,
    compactMeta,
  };
}

export function getLeaveWorkflowMeta(
  leaveId: string,
  row?: Record<string, any> | null
): LeaveWorkflowMetadata {
  const key = String(leaveId || '').trim();
  const stored = key ? readLeaveWorkflowMetaMap()[key] : undefined;
  const embedded = extractBestEmbeddedLeaveMeta(row);
  const stage = inferStageFromRow(row, stored);

  const rawApprovedById =
    typeof row?.approved_by === 'string' && row.approved_by.trim()
      ? row.approved_by.trim()
      : typeof row?.expand?.approved_by?.id === 'string'
      ? row.expand.approved_by.id.trim()
      : null;
  const expandedApprovedBy =
    row?.expand?.approved_by && typeof row.expand.approved_by === 'object'
      ? row.expand.approved_by
      : null;

  let l1Id =
    row?.level1_approver_id ?? embedded?.level1ApproverId ?? stored?.level1ApproverId ?? null;
  let l1UserId =
    row?.level1_approver_user_id ??
    embedded?.level1ApproverUserId ??
    stored?.level1ApproverUserId ??
    null;
  let l1EmpId =
    row?.level1_approver_employee_id ??
    embedded?.level1ApproverEmployeeId ??
    stored?.level1ApproverEmployeeId ??
    null;
  let l1Email =
    row?.level1_approver_email ??
    embedded?.level1ApproverEmail ??
    stored?.level1ApproverEmail ??
    null;
  let l1Name =
    row?.level1_approver_name ??
    embedded?.level1ApproverName ??
    stored?.level1ApproverName ??
    null;

  let finalId =
    row?.final_approver_id ?? embedded?.finalApproverId ?? stored?.finalApproverId ?? null;
  let finalUserId =
    row?.final_approver_user_id ??
    embedded?.finalApproverUserId ??
    stored?.finalApproverUserId ??
    null;
  let finalEmpId =
    row?.final_approver_employee_id ??
    embedded?.finalApproverEmployeeId ??
    stored?.finalApproverEmployeeId ??
    null;
  let finalEmail =
    row?.final_approver_email ??
    embedded?.finalApproverEmail ??
    stored?.finalApproverEmail ??
    null;
  let finalName =
    row?.final_approver_name ?? embedded?.finalApproverName ?? stored?.finalApproverName ?? null;

  // Fallback to PocketBase native `approved_by` relation when custom level1/final columns were stripped
  if (
    rawApprovedById &&
    !l1Id &&
    !l1UserId &&
    !l1EmpId &&
    !l1Email &&
    (stage === 'pending_level1' || stage === 'level1_approved')
  ) {
    l1Id = rawApprovedById;
    l1UserId = rawApprovedById;
    if (expandedApprovedBy) {
      l1Email = expandedApprovedBy.email || l1Email;
      l1Name = expandedApprovedBy.full_name || expandedApprovedBy.name || l1Name;
    }
  } else if (
    rawApprovedById &&
    !finalId &&
    !finalUserId &&
    !finalEmpId &&
    !finalEmail &&
    stage === 'awaiting_final_approval'
  ) {
    finalId = rawApprovedById;
    finalUserId = rawApprovedById;
    if (expandedApprovedBy) {
      finalEmail = expandedApprovedBy.email || finalEmail;
      finalName = expandedApprovedBy.full_name || expandedApprovedBy.name || finalName;
    }
  }

  // Enrich Level 1 and Final Approver identities from cached Unified Staff Directory
  if (l1Id || l1UserId || l1EmpId || l1Email || l1Name) {
    const matchedL1 = matchUnifiedDirectoryMember({
      id: l1Id,
      userId: l1UserId,
      employeeId: l1EmpId,
      email: l1Email,
      name: l1Name,
    });
    if (matchedL1) {
      l1Id = l1Id || matchedL1.id || matchedL1.userId || matchedL1.employeeId || null;
      l1UserId = l1UserId || matchedL1.userId || null;
      l1EmpId = l1EmpId || matchedL1.employeeId || matchedL1.id || null;
      l1Email = l1Email || matchedL1.email || null;
      l1Name = l1Name || matchedL1.fullName || null;
    }
  }

  if (finalId || finalUserId || finalEmpId || finalEmail || finalName) {
    const matchedFinal = matchUnifiedDirectoryMember({
      id: finalId,
      userId: finalUserId,
      employeeId: finalEmpId,
      email: finalEmail,
      name: finalName,
    });
    if (matchedFinal) {
      finalId = finalId || matchedFinal.id || matchedFinal.userId || matchedFinal.employeeId || null;
      finalUserId = finalUserId || matchedFinal.userId || null;
      finalEmpId = finalEmpId || matchedFinal.employeeId || matchedFinal.id || null;
      finalEmail = finalEmail || matchedFinal.email || null;
      finalName = finalName || matchedFinal.fullName || null;
    }
  }

  return {
    leaveId: key,
    workflowStage: stage,
    requesterUserId:
      row?.requester_user_id ?? embedded?.requesterUserId ?? stored?.requesterUserId ?? row?.user_id ?? null,
    requesterEmployeeId:
      row?.requester_employee_id ??
      embedded?.requesterEmployeeId ??
      stored?.requesterEmployeeId ??
      row?.employee_id ??
      row?.employeeId ??
      null,
    requesterEmail:
      row?.requester_email ??
      embedded?.requesterEmail ??
      stored?.requesterEmail ??
      row?.employeeEmail ??
      row?.employee_email ??
      null,
    requesterName:
      row?.requester_name ??
      embedded?.requesterName ??
      stored?.requesterName ??
      row?.employeeName ??
      row?.employee_name ??
      null,
    level1ApproverId: l1Id,
    level1ApproverUserId: l1UserId,
    level1ApproverEmployeeId: l1EmpId,
    level1ApproverEmail: l1Email,
    level1ApproverName: l1Name,
    level1Decision:
      row?.level1_decision ?? embedded?.level1Decision ?? stored?.level1Decision ?? null,
    level1Note: row?.level1_note ?? embedded?.level1Note ?? stored?.level1Note ?? null,
    level1DecidedAt:
      row?.level1_decided_at ?? embedded?.level1DecidedAt ?? stored?.level1DecidedAt ?? null,
    finalRouteType:
      row?.final_route_type ?? embedded?.finalRouteType ?? stored?.finalRouteType ?? null,
    finalApproverId: finalId,
    finalApproverUserId: finalUserId,
    finalApproverEmployeeId: finalEmpId,
    finalApproverEmail: finalEmail,
    finalApproverName: finalName,
    actingOnBehalfOfPartner: Boolean(
      row?.acting_on_behalf_of_partner ??
        embedded?.actingOnBehalfOfPartner ??
        stored?.actingOnBehalfOfPartner
    ),
    forwardedById:
      row?.forwarded_by_id ?? embedded?.forwardedById ?? stored?.forwardedById ?? null,
    forwardedByUserId:
      row?.forwarded_by_user_id ?? embedded?.forwardedByUserId ?? stored?.forwardedByUserId ?? null,
    forwardedByEmployeeId:
      row?.forwarded_by_employee_id ??
      embedded?.forwardedByEmployeeId ??
      stored?.forwardedByEmployeeId ??
      null,
    forwardedByEmail:
      row?.forwarded_by_email ?? embedded?.forwardedByEmail ?? stored?.forwardedByEmail ?? null,
    forwardedByName:
      row?.forwarded_by_name ?? embedded?.forwardedByName ?? stored?.forwardedByName ?? null,
    forwardedAt: row?.forwarded_at ?? embedded?.forwardedAt ?? stored?.forwardedAt ?? null,
    forwardedNote: row?.forwarded_note ?? embedded?.forwardedNote ?? stored?.forwardedNote ?? null,
    forwardHistory:
      (Array.isArray(row?.forward_history) && row.forward_history.length > 0
        ? row.forward_history
        : Array.isArray(embedded?.forwardHistory) && embedded.forwardHistory.length > 0
        ? embedded.forwardHistory
        : Array.isArray(stored?.forwardHistory) && stored.forwardHistory.length > 0
        ? stored.forwardHistory
        : null) ?? null,
    directFinalApproval: Boolean(
      row?.direct_final_approval ??
        embedded?.directFinalApproval ??
        stored?.directFinalApproval
    ),
    finalDecision: row?.final_decision ?? embedded?.finalDecision ?? stored?.finalDecision ?? null,
    finalNote: row?.final_note ?? embedded?.finalNote ?? stored?.finalNote ?? null,
    finalDecidedAt:
      row?.final_decided_at ?? embedded?.finalDecidedAt ?? stored?.finalDecidedAt ?? null,
    rejectionReason:
      row?.rejection_reason ?? embedded?.rejectionReason ?? stored?.rejectionReason ?? null,
    rejectedBy: row?.rejected_by ?? embedded?.rejectedBy ?? stored?.rejectedBy ?? null,
    rejectedStage: row?.rejected_stage ?? embedded?.rejectedStage ?? stored?.rejectedStage ?? null,
    cancellationReason:
      row?.cancellation_reason ??
      row?.cancellationReason ??
      embedded?.cancellationReason ??
      stored?.cancellationReason ??
      null,
    cancelledBy:
      row?.cancelled_by ?? row?.cancelledBy ?? embedded?.cancelledBy ?? stored?.cancelledBy ?? null,
    cancelledAt:
      row?.cancelled_at ?? row?.cancelledAt ?? embedded?.cancelledAt ?? stored?.cancelledAt ?? null,
    requestedWorkingDays:
      row?.requested_working_days ??
      embedded?.requestedWorkingDays ??
      stored?.requestedWorkingDays ??
      null,
    countedWorkingDays:
      row?.counted_working_days ??
      embedded?.countedWorkingDays ??
      stored?.countedWorkingDays ??
      row?.days ??
      null,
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
  if (rowStage === 'approved' || rowStage === 'final_approved' || rowStage === 'final approved') {
    return true;
  }
  if (
    (s === 'approved' ||
      s === 'final approved' ||
      s === 'final_approved' ||
      s === 'active' ||
      s === 'on leave') &&
    rowStage !== 'level1_approved' &&
    rowStage !== 'awaiting_final_approval'
  ) {
    return true;
  }
  const stage = cleanToken(workflowStage || stored?.workflowStage);
  if (stage === 'approved' || stage === 'final_approved' || stage === 'final approved') return true;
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

/**
 * Evaluates whether a leave request row is fully approved by normalizing embedded
 * `[MK_LEAVE_META]:` metadata, `workflow_stage`, and `status` together.
 */
export function isLeaveFullyApproved(row?: Record<string, any> | null): boolean {
  if (!row || typeof row !== 'object') return false;
  const normalized = normalizeLeaveRecord(row);
  return getLeaveDisplayStatus(normalized).statusBucket === 'Approved';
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
  forwardedByName?: string | null;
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
    forwardedByName,
    projectedRemainingDays,
    updatedRemainingDays,
    declineReason,
    cancellationReason,
    weekendDays,
    excludedHolidays,
    includeExclusions = false,
  } = params;

  const cleanApprover = String(approverName || '').trim();
  const cleanForwardedBy = String(forwardedByName || '').trim();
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
    cleanForwardedBy && cleanApprover
      ? `Forwarded by ${cleanForwardedBy} to ${cleanApprover} for approval${exclusionsSuffix}.`
      : cleanApprover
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

export const RUNNING_LEAVE_BLOCK_NOTE =
  "You can't apply leave while another leave is running.";

/**
 * Checks whether an employee is blocked from applying for or submitting a new leave request
 * because they already have an active Pending Approval request or an Approved / Running leave period.
 */
export function checkActiveLeaveRequestRestriction(params: {
  requester?: LeaveActorIdentity | null;
  leaveRequests?: Array<Record<string, any>> | null;
  staffDirectory?: Array<Record<string, any>> | null;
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

  const todayIso = normalizeLeaveCalendarDate(params.todayIso) || getCurrentEatIsoDate();
  const isSelf = params.isSelf !== false;
  const subjectName = String(params.subjectName || requester.name || 'This employee').trim();

  const requesterIds = new Set<string>();
  [requester.id, requester.userId, requester.employeeId].forEach((v) => {
    const t = cleanToken(v);
    if (t) requesterIds.add(t);
  });
  const requesterEmails = new Set<string>();
  const primaryRequesterEmail = cleanToken(requester.email);
  if (primaryRequesterEmail) requesterEmails.add(primaryRequesterEmail);
  const requesterName = String(requester.name || '').trim();

  // Expand linked userId / employeeId / email via staff directory so records saved under
  // either users.id or employees.id always match the same person.
  const directoryCandidates: Array<Record<string, any>> = [];
  if (Array.isArray(params.staffDirectory) && params.staffDirectory.length > 0) {
    directoryCandidates.push(...params.staffDirectory);
  }
  const cachedDir = readCachedUnifiedDirectory();
  if (Array.isArray(cachedDir) && cachedDir.length > 0) {
    directoryCandidates.push(...cachedDir);
  }
  for (const member of directoryCandidates) {
    if (!member || typeof member !== 'object') continue;
    const memberIds = [
      member.id,
      member.userId,
      member.user_id,
      member.employeeId,
      member.employee_id,
      member.staffId,
    ]
      .map(cleanToken)
      .filter(Boolean);
    const memberEmail = cleanToken(member.email);
    const memberName = String(member.fullName || member.full_name || member.name || '').trim();
    const matchedById = memberIds.some((id) => requesterIds.has(id));
    const matchedByEmail = Boolean(memberEmail && requesterEmails.has(memberEmail));
    const matchedByName =
      !matchedById &&
      !matchedByEmail &&
      Boolean(requesterName && memberName && personNameMatchesStrict(memberName, requesterName));
    if (matchedById || matchedByEmail || matchedByName) {
      memberIds.forEach((id) => requesterIds.add(id));
      if (memberEmail) requesterEmails.add(memberEmail);
    }
  }

  const belongsToRequester = (lr: Record<string, any>): boolean => {
    if (!lr || typeof lr !== 'object') return false;
    const expandedEmp =
      (lr.expand?.employee_id && typeof lr.expand.employee_id === 'object'
        ? lr.expand.employee_id
        : null) ||
      (lr.expand?.employee && typeof lr.expand.employee === 'object' ? lr.expand.employee : null);
    const idCandidates = [
      lr.employee_id,
      lr.employeeId,
      lr.user_id,
      lr.userId,
      lr.requester_employee_id,
      lr.requester_user_id,
      expandedEmp?.id,
      expandedEmp?.employee_id,
      expandedEmp?.employeeId,
      expandedEmp?.user_id,
      expandedEmp?.userId,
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
      expandedEmp?.email,
    ];
    if (requesterEmails.size > 0) {
      for (const candidate of emailCandidates) {
        const tok = cleanToken(candidate);
        if (tok && requesterEmails.has(tok)) return true;
      }
    }
    const meta = getLeaveWorkflowMeta(String(lr.id || ''), lr);
    const metaIds = [meta.requesterEmployeeId, meta.requesterUserId].map(cleanToken).filter(Boolean);
    if (metaIds.some((id) => requesterIds.has(id))) return true;
    const metaEmail = cleanToken(meta.requesterEmail);
    if (requesterEmails.size > 0 && metaEmail && requesterEmails.has(metaEmail)) return true;

    const hasAnyIdOrEmailOnRecord =
      idCandidates.some((v) => Boolean(cleanToken(v))) ||
      emailCandidates.some((v) => Boolean(cleanToken(v))) ||
      metaIds.length > 0 ||
      Boolean(metaEmail);
    if (!hasAnyIdOrEmailOnRecord && requesterName) {
      const recName = String(
        lr.employeeName ||
          lr.employee_name ||
          expandedEmp?.full_name ||
          expandedEmp?.name ||
          meta.requesterName ||
          ''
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

  for (const rawLr of requests) {
    if (!rawLr || typeof rawLr !== 'object') continue;
    const lr = normalizeLeaveRecord(rawLr);
    if (!belongsToRequester(lr)) continue;
    const display = getLeaveDisplayStatus(lr);
    const isApproved = isLeaveFullyApproved(lr) || display.statusBucket === 'Approved';
    const { startDate: startIso, endDate: endIso } = resolveLeaveDateRange(lr);
    const leaveType = String(lr.leave_type || lr.leaveType || 'Leave').trim();

    if (isApproved) {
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
    return {
      blocked: true,
      reasonType: 'running_approved',
      blockingLeave: runningApprovedMatch.lr,
      startDate: runningApprovedMatch.startIso,
      endDate: runningApprovedMatch.endIso,
      leaveType: runningApprovedMatch.leaveType,
      message: RUNNING_LEAVE_BLOCK_NOTE,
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
    const forwardedBy = String(meta.forwardedByName || '').trim();
    return {
      stage,
      statusBucket: 'Pending',
      badgeLabel: 'Pending Approval',
      stageLabel:
        forwardedBy && approver
          ? `Forwarded by ${forwardedBy} to ${approver} for approval.`
          : approver
          ? `Pending approval from ${approver}.`
          : 'Pending approval.',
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
  if (!member) return false;
  if (member.isSuspended || (member as any).is_suspended === true) return false;
  const st = cleanToken(member.status);
  if (st === 'inactive' || st === 'terminated' || st === 'suspended') return false;
  return true;
}

function isAdminFinanceAssistantMember(member: UnifiedStaffMember): boolean {
  const roleNorm = cleanToken(member.role).replace(/[\s-]+/g, '_');
  const roleIdNorm = cleanToken(member.roleId).replace(/[\s-]+/g, '_');
  const roleTitleNorm = cleanToken(member.roleTitle);
  const jobTitleNorm = cleanToken(member.jobTitle);
  const emailNorm = cleanToken(member.email);

  if (
    member.isSuperAdmin ||
    roleNorm === 'super_admin' ||
    roleNorm === 'superadmin' ||
    roleNorm === 'managing_partner' ||
    roleNorm === 'partner' ||
    roleNorm === 'finance_assistant' ||
    roleIdNorm === 'role_super_admin' ||
    roleIdNorm === 'role_managing_partner' ||
    roleIdNorm === 'role_partner' ||
    roleIdNorm === 'role_finance_assistant' ||
    roleIdNorm === 'finance_assistant' ||
    emailNorm === 'infosightug@gmail.com' ||
    emailNorm === 'charlesmuhumuza@mkadvocates.ug'
  ) {
    return false;
  }

  return Boolean(
    roleNorm === 'administration_finance' ||
      roleNorm === 'finance_admin' ||
      roleNorm === 'finance_administration' ||
      roleIdNorm === 'role_administration_finance' ||
      roleIdNorm === 'administration_finance' ||
      roleIdNorm === 'role_finance_admin' ||
      roleIdNorm === 'finance_admin' ||
      roleIdNorm === 'finance_administration' ||
      roleNorm === 'admin_finance_assistant' ||
      roleIdNorm === 'role_admin_finance_assistant' ||
      roleIdNorm === 'admin_finance_assistant' ||
      (roleTitleNorm.includes('finance') && roleTitleNorm.includes('administration')) ||
      (jobTitleNorm.includes('finance') && jobTitleNorm.includes('administration')) ||
      roleTitleNorm === 'finance_admin' ||
      roleTitleNorm === 'finance-admin' ||
      (roleTitleNorm.includes('admin') &&
        roleTitleNorm.includes('finance') &&
        roleTitleNorm.includes('assistant')) ||
      (jobTitleNorm.includes('admin') &&
        jobTitleNorm.includes('finance') &&
        jobTitleNorm.includes('assistant'))
  );
}

function hasSystemUserApproverAccess(member: UnifiedStaffMember): boolean {
  if (!isMemberActive(member)) return false;
  if (!member.hasUserAccount || !member.isSystemUser || member.source === 'employee_only') {
    return false;
  }
  const roleNorm = cleanToken(member.role).replace(/[\s-]+/g, '_');
  const roleIdNorm = cleanToken(member.roleId).replace(/[\s-]+/g, '_');
  const roleTitleNorm = cleanToken(member.roleTitle);
  const emailNorm = cleanToken(member.email);
  return Boolean(
    isAdminFinanceAssistantMember(member) ||
      member.canApproveLeave ||
      member.isLevel1Approver ||
      member.isLevel2Approver ||
      member.isFinalApprover ||
      member.isSuperAdmin ||
      roleNorm === 'super_admin' ||
      roleNorm === 'superadmin' ||
      roleNorm === 'managing_partner' ||
      roleIdNorm === 'role_super_admin' ||
      roleIdNorm === 'role_managing_partner' ||
      roleTitleNorm === 'managing partner' ||
      emailNorm === 'infosightug@gmail.com' ||
      emailNorm === 'charlesmuhumuza@mkadvocates.ug'
  );
}

export function isEligibleLeaveApproverMember(member: UnifiedStaffMember): boolean {
  if (!isMemberActive(member)) return false;
  const rawCanApprove = (member as any).can_approve_leave;
  if (typeof rawCanApprove === 'boolean') {
    return rawCanApprove === true;
  }
  return member.canApproveLeave === true;
}

export function isKampalaAdminPartnerProxyMember(member: UnifiedStaffMember): boolean {
  if (!hasSystemUserApproverAccess(member)) return false;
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
 * Clean-name Leave Request approver options.
 * Strictly restricted to active staff/users with `can_approve_leave === true`
 * (excluding suspended/inactive accounts and the leave requester).
 * Never pads or falls back to non-approver staff.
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
 * Clean-name Final approver options for Leave Requests.
 * Strictly restricted to active staff/users with `can_approve_leave === true`,
 * excluding BOTH the requester AND the Level 1 approver.
 */
export function getEligibleFinalApprovers(
  staff: UnifiedStaffMember[],
  requester?: LeaveActorIdentity | null,
  level1Approver?: LeaveActorIdentity | null
): CleanApproverOption[] {
  const raw = (staff || [])
    .filter((m) => isEligibleLeaveApproverMember(m))
    .filter((m) => !requester || !isSameLeaveIdentity(memberToIdentity(m), requester))
    .filter((m) => !level1Approver || !isSameLeaveIdentity(memberToIdentity(m), level1Approver))
    .map(toCleanApproverOption)
    .sort((a, b) => a.label.localeCompare(b.label));
  return dedupeApproverOptions(raw);
}

/**
 * Clean-name Admin from Kampala (acting on behalf of the partner) options for Leave Requests.
 * Strictly restricted to active staff/users with `can_approve_leave === true`,
 * excluding BOTH the requester AND the Level 1 approver.
 */
export function getEligibleKampalaPartnerAdmins(
  staff: UnifiedStaffMember[],
  requester?: LeaveActorIdentity | null,
  level1Approver?: LeaveActorIdentity | null
): CleanApproverOption[] {
  const raw = (staff || [])
    .filter((m) => isEligibleLeaveApproverMember(m))
    .filter((m) => !requester || !isSameLeaveIdentity(memberToIdentity(m), requester))
    .filter((m) => !level1Approver || !isSameLeaveIdentity(memberToIdentity(m), level1Approver))
    .map(toCleanApproverOption)
    .sort((a, b) => a.label.localeCompare(b.label));
  return dedupeApproverOptions(raw);
}

/**
 * Staff / approvers eligible to receive a forwarded leave request for approval.
 * Strictly restricted to active staff/users with `can_approve_leave === true`
 * (excluding suspended/inactive accounts, the leave requester, and the current acting approver).
 * Never pads or falls back to non-approver staff.
 */
export function getEligibleForwardApprovers(
  staff: UnifiedStaffMember[],
  requester?: LeaveActorIdentity | null,
  currentActor?: LeaveActorIdentity | null
): CleanApproverOption[] {
  const raw = (staff || [])
    .filter((m) => isEligibleLeaveApproverMember(m))
    .filter((m) => !requester || !isSameLeaveIdentity(memberToIdentity(m), requester))
    .filter((m) => !currentActor || !isSameLeaveIdentity(memberToIdentity(m), currentActor))
    .map(toCleanApproverOption)
    .sort((a, b) => a.label.localeCompare(b.label));
  return dedupeApproverOptions(raw);
}

export function canActorReviewLevel1(
  rawActor: (LeaveActorIdentity & {
    isLevel1Approver?: boolean;
    isLevel2Approver?: boolean;
    isFinalApprover?: boolean;
    isSuperAdmin?: boolean;
    isManagingPartner?: boolean;
    isHrManager?: boolean;
    isBranchAdmin?: boolean;
    isAdminFinanceAssistant?: boolean;
  }) | null | undefined,
  leave: Record<string, any>
): boolean {
  const actor = enrichLeaveActorIdentity(rawActor);
  if (!actor) return false;
  if (isLeaveRequester(actor, leave)) return false;
  const meta = getLeaveWorkflowMeta(String(leave?.id || ''), leave);
  if (meta.workflowStage !== 'pending_level1') return false;
  const assignedL1 = extractLevel1Identity(meta);
  if (assignedL1) {
    return isSameLeaveIdentity(actor, assignedL1);
  }
  return Boolean(
    actor.isSuperAdmin ||
      actor.isLevel1Approver ||
      actor.isLevel2Approver ||
      actor.isFinalApprover ||
      actor.isBranchAdmin ||
      actor.isAdminFinanceAssistant ||
      actor.isManagingPartner ||
      actor.isHrManager ||
      canActorViewAllLeaveRequests(actor)
  );
}

export function canActorRouteLevel1(
  rawActor: (LeaveActorIdentity & {
    isLevel1Approver?: boolean;
    isFinalApprover?: boolean;
    isSuperAdmin?: boolean;
    isManagingPartner?: boolean;
    isHrManager?: boolean;
    isAdminFinanceAssistant?: boolean;
  }) | null | undefined,
  leave: Record<string, any>
): boolean {
  const actor = enrichLeaveActorIdentity(rawActor);
  if (!actor) return false;
  if (isLeaveRequester(actor, leave)) return false;
  const meta = getLeaveWorkflowMeta(String(leave?.id || ''), leave);
  if (meta.workflowStage !== 'level1_approved') return false;
  const assignedL1 = extractLevel1Identity(meta);
  if (assignedL1) {
    return isSameLeaveIdentity(actor, assignedL1);
  }
  return Boolean(
    actor.isSuperAdmin ||
      actor.isLevel1Approver ||
      actor.isFinalApprover ||
      actor.isAdminFinanceAssistant ||
      actor.isManagingPartner ||
      actor.isHrManager
  );
}

export function canActorReviewFinal(
  rawActor: (LeaveActorIdentity & {
    isFinalApprover?: boolean;
    isLevel2Approver?: boolean;
    isSuperAdmin?: boolean;
    isManagingPartner?: boolean;
    isHrManager?: boolean;
    isBranchAdmin?: boolean;
    isAdminFinanceAssistant?: boolean;
    branchId?: string | null;
    branchName?: string | null;
  }) | null | undefined,
  leave: Record<string, any>
): boolean {
  const actor = enrichLeaveActorIdentity(rawActor);
  if (!actor) return false;
  if (isLeaveRequester(actor, leave)) return false;

  const meta = getLeaveWorkflowMeta(String(leave?.id || ''), leave);
  if (meta.workflowStage !== 'awaiting_final_approval') return false;

  const assignedFinal = extractFinalIdentity(meta);
  if (assignedFinal) {
    return isSameLeaveIdentity(actor, assignedFinal);
  }
  if (isLeaveLevel1Approver(actor, leave)) return false;
  return Boolean(
    actor.isSuperAdmin ||
      actor.isFinalApprover ||
      actor.isLevel2Approver ||
      actor.isManagingPartner ||
      actor.isAdminFinanceAssistant ||
      actor.isHrManager ||
      (actor.isBranchAdmin &&
        (cleanToken(actor.branchId) === 'kla-hq' ||
          cleanToken(actor.branchName).includes('kampala')))
  );
}

export function canActorActOnPendingLeave(
  rawActor: (LeaveActorIdentity & {
    isLevel1Approver?: boolean;
    isLevel2Approver?: boolean;
    isFinalApprover?: boolean;
    isSuperAdmin?: boolean;
    isManagingPartner?: boolean;
    isHrManager?: boolean;
    isBranchAdmin?: boolean;
    isAdminFinanceAssistant?: boolean;
    branchId?: string | null;
    branchName?: string | null;
  }) | null | undefined,
  leave: Record<string, any>
): boolean {
  if (!rawActor || !leave) return false;
  return Boolean(
    canActorReviewLevel1(rawActor, leave) ||
      canActorRouteLevel1(rawActor, leave) ||
      canActorReviewFinal(rawActor, leave)
  );
}

/**
 * Returns true when the actor is permitted to view ALL firm leave requests
 * (both Pending and Approved, across all branches and statuses):
 * - Super Admin
 * - Barbara Nyangoma (barbaranyangoma@mkadvocates.ug)
 * - Janet Kemigisa (janetkemigisa@mkadvocates.ug)
 * - Managing Partner (charlesmuhumuza@mkadvocates.ug / managing_partner)
 * - Their roles & matching admin/finance/HR/executive roles
 *   (managing_partner, administration_finance, finance_admin, admin_finance_assistant,
 *   hr_manager, hr_admin, partner, executive, etc.).
 */
export function canActorViewAllLeaveRequests(
  rawActor?: (LeaveActorIdentity & {
    isSuperAdmin?: boolean;
    is_super_admin?: boolean;
    isManagingPartner?: boolean;
    isHrManager?: boolean;
    isAdminFinanceAssistant?: boolean;
    role_id?: string | null;
    role_title?: string | null;
    job_title?: string | null;
    department?: string | null;
    fullName?: string | null;
    full_name?: string | null;
  }) | null
): boolean {
  if (!rawActor) return false;
  const actor = enrichLeaveActorIdentity(rawActor) || rawActor;
  if (
    actor.isSuperAdmin === true ||
    (actor as any).is_super_admin === true ||
    actor.isManagingPartner === true ||
    actor.isHrManager === true ||
    actor.isAdminFinanceAssistant === true
  ) {
    return true;
  }

  const email = cleanToken(actor.email);
  if (
    email === 'infosightug@gmail.com' ||
    email === 'barbaranyangoma@mkadvocates.ug' ||
    email === 'janetkemigisa@mkadvocates.ug' ||
    email === 'charlesmuhumuza@mkadvocates.ug'
  ) {
    return true;
  }

  const nameNorm = String(
    actor.name || (actor as any).fullName || (actor as any).full_name || ''
  )
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  if (
    nameNorm === 'barbara nyangoma' ||
    nameNorm === 'janet kemigisa' ||
    nameNorm === 'charles muhumuza'
  ) {
    return true;
  }

  const roleNorm = String(actor.role || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  const roleIdNorm = String(actor.roleId || (actor as any).role_id || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  const titleNorm = String(
    actor.roleTitle ||
      (actor as any).role_title ||
      actor.jobTitle ||
      (actor as any).job_title ||
      ''
  )
    .trim()
    .toLowerCase();
  const deptNorm = String((actor as any).department || '').trim().toLowerCase();
  const combined = `${roleNorm} ${roleIdNorm} ${titleNorm} ${deptNorm}`;

  const allowedRoleCodes = new Set([
    'super_admin',
    'role_super_admin',
    'managing_partner',
    'role_managing_partner',
    'partner',
    'role_partner',
    'administration_finance',
    'role_administration_finance',
    'finance_admin',
    'role_finance_admin',
    'finance_administration',
    'role_finance_administration',
    'admin_finance_assistant',
    'role_admin_finance_assistant',
    'hr_manager',
    'role_hr_manager',
    'hr_admin',
    'role_hr_admin',
    'human_resources',
    'human_resource',
    'people_ops',
    'executive',
    'role_executive',
    'firm_admin',
    'office_admin',
  ]);

  if (allowedRoleCodes.has(roleNorm) || allowedRoleCodes.has(roleIdNorm)) {
    return true;
  }

  return Boolean(
    titleNorm.includes('managing partner') ||
      titleNorm.includes('administration & finance') ||
      titleNorm.includes('administration and finance') ||
      titleNorm.includes('finance & administration') ||
      titleNorm.includes('finance and administration') ||
      titleNorm.includes('admin & finance') ||
      titleNorm.includes('admin and finance') ||
      titleNorm.includes('hr manager') ||
      titleNorm.includes('human resource') ||
      titleNorm.includes('head of hr') ||
      titleNorm.includes('people operations') ||
      titleNorm.includes('executive') ||
      /\bhr\b/.test(combined)
  );
}

/**
 * Determines whether a leave request is routed to or actionable by the signed-in approver in the Approvals view.
 * Super Admins, Barbara Nyangoma, Janet Kemigisa, Managing Partner, and HR/Admin/Finance/Executive roles
 * see ALL firm leave requests (Pending and Approved across all branches); other approvers see requests
 * routed to them (as Level 1 or Final Approver), requests actionable by them, and their own requests.
 */
export function isLeaveRoutedToOrVisibleToActor(
  rawActor: (LeaveActorIdentity & {
    isLevel1Approver?: boolean;
    isLevel2Approver?: boolean;
    isFinalApprover?: boolean;
    isSuperAdmin?: boolean;
    isManagingPartner?: boolean;
    isHrManager?: boolean;
    isBranchAdmin?: boolean;
    isAdminFinanceAssistant?: boolean;
    branchId?: string | null;
    branchName?: string | null;
  }) | null | undefined,
  leave: Record<string, any>,
  isFirmHrViewer: boolean = false
): boolean {
  if (isFirmHrViewer) return true;
  const actor = enrichLeaveActorIdentity(rawActor);
  if (!actor) return false;
  if (canActorViewAllLeaveRequests(actor)) return true;
  const meta = getLeaveWorkflowMeta(String(leave?.id || ''), leave);
  const assignedL1 = extractLevel1Identity(meta);
  if (assignedL1 && isSameLeaveIdentity(actor, assignedL1)) {
    return true;
  }
  const assignedFinal = extractFinalIdentity(meta);
  if (assignedFinal && isSameLeaveIdentity(actor, assignedFinal)) {
    return true;
  }
  if (
    canActorReviewLevel1(actor, leave) ||
    canActorRouteLevel1(actor, leave) ||
    canActorReviewFinal(actor, leave)
  ) {
    return true;
  }
  if (isLeaveRequester(actor, leave)) {
    return true;
  }
  return false;
}

export function assertCanReviewLeave(params: {
  leave: Record<string, any>;
  actor: LeaveActorIdentity;
  stage: 'level1' | 'final' | 'any';
  allowDirectFinal?: boolean;
}): void {
  const { leave, stage, allowDirectFinal = false } = params;
  const actor = enrichLeaveActorIdentity(params.actor) || params.actor;
  const display = getLeaveDisplayStatus(leave);
  if (display.statusBucket === 'Approved') {
    throw new Error('Approved leave requests cannot be edited, withdrawn, or modified.');
  }
  if (display.statusBucket !== 'Pending') {
    throw new Error('Only pending leave requests can be reviewed or updated.');
  }
  if (isLeaveRequester(actor, leave)) {
    throw new Error('Self-approval is not permitted. You cannot approve or decline your own leave request.');
  }

  const currentStage = display.meta.workflowStage;
  const assignedL1 = extractLevel1Identity(display.meta);
  const assignedFinal = extractFinalIdentity(display.meta);

  if (stage === 'any') {
    if (currentStage === 'awaiting_final_approval') {
      if (assignedFinal && !isSameLeaveIdentity(actor, assignedFinal)) {
        throw new Error(
          `Only the assigned approver (${assignedFinal.name || assignedFinal.email || 'assigned approver'}) can act on this leave request.`
        );
      }
      if (!assignedFinal && isLeaveLevel1Approver(actor, leave)) {
        throw new Error('Please forward this request to another approver or wait for the assigned approver.');
      }
      return;
    }
    if (assignedL1 && !isSameLeaveIdentity(actor, assignedL1)) {
      throw new Error(
        `Only the assigned approver (${assignedL1.name || assignedL1.email || 'assigned approver'}) can act on this leave request.`
      );
    }
    return;
  }

  if (stage === 'level1') {
    if (assignedL1 && !isSameLeaveIdentity(actor, assignedL1)) {
      throw new Error(
        `Only the assigned Level 1 approver (${assignedL1.name || assignedL1.email || 'assigned approver'}) can review or route this leave request.`
      );
    }
  }
  if (stage === 'final') {
    if (allowDirectFinal && (currentStage === 'pending_level1' || currentStage === 'level1_approved')) {
      if (assignedL1 && !isSameLeaveIdentity(actor, assignedL1)) {
        throw new Error(
          `Only the assigned approver (${assignedL1.name || assignedL1.email || 'assigned approver'}) can finalize this leave request.`
        );
      }
      return;
    }
    if (currentStage !== 'awaiting_final_approval') {
      throw new Error('Please complete Level 1 review and route this request to a Final Approver before granting Final approval.');
    }
    if (assignedFinal) {
      if (!isSameLeaveIdentity(actor, assignedFinal)) {
        throw new Error(
          `Only the assigned Final Approver (${assignedFinal.name || assignedFinal.email || 'assigned approver'}) can grant final decision on this leave request.`
        );
      }
    } else if (isLeaveLevel1Approver(actor, leave)) {
      throw new Error('The Level 1 approver cannot also perform Final approval on an unassigned forwarded request.');
    }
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
    badge_label: created.badgeLabel,
    badge_tone: created.badgeTone,
    audience: created.audience,
    recipient_user_ids: created.recipientUserIds || [],
    recipient_employee_ids: created.recipientEmployeeIds || [],
    recipient_emails: created.recipientEmails || [],
    recipient_names: created.recipientNames || [],
    actor_name: created.actorName || null,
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

function readPersistentLeaveNotifReadMap(): Record<string, string[]> {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(LEAVE_NOTIF_READ_KEYS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function persistLeaveNotifReadToken(
  tokens: string[],
  user?: LeaveActorIdentity | null
): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  const userKeys = getUserReadKeys(user);
  const map = readPersistentLeaveNotifReadMap();
  userKeys.forEach((uk) => {
    const existing = new Set(Array.isArray(map[uk]) ? map[uk] : []);
    tokens.filter(Boolean).forEach((t) => existing.add(t));
    map[uk] = Array.from(existing).slice(-300);
  });
  try {
    window.localStorage.setItem(LEAVE_NOTIF_READ_KEYS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export function isLeaveNotificationReadByUser(
  notif: LeaveNotificationItem,
  user?: LeaveActorIdentity | null
): boolean {
  const userKeys = getUserReadKeys(user);
  const readSet = new Set((notif.readByKeys || []).map((k) => cleanToken(k)));
  if (userKeys.some((k) => readSet.has(k))) return true;
  const persistentMap = readPersistentLeaveNotifReadMap();
  return userKeys.some((uk) => {
    const list = persistentMap[uk];
    if (!Array.isArray(list)) return false;
    return (
      list.includes(notif.id) ||
      Boolean(notif.dedupeKey && list.includes(notif.dedupeKey))
    );
  });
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
  const matched = list.find((n) => n.id === notificationId);
  persistLeaveNotifReadToken(
    [notificationId, matched?.dedupeKey || ''].filter(Boolean),
    user
  );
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
  }
  emitLeaveWorkflowUpdated({ source: 'notification_read' });
}

export function markAllLeaveNotificationsRead(
  notificationIds: string[],
  user?: LeaveActorIdentity | null
): void {
  if (notificationIds.length === 0) return;
  const targetSet = new Set(notificationIds);
  const keys = getUserReadKeys(user);
  const list = loadLeaveNotifications();
  const dedupeTokens = list
    .filter((n) => targetSet.has(n.id) && n.dedupeKey)
    .map((n) => n.dedupeKey as string);
  persistLeaveNotifReadToken([...notificationIds, ...dedupeTokens], user);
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
  }
  emitLeaveWorkflowUpdated({ source: 'notification_read_all' });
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

function extractLeavePbErrorFields(err: any): Record<string, any> {
  const candidates = [err?.response?.data, err?.data?.data, err?.data];
  for (const cand of candidates) {
    if (cand && typeof cand === 'object' && !Array.isArray(cand)) {
      if ('code' in cand && 'message' in cand && 'data' in cand && typeof cand.data === 'object') {
        return (cand.data as Record<string, any>) || {};
      }
      return cand as Record<string, any>;
    }
  }
  return {};
}

const OPTIONAL_STRIPPABLE_LEAVE_FIELDS = [
  'workflow_stage',
  'workflow_meta',
  'notes',
  'requester_user_id',
  'requester_employee_id',
  'requester_email',
  'requester_name',
  'level1_approver_id',
  'level1_approver_user_id',
  'level1_approver_employee_id',
  'level1_approver_email',
  'level1_approver_name',
  'level1_decision',
  'level1_note',
  'level1_decided_at',
  'final_route_type',
  'final_approver_id',
  'final_approver_user_id',
  'final_approver_employee_id',
  'final_approver_email',
  'final_approver_name',
  'acting_on_behalf_of_partner',
  'forwarded_by_id',
  'forwarded_by_user_id',
  'forwarded_by_employee_id',
  'forwarded_by_email',
  'forwarded_by_name',
  'forwarded_at',
  'forwarded_note',
  'forward_history',
  'direct_final_approval',
  'final_decision',
  'final_note',
  'final_decided_at',
  'rejection_reason',
  'rejected_by',
  'rejected_stage',
  'cancellation_reason',
  'cancelled_by',
  'cancelled_at',
  'requested_working_days',
  'counted_working_days',
  'attachment_name',
  'attachment_size',
  'attachment_type',
  'approved_by',
] as const;

async function persistLeaveFieldsToPocketBase(
  leaveId: string,
  fullPayload: Record<string, any>,
  coreFallbackPayload: Record<string, any>,
  secondaryFallbackPayload?: Record<string, any>,
  compactMeta?: LeaveWorkflowMetadata | null,
  baseReasonHint?: string | null
): Promise<void> {
  if (!leaveId) return;
  const serializedCompact = compactMeta ? serializeCompactLeaveMeta(compactMeta) : null;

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

  // Try updating PocketBase with full metadata; strip ONLY failing fields on 400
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
    const cleanBaseReason =
      baseReasonHint !== undefined ? extractCleanLeaveReason(baseReasonHint) : undefined;
    const embeddedReasonValue =
      serializedCompact && cleanBaseReason !== undefined
        ? cleanBaseReason
          ? `${cleanBaseReason}\n\n${LEAVE_META_MARKER}${serializedCompact}`
          : `${LEAVE_META_MARKER}${serializedCompact}`
        : undefined;

    const workingPayload: Record<string, any> = sanitizeForPb({
      ...fullPayload,
      ...(serializedCompact ? { notes: serializedCompact } : {}),
      ...(embeddedReasonValue !== undefined ? { reason: embeddedReasonValue } : {}),
    });

    let updatedRecord: any = null;
    let lastError: any = null;

    for (let attempt = 0; attempt < 8; attempt += 1) {
      if (Object.keys(workingPayload).length === 0) break;
      const res = await safePbUpdateWithTimeout(workingPayload);
      if (!res.error) {
        updatedRecord = res.data;
        lastError = null;
        break;
      }
      lastError = res.error;
      const code = Number(res.error?.status ?? res.error?.response?.code ?? 0);
      if (code !== 400) break;

      const errFields = extractLeavePbErrorFields(res.error);
      let strippedAny = false;
      for (const optField of OPTIONAL_STRIPPABLE_LEAVE_FIELDS) {
        if (errFields?.[optField] !== undefined && optField in workingPayload) {
          delete workingPayload[optField];
          strippedAny = true;
        }
      }
      if (!strippedAny) {
        // If error didn't enumerate specific fields, strip all optional custom fields except core status/approved_by/reason
        for (const optField of OPTIONAL_STRIPPABLE_LEAVE_FIELDS) {
          if (optField !== 'approved_by' && optField in workingPayload) {
            delete workingPayload[optField];
            strippedAny = true;
          }
        }
      }
      if (!strippedAny) break;
    }

    // If core status still wasn't written (e.g. 'Cancelled' rejected by status enum), run coreFallbackPayload
    if (lastError) {
      const retryPayload = sanitizeForPb({
        ...coreFallbackPayload,
        ...(embeddedReasonValue !== undefined ? { reason: embeddedReasonValue } : {}),
      });
      const retryRes = await safePbUpdateWithTimeout(retryPayload);
      if (!retryRes.error) {
        updatedRecord = retryRes.data;
        lastError = null;
      } else {
        if (retryPayload.approved_by) {
          const { approved_by: _omitted, ...statusOnly } = retryPayload;
          const thirdRes = await safePbUpdateWithTimeout(statusOnly);
          if (!thirdRes.error) {
            updatedRecord = thirdRes.data;
            lastError = null;
          } else if (secondaryFallbackPayload) {
            const secRes = await safePbUpdateWithTimeout(sanitizeForPb(secondaryFallbackPayload));
            if (!secRes.error) updatedRecord = secRes.data;
          }
        } else if (secondaryFallbackPayload) {
          const secRes = await safePbUpdateWithTimeout(sanitizeForPb(secondaryFallbackPayload));
          if (!secRes.error) updatedRecord = secRes.data;
        }
      }
    }

    // Guaranteed cross-session persistence: if PocketBase stripped workflow_stage / notes / approver fields,
    // persist compact workflow metadata cleanly inside `reason` with `[MK_LEAVE_META]:` marker (stripped in UI).
    const persistedStageAndApprover = Boolean(
      'workflow_stage' in workingPayload &&
        ('level1_approver_email' in workingPayload ||
          'level1_approver_id' in workingPayload ||
          'final_approver_email' in workingPayload ||
          'final_approver_id' in workingPayload)
    );
    const persistedNotes = Boolean('notes' in workingPayload && workingPayload.notes);

    if (serializedCompact && !persistedStageAndApprover && !persistedNotes) {
      let existingReason = extractCleanLeaveReason(
        baseReasonHint ?? updatedRecord?.reason ?? ''
      );
      if (!baseReasonHint && updatedRecord?.reason === undefined) {
        try {
          const live = await pb.collection('leave_requests').getOne(leaveId, { requestKey: null });
          existingReason = extractCleanLeaveReason(live?.reason ?? '');
        } catch {
          // ignore read error; keep existingReason
        }
      }
      const nextReason = existingReason
        ? `${existingReason}\n\n${LEAVE_META_MARKER}${serializedCompact}`
        : `${LEAVE_META_MARKER}${serializedCompact}`;
      await safePbUpdateWithTimeout({ reason: nextReason });
    }
  } catch (err) {
    console.warn('[LeaveWorkflow] PocketBase metadata sync notice:', err);
  }
  invalidatePbCache('pb:list:leave_requests');
  invalidatePbCache('pb:page:leave_requests');
}

async function syncLeaveActionToBackend(params: {
  leaveId: string;
  action: 'final_approve' | 'forward' | 'reject';
  note?: string;
  routeType?: LeaveFinalRouteType | null;
  forwardTo?: LeaveActorIdentity | null;
  meta?: LeaveWorkflowMetadata | null;
  cleanReason?: string;
  leaveSnapshot?: Record<string, any> | null;
}): Promise<{ synced: boolean; persistedToPocketBase: boolean }> {
  if (typeof window === 'undefined') {
    return { synced: false, persistedToPocketBase: false };
  }
  const token = pb.authStore.token || '';
  if (!token || !params.leaveId) {
    return { synced: false, persistedToPocketBase: false };
  }
  try {
    const res = await fetch(
      `/api/hr/leave-requests/${encodeURIComponent(params.leaveId)}/action`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          action: params.action,
          note: params.note || '',
          routeType: params.routeType || 'final_approver',
          forwardTo: params.forwardTo || null,
          compactMeta: params.meta ? serializeCompactLeaveMeta(params.meta) : null,
          cleanReason: params.cleanReason ?? '',
          leaveSnapshot: params.leaveSnapshot || null,
        }),
      }
    );
    const ct = String(res.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('application/json')) {
      return { synced: false, persistedToPocketBase: false };
    }
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      if (res.status === 400 || res.status === 403 || res.status === 409) {
        throw new Error(json?.error || 'Action rejected by server leave approval policy.');
      }
      return { synced: false, persistedToPocketBase: false };
    }
    return {
      synced: Boolean(json?.success),
      persistedToPocketBase: Boolean(json?.persistedToPocketBase),
    };
  } catch (err: any) {
    if (err instanceof Error && err.message && !/failed to fetch|networkerror/i.test(err.message)) {
      throw err;
    }
    return { synced: false, persistedToPocketBase: false };
  }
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
  const rawApproverId =
    approverMember?.id ||
    ('id' in params.level1Approver ? params.level1Approver.id : null) ||
    null;
  const rawApproverUserId =
    approverMember?.userId ||
    ('userId' in params.level1Approver ? params.level1Approver.userId : null) ||
    null;
  const rawApproverEmpId =
    approverMember?.employeeId ||
    ('employeeId' in params.level1Approver ? params.level1Approver.employeeId : null) ||
    null;
  const rawApproverEmail =
    approverMember?.email ||
    ('email' in params.level1Approver ? params.level1Approver.email : null) ||
    null;
  const rawApproverName =
    approverMember?.fullName ||
    ('label' in params.level1Approver ? params.level1Approver.label : null) ||
    ('name' in params.level1Approver ? params.level1Approver.name : null) ||
    'Designated Approver';

  const matchedApproverDir = matchUnifiedDirectoryMember({
    id: rawApproverId,
    userId: rawApproverUserId,
    employeeId: rawApproverEmpId,
    email: rawApproverEmail,
    name: rawApproverName,
  });

  const approverEmpId =
    rawApproverEmpId ||
    matchedApproverDir?.employeeId ||
    matchedApproverDir?.id ||
    rawApproverId ||
    null;
  const approverUserId =
    (rawApproverUserId && isValidPocketBaseId(String(rawApproverUserId))
      ? String(rawApproverUserId)
      : null) ||
    (matchedApproverDir?.userId && isValidPocketBaseId(String(matchedApproverDir.userId))
      ? String(matchedApproverDir.userId)
      : null) ||
    (rawApproverId &&
    isValidPocketBaseId(String(rawApproverId)) &&
    rawApproverId !== rawApproverEmpId &&
    rawApproverId !== matchedApproverDir?.employeeId
      ? String(rawApproverId)
      : null) ||
    rawApproverUserId ||
    matchedApproverDir?.userId ||
    null;
  const approverId = rawApproverId || approverUserId || approverEmpId || null;
  const approverEmail = rawApproverEmail || matchedApproverDir?.email || null;
  const approverName =
    rawApproverName && rawApproverName !== 'Designated Approver'
      ? rawApproverName
      : matchedApproverDir?.fullName || rawApproverName;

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

  const pendingApproverPbId =
    approverUserId && isValidPocketBaseId(String(approverUserId))
      ? String(approverUserId)
      : approverId && isValidPocketBaseId(String(approverId))
      ? String(approverId)
      : undefined;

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
      ...(pendingApproverPbId ? { approved_by: pendingApproverPbId } : {}),
      ...(resolvedAttachmentName ? { attachment_name: resolvedAttachmentName } : {}),
      ...(resolvedAttachmentSize ? { attachment_size: resolvedAttachmentSize } : {}),
      ...(resolvedAttachmentType ? { attachment_type: resolvedAttachmentType } : {}),
    },
    {
      status: 'Pending',
      ...(pendingApproverPbId ? { approved_by: pendingApproverPbId } : {}),
    },
    undefined,
    meta,
    extractCleanLeaveReason(requestRecord.reason)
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
      throw new Error('Please provide a reason for declining this leave request.');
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
      },
      undefined,
      meta,
      extractCleanLeaveReason(leave.reason)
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
    const rawFinalRecipient: LeaveActorIdentity = {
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
    finalRecipient = enrichLeaveActorIdentity(rawFinalRecipient) || rawFinalRecipient;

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

  const nextFinalApproverPbId =
    nextStage === 'awaiting_final_approval'
      ? meta.finalApproverUserId && isValidPocketBaseId(String(meta.finalApproverUserId))
        ? String(meta.finalApproverUserId)
        : meta.finalApproverId &&
          isValidPocketBaseId(String(meta.finalApproverId)) &&
          meta.finalApproverId !== meta.finalApproverEmployeeId
        ? String(meta.finalApproverId)
        : undefined
      : undefined;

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
      ...(nextFinalApproverPbId ? { approved_by: nextFinalApproverPbId } : {}),
    },
    {
      status: 'Pending',
      ...(nextFinalApproverPbId ? { approved_by: nextFinalApproverPbId } : {}),
    },
    undefined,
    meta,
    extractCleanLeaveReason(leave.reason)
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
  const rawFinalRecipient: LeaveActorIdentity = {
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
  const finalRecipient = enrichLeaveActorIdentity(rawFinalRecipient) || rawFinalRecipient;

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

  const routedFinalApproverPbId =
    meta.finalApproverUserId && isValidPocketBaseId(String(meta.finalApproverUserId))
      ? String(meta.finalApproverUserId)
      : meta.finalApproverId &&
        isValidPocketBaseId(String(meta.finalApproverId)) &&
        meta.finalApproverId !== meta.finalApproverEmployeeId
      ? String(meta.finalApproverId)
      : undefined;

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
      ...(routedFinalApproverPbId ? { approved_by: routedFinalApproverPbId } : {}),
    },
    {
      status: 'Pending',
      ...(routedFinalApproverPbId ? { approved_by: routedFinalApproverPbId } : {}),
    },
    undefined,
    meta,
    extractCleanLeaveReason(leave.reason)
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

/**
 * Forwards a pending/in-flight leave request (from pending_level1, level1_approved,
 * or awaiting_final_approval) to another staff member/approver with an optional note.
 * Keeps the request in Pending (`awaiting_final_approval`) assigned to the next approver
 * and records who forwarded it, to whom, when, and the forwarding audit history.
 */
export async function forwardLeaveRequest(params: {
  leave: Record<string, any>;
  actor: LeaveActorIdentity;
  forwardTo: CleanApproverOption | UnifiedStaffMember | LeaveActorIdentity;
  note?: string;
  routeType?: LeaveFinalRouteType;
}): Promise<LeaveWorkflowMetadata> {
  const { leave, actor, forwardTo, note, routeType = 'final_approver' } = params;
  assertCanReviewLeave({ leave, actor, stage: 'any' });

  const leaveId = String(leave?.id || '').trim();
  const existingMeta = getLeaveWorkflowMeta(leaveId, leave);
  const requester = extractRequesterIdentity(leave, existingMeta);
  const enrichedActor = enrichLeaveActorIdentity(actor) || actor;

  const targetMember =
    'member' in forwardTo
      ? forwardTo.member
      : 'canApproveLeave' in forwardTo
      ? (forwardTo as UnifiedStaffMember)
      : null;
  if (targetMember && !isEligibleLeaveApproverMember(targetMember)) {
    throw new Error(
      'Selected recipient is not an active eligible leave approver.'
    );
  }
  const rawTarget: LeaveActorIdentity = {
    id: targetMember?.id || ('id' in forwardTo ? forwardTo.id : null),
    userId: targetMember?.userId || ('userId' in forwardTo ? forwardTo.userId : null),
    employeeId:
      targetMember?.employeeId || ('employeeId' in forwardTo ? forwardTo.employeeId : null),
    email: targetMember?.email || ('email' in forwardTo ? forwardTo.email : null),
    name:
      targetMember?.fullName ||
      ('label' in forwardTo ? forwardTo.label : null) ||
      ('name' in forwardTo ? forwardTo.name : null) ||
      'Approver',
  };
  const nextApprover = enrichLeaveActorIdentity(rawTarget) || rawTarget;

  if (isSameLeaveIdentity(nextApprover, requester)) {
    throw new Error('The requester cannot be selected as the approver on their own leave request.');
  }
  if (isSameLeaveIdentity(nextApprover, enrichedActor)) {
    throw new Error('Please select a different staff member to forward this leave request to.');
  }

  const nowIso = new Date().toISOString();
  const actorName = String(enrichedActor.name || enrichedActor.email || 'Approver').trim();
  const nextApproverName = String(nextApprover.name || nextApprover.email || 'Approver').trim();
  const cleanNote = String(note || '').trim().slice(0, 500);
  const actingProxy = routeType === 'kampala_admin_partner_proxy';
  const prevHistory = Array.isArray(existingMeta.forwardHistory) ? existingMeta.forwardHistory : [];
  const nextHistory: LeaveForwardHistoryEntry[] = [
    ...prevHistory.slice(-4),
    {
      fromName: actorName,
      fromEmail: enrichedActor.email || null,
      toName: nextApproverName,
      toEmail: nextApprover.email || null,
      note: cleanNote || null,
      at: nowIso,
    },
  ];

  const wasPendingLevel1 = existingMeta.workflowStage === 'pending_level1';
  const meta = saveLeaveWorkflowMeta(leaveId, {
    ...existingMeta,
    workflowStage: 'awaiting_final_approval',
    ...(wasPendingLevel1
      ? {
          level1ApproverId: existingMeta.level1ApproverId || enrichedActor.id || null,
          level1ApproverUserId: existingMeta.level1ApproverUserId || enrichedActor.userId || null,
          level1ApproverEmployeeId:
            existingMeta.level1ApproverEmployeeId || enrichedActor.employeeId || null,
          level1ApproverEmail: existingMeta.level1ApproverEmail || enrichedActor.email || null,
          level1ApproverName: existingMeta.level1ApproverName || actorName,
          level1Decision: 'Approved',
          level1Note: cleanNote || existingMeta.level1Note || null,
          level1DecidedAt: existingMeta.level1DecidedAt || nowIso,
        }
      : {}),
    finalRouteType: routeType,
    finalApproverId: nextApprover.id || null,
    finalApproverUserId: nextApprover.userId || null,
    finalApproverEmployeeId: nextApprover.employeeId || null,
    finalApproverEmail: nextApprover.email || null,
    finalApproverName: nextApproverName,
    actingOnBehalfOfPartner: actingProxy,
    forwardedById: enrichedActor.id || null,
    forwardedByUserId: enrichedActor.userId || null,
    forwardedByEmployeeId: enrichedActor.employeeId || null,
    forwardedByEmail: enrichedActor.email || null,
    forwardedByName: actorName,
    forwardedAt: nowIso,
    forwardedNote: cleanNote || null,
    forwardHistory: nextHistory,
    directFinalApproval: false,
    finalDecision: null,
    finalDecidedAt: null,
  });

  const routedApproverPbId =
    meta.finalApproverUserId && isValidPocketBaseId(String(meta.finalApproverUserId))
      ? String(meta.finalApproverUserId)
      : meta.finalApproverId &&
        isValidPocketBaseId(String(meta.finalApproverId)) &&
        meta.finalApproverId !== meta.finalApproverEmployeeId
      ? String(meta.finalApproverId)
      : undefined;

  const cleanReason = extractCleanLeaveReason(leave.reason);
  const backendSync = await syncLeaveActionToBackend({
    leaveId,
    action: 'forward',
    note: cleanNote,
    routeType,
    forwardTo: nextApprover,
    meta,
    cleanReason,
    leaveSnapshot: { ...leave, reason: cleanReason },
  });

  if (!backendSync.persistedToPocketBase) {
    await persistLeaveFieldsToPocketBase(
      leaveId,
      {
        status: 'Pending',
        workflow_stage: 'awaiting_final_approval',
        ...(wasPendingLevel1
          ? {
              level1_approver_id: meta.level1ApproverId,
              level1_approver_user_id: meta.level1ApproverUserId,
              level1_approver_employee_id: meta.level1ApproverEmployeeId,
              level1_approver_email: meta.level1ApproverEmail,
              level1_approver_name: meta.level1ApproverName,
              level1_decision: 'Approved',
              level1_note: meta.level1Note,
              level1_decided_at: meta.level1DecidedAt,
            }
          : {}),
        final_route_type: routeType,
        final_approver_id: meta.finalApproverId,
        final_approver_user_id: meta.finalApproverUserId,
        final_approver_employee_id: meta.finalApproverEmployeeId,
        final_approver_email: meta.finalApproverEmail,
        final_approver_name: meta.finalApproverName,
        acting_on_behalf_of_partner: actingProxy,
        forwarded_by_id: meta.forwardedById,
        forwarded_by_user_id: meta.forwardedByUserId,
        forwarded_by_employee_id: meta.forwardedByEmployeeId,
        forwarded_by_email: meta.forwardedByEmail,
        forwarded_by_name: meta.forwardedByName,
        forwarded_at: meta.forwardedAt,
        forwarded_note: meta.forwardedNote,
        forward_history: meta.forwardHistory,
        ...(routedApproverPbId ? { approved_by: routedApproverPbId } : {}),
      },
      {
        status: 'Pending',
        ...(routedApproverPbId ? { approved_by: routedApproverPbId } : {}),
      },
      undefined,
      meta,
      cleanReason
    );
  } else {
    invalidatePbCache('pb:list:leave_requests');
    invalidatePbCache('pb:page:leave_requests');
  }

  const requesterName = String(requester.name || 'Firm Staff').trim();
  const leaveType = String(leave.leave_type || leave.leaveType || 'Leave').trim();
  const startDate = String(leave.start_date || leave.startDate || '').slice(0, 10);
  const endDate = String(leave.end_date || leave.endDate || '').slice(0, 10);

  pushLeaveNotification({
    type: 'final_review_requested',
    leaveRequestId: leaveId,
    employeeId: requester.employeeId,
    employeeName: requesterName,
    leaveType,
    startDate,
    endDate,
    title: `Leave Approval Forwarded: ${requesterName}`,
    subtitle: `${leaveType} · ${startDate} to ${endDate}${actingProxy ? ' · Partner Proxy' : ''}`,
    body: `${actorName} forwarded ${requesterName}'s ${leaveType} request to you${
      actingProxy ? ' as Kampala Admin acting on behalf of the partner' : ''
    } for approval.${cleanNote ? ` Note: ${cleanNote}` : ''}`,
    badgeLabel: 'Pending Approval',
    badgeTone: 'gold',
    audience: 'targeted',
    ...buildRecipientFields(nextApprover),
    actorName,
    dedupeKey: `fwd_req::${leaveId}::${nextApprover.email || nextApprover.id}::${nowIso}`,
  });

  pushLeaveNotification({
    type: 'level1_approved',
    leaveRequestId: leaveId,
    employeeId: requester.employeeId,
    employeeName: requesterName,
    leaveType,
    startDate,
    endDate,
    title: `Leave Request Forwarded: ${leaveType}`,
    subtitle: `Forwarded by ${actorName} to ${nextApproverName} · ${startDate} to ${endDate}`,
    body: `${actorName} forwarded your ${leaveType} request to ${nextApproverName}${
      actingProxy ? ' (acting on behalf of the partner)' : ''
    } for approval.`,
    badgeLabel: 'Pending Approval',
    badgeTone: 'navy',
    audience: 'targeted',
    ...buildRecipientFields(requester),
    actorName,
    dedupeKey: `fwd_requester::${leaveId}::${nextApprover.email || nextApprover.id}::${nowIso}`,
  });

  emitLeaveWorkflowUpdated({ source: 'leave_forwarded', leaveId });
  return meta;
}

export async function decideLeaveFinal(params: {
  leave: Record<string, any>;
  actor: LeaveActorIdentity;
  decision: 'Approved' | 'Rejected';
  noteOrReason?: string;
  configuredHolidays?: PublicHolidayConfig[];
  allowDirectFinal?: boolean;
}): Promise<LeaveWorkflowMetadata> {
  const { leave, actor, decision, noteOrReason, configuredHolidays, allowDirectFinal = false } = params;
  assertCanReviewLeave({ leave, actor, stage: 'final', allowDirectFinal });

  const leaveId = String(leave?.id || '').trim();
  const existingMeta = getLeaveWorkflowMeta(leaveId, leave);
  const enrichedActor = enrichLeaveActorIdentity(actor) || actor;
  const requester = extractRequesterIdentity(leave, existingMeta);
  const requesterName = String(requester.name || 'Firm Staff').trim();
  const leaveType = String(leave.leave_type || leave.leaveType || 'Leave').trim();
  const startDate = String(leave.start_date || leave.startDate || '').slice(0, 10);
  const endDate = String(leave.end_date || leave.endDate || '').slice(0, 10);
  const nowIso = new Date().toISOString();
  const actorName = String(enrichedActor.name || enrichedActor.email || 'Final Approver').trim();
  const cleanNote = String(noteOrReason || '').trim().slice(0, 500);
  const cleanReason = extractCleanLeaveReason(leave.reason);

  if (decision === 'Rejected') {
    if (!cleanNote) {
      throw new Error('Please provide a reason for declining this leave request.');
    }
    const meta = saveLeaveWorkflowMeta(leaveId, {
      ...existingMeta,
      workflowStage: 'rejected',
      finalApproverId: enrichedActor.id || existingMeta.finalApproverId || null,
      finalApproverUserId: enrichedActor.userId || existingMeta.finalApproverUserId || null,
      finalApproverEmployeeId:
        enrichedActor.employeeId || existingMeta.finalApproverEmployeeId || null,
      finalApproverEmail: enrichedActor.email || existingMeta.finalApproverEmail || null,
      finalApproverName: actorName || existingMeta.finalApproverName || null,
      finalDecision: 'Rejected',
      finalNote: cleanNote,
      finalDecidedAt: nowIso,
      rejectionReason: cleanNote,
      rejectedBy: actorName,
      rejectedStage: 'final',
    });

    const backendSync = await syncLeaveActionToBackend({
      leaveId,
      action: 'reject',
      note: cleanNote,
      meta,
      cleanReason,
      leaveSnapshot: { ...leave, reason: cleanReason },
    });

    if (!backendSync.persistedToPocketBase) {
      await persistLeaveFieldsToPocketBase(
        leaveId,
        {
          status: 'Rejected',
          workflow_stage: 'rejected',
          approved_by: enrichedActor.userId || enrichedActor.id || null,
          final_decision: 'Rejected',
          final_note: cleanNote,
          final_decided_at: nowIso,
          rejection_reason: cleanNote,
          rejected_by: actorName,
          rejected_stage: 'final',
        },
        {
          status: 'Rejected',
          approved_by: enrichedActor.userId || enrichedActor.id || undefined,
        },
        undefined,
        meta,
        cleanReason
      );
    } else {
      invalidatePbCache('pb:list:leave_requests');
      invalidatePbCache('pb:page:leave_requests');
    }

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

  // Final Approval (either after forwarding or directly from pending_level1 / level1_approved)
  const countedWorkingDays = calculateUgandaWorkingDays(startDate, endDate, configuredHolidays);
  const actingProxy = Boolean(existingMeta.actingOnBehalfOfPartner);
  const isDirectFinal = Boolean(
    allowDirectFinal &&
      (existingMeta.workflowStage === 'pending_level1' ||
        existingMeta.workflowStage === 'level1_approved')
  );

  const meta = saveLeaveWorkflowMeta(leaveId, {
    ...existingMeta,
    workflowStage: 'approved',
    ...(isDirectFinal && existingMeta.workflowStage === 'pending_level1'
      ? {
          level1ApproverId: existingMeta.level1ApproverId || enrichedActor.id || null,
          level1ApproverUserId: existingMeta.level1ApproverUserId || enrichedActor.userId || null,
          level1ApproverEmployeeId:
            existingMeta.level1ApproverEmployeeId || enrichedActor.employeeId || null,
          level1ApproverEmail: existingMeta.level1ApproverEmail || enrichedActor.email || null,
          level1ApproverName: existingMeta.level1ApproverName || actorName,
          level1Decision: 'Approved',
          level1Note: cleanNote || existingMeta.level1Note || null,
          level1DecidedAt: existingMeta.level1DecidedAt || nowIso,
        }
      : {}),
    finalApproverId: enrichedActor.id || existingMeta.finalApproverId || null,
    finalApproverUserId: enrichedActor.userId || existingMeta.finalApproverUserId || null,
    finalApproverEmployeeId:
      enrichedActor.employeeId || existingMeta.finalApproverEmployeeId || null,
    finalApproverEmail: enrichedActor.email || existingMeta.finalApproverEmail || null,
    finalApproverName: actorName || existingMeta.finalApproverName || null,
    directFinalApproval: isDirectFinal || Boolean(existingMeta.directFinalApproval),
    finalDecision: 'Approved',
    finalNote: cleanNote || null,
    finalDecidedAt: nowIso,
    countedWorkingDays,
  });

  const backendSync = await syncLeaveActionToBackend({
    leaveId,
    action: 'final_approve',
    note: cleanNote,
    meta,
    cleanReason,
    leaveSnapshot: { ...leave, reason: cleanReason },
  });

  if (!backendSync.persistedToPocketBase) {
    await persistLeaveFieldsToPocketBase(
      leaveId,
      {
        status: 'Approved',
        workflow_stage: 'approved',
        approved_by: enrichedActor.userId || enrichedActor.id || null,
        ...(isDirectFinal && existingMeta.workflowStage === 'pending_level1'
          ? {
              level1_approver_id: meta.level1ApproverId,
              level1_approver_user_id: meta.level1ApproverUserId,
              level1_approver_employee_id: meta.level1ApproverEmployeeId,
              level1_approver_email: meta.level1ApproverEmail,
              level1_approver_name: meta.level1ApproverName,
              level1_decision: 'Approved',
              level1_note: meta.level1Note,
              level1_decided_at: meta.level1DecidedAt,
            }
          : {}),
        final_approver_id: meta.finalApproverId,
        final_approver_user_id: meta.finalApproverUserId,
        final_approver_employee_id: meta.finalApproverEmployeeId,
        final_approver_email: meta.finalApproverEmail,
        final_approver_name: meta.finalApproverName,
        acting_on_behalf_of_partner: actingProxy,
        direct_final_approval: Boolean(meta.directFinalApproval),
        final_decision: 'Approved',
        final_note: meta.finalNote,
        final_decided_at: nowIso,
        counted_working_days: countedWorkingDays,
      },
      {
        status: 'Approved',
        approved_by: enrichedActor.userId || enrichedActor.id || undefined,
      },
      undefined,
      meta,
      cleanReason
    );
  } else {
    invalidatePbCache('pb:list:leave_requests');
    invalidatePbCache('pb:page:leave_requests');
  }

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

export async function approveLeaveDirectly(params: {
  leave: Record<string, any>;
  actor: LeaveActorIdentity;
  noteOrReason?: string;
  configuredHolidays?: PublicHolidayConfig[];
}): Promise<LeaveWorkflowMetadata> {
  return decideLeaveFinal({
    leave: params.leave,
    actor: params.actor,
    decision: 'Approved',
    noteOrReason: params.noteOrReason,
    configuredHolidays: params.configuredHolidays,
    allowDirectFinal: true,
  });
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
    (isRequester ? 'Withdrawn by requester' : `Withdrawn by ${actorName}`);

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
    { status: 'Rejected' },
    meta,
    extractCleanLeaveReason(leave.reason)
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
  candidates.forEach((rawRow) => {
    const row = normalizeLeaveRecord(rawRow);
    const leaveId = String(row?.id || '').trim();
    if (!leaveId || seenLeaveIds.has(leaveId)) return;
    seenLeaveIds.add(leaveId);

    const display = getLeaveDisplayStatus(row);
    const meta = display.meta;
    if (display.statusBucket !== 'Approved') return;

    const { startDate, endDate } = resolveLeaveDateRange(row);
    if (!startDate || !endDate) {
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

function getLeaveRecordSortTimestamp(row: Record<string, any>): number {
  const candidates = [row?.created_at, row?.created, row?.updated_at, row?.updated, row?.start_date];
  for (const val of candidates) {
    if (!val) continue;
    const ms = Date.parse(String(val));
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}

function getLeaveRecordFreshnessTimestamp(row: Record<string, any>): number {
  const candidates = [
    row?.final_decided_at,
    row?.forwarded_at,
    row?.cancelled_at,
    row?.level1_decided_at,
    row?.updated_at,
    row?.updated,
    row?.created_at,
    row?.created,
  ];
  let maxMs = 0;
  for (const val of candidates) {
    if (!val) continue;
    const ms = Date.parse(String(val));
    if (Number.isFinite(ms) && ms > maxMs) maxMs = ms;
  }
  return maxMs;
}

function hasMeaningfulLeaveField(val: any): boolean {
  if (val === undefined || val === null) return false;
  if (typeof val === 'string') return val.trim().length > 0;
  if (Array.isArray(val)) return val.length > 0;
  return true;
}

/**
 * Deterministically merges two versions of the same leave request record across devices/sources.
 * Always keeps the most progressed workflow stage (or newest timestamp when tied) as primary,
 * while preserving non-empty metadata fields from the secondary copy so richer approver/audit
 * fields are never clobbered by nulls or blank strings.
 */
export function mergeLeaveRecordsDeterministic(
  existing: Record<string, any> | undefined | null,
  incoming: Record<string, any> | undefined | null,
  configuredHolidays?: PublicHolidayConfig[]
): Record<string, any> {
  if (!existing) return normalizeLeaveRecord(incoming || {}, configuredHolidays);
  if (!incoming) return normalizeLeaveRecord(existing || {}, configuredHolidays);

  const normExisting = normalizeLeaveRecord(existing, configuredHolidays);
  const normIncoming = normalizeLeaveRecord(incoming, configuredHolidays);
  const existingStage = getLeaveDisplayStatus(normExisting).stage;
  const incomingStage = getLeaveDisplayStatus(normIncoming).stage;
  const existingRank = getStageProgressionRank(existingStage);
  const incomingRank = getStageProgressionRank(incomingStage);
  const existingFreshness = getLeaveRecordFreshnessTimestamp(normExisting);
  const incomingFreshness = getLeaveRecordFreshnessTimestamp(normIncoming);
  const existingHistoryLen = Array.isArray(normExisting.forward_history)
    ? normExisting.forward_history.length
    : 0;
  const incomingHistoryLen = Array.isArray(normIncoming.forward_history)
    ? normIncoming.forward_history.length
    : 0;

  const preferIncoming =
    incomingRank > existingRank ||
    (incomingRank === existingRank && incomingFreshness > existingFreshness) ||
    (incomingRank === existingRank &&
      incomingFreshness === existingFreshness &&
      incomingHistoryLen >= existingHistoryLen);

  const primary = preferIncoming ? normIncoming : normExisting;
  const secondary = preferIncoming ? normExisting : normIncoming;

  const merged: Record<string, any> = { ...secondary };
  const authoritativeKeys = new Set([
    'status',
    'workflow_stage',
    'workflowStage',
    'final_decision',
    'final_decided_at',
    'forwarded_at',
    'forwarded_by_id',
    'forwarded_by_user_id',
    'forwarded_by_employee_id',
    'forwarded_by_email',
    'forwarded_by_name',
    'final_approver_id',
    'final_approver_user_id',
    'final_approver_employee_id',
    'final_approver_email',
    'final_approver_name',
    'direct_final_approval',
    'rejection_reason',
    'rejected_by',
    'cancellation_reason',
    'cancelled_by',
    'cancelled_at',
  ]);

  for (const [k, v] of Object.entries(primary)) {
    if (authoritativeKeys.has(k)) {
      if (v !== undefined && (v !== null || secondary[k] === undefined || secondary[k] === null)) {
        merged[k] = v;
      }
      continue;
    }
    if (hasMeaningfulLeaveField(v) || !hasMeaningfulLeaveField(secondary[k])) {
      merged[k] = v;
    }
  }

  return normalizeLeaveRecord(merged, configuredHolidays);
}

function buildLeaveSemanticFingerprint(row: Record<string, any>): string {
  const { startDate, endDate } = resolveLeaveDateRange(row);
  if (!startDate || !endDate) return '';
  const email = cleanToken(row.employee_email || row.employeeEmail || row.requester_email);
  const empId = cleanToken(row.employee_id || row.requester_employee_id || row.requester_user_id);
  const personKey = email || empId;
  if (!personKey) return '';
  const typeKey = cleanToken(row.leave_type || 'annual');
  return `${personKey}::${startDate}::${endDate}::${typeKey}`;
}

export async function fetchLiveLeaveRequests(options?: {
  forceRefresh?: boolean;
  pageSize?: number;
}): Promise<{ data: Record<string, any>[]; error: any | null; authoritative: boolean }> {
  const forceRefresh = Boolean(options?.forceRefresh);
  const pageSize = options?.pageSize ?? 200;

  if (forceRefresh) {
    invalidatePbCache('pb:list:leave_requests');
    invalidatePbCache('pb:page:leave_requests');
  }

  const byId = new Map<string, Record<string, any>>();
  const upsertRow = (raw: any) => {
    if (!raw || typeof raw !== 'object') return;
    const normalized = normalizeLeaveRecord(raw);
    const id = String(normalized?.id || '').trim();
    if (!id) return;
    const existing = byId.get(id);
    byId.set(id, existing ? mergeLeaveRecordsDeterministic(existing, normalized) : normalized);
  };

  let primaryError: any = null;
  let authoritative = false;

  const res = await safePbGetFullList<any>('leave_requests', {
    sort: '-created',
    pageSize,
    cacheTtlMs: 8000,
    skipCache: forceRefresh,
  });

  if (!res.error && Array.isArray(res.data)) {
    res.data.forEach(upsertRow);
  } else {
    primaryError = res.error;
  }

  // Fallback 1: If paginated query errored or returned empty, retry bare PocketBase getFullList (handles missing `created` sort field or transient failures)
  if ((res.error || byId.size === 0) && !res.missingCollection) {
    try {
      const directList = await pb.collection('leave_requests').getFullList({
        batch: 200,
        requestKey: null,
      });
      if (Array.isArray(directList)) {
        directList.forEach(upsertRow);
        primaryError = null;
      }
    } catch (directErr: any) {
      if (!primaryError) primaryError = directErr;
    }
  }

  // Fallback 2: Cross-check authenticated backend /api/hr/leave-requests (handles restrictive client listRule or server-verified Super Admin reads; cleanly ignores 404/405/501/HTML on static hosts)
  if (typeof window !== 'undefined') {
    const token = pb.authStore.token || '';
    if (token) {
      try {
        const apiRes = await fetch('/api/hr/leave-requests', {
          headers: { Authorization: `Bearer ${token}` },
        });
        const ct = String(apiRes.headers.get('content-type') || '').toLowerCase();
        if (apiRes.ok && ct.includes('application/json')) {
          const json = await apiRes.json().catch(() => null);
          if (Array.isArray(json?.data)) {
            json.data.forEach(upsertRow);
            primaryError = null;
            if (json.authoritative) {
              authoritative = true;
            }
          }
        }
      } catch {
        // ignore when backend proxy is unavailable
      }
    }
  }

  const sorted = Array.from(byId.values()).sort(
    (a, b) =>
      getLeaveRecordSortTimestamp(b) - getLeaveRecordSortTimestamp(a) ||
      String(b?.id || '').localeCompare(String(a?.id || ''))
  );

  if (sorted.length > 0 || (authoritative && !primaryError)) {
    writeCachedLeaveRequestsSnapshot(sorted);
  }

  return {
    data: sorted,
    error: sorted.length > 0 ? null : primaryError,
    authoritative,
  };
}

export async function loadAllLeaveRequestsMerged(forceRefresh: boolean = false): Promise<Record<string, any>[]> {
  const liveRes = await fetchLiveLeaveRequests({ forceRefresh, pageSize: 200 });

  const byId = new Map<string, Record<string, any>>();
  const remoteFingerprints = new Set<string>();
  if (Array.isArray(liveRes.data)) {
    liveRes.data.forEach((row) => {
      const normalized = normalizeLeaveRecord(row);
      const id = String(normalized?.id || '').trim();
      if (!id) return;
      const existing = byId.get(id);
      const mergedRec = existing ? mergeLeaveRecordsDeterministic(existing, normalized) : normalized;
      byId.set(id, mergedRec);
      const fp = buildLeaveSemanticFingerprint(mergedRec);
      if (fp) remoteFingerprints.add(fp);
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
            const normalized = normalizeLeaveRecord(row);
            const id = String(normalized?.id || '').trim();
            if (!id) return;
            if (byId.has(id)) {
              byId.set(id, mergeLeaveRecordsDeterministic(byId.get(id), normalized));
              return;
            }
            // Do not resurrect stale local temp duplicates once an authoritative remote record with the same span exists
            const fp = buildLeaveSemanticFingerprint(normalized);
            if (fp && remoteFingerprints.has(fp) && !isValidPocketBaseId(id)) {
              return;
            }
            if (liveRes.authoritative && isValidPocketBaseId(id)) {
              return;
            }
            byId.set(id, normalized);
          });
        }
      } catch {
        // ignore parse issues
      }
    });
  }

  const merged = Array.from(byId.values());
  const metaMap = readLeaveWorkflowMetaMap();
  const enriched = merged.map((rawRow) => {
    const row = normalizeLeaveRecord(rawRow);
    const id = String(row?.id || '').trim();
    const meta = id ? metaMap[id] : undefined;
    if (!meta) return row;
    const rowDisplay = getLeaveDisplayStatus(row);
    const rowStatusNorm = cleanToken(row.status);
    const remoteTerminal =
      rowStatusNorm === 'approved' ||
      rowStatusNorm === 'rejected' ||
      rowStatusNorm === 'declined' ||
      rowStatusNorm === 'cancelled' ||
      rowStatusNorm === 'canceled';
    const rowRank = getStageProgressionRank(rowDisplay.stage);
    const metaRank = getStageProgressionRank(meta.workflowStage);
    const allowMetaStage = !remoteTerminal && metaRank >= rowRank;
    const effectiveStage = allowMetaStage
      ? meta.workflowStage || row.workflow_stage
      : row.workflow_stage || rowDisplay.stage;
    return normalizeLeaveRecord({
      ...row,
      reason: extractCleanLeaveReason(row.reason),
      workflow_stage: effectiveStage,
      level1_approver_id: row.level1_approver_id ?? meta.level1ApproverId,
      level1_approver_user_id: row.level1_approver_user_id ?? meta.level1ApproverUserId,
      level1_approver_employee_id: row.level1_approver_employee_id ?? meta.level1ApproverEmployeeId,
      level1_approver_name: row.level1_approver_name ?? meta.level1ApproverName,
      level1_approver_email: row.level1_approver_email ?? meta.level1ApproverEmail,
      level1_decision: row.level1_decision ?? meta.level1Decision,
      level1_note: row.level1_note ?? meta.level1Note,
      final_route_type: row.final_route_type ?? meta.finalRouteType,
      final_approver_id: row.final_approver_id ?? meta.finalApproverId,
      final_approver_user_id: row.final_approver_user_id ?? meta.finalApproverUserId,
      final_approver_employee_id: row.final_approver_employee_id ?? meta.finalApproverEmployeeId,
      final_approver_name: row.final_approver_name ?? meta.finalApproverName,
      final_approver_email: row.final_approver_email ?? meta.finalApproverEmail,
      acting_on_behalf_of_partner: row.acting_on_behalf_of_partner ?? meta.actingOnBehalfOfPartner,
      forwarded_by_id: row.forwarded_by_id ?? meta.forwardedById,
      forwarded_by_user_id: row.forwarded_by_user_id ?? meta.forwardedByUserId,
      forwarded_by_employee_id: row.forwarded_by_employee_id ?? meta.forwardedByEmployeeId,
      forwarded_by_email: row.forwarded_by_email ?? meta.forwardedByEmail,
      forwarded_by_name: row.forwarded_by_name ?? meta.forwardedByName,
      forwarded_at: row.forwarded_at ?? meta.forwardedAt,
      forwarded_note: row.forwarded_note ?? meta.forwardedNote,
      forward_history: row.forward_history ?? meta.forwardHistory,
      direct_final_approval: row.direct_final_approval ?? meta.directFinalApproval,
      rejection_reason: row.rejection_reason ?? meta.rejectionReason,
      rejected_by: row.rejected_by ?? meta.rejectedBy,
      cancellation_reason: row.cancellation_reason ?? meta.cancellationReason,
      cancelled_by: row.cancelled_by ?? meta.cancelledBy,
      cancelled_at: row.cancelled_at ?? meta.cancelledAt,
      requester_user_id: row.requester_user_id ?? meta.requesterUserId,
      requester_employee_id: row.requester_employee_id ?? meta.requesterEmployeeId,
      requester_email: row.requester_email ?? meta.requesterEmail,
      requester_name: row.requester_name ?? meta.requesterName,
      status: remoteTerminal
        ? row.status
        : allowMetaStage && meta.workflowStage === 'approved'
        ? 'Approved'
        : allowMetaStage && meta.workflowStage === 'cancelled'
        ? 'Cancelled'
        : allowMetaStage && meta.workflowStage === 'rejected'
        ? 'Rejected'
        : row.status,
    });
  });

  const sortedEnriched = enriched.sort(
    (a, b) =>
      getLeaveRecordSortTimestamp(b) - getLeaveRecordSortTimestamp(a) ||
      String((b as any)?.id || '').localeCompare(String((a as any)?.id || ''))
  );
  if (sortedEnriched.length > 0) {
    writeCachedLeaveRequestsSnapshot(sortedEnriched);
  }
  return sortedEnriched;
}

export async function findLeaveRequestById(
  leaveId: string,
  candidates?: Record<string, any>[]
): Promise<Record<string, any> | null> {
  const key = String(leaveId || '').trim();
  if (!key) return null;
  const fromCandidates = (candidates || []).find((r) => String(r?.id || '').trim() === key);
  if (fromCandidates) return normalizeLeaveRecord(fromCandidates);
  const all = await loadAllLeaveRequestsMerged(true);
  return all.find((r) => String(r?.id || '').trim() === key) || null;
}

export async function loadUnifiedStaffDirectorySafe(
  fallbackUsers?: any[],
  forceRefresh: boolean = false
): Promise<UnifiedStaffMember[]> {
  return loadUnifiedDirectory({
    forceRefresh,
    reconcile: false,
    fallbackUsers,
  });
}

/**
 * Counts how many pending leave requests are actionable by (or assigned to) the current actor
 * so sidebar/mobile Approvals badges stay in sync across all sessions.
 */
export function countPendingLeaveApprovalsForActor(
  leaveRequests: Array<Record<string, any>>,
  rawActor?: (LeaveActorIdentity & {
    isLevel1Approver?: boolean;
    isLevel2Approver?: boolean;
    isFinalApprover?: boolean;
    isBranchAdmin?: boolean;
    isSuperAdmin?: boolean;
    isAdminFinanceAssistant?: boolean;
  }) | null,
  isBroadApprover: boolean = false
): number {
  if (!Array.isArray(leaveRequests) || leaveRequests.length === 0) return 0;
  const actor = enrichLeaveActorIdentity(rawActor);
  let count = 0;
  for (const rawRow of leaveRequests) {
    const leave = normalizeLeaveRecord(rawRow);
    const display = getLeaveDisplayStatus(leave);
    if (display.statusBucket !== 'Pending') continue;
    if (actor && isLeaveRequester(actor, leave)) continue;

    if (!actor) {
      if (isBroadApprover) count += 1;
      continue;
    }

    const canActOnStage =
      canActorReviewLevel1(actor, leave) ||
      canActorRouteLevel1(actor, leave) ||
      canActorReviewFinal(actor, leave);

    if (canActOnStage) {
      count += 1;
      continue;
    }

    if (isBroadApprover) {
      const hasAssignedApprover = Boolean(
        extractLevel1Identity(display.meta) || extractFinalIdentity(display.meta)
      );
      if (!hasAssignedApprover) {
        count += 1;
      }
    }
  }
  return count;
}

/**
 * Builds cross-session LeaveNotificationItems directly from live leave_requests records
 * so approvers see unread notifications when a request is submitted or forwarded to them
 * (even when submitted from another browser/device), and requesters see recent decisions.
 */
export function buildApproverAndRequesterLeaveNotifications(params: {
  leaveRequests: Array<Record<string, any>>;
  currentActor?: (LeaveActorIdentity & {
    isSuperAdmin?: boolean;
    isAdminFinanceAssistant?: boolean;
    isLevel1Approver?: boolean;
    isLevel2Approver?: boolean;
    isFinalApprover?: boolean;
    isBranchAdmin?: boolean;
  }) | null;
  staffDirectory?: UnifiedStaffMember[];
}): LeaveNotificationItem[] {
  const { leaveRequests, staffDirectory = [] } = params;
  const currentActor = enrichLeaveActorIdentity(params.currentActor);
  if (!Array.isArray(leaveRequests) || leaveRequests.length === 0) return [];

  const staffLookup = new Map<string, UnifiedStaffMember>();
  staffDirectory.forEach((m) => {
    if (m.id) staffLookup.set(cleanToken(m.id), m);
    if (m.userId) staffLookup.set(cleanToken(m.userId), m);
    if (m.employeeId) staffLookup.set(cleanToken(m.employeeId), m);
    if (m.email) staffLookup.set(cleanToken(m.email), m);
  });

  const actorCanUnassignedFallback = Boolean(
    currentActor?.isSuperAdmin ||
      (currentActor as any)?.canApproveLeave ||
      (currentActor as any)?.can_approve_leave ||
      currentActor?.isLevel1Approver ||
      currentActor?.isLevel2Approver ||
      currentActor?.isFinalApprover
  );
  const nowMs = Date.now();
  const fourteenDaysMs = 14 * 24 * 60 * 60 * 1000;
  const synthesized: LeaveNotificationItem[] = [];

  for (const rawRow of leaveRequests) {
    const leave = normalizeLeaveRecord(rawRow);
    const leaveId = String(leave?.id || '').trim();
    if (!leaveId) continue;

    const display = getLeaveDisplayStatus(leave);
    const meta = display.meta;
    const requester = extractRequesterIdentity(leave, meta);
    const matchedRequester =
      staffLookup.get(cleanToken(requester.employeeId)) ||
      staffLookup.get(cleanToken(requester.userId)) ||
      staffLookup.get(cleanToken(requester.email)) ||
      staffLookup.get(cleanToken(requester.id));

    const requesterName = String(
      matchedRequester?.fullName ||
        requester.name ||
        leave?.employeeName ||
        leave?.employee_name ||
        'Staff Member'
    ).trim();
    const leaveType = String(leave?.leave_type || leave?.leaveType || 'Leave').trim();
    const startDate = String(leave?.start_date || leave?.startDate || '').slice(0, 10);
    const endDate = String(leave?.end_date || leave?.endDate || startDate).slice(0, 10);
    const workingDays = Number(
      meta.countedWorkingDays ?? meta.requestedWorkingDays ?? leave?.days ?? 0
    ) || undefined;
    const createdStr = String(
      meta.finalDecidedAt ||
        meta.level1DecidedAt ||
        leave?.updated ||
        leave?.created ||
        new Date().toISOString()
    );
    const parsedMs = new Date(createdStr).getTime();
    const createdAtMs = Number.isFinite(parsedMs) ? parsedMs : nowMs;
    const createdAt = Number.isFinite(parsedMs)
      ? new Date(parsedMs).toISOString()
      : new Date().toISOString();

    const isSelfRequester = Boolean(currentActor && isLeaveRequester(currentActor, leave));

    if (display.stage === 'pending_level1') {
      if (isSelfRequester) continue;
      const l1Target = extractLevel1Identity(meta);
      const isDirectTarget = Boolean(
        currentActor && l1Target && isSameLeaveIdentity(currentActor, l1Target)
      );
      if (!l1Target && !actorCanUnassignedFallback) continue;
      if (l1Target && currentActor && !isDirectTarget) continue;

      const targetRecipient = l1Target || currentActor;
      if (!targetRecipient) continue;
      const dedupeKey = `l1_req::${leaveId}::${targetRecipient.email || targetRecipient.id || 'approver'}`;
      const candidate: LeaveNotificationItem = {
        id: `sync_${dedupeKey}`,
        type: 'level1_review_requested',
        leaveRequestId: leaveId,
        employeeId: requester.employeeId || null,
        employeeName: requesterName,
        leaveType,
        startDate,
        endDate,
        workingDays,
        title: `Leave Approval Needed: ${requesterName}`,
        subtitle: `${leaveType} · ${startDate} to ${endDate}${workingDays ? ` (${workingDays}d)` : ''}`,
        body: `${requesterName} submitted a ${leaveType} request${
          workingDays ? ` (${workingDays} working day${workingDays === 1 ? '' : 's'})` : ''
        } awaiting your review.`,
        badgeLabel: 'Pending Approval',
        badgeTone: 'gold',
        audience: 'targeted',
        ...buildRecipientFields(targetRecipient),
        actorName: requesterName,
        createdAt,
        createdAtMs,
        readByKeys: [],
        dedupeKey,
      };
      if (!currentActor || isDirectTarget || (!l1Target && actorCanUnassignedFallback) || isLeaveNotificationForUser(candidate, currentActor)) {
        synthesized.push(candidate);
      }
    } else if (display.stage === 'level1_approved') {
      if (isSelfRequester) continue;
      const l1Target = extractLevel1Identity(meta);
      const isDirectTarget = Boolean(
        currentActor && l1Target && isSameLeaveIdentity(currentActor, l1Target)
      );
      if (!l1Target && !actorCanUnassignedFallback) continue;
      if (l1Target && currentActor && !isDirectTarget) continue;
      const targetRecipient = l1Target || currentActor;
      if (!targetRecipient) continue;
      const dedupeKey = `l1_route::${leaveId}`;
      const candidate: LeaveNotificationItem = {
        id: `sync_${dedupeKey}`,
        type: 'level1_review_requested',
        leaveRequestId: leaveId,
        employeeId: requester.employeeId || null,
        employeeName: requesterName,
        leaveType,
        startDate,
        endDate,
        workingDays,
        title: `Forward to Final Approver: ${requesterName}`,
        subtitle: `${leaveType} · ${startDate} to ${endDate}`,
        body: `Level 1 approved ${requesterName}'s ${leaveType} request. Route to Final Approver to complete review.`,
        badgeLabel: 'Pending Routing',
        badgeTone: 'gold',
        audience: 'targeted',
        ...buildRecipientFields(targetRecipient),
        actorName: requesterName,
        createdAt,
        createdAtMs,
        readByKeys: [],
        dedupeKey,
      };
      synthesized.push(candidate);
    } else if (display.stage === 'awaiting_final_approval') {
      if (isSelfRequester) continue;
      const finalTarget = extractFinalIdentity(meta);
      const isDirectTarget = Boolean(
        currentActor && finalTarget && isSameLeaveIdentity(currentActor, finalTarget)
      );
      if (!finalTarget && currentActor && isLeaveLevel1Approver(currentActor, leave)) {
        continue;
      }
      if (!finalTarget && !actorCanUnassignedFallback) continue;
      if (finalTarget && currentActor && !isDirectTarget) continue;
      const targetRecipient = finalTarget || currentActor;
      if (!targetRecipient) continue;
      const actingProxy = Boolean(meta.actingOnBehalfOfPartner);
      const actorName = String(
        meta.forwardedByName || meta.level1ApproverName || 'Approver'
      ).trim();
      const fwdNote = String(meta.forwardedNote || '').trim();
      const dedupeKey = `final_req::${leaveId}::${targetRecipient.email || targetRecipient.id || 'final'}`;
      const candidate: LeaveNotificationItem = {
        id: `sync_${dedupeKey}`,
        type: 'final_review_requested',
        leaveRequestId: leaveId,
        employeeId: requester.employeeId || null,
        employeeName: requesterName,
        leaveType,
        startDate,
        endDate,
        workingDays,
        title: `Leave Approval Forwarded: ${requesterName}`,
        subtitle: `${leaveType} · ${startDate} to ${endDate}${actingProxy ? ' · Partner Proxy' : ''}`,
        body: `${actorName} forwarded ${requesterName}'s ${leaveType} request to you${
          actingProxy ? ' as Kampala Admin acting on behalf of the partner' : ''
        } for approval.${fwdNote ? ` Note: ${fwdNote}` : ''}`,
        badgeLabel: 'Pending Approval',
        badgeTone: 'gold',
        audience: 'targeted',
        ...buildRecipientFields(targetRecipient),
        actorName,
        createdAt,
        createdAtMs,
        readByKeys: [],
        dedupeKey,
      };
      if (!currentActor || isDirectTarget || (!finalTarget && actorCanUnassignedFallback) || isLeaveNotificationForUser(candidate, currentActor)) {
        synthesized.push(candidate);
      }
    } else if (
      (display.stage === 'approved' || display.stage === 'rejected') &&
      nowMs - createdAtMs <= fourteenDaysMs &&
      (!currentActor || isSelfRequester)
    ) {
      const isApproved = display.stage === 'approved';
      const dedupeKey = isApproved ? `final_approved::${leaveId}` : `leave_rejected::${leaveId}`;
      const actorName = String(
        isApproved
          ? meta.finalApproverName || meta.level1ApproverName || 'Approver'
          : meta.rejectedBy || meta.finalApproverName || meta.level1ApproverName || 'Approver'
      ).trim();
      synthesized.push({
        id: `sync_${dedupeKey}`,
        type: isApproved ? 'final_approved' : 'leave_rejected',
        leaveRequestId: leaveId,
        employeeId: requester.employeeId || null,
        employeeName: requesterName,
        leaveType,
        startDate,
        endDate,
        workingDays,
        title: isApproved ? `Leave Approved: ${leaveType}` : `Leave Request Declined: ${leaveType}`,
        subtitle: isApproved
          ? `${workingDays || ''} working day${workingDays === 1 ? '' : 's'} · ${startDate} to ${endDate}`.trim()
          : `Declined by ${actorName} · ${startDate} to ${endDate}`,
        body: isApproved
          ? `${actorName} granted final approval for your ${leaveType}.`
          : `Declined: ${String(meta.rejectionReason || 'Not approved').replace(/\.+$/, '')}. No leave balance deducted.`,
        badgeLabel: isApproved ? 'Approved' : 'Declined',
        badgeTone: isApproved ? 'success' : 'danger',
        audience: 'targeted',
        ...buildRecipientFields(requester),
        actorName,
        createdAt,
        createdAtMs,
        readByKeys: [],
        dedupeKey,
      });
    }
  }

  return synthesized;
}

export function mergeLeaveNotificationsWithSynced(
  localItems: LeaveNotificationItem[],
  syncedItems: LeaveNotificationItem[]
): LeaveNotificationItem[] {
  const byKey = new Map<string, LeaveNotificationItem>();
  const keyFor = (item: LeaveNotificationItem) =>
    item.dedupeKey ? item.dedupeKey : `${item.type}::${item.leaveRequestId}::${item.id}`;

  for (const item of localItems || []) {
    byKey.set(keyFor(item), item);
  }
  for (const synced of syncedItems || []) {
    const k = keyFor(synced);
    const existing = byKey.get(k);
    if (!existing) {
      byKey.set(k, synced);
    } else {
      const mergedReads = Array.from(
        new Set([...(existing.readByKeys || []), ...(synced.readByKeys || [])])
      );
      byKey.set(k, {
        ...synced,
        ...existing,
        id: existing.id || synced.id,
        readByKeys: mergedReads,
        recipientUserIds:
          existing.recipientUserIds && existing.recipientUserIds.length > 0
            ? existing.recipientUserIds
            : synced.recipientUserIds,
        recipientEmployeeIds:
          existing.recipientEmployeeIds && existing.recipientEmployeeIds.length > 0
            ? existing.recipientEmployeeIds
            : synced.recipientEmployeeIds,
        recipientEmails:
          existing.recipientEmails && existing.recipientEmails.length > 0
            ? existing.recipientEmails
            : synced.recipientEmails,
        recipientNames:
          existing.recipientNames && existing.recipientNames.length > 0
            ? existing.recipientNames
            : synced.recipientNames,
      });
    }
  }

  return Array.from(byKey.values()).sort(
    (a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0)
  );
}

// ============================================================================
// Single Source of Truth for Staff Leave Balances & Projected Remaining Days
// ============================================================================

export interface CanonicalStaffLeaveBalance {
  employee_id: string;
  user_id?: string | null;
  email: string | null;
  full_name: string;
  job_title: string | null;
  department: string | null;
  year: number;
  annual_entitlement: number;
  carry_over_days: number;
  /** Approved annual leave working days deducted from annual_entitlement */
  used_days: number;
  /** Pending annual leave working days awaiting approval */
  pending_days: number;
  /** Approved non-annual leave working days (e.g. Sick, Study, Compassionate) */
  other_used_days: number;
  /** Remaining annual leave days after approved requests: max(0, entitlement - used) */
  remaining_days: number;
  /** Projected remaining annual leave days after approved + pending requests */
  projected_remaining_days: number;
  remaining_percent: number;
  /** Per-leave-type rows from the unified balance report */
  rowsByTypeCode: Record<string, EmployeeLeaveTypeBalanceRow>;
}

export interface ComputeStaffLeaveBalancesParams {
  year?: number;
  employees: LeaveReportEmployeeInput[];
  leaveRequests: Array<Record<string, any>>;
  leaveTypes?: LeaveTypePolicy[];
  snapshots?: LeaveYearSnapshotRecord[];
  initialAllocations?: StaffInitialLeaveAllocationRecord[];
  adjustments?: LeaveBalanceAdjustmentRecord[];
  configuredHolidays?: PublicHolidayConfig[];
  defaultAnnualEntitlement?: number;
  employeeIds?: string[];
  includeInactiveTypes?: boolean;
}

export interface ComputeStaffLeaveBalancesResult {
  year: number;
  report: LeaveBalanceReportSummary;
  balances: CanonicalStaffLeaveBalance[];
  byEmployeeId: Record<string, CanonicalStaffLeaveBalance>;
  byEmail: Record<string, CanonicalStaffLeaveBalance>;
  rowsByEmployeeKey: Record<string, EmployeeLeaveTypeBalanceRow[]>;
}

/**
 * Single synchronous calculation path for staff leave balances, remaining days,
 * and projected remaining days across every HR/leave view, report, and modal.
 */
export function computeStaffLeaveBalances(
  params: ComputeStaffLeaveBalancesParams
): ComputeStaffLeaveBalancesResult {
  const targetYear = params.year ?? getCurrentEatYear();
  const basePolicies =
    params.leaveTypes !== undefined && params.leaveTypes.length > 0
      ? params.leaveTypes
      : readCachedLeaveTypes();

  const effectivePolicies: LeaveTypePolicy[] =
    params.defaultAnnualEntitlement !== undefined
      ? basePolicies.map((p) =>
          p.code === 'annual'
            ? { ...p, permittedDays: Math.max(0, params.defaultAnnualEntitlement!) }
            : p
        )
      : basePolicies;

  const filterIdSet =
    params.employeeIds && params.employeeIds.length > 0
      ? new Set(params.employeeIds.map((id) => String(id).trim().toLowerCase()).filter(Boolean))
      : null;

  // Deduplicate employee inputs into canonical records so user_id & employee_id never split balances
  const canonicalEmployees: Array<LeaveReportEmployeeInput & { aliases: string[] }> = [];
  const aliasToEmpIndex = new Map<string, number>();

  for (const rawEmp of params.employees || []) {
    if (!rawEmp) continue;
    const raw = rawEmp as any;
    const idStr = String(raw.id || raw.employee_id || raw.employeeId || '').trim();
    const empIdStr = String(raw.employee_id || raw.employeeId || '').trim();
    const userIdStr = String(raw.user_id || raw.userId || raw.linked_profile_id || '').trim();
    const emailStr = String(raw.email || '').trim().toLowerCase();
    const aliases = Array.from(
      new Set([idStr, empIdStr, userIdStr, emailStr].map((v) => v.toLowerCase()).filter(Boolean))
    );
    if (aliases.length === 0) continue;

    let existingIdx = -1;
    for (const a of aliases) {
      const hit = aliasToEmpIndex.get(a);
      if (hit !== undefined) {
        existingIdx = hit;
        break;
      }
    }

    if (existingIdx >= 0) {
      const existing = canonicalEmployees[existingIdx];
      const mergedAliases = Array.from(new Set([...existing.aliases, ...aliases]));
      canonicalEmployees[existingIdx] = {
        ...existing,
        id: empIdStr || existing.id || idStr || userIdStr,
        user_id: existing.user_id || userIdStr || null,
        email: existing.email || raw.email || null,
        full_name: existing.full_name || raw.full_name || raw.name || null,
        first_name: existing.first_name || raw.first_name || null,
        last_name: existing.last_name || raw.last_name || null,
        department: existing.department || raw.department || raw.branchName || raw.branch || null,
        job_title: existing.job_title || raw.job_title || raw.roleTitle || null,
        aliases: mergedAliases,
      };
      mergedAliases.forEach((a) => aliasToEmpIndex.set(a, existingIdx));
    } else {
      const idx = canonicalEmployees.length;
      canonicalEmployees.push({
        ...rawEmp,
        id: empIdStr || idStr || userIdStr || emailStr,
        user_id: userIdStr || null,
        email: raw.email ? String(raw.email).trim() : null,
        full_name: raw.full_name || raw.name || null,
        first_name: raw.first_name || null,
        last_name: raw.last_name || null,
        department: raw.department || raw.branchName || raw.branch || null,
        job_title: raw.job_title || raw.roleTitle || null,
        aliases,
      });
      aliases.forEach((a) => aliasToEmpIndex.set(a, idx));
    }
  }

  const scopedEmployees = filterIdSet
    ? canonicalEmployees.filter((emp) => emp.aliases.some((a) => filterIdSet.has(a)))
    : canonicalEmployees;

  // Deduplicate & normalize leave requests deterministically before computing balances
  const leaveById = new Map<string, Record<string, any>>();
  const leavesWithoutId: Record<string, any>[] = [];
  for (const rawLr of params.leaveRequests || []) {
    if (!rawLr || typeof rawLr !== 'object') continue;
    const norm = normalizeLeaveRecord(rawLr, params.configuredHolidays);
    const id = String(norm.id || '').trim();
    if (!id) {
      leavesWithoutId.push(norm);
      continue;
    }
    const prev = leaveById.get(id);
    leaveById.set(
      id,
      prev ? mergeLeaveRecordsDeterministic(prev, norm, params.configuredHolidays) : norm
    );
  }
  const normalizedLeaves = [...Array.from(leaveById.values()), ...leavesWithoutId];

  const reportInputs: LeaveReportRequestInput[] = normalizedLeaves.map((lr) => {
    const { startDate, endDate } = resolveLeaveDateRange(lr);
    const display = getLeaveDisplayStatus(lr);
    return {
      ...lr,
      id: String(lr.id || ''),
      employee_id: String(lr.employee_id || lr.requester_employee_id || lr.requester_user_id || ''),
      leave_type: String(lr.leave_type || lr.leaveType || 'Annual Leave'),
      start_date: startDate,
      end_date: endDate,
      status: display.statusBucket,
      workflow_stage: display.stage,
      employeeEmail: lr.employee_email || lr.employeeEmail || lr.requester_email || display.meta.requesterEmail || null,
    };
  });

  const report = buildLeaveBalanceReport({
    year: targetYear,
    employees: scopedEmployees,
    leaveRequests: reportInputs,
    leaveTypes: effectivePolicies,
    snapshots: params.snapshots,
    initialAllocations: params.initialAllocations,
    adjustments: params.adjustments,
    configuredHolidays: params.configuredHolidays,
    includeInactiveTypes: params.includeInactiveTypes,
  });

  const rowsByCanonicalId = new Map<string, EmployeeLeaveTypeBalanceRow[]>();
  report.rows.forEach((row) => {
    const key = String(row.employeeId || '').trim().toLowerCase();
    const list = rowsByCanonicalId.get(key) || [];
    list.push(row);
    rowsByCanonicalId.set(key, list);
  });

  const balances: CanonicalStaffLeaveBalance[] = [];
  const byEmployeeId: Record<string, CanonicalStaffLeaveBalance> = {};
  const byEmail: Record<string, CanonicalStaffLeaveBalance> = {};
  const rowsByEmployeeKey: Record<string, EmployeeLeaveTypeBalanceRow[]> = {};

  for (const emp of scopedEmployees) {
    const canonicalKey = String(emp.id || '').trim().toLowerCase();
    const empRows = rowsByCanonicalId.get(canonicalKey) || [];
    const rowsByTypeCode: Record<string, EmployeeLeaveTypeBalanceRow> = {};
    let annualRow: EmployeeLeaveTypeBalanceRow | undefined;
    let otherUsedDays = 0;

    for (const r of empRows) {
      rowsByTypeCode[r.leaveTypeCode] = r;
      if (r.leaveTypeCode === 'annual' || isAnnualLeaveType(r.leaveTypeName, effectivePolicies)) {
        if (!annualRow) annualRow = r;
      } else {
        otherUsedDays += r.approvedDays;
      }
    }

    const fallbackAnnualEntitlement =
      params.defaultAnnualEntitlement ??
      effectivePolicies.find((p) => p.code === 'annual')?.permittedDays ??
      21;
    const annualEntitlement = annualRow ? annualRow.totalEntitlement : fallbackAnnualEntitlement;
    const usedDays = annualRow ? annualRow.approvedDays : 0;
    const pendingDays = annualRow ? annualRow.pendingDays : 0;
    const remainingDays = annualRow
      ? annualRow.remainingDays
      : Math.max(0, annualEntitlement - usedDays);
    const projectedRemainingDays = annualRow
      ? annualRow.projectedRemainingDays
      : Math.max(0, annualEntitlement - usedDays - pendingDays);
    const remainingPercent =
      annualEntitlement > 0
        ? Math.min(100, Math.max(0, Math.round((remainingDays / annualEntitlement) * 100)))
        : 0;

    const fullName = String(
      emp.full_name ||
        `${String(emp.first_name || '').trim()} ${String(emp.last_name || '').trim()}`.trim() ||
        emp.email ||
        'Staff Member'
    ).trim();

    const record: CanonicalStaffLeaveBalance = {
      employee_id: String(emp.id),
      user_id: emp.user_id || null,
      email: emp.email ? String(emp.email).trim() : null,
      full_name: fullName,
      job_title: emp.job_title ? String(emp.job_title).trim() : null,
      department: emp.department ? String(emp.department).trim() : null,
      year: targetYear,
      annual_entitlement: annualEntitlement,
      carry_over_days: annualRow?.carryOverDays ?? 0,
      used_days: usedDays,
      pending_days: pendingDays,
      other_used_days: otherUsedDays,
      remaining_days: remainingDays,
      projected_remaining_days: projectedRemainingDays,
      remaining_percent: remainingPercent,
      rowsByTypeCode,
    };

    balances.push(record);
    emp.aliases.forEach((alias) => {
      byEmployeeId[alias] = record;
      rowsByEmployeeKey[alias] = empRows;
    });
    if (record.email) {
      const emKey = record.email.trim().toLowerCase();
      byEmail[emKey] = record;
      rowsByEmployeeKey[emKey] = empRows;
    }
  }

  balances.sort((a, b) => a.full_name.localeCompare(b.full_name));

  return {
    year: targetYear,
    report,
    balances,
    byEmployeeId,
    byEmail,
    rowsByEmployeeKey,
  };
}

/**
 * Computes consistent remaining days and projected remaining days for a specific leave request
 * using the single `computeStaffLeaveBalances` calculation path.
 */
export function resolveLeaveRequestBalanceImpact(params: {
  leave: Record<string, any>;
  year?: number;
  employees?: LeaveReportEmployeeInput[];
  leaveRequests: Array<Record<string, any>>;
  leaveTypes?: LeaveTypePolicy[];
  snapshots?: LeaveYearSnapshotRecord[];
  initialAllocations?: StaffInitialLeaveAllocationRecord[];
  adjustments?: LeaveBalanceAdjustmentRecord[];
  configuredHolidays?: PublicHolidayConfig[];
}): {
  startDate: string;
  endDate: string;
  breakdown: ReturnType<typeof calculateUgandaLeaveBreakdown>;
  workingDays: number;
  daysInYear: number;
  primaryYear: number;
  balanceRow: EmployeeLeaveTypeBalanceRow | null;
  remainingDays: number | null;
  pendingDays: number | null;
  projectedRemainingDays: number | null;
  updatedRemainingDays: number | null;
} {
  const normalizedLeave = normalizeLeaveRecord(params.leave, params.configuredHolidays);
  const { startDate, endDate } = resolveLeaveDateRange(normalizedLeave);
  const breakdown = calculateUgandaLeaveBreakdown(startDate, endDate, params.configuredHolidays);
  const workingDays = resolveLeaveWorkingDays(normalizedLeave, params.configuredHolidays);
  const primaryYear =
    params.year ?? (Number(String(startDate || '').slice(0, 4)) || getCurrentEatYear());
  const splitByYear = splitLeaveWorkingDaysByYear(startDate, endDate, params.configuredHolidays);
  const daysInYear = splitByYear[primaryYear] ?? workingDays;
  const display = getLeaveDisplayStatus(normalizedLeave);
  const requester = extractRequesterIdentity(normalizedLeave, display.meta);

  const syntheticEmployee: LeaveReportEmployeeInput = {
    id: String(
      requester.employeeId || requester.userId || requester.id || normalizedLeave.employee_id || requester.email || 'staff'
    ).trim(),
    user_id: requester.userId || normalizedLeave.requester_user_id || null,
    email: requester.email || normalizedLeave.employee_email || normalizedLeave.employeeEmail || null,
    full_name: requester.name || normalizedLeave.employee_name || normalizedLeave.employeeName || 'Staff Member',
  };

  const employeePool =
    params.employees && params.employees.length > 0
      ? [...params.employees, syntheticEmployee]
      : [syntheticEmployee];

  const leaveId = String(normalizedLeave.id || '').trim();
  const hasThisLeave = leaveId
    ? (params.leaveRequests || []).some((r) => String(r?.id || '').trim() === leaveId)
    : false;
  const effectiveLeaves = hasThisLeave
    ? params.leaveRequests
    : [...(params.leaveRequests || []), normalizedLeave];

  const computed = computeStaffLeaveBalances({
    year: primaryYear,
    employees: employeePool,
    leaveRequests: effectiveLeaves,
    leaveTypes: params.leaveTypes,
    snapshots: params.snapshots,
    initialAllocations: params.initialAllocations,
    adjustments: params.adjustments,
    configuredHolidays: params.configuredHolidays,
  });

  const lookupKeys = [
    requester.employeeId,
    requester.userId,
    requester.id,
    normalizedLeave.employee_id,
    requester.email,
    normalizedLeave.employee_email,
    normalizedLeave.employeeEmail,
  ]
    .map((v) => String(v || '').trim().toLowerCase())
    .filter(Boolean);

  let matchedBalance: CanonicalStaffLeaveBalance | undefined;
  for (const key of lookupKeys) {
    matchedBalance = computed.byEmployeeId[key] || computed.byEmail[key];
    if (matchedBalance) break;
  }

  const effectivePolicies =
    params.leaveTypes && params.leaveTypes.length > 0 ? params.leaveTypes : readCachedLeaveTypes();
  const matchedPolicy = matchLeaveTypePolicy(
    normalizedLeave.leave_type || normalizedLeave.leaveType || 'Annual Leave',
    effectivePolicies
  );
  const balanceRow = matchedBalance
    ? (matchedPolicy ? matchedBalance.rowsByTypeCode[matchedPolicy.code] : undefined) ||
      Object.values(matchedBalance.rowsByTypeCode).find(
        (r) =>
          r.leaveTypeName.toLowerCase() ===
          String(normalizedLeave.leave_type || normalizedLeave.leaveType || '').trim().toLowerCase()
      ) ||
      null
    : null;

  const remainingDays = balanceRow ? balanceRow.remainingDays : null;
  const pendingDays = balanceRow ? balanceRow.pendingDays : null;
  const projectedRemainingDays = balanceRow ? balanceRow.projectedRemainingDays : null;
  const updatedRemainingDays = balanceRow ? balanceRow.remainingDays : null;

  return {
    startDate,
    endDate,
    breakdown,
    workingDays,
    daysInYear,
    primaryYear,
    balanceRow,
    remainingDays,
    pendingDays,
    projectedRemainingDays,
    updatedRemainingDays,
  };
}

/**
 * Live async single source of truth for staff leave balances across devices.
 * Fetches deterministically merged `leave_requests` (PocketBase + `/api/hr/leave-requests`),
 * unified staff directory (so `employee_id`, `user_id`, and `email` aliases never split),
 * and fresh policies/snapshots/allocations/adjustments, then delegates all math to
 * `computeStaffLeaveBalances`.
 */
export async function getStaffLeaveBalances(options: {
  year?: number;
  defaultAnnualEntitlement?: number;
  employeeIds?: string[];
  configuredHolidays?: PublicHolidayConfig[];
  forceRefresh?: boolean;
} = {}): Promise<{
  success: boolean;
  balances: CanonicalStaffLeaveBalance[];
  byEmployeeId: Record<string, CanonicalStaffLeaveBalance>;
  byEmail: Record<string, CanonicalStaffLeaveBalance>;
  report?: LeaveBalanceReportSummary;
  error: string | null;
}> {
  const targetYear = options.year ?? getCurrentEatYear();
  const forceRefresh = options.forceRefresh !== false;

  try {
    const [
      leavesRes,
      unifiedDir,
      employeesRes,
      usersRes,
      typesRes,
      yearSnapshotsRes,
      loadedInitialAllocations,
      loadedAdjustments,
    ] = await Promise.all([
      fetchLiveLeaveRequests({ forceRefresh, pageSize: 200 }),
      loadUnifiedDirectory({ forceRefresh: false, reconcile: false }).catch(() =>
        readCachedUnifiedDirectory()
      ),
      safePbGetFullList<any>('employees', { pageSize: 200, skipCache: forceRefresh }).catch(
        () => ({ data: [] as any[], error: null })
      ),
      safePbGetFullList<any>('users', { pageSize: 200, skipCache: forceRefresh }).catch(
        () => ({ data: [] as any[], error: null })
      ),
      loadLeaveTypes({ forceRefresh }).catch(() => null),
      loadLeaveYearSnapshots({ year: targetYear, forceRefresh }).catch(() => ({
        snapshots: readCachedLeaveYearSnapshots(),
        source: 'local' as const,
      })),
      loadInitialLeaveAllocations({ year: targetYear, forceRefresh }).catch(() =>
        readCachedInitialLeaveAllocations()
      ),
      loadLeaveBalanceAdjustments({ year: targetYear, forceRefresh }).catch(() =>
        readCachedLeaveBalanceAdjustments()
      ),
    ]);

    const employeeInputs: LeaveReportEmployeeInput[] = [];
    (unifiedDir || []).forEach((m) => {
      employeeInputs.push({
        id: m.employeeId || m.id || m.userId || m.email,
        user_id: m.userId || null,
        full_name: m.fullName,
        first_name: m.firstName || undefined,
        last_name: m.lastName || undefined,
        email: m.email || null,
        department: m.department || m.branchName || null,
        job_title: m.jobTitle || m.roleTitle || null,
      });
    });
    (employeesRes.data || []).forEach((e: any) => {
      if (!e?.id) return;
      employeeInputs.push({
        id: String(e.id),
        user_id: e.user_id || e.userId || null,
        full_name: e.full_name || e.name || undefined,
        first_name: e.first_name || undefined,
        last_name: e.last_name || undefined,
        email: e.email || null,
        department: e.department || e.branch_name || null,
        job_title: e.job_title || null,
      });
    });
    (usersRes.data || []).forEach((u: any) => {
      if (!u?.id) return;
      employeeInputs.push({
        id: String(u.employee_id || u.id),
        user_id: String(u.id),
        full_name: u.full_name || u.name || null,
        email: u.email || null,
        department: u.branch_name || u.branch || null,
        job_title: u.role_title || u.job_title || null,
      });
    });

    const computed = computeStaffLeaveBalances({
      year: targetYear,
      employees: employeeInputs,
      leaveRequests: leavesRes.data || [],
      leaveTypes: typesRes?.policies?.length ? typesRes.policies : readCachedLeaveTypes(),
      snapshots: yearSnapshotsRes?.snapshots || [],
      initialAllocations: loadedInitialAllocations,
      adjustments: loadedAdjustments,
      configuredHolidays: options.configuredHolidays,
      defaultAnnualEntitlement: options.defaultAnnualEntitlement,
      employeeIds: options.employeeIds,
    });

    return {
      success: true,
      balances: computed.balances,
      byEmployeeId: computed.byEmployeeId,
      byEmail: computed.byEmail,
      report: computed.report,
      error: leavesRes.error ? String(leavesRes.error?.message || leavesRes.error) : null,
    };
  } catch (err: any) {
    return {
      success: false,
      balances: [],
      byEmployeeId: {},
      byEmail: {},
      error: err?.message || 'Unexpected error while fetching staff leave balances.',
    };
  }
}


