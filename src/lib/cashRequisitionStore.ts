import {
  pb,
  isPocketBaseConfigured,
  isValidPocketBaseId,
  safePbGetFullList,
  formatPocketBaseError,
  invalidatePbCache,
} from './pocketbase';
import { getEffectiveUser } from './supabase';
import { resolveCanonicalBranchMeta } from './branchRegistry';
import { readCachedUnifiedDirectory } from './staffDirectory';
import { personNameMatchesStrict } from '../utils/staffCaseMatching';

export const FEE_NOTE_STATUS_OPTIONS = [
  'Fully Paid',
  'Partially Paid',
  'Unpaid',
  'Not Applicable',
] as const;

export type FeeNoteStatus = (typeof FEE_NOTE_STATUS_OPTIONS)[number];

export const DEFAULT_REQUISITION_STANDARD_ITEMS = [
  'Transport',
  'Sundry for Mortgage',
  'Registration Fees',
  'Bank Charges',
  'Stamp Duty',
] as const;

export const REQUISITION_STANDARD_ITEMS = DEFAULT_REQUISITION_STANDARD_ITEMS;

export type RequisitionStandardItem = (typeof DEFAULT_REQUISITION_STANDARD_ITEMS)[number];

export const REQUISITION_SETTINGS_UPDATED_EVENT = 'mk_requisition_settings_updated';

export function sanitizeRequisitionStandardItems(items: unknown): string[] {
  if (!Array.isArray(items)) {
    return [...DEFAULT_REQUISITION_STANDARD_ITEMS];
  }
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const raw of items) {
    const label = String(raw ?? '').trim();
    if (!label) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push(label);
  }
  return cleaned.length > 0 ? cleaned : [...DEFAULT_REQUISITION_STANDARD_ITEMS];
}

let configuredRequisitionStandardItems: string[] = [...DEFAULT_REQUISITION_STANDARD_ITEMS];

export function getConfiguredRequisitionStandardItems(): string[] {
  return [...configuredRequisitionStandardItems];
}

export function setConfiguredRequisitionStandardItems(items: unknown): string[] {
  const next = sanitizeRequisitionStandardItems(items);
  configuredRequisitionStandardItems = next;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(REQUISITION_SETTINGS_UPDATED_EVENT, {
        detail: { standardItems: next },
      })
    );
  }
  return [...next];
}

export async function fetchRequisitionSettingsFromPocketBase(): Promise<{
  standardItems: string[];
  requireDeclineReason: boolean;
  excludeDeclinedAndCanceledFromPending: boolean;
} | null> {
  if (!isPocketBaseConfigured) return null;
  try {
    const res = await safePbGetFullList<any>('requisition_settings', {
      pageSize: 10,
      skipCache: true,
    });
    if (res.missingCollection || res.error || !Array.isArray(res.data) || res.data.length === 0) {
      return null;
    }
    const record = res.data[0];
    let rawItems = record?.standard_items ?? record?.standardItems;
    if (typeof rawItems === 'string') {
      try {
        rawItems = JSON.parse(rawItems);
      } catch {
        rawItems = null;
      }
    }
    return {
      standardItems: sanitizeRequisitionStandardItems(rawItems),
      requireDeclineReason: record?.require_decline_reason !== false,
      excludeDeclinedAndCanceledFromPending:
        record?.exclude_declined_canceled_pending !== false,
    };
  } catch {
    return null;
  }
}

export async function saveRequisitionSettingsToPocketBase(settings: {
  standardItems: string[];
  requireDeclineReason?: boolean;
  excludeDeclinedAndCanceledFromPending?: boolean;
}): Promise<boolean> {
  if (!isPocketBaseConfigured || !pb.authStore.token) return false;
  try {
    const cleanItems = sanitizeRequisitionStandardItems(settings.standardItems);
    const listRes = await safePbGetFullList<any>('requisition_settings', {
      pageSize: 10,
      skipCache: true,
    });
    if (listRes.missingCollection || listRes.error) {
      return false;
    }
    const payload = {
      setting_key: 'mk_erequisition',
      standard_items: cleanItems,
      require_decline_reason: settings.requireDeclineReason !== false,
      exclude_declined_canceled_pending:
        settings.excludeDeclinedAndCanceledFromPending !== false,
    };
    const existing = Array.isArray(listRes.data) ? listRes.data[0] : null;
    if (existing?.id && isValidPocketBaseId(existing.id)) {
      await pb.collection('requisition_settings').update(existing.id, payload, {
        requestKey: null,
      });
    } else {
      await pb.collection('requisition_settings').create(payload, { requestKey: null });
    }
    invalidatePbCache('requisition_settings');
    return true;
  } catch {
    return false;
  }
}

export const REQUISITION_STATUS_OPTIONS = [
  'Pending Approval',
  'Approved',
  'Declined',
  'Canceled',
] as const;

export type RequisitionStatus = (typeof REQUISITION_STATUS_OPTIONS)[number];

export type RequisitionStatusFilterKey = 'All' | RequisitionStatus;

export const REQUISITION_STATUS_FILTER_TABS: ReadonlyArray<{
  key: RequisitionStatusFilterKey;
  label: string;
}> = [
  { key: 'All', label: 'All Requests' },
  { key: 'Pending Approval', label: 'Pending Approval' },
  { key: 'Approved', label: 'Approved' },
  { key: 'Declined', label: 'Declined' },
  { key: 'Canceled', label: 'Withdrawn' },
];

// Backwards-compatible union for legacy persisted stage strings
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

export interface RequisitionApproverStep {
  step: number;
  label: string;
  approverId?: string;
  approverName: string;
  approverRole: string;
}

export interface RequisitionNotifiedRecipient {
  id?: string;
  name: string;
  email?: string;
  roleTitle: string;
}

export interface ResolvedApprovalPath {
  primaryApproverId?: string;
  primaryApproverName: string;
  primaryApproverEmail?: string;
  primaryApproverRole: string;
  ccPartnerId?: string;
  ccPartnerName: string;
  ccPartnerEmail?: string;
  notifiedRecipients: RequisitionNotifiedRecipient[];
  steps: RequisitionApproverStep[];
}

export interface CashRequisitionItem {
  id: string;
  referenceCode: string;
  requisitionNo?: string;
  requesterId?: string;
  requesterIds?: string[];
  requesterEmail?: string;
  requesterEmails?: string[];
  requesterName: string;
  requesterNames?: string[];
  requesterRole: string;
  branchId: string;
  branchName: string;
  branch: string;
  caseRef?: string;
  // Core MK eRequisition structured fields
  activityName: string;
  activityInfo: string;
  feeNoteStatus: FeeNoteStatus | string;
  budgetDetails: RequisitionBudgetRow[];
  dateRequired: string;
  totalAmount: number;
  // Backwards-compatible aliases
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
  assignedApproverId?: string;
  assignedApproverIds?: string[];
  assignedApproverName?: string;
  assignedApproverNames?: string[];
  assignedApproverEmail?: string;
  assignedApproverEmails?: string[];
  assignedApproverRole?: string;
  ccPartnerId?: string;
  ccPartnerName?: string;
  ccPartnerEmail?: string;
  notifiedRecipients?: RequisitionNotifiedRecipient[];
  approvalSteps?: RequisitionApproverStep[];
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
  eventType?: 'submitted' | 'decision';
  dedupeKey?: string;
  recipientUserIds?: string[];
  recipientEmployeeIds?: string[];
  recipientEmails?: string[];
  recipientNames?: string[];
  requesterId?: string;
  requesterEmail?: string;
  requesterName?: string;
  actorId?: string;
  actorEmail?: string;
  assignedApproverId?: string;
  assignedApproverEmail?: string;
  assignedApproverName?: string;
}

export interface CreateCashRequisitionInput {
  activityName: string;
  activityInfo?: string;
  feeNoteStatus: FeeNoteStatus;
  dateRequired: string;
  budgetDetails: Array<{
    id?: string;
    content: string;
    standardItems: string;
    amount: number | string;
  }>;
  purpose?: string;
  amount?: number;
  requisitionNo?: string;
  referenceCode?: string;
  currency?: 'UGX' | 'USD';
  branchId?: string;
  branchName?: string;
  branch: string;
  caseRef?: string;
  requesterId?: string;
  requesterEmail?: string;
  requesterName: string;
  requesterRole: string;
  assignedApproverId?: string;
  assignedApproverName?: string;
  assignedApproverEmail?: string;
  assignedApproverRole?: string;
  ccPartnerId?: string;
  ccPartnerName?: string;
  ccPartnerEmail?: string;
  notifiedRecipients?: RequisitionNotifiedRecipient[];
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
  stageOrStatus: unknown
): RequisitionStatus {
  const unwrapped = Array.isArray(stageOrStatus) ? stageOrStatus[0] : stageOrStatus;
  const raw = String(unwrapped ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_/:;-]+/g, ' ')
    .trim();

  if (!raw) return 'Pending Approval';

  // Pending / in-review / partial approval stages must always normalize to Pending Approval
  if (
    raw === 'pending' ||
    raw === 'pending approval' ||
    raw === 'pending review' ||
    raw === 'pending level 1' ||
    raw === 'pending level 2' ||
    raw === 'pending final approval' ||
    raw === 'pending partner approval' ||
    raw === 'awaiting approval' ||
    raw === 'awaiting review' ||
    raw === 'submitted' ||
    raw === 'in review' ||
    raw === 'under review' ||
    raw === 'in progress' ||
    raw === 'open' ||
    raw === 'draft' ||
    raw === 'new' ||
    raw === 'requested' ||
    raw === 'level 1 approved' ||
    raw === 'level 2 approved' ||
    raw === 'partially approved' ||
    raw.includes('pending') ||
    raw.includes('awaiting') ||
    raw.includes('waiting') ||
    raw.includes('for approval') ||
    raw.includes('unapproved') ||
    raw.includes('submitted') ||
    raw.includes('in progress') ||
    raw.includes('in review') ||
    raw.includes('under review') ||
    raw.includes('level 1') ||
    raw.includes('level 2') ||
    raw.includes('l1 approved') ||
    raw.includes('l2 approved') ||
    raw.includes('partial')
  ) {
    return 'Pending Approval';
  }

  if (
    raw === 'approved' ||
    raw === 'final approved' ||
    raw === 'fully approved' ||
    raw === 'disbursed' ||
    raw === 'approved disbursed' ||
    raw === 'approved and disbursed'
  ) {
    return 'Approved';
  }

  if (
    raw === 'declined' ||
    raw === 'denied' ||
    raw === 'rejected'
  ) {
    return 'Declined';
  }

  if (
    raw === 'canceled' ||
    raw === 'cancelled' ||
    raw === 'withdrawn'
  ) {
    return 'Canceled';
  }

  return 'Pending Approval';
}

export function resolveRequisitionItemStatus(
  item?: (Partial<CashRequisitionItem> & Record<string, any>) | null
): RequisitionStatus {
  if (!item) return 'Pending Approval';

  const extractNonEmpty = (val: unknown): string => {
    const unwrapped = Array.isArray(val) ? val[0] : val;
    if (unwrapped === null || unwrapped === undefined) return '';
    const str = String(unwrapped).trim();
    if (!str || str.toLowerCase() === 'null' || str.toLowerCase() === 'undefined') return '';
    return str;
  };

  let notesMetaStage = '';
  let notesMetaStatus = '';
  if (item.notes !== undefined && item.notes !== null) {
    const { meta } = parseRequisitionNotesMeta(item.notes);
    notesMetaStatus = extractNonEmpty(meta?.status);
    notesMetaStage = extractNonEmpty(meta?.stage);
  }

  const candidate = [
    item.status,
    item.workflow_status,
    item.workflowStatus,
    item.approval_status,
    item.approvalStatus,
    item.stage,
    item.workflow_stage,
    item.workflowStage,
    notesMetaStatus,
    notesMetaStage,
  ]
    .map(extractNonEmpty)
    .find(Boolean);

  return normalizeRequisitionStatus(candidate);
}

export function isActivePendingCommitment(
  item: Pick<CashRequisitionItem, 'status' | 'stage'> & Record<string, any>
): boolean {
  return resolveRequisitionItemStatus(item) === 'Pending Approval';
}

export function matchesRequisitionStatusFilter(
  item: Pick<CashRequisitionItem, 'status' | 'stage'> & Record<string, any>,
  filterKey: RequisitionStatusFilterKey | string
): boolean {
  const clean = String(filterKey || '')
    .trim()
    .toLowerCase()
    .replace(/[\s_/:;-]+/g, ' ')
    .trim();
  if (!clean || clean === 'all' || clean === 'all requests') return true;
  const itemStatus = resolveRequisitionItemStatus(item);
  if (clean === 'withdrawn' || clean === 'canceled' || clean === 'cancelled') {
    return itemStatus === 'Canceled';
  }
  return itemStatus === normalizeRequisitionStatus(clean);
}

export function computeRequisitionCommitments(items: CashRequisitionItem[]): {
  counts: Record<'All' | RequisitionStatus, number>;
  pendingCommitmentCount: number;
  pendingCommitmentUgx: number;
  approvedUgx: number;
} {
  const counts: Record<'All' | RequisitionStatus, number> = {
    All: items.length,
    'Pending Approval': 0,
    Approved: 0,
    Declined: 0,
    Canceled: 0,
  };
  let pendingCommitmentUgx = 0;
  let approvedUgx = 0;

  items.forEach((item) => {
    const status = resolveRequisitionItemStatus(item);
    counts[status] += 1;
    const total = Number(item.totalAmount ?? item.amount ?? 0) || 0;
    // Declined and Canceled never count as active pending commitments
    if (status === 'Pending Approval') {
      pendingCommitmentUgx += total;
    } else if (status === 'Approved') {
      approvedUgx += total;
    }
  });

  return {
    counts,
    pendingCommitmentCount: counts['Pending Approval'],
    pendingCommitmentUgx: Math.round(pendingCommitmentUgx * 100) / 100,
    approvedUgx: Math.round(approvedUgx * 100) / 100,
  };
}

export function getRequisitionYears(
  item: Pick<CashRequisitionItem, 'dateRequired' | 'createdAt'>
): number[] {
  const years = new Set<number>();
  for (const raw of [item.dateRequired, item.createdAt]) {
    const match = String(raw || '').trim().match(/(20\d{2})/);
    if (match) {
      const yr = Number(match[1]);
      if (Number.isFinite(yr) && yr >= 2000 && yr <= 2100) {
        years.add(yr);
      }
    }
  }
  return Array.from(years);
}

export function doesRequisitionMatchYear(
  item: Pick<CashRequisitionItem, 'dateRequired' | 'createdAt'>,
  year: number | 'ALL'
): boolean {
  if (year === 'ALL') return true;
  const years = getRequisitionYears(item);
  return years.includes(year);
}

export function getAvailableRequisitionYears(
  items: Array<Pick<CashRequisitionItem, 'dateRequired' | 'createdAt'>>,
  currentYear: number = new Date().getFullYear()
): number[] {
  const years = new Set<number>([currentYear]);
  for (const item of items || []) {
    for (const yr of getRequisitionYears(item)) {
      years.add(yr);
    }
  }
  return Array.from(years).sort((a, b) => b - a);
}

function escapeCsvCell(value: unknown): string {
  const str = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function exportRequisitionReportToCsv(
  items: CashRequisitionItem[],
  year: number | 'ALL'
): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const headers = [
    'Requisition No',
    'Requester',
    'Branch',
    'Activity Name',
    'Fee Note Status',
    'Standard Items',
    'Date Required',
    'Total Amount (UGX)',
    'Status',
    'Approver',
    'Reviewer Notes',
    'Created At',
  ];
  const rows = (items || []).map((item) => {
    const status = resolveRequisitionItemStatus(item);
    const standardItemsList = (item.budgetDetails || [])
      .map((r) => r.standardItems)
      .filter(Boolean)
      .join('; ');
    const notes =
      status === 'Declined'
        ? item.declineReason || item.approverNote || ''
        : status === 'Canceled'
        ? item.cancelReason || ''
        : item.approverNote || '';
    return [
      item.referenceCode,
      item.requesterName,
      item.branchName || item.branch,
      item.activityName || item.purpose,
      item.feeNoteStatus || '',
      standardItemsList,
      item.dateRequired || '',
      item.totalAmount ?? item.amount ?? 0,
      status,
      item.assignedApproverName || '',
      notes,
      item.createdAt || '',
    ]
      .map(escapeCsvCell)
      .join(',');
  });

  const csvContent = [headers.map(escapeCsvCell).join(','), ...rows].join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `MK_eRequisition_Report_${year}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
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

  const validFeeNote = (FEE_NOTE_STATUS_OPTIONS as readonly string[]).includes(
    String(params.feeNoteStatus || '').trim()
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
    errors.budgetDetails = 'At least one Budget details row is required.';
    missingLabels.push('Budget details');
  } else {
    let anyInvalidAmount = false;
    params.budgetDetails.forEach((row) => {
      const amount = parseUgxAmount(row.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        errors.rowAmounts[row.id] = 'Enter Amount in UGX > 0.';
        anyInvalidAmount = true;
      }
    });
    if (anyInvalidAmount) {
      errors.budgetDetails = 'Every Budget details row requires Amount in UGX > 0.';
      missingLabels.push('Amount in UGX > 0');
    }
  }

  const computedTotal = computeBudgetRowsTotal(params.budgetDetails);
  if (computedTotal <= 0 && !errors.budgetDetails) {
    errors.budgetDetails = 'Total Amount in UGX must be greater than zero.';
    missingLabels.push('Amount in UGX > 0');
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

export interface ApproverDirectoryCandidate {
  id?: string;
  userId?: string | null;
  user_id?: string | null;
  name?: string;
  full_name?: string;
  email?: string;
  role?: string;
  roleId?: string;
  role_id?: string;
  roleTitle?: string;
  role_title?: string;
  branchId?: string;
  branch_id?: string;
  branchName?: string;
  branch_name?: string;
  isSuperAdmin?: boolean;
  is_super_admin?: boolean;
  isBranchAdmin?: boolean;
  is_branch_admin?: boolean;
  isLevel1Approver?: boolean;
  is_level1_approver?: boolean;
  isLevel2Approver?: boolean;
  is_level2_approver?: boolean;
  isFinalApprover?: boolean;
  is_final_approver?: boolean;
  isSuspended?: boolean;
  is_suspended?: boolean;
  status?: string;
}

export interface EligibleRequisitionApprover {
  id: string;
  name: string;
  email?: string;
  role: string;
  roleTitle: string;
  branchId: string;
  branchName: string;
  isSuperAdmin: boolean;
  isAdminFinanceAssistant: boolean;
  isFinanceAssistant?: boolean;
}

function normalizeRequisitionApproverCandidate(u: ApproverDirectoryCandidate) {
  const rawUserId = String(u?.userId || u?.user_id || '').trim();
  const rawId = String(u?.id || '').trim();
  const id = (isValidPocketBaseId(rawUserId) ? rawUserId : rawUserId || rawId).trim();
  const name = String(u?.name || u?.full_name || '').trim();
  const email = String(u?.email || '').trim().toLowerCase();
  const role = String(u?.role || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const roleId = String(u?.roleId || u?.role_id || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const roleTitle = String(u?.roleTitle || u?.role_title || '').trim();
  const bMeta = resolveCanonicalBranchMeta(
    u?.branchId || u?.branch_id,
    u?.branchName || u?.branch_name
  );
  const statusNorm = String(u?.status || '').trim().toLowerCase();
  const isInactive =
    Boolean(u?.isSuspended || u?.is_suspended) ||
    statusNorm === 'inactive' ||
    statusNorm === 'suspended' ||
    statusNorm === 'terminated';
  const roleTitleLower = roleTitle.toLowerCase();
  const isManagingPartner = Boolean(
    email === 'charlesmuhumuza@mkadvocates.ug' ||
      role === 'managing_partner' ||
      roleId === 'role_managing_partner' ||
      roleId === 'managing_partner' ||
      roleTitleLower === 'managing partner'
  );
  const isSuperAdmin = Boolean(
    !isManagingPartner &&
      (email === 'infosightug@gmail.com' ||
        role === 'superadmin' ||
        role === 'super_admin' ||
        roleId === 'role_superadmin' ||
        roleId === 'role_super_admin' ||
        ((u?.isSuperAdmin || u?.is_super_admin) && role !== 'partner' && roleId !== 'role_partner'))
  );
  const isFinanceAssistant = Boolean(
    !isSuperAdmin &&
      !isManagingPartner &&
      (role === 'finance_assistant' ||
        roleId === 'role_finance_assistant' ||
        roleId === 'finance_assistant' ||
        (!roleTitleLower.includes('admin') &&
          roleTitleLower.includes('finance') &&
          roleTitleLower.includes('assistant')))
  );
  const isAdministrationFinance = Boolean(
    !isSuperAdmin &&
      !isManagingPartner &&
      !isFinanceAssistant &&
      (role === 'administration_finance' ||
        role === 'finance_admin' ||
        role === 'finance_administration' ||
        roleId === 'role_administration_finance' ||
        roleId === 'administration_finance' ||
        roleId === 'role_finance_admin' ||
        roleId === 'finance_admin' ||
        roleId === 'finance_administration' ||
        (roleTitleLower.includes('finance') && roleTitleLower.includes('administration')) ||
        roleTitleLower === 'finance_admin' ||
        roleTitleLower === 'finance-admin')
  );
  const isAdminFinanceAssistant = Boolean(
    !isSuperAdmin &&
      !isManagingPartner &&
      !isFinanceAssistant &&
      (isAdministrationFinance ||
        role === 'admin_finance_assistant' ||
        roleId === 'role_admin_finance_assistant' ||
        roleId === 'admin_finance_assistant' ||
        (roleTitleLower.includes('admin') &&
          roleTitleLower.includes('finance') &&
          roleTitleLower.includes('assistant')))
  );
  const isPartner = Boolean(
    isManagingPartner ||
      role === 'partner' ||
      roleId === 'role_partner' ||
      roleTitleLower === 'partner' ||
      roleTitleLower === 'managing partner'
  );
  const isBranchAdmin = Boolean(
    u?.isBranchAdmin || u?.is_branch_admin || role === 'branch_admin' || roleId === 'role_branch_admin'
  );
  const hasFinalApproverFlag = Boolean(u?.isFinalApprover || u?.is_final_approver);
  const hasLevel2Flag = Boolean(u?.isLevel2Approver || u?.is_level2_approver);

  // Direct-to-Final-Approver Rule:
  // Final Approvers are Finance Assistant, Finance and Admin Assistant, Administration & Finance (acting on behalf of the Firm Partner),
  // Firm Partner / Managing Partner / Super Admin, or staff explicitly flagged as Final Approver.
  // Level 2 staff without Final Approver authority are treated strictly as Notified Recipients (no approval gate).
  const isFinalApproverRole = Boolean(
    isSuperAdmin ||
      isPartner ||
      isAdminFinanceAssistant ||
      isFinanceAssistant ||
      hasFinalApproverFlag
  );

  const isNotifiedOnlyLevel2 = Boolean(hasLevel2Flag && !isFinalApproverRole);

  const normalizedRoleTitle =
    isAdministrationFinance &&
    (!roleTitle ||
      roleTitleLower === 'finance_administration' ||
      roleTitleLower === 'finance_admin' ||
      roleTitleLower === 'finance-admin' ||
      roleTitleLower === 'administration_finance')
      ? 'Administration & Finance'
      : isAdminFinanceAssistant &&
        (!roleTitle ||
          roleTitleLower === 'admin_finance_assistant' ||
          roleTitleLower === 'role_admin_finance_assistant')
      ? 'Finance and Admin Assistant'
      : isFinanceAssistant &&
        (!roleTitle ||
          roleTitleLower === 'finance_assistant' ||
          roleTitleLower === 'role_finance_assistant')
      ? 'Finance Assistant'
      : roleTitle;

  return {
    id,
    rawId,
    name: name || email,
    email,
    role,
    roleId,
    roleTitle:
      normalizedRoleTitle ||
      (isManagingPartner
        ? 'Managing Partner'
        : isSuperAdmin
        ? 'Super Admin (IT Coordinator)'
        : isFinanceAssistant
        ? 'Finance Assistant'
        : isAdministrationFinance
        ? 'Administration & Finance'
        : isAdminFinanceAssistant
        ? 'Finance and Admin Assistant'
        : role || 'Final Approver'),
    branchId: bMeta.id,
    branchName: bMeta.name,
    isSuperAdmin,
    isPartner,
    isAdminFinanceAssistant,
    isFinanceAssistant,
    isBranchAdmin,
    isApproverRole: isFinalApproverRole,
    isNotifiedOnlyLevel2,
    isInactive,
  };
}

/**
 * Resolves the Firm Partner (Managing Partner / Partner) to keep in copy (CC)
 * on all submitted and approved requisitions.
 */
export function resolveFirmPartnerForRequisitionCopy(
  users: ApproverDirectoryCandidate[]
): { id?: string; name: string; email?: string; roleTitle: string } {
  const normalized = (users || [])
    .map(normalizeRequisitionApproverCandidate)
    .filter((u) => !u.isInactive && Boolean(u.name || u.email));

  const partner =
    normalized.find(
      (u) =>
        u.email === 'charlesmuhumuza@mkadvocates.ug' ||
        u.role === 'managing_partner' ||
        u.roleId === 'role_managing_partner' ||
        u.roleTitle.toLowerCase() === 'managing partner'
    ) ||
    normalized.find((u) => u.isPartner && !u.isSuperAdmin) ||
    normalized.find((u) => u.isSuperAdmin);

  if (partner) {
    return {
      id: isValidPocketBaseId(partner.id) ? partner.id : partner.id || undefined,
      name: partner.name || partner.email || 'Charles K. Muhumuza',
      email: partner.email || undefined,
      roleTitle: partner.roleTitle || 'Managing Partner',
    };
  }

  return {
    id: '8xmhff37w5xk0bl',
    name: 'Charles K. Muhumuza',
    email: 'charlesmuhumuza@mkadvocates.ug',
    roleTitle: 'Managing Partner',
  };
}

/**
 * Returns active selectable eRequisition Final Approvers restricted to the 3 designated roles:
 * Finance Assistant, Finance and Admin Assistant, and Administration & Finance
 * (acting on behalf of the Firm Partner, with Managing Partner kept in CC), excluding the requester.
 */
export function getEligibleRequisitionApprovers(params: {
  requesterId?: string;
  requesterEmail?: string;
  users: ApproverDirectoryCandidate[];
}): EligibleRequisitionApprover[] {
  const reqId = String(params.requesterId || '').trim().toLowerCase();
  const reqEmail = String(params.requesterEmail || '').trim().toLowerCase();
  const seen = new Set<string>();
  const options: EligibleRequisitionApprover[] = [];

  for (const rawUser of params.users || []) {
    const u = normalizeRequisitionApproverCandidate(rawUser);
    if (!u.name && !u.email) continue;
    if (
      u.isInactive ||
      (!u.isFinanceAssistant && !u.isAdminFinanceAssistant) ||
      u.isSuperAdmin ||
      u.isPartner
    ) {
      continue;
    }
    if (reqId && (u.id.toLowerCase() === reqId || u.rawId.toLowerCase() === reqId)) continue;
    if (reqEmail && u.email && u.email === reqEmail) continue;

    const dedupeKey = u.email ? `email:${u.email}` : `id:${u.id.toLowerCase() || u.name.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    options.push({
      id: u.id || u.email,
      name: u.name,
      email: u.email || undefined,
      role: u.role,
      roleTitle: u.roleTitle,
      branchId: u.branchId,
      branchName: u.branchName,
      isSuperAdmin: u.isSuperAdmin,
      isAdminFinanceAssistant: u.isAdminFinanceAssistant || u.isFinanceAssistant,
      isFinanceAssistant: u.isFinanceAssistant,
    });
  }

  return options.sort((a, b) => a.name.localeCompare(b.name));
}

