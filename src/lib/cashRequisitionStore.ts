import { pb } from './pocketbase';
import { getEffectiveUser } from './supabase';

export type FeeNoteStatus = 'Issued' | 'Pending' | 'Not Issued' | 'Not Applicable';

export const FEE_NOTE_STATUS_OPTIONS: FeeNoteStatus[] = [
  'Issued',
  'Pending',
  'Not Issued',
  'Not Applicable',
];

export type RequisitionStatus =
  | 'Pending Approval'
  | 'Approved'
  | 'Declined'
  | 'Canceled';

// Backwards-compatible union preserving legacy persisted stage strings
export type RequisitionStage =
  | RequisitionStatus
  | 'Pending Review'
  | 'Level 1 Approved'
  | 'Denied';

export type ApprovalActionType =
  | 'Approved'
  | 'Declined'
  | 'Canceled'
  | 'Reviewed'
  | 'Denied';

export interface RequisitionBudgetRow {
  id: string;
  content: string;
  standardItems: string;
  amount: number;
}

export interface ApprovalLogEntry {
  id: string;
  level: 1 | 2;
  action: ApprovalActionType;
  actorName: string;
  actorRole: string;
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
  // Core MK eRequisition structured fields
  activityName: string;
  activityInfo: string;
  feeNoteStatus: FeeNoteStatus;
  budgetDetails: RequisitionBudgetRow[];
  dateRequired: string;
  totalAmount: number;
  // Legacy-compatible fields kept in sync with activityName & totalAmount
  purpose: string;
  amount: number;
  currency: 'UGX' | 'USD';
  stage: RequisitionStage;
  status: RequisitionStatus;
  currentLevel: 1 | 2 | 3;
  createdAt: string;
  updatedAt?: string;
  approverNote?: string;
  declineReason?: string;
  cancelReason?: string;
  assignedApproverName?: string;
  logs: ApprovalLogEntry[];
}

export interface RequisitionNotification {
  id: string;
  requisitionId: string;
  referenceCode: string;
  recipientName: string;
  status: RequisitionStage;
  actorName: string;
  reason: string;
  timestamp: string;
  createdAt: string;
  unread: boolean;
}

export interface CreateCashRequisitionInput {
  activityName?: string;
  activityInfo?: string;
  feeNoteStatus?: FeeNoteStatus;
  budgetDetails?: Array<{
    id?: string;
    content: string;
    standardItems: string;
    amount: number | string;
  }>;
  dateRequired?: string;
  // Legacy fields accepted as fallbacks
  purpose?: string;
  amount?: number;
  currency?: 'UGX' | 'USD';
  branch: string;
  caseRef?: string;
  requesterId?: string;
  requesterEmail?: string;
  requesterName: string;
  requesterRole: string;
}

export interface ERequisitionValidationResult {
  valid: boolean;
  errors: {
    activityName?: string;
    feeNoteStatus?: string;
    dateRequired?: string;
    budgetDetails?: string;
    rowAmounts: Record<string, string>;
  };
  missingLabels: string[];
  computedTotal: number;
}

export const STORAGE_KEY = 'mk_cash_requisitions_v1';
export const REQUISITIONS_STORAGE_KEY = STORAGE_KEY;
export const NOTIFICATIONS_KEY = 'mk_cash_requisition_notifications_v1';
export const NOTIFICATIONS_STORAGE_KEY = NOTIFICATIONS_KEY;
export const CASH_REQUISITIONS_UPDATED_EVENT = 'mk_cash_requisitions_updated';
export const REQUISITIONS_UPDATED_EVENT = CASH_REQUISITIONS_UPDATED_EVENT;

export const INITIAL_REQUISITIONS: CashRequisitionItem[] = [];

