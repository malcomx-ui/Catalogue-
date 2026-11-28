import {
  isPocketBaseConfigured,
  isCollectionKnownMissing,
  isValidPocketBaseId,
  safePbGetPage,
  safePbCreate,
  safePbUpdate,
} from './pocketbase';

export type RequisitionStage =
  | 'Pending Review'
  | 'Level 1 Approved'
  | 'Approved'
  | 'Denied';

export type ApprovalActionType = 'Reviewed' | 'Approved' | 'Denied';

export interface RequisitionDecisionLog {
  id: string;
  action: ApprovalActionType;
  actorName: string;
  actorRole: string;
  levelLabel: string;
  reason: string;
  timestamp: string;
}

export interface CashRequisitionItem {
  id: string;
  referenceCode: string;
  requesterId?: string;
  requesterEmail?: string;
  requesterName: string;
  requesterRole: string;
  branch: string;
  caseRef?: string;
  purpose: string;
  amount: number;
  currency: 'UGX' | 'USD';
  stage: RequisitionStage;
  currentLevel: 1 | 2;
  createdAt: string;
  approverNote?: string;
  logs: RequisitionDecisionLog[];
}

export interface RequisitionNotification {
  id: string;
  requisitionId: string;
  referenceCode: string;
  recipientName: string;
  status: ApprovalActionType;
  reason: string;
  actorName: string;
  createdAt: string;
  unread: boolean;
}

export interface CreateCashRequisitionInput {
  purpose: string;
  amount: number;
  currency: 'UGX' | 'USD';
  branch: string;
  caseRef?: string;
  requesterId?: string;
  requesterEmail?: string;
  requesterName: string;
  requesterRole: string;
}

export const REQUISITIONS_STORAGE_KEY = 'mk_cash_requisitions_v1';
export const NOTIFICATIONS_STORAGE_KEY = 'mk_cash_requisition_notifications_v1';
export const CASH_REQUISITIONS_UPDATED_EVENT = 'mk_cash_requisitions_updated';

export const INITIAL_REQUISITIONS: CashRequisitionItem[] = [
  {
    id: 'req-1',
    referenceCode: 'CR-2026-014',
    requesterName: 'Amara Patel',
    requesterRole: 'Senior Paralegal & File Custodian',
    branch: 'Kampala Central (Head Office)',
    caseRef: 'HC-2026-CV-019',
    purpose: 'Court filing fees, process service & registry search stamps',
    amount: 480000,
    currency: 'UGX',
    stage: 'Pending Review',
    currentLevel: 1,
    createdAt: '2026-11-19 09:30 AM',
    logs: [
      {
        id: 'log-1',
        action: 'Reviewed',
        actorName: 'System Intake',
        actorRole: 'Registry Desk',
        levelLabel: 'Intake Check',
        reason: 'Receipt checklist attached and case reference verified.',
        timestamp: '2026-11-19 09:35 AM',
      },
    ],
  },
  {
    id: 'req-2',
    referenceCode: 'CR-2026-015',
    requesterName: 'Julian Thorne',
    requesterRole: 'Litigation Associate',
    branch: 'Mbarara Branch',
    caseRef: 'MB-2026-LD-008',
    purpose: 'Witness transport & regional court appearance facilitation',
    amount: 320000,
    currency: 'UGX',
    stage: 'Level 1 Approved',
    currentLevel: 2,
    createdAt: '2026-11-18 02:15 PM',
    logs: [
      {
        id: 'log-2',
        action: 'Approved',
        actorName: 'Marcus Sterling',
        actorRole: 'Branch / Litigation Lead',
        levelLabel: 'Level 1 Approval',
        reason: 'Regional hearing schedule confirmed; cleared for final finance sign-off.',
        timestamp: '2026-11-18 04:40 PM',
      },
    ],
  },
];

export const INITIAL_NOTIFICATIONS: RequisitionNotification[] = [
  {
    id: 'notif-1',
    requisitionId: 'req-2',
    referenceCode: 'CR-2026-015',
    recipientName: 'Julian Thorne',
    status: 'Approved',
    reason: 'Regional hearing schedule confirmed; cleared for final finance sign-off.',
    actorName: 'Marcus Sterling (Level 1 Review / Approval)',
    createdAt: '2026-11-18 04:40 PM',
    unread: true,
  },
];

export function formatRequisitionMoney(amount: number, currency: 'UGX' | 'USD'): string {
  const formatted = Number(amount || 0).toLocaleString('en-US', {
    maximumFractionDigits: currency === 'USD' ? 2 : 0,
  });
  return `${currency} ${formatted}`;
}