export function resolveRequisitionApprovalPath(params: {
  requesterId?: string;
  requesterEmail?: string;
  branchId?: string;
  branchName?: string;
  users: ApproverDirectoryCandidate[];
  selectedApproverId?: string;
}): ResolvedApprovalPath {
  const reqId = String(params.requesterId || '').trim().toLowerCase();
  const reqEmail = String(params.requesterEmail || '').trim().toLowerCase();
  const chosenKey = String(params.selectedApproverId || '').trim().toLowerCase();

  const normalizedUsers = (params.users || [])
    .map(normalizeRequisitionApproverCandidate)
    .filter((u) => !u.isInactive && Boolean(u.name || u.email));

  const isNotRequester = (u: (typeof normalizedUsers)[number]) => {
    if (reqId && (u.id.toLowerCase() === reqId || u.rawId.toLowerCase() === reqId)) return false;
    if (reqEmail && u.email && u.email === reqEmail) return false;
    return true;
  };

  const firmPartner = resolveFirmPartnerForRequisitionCopy(params.users || []);

  // Collect any Level 2 staff purely as notified recipients (no approval gate)
  const notifiedRecipients: RequisitionNotifiedRecipient[] = normalizedUsers
    .filter((u) => isNotRequester(u) && u.isNotifiedOnlyLevel2)
    .map((u) => ({
      id: isValidPocketBaseId(u.id) ? u.id : u.id || undefined,
      name: u.name || u.email,
      email: u.email || undefined,
      roleTitle: `${u.roleTitle} (Notified Only · No Approval Gate)`,
    }));

  // 1. If a Final Approver was explicitly selected by the requester, route directly to them
  if (chosenKey) {
    const explicitlySelected = normalizedUsers.find(
      (u) =>
        isNotRequester(u) &&
        (u.id.toLowerCase() === chosenKey ||
          u.rawId.toLowerCase() === chosenKey ||
          (u.email && u.email === chosenKey))
    );
    if (explicitlySelected) {
      const selectedPbId = isValidPocketBaseId(explicitlySelected.id)
        ? explicitlySelected.id
        : undefined;
      const actsOnBehalf =
        explicitlySelected.isFinanceAssistant || explicitlySelected.isAdminFinanceAssistant;
      return {
        primaryApproverId: selectedPbId || explicitlySelected.id,
        primaryApproverName: explicitlySelected.name || explicitlySelected.email,
        primaryApproverEmail: explicitlySelected.email || undefined,
        primaryApproverRole: explicitlySelected.roleTitle,
        ccPartnerId: firmPartner.id,
        ccPartnerName: firmPartner.name,
        ccPartnerEmail: firmPartner.email,
        notifiedRecipients,
        steps: [
          {
            step: 1,
            label: actsOnBehalf
              ? 'Direct Final Approval (On Behalf of Firm Partner)'
              : 'Direct Final Approval',
            approverId: selectedPbId,
            approverName: explicitlySelected.name || explicitlySelected.email,
            approverRole: explicitlySelected.roleTitle,
          },
        ],
      };
    }
  }

  // 2. Default Direct-to-Final-Approver selection:
  // Route directly from requester to Finance Assistant or Admin & Finance Assistant (on behalf of Firm Partner),
  // or Managing Partner / Partner — with NO Level 2 approval gate.
  const defaultFinalApprover =
    normalizedUsers.find(
      (u) => isNotRequester(u) && (u.isFinanceAssistant || u.isAdminFinanceAssistant)
    ) ||
    normalizedUsers.find(
      (u) =>
        isNotRequester(u) &&
        (u.email === 'charlesmuhumuza@mkadvocates.ug' ||
          u.role === 'managing_partner' ||
          u.roleId === 'role_managing_partner' ||
          u.roleTitle.toLowerCase() === 'managing partner')
    ) ||
    normalizedUsers.find((u) => isNotRequester(u) && u.isPartner) ||
    normalizedUsers.find((u) => isNotRequester(u) && u.isSuperAdmin) ||
    normalizedUsers.find((u) => isNotRequester(u) && u.isApproverRole);

  const finalApproverName =
    defaultFinalApprover?.name || defaultFinalApprover?.email || firmPartner.name || 'Managing Partner';
  const finalApproverRole =
    defaultFinalApprover?.roleTitle || 'Final Approver (On Behalf of Firm Partner)';
  const finalApproverId =
    defaultFinalApprover && isValidPocketBaseId(defaultFinalApprover.id)
      ? defaultFinalApprover.id
      : undefined;
  const actsOnBehalf = Boolean(
    defaultFinalApprover?.isFinanceAssistant || defaultFinalApprover?.isAdminFinanceAssistant
  );

  const step: RequisitionApproverStep = {
    step: 1,
    label: actsOnBehalf
      ? 'Direct Final Approval (On Behalf of Firm Partner)'
      : 'Direct Final Approval',
    approverId: finalApproverId,
    approverName: finalApproverName,
    approverRole: finalApproverRole,
  };

  return {
    primaryApproverId: finalApproverId || defaultFinalApprover?.id,
    primaryApproverName: finalApproverName,
    primaryApproverEmail:
      defaultFinalApprover?.email || (!defaultFinalApprover ? firmPartner.email : undefined),
    primaryApproverRole: finalApproverRole,
    ccPartnerId: firmPartner.id,
    ccPartnerName: firmPartner.name,
    ccPartnerEmail: firmPartner.email,
    notifiedRecipients,
    steps: [step],
  };
}

export async function fetchPocketBaseUsersForApproval(): Promise<ApproverDirectoryCandidate[]> {
  const byEmailOrId = new Map<string, ApproverDirectoryCandidate>();
  const mergeCandidate = (row: ApproverDirectoryCandidate) => {
    const em = String(row?.email || '').trim().toLowerCase();
    const uid = String(row?.userId || row?.user_id || row?.id || '').trim().toLowerCase();
    const key = em ? `email:${em}` : uid ? `id:${uid}` : '';
    if (!key) return;
    const prev = byEmailOrId.get(key);
    byEmailOrId.set(key, prev ? { ...prev, ...row } : row);
  };

  if (isPocketBaseConfigured) {
    try {
      const res = await safePbGetFullList<ApproverDirectoryCandidate>('users', {
        pageSize: 150,
        cacheTtlMs: 30000,
      });
      if (Array.isArray(res.data)) {
        res.data.forEach(mergeCandidate);
      }
    } catch {
      // Fall through to profile/cache fallbacks
    }
  }

  if (byEmailOrId.size <= 1 && typeof fetch === 'function') {
    try {
      const token = pb?.authStore?.token;
      const res = await fetch('/api/profiles', {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (res.ok) {
        const payload = await res.json().catch(() => null);
        const rows = Array.isArray(payload?.profiles)
          ? payload.profiles
          : Array.isArray(payload)
          ? payload
          : [];
        rows.forEach((p: any) => mergeCandidate(p));
      }
    } catch {
      // Ignore if /api/profiles unavailable
    }
  }

  const cachedUnified = readCachedUnifiedDirectory();
  if (Array.isArray(cachedUnified) && cachedUnified.length > 0) {
    cachedUnified.forEach((m) =>
      mergeCandidate({
        id: m.userId || m.id,
        userId: m.userId,
        name: m.fullName,
        email: m.email,
        role: m.role,
        roleId: m.roleId,
        roleTitle: m.roleTitle,
        branchId: m.branchId,
        branchName: m.branchName,
        isSuperAdmin: m.isSuperAdmin,
        isBranchAdmin: m.isBranchAdmin,
        isLevel1Approver: m.isLevel1Approver,
        isLevel2Approver: m.isLevel2Approver,
        isFinalApprover: m.isFinalApprover,
        isSuspended: m.isSuspended,
        status: m.status,
      })
    );
  }

  return Array.from(byEmailOrId.values());
}

function parseBudgetDetailsField(raw: any, fallbackPurpose: string, fallbackTotal: number): RequisitionBudgetRow[] {
  let source = raw;
  if (typeof source === 'string') {
    try {
      source = JSON.parse(source);
    } catch {
      source = null;
    }
  }
  if (Array.isArray(source) && source.length > 0) {
    return source.map((row: any, idx: number) => ({
      id: String(row?.id || `row-${idx + 1}`),
      content: String(row?.content ?? '').trim(),
      standardItems: String(row?.standard_items ?? row?.standardItems ?? '').trim(),
      amount: parseUgxAmount(row?.amount),
    }));
  }
  return [
    {
      id: 'row-1',
      content: fallbackPurpose || 'Activity funds',
      standardItems: '',
      amount: parseUgxAmount(fallbackTotal),
    },
  ];
}

function parseLogsField(raw: any): ApprovalLogEntry[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function extractPbRelationIds(raw: any): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const addClean = (val: unknown) => {
    const clean = String(val ?? '').trim();
    if (!clean) return;
    const lower = clean.toLowerCase();
    if (lower === 'null' || lower === 'undefined') return;
    if (!seen.has(lower)) {
      seen.add(lower);
      out.push(clean);
    }
  };
  const visit = (entry: any, depth = 0) => {
    if (!entry || depth > 3) return;
    if (Array.isArray(entry)) {
      entry.forEach((item) => visit(item, depth + 1));
      return;
    }
    if (typeof entry === 'object') {
      addClean(entry.id);
      addClean(entry.userId);
      addClean(entry.user_id);
      addClean(entry.employeeId);
      addClean(entry.employee_id);
      return;
    }
    addClean(entry);
  };
  visit(raw);
  return out;
}

function extractPbRelationId(raw: any): string {
  return extractPbRelationIds(raw)[0] || '';
}

function extractExpandedRecords(raw: any): Record<string, any>[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.filter((item) => item && typeof item === 'object');
  }
  return typeof raw === 'object' ? [raw] : [];
}

function extractExpandedRecord(raw: any): Record<string, any> | null {
  return extractExpandedRecords(raw)[0] || null;
}

function collectDistinctStrings(values: unknown[], lowercase = false): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const val of values) {
    if (Array.isArray(val)) {
      collectDistinctStrings(val, lowercase).forEach((item) => {
        const key = item.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          out.push(item);
        }
      });
      continue;
    }
    if (val === null || val === undefined) continue;
    const clean = String(val).trim();
    const lower = clean.toLowerCase();
    if (!clean || lower === 'null' || lower === 'undefined') continue;
    const normalized = lowercase ? lower : clean;
    if (!seen.has(lower)) {
      seen.add(lower);
      out.push(normalized);
    }
  }
  return out;
}

interface RequisitionNotesMeta {
  mkMeta?: number;
  activityName?: string;
  activityInfo?: string;
  feeNoteStatus?: string;
  dateRequired?: string;
  budgetDetails?: RequisitionBudgetRow[];
  requesterId?: string;
  requesterEmail?: string;
  requesterName?: string;
  requesterRole?: string;
  assignedApproverId?: string;
  assignedApproverName?: string;
  assignedApproverEmail?: string;
  assignedApproverRole?: string;
  ccPartnerId?: string;
  ccPartnerName?: string;
  ccPartnerEmail?: string;
  notifiedRecipients?: RequisitionNotifiedRecipient[];
  approverNote?: string;
  declineReason?: string;
  cancelReason?: string;
  currentLevel?: 1 | 2 | 3;
  status?: string;
  stage?: string;
  steps?: RequisitionApproverStep[];
  approvalSteps?: RequisitionApproverStep[];
  logs?: ApprovalLogEntry[];
}

function parseRequisitionNotesMeta(rawNotes: any): {
  meta: RequisitionNotesMeta | null;
  plainText: string;
} {
  if (!rawNotes) return { meta: null, plainText: '' };
  if (typeof rawNotes === 'object' && !Array.isArray(rawNotes)) {
    return { meta: rawNotes as RequisitionNotesMeta, plainText: '' };
  }
  const text = String(rawNotes).trim();
  if (!text) return { meta: null, plainText: '' };

  const decoded = text
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;|&#34;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .trim();

  for (const candidate of [text, decoded]) {
    if (!candidate) continue;
    if (candidate.startsWith('{') && candidate.endsWith('}')) {
      try {
        const parsed = JSON.parse(candidate);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return { meta: parsed as RequisitionNotesMeta, plainText: '' };
        }
      } catch {
        // continue
      }
    }
    const startIdx = candidate.indexOf('{');
    const endIdx = candidate.lastIndexOf('}');
    if (startIdx !== -1 && endIdx > startIdx) {
      try {
        const parsed = JSON.parse(candidate.slice(startIdx, endIdx + 1));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const surrounding = `${candidate.slice(0, startIdx)} ${candidate.slice(endIdx + 1)}`
            .replace(/\s+/g, ' ')
            .trim();
          return { meta: parsed as RequisitionNotesMeta, plainText: surrounding };
        }
      } catch {
        // continue
      }
    }
  }
  return { meta: null, plainText: decoded || text };
}

function serializeRequisitionNotesMeta(input: {
  activityName?: string;
  activityInfo?: string;
  feeNoteStatus?: string;
  dateRequired?: string;
  budgetDetails?: RequisitionBudgetRow[];
  requesterId?: string;
  requesterEmail?: string;
  requesterName?: string;
  requesterRole?: string;
  assignedApproverId?: string;
  assignedApproverName?: string;
  assignedApproverEmail?: string;
  assignedApproverRole?: string;
  ccPartnerId?: string;
  ccPartnerName?: string;
  ccPartnerEmail?: string;
  notifiedRecipients?: RequisitionNotifiedRecipient[];
  approverNote?: string;
  declineReason?: string;
  cancelReason?: string;
  currentLevel?: 1 | 2 | 3;
  stage?: string;
  logs?: ApprovalLogEntry[];
}): string {
  const payload: RequisitionNotesMeta = {
    mkMeta: 1,
    ...(input.activityName ? { activityName: input.activityName } : {}),
    ...(input.activityInfo ? { activityInfo: input.activityInfo.slice(0, 600) } : {}),
    ...(input.feeNoteStatus ? { feeNoteStatus: input.feeNoteStatus } : {}),
    ...(input.dateRequired ? { dateRequired: input.dateRequired } : {}),
    ...(Array.isArray(input.budgetDetails) && input.budgetDetails.length > 0
      ? { budgetDetails: input.budgetDetails }
      : {}),
    ...(input.requesterId ? { requesterId: input.requesterId } : {}),
    ...(input.requesterEmail ? { requesterEmail: input.requesterEmail.toLowerCase() } : {}),
    ...(input.requesterName ? { requesterName: input.requesterName } : {}),
    ...(input.requesterRole ? { requesterRole: input.requesterRole } : {}),
    ...(input.assignedApproverId ? { assignedApproverId: input.assignedApproverId } : {}),
    ...(input.assignedApproverName ? { assignedApproverName: input.assignedApproverName } : {}),
    ...(input.assignedApproverEmail
      ? { assignedApproverEmail: input.assignedApproverEmail.toLowerCase() }
      : {}),
    ...(input.assignedApproverRole ? { assignedApproverRole: input.assignedApproverRole } : {}),
    ...(input.ccPartnerId ? { ccPartnerId: input.ccPartnerId } : {}),
    ...(input.ccPartnerName ? { ccPartnerName: input.ccPartnerName } : {}),
    ...(input.ccPartnerEmail ? { ccPartnerEmail: input.ccPartnerEmail } : {}),
    ...(Array.isArray(input.notifiedRecipients) && input.notifiedRecipients.length > 0
      ? { notifiedRecipients: input.notifiedRecipients }
      : {}),
    ...(input.approverNote ? { approverNote: input.approverNote } : {}),
    ...(input.declineReason ? { declineReason: input.declineReason } : {}),
    ...(input.cancelReason ? { cancelReason: input.cancelReason } : {}),
    ...(input.currentLevel ? { currentLevel: input.currentLevel } : {}),
    ...(input.stage ? { stage: input.stage } : {}),
    ...(Array.isArray(input.logs) && input.logs.length > 0 ? { logs: input.logs.slice(-12) } : {}),
  };
  return JSON.stringify(payload);
}

function firstNonEmptyString(...values: unknown[]): string {
  for (const val of values) {
    const unwrapped = Array.isArray(val) ? val[0] : val;
    if (unwrapped === null || unwrapped === undefined) continue;
    const str = String(unwrapped).trim();
    if (str && str.toLowerCase() !== 'null' && str.toLowerCase() !== 'undefined') {
      return str;
    }
  }
  return '';
}

function firstNonEmptyRelationId(...values: unknown[]): string {
  for (const val of values) {
    const id = extractPbRelationId(val);
    if (id && id.toLowerCase() !== 'null' && id.toLowerCase() !== 'undefined') {
      return id;
    }
  }
  return '';
}

function firstNonEmptyArray<T = any>(...values: unknown[]): T[] | undefined {
  for (const val of values) {
    if (Array.isArray(val) && val.length > 0) {
      return val as T[];
    }
    if (typeof val === 'string' && val.trim().startsWith('[')) {
      try {
        const parsed = JSON.parse(val);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed as T[];
        }
      } catch {
        // ignore invalid JSON
      }
    }
  }
  return undefined;
}