export function createBudgetRow(partial?: Partial<RequisitionBudgetRow>): RequisitionBudgetRow {
  return {
    id: partial?.id || `row-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    content: String(partial?.content ?? ''),
    standardItems: String(partial?.standardItems ?? ''),
    amount: Number.isFinite(Number(partial?.amount)) ? Number(partial?.amount) : 0,
  };
}

export function cloneBudgetRow(
  rows: RequisitionBudgetRow[],
  rowId: string
): RequisitionBudgetRow[] {
  const index = rows.findIndex((r) => r.id === rowId);
  if (index === -1) return rows;
  const source = rows[index];
  const cloned: RequisitionBudgetRow = {
    id: `row-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    content: source.content,
    standardItems: source.standardItems,
    amount: source.amount,
  };
  const next = [...rows];
  next.splice(index + 1, 0, cloned);
  return next;
}

export function removeBudgetRowSafely(
  rows: RequisitionBudgetRow[],
  rowId: string
): RequisitionBudgetRow[] {
  // Never allow removing the last remaining budget detail row
  if (rows.length <= 1) return rows;
  const next = rows.filter((r) => r.id !== rowId);
  return next.length > 0 ? next : rows;
}

export function parseUgxAmount(raw: number | string | null | undefined): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : 0;
  }
  const cleaned = String(raw ?? '').replace(/,/g, '').trim();
  if (!cleaned) return 0;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function computeBudgetRowsTotal(
  rows: Array<{ amount: number | string }> | undefined | null
): number {
  if (!Array.isArray(rows) || rows.length === 0) return 0;
  const sum = rows.reduce((acc, row) => {
    const val = parseUgxAmount(row?.amount);
    return val > 0 ? acc + val : acc;
  }, 0);
  return Math.round(sum * 100) / 100;
}

export function normalizeRequisitionStatus(
  stageOrStatus: string | undefined | null
): RequisitionStatus {
  const raw = String(stageOrStatus || '').trim();
  if (raw === 'Approved') return 'Approved';
  if (raw === 'Declined' || raw === 'Denied' || raw === 'Rejected') return 'Declined';
  if (raw === 'Canceled' || raw === 'Cancelled' || raw === 'Withdrawn') return 'Canceled';
  return 'Pending Approval';
}

export function validateERequisitionInput(params: {
  activityName: string;
  feeNoteStatus: string;
  dateRequired: string;
  budgetDetails: Array<{ id: string; content: string; standardItems: string; amount: number | string }>;
}): ERequisitionValidationResult {
  const errors: ERequisitionValidationResult['errors'] = {
    rowAmounts: {},
  };
  const missingLabels: string[] = [];

  if (!String(params.activityName || '').trim()) {
    errors.activityName = 'Activity name is required.';
    missingLabels.push('Activity name');
  }

  const validFeeNote = FEE_NOTE_STATUS_OPTIONS.includes(
    params.feeNoteStatus as FeeNoteStatus
  );
  if (!validFeeNote) {
    errors.feeNoteStatus = 'Fee note Status is required.';
    missingLabels.push('Fee note Status');
  }

  const dateStr = String(params.dateRequired || '').trim();
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    errors.dateRequired = 'Date required is required.';
    missingLabels.push('Date required');
  }

  if (!Array.isArray(params.budgetDetails) || params.budgetDetails.length === 0) {
    errors.budgetDetails = 'At least one budget row is required.';
    missingLabels.push('Budget details');
  } else {
    let anyInvalidAmount = false;
    params.budgetDetails.forEach((row) => {
      const amount = parseUgxAmount(row.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        errors.rowAmounts[row.id] = 'Enter a positive amount in UGX.';
        anyInvalidAmount = true;
      }
    });
    if (anyInvalidAmount) {
      errors.budgetDetails = 'All Budget details rows must have a positive amount in UGX.';
      missingLabels.push('Positive amount in UGX');
    }
  }

  const computedTotal = computeBudgetRowsTotal(params.budgetDetails);
  if (computedTotal <= 0 && !errors.budgetDetails) {
    errors.budgetDetails = 'Total Amount in UGX must be greater than zero.';
    missingLabels.push('Positive amount in UGX');
  }

  const valid =
    !errors.activityName &&
    !errors.feeNoteStatus &&
    !errors.dateRequired &&
    !errors.budgetDetails &&
    Object.keys(errors.rowAmounts).length === 0;

  return {
    valid,
    errors,
    missingLabels,
    computedTotal,
  };
}

