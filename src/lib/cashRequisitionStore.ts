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

export interface ResolvedApprovalPath {
  primaryApproverId?: string;
  primaryApproverName: string;
  primaryApproverRole: string;
  steps: RequisitionApproverStep[];
}

export interface CashRequisitionItem {
  id: string;
  referenceCode: string;
  requisitionNo?: string;
  requesterId?: string;
  requesterEmail?: string;
  requesterName: string;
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
  assignedApproverName?: string;
  assignedApproverRole?: string;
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
  assignedApproverRole?: string;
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
  stageOrStatus: string | undefined | null
): RequisitionStatus {
  const raw = String(stageOrStatus || '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ');
  if (raw === 'approved') return 'Approved';
  if (raw === 'declined' || raw === 'denied' || raw === 'rejected') return 'Declined';
  if (raw === 'canceled' || raw === 'cancelled' || raw === 'withdrawn') return 'Canceled';
  return 'Pending Approval';
}

export function isActivePendingCommitment(
  item: Pick<CashRequisitionItem, 'status' | 'stage'>
): boolean {
  return normalizeRequisitionStatus(item.status || item.stage) === 'Pending Approval';
}

export function matchesRequisitionStatusFilter(
  item: Pick<CashRequisitionItem, 'status' | 'stage'>,
  filterKey: RequisitionStatusFilterKey | string
): boolean {
  const clean = String(filterKey || '').trim().toLowerCase();
  if (!clean || clean === 'all' || clean === 'all requests') return true;
  const itemStatus = normalizeRequisitionStatus(item.status || item.stage);
  if (clean === 'withdrawn' || clean === 'canceled' || clean === 'cancelled') {
    return itemStatus === 'Canceled';
  }
  return itemStatus === normalizeRequisitionStatus(filterKey);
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
    const status = normalizeRequisitionStatus(item.status || item.stage);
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
    const match = String(raw || '').trim().match(/^(\d{4})/);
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
    const status = normalizeRequisitionStatus(item.status || item.stage);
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
  const isSuperAdmin = Boolean(
    u?.isSuperAdmin ||
      u?.is_super_admin ||
      role === 'superadmin' ||
      role === 'super_admin' ||
      roleId === 'role_superadmin' ||
      roleId === 'role_super_admin'
  );
  const roleTitleLower = roleTitle.toLowerCase();
  const isAdminFinanceAssistant = Boolean(
    !isSuperAdmin &&
      (role === 'admin_finance_assistant' ||
        role === 'finance_assistant' ||
        roleId === 'role_admin_finance_assistant' ||
        roleId === 'admin_finance_assistant' ||
        (roleTitleLower.includes('admin') &&
          roleTitleLower.includes('finance') &&
          roleTitleLower.includes('assistant')))
  );
  const isBranchAdmin = Boolean(
    u?.isBranchAdmin || u?.is_branch_admin || role === 'branch_admin' || roleId === 'role_branch_admin'
  );
  const hasApproverFlag = Boolean(
    u?.isLevel1Approver ||
      u?.is_level1_approver ||
      u?.isLevel2Approver ||
      u?.is_level2_approver ||
      u?.isFinalApprover ||
      u?.is_final_approver
  );
  const isApproverRole = Boolean(
    isSuperAdmin ||
      isAdminFinanceAssistant ||
      isBranchAdmin ||
      hasApproverFlag ||
      role === 'managing_partner' ||
      role === 'partner' ||
      role === 'admin' ||
      role === 'hr_manager' ||
      role === 'hr_admin' ||
      role === 'team_lead' ||
      roleId === 'role_partner' ||
      roleId === 'role_managing_partner' ||
      roleId === 'role_admin' ||
      roleId === 'role_team_lead' ||
      roleTitleLower.includes('managing partner') ||
      roleTitleLower.includes('super admin') ||
      roleTitleLower.includes('branch admin') ||
      roleTitleLower.includes('hr manager') ||
      roleTitleLower.includes('team lead') ||
      roleTitleLower === 'partner'
  );

  return {
    id,
    rawId,
    name: name || email,
    email,
    role,
    roleId,
    roleTitle:
      roleTitle ||
      (isSuperAdmin
        ? 'Managing Partner'
        : isAdminFinanceAssistant
        ? 'Admin & Finance Assistant'
        : role || 'Approver'),
    branchId: bMeta.id,
    branchName: bMeta.name,
    isSuperAdmin,
    isAdminFinanceAssistant,
    isBranchAdmin,
    isApproverRole,
    isInactive,
  };
}