export function normalizeRequisitionItem(raw: any): CashRequisitionItem {
  const expandedRequesters = extractExpandedRecords(
    raw?.expand?.requested_by_id ?? raw?.expand?.requester ?? raw?.expand?.requester_id
  );
  const expandedRequester = expandedRequesters[0] || null;
  const expandedApprovers = [
    ...extractExpandedRecords(raw?.expand?.approved_by),
    ...extractExpandedRecords(raw?.expand?.approver),
    ...extractExpandedRecords(raw?.expand?.assigned_approver_id),
    ...extractExpandedRecords(raw?.expand?.approver_id),
  ];
  const expandedApprover = expandedApprovers[0] || null;
  const { meta: notesMeta, plainText: plainNotesText } = parseRequisitionNotesMeta(raw?.notes);

  const activityName =
    firstNonEmptyString(
      raw?.activity_name,
      raw?.activityName,
      notesMeta?.activityName,
      raw?.purpose
    ) || 'Activity Requisition';
  const status = resolveRequisitionItemStatus({
    ...raw,
    status: raw?.status,
    stage: raw?.stage,
    notes: notesMeta || raw?.notes,
  });
  const activityInfo = firstNonEmptyString(
    raw?.activity_info,
    raw?.activityInfo,
    notesMeta?.activityInfo,
    status === 'Pending Approval' ? plainNotesText : ''
  );
  const purpose = firstNonEmptyString(raw?.purpose, activityName) || activityName;

  const rawRows = parseBudgetDetailsField(
    firstNonEmptyArray(raw?.budget_details, raw?.budgetDetails, notesMeta?.budgetDetails),
    activityName,
    parseUgxAmount(raw?.total_amount ?? raw?.totalAmount ?? raw?.amount)
  );
  if (rawRows.length === 1 && !rawRows[0].standardItems && raw?.category) {
    rawRows[0].standardItems = String(raw.category).trim();
  }
  const computedTotal = computeBudgetRowsTotal(rawRows);
  const persistedTotal = parseUgxAmount(raw?.total_amount ?? raw?.totalAmount ?? raw?.amount);
  const totalAmount = persistedTotal > 0 ? persistedTotal : computedTotal;

  const branchMeta = resolveCanonicalBranchMeta(
    firstNonEmptyString(raw?.branch_id, raw?.branchId, expandedRequester?.branch_id),
    firstNonEmptyString(raw?.branch_name, raw?.branchName, raw?.branch, expandedRequester?.branch_name)
  );

  const rawRequesterIds = collectDistinctStrings([
    ...extractPbRelationIds(raw?.requested_by_id),
    ...extractPbRelationIds(raw?.requestedById),
    ...extractPbRelationIds(raw?.requester),
    ...extractPbRelationIds(raw?.requester_id),
    ...extractPbRelationIds(raw?.requesterId),
    ...extractPbRelationIds(raw?.requesterIds),
    ...extractPbRelationIds(raw?.requester_employee_id),
    ...extractPbRelationIds(raw?.requesterEmployeeId),
    ...extractPbRelationIds(raw?.user),
    ...extractPbRelationIds(raw?.user_id),
    ...extractPbRelationIds(raw?.employee),
    ...extractPbRelationIds(raw?.employee_id),
    ...extractPbRelationIds(raw?.submitted_by),
    notesMeta?.requesterId,
    (notesMeta as any)?.requesterEmployeeId,
    ...expandedRequesters.flatMap((rec) => [
      rec?.id,
      rec?.user_id,
      rec?.userId,
      rec?.employee_id,
      rec?.employeeId,
    ]),
  ]);
  const requesterId = rawRequesterIds[0] || '';

  const rawRequesterEmails = collectDistinctStrings(
    [
      raw?.requester_email,
      raw?.requesterEmail,
      raw?.requesterEmails,
      raw?.requested_by_email,
      raw?.email,
      raw?.user_email,
      notesMeta?.requesterEmail,
      ...expandedRequesters.map((rec) => rec?.email),
    ],
    true
  );
  const rawRequesterEmail = rawRequesterEmails[0] || '';

  const rawRequesterNames = collectDistinctStrings([
    raw?.requested_by_name,
    raw?.requestedByName,
    raw?.requester_name,
    raw?.requesterName,
    raw?.requesterNames,
    raw?.submitted_by_name,
    raw?.staff_name,
    notesMeta?.requesterName,
    ...expandedRequesters.flatMap((rec) => [
      rec?.full_name,
      rec?.fullName,
      rec?.name,
      `${String(rec?.first_name || '').trim()} ${String(rec?.last_name || '').trim()}`.trim(),
    ]),
  ]);
  const rawRequesterNameCandidate = rawRequesterNames[0] || '';

  const unifiedDir = readCachedUnifiedDirectory() || [];
  const requesterIdLowerSet = new Set(rawRequesterIds.map((v) => v.toLowerCase()));
  const requesterEmailLowerSet = new Set(rawRequesterEmails.map((v) => v.toLowerCase()));
  const cachedStaffMatches = unifiedDir.filter((m) => {
    const mIds = [m.userId, m.id, m.employeeId]
      .map((v) => String(v || '').trim().toLowerCase())
      .filter(Boolean);
    if (mIds.some((id) => requesterIdLowerSet.has(id))) {
      return true;
    }
    const mEmail = String(m.email || '').trim().toLowerCase();
    if (mEmail && requesterEmailLowerSet.has(mEmail)) {
      return true;
    }
    if (
      rawRequesterNameCandidate &&
      rawRequesterNameCandidate.toLowerCase() !== 'firm staff' &&
      (String(m.fullName || '').trim().toLowerCase() === rawRequesterNameCandidate.toLowerCase() ||
        personNameMatchesStrict(m.fullName, rawRequesterNameCandidate, rawRequesterEmail))
    ) {
      return true;
    }
    return false;
  });
  const cachedStaff = cachedStaffMatches[0];

  const requesterIds = collectDistinctStrings([
    ...rawRequesterIds,
    ...cachedStaffMatches.flatMap((m) => [m.userId, m.id, m.employeeId]),
  ]);
  const requesterEmails = collectDistinctStrings(
    [...rawRequesterEmails, ...cachedStaffMatches.map((m) => m.email)],
    true
  );
  const requesterNames = collectDistinctStrings([
    ...rawRequesterNames,
    ...cachedStaffMatches.map((m) => m.fullName),
  ]);

  const resolvedRequesterId = requesterIds[0] || '';

  const requesterName =
    firstNonEmptyString(
      rawRequesterNameCandidate,
      cachedStaff?.fullName,
      rawRequesterEmail,
      cachedStaff?.email
    ) || 'Firm Staff';
  const requesterEmail = firstNonEmptyString(rawRequesterEmail, cachedStaff?.email).toLowerCase();
  const requesterRole =
    firstNonEmptyString(
      raw?.requester_role,
      raw?.requesterRole,
      notesMeta?.requesterRole,
      expandedRequester?.role_title,
      expandedRequester?.role,
      cachedStaff?.roleTitle
    ) || 'Staff';

  const parsedLogs = parseLogsField(firstNonEmptyArray(raw?.logs, notesMeta?.logs) ?? raw?.logs ?? notesMeta?.logs);
  const latestDecisionLog = [...parsedLogs]
    .reverse()
    .find((entry) => entry?.action === 'Approved' || entry?.action === 'Declined');

  const rawApproverIds = collectDistinctStrings([
    ...extractPbRelationIds(raw?.approved_by),
    ...extractPbRelationIds(raw?.approver),
    ...extractPbRelationIds(raw?.approver_id),
    ...extractPbRelationIds(raw?.assigned_approver_id),
    ...extractPbRelationIds(raw?.assignedApproverId),
    ...extractPbRelationIds(raw?.assignedApproverIds),
    ...extractPbRelationIds(raw?.assigned_approver_employee_id),
    ...extractPbRelationIds(raw?.assignedApproverEmployeeId),
    notesMeta?.assignedApproverId,
    (notesMeta as any)?.assignedApproverEmployeeId,
    ...expandedApprovers.flatMap((rec) => [
      rec?.id,
      rec?.user_id,
      rec?.userId,
      rec?.employee_id,
      rec?.employeeId,
    ]),
  ]);
  const rawApproverEmails = collectDistinctStrings(
    [
      raw?.approver_email,
      raw?.assigned_approver_email,
      raw?.assignedApproverEmail,
      raw?.assignedApproverEmails,
      notesMeta?.assignedApproverEmail,
      ...expandedApprovers.map((rec) => rec?.email),
    ],
    true
  );
  const rawApproverEmail = rawApproverEmails[0] || '';
  const rawApproverNames = collectDistinctStrings([
    raw?.approver_name,
    raw?.assigned_approver_name,
    raw?.assignedApproverName,
    raw?.assignedApproverNames,
    notesMeta?.assignedApproverName,
    ...expandedApprovers.flatMap((rec) => [
      rec?.full_name,
      rec?.fullName,
      rec?.name,
      `${String(rec?.first_name || '').trim()} ${String(rec?.last_name || '').trim()}`.trim(),
    ]),
  ]);
  const rawApproverNameCandidate = rawApproverNames[0] || '';

  const approverIdLowerSet = new Set(rawApproverIds.map((v) => v.toLowerCase()));
  const approverEmailLowerSet = new Set(rawApproverEmails.map((v) => v.toLowerCase()));
  const cachedApproverMatches = unifiedDir.filter((m) => {
    const mIds = [m.userId, m.id, m.employeeId]
      .map((v) => String(v || '').trim().toLowerCase())
      .filter(Boolean);
    if (mIds.some((id) => approverIdLowerSet.has(id))) {
      return true;
    }
    const mEmail = String(m.email || '').trim().toLowerCase();
    if (mEmail && approverEmailLowerSet.has(mEmail)) {
      return true;
    }
    if (
      rawApproverNameCandidate &&
      rawApproverNameCandidate.toLowerCase() !== 'managing partner' &&
      (String(m.fullName || '').trim().toLowerCase() === rawApproverNameCandidate.toLowerCase() ||
        personNameMatchesStrict(m.fullName, rawApproverNameCandidate, rawApproverEmail))
    ) {
      return true;
    }
    return false;
  });
  const cachedApprover = cachedApproverMatches[0];

  const assignedApproverIds = collectDistinctStrings([
    ...rawApproverIds,
    ...cachedApproverMatches.flatMap((m) => [m.userId, m.id, m.employeeId]),
  ]);
  const assignedApproverId = assignedApproverIds[0] || '';
  const assignedApproverEmails = collectDistinctStrings(
    [...rawApproverEmails, ...cachedApproverMatches.map((m) => m.email)],
    true
  );
  const assignedApproverEmail = assignedApproverEmails[0] || '';
  const assignedApproverNames = collectDistinctStrings([
    ...rawApproverNames,
    ...cachedApproverMatches.map((m) => m.fullName),
  ]);
  const assignedApproverName =
    firstNonEmptyString(
      rawApproverNameCandidate,
      cachedApprover?.fullName,
      expandedApprover?.email,
      cachedApprover?.email,
      latestDecisionLog?.actorName
    ) || 'Managing Partner';
  const assignedApproverRole = firstNonEmptyString(
    raw?.approver_role,
    raw?.assigned_approver_role,
    raw?.assignedApproverRole,
    notesMeta?.assignedApproverRole,
    expandedApprover?.role_title,
    expandedApprover?.role,
    cachedApprover?.roleTitle,
    cachedApprover?.role,
    latestDecisionLog?.actorRole
  );

  const rawDateRequired = firstNonEmptyString(
    raw?.date_required,
    raw?.dateRequired,
    notesMeta?.dateRequired
  );
  const cleanDateRequired = rawDateRequired ? rawDateRequired.slice(0, 10) : '';

  const rawCreated = firstNonEmptyString(raw?.created, raw?.createdAt, raw?.created_at);
  const createdAt = rawCreated
    ? rawCreated.replace('T', ' ').slice(0, 16)
    : new Date().toISOString().replace('T', ' ').slice(0, 16);

  const refCode =
    firstNonEmptyString(
      raw?.requisition_no,
      raw?.requisitionNo,
      raw?.reference_code,
      raw?.referenceCode
    ) || (raw?.id ? `REQ-${String(raw.id).slice(-6).toUpperCase()}` : 'REQ-001');

  const declineReason = firstNonEmptyString(
    raw?.decline_reason,
    raw?.declineReason,
    notesMeta?.declineReason,
    status === 'Declined'
      ? firstNonEmptyString(
          raw?.approver_comment,
          raw?.decision_comment,
          raw?.approver_note,
          raw?.approverNote,
          raw?.reviewer_notes,
          raw?.reviewerNotes,
          raw?.remarks,
          raw?.reason,
          notesMeta?.approverNote,
          plainNotesText
        )
      : ''
  );
  const cancelReason = firstNonEmptyString(
    raw?.cancel_reason,
    raw?.cancelReason,
    notesMeta?.cancelReason,
    status === 'Canceled'
      ? firstNonEmptyString(
          raw?.approver_comment,
          raw?.decision_comment,
          raw?.reason,
          notesMeta?.approverNote,
          plainNotesText
        )
      : ''
  );
  const approverNote = firstNonEmptyString(
    raw?.approver_comment,
    raw?.decision_comment,
    raw?.approver_note,
    raw?.approverNote,
    raw?.reviewer_notes,
    raw?.reviewerNotes,
    raw?.review_note,
    raw?.remarks,
    raw?.comment,
    notesMeta?.approverNote,
    status === 'Approved' ? plainNotesText : '',
    declineReason,
    cancelReason
  );

  // Direct-to-Final-Approver flow: eliminate intermediate Level 2 approval gate.
  // Pending requisitions route directly from requester to the selected Final Approver.
  const resolvedStage: RequisitionStage = status;
  const resolvedLevel: 1 | 2 | 3 = status === 'Approved' ? 3 : 1;

  const partnerCopy = resolveFirmPartnerForRequisitionCopy(unifiedDir as any);
  const ccPartnerId =
    firstNonEmptyRelationId(
      raw?.cc_partner_id,
      raw?.ccPartnerId,
      notesMeta?.ccPartnerId,
      partnerCopy.id
    ) || undefined;
  const ccPartnerName =
    firstNonEmptyString(
      raw?.cc_partner_name,
      raw?.ccPartnerName,
      notesMeta?.ccPartnerName,
      partnerCopy.name
    ) || 'Charles K. Muhumuza';
  const ccPartnerEmail =
    firstNonEmptyString(
      raw?.cc_partner_email,
      raw?.ccPartnerEmail,
      notesMeta?.ccPartnerEmail,
      partnerCopy.email
    ) || 'charlesmuhumuza@mkadvocates.ug';
  const notifiedRecipients = firstNonEmptyArray<RequisitionNotifiedRecipient>(
    raw?.notified_recipients,
    raw?.notifiedRecipients,
    notesMeta?.notifiedRecipients
  );
  const approvalSteps = firstNonEmptyArray<RequisitionApproverStep>(
    raw?.approval_steps,
    raw?.approvalSteps,
    raw?.steps,
    notesMeta?.approvalSteps,
    notesMeta?.steps
  );

  return {
    id: String(raw?.id || `req-${Date.now()}`),
    referenceCode: refCode,
    requisitionNo: refCode,
    requesterId: resolvedRequesterId || undefined,
    ...(requesterIds.length > 0 ? { requesterIds } : {}),
    requesterEmail: requesterEmail || undefined,
    ...(requesterEmails.length > 0 ? { requesterEmails } : {}),
    requesterName,
    ...(requesterNames.length > 0 ? { requesterNames } : {}),
    requesterRole,
    branchId: branchMeta.id,
    branchName: branchMeta.name,
    branch: branchMeta.name,
    caseRef: raw?.case_ref || raw?.caseRef || undefined,
    activityName,
    activityInfo,
    feeNoteStatus: firstNonEmptyString(
      raw?.fee_note_status,
      raw?.feeNoteStatus,
      notesMeta?.feeNoteStatus
    ),
    budgetDetails: rawRows,
    dateRequired: cleanDateRequired,
    totalAmount,
    purpose,
    amount: totalAmount,
    currency: 'UGX',
    stage: resolvedStage,
    status,
    currentLevel: resolvedLevel,
    createdAt,
    updatedAt: raw?.updated || raw?.updatedAt || undefined,
    approverNote: approverNote || undefined,
    declineReason: declineReason || undefined,
    cancelReason: cancelReason || undefined,
    assignedApproverId: assignedApproverId || undefined,
    ...(assignedApproverIds.length > 0 ? { assignedApproverIds } : {}),
    assignedApproverName: assignedApproverName || undefined,
    ...(assignedApproverNames.length > 0 ? { assignedApproverNames } : {}),
    assignedApproverEmail: assignedApproverEmail || undefined,
    ...(assignedApproverEmails.length > 0 ? { assignedApproverEmails } : {}),
    assignedApproverRole: assignedApproverRole || undefined,
    ccPartnerId,
    ccPartnerName,
    ccPartnerEmail,
    notifiedRecipients,
    ...(approvalSteps ? { approvalSteps } : {}),
    logs: parsedLogs,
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
    const candidates = [item.requisitionNo, item.referenceCode];
    for (const code of candidates) {
      const match = String(code || '').match(/REQ-\d{4}-(\d+)/i);
      if (match) {
        const parsed = parseInt(match[1], 10);
        if (!isNaN(parsed) && parsed > maxNum) maxNum = parsed;
      }
    }
  });
  return `REQ-${year}-${String(maxNum + 1).padStart(3, '0')}`;
}

export function generateUniqueRequisitionNo(
  existing: CashRequisitionItem[],
  provided?: string | null
): string {
  const clean = String(provided || '').trim();
  if (clean) return clean;
  return generateNextReferenceCode(existing);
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
    window.dispatchEvent(new CustomEvent(CASH_REQUISITIONS_UPDATED_EVENT));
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

  const rows: RequisitionBudgetRow[] = input.budgetDetails.map((row, idx) => ({
    id: row.id || `row-${idx + 1}`,
    content: String(row.content || '').trim(),
    standardItems: String(row.standardItems || '').trim(),
    amount: parseUgxAmount(row.amount),
  }));

  const totalAmount = computeBudgetRowsTotal(rows);
  const branchMeta = resolveCanonicalBranchMeta(input.branchId, input.branchName || input.branch);
  const reqNo = generateUniqueRequisitionNo(existing, input.requisitionNo || input.referenceCode);
  const cleanActivityName = String(input.activityName || '').trim();
  const cleanPurpose = String(input.purpose || cleanActivityName).trim();

  const unifiedDir = readCachedUnifiedDirectory() || [];
  const partnerCopy = resolveFirmPartnerForRequisitionCopy(unifiedDir as any);

  return {
    id: `req-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    referenceCode: reqNo,
    requisitionNo: reqNo,
    requesterId: input.requesterId?.trim() || undefined,
    requesterEmail: input.requesterEmail?.trim().toLowerCase() || undefined,
    requesterName: input.requesterName,
    requesterRole: input.requesterRole,
    branchId: branchMeta.id,
    branchName: branchMeta.name,
    branch: branchMeta.name,
    caseRef: input.caseRef?.trim() || undefined,
    activityName: cleanActivityName,
    activityInfo: String(input.activityInfo || '').trim(),
    feeNoteStatus: input.feeNoteStatus,
    budgetDetails: rows,
    dateRequired: input.dateRequired.trim(),
    totalAmount,
    purpose: cleanPurpose,
    amount: totalAmount,
    currency: 'UGX',
    stage: 'Pending Approval',
    status: 'Pending Approval',
    currentLevel: 1,
    createdAt,
    updatedAt: now.toISOString(),
    assignedApproverId: input.assignedApproverId,
    assignedApproverName: input.assignedApproverName || 'Managing Partner',
    assignedApproverEmail: input.assignedApproverEmail?.trim().toLowerCase() || undefined,
    assignedApproverRole: input.assignedApproverRole,
    ccPartnerId: input.ccPartnerId || partnerCopy.id,
    ccPartnerName: input.ccPartnerName || partnerCopy.name,
    ccPartnerEmail: input.ccPartnerEmail || partnerCopy.email,
    notifiedRecipients: input.notifiedRecipients,
    logs: [],
  };
}

export function applyRequisitionDecision(
  req: CashRequisitionItem,
  action: ApprovalActionType,
  actorName: string,
  actorRole: string,
  reason: string,
  actorIdentity?: {
    id?: string | null;
    employeeId?: string | null;
    email?: string | null;
  }
): { updated: CashRequisitionItem; notification: RequisitionNotification } {
  const now = new Date();
  const timestamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(
    now.getMinutes()
  ).padStart(2, '0')}`;

  const currentStatus = resolveRequisitionItemStatus(req);
  const cleanReason = reason.trim();
  if (currentStatus === 'Approved') {
    throw new Error(
      'Approved requisitions cannot be withdrawn, edited, or deleted. Only pending requests can be withdrawn.'
    );
  }
  if (action === 'Canceled' && currentStatus !== 'Pending Approval') {
    throw new Error('Only pending requisitions can be withdrawn.');
  }
  const nextStatus: RequisitionStatus =
    action === 'Approved'
      ? 'Approved'
      : action === 'Canceled'
      ? 'Canceled'
      : action === 'Declined' || action === 'Denied'
      ? 'Declined'
      : currentStatus;

  const logLevel: 1 | 2 = req.currentLevel >= 2 ? 2 : 1;
  const newLog: ApprovalLogEntry = {
    id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    level: logLevel,
    action: nextStatus === 'Pending Approval' ? 'Reviewed' : nextStatus,
    actorName,
    actorRole,
    reason:
      cleanReason ||
      (nextStatus === 'Approved'
        ? 'Approved'
        : nextStatus === 'Canceled'
        ? 'Withdrawn by requester.'
        : ''),
    timestamp,
  };

  const updated: CashRequisitionItem = {
    ...req,
    stage: nextStatus,
    status: nextStatus,
    currentLevel: nextStatus === 'Approved' ? 3 : req.currentLevel === 2 ? 2 : 1,
    updatedAt: now.toISOString(),
    assignedApproverName:
      nextStatus === 'Approved' || nextStatus === 'Declined'
        ? actorName || req.assignedApproverName
        : req.assignedApproverName,
    assignedApproverRole:
      nextStatus === 'Approved' || nextStatus === 'Declined'
        ? actorRole || req.assignedApproverRole
        : req.assignedApproverRole,
    approverNote: cleanReason || req.approverNote,
    declineReason: nextStatus === 'Declined' ? cleanReason : req.declineReason,
    cancelReason:
      nextStatus === 'Canceled' ? cleanReason || 'Withdrawn by requester.' : req.cancelReason,
    logs: [...(req.logs || []), newLog],
  };

  const isApproverAction = nextStatus === 'Approved' || nextStatus === 'Declined';
  const cleanActorId = actorIdentity?.id ? String(actorIdentity.id).trim() : undefined;
  const cleanActorEmployeeId = actorIdentity?.employeeId
    ? String(actorIdentity.employeeId).trim()
    : undefined;
  const cleanActorEmail = actorIdentity?.email
    ? String(actorIdentity.email).trim().toLowerCase()
    : undefined;

  const strictRecipientUserIds = Array.from(
    new Set(
      [
        req.requesterId,
        req.assignedApproverId,
        ...(Array.isArray(req.assignedApproverIds) ? req.assignedApproverIds : []),
        isApproverAction ? cleanActorId : undefined,
      ]
        .map((v) => String(v || '').trim())
        .filter(Boolean)
    )
  );
  const strictRecipientEmployeeIds = Array.from(
    new Set(
      [isApproverAction ? cleanActorEmployeeId : undefined]
        .map((v) => String(v || '').trim())
        .filter(Boolean)
    )
  );
  const strictRecipientEmails = Array.from(
    new Set(
      [
        req.requesterEmail,
        req.assignedApproverEmail,
        ...(Array.isArray(req.assignedApproverEmails) ? req.assignedApproverEmails : []),
        isApproverAction ? cleanActorEmail : undefined,
      ]
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean)
    )
  );
  const strictRecipientNames = Array.from(
    new Set(
      [
        req.requesterName,
        req.assignedApproverName,
        ...(Array.isArray(req.assignedApproverNames) ? req.assignedApproverNames : []),
        isApproverAction ? actorName : undefined,
      ]
        .map((v) => String(v || '').trim())
        .filter((v) => {
          const lower = v.toLowerCase();
          return (
            Boolean(lower) &&
            !GENERIC_APPROVER_PLACEHOLDER_NAMES.has(lower) &&
            lower !== 'staff' &&
            lower !== 'staff member'
          );
        })
    )
  );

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
    eventType: 'decision',
    dedupeKey: `req_dec::${req.id}::${nextStatus}`,
    recipientUserIds: strictRecipientUserIds,
    recipientEmployeeIds: strictRecipientEmployeeIds,
    recipientEmails: strictRecipientEmails,
    recipientNames: strictRecipientNames,
    requesterId: req.requesterId,
    requesterEmail: req.requesterEmail,
    requesterName: req.requesterName,
    actorId: cleanActorId,
    actorEmail: cleanActorEmail,
    assignedApproverId: updated.assignedApproverId || (isApproverAction ? cleanActorId : undefined),
    assignedApproverEmail:
      updated.assignedApproverEmail || (isApproverAction ? cleanActorEmail : undefined),
    assignedApproverName: updated.assignedApproverName,
  };

  return { updated, notification };
}