export function normalizeRequisitionItem(raw: any): CashRequisitionItem {
  const rawRows: RequisitionBudgetRow[] =
    Array.isArray(raw?.budgetDetails) && raw.budgetDetails.length > 0
      ? raw.budgetDetails.map((row: any, idx: number) => ({
          id: String(row?.id || `row-${idx + 1}`),
          content: String(row?.content ?? '').trim(),
          standardItems: String(row?.standardItems ?? row?.standard_items ?? '').trim(),
          amount: parseUgxAmount(row?.amount),
        }))
      : [
          {
            id: 'row-1',
            content: String(raw?.purpose || raw?.activityName || 'Activity funds').trim(),
            standardItems: '',
            amount: parseUgxAmount(raw?.totalAmount ?? raw?.amount),
          },
        ];

  const computedTotal = computeBudgetRowsTotal(rawRows);
  const amount = computedTotal > 0 ? computedTotal : parseUgxAmount(raw?.totalAmount ?? raw?.amount);
  const status = normalizeRequisitionStatus(raw?.status || raw?.stage);
  const activityName = String(raw?.activityName || raw?.activity_name || raw?.purpose || 'Activity Requisition').trim();
  const activityInfo = String(raw?.activityInfo || raw?.activity_info || '').trim();
  const rawFeeNote = String(raw?.feeNoteStatus || raw?.fee_note_status || 'Pending').trim();
  const feeNoteStatus: FeeNoteStatus = FEE_NOTE_STATUS_OPTIONS.includes(rawFeeNote as FeeNoteStatus)
    ? (rawFeeNote as FeeNoteStatus)
    : 'Pending';

  return {
    id: String(raw?.id || `req-${Date.now()}`),
    referenceCode: String(raw?.referenceCode || raw?.reference_code || 'REQ-2026-001'),
    requesterId: raw?.requesterId || raw?.requester_id || undefined,
    requesterEmail: raw?.requesterEmail || raw?.requester_email || undefined,
    requesterName: String(raw?.requesterName || raw?.requester_name || 'Firm Staff'),
    requesterRole: String(raw?.requesterRole || raw?.requester_role || 'Staff'),
    branch: String(raw?.branch || 'Kampala Central (Head Office)'),
    caseRef: raw?.caseRef || raw?.case_ref || undefined,
    activityName,
    activityInfo,
    feeNoteStatus,
    budgetDetails: rawRows,
    dateRequired: String(raw?.dateRequired || raw?.date_required || '').trim(),
    totalAmount: amount,
    purpose: String(raw?.purpose || activityName).trim(),
    amount,
    currency: raw?.currency === 'USD' ? 'USD' : 'UGX',
    stage: status,
    status,
    currentLevel: status === 'Approved' ? 3 : 1,
    createdAt: String(raw?.createdAt || raw?.created_at || new Date().toISOString().slice(0, 10)),
    updatedAt: raw?.updatedAt || raw?.updated_at || undefined,
    approverNote: raw?.approverNote || raw?.approver_note || undefined,
    declineReason:
      raw?.declineReason ||
      raw?.decline_reason ||
      (status === 'Declined' ? raw?.approverNote || raw?.approver_note : undefined),
    cancelReason: raw?.cancelReason || raw?.cancel_reason || undefined,
    assignedApproverName: String(raw?.assignedApproverName || raw?.assigned_approver_name || 'Managing Partner / Finance Approver'),
    logs: Array.isArray(raw?.logs) ? raw.logs : [],
  };
}