/**
 * Returns active firm approvers (including Admin & Finance Assistant, Super Admins,
 * Partners, Branch Admins, Team Leads, and HR Managers), excluding the requester.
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
    if (u.isInactive || !u.isApproverRole) continue;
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
      isAdminFinanceAssistant: u.isAdminFinanceAssistant,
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
  const branchMeta = resolveCanonicalBranchMeta(params.branchId, params.branchName);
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
      return {
        primaryApproverId: selectedPbId || explicitlySelected.id,
        primaryApproverName: explicitlySelected.name || explicitlySelected.email,
        primaryApproverRole: explicitlySelected.roleTitle,
        steps: [
          {
            step: 1,
            label: 'Direct Approval',
            approverId: selectedPbId,
            approverName: explicitlySelected.name || explicitlySelected.email,
            approverRole: explicitlySelected.roleTitle,
          },
        ],
      };
    }
  }

  // Level 1 (regional branch reviewer when requester is outside Kampala HQ)
  const branchReviewer =
    branchMeta.id !== 'kla-hq'
      ? normalizedUsers.find(
          (u) =>
            isNotRequester(u) &&
            u.branchId === branchMeta.id &&
            (u.role === 'branch_admin' ||
              u.role === 'admin' ||
              u.role === 'admin_finance_assistant' ||
              u.roleTitle.toLowerCase().includes('branch') ||
              u.roleTitle.toLowerCase().includes('admin') ||
              u.roleTitle.toLowerCase().includes('finance'))
        )
      : undefined;

  // Final approver: Managing Partner / Partner / Super Admin / Finance Approver
  const managingPartner =
    normalizedUsers.find(
      (u) =>
        isNotRequester(u) &&
        (u.role === 'managing_partner' ||
          u.roleTitle.toLowerCase().includes('managing partner') ||
          u.isSuperAdmin)
    ) ||
    normalizedUsers.find(
      (u) =>
        isNotRequester(u) &&
        (u.role === 'partner' ||
          u.roleId === 'role_partner' ||
          u.roleTitle.toLowerCase().includes('partner'))
    ) ||
    normalizedUsers.find(
      (u) =>
        isNotRequester(u) &&
        (u.role === 'admin_finance_assistant' ||
          u.role === 'admin' ||
          u.roleId === 'role_admin' ||
          u.roleTitle.toLowerCase().includes('finance'))
    );

  const steps: RequisitionApproverStep[] = [];
  if (branchReviewer && (!managingPartner || branchReviewer.id !== managingPartner.id)) {
    steps.push({
      step: 1,
      label: `${branchMeta.code} Branch Review`,
      approverId: isValidPocketBaseId(branchReviewer.id) ? branchReviewer.id : undefined,
      approverName: branchReviewer.name || branchReviewer.email,
      approverRole: branchReviewer.roleTitle,
    });
  }

  const finalApproverName =
    managingPartner?.name || managingPartner?.email || 'Managing Partner';
  const finalApproverRole = managingPartner?.roleTitle || 'Final Approver';
  const finalApproverId =
    managingPartner && isValidPocketBaseId(managingPartner.id)
      ? managingPartner.id
      : undefined;

  steps.push({
    step: steps.length + 1,
    label: steps.length === 0 ? 'Final Approval' : 'Final Approval (HQ)',
    approverId: finalApproverId,
    approverName: finalApproverName,
    approverRole: finalApproverRole,
  });

  const primary = steps[0];
  return {
    primaryApproverId: primary.approverId || finalApproverId,
    primaryApproverName: primary.approverName,
    primaryApproverRole: primary.approverRole,
    steps,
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

export function normalizeRequisitionItem(raw: any): CashRequisitionItem {
  const expandedRequester = raw?.expand?.requester;
  const expandedApprover = raw?.expand?.approver;

  const activityName = String(
    raw?.activity_name ?? raw?.activityName ?? raw?.purpose ?? 'Activity Requisition'
  ).trim();
  const activityInfo = String(raw?.activity_info ?? raw?.activityInfo ?? '').trim();
  const purpose = String(raw?.purpose ?? activityName).trim() || activityName;

  const rawRows = parseBudgetDetailsField(
    raw?.budget_details ?? raw?.budgetDetails,
    activityName,
    parseUgxAmount(raw?.total_amount ?? raw?.totalAmount ?? raw?.amount)
  );
  const computedTotal = computeBudgetRowsTotal(rawRows);
  const persistedTotal = parseUgxAmount(raw?.total_amount ?? raw?.totalAmount ?? raw?.amount);
  const totalAmount = persistedTotal > 0 ? persistedTotal : computedTotal;

  const status = normalizeRequisitionStatus(raw?.status ?? raw?.stage);
  const branchMeta = resolveCanonicalBranchMeta(
    raw?.branch_id ?? raw?.branchId ?? expandedRequester?.branch_id,
    raw?.branch_name ?? raw?.branchName ?? raw?.branch ?? expandedRequester?.branch_name
  );

  const requesterId = String(
    raw?.requester ??
      raw?.requester_id ??
      raw?.requesterId ??
      raw?.user ??
      raw?.user_id ??
      raw?.employee ??
      raw?.employee_id ??
      raw?.submitted_by ??
      expandedRequester?.id ??
      ''
  ).trim();

  const cachedStaff = requesterId
    ? (readCachedUnifiedDirectory() || []).find(
        (m) =>
          String(m.userId || '').trim() === requesterId ||
          String(m.id || '').trim() === requesterId ||
          String(m.employeeId || '').trim() === requesterId
      )
    : undefined;

  const requesterName = String(
    raw?.requester_name ??
      raw?.requesterName ??
      raw?.submitted_by_name ??
      raw?.staff_name ??
      expandedRequester?.name ??
      expandedRequester?.full_name ??
      cachedStaff?.fullName ??
      expandedRequester?.email ??
      cachedStaff?.email ??
      'Firm Staff'
  ).trim();
  const requesterEmail = String(
    raw?.requester_email ??
      raw?.requesterEmail ??
      raw?.email ??
      raw?.user_email ??
      expandedRequester?.email ??
      cachedStaff?.email ??
      ''
  )
    .trim()
    .toLowerCase();
  const requesterRole = String(
    raw?.requester_role ??
      raw?.requesterRole ??
      expandedRequester?.role_title ??
      expandedRequester?.role ??
      cachedStaff?.roleTitle ??
      'Staff'
  ).trim();

  const assignedApproverId = String(
    raw?.approver ?? raw?.assigned_approver_id ?? raw?.assignedApproverId ?? expandedApprover?.id ?? ''
  ).trim();
  const assignedApproverName = String(
    raw?.approver_name ??
      raw?.assigned_approver_name ??
      raw?.assignedApproverName ??
      expandedApprover?.name ??
      expandedApprover?.full_name ??
      expandedApprover?.email ??
      'Managing Partner'
  ).trim();
  const assignedApproverRole = String(
    raw?.approver_role ??
      raw?.assigned_approver_role ??
      raw?.assignedApproverRole ??
      expandedApprover?.role_title ??
      expandedApprover?.role ??
      ''
  ).trim();

  const rawDateRequired = String(raw?.date_required ?? raw?.dateRequired ?? '').trim();
  const cleanDateRequired = rawDateRequired ? rawDateRequired.slice(0, 10) : '';

  const rawCreated = String(raw?.created ?? raw?.createdAt ?? raw?.created_at ?? '').trim();
  const createdAt = rawCreated
    ? rawCreated.replace('T', ' ').slice(0, 16)
    : new Date().toISOString().replace('T', ' ').slice(0, 16);

  const refCode = String(
    raw?.requisition_no ??
      raw?.requisitionNo ??
      raw?.reference_code ??
      raw?.referenceCode ??
      (raw?.id ? `REQ-${String(raw.id).slice(-6).toUpperCase()}` : 'REQ-001')
  ).trim();

  const declineReason = String(
    raw?.decline_reason ??
      raw?.declineReason ??
      (status === 'Declined'
        ? raw?.approver_comment ??
          raw?.decision_comment ??
          raw?.approver_note ??
          raw?.approverNote ??
          raw?.reviewer_notes ??
          raw?.reviewerNotes ??
          raw?.remarks ??
          raw?.reason ??
          ''
        : '')
  ).trim();
  const cancelReason = String(
    raw?.cancel_reason ??
      raw?.cancelReason ??
      (status === 'Canceled'
        ? raw?.approver_comment ?? raw?.decision_comment ?? raw?.reason ?? ''
        : '')
  ).trim();
  const approverNote = String(
    raw?.approver_comment ??
      raw?.decision_comment ??
      raw?.approver_note ??
      raw?.approverNote ??
      raw?.reviewer_notes ??
      raw?.reviewerNotes ??
      raw?.review_note ??
      raw?.remarks ??
      raw?.comment ??
      declineReason ??
      ''
  ).trim();

  const rawLevel = Number(
    raw?.current_level ?? raw?.currentLevel ?? raw?.approval_level ?? raw?.level ?? 0
  );
  const rawStageText = String(raw?.stage || '').trim();
  const resolvedStage: RequisitionStage =
    status === 'Pending Approval' &&
    (rawStageText.toLowerCase() === 'level 1 approved' || rawLevel === 2)
      ? 'Level 1 Approved'
      : status;
  const resolvedLevel: 1 | 2 | 3 =
    status === 'Approved' ? 3 : resolvedStage === 'Level 1 Approved' || rawLevel === 2 ? 2 : 1;

  return {
    id: String(raw?.id || `req-${Date.now()}`),
    referenceCode: refCode,
    requisitionNo: refCode,
    requesterId: requesterId || undefined,
    requesterEmail: requesterEmail || undefined,
    requesterName,
    requesterRole,
    branchId: branchMeta.id,
    branchName: branchMeta.name,
    branch: branchMeta.name,
    caseRef: raw?.case_ref || raw?.caseRef || undefined,
    activityName,
    activityInfo,
    feeNoteStatus: String(raw?.fee_note_status ?? raw?.feeNoteStatus ?? '').trim(),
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
    assignedApproverName: assignedApproverName || undefined,
    assignedApproverRole: assignedApproverRole || undefined,
    logs: parseLogsField(raw?.logs),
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
    assignedApproverRole: input.assignedApproverRole,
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
  const nextStatus: RequisitionStatus =
    action === 'Approved'
      ? 'Approved'
      : action === 'Canceled'
      ? 'Canceled'
      : action === 'Declined' || action === 'Denied'
      ? 'Declined'
      : normalizeRequisitionStatus(req.status || req.stage);

  const newLog: ApprovalLogEntry = {
    id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    level: 1,
    action: nextStatus === 'Pending Approval' ? 'Reviewed' : nextStatus,
    actorName,
    actorRole,
    reason:
      cleanReason ||
      (nextStatus === 'Approved'
        ? 'Approved'
        : nextStatus === 'Canceled'
        ? 'Canceled'
        : ''),
    timestamp,
  };

  const updated: CashRequisitionItem = {
    ...req,
    stage: nextStatus,
    status: nextStatus,
    currentLevel: nextStatus === 'Approved' ? 3 : 1,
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
  'approver',
  'requester',
  'requester_id',
  'branch_id',
  'branch',
  'branch_name',
  'currency',
  'fee_note_status',
  'approver_name',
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

export async function fetchRequisitionsFromPocketBase(options?: {
  requesterId?: string;
  requesterEmail?: string;
}): Promise<CashRequisitionItem[] | null> {
  if (!isPocketBaseConfigured) return null;
  try {
    const queryAttempts: Array<{ sort?: string; expand?: string; filter?: string }> = [
      { sort: '-created', expand: 'requester,approver' },
      { sort: '-created', expand: 'requester' },
      { sort: '-created' },
      {},
    ];

    const authRecord = pb.authStore.record as Record<string, any> | null;
    const authId = String(options?.requesterId || authRecord?.id || '').trim();
    const authEmail = String(options?.requesterEmail || authRecord?.email || '')
      .trim()
      .toLowerCase();

    if (authId && isValidPocketBaseId(authId)) {
      const safeId = authId.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      queryAttempts.push({ sort: '-created', filter: `requester="${safeId}"` });
      queryAttempts.push({ filter: `requester="${safeId}"` });
      queryAttempts.push({ filter: `requester_id="${safeId}"` });
    }
    if (authEmail) {
      const safeEmail = authEmail.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      queryAttempts.push({ filter: `requester_email="${safeEmail}"` });
    }

    let resolvedData: any[] | null = null;
    for (const attempt of queryAttempts) {
      const res = await safePbGetFullList<any>('requisitions', {
        ...attempt,
        pageSize: 150,
        skipCache: true,
      });
      if (res.missingCollection) {
        return null;
      }
      if (!res.error) {
        resolvedData = res.data || [];
        break;
      }
    }

    if (resolvedData === null) {
      return null;
    }

    resolvedData.forEach(rememberPbStatusFromRecord);
    return resolvedData.map(normalizeRequisitionItem);
  } catch {
    return null;
  }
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
    String(input.requesterName || authRecord?.name || effUser?.name || 'Firm Staff').trim() ||
    'Firm Staff';
  const resolvedRequesterEmail = String(
    input.requesterEmail || authRecord?.email || effUser?.email || ''
  )
    .trim()
    .toLowerCase();
  const resolvedRequesterRole =
    String(input.requesterRole || authRecord?.role_title || effUser?.roleTitle || 'Staff').trim() ||
    'Staff';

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
    requester_name: resolvedRequesterName,
    requester_email: resolvedRequesterEmail,
    requester_role: resolvedRequesterRole,
  };

  if (requesterPbId) {
    workingPayload.requester = requesterPbId;
    workingPayload.requester_id = requesterPbId;
  }
  if (input.assignedApproverId && isValidPocketBaseId(input.assignedApproverId)) {
    workingPayload.approver = input.assignedApproverId;
  }
  if (input.assignedApproverName) {
    workingPayload.approver_name = input.assignedApproverName;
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
    const maxAttempts = orderedStatusCandidates.length + 12;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        record = await pb.collection('requisitions').create(workingPayload, {
          ...(useExpand ? { expand: 'requester,approver' } : {}),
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
      assignedApproverId:
        normalized.assignedApproverId || input.assignedApproverId || undefined,
      assignedApproverName:
        normalized.assignedApproverName && normalized.assignedApproverName !== 'Managing Partner'
          ? normalized.assignedApproverName
          : input.assignedApproverName || normalized.assignedApproverName,
      assignedApproverRole:
        normalized.assignedApproverRole || input.assignedApproverRole || undefined,
    };

    invalidatePbCache('pb:');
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

  const currentStatus = normalizeRequisitionStatus(req.status || req.stage);
  if (currentStatus !== 'Pending Approval') {
    return {
      ok: false,
      error: `Only Pending Approval requisitions can be updated (current status: ${currentStatus}).`,
    };
  }

  const now = new Date();
  const timestamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(
    now.getMinutes()
  ).padStart(2, '0')}`;

  const authRecord = pb.authStore.record as Record<string, any> | null;
  const newLog: ApprovalLogEntry = {
    id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    level: 1,
    action,
    actorName,
    actorRole,
    reason: cleanReason || (action === 'Approved' ? 'Approved' : 'Canceled'),
    timestamp,
  };

  const baseCandidates = PB_DECISION_STATUS_CANDIDATES[action];
  const cachedActionStatus = resolvedPbDecisionStatus[action];
  const orderedDecisionCandidates = cachedActionStatus
    ? [cachedActionStatus, ...baseCandidates.filter((c) => c !== cachedActionStatus)]
    : [...baseCandidates];

  let statusIndex = 0;
  let useExpand = true;

  const workingPayload: Record<string, any> = {
    status: orderedDecisionCandidates[0],
    approver_comment: cleanReason,
    decision_comment: cleanReason,
    decided_at: now.toISOString(),
    logs: [...(req.logs || []), newLog],
  };

  if (action === 'Declined') {
    workingPayload.decline_reason = cleanReason;
  }
  if (action === 'Canceled') {
    workingPayload.cancel_reason = cleanReason || 'Canceled';
  }
  if (authRecord?.id && isValidPocketBaseId(authRecord.id)) {
    workingPayload.decided_by = authRecord.id;
    if (action === 'Approved' || action === 'Declined') {
      workingPayload.approver = authRecord.id;
      workingPayload.approver_name = actorName;
      workingPayload.approver_role = actorRole;
    }
  }

  try {
    let record: any = null;
    let lastErr: any = null;
    const maxAttempts = orderedDecisionCandidates.length + 6;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        record = await pb.collection('requisitions').update(req.id, workingPayload, {
          ...(useExpand ? { expand: 'requester,approver' } : {}),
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
    return { ok: true, requisition: normalizeRequisitionItem(record) };
  } catch (err: any) {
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
  email?: string | null;
  name?: string | null;
  aliases?: Array<string | null | undefined>;
}

export function requisitionBelongsToStaff(
  req: CashRequisitionItem,
  staff: RequisitionStaffIdentity
): boolean {
  const reqId = String(req.requesterId || '').trim().toLowerCase();
  const staffIdCandidates = [staff.id, staff.employeeId, staff.userId]
    .map((v) => String(v || '').trim().toLowerCase())
    .filter(Boolean);

  if (reqId && staffIdCandidates.includes(reqId)) {
    return true;
  }

  const reqEmail = String(req.requesterEmail || '').trim().toLowerCase();
  const staffEmail = String(staff.email || '').trim().toLowerCase();
  if (reqEmail && staffEmail && reqEmail === staffEmail) {
    return true;
  }

  const reqName = normalizeIdentityToken(req.requesterName);
  if (!reqName || reqName === 'firm staff') return false;

  const staffNameCandidates = [staff.name, ...(Array.isArray(staff.aliases) ? staff.aliases : [])]
    .map((n) => normalizeIdentityToken(n))
    .filter(Boolean);

  for (const staffName of staffNameCandidates) {
    if (reqName === staffName) return true;

    const reqParts = reqName.split(' ').filter((p) => p.length > 1);
    const staffParts = staffName.split(' ').filter((p) => p.length > 1);
    if (reqParts.length >= 2 && staffParts.length >= 2) {
      const overlap = reqParts.filter((p) => staffParts.includes(p));
      if (overlap.length >= 2) return true;
    }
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
        actorName: req.assignedApproverName || 'Approver',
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
      stageSummary: 'Approved',
      nextActionLabel: 'Approved',
      isComplete: true,
      isDenied: false,
      latestApproverNote,
      lastActorName: latestLog?.actorName || req.assignedApproverName,
      lastActorRole: latestLog?.actorRole || req.assignedApproverRole,
      lastTimestamp: latestLog?.timestamp,
      lastReason: latestLog?.reason || req.approverNote,
    };
  }

  if (status === 'Declined') {
    return {
      stepNumber: req.currentLevel === 2 ? 2 : 1,
      totalSteps: 2,
      levelLabel: 'Declined',
      statusLabel: 'Declined',
      stageSummary: 'Declined',
      nextActionLabel: 'Declined',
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
      totalSteps: 2,
      levelLabel: 'Canceled',
      statusLabel: 'Canceled',
      stageSummary: 'Canceled',
      nextActionLabel: 'Canceled',
      isComplete: false,
      isDenied: false,
      latestApproverNote,
      lastActorName: latestLog?.actorName,
      lastActorRole: latestLog?.actorRole,
      lastTimestamp: latestLog?.timestamp,
      lastReason: req.cancelReason || latestLog?.reason,
    };
  }

  if (req.stage === 'Level 1 Approved' || req.currentLevel === 2) {
    return {
      stepNumber: 2,
      totalSteps: 2,
      levelLabel: 'Level 2 Approval',
      statusLabel: 'Pending Approval',
      stageSummary: `Level 1 Approved · Awaiting ${req.assignedApproverName || 'Managing Partner'}`,
      nextActionLabel: `Assigned to ${req.assignedApproverName || 'Managing Partner'}`,
      isComplete: false,
      isDenied: false,
      latestApproverNote,
      lastActorName: latestLog?.actorName,
      lastActorRole: latestLog?.actorRole,
      lastTimestamp: latestLog?.timestamp,
      lastReason: latestLog?.reason || req.approverNote,
    };
  }

  return {
    stepNumber: 1,
    totalSteps: 2,
    levelLabel: 'Approval Process',
    statusLabel: 'Pending Approval',
    stageSummary: `Pending Approval · ${req.assignedApproverName || 'Managing Partner'}`,
    nextActionLabel: `Assigned to ${req.assignedApproverName || 'Managing Partner'}`,
    isComplete: false,
    isDenied: false,
    latestApproverNote,
    lastActorName: latestLog?.actorName,
    lastActorRole: latestLog?.actorRole,
    lastTimestamp: latestLog?.timestamp,
    lastReason: latestLog?.reason || req.approverNote,
  };
}