// =============================================================================
// PocketBase `requisitions` Collection Integration (https://pb.mkadvocates.ug)
// =============================================================================

const PB_PENDING_STATUS_CANDIDATES = [
  'Pending',
  'pending',
  'Pending Review',
  'pending_approval',
  'Submitted',
  'Open',
  'Draft',
  'New',
  'Pending Level 1',
  'In Review',
  'Pending Approval',
] as const;

const PB_DECISION_STATUS_CANDIDATES: Record<
  'Approved' | 'Declined' | 'Canceled',
  readonly string[]
> = {
  Approved: ['Approved', 'approved'],
  Declined: ['Declined', 'declined', 'Denied', 'denied', 'Rejected', 'rejected'],
  Canceled: ['Canceled', 'Cancelled', 'canceled', 'cancelled', 'Withdrawn', 'withdrawn'],
};

let resolvedPbPendingStatus: string | null = null;
const resolvedPbDecisionStatus: Partial<Record<'Approved' | 'Declined' | 'Canceled', string>> = {};

function rememberPbStatusFromRecord(raw: any): void {
  const rawStatus = String(raw?.status || '').trim();
  if (!rawStatus) return;
  const normalized = normalizeRequisitionStatus(rawStatus);
  if (normalized === 'Pending Approval' && !resolvedPbPendingStatus) {
    resolvedPbPendingStatus = rawStatus;
  } else if (
    (normalized === 'Approved' || normalized === 'Declined' || normalized === 'Canceled') &&
    !resolvedPbDecisionStatus[normalized]
  ) {
    resolvedPbDecisionStatus[normalized] = rawStatus;
  }
}

function extractPbErrorFields(err: any): Record<string, any> {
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

const OPTIONAL_STRIPPABLE_CREATE_FIELDS = [
  'requested_by_id',
  'requested_by_name',
  'approved_by',
  'category',
  'notes',
  'approver',
  'requester',
  'requester_id',
  'branch_id',
  'branch',
  'branch_name',
  'currency',
  'fee_note_status',
  'approver_name',
  'approver_email',
  'approver_role',
  'requester_name',
  'requester_email',
  'requester_role',
  'activity_name',
  'activity_info',
  'total_amount',
  'reference_code',
] as const;

const OPTIONAL_STRIPPABLE_DECISION_FIELDS = [
  'approved_by',
  'notes',
  'approver',
  'decided_by',
  'approver_comment',
  'decision_comment',
  'decided_at',
  'logs',
  'decline_reason',
  'cancel_reason',
  'approver_name',
  'approver_role',
] as const;

export function mergeRequisitionListsWithLocalCache(
  remoteItems: CashRequisitionItem[],
  localItems: CashRequisitionItem[]
): CashRequisitionItem[] {
  if (!Array.isArray(localItems) || localItems.length === 0) return remoteItems;
  const byId = new Map<string, CashRequisitionItem>();
  const byRef = new Map<string, CashRequisitionItem>();
  for (const local of localItems) {
    if (local?.id) byId.set(String(local.id).trim(), local);
    const ref = String(local?.requisitionNo || local?.referenceCode || '').trim().toUpperCase();
    if (ref) byRef.set(ref, local);
  }

  return remoteItems.map((remote) => {
    const ref = String(remote.requisitionNo || remote.referenceCode || '').trim().toUpperCase();
    const local = byId.get(String(remote.id).trim()) || (ref ? byRef.get(ref) : undefined);
    if (!local) return remote;

    const remoteHasGenericBudget =
      remote.budgetDetails.length === 1 &&
      !remote.budgetDetails[0].standardItems &&
      local.budgetDetails.length > 0 &&
      (local.budgetDetails.length > 1 || Boolean(local.budgetDetails[0]?.standardItems));

    const remoteStatus = resolveRequisitionItemStatus(remote);
    const localStatus = resolveRequisitionItemStatus(local);
    const remoteTs = Date.parse(String(remote.updatedAt || remote.createdAt || '')) || 0;
    const localTs = Date.parse(String(local.updatedAt || local.createdAt || '')) || 0;
    const preserveLocalTerminalDecision =
      remoteStatus === 'Pending Approval' &&
      localStatus !== 'Pending Approval' &&
      (localTs >= remoteTs || remoteTs === 0);

    return {
      ...remote,
      status: preserveLocalTerminalDecision ? localStatus : remote.status,
      stage: preserveLocalTerminalDecision ? localStatus : remote.stage,
      currentLevel: preserveLocalTerminalDecision ? local.currentLevel : remote.currentLevel,
      branchId: remote.branchId || local.branchId,
      branchName: remote.branchName || local.branchName,
      branch: remote.branch || local.branch,
      requesterId: remote.requesterId || local.requesterId,
      requesterIds: collectDistinctStrings([
        ...(remote.requesterIds || []),
        remote.requesterId,
        ...(local.requesterIds || []),
        local.requesterId,
      ]),
      requesterEmail: remote.requesterEmail || local.requesterEmail,
      requesterEmails: collectDistinctStrings(
        [
          ...(remote.requesterEmails || []),
          remote.requesterEmail,
          ...(local.requesterEmails || []),
          local.requesterEmail,
        ],
        true
      ),
      requesterName:
        remote.requesterName && remote.requesterName !== 'Firm Staff'
          ? remote.requesterName
          : local.requesterName || remote.requesterName,
      requesterNames: collectDistinctStrings([
        ...(remote.requesterNames || []),
        remote.requesterName,
        ...(local.requesterNames || []),
        local.requesterName,
      ]),
      requesterRole:
        remote.requesterRole && remote.requesterRole !== 'Staff'
          ? remote.requesterRole
          : local.requesterRole || remote.requesterRole,
      activityName: remote.activityName || local.activityName,
      activityInfo: remote.activityInfo || local.activityInfo,
      feeNoteStatus: remote.feeNoteStatus || local.feeNoteStatus,
      dateRequired: remote.dateRequired || local.dateRequired,
      budgetDetails: remoteHasGenericBudget ? local.budgetDetails : remote.budgetDetails,
      assignedApproverId: remote.assignedApproverId || local.assignedApproverId,
      assignedApproverIds: collectDistinctStrings([
        ...(remote.assignedApproverIds || []),
        remote.assignedApproverId,
        ...(local.assignedApproverIds || []),
        local.assignedApproverId,
      ]),
      assignedApproverName:
        remote.assignedApproverName && remote.assignedApproverName !== 'Managing Partner'
          ? remote.assignedApproverName
          : local.assignedApproverName || remote.assignedApproverName,
      assignedApproverNames: collectDistinctStrings([
        ...(remote.assignedApproverNames || []),
        remote.assignedApproverName,
        ...(local.assignedApproverNames || []),
        local.assignedApproverName,
      ]),
      assignedApproverEmail: remote.assignedApproverEmail || local.assignedApproverEmail,
      assignedApproverEmails: collectDistinctStrings(
        [
          ...(remote.assignedApproverEmails || []),
          remote.assignedApproverEmail,
          ...(local.assignedApproverEmails || []),
          local.assignedApproverEmail,
        ],
        true
      ),
      assignedApproverRole: remote.assignedApproverRole || local.assignedApproverRole,
      ccPartnerId: remote.ccPartnerId || local.ccPartnerId,
      ccPartnerName: remote.ccPartnerName || local.ccPartnerName,
      ccPartnerEmail: remote.ccPartnerEmail || local.ccPartnerEmail,
      notifiedRecipients:
        remote.notifiedRecipients && remote.notifiedRecipients.length > 0
          ? remote.notifiedRecipients
          : local.notifiedRecipients,
      approvalSteps:
        remote.approvalSteps && remote.approvalSteps.length > 0
          ? remote.approvalSteps
          : local.approvalSteps,
      approverNote: preserveLocalTerminalDecision
        ? local.approverNote || remote.approverNote
        : remote.approverNote || local.approverNote,
      declineReason: preserveLocalTerminalDecision
        ? local.declineReason || remote.declineReason
        : remote.declineReason || local.declineReason,
      cancelReason: preserveLocalTerminalDecision
        ? local.cancelReason || remote.cancelReason
        : remote.cancelReason || local.cancelReason,
      logs:
        preserveLocalTerminalDecision && local.logs.length > 0
          ? local.logs
          : remote.logs.length > 0
          ? remote.logs
          : local.logs,
    };
  });
}

const pbRequisitionsUnsupportedFilterFields = new Set<string>();
let pbRequisitionsWorkingUnfilteredIdx = 0;
let lastPbRequisitionsSyncSignature = '';
let inFlightRequisitionsFetch: {
  key: string;
  promise: Promise<CashRequisitionItem[] | null>;
  listeners: Set<(items: CashRequisitionItem[]) => void>;
} | null = null;

function buildPbMirrorSignature(items: any[]): string {
  return items
    .map((item) => {
      const id = String(item?.id || '').trim();
      const status = String(item?.status || item?.stage || '').trim();
      const updated = String(item?.updated || item?.updatedAt || '').trim();
      return `${id}:${status}:${updated}`;
    })
    .sort()
    .join('|');
}

function fireBackgroundPbRequisitionsSync(items: any[], force: boolean = false): void {
  if (
    typeof fetch !== 'function' ||
    typeof window === 'undefined' ||
    !pb.authStore.token ||
    !Array.isArray(items) ||
    items.length === 0
  ) {
    return;
  }
  const signature = buildPbMirrorSignature(items);
  if (!force && signature && signature === lastPbRequisitionsSyncSignature) {
    return;
  }
  if (signature) {
    lastPbRequisitionsSyncSignature = signature;
  }
  const token = pb.authStore.token;
  void fetch('/api/requisitions/pb/sync', {
    method: 'POST',
    keepalive: true,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ items }),
  }).catch(() => {
    if (lastPbRequisitionsSyncSignature === signature) {
      lastPbRequisitionsSyncSignature = '';
    }
  });
}

async function tryPbRequisitionsQuery(params: {
  sort?: string;
  expand?: string;
  filter?: string;
}): Promise<{ ok: boolean; items: any[]; missingCollection?: boolean; status?: number }> {
  const collected: any[] = [];
  let page = 1;
  while (page <= 10) {
    try {
      const queryParams: Record<string, any> = { requestKey: null };
      if (params.sort) queryParams.sort = params.sort;
      if (params.expand) queryParams.expand = params.expand;
      if (params.filter) queryParams.filter = params.filter;

      const res = await pb.collection('requisitions').getList(page, 200, queryParams);
      const items = Array.isArray(res?.items) ? res.items : [];
      collected.push(...items);
      if (page >= (res?.totalPages || 1) || items.length < 200) {
        return { ok: true, items: collected };
      }
      page += 1;
    } catch (err: any) {
      const status = Number(err?.status ?? err?.response?.code ?? 0);
      const msg = String(err?.message || err?.response?.message || '').toLowerCase();
      if (status === 404 || msg.includes('missing collection context')) {
        return { ok: false, items: [], missingCollection: true, status };
      }
      return { ok: false, items: collected, status };
    }
  }
  return { ok: true, items: collected };
}