export function formatRequisitionMoney(amount: number, currency: 'UGX' | 'USD' = 'UGX'): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `${currency} ${safe.toLocaleString('en-US')}`;
}

export function generateNextReferenceCode(existing: CashRequisitionItem[]): string {
  const year = new Date().getFullYear();
  let maxNum = 0;
  existing.forEach((item) => {
    const match = item.referenceCode?.match(/REQ-\d{4}-(\d+)/i);
    if (match) {
      const parsed = parseInt(match[1], 10);
      if (!isNaN(parsed) && parsed > maxNum) maxNum = parsed;
    }
  });
  return `REQ-${year}-${String(maxNum + 1).padStart(3, '0')}`;
}

export function loadLocalRequisitions(): CashRequisitionItem[] {
  if (typeof window === 'undefined') return INITIAL_REQUISITIONS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.map(normalizeRequisitionItem);
      }
    }
  } catch {
    // ignore storage errors
  }
  return INITIAL_REQUISITIONS;
}

export function saveLocalRequisitions(items: CashRequisitionItem[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    window.dispatchEvent(new CustomEvent(REQUISITIONS_UPDATED_EVENT));
  } catch {
    // ignore storage errors
  }
}

export function loadLocalNotifications(): RequisitionNotification[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(NOTIFICATIONS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // ignore
  }
  return [];
}

export function saveLocalNotifications(items: RequisitionNotification[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(NOTIFICATIONS_KEY, JSON.stringify(items));
  } catch {
    // ignore
  }
}

export function buildNewCashRequisition(
  existing: CashRequisitionItem[],
  input: CreateCashRequisitionInput
): CashRequisitionItem {
  const now = new Date();
  const createdAt = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(
    now.getMinutes()
  ).padStart(2, '0')}`;

  const rows: RequisitionBudgetRow[] =
    Array.isArray(input.budgetDetails) && input.budgetDetails.length > 0
      ? input.budgetDetails.map((row, idx) => ({
          id: row.id || `row-${idx + 1}`,
          content: String(row.content || '').trim(),
          standardItems: String(row.standardItems || '').trim(),
          amount: parseUgxAmount(row.amount),
        }))
      : [
          {
            id: 'row-1',
            content: String(input.purpose || input.activityName || 'Activity funds').trim(),
            standardItems: '',
            amount: parseUgxAmount(input.amount),
          },
        ];

  const totalAmount = computeBudgetRowsTotal(rows);
  const activityName = String(input.activityName || input.purpose || 'Activity Requisition').trim();
  const activityInfo = String(input.activityInfo || '').trim();
  const feeNoteStatus: FeeNoteStatus = FEE_NOTE_STATUS_OPTIONS.includes(
    input.feeNoteStatus as FeeNoteStatus
  )
    ? (input.feeNoteStatus as FeeNoteStatus)
    : 'Pending';

  return {
    id: `req-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    referenceCode: generateNextReferenceCode(existing),
    requesterId: input.requesterId?.trim() || undefined,
    requesterEmail: input.requesterEmail?.trim().toLowerCase() || undefined,
    requesterName: input.requesterName,
    requesterRole: input.requesterRole,
    branch: input.branch,
    caseRef: input.caseRef?.trim() || undefined,
    activityName,
    activityInfo,
    feeNoteStatus,
    budgetDetails: rows,
    dateRequired: String(input.dateRequired || '').trim(),
    totalAmount,
    purpose: activityName,
    amount: totalAmount,
    currency: 'UGX',
    stage: 'Pending Approval',
    status: 'Pending Approval',
    currentLevel: 1,
    createdAt,
    updatedAt: now.toISOString(),
    assignedApproverName: 'Managing Partner / Finance Approver',
    logs: [],
  };
}