export function formatTimestampNow(): string {
  return new Date().toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function generateNextReferenceCode(existing: CashRequisitionItem[]): string {
  const year = new Date().getFullYear();
  let maxSeq = 13;
  existing.forEach((item) => {
    const match = String(item.referenceCode || '').match(/CR-\d{4}-(\d+)/i);
    if (match) {
      const n = parseInt(match[1], 10);
      if (!Number.isNaN(n) && n > maxSeq) {
        maxSeq = n;
      }
    }
  });
  const nextSeq = String(maxSeq + 1).padStart(3, '0');
  return `CR-${year}-${nextSeq}`;
}

export function loadLocalRequisitions(): CashRequisitionItem[] {
  if (typeof window === 'undefined') return INITIAL_REQUISITIONS;
  try {
    const raw = window.localStorage.getItem(REQUISITIONS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed;
      }
    }
  } catch {
    // ignore corrupted cache
  }
  return INITIAL_REQUISITIONS;
}

export function saveLocalRequisitions(items: CashRequisitionItem[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(REQUISITIONS_STORAGE_KEY, JSON.stringify(items));
    window.dispatchEvent(new CustomEvent(CASH_REQUISITIONS_UPDATED_EVENT));
  } catch {
    // ignore storage quota errors
  }
}

export function loadLocalNotifications(): RequisitionNotification[] {
  if (typeof window === 'undefined') return INITIAL_NOTIFICATIONS;
  try {
    const raw = window.localStorage.getItem(NOTIFICATIONS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed;
      }
    }
  } catch {
    // ignore corrupted cache
  }
  return INITIAL_NOTIFICATIONS;
}