export async function fetchRequisitionsFromPocketBase(options?: {
  requesterId?: string;
  requesterIds?: Array<string | null | undefined>;
  requesterEmail?: string;
  requesterName?: string;
  onPreliminary?: (items: CashRequisitionItem[]) => void;
}): Promise<CashRequisitionItem[] | null> {
  if (!isPocketBaseConfigured || !pb.authStore.token) return null;

  const authRecord = pb.authStore.record as Record<string, any> | null;
  const authToken = String(pb.authStore.token || '');
  const fetchKey = `${authToken.slice(-16)}|${String(options?.requesterId || authRecord?.id || '')}|${String(
    options?.requesterEmail || authRecord?.email || ''
  ).toLowerCase()}`;

  if (inFlightRequisitionsFetch && inFlightRequisitionsFetch.key === fetchKey) {
    if (options?.onPreliminary) {
      inFlightRequisitionsFetch.listeners.add(options.onPreliminary);
    }
    return inFlightRequisitionsFetch.promise;
  }

  const listeners = new Set<(items: CashRequisitionItem[]) => void>();
  if (options?.onPreliminary) {
    listeners.add(options.onPreliminary);
  }

  const runFetch = async (): Promise<CashRequisitionItem[] | null> => {
    try {
      const rawCandidateIds = [
        options?.requesterId,
        ...(Array.isArray(options?.requesterIds) ? options.requesterIds : []),
        authRecord?.id,
        authRecord?.employee_id,
        authRecord?.employeeId,
      ]
        .map((id) => String(id || '').trim())
        .filter(Boolean);
      const seedIdsLower = new Set(rawCandidateIds.map((id) => id.toLowerCase()));
      const rawAuthEmail = String(options?.requesterEmail || authRecord?.email || '')
        .trim()
        .toLowerCase();
      const rawAuthName = String(
        options?.requesterName || authRecord?.name || authRecord?.full_name || ''
      ).trim();

      const unifiedDir = readCachedUnifiedDirectory() || [];
      const matchedDirRecords = unifiedDir.filter((m) => {
        const mIds = [m.userId, m.id, m.employeeId]
          .map((v) => String(v || '').trim().toLowerCase())
          .filter(Boolean);
        if (mIds.some((id) => seedIdsLower.has(id))) return true;
        const mEmail = String(m.email || '').trim().toLowerCase();
        if (rawAuthEmail && mEmail && mEmail === rawAuthEmail) return true;
        if (
          rawAuthName &&
          m.fullName &&
          personNameMatchesStrict(m.fullName, rawAuthName, rawAuthEmail)
        ) {
          return true;
        }
        return false;
      });
      const matchedDirRecord = matchedDirRecords[0];

      const allRawCandidateIds = Array.from(
        new Set(
          [
            ...rawCandidateIds,
            ...matchedDirRecords.flatMap((m) => [m.userId, m.id, m.employeeId]),
          ]
            .map((id) => String(id || '').trim())
            .filter(Boolean)
        )
      );
      const candidateIds = allRawCandidateIds.filter((id) => isValidPocketBaseId(id));
      const allCandidateEmails = collectDistinctStrings(
        [rawAuthEmail, ...matchedDirRecords.map((m) => m.email)],
        true
      );
      const allCandidateNames = collectDistinctStrings([
        rawAuthName,
        ...matchedDirRecords.map((m) => m.fullName),
      ]);
      const authEmail = allCandidateEmails[0] || '';
      const authName = allCandidateNames[0] || '';

      const byId = new Map<string, any>();
      const directPbById = new Map<string, any>();
      let anyQuerySucceeded = false;
      let pbCollectionMissing = false;
      let lastPreliminarySignature = '';

      const mergeRawRecord = (item: any, fromDirectPb: boolean) => {
        const id = String(item?.id || '').trim();
        if (!id) return;
        if (fromDirectPb) {
          directPbById.set(id, item);
        }
        const existing = byId.get(id);
        if (!existing) {
          byId.set(id, item);
          return;
        }
        const existingStatus = resolveRequisitionItemStatus(existing);
        const incomingStatus = resolveRequisitionItemStatus(item);
        const existingTs = Date.parse(String(existing?.updated || existing?.updatedAt || '')) || 0;
        const incomingTs = Date.parse(String(item?.updated || item?.updatedAt || '')) || 0;
        if (
          (incomingStatus !== 'Pending Approval' && existingStatus === 'Pending Approval') ||
          incomingTs > existingTs
        ) {
          byId.set(id, item);
        }
      };

      const emitPreliminaryIfReady = () => {
        if (listeners.size === 0 || byId.size === 0) return;
        const rawRecords = Array.from(byId.values());
        const sig = buildPbMirrorSignature(rawRecords);
        if (sig && sig === lastPreliminarySignature) return;
        lastPreliminarySignature = sig;
        rawRecords.forEach(rememberPbStatusFromRecord);
        const normalized = rawRecords.map(normalizeRequisitionItem);
        const merged = mergeRequisitionListsWithLocalCache(normalized, loadLocalRequisitions());
        listeners.forEach((cb) => {
          try {
            cb(merged);
          } catch {
            // ignore listener error
          }
        });
      };

      // Launch server relay GET /api/requisitions/pb immediately in parallel with direct PB queries
      const relayPromise =
        typeof fetch === 'function' && typeof window !== 'undefined'
          ? fetch('/api/requisitions/pb', {
              method: 'GET',
              cache: 'no-store',
              headers: {
                Authorization: `Bearer ${authToken}`,
                'Cache-Control': 'no-cache',
              },
            })
              .then(async (relayRes) => {
                if (!relayRes.ok) return;
                const relayJson = await relayRes.json().catch(() => null);
                const relayItems = Array.isArray(relayJson?.items) ? relayJson.items : [];
                if (relayItems.length > 0) {
                  anyQuerySucceeded = true;
                  relayItems.forEach((item: any) => mergeRawRecord(item, false));
                  emitPreliminaryIfReady();
                } else if (relayJson?.success === true && !anyQuerySucceeded) {
                  anyQuerySucceeded = true;
                }
              })
              .catch(() => {
                // Non-blocking fallback; direct PocketBase results still apply
              })
          : Promise.resolve();

      const unfilteredAttempts: Array<{ sort?: string; expand?: string }> = [
        { sort: '-created', expand: 'requested_by_id,approved_by' },
        { sort: '-created' },
        {},
      ];
      const orderedUnfilteredIndices = [
        pbRequisitionsWorkingUnfilteredIdx,
        ...unfilteredAttempts
          .map((_, idx) => idx)
          .filter((idx) => idx !== pbRequisitionsWorkingUnfilteredIdx),
      ];

      const unfilteredPromise = (async () => {
        for (const idx of orderedUnfilteredIndices) {
          const res = await tryPbRequisitionsQuery(unfilteredAttempts[idx]);
          if (res.missingCollection) {
            pbCollectionMissing = true;
            break;
          }
          if (res.ok) {
            pbRequisitionsWorkingUnfilteredIdx = idx;
            anyQuerySucceeded = true;
            res.items.forEach((item) => mergeRawRecord(item, true));
            if (res.items.length > 0) {
              emitPreliminaryIfReady();
            }
            break;
          }
        }
      })();

      // Build parallel approver/requester scoped PB queries, skipping fields known unsupported (400)
      const scopedPromise = (async () => {
        if (allRawCandidateIds.length === 0 && !authEmail && !authName) return;
        const scopedTasks: Array<{ fieldKey?: string; params: { sort?: string; expand?: string; filter: string } }> = [];

        if (candidateIds.length > 0) {
          const approvedCombined = candidateIds
            .flatMap((id) => {
              const safe = id.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
              return [`approved_by="${safe}"`, `approved_by~"${safe}"`, `requested_by_id="${safe}"`];
            })
            .join(' || ');
          if (!pbRequisitionsUnsupportedFilterFields.has('approved_by_combined')) {
            scopedTasks.push({
              fieldKey: 'approved_by_combined',
              params: { expand: 'requested_by_id,approved_by', filter: approvedCombined },
            });
          } else {
            const approvedOrExpr = candidateIds
              .map((id) => `approved_by="${id.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
              .join(' || ');
            scopedTasks.push({ params: { filter: approvedOrExpr } });
          }

          if (!pbRequisitionsUnsupportedFilterFields.has('approver')) {
            const approverOrExpr = candidateIds
              .map((id) => `approver="${id.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
              .join(' || ');
            scopedTasks.push({ fieldKey: 'approver', params: { filter: approverOrExpr } });
          }

          if (!pbRequisitionsUnsupportedFilterFields.has('approver_id')) {
            const approverIdOrExpr = candidateIds
              .map((id) => `approver_id="${id.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
              .join(' || ');
            scopedTasks.push({ fieldKey: 'approver_id', params: { filter: approverIdOrExpr } });
          }

          if (!pbRequisitionsUnsupportedFilterFields.has('assigned_approver_id')) {
            const assignedApproverIdOrExpr = candidateIds
              .map((id) => `assigned_approver_id="${id.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
              .join(' || ');
            scopedTasks.push({
              fieldKey: 'assigned_approver_id',
              params: { filter: assignedApproverIdOrExpr },
            });
          }

          if (!pbRequisitionsUnsupportedFilterFields.has('assigned_approver_employee_id')) {
            const assignedEmpIdOrExpr = candidateIds
              .map((id) => `assigned_approver_employee_id="${id.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
              .join(' || ');
            scopedTasks.push({
              fieldKey: 'assigned_approver_employee_id',
              params: { filter: assignedEmpIdOrExpr },
            });
          }

          if (!pbRequisitionsUnsupportedFilterFields.has('cc_partner_id')) {
            const ccPartnerIdOrExpr = candidateIds
              .map((id) => `cc_partner_id="${id.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
              .join(' || ');
            scopedTasks.push({ fieldKey: 'cc_partner_id', params: { filter: ccPartnerIdOrExpr } });
          }
        }

        // Combine all notes~ checks (IDs, names, emails) into one single PocketBase filter round-trip
        const notesClauses: string[] = [];
        allRawCandidateIds.forEach((id) => {
          notesClauses.push(`notes~"${id.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
        });
        const usableNames = allCandidateNames.filter(
          (n) =>
            n &&
            !['firm staff', 'staff member', 'staff', 'user', 'authorised staff'].includes(
              n.toLowerCase()
            )
        );
        if (usableNames.length > 0) {
          usableNames.forEach((n) => {
            notesClauses.push(`notes~"${n.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
          });
          if (!pbRequisitionsUnsupportedFilterFields.has('approver_name')) {
            scopedTasks.push({
              fieldKey: 'approver_name',
              params: {
                filter: usableNames
                  .map((n) => `approver_name~"${n.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
                  .join(' || '),
              },
            });
          }
          if (!pbRequisitionsUnsupportedFilterFields.has('assigned_approver_name')) {
            scopedTasks.push({
              fieldKey: 'assigned_approver_name',
              params: {
                filter: usableNames
                  .map((n) => `assigned_approver_name~"${n.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
                  .join(' || '),
              },
            });
          }
        }
        if (allCandidateEmails.length > 0) {
          allCandidateEmails.forEach((em) => {
            notesClauses.push(`notes~"${em.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
          });
          if (!pbRequisitionsUnsupportedFilterFields.has('approver_email')) {
            scopedTasks.push({
              fieldKey: 'approver_email',
              params: {
                filter: allCandidateEmails
                  .map((em) => `approver_email~"${em.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
                  .join(' || '),
              },
            });
          }
          if (!pbRequisitionsUnsupportedFilterFields.has('assigned_approver_email')) {
            scopedTasks.push({
              fieldKey: 'assigned_approver_email',
              params: {
                filter: allCandidateEmails
                  .map((em) => `assigned_approver_email~"${em.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
                  .join(' || '),
              },
            });
          }
          if (!pbRequisitionsUnsupportedFilterFields.has('cc_partner_email')) {
            scopedTasks.push({
              fieldKey: 'cc_partner_email',
              params: {
                filter: allCandidateEmails
                  .map((em) => `cc_partner_email~"${em.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
                  .join(' || '),
              },
            });
          }
        }
        if (notesClauses.length > 0 && !pbRequisitionsUnsupportedFilterFields.has('notes')) {
          scopedTasks.push({
            fieldKey: 'notes',
            params: { filter: notesClauses.join(' || ') },
          });
        }

        const results = await Promise.all(
          scopedTasks.map(async (task) => {
            const res = await tryPbRequisitionsQuery(task.params);
            return { task, res };
          })
        );

        let needPlainApprovedFallback = false;
        for (const { task, res } of results) {
          if (res.missingCollection) {
            pbCollectionMissing = true;
            continue;
          }
          if (res.ok) {
            anyQuerySucceeded = true;
            res.items.forEach((item) => mergeRawRecord(item, true));
          } else if (res.status === 400 && task.fieldKey) {
            pbRequisitionsUnsupportedFilterFields.add(task.fieldKey);
            if (task.fieldKey === 'approved_by_combined') {
              needPlainApprovedFallback = true;
            }
          }
        }

        if (needPlainApprovedFallback && !pbCollectionMissing && candidateIds.length > 0) {
          const fallbackFilters = [
            candidateIds.map((id) => `approved_by="${id.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(' || '),
            candidateIds.map((id) => `approved_by~"${id.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(' || '),
            candidateIds.map((id) => `requested_by_id="${id.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(' || '),
          ];
          const fbResults = await Promise.all(
            fallbackFilters.map((filter) => tryPbRequisitionsQuery({ filter }))
          );
          fbResults.forEach((res) => {
            if (res.ok) {
              anyQuerySucceeded = true;
              res.items.forEach((item) => mergeRawRecord(item, true));
            }
          });
        }
      })();

      await Promise.all([relayPromise, unfilteredPromise, scopedPromise]);

      // Legacy fallback only if real schema scoped queries and relay still found nothing
      if (!pbCollectionMissing && byId.size === 0) {
        const legacyTasks: Array<{ fieldKey: string; filter: string }> = [];
        if (candidateIds.length > 0) {
          if (!pbRequisitionsUnsupportedFilterFields.has('requester')) {
            legacyTasks.push({
              fieldKey: 'requester',
              filter: candidateIds
                .map((id) => `requester="${id.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
                .join(' || '),
            });
          }
          if (!pbRequisitionsUnsupportedFilterFields.has('requester_id')) {
            legacyTasks.push({
              fieldKey: 'requester_id',
              filter: candidateIds
                .map((id) => `requester_id="${id.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
                .join(' || '),
            });
          }
        }
        if (authEmail && !pbRequisitionsUnsupportedFilterFields.has('requester_email')) {
          const safeEmail = authEmail.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
          legacyTasks.push({
            fieldKey: 'requester_email',
            filter: `requester_email="${safeEmail}"`,
          });
        }
        if (
          authName &&
          !['firm staff', 'staff member', 'staff', 'user', 'authorised staff'].includes(
            authName.toLowerCase()
          ) &&
          !pbRequisitionsUnsupportedFilterFields.has('requested_by_name')
        ) {
          const safeName = authName.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
          legacyTasks.push({
            fieldKey: 'requested_by_name',
            filter: `requested_by_name~"${safeName}"`,
          });
        }
        if (legacyTasks.length > 0) {
          const legacyResults = await Promise.all(
            legacyTasks.map(async (task) => ({
              task,
              res: await tryPbRequisitionsQuery({ filter: task.filter }),
            }))
          );
          for (const { task, res } of legacyResults) {
            if (res.missingCollection) {
              pbCollectionMissing = true;
              continue;
            }
            if (res.ok) {
              anyQuerySucceeded = true;
              res.items.forEach((item) => mergeRawRecord(item, true));
            } else if (res.status === 400) {
              pbRequisitionsUnsupportedFilterFields.add(task.fieldKey);
            }
          }
        }
      }

      // Non-blocking background mirror to server relay so other approvers/Super Admin stay synced
      // without delaying initial or refresh UI rendering.
      if (directPbById.size > 0) {
        fireBackgroundPbRequisitionsSync(Array.from(directPbById.values()));
      }

      if (!anyQuerySucceeded) {
        return null;
      }

      const rawRecords = Array.from(byId.values());
      rawRecords.forEach(rememberPbStatusFromRecord);
      const normalized = rawRecords.map(normalizeRequisitionItem);
      return mergeRequisitionListsWithLocalCache(normalized, loadLocalRequisitions());
    } catch {
      return null;
    }
  };

  const promise = runFetch().finally(() => {
    if (inFlightRequisitionsFetch && inFlightRequisitionsFetch.promise === promise) {
      inFlightRequisitionsFetch = null;
    }
  });
  inFlightRequisitionsFetch = { key: fetchKey, promise, listeners };
  return promise;
}

export async function createRequisitionInPocketBase(
  input: CreateCashRequisitionInput,
  existing: CashRequisitionItem[] = []
): Promise<{ ok: boolean; requisition?: CashRequisitionItem; error?: string }> {
  const rows = (input.budgetDetails || []).map((row, idx) => ({
    id: row.id || `row-${idx + 1}`,
    content: String(row.content || '').trim(),
    standard_items: String(row.standardItems || '').trim(),
    standardItems: String(row.standardItems || '').trim(),
    amount: parseUgxAmount(row.amount),
  }));

  const clientTotal = computeBudgetRowsTotal(rows);
  const resolvedAmount = clientTotal > 0 ? clientTotal : parseUgxAmount(input.amount);
  const cleanActivityName = String(input.activityName || '').trim();
  const cleanActivityInfo = String(input.activityInfo || '').trim();
  const cleanPurpose = String(input.purpose || cleanActivityName || cleanActivityInfo).trim();
  const cleanDateRequired = String(input.dateRequired || '').trim();

  if (!cleanPurpose) {
    return {
      ok: false,
      error: 'Activity name / purpose is required.',
    };
  }
  if (!Number.isFinite(resolvedAmount) || resolvedAmount <= 0) {
    return {
      ok: false,
      error: 'Total Amount in UGX must be greater than zero.',
    };
  }

  const authRecord = pb.authStore.record as Record<string, any> | null;
  const effUser = getEffectiveUser();

  const requesterPbId = isValidPocketBaseId(authRecord?.id)
    ? String(authRecord!.id)
    : isValidPocketBaseId(input.requesterId)
    ? String(input.requesterId)
    : isValidPocketBaseId(effUser?.id)
    ? String(effUser.id)
    : undefined;

  const branchMeta = resolveCanonicalBranchMeta(
    input.branchId || authRecord?.branch_id || effUser?.branchId,
    input.branchName || input.branch || authRecord?.branch_name || effUser?.branchName
  );

  const initialRequisitionNo = generateUniqueRequisitionNo(
    existing,
    input.requisitionNo || input.referenceCode
  );

  const orderedStatusCandidates = resolvedPbPendingStatus
    ? [
        resolvedPbPendingStatus,
        ...PB_PENDING_STATUS_CANDIDATES.filter((c) => c !== resolvedPbPendingStatus),
      ]
    : [...PB_PENDING_STATUS_CANDIDATES];

  let statusIndex = 0;
  let reqNoCollisionCount = 0;
  let useExpand = true;

  const resolvedRequesterName =
    String(
      input.requesterName ||
        authRecord?.name ||
        authRecord?.full_name ||
        effUser?.name ||
        'Firm Staff'
    ).trim() || 'Firm Staff';
  const resolvedRequesterEmail = String(
    input.requesterEmail || authRecord?.email || effUser?.email || ''
  )
    .trim()
    .toLowerCase();
  const resolvedRequesterRole =
    String(input.requesterRole || authRecord?.role_title || effUser?.roleTitle || 'Staff').trim() ||
    'Staff';

  const categorySummary = Array.from(
    new Set(rows.map((r) => r.standardItems).filter(Boolean))
  ).join(', ') || 'General';

  const unifiedDirForPartner = readCachedUnifiedDirectory() || [];
  const partnerCopy = resolveFirmPartnerForRequisitionCopy(unifiedDirForPartner as any);
  const resolvedCcPartnerId = input.ccPartnerId || partnerCopy.id;
  const resolvedCcPartnerName = input.ccPartnerName || partnerCopy.name;
  const resolvedCcPartnerEmail = input.ccPartnerEmail || partnerCopy.email;

  const rawApproverId = String(input.assignedApproverId || '').trim();
  const rawApproverEmail = String(input.assignedApproverEmail || '').trim().toLowerCase();
  const rawApproverName = String(input.assignedApproverName || '').trim();
  const matchedApproverDir = unifiedDirForPartner.find((m) => {
    if (
      rawApproverId &&
      (String(m.userId || '').trim() === rawApproverId ||
        String(m.id || '').trim() === rawApproverId ||
        String(m.employeeId || '').trim() === rawApproverId)
    ) {
      return true;
    }
    if (rawApproverEmail && String(m.email || '').trim().toLowerCase() === rawApproverEmail) {
      return true;
    }
    if (
      rawApproverName &&
      rawApproverName.toLowerCase() !== 'managing partner' &&
      String(m.fullName || '').trim().toLowerCase() === rawApproverName.toLowerCase()
    ) {
      return true;
    }
    return false;
  });
  // Prefer the PocketBase `users` collection ID (`userId`) first so `approved_by` relation never fails with an `employees` ID
  const resolvedApproverPbId = isValidPocketBaseId(matchedApproverDir?.userId)
    ? String(matchedApproverDir!.userId)
    : isValidPocketBaseId(rawApproverId)
    ? rawApproverId
    : isValidPocketBaseId(matchedApproverDir?.id)
    ? String(matchedApproverDir!.id)
    : undefined;
  const resolvedApproverEmail =
    rawApproverEmail || String(matchedApproverDir?.email || '').trim().toLowerCase() || undefined;

  const serializedNotes = serializeRequisitionNotesMeta({
    activityName: cleanActivityName || cleanPurpose,
    activityInfo: cleanActivityInfo,
    feeNoteStatus: input.feeNoteStatus,
    dateRequired: cleanDateRequired,
    budgetDetails: rows.map((r) => ({
      id: r.id,
      content: r.content,
      standardItems: r.standardItems,
      amount: r.amount,
    })),
    requesterId: requesterPbId || input.requesterId,
    requesterEmail: resolvedRequesterEmail,
    requesterName: resolvedRequesterName,
    requesterRole: resolvedRequesterRole,
    assignedApproverId: resolvedApproverPbId || input.assignedApproverId,
    assignedApproverName: input.assignedApproverName,
    assignedApproverEmail: resolvedApproverEmail,
    assignedApproverRole: input.assignedApproverRole,
    ccPartnerId: resolvedCcPartnerId,
    ccPartnerName: resolvedCcPartnerName,
    ccPartnerEmail: resolvedCcPartnerEmail,
    notifiedRecipients: input.notifiedRecipients,
    currentLevel: 1,
    stage: 'Pending Approval',
  });

  const workingPayload: Record<string, any> = {
    requisition_no: initialRequisitionNo,
    reference_code: initialRequisitionNo,
    purpose: cleanPurpose,
    activity_name: cleanActivityName || cleanPurpose,
    activity_info: cleanActivityInfo,
    fee_note_status: input.feeNoteStatus,
    date_required: cleanDateRequired,
    budget_details: rows,
    amount: resolvedAmount,
    total_amount: resolvedAmount,
    currency: 'UGX',
    status: orderedStatusCandidates[0],
    branch_id: branchMeta.id,
    branch_name: branchMeta.name,
    branch: branchMeta.name,
    category: categorySummary,
    notes: serializedNotes,
    requested_by_name: resolvedRequesterName,
    requester_name: resolvedRequesterName,
    requester_email: resolvedRequesterEmail,
    requester_role: resolvedRequesterRole,
  };

  if (requesterPbId) {
    workingPayload.requested_by_id = requesterPbId;
    workingPayload.requester = requesterPbId;
    workingPayload.requester_id = requesterPbId;
  }
  if (resolvedApproverPbId) {
    workingPayload.approved_by = resolvedApproverPbId;
    workingPayload.approver = resolvedApproverPbId;
  }
  if (input.assignedApproverName) {
    workingPayload.approver_name = input.assignedApproverName;
  }
  if (resolvedApproverEmail) {
    workingPayload.approver_email = resolvedApproverEmail;
  }
  if (input.assignedApproverRole) {
    workingPayload.approver_role = input.assignedApproverRole;
  }

  if (!isPocketBaseConfigured || !pb.authStore.token) {
    return {
      ok: false,
      error: 'Sign in with your PocketBase account to submit requisitions.',
    };
  }

  try {
    let record: any = null;
    let lastErr: any = null;
    const maxAttempts = orderedStatusCandidates.length + 14;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        record = await pb.collection('requisitions').create(workingPayload, {
          ...(useExpand ? { expand: 'requested_by_id,approved_by' } : {}),
          requestKey: null,
        });
        break;
      } catch (err: any) {
        lastErr = err;
        const httpStatus = Number(err?.status ?? err?.response?.code ?? 0);
        if (httpStatus !== 400) {
          throw err;
        }

        const errFields = extractPbErrorFields(err);
        let canRetry = false;

        if (useExpand) {
          useExpand = false;
          canRetry = true;
        }

        for (const optField of OPTIONAL_STRIPPABLE_CREATE_FIELDS) {
          if (errFields?.[optField] !== undefined && optField in workingPayload) {
            delete workingPayload[optField];
            canRetry = true;
          }
        }

        if (
          (errFields?.requisition_no !== undefined || errFields?.reference_code !== undefined) &&
          reqNoCollisionCount < 3
        ) {
          reqNoCollisionCount += 1;
          const uniqueSuffix = `${Date.now().toString(36).slice(-4)}${Math.random()
            .toString(36)
            .slice(2, 4)}`.toUpperCase();
          const bumpedReqNo = `${initialRequisitionNo}-${uniqueSuffix}`;
          workingPayload.requisition_no = bumpedReqNo;
          if ('reference_code' in workingPayload) {
            workingPayload.reference_code = bumpedReqNo;
          }
          canRetry = true;
        }

        if (errFields?.status !== undefined && statusIndex + 1 < orderedStatusCandidates.length) {
          statusIndex += 1;
          workingPayload.status = orderedStatusCandidates[statusIndex];
          canRetry = true;
        }

        if (!canRetry) {
          throw err;
        }
      }
    }

    if (!record) {
      throw lastErr || new Error('Failed to save requisition in PocketBase.');
    }

    if (record?.status) {
      resolvedPbPendingStatus = String(record.status).trim() || resolvedPbPendingStatus;
    } else if (workingPayload.status) {
      resolvedPbPendingStatus = String(workingPayload.status);
    }

    const normalized = normalizeRequisitionItem(record);
    const enriched: CashRequisitionItem = {
      ...normalized,
      requesterId: normalized.requesterId || requesterPbId || input.requesterId || undefined,
      requesterEmail: normalized.requesterEmail || resolvedRequesterEmail || undefined,
      requesterName:
        normalized.requesterName && normalized.requesterName !== 'Firm Staff'
          ? normalized.requesterName
          : resolvedRequesterName,
      requesterRole:
        normalized.requesterRole && normalized.requesterRole !== 'Staff'
          ? normalized.requesterRole
          : resolvedRequesterRole,
      activityName: normalized.activityName || cleanActivityName || cleanPurpose,
      activityInfo: normalized.activityInfo || cleanActivityInfo,
      feeNoteStatus: normalized.feeNoteStatus || input.feeNoteStatus,
      dateRequired: normalized.dateRequired || cleanDateRequired,
      budgetDetails:
        normalized.budgetDetails.length === 1 &&
        !normalized.budgetDetails[0].standardItems &&
        rows.length > 0
          ? rows.map((r) => ({
              id: r.id,
              content: r.content,
              standardItems: r.standardItems,
              amount: r.amount,
            }))
          : normalized.budgetDetails,
      assignedApproverId:
        normalized.assignedApproverId || resolvedApproverPbId || input.assignedApproverId || undefined,
      assignedApproverName:
        normalized.assignedApproverName && normalized.assignedApproverName !== 'Managing Partner'
          ? normalized.assignedApproverName
          : input.assignedApproverName || normalized.assignedApproverName,
      assignedApproverEmail: normalized.assignedApproverEmail || resolvedApproverEmail || undefined,
      assignedApproverRole:
        normalized.assignedApproverRole || input.assignedApproverRole || undefined,
    };

    invalidatePbCache('pb:');
    fireBackgroundPbRequisitionsSync(
      [
        {
          ...record,
          notes: record?.notes || serializedNotes,
          requesterId: enriched.requesterId,
          requesterEmail: enriched.requesterEmail,
          requesterName: enriched.requesterName,
          assignedApproverId: enriched.assignedApproverId,
          assignedApproverName: enriched.assignedApproverName,
          assignedApproverEmail: enriched.assignedApproverEmail,
          assignedApproverRole: enriched.assignedApproverRole,
          ccPartnerId: enriched.ccPartnerId,
          ccPartnerName: enriched.ccPartnerName,
          ccPartnerEmail: enriched.ccPartnerEmail,
          notifiedRecipients: enriched.notifiedRecipients,
          approvalSteps: enriched.approvalSteps,
        },
      ],
      true
    );
    return { ok: true, requisition: enriched };
  } catch (err: any) {
    return {
      ok: false,
      error: formatPocketBaseError(err, 'Failed to save requisition in PocketBase.'),
    };
  }
}

export async function updateRequisitionStatusInPocketBase(
  req: CashRequisitionItem,
  action: 'Approved' | 'Declined' | 'Canceled',
  reason: string,
  actorName: string,
  actorRole: string
): Promise<{ ok: boolean; requisition?: CashRequisitionItem; error?: string }> {
  const cleanReason = reason.trim();
  if (action === 'Declined' && !cleanReason) {
    return { ok: false, error: 'Decline reason is required.' };
  }

  if (!isPocketBaseConfigured || !pb.authStore.token) {
    return {
      ok: false,
      error: 'Sign in with your PocketBase account to update requisition status.',
    };
  }

  if (!isValidPocketBaseId(req.id)) {
    return {
      ok: false,
      error: 'This requisition is not synced to PocketBase yet.',
    };
  }

  const currentStatus = resolveRequisitionItemStatus(req);
  if (currentStatus === 'Approved') {
    return {
      ok: false,
      error:
        'Approved requisitions cannot be withdrawn, edited, or deleted. Only pending requests can be withdrawn.',
    };
  }
  if (action === 'Canceled') {
    if (currentStatus === 'Canceled') {
      return {
        ok: false,
        error: 'This requisition has already been withdrawn.',
      };
    }
    if (currentStatus !== 'Pending Approval') {
      return {
        ok: false,
        error: `Only Pending Approval requisitions can be withdrawn (current status: ${currentStatus}).`,
      };
    }
  } else if (currentStatus !== 'Pending Approval') {
    return {
      ok: false,
      error: `Only Pending Approval requisitions can be ${action.toLowerCase()} (current status: ${currentStatus}).`,
    };
  }

  // Verify live PocketBase status before writing so stale UI state cannot alter an approved requisition
  try {
    const liveRecord = await pb.collection('requisitions').getOne(req.id, { requestKey: null });
    const liveStatus = resolveRequisitionItemStatus(liveRecord);
    if (liveStatus === 'Approved') {
      return {
        ok: false,
        error:
          'Approved requisitions cannot be withdrawn, edited, or deleted. Only pending requests can be withdrawn.',
      };
    }
    if (liveStatus !== 'Pending Approval') {
      return {
        ok: false,
        error:
          action === 'Canceled'
            ? `Only Pending Approval requisitions can be withdrawn (current status: ${liveStatus}).`
            : `Only Pending Approval requisitions can be ${action.toLowerCase()} (current status: ${liveStatus}).`,
      };
    }
  } catch {
    // Proceed to update; PocketBase will enforce record existence/auth
  }

  const now = new Date();
  const timestamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(
    now.getMinutes()
  ).padStart(2, '0')}`;

  const authRecord = pb.authStore.record as Record<string, any> | null;
  const logLevel: 1 | 2 = req.currentLevel >= 2 ? 2 : 1;
  const newLog: ApprovalLogEntry = {
    id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    level: logLevel,
    action,
    actorName,
    actorRole,
    reason:
      cleanReason ||
      (action === 'Approved' ? 'Approved' : 'Withdrawn by requester.'),
    timestamp,
  };
  const updatedLogs = [...(req.logs || []), newLog];

  const baseCandidates = PB_DECISION_STATUS_CANDIDATES[action];
  const cachedActionStatus = resolvedPbDecisionStatus[action];
  const orderedDecisionCandidates = cachedActionStatus
    ? [cachedActionStatus, ...baseCandidates.filter((c) => c !== cachedActionStatus)]
    : [...baseCandidates];

  let statusIndex = 0;
  let useExpand = true;

  const isDecisionByApprover = action === 'Approved' || action === 'Declined';
  const nextApproverName = isDecisionByApprover
    ? actorName || req.assignedApproverName
    : req.assignedApproverName;
  const nextApproverRole = isDecisionByApprover
    ? actorRole || req.assignedApproverRole
    : req.assignedApproverRole;

  const updatedNotesMeta = serializeRequisitionNotesMeta({
    activityName: req.activityName,
    activityInfo: req.activityInfo,
    feeNoteStatus: req.feeNoteStatus,
    dateRequired: req.dateRequired,
    budgetDetails: req.budgetDetails,
    requesterId: req.requesterId,
    requesterEmail: req.requesterEmail,
    requesterName: req.requesterName,
    requesterRole: req.requesterRole,
    assignedApproverId:
      isDecisionByApprover && authRecord?.id && isValidPocketBaseId(authRecord.id)
        ? authRecord.id
        : req.assignedApproverId,
    assignedApproverName: nextApproverName,
    assignedApproverEmail: req.assignedApproverEmail,
    assignedApproverRole: nextApproverRole,
    ccPartnerId: req.ccPartnerId,
    ccPartnerName: req.ccPartnerName,
    ccPartnerEmail: req.ccPartnerEmail,
    notifiedRecipients: req.notifiedRecipients,
    approverNote: cleanReason || req.approverNote,
    declineReason: action === 'Declined' ? cleanReason : req.declineReason,
    cancelReason:
      action === 'Canceled' ? cleanReason || 'Withdrawn by requester.' : req.cancelReason,
    currentLevel: action === 'Approved' ? 3 : 1,
    stage: action,
    logs: updatedLogs,
  });

  const workingPayload: Record<string, any> = {
    status: orderedDecisionCandidates[0],
    notes: updatedNotesMeta,
    approver_comment: cleanReason,
    decision_comment: cleanReason,
    decided_at: now.toISOString(),
    logs: updatedLogs,
  };

  if (action === 'Declined') {
    workingPayload.decline_reason = cleanReason;
  }
  if (action === 'Canceled') {
    workingPayload.cancel_reason = cleanReason || 'Withdrawn by requester.';
  }
  if (authRecord?.id && isValidPocketBaseId(authRecord.id)) {
    workingPayload.decided_by = authRecord.id;
    if (isDecisionByApprover) {
      workingPayload.approved_by = authRecord.id;
      workingPayload.approver = authRecord.id;
      workingPayload.approver_name = actorName;
      workingPayload.approver_role = actorRole;
    }
  }

  try {
    let record: any = null;
    let lastErr: any = null;
    const maxAttempts = orderedDecisionCandidates.length + 8;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        record = await pb.collection('requisitions').update(req.id, workingPayload, {
          ...(useExpand ? { expand: 'requested_by_id,approved_by' } : {}),
          requestKey: null,
        });
        break;
      } catch (err: any) {
        lastErr = err;
        const httpStatus = Number(err?.status ?? err?.response?.code ?? 0);
        if (httpStatus !== 400) {
          throw err;
        }

        const errFields = extractPbErrorFields(err);
        let canRetry = false;

        if (useExpand) {
          useExpand = false;
          canRetry = true;
        }

        for (const optField of OPTIONAL_STRIPPABLE_DECISION_FIELDS) {
          if (errFields?.[optField] !== undefined && optField in workingPayload) {
            delete workingPayload[optField];
            canRetry = true;
          }
        }

        if (errFields?.status !== undefined && statusIndex + 1 < orderedDecisionCandidates.length) {
          statusIndex += 1;
          workingPayload.status = orderedDecisionCandidates[statusIndex];
          canRetry = true;
        }

        if (!canRetry) {
          throw err;
        }
      }
    }

    if (!record) {
      throw lastErr || new Error(`Failed to mark requisition as ${action}.`);
    }

    if (record?.status) {
      resolvedPbDecisionStatus[action] = String(record.status).trim();
    } else if (workingPayload.status) {
      resolvedPbDecisionStatus[action] = String(workingPayload.status);
    }

    invalidatePbCache('pb:');
    const normalized = normalizeRequisitionItem(record);
    const merged: CashRequisitionItem = {
      ...normalized,
      requesterId: normalized.requesterId || req.requesterId,
      requesterEmail: normalized.requesterEmail || req.requesterEmail,
      requesterName:
        normalized.requesterName && normalized.requesterName !== 'Firm Staff'
          ? normalized.requesterName
          : req.requesterName,
      requesterRole:
        normalized.requesterRole && normalized.requesterRole !== 'Staff'
          ? normalized.requesterRole
          : req.requesterRole,
      activityName: normalized.activityName || req.activityName,
      activityInfo: normalized.activityInfo || req.activityInfo,
      feeNoteStatus: normalized.feeNoteStatus || req.feeNoteStatus,
      dateRequired: normalized.dateRequired || req.dateRequired,
      budgetDetails:
        normalized.budgetDetails.length === 1 &&
        !normalized.budgetDetails[0].standardItems &&
        req.budgetDetails.length > 0
          ? req.budgetDetails
          : normalized.budgetDetails,
      approverNote: normalized.approverNote || cleanReason || req.approverNote,
      declineReason:
        action === 'Declined'
          ? normalized.declineReason || cleanReason
          : normalized.declineReason || req.declineReason,
      cancelReason:
        action === 'Canceled'
          ? normalized.cancelReason || cleanReason || 'Canceled'
          : normalized.cancelReason || req.cancelReason,
      assignedApproverEmail: normalized.assignedApproverEmail || req.assignedApproverEmail,
      logs: normalized.logs.length > 0 ? normalized.logs : updatedLogs,
    };
    fireBackgroundPbRequisitionsSync(
      [
        {
          ...record,
          status: action,
          stage: action,
          notes: record?.notes || updatedNotesMeta,
          logs: merged.logs,
        },
      ],
      true
    );
    return { ok: true, requisition: merged };
  } catch (err: any) {
    const httpStatus = Number(err?.status ?? err?.response?.code ?? 0);
    // Fallback to verified server decision route when PocketBase updateRule or schema validation blocks approvers
    if (
      (httpStatus === 400 || httpStatus === 403 || httpStatus === 404) &&
      typeof fetch === 'function' &&
      typeof window !== 'undefined' &&
      pb.authStore.token
    ) {
      try {
        const relayRes = await fetch(`/api/requisitions/pb/${encodeURIComponent(req.id)}/decision`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${pb.authStore.token}`,
          },
          body: JSON.stringify({
            action,
            reason: cleanReason,
            actorName,
            actorRole,
            notes: updatedNotesMeta,
            logs: updatedLogs,
          }),
        });
        const relayJson = await relayRes.json().catch(() => null);
        if (relayRes.ok && relayJson?.success && relayJson?.item) {
          invalidatePbCache('pb:');
          const normalized = normalizeRequisitionItem(relayJson.item);
          return {
            ok: true,
            requisition: {
              ...req,
              ...normalized,
              status: action,
              stage: action,
              approverNote: normalized.approverNote || cleanReason || req.approverNote,
              declineReason:
                action === 'Declined'
                  ? normalized.declineReason || cleanReason
                  : normalized.declineReason || req.declineReason,
              cancelReason:
                action === 'Canceled'
                  ? normalized.cancelReason || cleanReason || 'Canceled'
                  : normalized.cancelReason || req.cancelReason,
              logs: normalized.logs.length > 0 ? normalized.logs : updatedLogs,
            },
          };
        }
      } catch {
        // fall through to original error
      }
    }
    return {
      ok: false,
      error: formatPocketBaseError(err, `Failed to mark requisition as ${action}.`),
    };
  }
}

// Aliases kept for backwards compatibility with existing callers
export async function fetchCashRequisitionsFromSupabase(): Promise<CashRequisitionItem[] | null> {
  return fetchRequisitionsFromPocketBase();
}

export async function fetchCashRequisitionsFromServer(): Promise<CashRequisitionItem[] | null> {
  return fetchRequisitionsFromPocketBase();
}

export async function submitCashRequisitionToServer(
  input: CreateCashRequisitionInput,
  existing: CashRequisitionItem[] = []
): Promise<{ ok: boolean; requisition?: CashRequisitionItem; error?: string }> {
  return createRequisitionInPocketBase(input, existing);
}

export async function decideCashRequisitionOnServer(
  req: CashRequisitionItem,
  action: 'Approved' | 'Declined' | 'Canceled',
  reason: string,
  actorName: string,
  actorRole: string
): Promise<{ ok: boolean; requisition?: CashRequisitionItem; error?: string }> {
  return updateRequisitionStatusInPocketBase(req, action, reason, actorName, actorRole);
}

export async function syncCashRequisitionToSupabase(_item: CashRequisitionItem): Promise<void> {
  // No-op: writes go directly to PocketBase `requisitions` via create/update helpers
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
  userId?: string | null;
  ids?: Array<string | null | undefined>;
  email?: string | null;
  emails?: Array<string | null | undefined>;
  name?: string | null;
  aliases?: Array<string | null | undefined>;
}

export function requisitionBelongsToStaff(
  req: CashRequisitionItem,
  staff: RequisitionStaffIdentity
): boolean {
  const reqIdCandidates = [
    req.requesterId,
    ...(Array.isArray(req.requesterIds) ? req.requesterIds : []),
  ]
    .map((v) => String(v || '').trim().toLowerCase())
    .filter(Boolean);
  const staffIdCandidates = [
    staff.id,
    staff.employeeId,
    staff.userId,
    ...(Array.isArray(staff.ids) ? staff.ids : []),
  ]
    .map((v) => String(v || '').trim().toLowerCase())
    .filter((v) => Boolean(v) && v !== 'me' && v !== 'current-staff');

  if (reqIdCandidates.some((reqId) => staffIdCandidates.includes(reqId))) {
    return true;
  }

  const reqEmailCandidates = [
    req.requesterEmail,
    ...(Array.isArray(req.requesterEmails) ? req.requesterEmails : []),
  ]
    .map((v) => String(v || '').trim().toLowerCase())
    .filter(Boolean);
  const staffEmailCandidates = [
    staff.email,
    ...(Array.isArray(staff.emails) ? staff.emails : []),
  ]
    .map((v) => String(v || '').trim().toLowerCase())
    .filter(Boolean);
  if (reqEmailCandidates.some((reqEmail) => staffEmailCandidates.includes(reqEmail))) {
    return true;
  }

  const reqNameCandidates = [
    req.requesterName,
    ...(Array.isArray(req.requesterNames) ? req.requesterNames : []),
  ]
    .map((n) => normalizeIdentityToken(n))
    .filter((n) => Boolean(n) && n !== 'firm staff' && n !== 'staff member');

  const staffNameCandidates = [staff.name, ...(Array.isArray(staff.aliases) ? staff.aliases : [])]
    .map((n) => normalizeIdentityToken(n))
    .filter((n) => Boolean(n) && n !== 'firm staff' && n !== 'staff member');

  for (const reqName of reqNameCandidates) {
    for (const staffName of staffNameCandidates) {
      if (reqName === staffName) return true;

      const reqParts = reqName.split(' ').filter((p) => p.length > 1);
      const staffParts = staffName.split(' ').filter((p) => p.length > 1);
      if (reqParts.length >= 2 && staffParts.length >= 2) {
        const overlap = reqParts.filter((p) => staffParts.includes(p));
        if (overlap.length >= 2) return true;
      }
    }
  }

  return false;
}

export interface RequisitionApprovalSummary {
  stepNumber: 1 | 2;
  totalSteps: 1 | 2;
  levelLabel: string;
  statusLabel: RequisitionStatus;
  stageSummary: string;
  nextActionLabel: string;
  ccPartnerSummary: string;
  notifiedOnlySummary?: string;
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
  const status = resolveRequisitionItemStatus(req);
  const cleanCcTarget = String(req.ccPartnerName || '')
    .replace(/\s*\((?:Firm Partner|Managing Partner(?:\s*\(Super Admin\))?|Super Admin)\)\s*$/i, '')
    .trim();
  const ccPartnerLabel = cleanCcTarget ? `CC: ${cleanCcTarget}` : 'CC: Firm Partner';
  const notifiedOnlySummary =
    Array.isArray(req.notifiedRecipients) && req.notifiedRecipients.length > 0
      ? `Notified Only (No Approval Gate): ${req.notifiedRecipients.map((r) => r.name).join(', ')}`
      : undefined;

  const fallbackReason =
    status === 'Declined'
      ? req.declineReason || req.approverNote || ''
      : status === 'Canceled'
      ? req.cancelReason || ''
      : req.approverNote || '';

  const latestApproverNote = latestLog?.reason
    ? {
        reason: latestLog.reason.trim(),
        actorName: latestLog.actorName || 'Final Approver',
        levelLabel: status,
        action: latestLog.action,
        timestamp: latestLog.timestamp || '',
      }
    : fallbackReason.trim()
    ? {
        reason: fallbackReason.trim(),
        actorName: req.assignedApproverName || 'Final Approver',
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
    const approvedByName =
      latestLog?.actorName ||
      (req.assignedApproverName && req.assignedApproverName !== 'Managing Partner'
        ? req.assignedApproverName
        : req.assignedApproverName || '');
    const approvedByRole = latestLog?.actorRole || req.assignedApproverRole;
    return {
      stepNumber: 1,
      totalSteps: 1,
      levelLabel: 'Final Approved',
      statusLabel: 'Approved',
      stageSummary: approvedByName
        ? `Approved by ${approvedByName} · ${ccPartnerLabel}`
        : `Approved · ${ccPartnerLabel}`,
      nextActionLabel: 'Approved & Disbursed',
      ccPartnerSummary: ccPartnerLabel,
      notifiedOnlySummary,
      isComplete: true,
      isDenied: false,
      latestApproverNote,
      lastActorName: approvedByName || req.assignedApproverName,
      lastActorRole: approvedByRole,
      lastTimestamp: latestLog?.timestamp,
      lastReason: latestLog?.reason || req.approverNote,
    };
  }

  if (status === 'Declined') {
    const declinedByName =
      latestLog?.actorName ||
      (req.assignedApproverName && req.assignedApproverName !== 'Managing Partner'
        ? req.assignedApproverName
        : req.assignedApproverName || '');
    return {
      stepNumber: 1,
      totalSteps: 1,
      levelLabel: 'Declined',
      statusLabel: 'Declined',
      stageSummary: declinedByName
        ? `Declined by ${declinedByName} · ${ccPartnerLabel}`
        : `Declined · ${ccPartnerLabel}`,
      nextActionLabel: 'Declined',
      ccPartnerSummary: ccPartnerLabel,
      notifiedOnlySummary,
      isComplete: false,
      isDenied: true,
      latestApproverNote,
      lastActorName: latestLog?.actorName || req.assignedApproverName,
      lastActorRole: latestLog?.actorRole || req.assignedApproverRole,
      lastTimestamp: latestLog?.timestamp,
      lastReason: req.declineReason || latestLog?.reason || req.approverNote,
    };
  }

  if (status === 'Canceled') {
    return {
      stepNumber: 1,
      totalSteps: 1,
      levelLabel: 'Withdrawn',
      statusLabel: 'Canceled',
      stageSummary: latestLog?.actorName
        ? `Withdrawn by ${latestLog.actorName}`
        : 'Withdrawn by Requester',
      nextActionLabel: 'Withdrawn',
      ccPartnerSummary: ccPartnerLabel,
      notifiedOnlySummary,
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
    totalSteps: 1,
    levelLabel: 'Direct Final Approval',
    statusLabel: 'Pending Approval',
    stageSummary: `Direct to Final Approver: ${req.assignedApproverName || 'Finance Assistant / Managing Partner'} · ${ccPartnerLabel}`,
    nextActionLabel: `Assigned to ${req.assignedApproverName || 'Final Approver'}`,
    ccPartnerSummary: ccPartnerLabel,
    notifiedOnlySummary,
    isComplete: false,
    isDenied: false,
    latestApproverNote,
    lastActorName: latestLog?.actorName,
    lastActorRole: latestLog?.actorRole,
    lastTimestamp: latestLog?.timestamp,
    lastReason: latestLog?.reason || req.approverNote,
  };
}

/**
 * Resolves whether the signed-in actor can approve or decline a Pending Approval requisition:
 * - Never permits self-approval by the requester.
 * - Matches by userId/employeeId, email, or strict name against `assignedApprover*`,
 *   OR permits broad approvers (`isApproverRole`) when not the requester.
 */
export interface RequisitionApprovalActor {
  id?: string | null;
  userId?: string | null;
  user_id?: string | null;
  employeeId?: string | null;
  employee_id?: string | null;
  ids?: Array<string | null | undefined>;
  email?: string | null;
  emails?: Array<string | null | undefined>;
  name?: string | null;
  names?: Array<string | null | undefined>;
  role?: string | null;
  roleId?: string | null;
  role_id?: string | null;
  roleTitle?: string | null;
  role_title?: string | null;
  jobTitle?: string | null;
  job_title?: string | null;
  roles?: Array<string | null | undefined>;
  isSuperAdmin?: boolean;
  isApproverRole?: boolean;
  directoryUsers?: ApproverDirectoryCandidate[];
}

const GENERIC_REQUISITION_PERSON_LABELS = new Set([
  'managing partner',
  'assigned approver',
  'firm partner',
  'final approver',
  'approver',
  'senior approver',
  'staff',
  'firm staff',
  'staff member',
  'user',
  'authorised staff',
]);

export function isFinanceAdminRequisitionRole(value?: string | null): boolean {
  const clean = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/^role\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return false;

  const tokens = new Set(clean.split(' '));
  if (!tokens.has('finance')) return false;

  const hasAssistant = tokens.has('assistant');
  const hasAdmin = tokens.has('admin') || tokens.has('administration');
  return hasAssistant || hasAdmin;
}

export function hasFinanceAdminRequisitionAccess(
  user?: {
    id?: string | null;
    userId?: string | null;
    user_id?: string | null;
    employeeId?: string | null;
    employee_id?: string | null;
    ids?: Array<string | null | undefined>;
    email?: string | null;
    emails?: Array<string | null | undefined>;
    name?: string | null;
    names?: Array<string | null | undefined>;
    role?: string | null;
    roleId?: string | null;
    role_id?: string | null;
    roleTitle?: string | null;
    role_title?: string | null;
    title?: string | null;
    jobTitle?: string | null;
    job_title?: string | null;
    position?: string | null;
    roles?: Array<string | null | undefined>;
  } | null,
  directoryUsers?: ApproverDirectoryCandidate[]
): boolean {
  if (!user) return false;

  const directValues = [
    user.role,
    user.roleId,
    user.role_id,
    user.roleTitle,
    user.role_title,
    user.title,
    user.jobTitle,
    user.job_title,
    user.position,
    ...(Array.isArray(user.roles) ? user.roles : []),
  ];
  if (directValues.some((v) => isFinanceAdminRequisitionRole(v))) {
    return true;
  }

  const seedIds = new Set(
    [
      user.id,
      user.userId,
      user.user_id,
      user.employeeId,
      user.employee_id,
      ...(Array.isArray(user.ids) ? user.ids : []),
    ]
      .map((v) => String(v || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const seedEmails = new Set(
    [user.email, ...(Array.isArray(user.emails) ? user.emails : [])]
      .map((v) => String(v || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const seedNames = collectDistinctStrings([
    user.name,
    ...(Array.isArray(user.names) ? user.names : []),
  ]);

  const authRecord = (pb?.authStore?.record as Record<string, any> | null) || null;
  if (authRecord) {
    const authIds = [authRecord.id, authRecord.employee_id, authRecord.employeeId]
      .map((v) => String(v || '').trim().toLowerCase())
      .filter(Boolean);
    const authEmail = String(authRecord.email || '').trim().toLowerCase();
    const authName = String(authRecord.name || authRecord.full_name || '').trim();
    const matchesAuth =
      authIds.some((id) => seedIds.has(id)) ||
      Boolean(authEmail && seedEmails.has(authEmail)) ||
      Boolean(
        authName &&
          seedNames.some((n) => personNameMatchesStrict(authName, n, authEmail || undefined))
      );
    if (matchesAuth) {
      const authValues = [
        authRecord.role,
        authRecord.role_id,
        authRecord.roleId,
        authRecord.role_title,
        authRecord.roleTitle,
        authRecord.title,
        authRecord.job_title,
        authRecord.jobTitle,
        authRecord.position,
      ];
      if (authValues.some((v) => isFinanceAdminRequisitionRole(v))) {
        return true;
      }
    }
  }

  if (seedIds.size > 0 || seedEmails.size > 0 || seedNames.length > 0) {
    for (const u of directoryUsers || []) {
      if (!u) continue;
      const uIds = [u.id, u.userId, u.user_id, (u as any).employeeId, (u as any).employee_id]
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean);
      const uEmail = String(u.email || '').trim().toLowerCase();
      const uName = String(u.name || u.full_name || (u as any).fullName || '').trim();
      const matchesDir =
        uIds.some((id) => seedIds.has(id)) ||
        Boolean(uEmail && seedEmails.has(uEmail)) ||
        Boolean(uName && seedNames.some((n) => personNameMatchesStrict(uName, n, uEmail || undefined)));
      if (matchesDir) {
        const uValues = [
          u.role,
          u.roleId,
          u.role_id,
          u.roleTitle,
          u.role_title,
          (u as any).title,
          (u as any).jobTitle,
          (u as any).job_title,
        ];
        if (uValues.some((v) => isFinanceAdminRequisitionRole(v))) {
          return true;
        }
      }
    }

    for (const m of readCachedUnifiedDirectory() || []) {
      if (!m) continue;
      const mIds = [m.id, m.userId, m.employeeId]
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean);
      const mEmail = String(m.email || '').trim().toLowerCase();
      const mName = String(m.fullName || '').trim();
      const matchesCached =
        mIds.some((id) => seedIds.has(id)) ||
        Boolean(mEmail && seedEmails.has(mEmail)) ||
        Boolean(mName && seedNames.some((n) => personNameMatchesStrict(mName, n, mEmail || undefined)));
      if (matchesCached) {
        const mValues = [m.role, m.roleId, m.roleTitle, m.jobTitle];
        if (mValues.some((v) => isFinanceAdminRequisitionRole(v))) {
          return true;
        }
      }
    }
  }

  return false;
}

export function isRequisitionSuperAdminParityRole(value?: string | null): boolean {
  if (isFinanceAdminRequisitionRole(value)) return true;
  const clean = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/^role\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return false;
  if (
    clean === 'super admin' ||
    clean === 'superadmin' ||
    clean === 'system admin' ||
    clean === 'managing partner'
  ) {
    return true;
  }
  const tokens = new Set(clean.split(' '));
  return (tokens.has('managing') && tokens.has('partner')) || (tokens.has('super') && tokens.has('admin'));
}

export function hasRequisitionSuperAdminParityAccess(
  user?: {
    id?: string | null;
    userId?: string | null;
    user_id?: string | null;
    employeeId?: string | null;
    employee_id?: string | null;
    ids?: Array<string | null | undefined>;
    email?: string | null;
    emails?: Array<string | null | undefined>;
    name?: string | null;
    names?: Array<string | null | undefined>;
    role?: string | null;
    roleId?: string | null;
    role_id?: string | null;
    roleTitle?: string | null;
    role_title?: string | null;
    title?: string | null;
    jobTitle?: string | null;
    job_title?: string | null;
    position?: string | null;
    roles?: Array<string | null | undefined>;
    isSuperAdmin?: boolean;
    is_super_admin?: boolean;
  } | null,
  directoryUsers?: ApproverDirectoryCandidate[]
): boolean {
  if (!user) return false;
  if (user.isSuperAdmin || user.is_super_admin) return true;
  if (hasFinanceAdminRequisitionAccess(user, directoryUsers)) return true;

  const seedEmails = new Set(
    [user.email, ...(Array.isArray(user.emails) ? user.emails : [])]
      .map((v) => String(v || '').trim().toLowerCase())
      .filter(Boolean)
  );
  if (seedEmails.has('infosightug@gmail.com')) return true;

  const directValues = [
    user.role,
    user.roleId,
    user.role_id,
    user.roleTitle,
    user.role_title,
    user.title,
    user.jobTitle,
    user.job_title,
    user.position,
    ...(Array.isArray(user.roles) ? user.roles : []),
  ];
  if (directValues.some((v) => isRequisitionSuperAdminParityRole(v))) {
    return true;
  }

  const seedIds = new Set(
    [
      user.id,
      user.userId,
      user.user_id,
      user.employeeId,
      user.employee_id,
      ...(Array.isArray(user.ids) ? user.ids : []),
    ]
      .map((v) => String(v || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const seedNames = collectDistinctStrings([
    user.name,
    ...(Array.isArray(user.names) ? user.names : []),
  ]);

  const authRecord = (pb?.authStore?.record as Record<string, any> | null) || null;
  if (authRecord) {
    const authIds = [authRecord.id, authRecord.employee_id, authRecord.employeeId]
      .map((v) => String(v || '').trim().toLowerCase())
      .filter(Boolean);
    const authEmail = String(authRecord.email || '').trim().toLowerCase();
    const authName = String(authRecord.name || authRecord.full_name || '').trim();
    const matchesAuth =
      authIds.some((id) => seedIds.has(id)) ||
      Boolean(authEmail && seedEmails.has(authEmail)) ||
      Boolean(
        authName &&
          seedNames.some((n) => personNameMatchesStrict(authName, n, authEmail || undefined))
      );
    if (matchesAuth) {
      if (authRecord.is_super_admin || authRecord.isSuperAdmin || authEmail === 'infosightug@gmail.com') {
        return true;
      }
      const authValues = [
        authRecord.role,
        authRecord.role_id,
        authRecord.roleId,
        authRecord.role_title,
        authRecord.roleTitle,
        authRecord.title,
        authRecord.job_title,
        authRecord.jobTitle,
        authRecord.position,
      ];
      if (authValues.some((v) => isRequisitionSuperAdminParityRole(v))) {
        return true;
      }
    }
  }

  if (seedIds.size > 0 || seedEmails.size > 0 || seedNames.length > 0) {
    for (const u of directoryUsers || []) {
      if (!u) continue;
      const uIds = [u.id, u.userId, u.user_id, (u as any).employeeId, (u as any).employee_id]
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean);
      const uEmail = String(u.email || '').trim().toLowerCase();
      const uName = String(u.name || u.full_name || (u as any).fullName || '').trim();
      const matchesDir =
        uIds.some((id) => seedIds.has(id)) ||
        Boolean(uEmail && seedEmails.has(uEmail)) ||
        Boolean(uName && seedNames.some((n) => personNameMatchesStrict(uName, n, uEmail || undefined)));
      if (matchesDir) {
        if ((u as any).isSuperAdmin || (u as any).is_super_admin) return true;
        const uValues = [
          u.role,
          u.roleId,
          u.role_id,
          u.roleTitle,
          u.role_title,
          (u as any).title,
          (u as any).jobTitle,
          (u as any).job_title,
        ];
        if (uValues.some((v) => isRequisitionSuperAdminParityRole(v))) {
          return true;
        }
      }
    }

    for (const m of readCachedUnifiedDirectory() || []) {
      if (!m) continue;
      const mIds = [m.id, m.userId, m.employeeId]
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean);
      const mEmail = String(m.email || '').trim().toLowerCase();
      const mName = String(m.fullName || '').trim();
      const matchesCached =
        mIds.some((id) => seedIds.has(id)) ||
        Boolean(mEmail && seedEmails.has(mEmail)) ||
        Boolean(mName && seedNames.some((n) => personNameMatchesStrict(mName, n, mEmail || undefined)));
      if (matchesCached) {
        const mValues = [m.role, m.roleId, m.roleTitle, m.jobTitle];
        if (mValues.some((v) => isRequisitionSuperAdminParityRole(v))) {
          return true;
        }
      }
    }
  }

  return false;
}

function normalizeRequisitionRoleKey(val?: string | null): string {
  const clean = String(val || '')
    .trim()
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/^role\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  if (clean.includes('managing partner')) return 'managing partner';
  if (
    (clean.includes('admin') && clean.includes('finance')) ||
    (clean.includes('administration') && clean.includes('finance'))
  ) {
    return 'admin finance assistant';
  }
  if (clean.includes('finance') && clean.includes('assistant')) return 'finance assistant';
  if (clean === 'super admin' || clean === 'superadmin' || clean === 'system admin') return 'super admin';
  if (clean === 'branch admin' || clean === 'office admin') return 'branch admin';
  if (clean === 'partner' || clean === 'firm partner' || clean === 'senior partner') return 'partner';
  return '';
}

interface ExpandedRequisitionIdentity {
  ids: Set<string>;
  emails: Set<string>;
  names: string[];
  nameNorms: Set<string>;
  roles: Set<string>;
}

function expandRequisitionIdentity(
  seed: {
    ids?: Array<string | null | undefined>;
    emails?: Array<string | null | undefined>;
    names?: Array<string | null | undefined>;
    roles?: Array<string | null | undefined>;
  },
  directoryUsers?: ApproverDirectoryCandidate[]
): ExpandedRequisitionIdentity {
  const ids = new Set<string>();
  const emails = new Set<string>();
  const names: string[] = [];
  const nameNorms = new Set<string>();
  const roles = new Set<string>();

  const addId = (val?: string | null) => {
    const clean = String(val || '').trim().toLowerCase();
    if (clean) ids.add(clean);
  };
  const addEmail = (val?: string | null) => {
    const clean = String(val || '').trim().toLowerCase();
    if (clean && clean.includes('@')) emails.add(clean);
  };
  const addRole = (val?: string | null) => {
    const key = normalizeRequisitionRoleKey(val);
    if (key) {
      roles.add(key);
      if (key === 'managing partner') {
        roles.add('partner');
      }
    }
  };
  const addName = (val?: string | null) => {
    const raw = String(val || '').trim();
    if (!raw) return;
    const embeddedEmails = raw.match(/[^\s<>(),;]+@[^\s<>(),;]+\.[^\s<>(),;]+/g);
    if (embeddedEmails) {
      embeddedEmails.forEach(addEmail);
    }
    const parenMatches = raw.match(/\(([^)]+)\)/g);
    if (parenMatches) {
      parenMatches.forEach((m) => addRole(m.slice(1, -1)));
    }
    const stripped = raw
      .replace(/<[^>]+>/g, ' ')
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const delimiterParts = stripped
      .split(/\s*(?:·|\||—|–| - )\s*/)
      .map((part) => part.trim())
      .filter(Boolean);
    if (delimiterParts.length > 1) {
      delimiterParts.slice(1).forEach(addRole);
    }
    const primarySegment = delimiterParts[0] || stripped;
    for (const candidate of [raw, stripped, primarySegment]) {
      const clean = candidate.trim();
      if (!clean) continue;
      const norm = normalizeIdentityToken(clean);
      if (!norm) continue;
      if (GENERIC_REQUISITION_PERSON_LABELS.has(norm)) {
        addRole(clean);
        continue;
      }
      if (!nameNorms.has(norm)) {
        nameNorms.add(norm);
        names.push(clean);
      }
    }
  };

  (seed.ids || []).forEach(addId);
  (seed.emails || []).forEach(addEmail);
  (seed.names || []).forEach(addName);
  (seed.roles || []).forEach(addRole);

  const directoryPool: Array<{
    ids: string[];
    email: string;
    name: string;
    roles: Array<string | null | undefined>;
  }> = [];

  for (const u of directoryUsers || []) {
    if (!u) continue;
    const uAny = u as any;
    const combinedFirstLast = `${String(uAny.firstName || uAny.first_name || '').trim()} ${String(
      uAny.lastName || uAny.last_name || ''
    ).trim()}`.trim();
    directoryPool.push({
      ids: [
        u.id,
        u.userId,
        u.user_id,
        uAny.employeeId,
        uAny.employee_id,
        uAny.pbUserId,
        uAny.authUserId,
      ]
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean),
      email: String(u.email || '').trim().toLowerCase(),
      name: String(u.name || u.full_name || uAny.fullName || combinedFirstLast || '').trim(),
      roles: [u.role, u.roleId, u.role_id, u.roleTitle, u.role_title, uAny.jobTitle, uAny.job_title],
    });
  }

  for (const m of readCachedUnifiedDirectory() || []) {
    if (!m) continue;
    directoryPool.push({
      ids: [m.id, m.userId, m.employeeId]
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean),
      email: String(m.email || '').trim().toLowerCase(),
      name: String(m.fullName || `${m.firstName || ''} ${m.lastName || ''}`.trim()).trim(),
      roles: [m.role, m.roleId, m.roleTitle, m.jobTitle],
    });
  }

  for (let pass = 0; pass < 2; pass += 1) {
    let added = false;
    for (const entry of directoryPool) {
      const idMatched = entry.ids.some((id) => ids.has(id));
      const emailMatched = Boolean(entry.email && emails.has(entry.email));
      const nameMatched =
        Boolean(entry.name) &&
        names.some(
          (n) =>
            normalizeIdentityToken(n) === normalizeIdentityToken(entry.name) ||
            personNameMatchesStrict(entry.name, n, entry.email || undefined)
        );
      if (idMatched || emailMatched || nameMatched) {
        const prevSize = ids.size + emails.size + nameNorms.size + roles.size;
        entry.ids.forEach(addId);
        addEmail(entry.email);
        addName(entry.name);
        entry.roles.forEach(addRole);
        if (ids.size + emails.size + nameNorms.size + roles.size > prevSize) {
          added = true;
        }
      }
    }
    if (!added) break;
  }

  return { ids, emails, names, nameNorms, roles };
}

function identitiesOverlap(
  a: ExpandedRequisitionIdentity,
  b: ExpandedRequisitionIdentity
): boolean {
  for (const id of a.ids) {
    if (b.ids.has(id)) return true;
  }
  for (const em of a.emails) {
    if (b.emails.has(em)) return true;
  }
  for (const norm of a.nameNorms) {
    if (b.nameNorms.has(norm)) return true;
  }
  const aPrimaryEmail = Array.from(a.emails)[0];
  const bPrimaryEmail = Array.from(b.emails)[0];
  for (const aName of a.names) {
    for (const bName of b.names) {
      if (
        personNameMatchesStrict(aName, bName, bPrimaryEmail) ||
        personNameMatchesStrict(bName, aName, aPrimaryEmail)
      ) {
        return true;
      }
    }
  }
  return false;
}

function buildExpandedActorIdentity(actor: RequisitionApprovalActor): ExpandedRequisitionIdentity {
  const seedIds: Array<string | null | undefined> = [
    actor.id,
    actor.userId,
    actor.user_id,
    actor.employeeId,
    actor.employee_id,
    ...(Array.isArray(actor.ids) ? actor.ids : []),
  ];
  const seedEmails: Array<string | null | undefined> = [
    actor.email,
    ...(Array.isArray(actor.emails) ? actor.emails : []),
  ];
  const seedNames: Array<string | null | undefined> = [
    actor.name,
    ...(Array.isArray(actor.names) ? actor.names : []),
  ];
  const seedRoles: Array<string | null | undefined> = [
    actor.role,
    actor.roleId,
    actor.role_id,
    actor.roleTitle,
    actor.role_title,
    actor.jobTitle,
    actor.job_title,
    ...(Array.isArray(actor.roles) ? actor.roles : []),
  ];

  // Safely merge live PocketBase authStore identifiers when pb.authStore.record matches the actor
  // (or when the actor carries no explicit identifiers), so linked users.id <-> employee_id
  // are never lost by scalar `||` shadowing.
  const authRecord = (pb?.authStore?.record as Record<string, any> | null) || null;
  if (authRecord) {
    const authIds = [
      authRecord.id,
      authRecord.user_id,
      authRecord.userId,
      authRecord.employee_id,
      authRecord.employeeId,
    ]
      .map((v) => String(v || '').trim().toLowerCase())
      .filter(Boolean);
    const authEmail = String(authRecord.email || '').trim().toLowerCase();
    const authName = String(authRecord.name || authRecord.full_name || '').trim();

    const seedIdSet = new Set(
      seedIds.map((v) => String(v || '').trim().toLowerCase()).filter(Boolean)
    );
    const seedEmailSet = new Set(
      seedEmails.map((v) => String(v || '').trim().toLowerCase()).filter(Boolean)
    );
    const cleanSeedNames = seedNames.map((v) => String(v || '').trim()).filter(Boolean);
    const matchesAuth =
      authIds.some((id) => seedIdSet.has(id)) ||
      Boolean(authEmail && seedEmailSet.has(authEmail)) ||
      Boolean(
        authName &&
          cleanSeedNames.some((n) => personNameMatchesStrict(authName, n, authEmail || undefined))
      ) ||
      (seedIdSet.size === 0 && seedEmailSet.size === 0 && cleanSeedNames.length === 0);

    if (matchesAuth) {
      seedIds.push(...authIds);
      if (authEmail) seedEmails.push(authEmail);
      if (authName) seedNames.push(authName);
      seedRoles.push(
        authRecord.role,
        authRecord.role_id,
        authRecord.roleId,
        authRecord.role_title,
        authRecord.roleTitle,
        authRecord.title,
        authRecord.job_title,
        authRecord.jobTitle
      );
    }
  }

  return expandRequisitionIdentity(
    {
      ids: seedIds,
      emails: seedEmails,
      names: seedNames,
      roles: seedRoles,
    },
    actor.directoryUsers
  );
}

function buildExpandedRequesterIdentity(
  req: CashRequisitionItem,
  directoryUsers?: ApproverDirectoryCandidate[]
): ExpandedRequisitionIdentity {
  const rawReq = req as any;
  const notesMeta =
    rawReq?.notes !== undefined && rawReq?.notes !== null
      ? parseRequisitionNotesMeta(rawReq.notes).meta
      : null;
  const expandedRequesters = extractExpandedRecords(
    rawReq?.expand?.requested_by_id ?? rawReq?.expand?.requester ?? rawReq?.expand?.requester_id
  );
  return expandRequisitionIdentity(
    {
      ids: [
        req.requesterId,
        ...(Array.isArray(req.requesterIds) ? req.requesterIds : []),
        ...extractPbRelationIds(rawReq?.requested_by_id),
        ...extractPbRelationIds(rawReq?.requester),
        rawReq?.requester_id,
        rawReq?.requester_employee_id,
        notesMeta?.requesterId,
        (notesMeta as any)?.requesterEmployeeId,
        ...expandedRequesters.flatMap((rec) => [
          rec?.id,
          rec?.user_id,
          rec?.userId,
          rec?.employee_id,
          rec?.employeeId,
        ]),
      ],
      emails: [
        req.requesterEmail,
        ...(Array.isArray(req.requesterEmails) ? req.requesterEmails : []),
        rawReq?.requester_email,
        notesMeta?.requesterEmail,
        ...expandedRequesters.map((rec) => rec?.email),
      ],
      names: [
        req.requesterName,
        ...(Array.isArray(req.requesterNames) ? req.requesterNames : []),
        rawReq?.requested_by_name,
        rawReq?.requester_name,
        notesMeta?.requesterName,
        ...expandedRequesters.flatMap((rec) => [rec?.name, rec?.full_name, rec?.fullName]),
      ],
    },
    directoryUsers
  );
}

function extractRequisitionApprovalParticipants(req: CashRequisitionItem): Array<{
  ids: Array<string | null | undefined>;
  emails: Array<string | null | undefined>;
  names: Array<string | null | undefined>;
  roles?: Array<string | null | undefined>;
}> {
  const participants: Array<{
    ids: Array<string | null | undefined>;
    emails: Array<string | null | undefined>;
    names: Array<string | null | undefined>;
    roles?: Array<string | null | undefined>;
  }> = [];

  const notesMeta =
    (req as any)?.notes !== undefined && (req as any)?.notes !== null
      ? parseRequisitionNotesMeta((req as any).notes).meta
      : null;

  const rawReq = req as any;
  const expandedApprovers = [
    ...extractExpandedRecords(rawReq?.expand?.approved_by),
    ...extractExpandedRecords(rawReq?.expand?.approver),
    ...extractExpandedRecords(rawReq?.expand?.assigned_approver_id),
    ...extractExpandedRecords(rawReq?.expand?.approver_id),
  ];
  const assignedIds = [
    req.assignedApproverId,
    ...(Array.isArray(req.assignedApproverIds) ? req.assignedApproverIds : []),
    notesMeta?.assignedApproverId,
    (notesMeta as any)?.assignedApproverEmployeeId,
    ...extractPbRelationIds(rawReq?.approved_by),
    ...extractPbRelationIds(rawReq?.approver),
    rawReq?.approver_id,
    rawReq?.assigned_approver_id,
    rawReq?.assigned_approver_employee_id,
    rawReq?.assignedApproverEmployeeId,
    ...expandedApprovers.flatMap((rec) => [
      rec?.id,
      rec?.user_id,
      rec?.userId,
      rec?.employee_id,
      rec?.employeeId,
    ]),
  ];
  const assignedEmails = [
    req.assignedApproverEmail,
    ...(Array.isArray(req.assignedApproverEmails) ? req.assignedApproverEmails : []),
    notesMeta?.assignedApproverEmail,
    rawReq?.approver_email,
    rawReq?.assigned_approver_email,
    ...expandedApprovers.map((rec) => rec?.email),
  ];
  const assignedNames = [
    req.assignedApproverName,
    ...(Array.isArray(req.assignedApproverNames) ? req.assignedApproverNames : []),
    notesMeta?.assignedApproverName,
    rawReq?.approver_name,
    rawReq?.assigned_approver_name,
    ...expandedApprovers.flatMap((rec) => [rec?.name, rec?.full_name, rec?.fullName]),
  ];
  const assignedRoles = [
    req.assignedApproverRole,
    notesMeta?.assignedApproverRole,
    rawReq?.approver_role,
    rawReq?.assigned_approver_role,
    ...expandedApprovers.flatMap((rec) => [rec?.role_title, rec?.role]),
  ];
  if (
    assignedIds.some(Boolean) ||
    assignedEmails.some(Boolean) ||
    assignedNames.some(Boolean) ||
    assignedRoles.some(Boolean)
  ) {
    participants.push({
      ids: assignedIds,
      emails: assignedEmails,
      names: assignedNames,
      roles: assignedRoles,
    });
  }

  const ccIds = [req.ccPartnerId, notesMeta?.ccPartnerId, rawReq?.cc_partner_id];
  const ccEmails = [req.ccPartnerEmail, notesMeta?.ccPartnerEmail, rawReq?.cc_partner_email];
  const ccNames = [req.ccPartnerName, notesMeta?.ccPartnerName, rawReq?.cc_partner_name];
  if (ccIds.some(Boolean) || ccEmails.some(Boolean) || ccNames.some(Boolean)) {
    participants.push({
      ids: ccIds,
      emails: ccEmails,
      names: ccNames,
    });
  }

  const rawApproversList = [
    ...(Array.isArray(rawReq?.approvers) ? rawReq.approvers : []),
    ...(Array.isArray(rawReq?.assigned_approvers) ? rawReq.assigned_approvers : []),
    ...(Array.isArray((notesMeta as any)?.approvers) ? (notesMeta as any).approvers : []),
  ];
  for (const entry of rawApproversList) {
    if (!entry) continue;
    if (typeof entry === 'string') {
      participants.push({
        ids: [entry],
        emails: entry.includes('@') ? [entry] : [],
        names: entry.includes('@') ? [] : [entry],
      });
    } else if (typeof entry === 'object') {
      participants.push({
        ids: [entry.id, entry.userId, entry.user_id, entry.employeeId, entry.employee_id, entry.approverId],
        emails: [entry.email, entry.approverEmail, entry.approver_email],
        names: [entry.name, entry.fullName, entry.full_name, entry.approverName, entry.approver_name],
        roles: [entry.role, entry.roleId, entry.roleTitle, entry.approverRole],
      });
    }
  }

  const allNotified = [
    ...(Array.isArray(req.notifiedRecipients) ? req.notifiedRecipients : []),
    ...(Array.isArray(notesMeta?.notifiedRecipients) ? notesMeta.notifiedRecipients : []),
  ];
  for (const recipient of allNotified) {
    if (!recipient) continue;
    if (recipient.id || recipient.email || recipient.name || recipient.roleTitle) {
      participants.push({
        ids: [recipient.id, (recipient as any).userId, (recipient as any).employeeId],
        emails: [recipient.email],
        names: [recipient.name],
        roles: [recipient.roleTitle],
      });
    }
  }

  const rawSteps = [
    ...(Array.isArray((req as any)?.steps) ? (req as any).steps : []),
    ...(Array.isArray(req.approvalSteps) ? req.approvalSteps : []),
    ...(Array.isArray((req as any)?.approval_steps) ? (req as any).approval_steps : []),
    ...(Array.isArray(notesMeta?.steps) ? notesMeta.steps : []),
    ...(Array.isArray(notesMeta?.approvalSteps) ? notesMeta.approvalSteps : []),
  ];
  for (const step of rawSteps) {
    if (!step) continue;
    const stepIds = [
      step.approverId,
      (step as any).approver_id,
      (step as any).approverEmployeeId,
      (step as any).approver_employee_id,
      (step as any).id,
      (step as any).userId,
      (step as any).user_id,
      (step as any).employeeId,
      (step as any).employee_id,
    ];
    const stepEmails = [(step as any).approverEmail, (step as any).approver_email, (step as any).email];
    const stepNames = [step.approverName, (step as any).approver_name, (step as any).name];
    const stepRoles = [step.approverRole, (step as any).approver_role, (step as any).roleTitle];
    if (
      stepIds.some(Boolean) ||
      stepEmails.some(Boolean) ||
      stepNames.some(Boolean) ||
      stepRoles.some(Boolean)
    ) {
      participants.push({
        ids: stepIds,
        emails: stepEmails,
        names: stepNames,
        roles: stepRoles,
      });
    }
  }

  return participants;
}

/**
 * Returns true if the given actor is mentioned anywhere in the requisition's approval process
 * (assigned approver, CC partner, notified recipients, approval steps, or role-routed metadata)
 * and is not the requester.
 */
export function isUserInRequisitionApprovalProcess(
  req: CashRequisitionItem,
  actor?: RequisitionApprovalActor | null
): boolean {
  if (!actor) return false;

  const actorIdentity = buildExpandedActorIdentity(actor);

  if (
    actorIdentity.ids.size === 0 &&
    actorIdentity.emails.size === 0 &&
    actorIdentity.names.length === 0 &&
    actorIdentity.roles.size === 0
  ) {
    return false;
  }

  const requesterIdentity = buildExpandedRequesterIdentity(req, actor.directoryUsers);

  if (identitiesOverlap(actorIdentity, requesterIdentity)) {
    return false;
  }

  const participants = extractRequisitionApprovalParticipants(req);
  for (const participant of participants) {
    const participantIdentity = expandRequisitionIdentity(participant, actor.directoryUsers);
    if (identitiesOverlap(actorIdentity, participantIdentity)) {
      return true;
    }
    // Role-based fallback when a requisition routes to a role without pinning a different specific person
    const hasSpecificPersonIdentity =
      participantIdentity.ids.size > 0 ||
      participantIdentity.emails.size > 0 ||
      participantIdentity.names.length > 0;
    if (!hasSpecificPersonIdentity && participantIdentity.roles.size > 0 && actorIdentity.roles.size > 0) {
      for (const roleKey of participantIdentity.roles) {
        if (actorIdentity.roles.has(roleKey)) {
          return true;
        }
      }
    }
  }

  return false;
}

const GENERIC_APPROVER_PLACEHOLDER_NAMES = new Set([
  'managing partner',
  'assigned approver',
  'approver',
  'final approver',
  'firm partner',
  'senior approver',
]);

/**
 * Returns true ONLY when the requisition's assigned approver (approved_by / assignedApprover* /
 * approval step approver) matches the signed-in actor across user ID, employee/staff ID, email,
 * or normalized approver identifier — excluding CC-only / notified-only recipients and enforcing
 * self-approval protection.
 */
export function isRequisitionAssignedToApprover(
  req: CashRequisitionItem,
  actor?: RequisitionApprovalActor | null
): boolean {
  if (!actor) return false;

  const actorIdentity = buildExpandedActorIdentity(actor);

  if (
    actorIdentity.ids.size === 0 &&
    actorIdentity.emails.size === 0 &&
    actorIdentity.names.length === 0 &&
    actorIdentity.roles.size === 0
  ) {
    return false;
  }

  // Self-approval protection: a requester can never match as their own pending approver
  const requesterIdentity = buildExpandedRequesterIdentity(req, actor.directoryUsers);
  if (identitiesOverlap(actorIdentity, requesterIdentity)) {
    return false;
  }

  const rawReq = req as any;
  const notesMeta =
    rawReq?.notes !== undefined && rawReq?.notes !== null
      ? parseRequisitionNotesMeta(rawReq.notes).meta
      : null;
  const expandedApprovers = [
    ...extractExpandedRecords(rawReq?.expand?.approved_by),
    ...extractExpandedRecords(rawReq?.expand?.approver),
    ...extractExpandedRecords(rawReq?.expand?.assigned_approver_id),
    ...extractExpandedRecords(rawReq?.expand?.approver_id),
  ];

  const rawSteps = [
    ...(Array.isArray(rawReq?.steps) ? rawReq.steps : []),
    ...(Array.isArray(req.approvalSteps) ? req.approvalSteps : []),
    ...(Array.isArray(rawReq?.approval_steps) ? rawReq.approval_steps : []),
    ...(Array.isArray(notesMeta?.steps) ? notesMeta.steps : []),
    ...(Array.isArray(notesMeta?.approvalSteps) ? notesMeta.approvalSteps : []),
  ];
  const rawApproversList = [
    ...(Array.isArray(rawReq?.approvers) ? rawReq.approvers : []),
    ...(Array.isArray(rawReq?.assigned_approvers) ? rawReq.assigned_approvers : []),
    ...(Array.isArray((notesMeta as any)?.approvers) ? (notesMeta as any).approvers : []),
  ];

  const assignedIds: Array<string | null | undefined> = [
    req.assignedApproverId,
    ...(Array.isArray(req.assignedApproverIds) ? req.assignedApproverIds : []),
    notesMeta?.assignedApproverId,
    (notesMeta as any)?.assignedApproverEmployeeId,
    ...extractPbRelationIds(rawReq?.approved_by),
    ...extractPbRelationIds(rawReq?.approver),
    rawReq?.approver_id,
    rawReq?.assigned_approver_id,
    rawReq?.assigned_approver_employee_id,
    rawReq?.assignedApproverEmployeeId,
    ...expandedApprovers.flatMap((rec) => [
      rec?.id,
      rec?.user_id,
      rec?.userId,
      rec?.employee_id,
      rec?.employeeId,
    ]),
    ...rawSteps.flatMap((step: any) => [
      step?.approverId,
      step?.approver_id,
      step?.approverEmployeeId,
      step?.approver_employee_id,
      step?.id,
      step?.userId,
      step?.user_id,
      step?.employeeId,
      step?.employee_id,
    ]),
    ...rawApproversList.flatMap((entry: any) => {
      if (!entry) return [];
      if (typeof entry === 'string') return [entry];
      return [
        entry.id,
        entry.userId,
        entry.user_id,
        entry.employeeId,
        entry.employee_id,
        entry.approverId,
        entry.approver_id,
      ];
    }),
  ];
  const assignedEmails: Array<string | null | undefined> = [
    req.assignedApproverEmail,
    ...(Array.isArray(req.assignedApproverEmails) ? req.assignedApproverEmails : []),
    notesMeta?.assignedApproverEmail,
    rawReq?.approver_email,
    rawReq?.assigned_approver_email,
    ...expandedApprovers.map((rec) => rec?.email),
    ...rawSteps.flatMap((step: any) => [step?.approverEmail, step?.approver_email, step?.email]),
    ...rawApproversList.flatMap((entry: any) => {
      if (!entry) return [];
      if (typeof entry === 'string') return entry.includes('@') ? [entry] : [];
      return [entry.email, entry.approverEmail, entry.approver_email];
    }),
  ];
  const rawAssignedNames: Array<string | null | undefined> = [
    req.assignedApproverName,
    ...(Array.isArray(req.assignedApproverNames) ? req.assignedApproverNames : []),
    notesMeta?.assignedApproverName,
    rawReq?.approver_name,
    rawReq?.assigned_approver_name,
    ...expandedApprovers.flatMap((rec) => [
      rec?.name,
      rec?.full_name,
      rec?.fullName,
      `${String(rec?.first_name || '').trim()} ${String(rec?.last_name || '').trim()}`.trim(),
    ]),
    ...rawSteps.flatMap((step: any) => [step?.approverName, step?.approver_name, step?.name]),
    ...rawApproversList.flatMap((entry: any) => {
      if (!entry) return [];
      if (typeof entry === 'string') return entry.includes('@') ? [] : [entry];
      return [entry.name, entry.fullName, entry.full_name, entry.approverName, entry.approver_name];
    }),
  ];
  const specificAssignedNames = rawAssignedNames.filter((n) => {
    const clean = String(n || '').trim().toLowerCase();
    return Boolean(clean) && !GENERIC_APPROVER_PLACEHOLDER_NAMES.has(clean);
  });
  const assignedRoles: Array<string | null | undefined> = [
    req.assignedApproverRole,
    notesMeta?.assignedApproverRole,
    rawReq?.approver_role,
    rawReq?.assigned_approver_role,
    ...expandedApprovers.flatMap((rec) => [rec?.role_title, rec?.role]),
    ...rawSteps.map((step: any) => step?.approverRole || step?.approver_role),
    ...rawApproversList.flatMap((entry: any) =>
      entry && typeof entry === 'object'
        ? [entry.role, entry.roleId, entry.roleTitle, entry.approverRole]
        : []
    ),
  ];

  const assignedIdentity = expandRequisitionIdentity(
    {
      ids: assignedIds,
      emails: assignedEmails,
      names: specificAssignedNames,
      roles: assignedRoles,
    },
    actor.directoryUsers
  );

  if (identitiesOverlap(actorIdentity, assignedIdentity)) {
    return true;
  }

  // Only fall back to role-based assignment when NO specific person is pinned on the requisition
  const hasSpecificPerson =
    assignedIdentity.ids.size > 0 ||
    assignedIdentity.emails.size > 0 ||
    assignedIdentity.names.length > 0;
  if (!hasSpecificPerson && assignedIdentity.roles.size > 0 && actorIdentity.roles.size > 0) {
    for (const roleKey of assignedIdentity.roles) {
      if (actorIdentity.roles.has(roleKey)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Approver queue visibility rule for cash requisitions:
 * - Pending Approval: visible ONLY when assigned to the signed-in approver.
 * - Approved: visible to ALL approvers for accountability.
 * - Declined / Canceled: visible to broad-visibility approvers or involved approvers.
 */
export function isRequisitionVisibleInApproverQueue(
  req: CashRequisitionItem,
  actor?: RequisitionApprovalActor | null
): boolean {
  if (!actor) return false;
  const status = resolveRequisitionItemStatus(req);
  if (status === 'Pending Approval') {
    return isRequisitionAssignedToApprover(req, actor);
  }

  const isApprover = Boolean(
    actor.isApproverRole ||
      hasRequisitionSuperAdminParityAccess(actor, actor.directoryUsers) ||
      hasFinanceAdminRequisitionAccess(actor, actor.directoryUsers)
  );
  if (status === 'Approved') {
    return (
      isApprover ||
      isRequisitionAssignedToApprover(req, actor) ||
      isUserInRequisitionApprovalProcess(req, actor)
    );
  }

  return (
    isApprover ||
    isRequisitionAssignedToApprover(req, actor) ||
    isUserInRequisitionApprovalProcess(req, actor)
  );
}

export function canUserApproveRequisition(
  req: CashRequisitionItem,
  actor?: RequisitionApprovalActor | null
): boolean {
  if (!actor) return false;
  if (resolveRequisitionItemStatus(req) !== 'Pending Approval') {
    return false;
  }

  const actorIdentity = buildExpandedActorIdentity(actor);
  const requesterIdentity = buildExpandedRequesterIdentity(req, actor.directoryUsers);

  if (identitiesOverlap(actorIdentity, requesterIdentity)) {
    return false;
  }

  if (isRequisitionAssignedToApprover(req, actor)) {
    return true;
  }

  if (
    actor.isApproverRole ||
    hasRequisitionSuperAdminParityAccess(actor, actor.directoryUsers) ||
    hasFinanceAdminRequisitionAccess(actor, actor.directoryUsers)
  ) {
    return true;
  }

  return isUserInRequisitionApprovalProcess(req, actor);
}

function isSpecificRequisitionPersonName(name?: string | null): boolean {
  const clean = String(name || '').trim().toLowerCase();
  return (
    Boolean(clean) &&
    !GENERIC_APPROVER_PLACEHOLDER_NAMES.has(clean) &&
    clean !== 'staff' &&
    clean !== 'staff member'
  );
}

/**
 * Extracts strictly the assigned approver identity fields (excluding CC partners
 * and unrelated notified recipients) so requisition submission notifications are
 * scoped only to the assigned approver and requester.
 */
function extractRequisitionAssignedApproverTargets(req: CashRequisitionItem): {
  ids: string[];
  emails: string[];
  names: string[];
} {
  const rawReq = req as any;
  const notesMeta =
    rawReq?.notes !== undefined && rawReq?.notes !== null
      ? parseRequisitionNotesMeta(rawReq.notes).meta
      : null;
  const expandedApprovers = [
    ...extractExpandedRecords(rawReq?.expand?.approved_by),
    ...extractExpandedRecords(rawReq?.expand?.approver),
    ...extractExpandedRecords(rawReq?.expand?.assigned_approver_id),
    ...extractExpandedRecords(rawReq?.expand?.approver_id),
  ];
  const rawSteps = [
    ...(Array.isArray(rawReq?.steps) ? rawReq.steps : []),
    ...(Array.isArray(req.approvalSteps) ? req.approvalSteps : []),
    ...(Array.isArray(rawReq?.approval_steps) ? rawReq.approval_steps : []),
    ...(Array.isArray(notesMeta?.steps) ? notesMeta.steps : []),
    ...(Array.isArray(notesMeta?.approvalSteps) ? notesMeta.approvalSteps : []),
  ];
  const rawApproversList = [
    ...(Array.isArray(rawReq?.approvers) ? rawReq.approvers : []),
    ...(Array.isArray(rawReq?.assigned_approvers) ? rawReq.assigned_approvers : []),
    ...(Array.isArray((notesMeta as any)?.approvers) ? (notesMeta as any).approvers : []),
  ];

  const ids = Array.from(
    new Set(
      [
        req.assignedApproverId,
        ...(Array.isArray(req.assignedApproverIds) ? req.assignedApproverIds : []),
        notesMeta?.assignedApproverId,
        (notesMeta as any)?.assignedApproverEmployeeId,
        ...extractPbRelationIds(rawReq?.approved_by),
        ...extractPbRelationIds(rawReq?.approver),
        rawReq?.approver_id,
        rawReq?.assigned_approver_id,
        rawReq?.assigned_approver_employee_id,
        rawReq?.assignedApproverEmployeeId,
        ...expandedApprovers.flatMap((rec) => [
          rec?.id,
          rec?.user_id,
          rec?.userId,
          rec?.employee_id,
          rec?.employeeId,
        ]),
        ...rawSteps.flatMap((step: any) => [
          step?.approverId,
          step?.approver_id,
          step?.approverEmployeeId,
          step?.approver_employee_id,
          step?.userId,
          step?.user_id,
          step?.employeeId,
          step?.employee_id,
        ]),
        ...rawApproversList.flatMap((entry: any) => {
          if (!entry) return [];
          if (typeof entry === 'string') return entry.includes('@') ? [] : [entry];
          return [
            entry.id,
            entry.userId,
            entry.user_id,
            entry.employeeId,
            entry.employee_id,
            entry.approverId,
            entry.approver_id,
          ];
        }),
      ]
        .map((v) => String(v || '').trim())
        .filter(Boolean)
    )
  );

  const emails = Array.from(
    new Set(
      [
        req.assignedApproverEmail,
        ...(Array.isArray(req.assignedApproverEmails) ? req.assignedApproverEmails : []),
        notesMeta?.assignedApproverEmail,
        rawReq?.approver_email,
        rawReq?.assigned_approver_email,
        ...expandedApprovers.map((rec) => rec?.email),
        ...rawSteps.flatMap((step: any) => [step?.approverEmail, step?.approver_email, step?.email]),
        ...rawApproversList.flatMap((entry: any) => {
          if (!entry) return [];
          if (typeof entry === 'string') return entry.includes('@') ? [entry] : [];
          return [entry.email, entry.approverEmail, entry.approver_email];
        }),
      ]
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean)
    )
  );

  const names = Array.from(
    new Set(
      [
        req.assignedApproverName,
        ...(Array.isArray(req.assignedApproverNames) ? req.assignedApproverNames : []),
        notesMeta?.assignedApproverName,
        rawReq?.approver_name,
        rawReq?.assigned_approver_name,
        ...expandedApprovers.flatMap((rec) => [
          rec?.name,
          rec?.full_name,
          rec?.fullName,
          `${String(rec?.first_name || '').trim()} ${String(rec?.last_name || '').trim()}`.trim(),
        ]),
        ...rawSteps.flatMap((step: any) => [step?.approverName, step?.approver_name, step?.name]),
        ...rawApproversList.flatMap((entry: any) => {
          if (!entry) return [];
          if (typeof entry === 'string') return entry.includes('@') ? [] : [entry];
          return [
            entry.name,
            entry.fullName,
            entry.full_name,
            entry.approverName,
            entry.approver_name,
          ];
        }),
      ]
        .map((v) => String(v || '').trim())
        .filter(isSpecificRequisitionPersonName)
    )
  );

  return { ids, emails, names };
}

export function buildSubmissionRequisitionNotification(
  req: CashRequisitionItem
): RequisitionNotification {
  const now = new Date();
  const timestamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(
    now.getMinutes()
  ).padStart(2, '0')}`;

  const assignedTargets = extractRequisitionAssignedApproverTargets(req);

  return {
    id: `req_sub_${req.id}`,
    requisitionId: req.id,
    referenceCode: req.referenceCode,
    recipientName: req.assignedApproverName || assignedTargets.names[0] || 'Assigned Approver',
    status: 'Pending Approval',
    actorName: req.requesterName || 'Staff Member',
    reason:
      req.activityName ||
      req.purpose ||
      `UGX ${(req.totalAmount || req.amount || 0).toLocaleString()} eRequisition awaiting approval`,
    timestamp: req.createdAt || timestamp,
    createdAt: req.createdAt || timestamp,
    unread: true,
    eventType: 'submitted',
    dedupeKey: `req_sub::${req.id}`,
    recipientUserIds: assignedTargets.ids,
    recipientEmails: assignedTargets.emails,
    recipientNames: assignedTargets.names,
    requesterId: req.requesterId,
    requesterEmail: req.requesterEmail,
    requesterName: req.requesterName,
    assignedApproverId: req.assignedApproverId || assignedTargets.ids[0],
    assignedApproverEmail: req.assignedApproverEmail || assignedTargets.emails[0],
    assignedApproverName: req.assignedApproverName || assignedTargets.names[0],
  };
}

export function synthesizePendingRequisitionNotifications(
  requisitions: CashRequisitionItem[],
  existingNotifications: RequisitionNotification[] = []
): RequisitionNotification[] {
  const reqById = new Map<string, CashRequisitionItem>();
  for (const req of requisitions || []) {
    if (req?.id) {
      reqById.set(req.id, req);
    }
  }

  const existingByDedupe = new Map<string, RequisitionNotification>();
  const merged: RequisitionNotification[] = [];

  for (const item of existingNotifications || []) {
    const liveReq = reqById.get(item.requisitionId);
    const isSubmissionItem =
      item.eventType === 'submitted' || item.status === 'Pending Approval';

    // Drop stale pending submission notifications once the live requisition is resolved
    if (liveReq && isSubmissionItem && resolveRequisitionItemStatus(liveReq) !== 'Pending Approval') {
      continue;
    }

    let normalizedItem: RequisitionNotification = item;
    if (liveReq) {
      const assignedTargets = extractRequisitionAssignedApproverTargets(liveReq);
      normalizedItem = {
        ...item,
        requesterId: item.requesterId || liveReq.requesterId,
        requesterEmail: item.requesterEmail || liveReq.requesterEmail,
        requesterName: item.requesterName || liveReq.requesterName,
        assignedApproverId:
          item.assignedApproverId || liveReq.assignedApproverId || assignedTargets.ids[0],
        assignedApproverEmail:
          item.assignedApproverEmail || liveReq.assignedApproverEmail || assignedTargets.emails[0],
        assignedApproverName:
          item.assignedApproverName || liveReq.assignedApproverName || assignedTargets.names[0],
        ...(isSubmissionItem
          ? {
              recipientUserIds: assignedTargets.ids,
              recipientEmails: assignedTargets.emails,
              recipientNames: assignedTargets.names,
            }
          : {}),
      };
    }

    const key =
      normalizedItem.dedupeKey ||
      `${normalizedItem.eventType || 'decision'}::${normalizedItem.requisitionId}::${normalizedItem.id}`;
    existingByDedupe.set(key, normalizedItem);
    merged.push(normalizedItem);
  }

  for (const req of requisitions || []) {
    if (resolveRequisitionItemStatus(req) !== 'Pending Approval') continue;
    const subNotif = buildSubmissionRequisitionNotification(req);
    const key = subNotif.dedupeKey || `req_sub::${req.id}`;
    const existing =
      existingByDedupe.get(key) ||
      merged.find(
        (n) =>
          n.requisitionId === req.id &&
          (n.eventType === 'submitted' || n.status === 'Pending Approval')
      );
    if (!existing) {
      merged.unshift(subNotif);
      existingByDedupe.set(key, subNotif);
    } else {
      existing.requesterId = existing.requesterId || subNotif.requesterId;
      existing.requesterEmail = existing.requesterEmail || subNotif.requesterEmail;
      existing.requesterName = existing.requesterName || subNotif.requesterName;
      existing.assignedApproverId = subNotif.assignedApproverId || existing.assignedApproverId;
      existing.assignedApproverEmail =
        subNotif.assignedApproverEmail || existing.assignedApproverEmail;
      existing.assignedApproverName =
        subNotif.assignedApproverName || existing.assignedApproverName;
      existing.recipientUserIds = subNotif.recipientUserIds;
      existing.recipientEmails = subNotif.recipientEmails;
      existing.recipientNames = subNotif.recipientNames;
    }
  }

  return merged;
}

export function isRequisitionNotificationForUser(
  notif: RequisitionNotification,
  user?: {
    id?: string | null;
    userId?: string | null;
    employeeId?: string | null;
    email?: string | null;
    name?: string | null;
    isBroadApprover?: boolean;
    includeRequesterOnSubmission?: boolean;
    directoryUsers?: ApproverDirectoryCandidate[];
  } | null
): boolean {
  if (!user) return false;

  const userIdentity = expandRequisitionIdentity(
    {
      ids: [user.id, user.userId, user.employeeId],
      emails: [user.email],
      names: [user.name],
    },
    user.directoryUsers
  );

  if (
    userIdentity.ids.size === 0 &&
    userIdentity.emails.size === 0 &&
    userIdentity.names.length === 0
  ) {
    return false;
  }

  const isSubmission = notif.eventType === 'submitted' || notif.status === 'Pending Approval';

  const requesterIdentity = expandRequisitionIdentity(
    {
      ids: [notif.requesterId],
      emails: [notif.requesterEmail],
      names: [
        notif.requesterName,
        isSubmission ? notif.actorName : notif.recipientName,
      ].filter(isSpecificRequisitionPersonName),
    },
    user.directoryUsers
  );

  const isRequesterSelf = identitiesOverlap(userIdentity, requesterIdentity);

  if (isSubmission) {
    if (isRequesterSelf) {
      return Boolean(user.includeRequesterOnSubmission);
    }
    const assignedApproverIdentity = expandRequisitionIdentity(
      {
        ids: [
          notif.assignedApproverId,
          ...(notif.recipientUserIds || []),
          ...(notif.recipientEmployeeIds || []),
        ],
        emails: [notif.assignedApproverEmail, ...(notif.recipientEmails || [])],
        names: [notif.assignedApproverName, ...(notif.recipientNames || [])].filter(
          isSpecificRequisitionPersonName
        ),
      },
      user.directoryUsers
    );
    return identitiesOverlap(userIdentity, assignedApproverIdentity);
  }

  // Decision / status update notifications: strictly scoped to requester and approver
  if (isRequesterSelf) return true;

  const isCanceledByRequester = notif.status === 'Canceled';
  const approverIdentity = expandRequisitionIdentity(
    {
      ids: [
        notif.assignedApproverId,
        !isCanceledByRequester ? notif.actorId : undefined,
      ],
      emails: [
        notif.assignedApproverEmail,
        !isCanceledByRequester ? notif.actorEmail : undefined,
      ],
      names: [
        notif.assignedApproverName,
        !isCanceledByRequester ? notif.actorName : undefined,
      ].filter(isSpecificRequisitionPersonName),
    },
    user.directoryUsers
  );

  return identitiesOverlap(userIdentity, approverIdentity);
}