export function applyRequisitionDecision(
  req: CashRequisitionItem,
  action: ApprovalActionType,
  actorName: string,
  actorRole: string,
  reason: string
): { updated: CashRequisitionItem; notification: RequisitionNotification } {
  const now = new Date();
  const timestamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(
    now.getMinutes()
  ).padStart(2, '0')}`;

  const cleanReason = reason.trim();

  let nextStatus: RequisitionStatus = normalizeRequisitionStatus(req.status || req.stage);
  let nextLevel: 1 | 2 | 3 = req.currentLevel;
  let normalizedAction: ApprovalActionType = action;

  if (action === 'Approved') {
    nextStatus = 'Approved';
    nextLevel = 3;
    normalizedAction = 'Approved';
  } else if (action === 'Declined' || action === 'Denied') {
    nextStatus = 'Declined';
    nextLevel = 1;
    normalizedAction = 'Declined';
  } else if (action === 'Canceled') {
    nextStatus = 'Canceled';
    nextLevel = 1;
    normalizedAction = 'Canceled';
  } else if (action === 'Reviewed') {
    nextStatus = 'Pending Approval';
    nextLevel = 2;
    normalizedAction = 'Reviewed';
  }

  const newLog: ApprovalLogEntry = {
    id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    level: req.currentLevel === 2 ? 2 : 1,
    action: normalizedAction,
    actorName,
    actorRole,
    reason:
      cleanReason ||
      (nextStatus === 'Approved'
        ? 'Approved for activity disbursement.'
        : nextStatus === 'Canceled'
        ? 'Canceled by requester.'
        : ''),
    timestamp,
  };

  const updated: CashRequisitionItem = {
    ...req,
    stage: nextStatus,
    status: nextStatus,
    currentLevel: nextLevel,
    updatedAt: now.toISOString(),
    approverNote: cleanReason || req.approverNote,
    declineReason: nextStatus === 'Declined' ? cleanReason : req.declineReason,
    cancelReason: nextStatus === 'Canceled' ? cleanReason || 'Canceled' : req.cancelReason,
    logs: [...(req.logs || []), newLog],
  };

  const notification: RequisitionNotification = {
    id: `notif-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    requisitionId: req.id,
    referenceCode: req.referenceCode,
    recipientName: req.requesterName || 'Staff',
    status: nextStatus,
    actorName,
    reason: newLog.reason,
    timestamp,
    createdAt: timestamp,
    unread: true,
  };

  return { updated, notification };
}

function buildApiAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  try {
    if (pb?.authStore?.token) {
      headers.Authorization = `Bearer ${pb.authStore.token}`;
    }
    const user = getEffectiveUser();
    if (user?.id) headers['x-user-id'] = String(user.id);
    if (user?.email) headers['x-user-email'] = String(user.email);
    if (user?.roleId || user?.role) headers['x-user-role'] = String(user.roleId || user.role);
    if (user?.branchId) headers['x-user-branch-id'] = String(user.branchId);
  } catch {
    // ignore client header build errors
  }
  return headers;
}

export async function fetchCashRequisitionsFromServer(): Promise<CashRequisitionItem[] | null> {
  if (typeof fetch === 'undefined') return null;
  try {
    const res = await fetch('/api/requisitions', {
      method: 'GET',
      headers: buildApiAuthHeaders(),
    });
    if (!res.ok) return null;
    const json = await res.json();
    if (!json?.success || !Array.isArray(json.requisitions)) return null;
    return json.requisitions.map(normalizeRequisitionItem);
  } catch {
    return null;
  }
}