export function saveLocalNotifications(items: RequisitionNotification[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(NOTIFICATIONS_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // ignore storage quota errors
  }
}

export function buildNewCashRequisition(
  existing: CashRequisitionItem[],
  input: CreateCashRequisitionInput
): CashRequisitionItem {
  const nowLabel = formatTimestampNow();
  const refCode = generateNextReferenceCode(existing);
  const stamp = Date.now();
  return {
    id: `req-${stamp}`,
    referenceCode: refCode,
    requesterId: input.requesterId?.trim() || undefined,
    requesterEmail: input.requesterEmail?.trim() || undefined,
    requesterName: input.requesterName.trim() || 'Firm Staff',
    requesterRole: input.requesterRole.trim() || 'Staff Member',
    branch: input.branch.trim() || 'Kampala Central (Head Office)',
    caseRef: input.caseRef?.trim() || undefined,
    purpose: input.purpose.trim(),
    amount: Number(input.amount),
    currency: input.currency,
    stage: 'Pending Review',
    currentLevel: 1,
    createdAt: nowLabel,
    logs: [
      {
        id: `log-${stamp}`,
        action: 'Reviewed',
        actorName: input.requesterName.trim() || 'Firm Staff',
        actorRole: input.requesterRole.trim() || 'Staff Member',
        levelLabel: 'Submission Logged',
        reason: 'Requisition submitted for Level 1 review.',
        timestamp: nowLabel,
      },
    ],
  };
}

export function applyRequisitionDecision(
  req: CashRequisitionItem,
  action: ApprovalActionType,
  actorName: string,
  actorRole: string,
  reason: string
): { updated: CashRequisitionItem; notification: RequisitionNotification } {
  const cleanReason = reason.trim();
  const nowLabel = formatTimestampNow();
  const levelLabel =
    req.currentLevel === 1 ? 'Level 1 Review / Approval' : 'Level 2 Final Approval';

  let nextStage: RequisitionStage = req.stage;
  let nextLevel: 1 | 2 = req.currentLevel;

  if (action === 'Denied') {
    nextStage = 'Denied';
  } else if (action === 'Reviewed') {
    nextStage = req.currentLevel === 1 ? 'Pending Review' : 'Level 1 Approved';
  } else if (action === 'Approved') {
    if (req.currentLevel === 1) {
      nextStage = 'Level 1 Approved';
      nextLevel = 2;
    } else {
      nextStage = 'Approved';
    }
  }

  const stamp = Date.now();
  const newLog: RequisitionDecisionLog = {
    id: `log-${stamp}`,
    action,
    actorName,
    actorRole,
    levelLabel,
    reason: cleanReason,
    timestamp: nowLabel,
  };

  const updated: CashRequisitionItem = {
    ...req,
    stage: nextStage,
    currentLevel: nextLevel,
    logs: [...req.logs, newLog],
  };

  const notification: RequisitionNotification = {
    id: `notif-${stamp}`,
    requisitionId: req.id,
    referenceCode: req.referenceCode,
    recipientName: req.requesterName,
    status: action,
    reason: cleanReason,
    actorName: `${actorName} (${levelLabel})`,
    createdAt: nowLabel,
    unread: true,
  };

  return { updated, notification };
}

/**
 * Best-effort read of cash requisitions using PocketBase.
 * Gracefully falls back to local state if the optional `cash_requisitions` collection
 * has not been created in PocketBase yet.
 */
export async function fetchCashRequisitionsFromSupabase(): Promise<CashRequisitionItem[] | null> {
  if (!isPocketBaseConfigured || isCollectionKnownMissing('cash_requisitions')) return null;
  try {
    const { items: data, error, missingCollection } = await safePbGetPage<any>('cash_requisitions', 1, 100, {
      sort: '-created',
    });
    if (missingCollection || error || !Array.isArray(data) || data.length === 0) return null;

    return data.map((row: any): CashRequisitionItem => ({
      id: String(row.id),
      referenceCode: String(row.reference_code || row.referenceCode || 'CR-2026-000'),
      requesterId:
        String(row.requester_id || row.requesterId || row.employee_id || row.user_id || '').trim() ||
        undefined,
      requesterEmail:
        String(row.requester_email || row.requesterEmail || '').trim() || undefined,
      requesterName: String(row.requester_name || row.requesterName || 'Firm Staff'),
      requesterRole: String(row.requester_role || row.requesterRole || 'Staff Member'),
      branch: String(row.branch || 'Kampala Central (Head Office)'),
      caseRef: row.case_ref || row.caseRef || undefined,
      purpose: String(row.purpose || ''),
      amount: Number(row.amount || 0),
      currency: row.currency === 'USD' ? 'USD' : 'UGX',
      stage: (row.stage as RequisitionStage) || 'Pending Review',
      currentLevel: Number(row.current_level || row.currentLevel) === 2 ? 2 : 1,
      createdAt: String(row.created_at_label || row.created_at || row.created || formatTimestampNow()),
      approverNote:
        String(
          row.approver_note ||
            row.reviewer_note ||
            row.decision_reason ||
            row.approver_comment ||
            row.comment ||
            ''
        ).trim() || undefined,
      logs: Array.isArray(row.logs) ? row.logs : [],
    }));
  } catch {
    return null;
  }
}

/**
 * Best-effort persistence of a cash requisition using PocketBase.
 * Silently no-ops if the optional collection does not exist in PocketBase yet.
 */
export async function syncCashRequisitionToSupabase(item: CashRequisitionItem): Promise<void> {
  if (!isPocketBaseConfigured || isCollectionKnownMissing('cash_requisitions')) return;
  const payload = {
    reference_code: item.referenceCode,
    requester_id: item.requesterId || null,
    requester_email: item.requesterEmail || null,
    requester_name: item.requesterName,
    requester_role: item.requesterRole,
    branch: item.branch,
    case_ref: item.caseRef || null,
    purpose: item.purpose,
    amount: item.amount,
    currency: item.currency,
    stage: item.stage,
    current_level: item.currentLevel,
    created_at_label: item.createdAt,
    logs: item.logs,
  };
  if (isValidPocketBaseId(item.id)) {
    await safePbUpdate('cash_requisitions', item.id, payload);
  } else {
    await safePbCreate('cash_requisitions', payload);
  }
}

export interface RequisitionStaffIdentity {
  id?: string | null;
  employeeId?: string | null;
  userId?: string | null;
  name?: string | null;
  email?: string | null;
}

const REQ_PLACEHOLDER_IDS = new Set(['me', 'current-staff', 'unknown', 'none', 'null', 'undefined']);
const REQ_PLACEHOLDER_NAMES = new Set(['firm staff', 'staff member', 'unknown', 'n/a', 'none', '-']);
const REQ_HONORIFIC_RE = /^(?:adv\.?|advocate|counsel|mr\.?|mrs\.?|ms\.?|miss|dr\.?|prof\.?|hon\.?)\s+/i;

function normalizeReqToken(val?: string | null): string {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function stripReqHonorifics(val?: string | null): string {
  let s = normalizeReqToken(val);
  while (REQ_HONORIFIC_RE.test(s)) {
    s = s.replace(REQ_HONORIFIC_RE, '').trim();
  }
  return s;
}

/**
 * Matches whether a requisition was submitted by / belongs to the given staff member
 * using requester ID, email, or normalized requester name.
 */
export function requisitionBelongsToStaff(
  req: CashRequisitionItem,
  identity: RequisitionStaffIdentity | null | undefined
): boolean {
  if (!req || !identity) return false;

  const staffIds = new Set(
    [identity.id, identity.employeeId, identity.userId]
      .map((v) => normalizeReqToken(v))
      .filter((v) => v && !REQ_PLACEHOLDER_IDS.has(v))
  );
  const reqId = normalizeReqToken(req.requesterId);
  if (reqId && !REQ_PLACEHOLDER_IDS.has(reqId) && staffIds.has(reqId)) {
    return true;
  }

  const staffEmail = normalizeReqToken(identity.email);
  const reqEmail = normalizeReqToken(req.requesterEmail);
  if (staffEmail && reqEmail && staffEmail === reqEmail) {
    return true;
  }

  const reqNameRaw = normalizeReqToken(req.requesterName);
  if (staffEmail && reqNameRaw && (reqNameRaw === staffEmail || reqNameRaw.includes(staffEmail))) {
    return true;
  }

  const cleanReqName = stripReqHonorifics(req.requesterName);
  const cleanStaffName = stripReqHonorifics(identity.name);
  if (
    !cleanReqName ||
    !cleanStaffName ||
    cleanReqName.length < 3 ||
    cleanStaffName.length < 3 ||
    REQ_PLACEHOLDER_NAMES.has(cleanReqName) ||
    REQ_PLACEHOLDER_NAMES.has(cleanStaffName)
  ) {
    return false;
  }

  if (cleanReqName === cleanStaffName) return true;

  const reqTokens = cleanReqName.split(' ').filter((t) => t.length >= 3);
  const staffTokens = cleanStaffName.split(' ').filter((t) => t.length >= 3);
  if (reqTokens.length >= 2 && staffTokens.length >= 2) {
    const matched = staffTokens.filter((tok) => reqTokens.includes(tok));
    if (matched.length >= 2) return true;
  }

  return false;
}

export interface RequisitionApprovalSummary {
  statusLabel: string;
  stageSummary: string;
  stepNumber: 1 | 2;
  isComplete: boolean;
  isDenied: boolean;
  latestApproverNote: {
    reason: string;
    actorName: string;
    levelLabel: string;
    action: ApprovalActionType;
    timestamp: string;
  } | null;
}

/**
 * Extracts human-readable approval stage, level, and concise latest approver comment/reason
 * for display inside a staff member's personal Requisition Status block.
 */
export function getRequisitionApprovalSummary(
  req: CashRequisitionItem
): RequisitionApprovalSummary {
  const logs = Array.isArray(req.logs) ? req.logs : [];
  const requesterNorm = stripReqHonorifics(req.requesterName);

  let latestApproverLog: RequisitionDecisionLog | null = null;
  for (let i = logs.length - 1; i >= 0; i -= 1) {
    const entry = logs[i];
    const reasonText = String(entry?.reason || '').trim();
    if (!reasonText) continue;
    const isSubmissionAutoLog =
      normalizeReqToken(entry.levelLabel) === 'submission logged' ||
      normalizeReqToken(reasonText) === 'requisition submitted for level 1 review.';
    if (isSubmissionAutoLog) continue;
    // Prefer genuine approver / reviewer entries
    const actorNorm = stripReqHonorifics(entry.actorName);
    if (
      entry.action === 'Approved' ||
      entry.action === 'Denied' ||
      (entry.action === 'Reviewed' && actorNorm !== requesterNorm)
    ) {
      latestApproverLog = entry;
      break;
    }
  }

  const fallbackNote = String(req.approverNote || '').trim();
  const latestApproverNote = latestApproverLog
    ? {
        reason: latestApproverLog.reason.trim(),
        actorName: latestApproverLog.actorName || 'Approver',
        levelLabel: latestApproverLog.levelLabel || `Level ${req.currentLevel}`,
        action: latestApproverLog.action,
        timestamp: latestApproverLog.timestamp || '',
      }
    : fallbackNote
    ? {
        reason: fallbackNote,
        actorName: 'Approver',
        levelLabel: req.currentLevel === 2 ? 'Level 2 Approval' : 'Level 1 Review',
        action: req.stage === 'Denied' ? ('Denied' as const) : req.stage === 'Approved' ? ('Approved' as const) : ('Reviewed' as const),
        timestamp: '',
      }
    : null;

  if (req.stage === 'Approved') {
    return {
      statusLabel: 'Approved',
      stageSummary: 'Level 2 of 2 · Final Approval Complete',
      stepNumber: 2,
      isComplete: true,
      isDenied: false,
      latestApproverNote,
    };
  }

  if (req.stage === 'Denied') {
    const deniedLevel =
      latestApproverLog?.levelLabel?.toLowerCase().includes('2') || req.currentLevel === 2 ? 2 : 1;
    return {
      statusLabel: 'Denied',
      stageSummary: `Stopped at Level ${deniedLevel} of 2 · Denied`,
      stepNumber: deniedLevel,
      isComplete: false,
      isDenied: true,
      latestApproverNote,
    };
  }

  if (req.stage === 'Level 1 Approved') {
    return {
      statusLabel: 'Level 1 Approved',
      stageSummary: 'Level 2 of 2 · Awaiting Final Approval',
      stepNumber: 2,
      isComplete: false,
      isDenied: false,
      latestApproverNote,
    };
  }

  return {
    statusLabel: 'Pending Review',
    stageSummary: 'Level 1 of 2 · Awaiting Initial Review',
    stepNumber: 1,
    isComplete: false,
    isDenied: false,
    latestApproverNote,
  };
}