export async function submitCashRequisitionToServer(
  input: CreateCashRequisitionInput
): Promise<{ ok: boolean; requisition?: CashRequisitionItem; error?: string }> {
  if (typeof fetch === 'undefined') {
    return { ok: false, error: 'Fetch unavailable' };
  }
  try {
    const res = await fetch('/api/requisitions', {
      method: 'POST',
      headers: buildApiAuthHeaders(),
      body: JSON.stringify(input),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success || !json?.requisition) {
      return {
        ok: false,
        error: json?.error || `Server returned HTTP ${res.status}`,
      };
    }
    return {
      ok: true,
      requisition: normalizeRequisitionItem(json.requisition),
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Network error' };
  }
}

export async function decideCashRequisitionOnServer(
  requisitionId: string,
  action: 'Approved' | 'Declined' | 'Canceled',
  reason: string,
  actorName: string,
  actorRole: string
): Promise<{ ok: boolean; requisition?: CashRequisitionItem; error?: string }> {
  if (typeof fetch === 'undefined') {
    return { ok: false, error: 'Fetch unavailable' };
  }
  try {
    const endpoint =
      action === 'Canceled'
        ? `/api/requisitions/${encodeURIComponent(requisitionId)}/cancel`
        : `/api/requisitions/${encodeURIComponent(requisitionId)}/decision`;

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: buildApiAuthHeaders(),
      body: JSON.stringify({
        action,
        reason,
        actorName,
        actorRole,
      }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success || !json?.requisition) {
      return {
        ok: false,
        error: json?.error || `Server returned HTTP ${res.status}`,
      };
    }
    return {
      ok: true,
      requisition: normalizeRequisitionItem(json.requisition),
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Network error' };
  }
}

export async function fetchCashRequisitionsFromSupabase(): Promise<CashRequisitionItem[] | null> {
  // Primary authoritative source: server API (recomputes totals & enforces validation)
  const serverItems = await fetchCashRequisitionsFromServer();
  if (serverItems !== null) {
    return serverItems;
  }
  return null;
}

export async function syncCashRequisitionToSupabase(item: CashRequisitionItem): Promise<void> {
  // Best-effort sync to server store when called from legacy paths
  if (typeof fetch === 'undefined') return;
  try {
    await fetch(`/api/requisitions/${encodeURIComponent(item.id)}`, {
      method: 'PUT',
      headers: buildApiAuthHeaders(),
      body: JSON.stringify(item),
    });
  } catch {
    // non-fatal fallback
  }
}

/**
 * Staff ownership matching helper for Staff Member Workspaces & Dashboards.
 */
function normalizeIdentityToken(value?: string | null): string {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\b(counsel|advocate|mr|mrs|ms|dr|hon|esq)\.?\s+/g, '')
    .replace(/[^a-z0-9@._\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface RequisitionStaffIdentity {
  id?: string | null;
  employeeId?: string | null;
  email?: string | null;
  name?: string | null;
}

export function requisitionBelongsToStaff(
  req: CashRequisitionItem,
  staff: RequisitionStaffIdentity
): boolean {
  const reqId = String(req.requesterId || '').trim().toLowerCase();
  const staffId = String(staff.id || '').trim().toLowerCase();
  const staffEmpId = String(staff.employeeId || '').trim().toLowerCase();

  if (reqId && (reqId === staffId || reqId === staffEmpId)) {
    return true;
  }

  const reqEmail = String(req.requesterEmail || '').trim().toLowerCase();
  const staffEmail = String(staff.email || '').trim().toLowerCase();
  if (reqEmail && staffEmail && reqEmail === staffEmail) {
    return true;
  }

  const reqName = normalizeIdentityToken(req.requesterName);
  const staffName = normalizeIdentityToken(staff.name);
  if (!reqName || !staffName) return false;

  if (reqName === staffName) return true;

  const reqParts = reqName.split(' ').filter((p) => p.length > 1);
  const staffParts = staffName.split(' ').filter((p) => p.length > 1);
  if (reqParts.length >= 2 && staffParts.length >= 2) {
    const overlap = reqParts.filter((p) => staffParts.includes(p));
    if (overlap.length >= 2) return true;
  }

  return false;
}

export interface RequisitionApprovalSummary {
  stepNumber: 1 | 2;
  totalSteps: 2;
  levelLabel: string;
  statusLabel: RequisitionStatus;
  stageSummary: string;
  nextActionLabel: string;
  isComplete: boolean;
  isDenied: boolean;
  latestApproverNote: {
    reason: string;
    actorName: string;
    levelLabel: string;
    action: ApprovalActionType;
    timestamp: string;
  } | null;
  lastActorName?: string;
  lastActorRole?: string;
  lastTimestamp?: string;
  lastReason?: string;
}

export function getRequisitionApprovalSummary(
  req: CashRequisitionItem
): RequisitionApprovalSummary {
  const logs = Array.isArray(req.logs) ? req.logs : [];
  const latestLog = logs.length > 0 ? logs[logs.length - 1] : undefined;
  const status = normalizeRequisitionStatus(req.status || req.stage);

  const fallbackReason =
    status === 'Declined'
      ? req.declineReason || req.approverNote || ''
      : status === 'Canceled'
      ? req.cancelReason || ''
      : req.approverNote || '';

  const latestApproverNote = latestLog?.reason
    ? {
        reason: latestLog.reason.trim(),
        actorName: latestLog.actorName || 'Approver',
        levelLabel: status,
        action: latestLog.action,
        timestamp: latestLog.timestamp || '',
      }
    : fallbackReason.trim()
    ? {
        reason: fallbackReason.trim(),
        actorName: 'Approver',
        levelLabel: status,
        action:
          status === 'Approved'
            ? ('Approved' as const)
            : status === 'Declined'
            ? ('Declined' as const)
            : ('Canceled' as const),
        timestamp: '',
      }
    : null;

  if (status === 'Approved') {
    return {
      stepNumber: 2,
      totalSteps: 2,
      levelLabel: 'Approved',
      statusLabel: 'Approved',
      stageSummary: 'Approved · Ready for disbursement',
      nextActionLabel: 'Approved for activity funds disbursement',
      isComplete: true,
      isDenied: false,
      latestApproverNote,
      lastActorName: latestLog?.actorName,
      lastActorRole: latestLog?.actorRole,
      lastTimestamp: latestLog?.timestamp,
      lastReason: latestLog?.reason || req.approverNote,
    };
  }

  if (status === 'Declined') {
    return {
      stepNumber: 1,
      totalSteps: 2,
      levelLabel: 'Declined',
      statusLabel: 'Declined',
      stageSummary: 'Declined · Review recorded reason',
      nextActionLabel: 'Declined by approver',
      isComplete: false,
      isDenied: true,
      latestApproverNote,
      lastActorName: latestLog?.actorName,
      lastActorRole: latestLog?.actorRole,
      lastTimestamp: latestLog?.timestamp,
      lastReason: req.declineReason || latestLog?.reason || req.approverNote,
    };
  }

  if (status === 'Canceled') {
    return {
      stepNumber: 1,
      totalSteps: 2,
      levelLabel: 'Canceled',
      statusLabel: 'Canceled',
      stageSummary: 'Canceled · Request withdrawn',
      nextActionLabel: 'Canceled before approval',
      isComplete: false,
      isDenied: false,
      latestApproverNote,
      lastActorName: latestLog?.actorName,
      lastActorRole: latestLog?.actorRole,
      lastTimestamp: latestLog?.timestamp,
      lastReason: req.cancelReason || latestLog?.reason,
    };
  }

  return {
    stepNumber: 1,
    totalSteps: 2,
    levelLabel: 'Approval Process',
    statusLabel: 'Pending Approval',
    stageSummary: `Pending Approval · Assigned to ${req.assignedApproverName || 'Approver'}`,
    nextActionLabel: `Awaiting ${req.assignedApproverName || 'Approver'} decision`,
    isComplete: false,
    isDenied: false,
    latestApproverNote,
    lastActorName: latestLog?.actorName,
    lastActorRole: latestLog?.actorRole,
    lastTimestamp: latestLog?.timestamp,
    lastReason: latestLog?.reason || req.approverNote,
  };
}
