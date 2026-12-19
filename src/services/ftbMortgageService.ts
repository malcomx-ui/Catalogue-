import {
  pb,
  isMissingCollectionError,
  clearCollectionMissing,
  formatPocketBaseError,
  safePbGetFullList,
  safePbGetPage,
  escapePbFilterValue,
  isValidPocketBaseId,
  cachedPbRequest,
  invalidatePbCache,
  getPbAuthToken,
} from '../lib/pocketbase';
import {
  getEffectiveUser,
  canModifyFtbOrOpbMortgages,
  hasBuiltInMortgageViewAccess,
  isBranchScopedMortgageViewer,
  doesMortgageRecordMatchAssignedBranch,
  resolveBranchMeta,
} from '../lib/supabase';
import {
  MortgageAccessService,
  hasEffectiveMortgageBankAccess,
} from './mortgageAccessService';
import { showCleanMessage } from '../utils/notification';
import {
  PRN_PAYMENT_STATUS_OPTIONS,
  PrnPaymentStatus,
  canonicalizeBankBranch,
  derivePeriodFromInstructionDate,
  extractAvailableMortgageYears,
  extractDistinctBankBranches,
  extractDistinctMkOffices,
  extractExplicitRecordPrnStatus,
  extractRecordPrnStatus,
  matchesBankBranchFilter,
  matchesMkOfficeFilter,
  matchesMortgagePeriodFilters,
  matchesPaymentStatusPrnFilter,
  mergeDistinctBankBranches,
  normalizeBankBranchLabel,
  normalizeCanonicalMonthName,
  normalizePrnPaymentStatus,
  parseInstructionIsoDate,
} from '../utils/mortgagePeriod';
import {
  MortgageDuplicateMatch,
  createMortgageDuplicateIndex,
  extractNormalizedPrnTokens,
  findMortgageDuplicate,
  formatMortgageDuplicateMessage,
  isPlaceholderPrn,
  mergeMissingMortgageFields,
  resolveEffectivePrnStatus,
} from '../utils/mortgageDuplicate';

import {
  MortgagePaymentHistoryEntry,
  computeDueBalance,
  deriveMortgagePaymentStatus,
  normalizePaymentHistory,
} from '../utils/mortgagePayment';
import {
  MortgageFileLifecycleStatus,
  MortgageLifecycleEvent,
  MortgageLifecycleFilter,
  createLifecycleEventId,
  extractMortgageLifecycleState,
  matchesMortgageLifecycleFilter,
  normalizeMortgageLifecycleFilter,
  normalizeMortgageLifecycleStatus,
  sanitizeSettlementPayload,
} from '../utils/mortgageLifecycle';
import {
  canMarkMortgageSettled,
  canReopenSettledMortgage,
} from '../utils/permissions';

export {
  PRN_PAYMENT_STATUS_OPTIONS,
  normalizePrnPaymentStatus,
  extractExplicitRecordPrnStatus,
  extractRecordPrnStatus,
  resolveEffectivePrnStatus,
  computeDueBalance,
  normalizeMortgageLifecycleStatus,
  extractMortgageLifecycleState,
};
export type {
  PrnPaymentStatus,
  MortgagePaymentHistoryEntry,
  MortgageFileLifecycleStatus,
  MortgageLifecycleEvent,
  MortgageLifecycleFilter,
};

async function ensureFtbViewAuthorized(effectiveUser: any): Promise<boolean> {
  if (!effectiveUser) return false;
  if (hasBuiltInMortgageViewAccess(effectiveUser)) return true;
  if (hasEffectiveMortgageBankAccess(effectiveUser, 'Finance Trust')) return true;
  const status = await MortgageAccessService.checkMyAccess(effectiveUser);
  return Boolean(status.hasViewAccess && status.approvedBanks.includes('Finance Trust'));
}

export const FTB_MORTGAGES_COLLECTION = 'ftb_mortgages';
export const FTB_MORTGAGES_API_BASE = '/api/ftb-mortgages';
export const FTB_BANK_NAME = 'Finance Trust';

export const FTB_LOCAL_STORAGE_KEY = 'mk_ftb_mortgages_cache_v1';
const FTB_BANK_BRANCHES_STORAGE_KEY = 'mk_ftb_bank_branches_v1';
const missingFtbCollections = new Set<string>();

function readSavedFtbBankBranches(): string[] {
  try {
    const raw = localStorage.getItem(FTB_BANK_BRANCHES_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    const fromStorage = Array.isArray(parsed) ? parsed : [];
    const fromRecords = readLocalFtbMortgages().map((r) => r?.bank_branch_station);
    return mergeDistinctBankBranches(fromStorage, fromRecords);
  } catch {
    return [];
  }
}

function rememberFtbBankBranches(candidates: Array<string | null | undefined>): string[] {
  const merged = mergeDistinctBankBranches(readSavedFtbBankBranches(), candidates);
  try {
    localStorage.setItem(FTB_BANK_BRANCHES_STORAGE_KEY, JSON.stringify(merged));
  } catch {
    // ignore storage quota
  }
  return merged;
}

export const FTB_STATUS_OPTIONS = [
  { value: 'Active', label: 'Active' },
  { value: 'Processing', label: 'Processing' },
  { value: 'Completed', label: 'Completed' },
  { value: 'Pending Valuation', label: 'Pending Valuation' },
  { value: 'On Hold', label: 'On Hold' },
  { value: 'Under Preparation', label: 'Under Preparation' },
  { value: 'Sent for Registration', label: 'Sent for Registration' },
  { value: 'Registered', label: 'Registered (Custody Safe)' },
  { value: 'Pending Release', label: 'Pending Release' },
  { value: 'Discharged', label: 'Discharged' },
] as const;

const VALID_FTB_STATUSES = new Set<string>(FTB_STATUS_OPTIONS.map((o) => o.value));

export function normalizeFtbStatus(rawStatus?: any, hasReturnDate = false): string {
  const raw = String(rawStatus ?? '').trim();
  if (!raw) return hasReturnDate ? 'Completed' : 'Active';
  if (VALID_FTB_STATUSES.has(raw)) return raw;
  const firstSegment = raw.split(/[\/|,;]+/)[0].trim().toLowerCase();
  const matched = FTB_STATUS_OPTIONS.find((opt) => opt.value.toLowerCase() === firstSegment);
  if (matched) return matched.value;
  const fullLower = raw.toLowerCase();
  if (fullLower.includes('discharg')) return 'Discharged';
  if (fullLower.includes('complet') || fullLower.includes('return')) return 'Completed';
  if (fullLower.includes('sent')) return 'Sent for Registration';
  if (fullLower.includes('regist')) return 'Registered';
  if (fullLower.includes('release')) return 'Pending Release';
  if (fullLower.includes('valuat')) return 'Pending Valuation';
  if (fullLower.includes('hold')) return 'On Hold';
  if (fullLower.includes('prepar')) return 'Under Preparation';
  if (fullLower.includes('process')) return 'Processing';
  return hasReturnDate ? 'Completed' : 'Active';
}

function expandScientificNotationString(input: string): string {
  const match = input.match(/^([+-]?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/);
  if (!match) return input;
  const sign = match[1] === '-' ? '-' : '';
  const intPart = match[2];
  const fracPart = match[3] || '';
  const exp = parseInt(match[4], 10);
  if (!Number.isFinite(exp) || Math.abs(exp) > 100) return input;
  const digits = intPart + fracPart;
  const decimalPos = intPart.length + exp;
  if (decimalPos <= 0) {
    const decimals = `${'0'.repeat(Math.abs(decimalPos))}${digits}`.replace(/0+$/, '');
    return decimals ? `${sign}0.${decimals}` : '0';
  }
  if (decimalPos >= digits.length) {
    return `${sign}${digits}${'0'.repeat(decimalPos - digits.length)}`;
  }
  const left = digits.slice(0, decimalPos);
  const right = digits.slice(decimalPos).replace(/0+$/, '');
  return right ? `${sign}${left}.${right}` : `${sign}${left}`;
}

export function formatExactFtbPrn(raw: any): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return '';
    if (Math.abs(raw) < 1e21 && Number.isInteger(raw)) {
      return raw.toFixed(0);
    }
    return expandScientificNotationString(String(raw));
  }
  const cleaned = String(raw).replace(/\u00a0/g, ' ').trim();
  if (!cleaned) return '';
  if (/^[+-]?\d+(?:\.\d+)?[eE][+-]?\d+$/.test(cleaned)) {
    return expandScientificNotationString(cleaned);
  }
  if (/^\d+\.0+$/.test(cleaned)) {
    return cleaned.replace(/\.0+$/, '');
  }
  return cleaned;
}

export function splitFtbPrns(raw: any): string[] {
  if (isPlaceholderPrn(raw)) return [];
  if (typeof raw === 'number') {
    const single = formatExactFtbPrn(raw);
    return single && !isPlaceholderPrn(single) ? [single] : [];
  }
  const str = String(raw).replace(/\u00a0/g, ' ').trim();
  if (!str || isPlaceholderPrn(str)) return [];
  const sanitized = str.replace(/(^|[/,;\n\s])n\s*\/\s*a(?=$|[/,;\n\s])/gi, '$1');
  if (!sanitized.includes('/')) {
    const single = formatExactFtbPrn(sanitized);
    return single && !isPlaceholderPrn(single) ? [single] : [];
  }
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const segment of sanitized.split('/')) {
    const formatted = formatExactFtbPrn(segment);
    if (!formatted || isPlaceholderPrn(formatted)) continue;
    const key = formatted.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      parts.push(formatted);
    }
  }
  return parts;
}

export function normalizeFtbPrnString(raw: any): string {
  const parts = splitFtbPrns(raw);
  return parts.join(' / ');
}

export function validateFtbRequiredFields(raw: Record<string, any>): {
  prn: string;
  borrower_name: string;
  errors: string[];
  fieldErrors: { prn?: string; borrower_name?: string };
} {
  const borrower_name = String(raw?.borrower_name ?? raw?.client_name ?? '').trim();
  const prn = normalizeFtbPrnString(raw?.prn ?? '');
  const errors: string[] = [];
  const fieldErrors: { prn?: string; borrower_name?: string } = {};
  if (!borrower_name) {
    fieldErrors.borrower_name = 'Client / Borrower Name is required.';
    errors.push(fieldErrors.borrower_name);
  }
  return { prn, borrower_name, errors, fieldErrors };
}

export interface FtbMortgageRecord {
  id: string;
  bank_name: string;
  client_bank_name: string;
  record_year: number;
  month_sheet: string;
  date_of_instruction?: string;
  date_of_receipt: string;
  bank_branch_station: string;
  firm_branch_station: string;
  branch_id: string;
  branch_name: string;
  prn: string;
  borrower_name: string;
  property_description: string;
  loan_amount: number;
  status: string;
  prn_status?: PrnPaymentStatus;
  payment_status_prn?: PrnPaymentStatus;
  stamp_duty: number;
  extra_copies: number;
  registration_fee: number;
  other_fees: number;
  bank_charges: number;
  transport: number;
  total_disbursements: number;
  legal_fees: number;
  vat_18: number;
  grand_total: number;
  amount_paid: number;
  due_balance: number;
  status_of_payment?: string;
  file_lifecycle_status: MortgageFileLifecycleStatus;
  settled_date?: string;
  settlement_ref?: string;
  settled_by?: string;
  date_of_payment: string;
  date_of_return: string;
  comments: string;
  department?: string;
  assigned_lawyer_name?: string;
  assigned_lawyer_id?: string;
  metadata?: Record<string, any>;
  created_at?: string;
  updated_at?: string;
  [key: string]: any;
}

const isValidPbId = (val?: string | null): boolean => isValidPocketBaseId(val);
const toNum = (val: any): number => {
  if (val === null || val === undefined || val === '') return 0;
  const n = typeof val === 'number' ? val : parseFloat(String(val).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : 0;
};

async function buildFtbAuthHeaders(userProfile?: any): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const effectiveUser = getEffectiveUser(userProfile);
  if (effectiveUser?.id) headers['x-user-id'] = String(effectiveUser.id);
  if (effectiveUser?.email) headers['x-user-email'] = String(effectiveUser.email);
  if (effectiveUser?.name) headers['x-user-name'] = String(effectiveUser.name);
  if (effectiveUser?.roleId || effectiveUser?.role) {
    headers['x-user-role'] = String(effectiveUser.roleId || effectiveUser.role);
  }
  if (effectiveUser?.branchId) headers['x-user-branch-id'] = String(effectiveUser.branchId);
  try {
    const token = getPbAuthToken();
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
  } catch {
    // ignore
  }
  return headers;
}

function readLocalFtbMortgages(): FtbMortgageRecord[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(FTB_LOCAL_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalFtbMortgages(items: FtbMortgageRecord[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (items.length > 400) {
      window.localStorage.removeItem(FTB_LOCAL_STORAGE_KEY);
      return;
    }
    window.localStorage.setItem(FTB_LOCAL_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // ignore storage quota errors
  }
}

function upsertLocalFtbMortgage(record: FtbMortgageRecord): FtbMortgageRecord {
  const existing = readLocalFtbMortgages();
  const idx = existing.findIndex((item) => String(item.id) === String(record.id));
  if (idx >= 0) {
    existing[idx] = { ...existing[idx], ...record };
  } else {
    existing.unshift(record);
  }
  writeLocalFtbMortgages(existing);
  return record;
}

function upsertLocalFtbBatch(records: FtbMortgageRecord[]): void {
  if (!Array.isArray(records) || records.length === 0) return;
  const existing = readLocalFtbMortgages();
  const byId = new Map<string, FtbMortgageRecord>();
  existing.forEach((item) => {
    if (item?.id) byId.set(String(item.id), item);
  });
  records.forEach((rec) => {
    if (!rec?.id) return;
    const prev = byId.get(String(rec.id));
    byId.set(String(rec.id), prev ? { ...prev, ...rec } : rec);
  });
  writeLocalFtbMortgages(Array.from(byId.values()));
}

function deleteLocalFtbMortgage(id: string): void {
  const filtered = readLocalFtbMortgages().filter((item) => String(item.id) !== String(id));
  writeLocalFtbMortgages(filtered);
}

export function removeLocalFtbMortgageCacheById(id: string): void {
  if (!id) return;
  deleteLocalFtbMortgage(id);
}

function parseMetaObj(raw: any): Record<string, any> {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  return typeof raw === 'object' ? { ...raw } : {};
}

export function normalizeFtbRecord(raw: any): FtbMortgageRecord {
  const meta = parseMetaObj(raw?.metadata);
  const created = raw?.created_at || raw?.created || new Date().toISOString();
  const updated = raw?.updated_at || raw?.updated || created;

  const dateOfReturn = String(raw?.date_of_return ?? meta.date_of_return ?? '').trim();
  const stampDuty = toNum(raw?.stamp_duty ?? meta.stamp_duty);
  const extraCopies = toNum(raw?.extra_copies ?? meta.extra_copies);
  const registrationFee = toNum(raw?.registration_fee ?? meta.registration_fee);
  const otherFees = toNum(raw?.other_fees ?? meta.other_fees);
  const bankCharges = toNum(raw?.bank_charges ?? meta.bank_charges);
  const transport = toNum(raw?.transport ?? meta.transport);
  const computedDisb = stampDuty + extraCopies + registrationFee + otherFees + bankCharges + transport;
  const hasRawTotalDisb =
    raw?.total_disbursements !== undefined &&
    raw?.total_disbursements !== null &&
    raw?.total_disbursements !== '';
  const hasMetaTotalDisb =
    meta.total_disbursements !== undefined &&
    meta.total_disbursements !== null &&
    meta.total_disbursements !== '';
  const explicitTotalDisb = hasRawTotalDisb
    ? toNum(raw.total_disbursements)
    : hasMetaTotalDisb
      ? toNum(meta.total_disbursements)
      : null;
  const totalDisbursements =
    explicitTotalDisb !== null && (explicitTotalDisb > 0 || computedDisb === 0)
      ? explicitTotalDisb
      : computedDisb;
  const legalFees = toNum(raw?.legal_fees ?? meta.legal_fees);
  const vat18 =
    raw?.vat_18 !== undefined || meta.vat_18 !== undefined
      ? toNum(raw?.vat_18 ?? meta.vat_18)
      : Math.round(legalFees * 0.18);
  const grandTotal =
    raw?.grand_total !== undefined || meta.grand_total !== undefined
      ? toNum(raw?.grand_total ?? meta.grand_total)
      : totalDisbursements + legalFees + vat18;

  const firmBranch = String(
    raw?.firm_branch_station ?? meta.firm_branch_station ?? raw?.branch_name ?? meta.branch_name ?? ''
  ).trim();
  const prn = normalizeFtbPrnString(raw?.prn ?? meta.prn ?? '');
  const borrowerName = String(
    raw?.borrower_name ?? meta.borrower_name ?? raw?.client_name ?? meta.client_name ?? ''
  ).trim();

  const dateOfInstruction = String(
    raw?.date_of_instruction ??
      raw?.date_of_instructions ??
      raw?.instruction_date ??
      meta.date_of_instruction ??
      raw?.date_of_receipt ??
      meta.date_of_receipt ??
      ''
  ).trim();
  const dateOfReceipt = String(
    raw?.date_of_receipt ?? meta.date_of_receipt ?? dateOfInstruction
  ).trim();
  const derivedPeriod = derivePeriodFromInstructionDate(
    dateOfInstruction,
    dateOfReceipt,
    raw?.month_sheet ?? meta.month_sheet,
    raw?.record_year ?? meta.record_year
  );
  const yearVal =
    derivedPeriod.record_year ||
    (created ? new Date(created).getFullYear() : new Date().getFullYear());

  const amountPaid = toNum(raw?.amount_paid ?? meta.amount_paid);
  const dueBalance = computeDueBalance(grandTotal, amountPaid);
  const dateOfPayment = String(raw?.date_of_payment ?? meta.date_of_payment ?? '').trim();
  const statusOfPayment = deriveMortgagePaymentStatus(
    amountPaid,
    grandTotal,
    raw?.status_of_payment ?? meta.status_of_payment,
    dateOfPayment
  );
  const paymentHistory = normalizePaymentHistory(
    meta.payment_history ?? raw?.payment_history,
    grandTotal,
    amountPaid
  );
  const lifecycle = extractMortgageLifecycleState({ ...raw, metadata: meta });
  const normalizedMeta: Record<string, any> = {
    ...meta,
    due_balance: dueBalance,
    status_of_payment: statusOfPayment,
    file_lifecycle_status: lifecycle.file_lifecycle_status,
    settled_date: lifecycle.settled_date,
    settlement_ref: lifecycle.settlement_ref,
    settled_by: lifecycle.settled_by,
    ...(lifecycle.lifecycle_history.length > 0 ? { lifecycle_history: lifecycle.lifecycle_history } : {}),
    ...(paymentHistory.length > 0 ? { payment_history: paymentHistory } : {}),
  };

  return {
    ...meta,
    ...raw,
    id: String(raw?.id || ''),
    bank_name: FTB_BANK_NAME,
    client_bank_name: FTB_BANK_NAME,
    record_year: yearVal,
    month_sheet: derivedPeriod.month_sheet,
    date_of_instruction: dateOfInstruction,
    date_of_receipt: dateOfReceipt,
    bank_branch_station: normalizeBankBranchLabel(
      raw?.bank_branch_station ?? meta.bank_branch_station
    ),
    firm_branch_station: firmBranch,
    branch_id: String(raw?.branch_id ?? meta.branch_id ?? '').trim(),
    branch_name: String(raw?.branch_name ?? meta.branch_name ?? firmBranch).trim(),
    prn,
    borrower_name: borrowerName,
    property_description: String(
      raw?.property_description ?? meta.property_description ?? ''
    ).trim(),
    loan_amount: toNum(raw?.loan_amount ?? meta.loan_amount),
    status: normalizeFtbStatus(raw?.status ?? meta.status, Boolean(dateOfReturn)),
    prn_status: resolveEffectivePrnStatus(
      prn,
      raw?.prn_status ||
        raw?.PRN_Status ||
        raw?.payment_status_prn ||
        meta.prn_status ||
        meta.PRN_Status ||
        meta.payment_status_prn
    ),
    stamp_duty: stampDuty,
    extra_copies: extraCopies,
    registration_fee: registrationFee,
    other_fees: otherFees,
    bank_charges: bankCharges,
    transport,
    total_disbursements: totalDisbursements,
    legal_fees: legalFees,
    vat_18: vat18,
    grand_total: grandTotal,
    amount_paid: amountPaid,
    due_balance: dueBalance,
    status_of_payment: statusOfPayment,
    file_lifecycle_status: lifecycle.file_lifecycle_status,
    settled_date: lifecycle.settled_date,
    settlement_ref: lifecycle.settlement_ref,
    settled_by: lifecycle.settled_by,
    date_of_payment: dateOfPayment,
    date_of_return: dateOfReturn,
    comments: String(raw?.comments ?? meta.comments ?? '').trim(),
    department: String(raw?.department ?? meta.department ?? 'Banking & Securities').trim(),
    assigned_lawyer_name: String(raw?.assigned_lawyer_name ?? meta.assigned_lawyer_name ?? '').trim(),
    assigned_lawyer_id: String(raw?.assigned_lawyer_id ?? meta.assigned_lawyer_id ?? '').trim(),
    metadata: normalizedMeta,
    created_at: created,
    updated_at: updated,
  };
}

function buildFtbPbPayload(record: Record<string, any>): Record<string, any> {
  const norm = normalizeFtbRecord(record);
  const existingMeta = parseMetaObj(record?.metadata);
  const {
    payment_status_prn: _ignoredLegacyPrnStatus,
    PRN_Status: _ignoredCapPrnStatus,
    ...cleanMeta
  } = existingMeta;
  const structuredFields = {
    bank_name: FTB_BANK_NAME,
    record_year: norm.record_year,
    month_sheet: norm.month_sheet,
    date_of_instruction: norm.date_of_instruction || norm.date_of_receipt || '',
    date_of_receipt: norm.date_of_receipt || norm.date_of_instruction || '',
    bank_branch_station: norm.bank_branch_station,
    firm_branch_station: norm.firm_branch_station,
    branch_id: norm.branch_id,
    branch_name: norm.branch_name,
    prn: norm.prn,
    borrower_name: norm.borrower_name,
    property_description: norm.property_description,
    loan_amount: norm.loan_amount,
    status: norm.status,
    prn_status: norm.prn_status || '',
    stamp_duty: norm.stamp_duty,
    extra_copies: norm.extra_copies,
    registration_fee: norm.registration_fee,
    other_fees: norm.other_fees,
    bank_charges: norm.bank_charges,
    transport: norm.transport,
    total_disbursements: norm.total_disbursements,
    legal_fees: norm.legal_fees,
    vat_18: norm.vat_18,
    grand_total: norm.grand_total,
    amount_paid: norm.amount_paid,
    due_balance: norm.due_balance,
    file_lifecycle_status: normalizeMortgageLifecycleStatus(norm.file_lifecycle_status),
    settled_date: norm.settled_date || '',
    settlement_ref: norm.settlement_ref || '',
    settled_by: norm.settled_by || '',
    date_of_payment: norm.date_of_payment,
    date_of_return: norm.date_of_return,
    comments: norm.comments,
    department: norm.department || 'Banking & Securities',
    assigned_lawyer_name: norm.assigned_lawyer_name || '',
    assigned_lawyer_id: norm.assigned_lawyer_id || '',
  };

  const normalizedHistory = normalizePaymentHistory(
    existingMeta.payment_history ?? record?.payment_history ?? norm.metadata?.payment_history,
    norm.grand_total,
    norm.amount_paid
  );
  const lifecycleState = extractMortgageLifecycleState({
    ...norm,
    metadata: { ...cleanMeta, ...(norm.metadata || {}) },
  });

  return {
    ...structuredFields,
    metadata: {
      ...cleanMeta,
      ...structuredFields,
      status_of_payment: norm.status_of_payment,
      payment_history: normalizedHistory,
      lifecycle_history: lifecycleState.lifecycle_history,
    },
  };
}

const FTB_CORE_REQUIRED_PB_FIELDS = new Set(['borrower_name', 'branch_id', 'status']);

async function safeFtbPbMutation(
  operation: 'create' | 'update',
  payload: Record<string, any>,
  recordId?: string
): Promise<{
  data: any | null;
  error: { message: string; missingCollection?: boolean; superuserRestricted?: boolean } | null;
}> {
  const attemptBody: Record<string, any> = { ...payload };
  let lastErr: any = null;

  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      const saved =
        operation === 'update' && recordId
          ? await pb.collection(FTB_MORTGAGES_COLLECTION).update(recordId, attemptBody, { requestKey: null })
          : await pb.collection(FTB_MORTGAGES_COLLECTION).create(attemptBody, { requestKey: null });
      missingFtbCollections.delete(FTB_MORTGAGES_COLLECTION);
      clearCollectionMissing(FTB_MORTGAGES_COLLECTION);
      return { data: saved, error: null };
    } catch (err: any) {
      lastErr = err;
      if (isMissingCollectionError(err)) {
        missingFtbCollections.add(FTB_MORTGAGES_COLLECTION);
        return {
          data: null,
          error: {
            message:
              'Collection ftb_mortgages has not been created in the central database yet. Your entry was saved to the firm register; create the ftb_mortgages collection in the central database to enable cross-computer sync.',
            missingCollection: true,
          },
        };
      }
      const rawErrLower = String(err?.response?.message || err?.message || '').toLowerCase();
      if (Number(err?.status) === 403 && rawErrLower.includes('only superusers can perform this action')) {
        return {
          data: null,
          error: {
            message:
              'Collection ftb_mortgages API rules are currently locked to Superusers only in the central database. Saved to the firm register; unlock the 5 ftb_mortgages API rules (@request.auth.id != "") in the central database to enable cross-computer sync.',
            superuserRestricted: true,
          },
        };
      }
      const fieldErrors = err?.response?.data || err?.data?.data;
      if (err?.status === 400 && fieldErrors && typeof fieldErrors === 'object') {
        const badKeys = Object.keys(fieldErrors);
        if (
          fieldErrors.prn &&
          String(fieldErrors.prn?.code || '').toLowerCase() === 'validation_required'
        ) {
          return {
            data: null,
            error: {
              message:
                'PocketBase collection ftb_mortgages currently requires a non-empty PRN. Uncheck "Nonempty" on the prn field in PocketBase Admin (https://pb.mkadvocates.ug/_/) to save records with a blank PRN.',
            },
          };
        }
        const hasCoreValidationErr = badKeys.some((k) => FTB_CORE_REQUIRED_PB_FIELDS.has(k));
        if (hasCoreValidationErr) {
          break;
        }
        let pruned = false;
        for (const k of badKeys) {
          if (k === 'prn') continue;
          if (k in attemptBody) {
            delete attemptBody[k];
            pruned = true;
          }
        }
        if (pruned && Object.keys(attemptBody).length > 0) {
          continue;
        }
      }
      break;
    }
  }

  return {
    data: null,
    error: { message: formatPocketBaseError(lastErr, 'Failed to write to ftb_mortgages.') },
  };
}

// Slim field projections excluding heavy `metadata` JSON blob for list/page/summary queries
export const FTB_LIST_FIELDS =
  'id,bank_name,record_year,month_sheet,date_of_instruction,date_of_receipt,bank_branch_station,firm_branch_station,branch_id,branch_name,prn,borrower_name,property_description,loan_amount,status,prn_status,stamp_duty,extra_copies,registration_fee,other_fees,bank_charges,transport,total_disbursements,legal_fees,vat_18,grand_total,amount_paid,due_balance,file_lifecycle_status,settled_date,settlement_ref,settled_by,date_of_payment,date_of_return,comments,department,assigned_lawyer_name,assigned_lawyer_id,created,updated';

export const FTB_SUMMARY_FIELDS =
  'id,loan_amount,file_lifecycle_status,record_year,month_sheet,date_of_instruction,date_of_receipt,bank_branch_station,firm_branch_station,branch_id,branch_name,prn,prn_status,created,updated';

export const FTB_PREVIEW_MINIMAL_FIELDS =
  'id,borrower_name,property_description,prn,prn_status,updated';

export interface FtbPreviewMinimalRecord {
  id: string;
  borrower_name: string;
  property_description: string;
  prn: string;
  prn_status: PrnPaymentStatus;
  updated: string;
}

const FTB_DUPLICATE_FIELDS = 'id,borrower_name,property_description,prn,prn_status';

const FTB_SWR_SESSION_KEY = 'mk_ftb_swr_pages_v2';
const FTB_SWR_TTL_MS = 60_000;
const FTB_SWR_MAX_MEMORY_ENTRIES = 40;
const FTB_SWR_MAX_SESSION_ENTRIES = 8;

const FTB_MONTH_TO_NUM: Record<string, string> = {
  January: '01',
  February: '02',
  March: '03',
  April: '04',
  May: '05',
  June: '06',
  July: '07',
  August: '08',
  September: '09',
  October: '10',
  November: '11',
  December: '12',
};

export interface FtbMortgagesPageResult {
  data: FtbMortgageRecord[];
  count: number;
  page: number;
  pageSize: number;
  totalLoan: number;
  activeCount?: number;
  settledCount?: number;
  activeTotalLoan?: number;
  settledTotalLoan?: number;
  allRecordIds: string[];
  availableYears?: number[];
  availableMkOffices?: string[];
  availableBankBranches?: string[];
}

export interface FtbCollectionSyncInfo {
  ok: boolean;
  changed: boolean;
  totalItems: number;
  latestId: string;
  latestUpdated: string;
  watermark: string;
}

interface FtbSwrEntry {
  value: FtbMortgagesPageResult;
  storedAt: number;
}

const ftbPageSwrMemoryCache = new Map<string, FtbSwrEntry>();
let lastKnownFtbWatermark: {
  totalItems: number;
  latestId: string;
  latestUpdated: string;
  watermark: string;
  checkedAt: number;
} | null = null;

function readFtbSwrSessionStore(): Record<string, FtbSwrEntry> {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return {};
    const raw = window.sessionStorage.getItem(FTB_SWR_SESSION_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeFtbSwrSessionStore(store: Record<string, FtbSwrEntry>): void {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    const entries = Object.entries(store)
      .sort((a, b) => (b[1]?.storedAt || 0) - (a[1]?.storedAt || 0))
      .slice(0, FTB_SWR_MAX_SESSION_ENTRIES);
    if (entries.length === 0) {
      window.sessionStorage.removeItem(FTB_SWR_SESSION_KEY);
      return;
    }
    window.sessionStorage.setItem(FTB_SWR_SESSION_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // ignore sessionStorage quota errors
  }
}

function getFtbSwrCacheEntry(cacheKey: string): FtbMortgagesPageResult | null {
  const now = Date.now();
  const mem = ftbPageSwrMemoryCache.get(cacheKey);
  if (mem) {
    if (now - mem.storedAt <= FTB_SWR_TTL_MS) {
      return mem.value;
    }
    ftbPageSwrMemoryCache.delete(cacheKey);
  }
  const sessionStore = readFtbSwrSessionStore();
  const sess = sessionStore[cacheKey];
  if (sess && now - sess.storedAt <= FTB_SWR_TTL_MS && sess.value) {
    ftbPageSwrMemoryCache.set(cacheKey, sess);
    return sess.value;
  }
  return null;
}

function setFtbSwrCacheEntry(cacheKey: string, value: FtbMortgagesPageResult): void {
  const entry: FtbSwrEntry = { value, storedAt: Date.now() };
  ftbPageSwrMemoryCache.set(cacheKey, entry);
  if (ftbPageSwrMemoryCache.size > FTB_SWR_MAX_MEMORY_ENTRIES) {
    const oldestKey = ftbPageSwrMemoryCache.keys().next().value;
    if (oldestKey) ftbPageSwrMemoryCache.delete(oldestKey);
  }
  const sessionStore = readFtbSwrSessionStore();
  // Keep session payload compact by omitting giant allRecordIds arrays
  sessionStore[cacheKey] = {
    storedAt: entry.storedAt,
    value: {
      ...value,
      allRecordIds: value.allRecordIds.length <= 200 ? value.allRecordIds : [],
    },
  };
  writeFtbSwrSessionStore(sessionStore);
}

export function pruneRecordFromFtbSwrCache(recordId: string): void {
  const targetId = String(recordId || '').trim();
  if (!targetId) return;
  lastKnownFtbWatermark = null;
  for (const [key, entry] of ftbPageSwrMemoryCache.entries()) {
    const prevRows = entry.value.data || [];
    const removedRow = prevRows.find((r) => String(r.id) === targetId);
    const hadId = Boolean(removedRow) || (entry.value.allRecordIds || []).includes(targetId);
    if (hadId) {
      const nextRows = prevRows.filter((r) => String(r.id) !== targetId);
      const removedLoan = Number(removedRow?.loan_amount ?? removedRow?.facility_amount ?? 0) || 0;
      ftbPageSwrMemoryCache.set(key, {
        storedAt: entry.storedAt,
        value: {
          ...entry.value,
          data: nextRows,
          count: Math.max(0, entry.value.count - 1),
          totalLoan: Math.max(0, entry.value.totalLoan - removedLoan),
          allRecordIds: (entry.value.allRecordIds || []).filter((id) => id !== targetId),
        },
      });
    }
  }
  const sessionStore = readFtbSwrSessionStore();
  let modified = false;
  for (const [key, entry] of Object.entries(sessionStore)) {
    const prevRows = entry?.value?.data || [];
    const removedRow = prevRows.find((r) => String(r.id) === targetId);
    if (removedRow || (entry?.value?.allRecordIds || []).includes(targetId)) {
      modified = true;
      const removedLoan = Number(removedRow?.loan_amount ?? removedRow?.facility_amount ?? 0) || 0;
      sessionStore[key] = {
        storedAt: entry.storedAt,
        value: {
          ...entry.value,
          data: prevRows.filter((r) => String(r.id) !== targetId),
          count: Math.max(0, entry.value.count - 1),
          totalLoan: Math.max(0, entry.value.totalLoan - removedLoan),
          allRecordIds: (entry.value.allRecordIds || []).filter((id) => id !== targetId),
        },
      };
    }
  }
  if (modified) {
    writeFtbSwrSessionStore(sessionStore);
  }
}

function buildFtbPageCacheKey(
  userProfile?: any,
  options?: {
    page?: number;
    pageSize?: number;
    search?: string;
    month?: string;
    year?: string | number;
    dateFrom?: string;
    dateTo?: string;
    mkOffice?: string;
    bankBranch?: string;
    paymentStatusPrn?: string;
    lifecycleStatus?: MortgageLifecycleFilter;
    branchId?: string;
    branchName?: string;
  }
): string {
  const effectiveUser = getEffectiveUser(userProfile);
  const activeUserKey = String(effectiveUser?.id || effectiveUser?.email || 'anon').trim().toLowerCase();
  const isBranchScoped = isBranchScopedMortgageViewer(effectiveUser);
  const assignedBranch = resolveBranchMeta(
    effectiveUser?.branchId || (effectiveUser as any)?.branch_id,
    effectiveUser?.branchName || (effectiveUser as any)?.branch_name || (effectiveUser as any)?.branch
  );
  const effectiveBranchKey = isBranchScoped ? assignedBranch.id : options?.branchId || 'all';
  const safePage = Math.max(1, Math.floor(Number(options?.page) || 1));
  const safePageSize = Math.max(1, Math.min(100, Math.floor(Number(options?.pageSize) || 25)));
  const searchQ = String(options?.search || '').trim();
  const monthFilter = normalizeCanonicalMonthName(options?.month);
  const yearFilter =
    options?.year !== undefined && options?.year !== null && String(options.year).trim() !== ''
      ? String(options.year).trim()
      : '';
  const dateFromFilter = parseInstructionIsoDate(options?.dateFrom);
  const dateToFilter = parseInstructionIsoDate(options?.dateTo);
  const mkOfficeFilter = isBranchScoped ? '' : String(options?.mkOffice || '').trim();
  const bankBranchFilter = String(options?.bankBranch || '').trim();
  const paymentStatusPrnFilter = String(options?.paymentStatusPrn || '').trim();
  const lifecycleFilter = normalizeMortgageLifecycleFilter(options?.lifecycleStatus, 'all');
  return `ftb:mortgages:page:${activeUserKey}:${isBranchScoped}:${effectiveBranchKey}:${safePage}:${safePageSize}:${lifecycleFilter}:${searchQ}:${monthFilter}:${yearFilter}:${dateFromFilter}:${dateToFilter}:${mkOfficeFilter.toLowerCase()}:${bankBranchFilter.toLowerCase()}:${paymentStatusPrnFilter.toLowerCase()}`;
}

function buildFtbPbServerFilter(params: {
  searchQ: string;
  monthFilter: string;
  yearFilter: string;
  dateFromFilter: string;
  dateToFilter: string;
  mkOfficeFilter: string;
  bankBranchFilter: string;
  paymentStatusPrnFilter: string;
  lifecycleFilter: MortgageLifecycleFilter;
}): { filter: string; nonLifecycleFilter: string; canUseDirectServerPagination: boolean } {
  // Complex alias/derived filters use slim client-side filtering for exact parity
  if (params.mkOfficeFilter || params.bankBranchFilter || params.paymentStatusPrnFilter) {
    return { filter: '', nonLifecycleFilter: '', canUseDirectServerPagination: false };
  }
  const baseClauses: string[] = [];
  if (params.yearFilter && /^\d{4}$/.test(params.yearFilter)) {
    const yrNum = Number(params.yearFilter);
    const yrEsc = escapePbFilterValue(`${params.yearFilter}-`);
    baseClauses.push(`(record_year = ${yrNum} || date_of_instruction ~ "${yrEsc}" || date_of_receipt ~ "${yrEsc}")`);
  }
  if (params.monthFilter) {
    const monthEsc = escapePbFilterValue(params.monthFilter);
    const monthNum = FTB_MONTH_TO_NUM[params.monthFilter];
    if (monthNum) {
      baseClauses.push(
        `(month_sheet = "${monthEsc}" || date_of_instruction ~ "-${monthNum}-" || date_of_receipt ~ "-${monthNum}-")`
      );
    } else {
      baseClauses.push(`month_sheet = "${monthEsc}"`);
    }
  }
  if (params.dateFromFilter) {
    const fromEsc = escapePbFilterValue(params.dateFromFilter);
    baseClauses.push(`(date_of_instruction >= "${fromEsc}" || (date_of_instruction = "" && date_of_receipt >= "${fromEsc}"))`);
  }
  if (params.dateToFilter) {
    const toEsc = escapePbFilterValue(`${params.dateToFilter} 23:59:59`);
    const toShortEsc = escapePbFilterValue(params.dateToFilter);
    baseClauses.push(
      `(date_of_instruction <= "${toEsc}" || (date_of_instruction = "" && date_of_receipt != "" && date_of_receipt <= "${toShortEsc}"))`
    );
  }
  if (params.searchQ) {
    const qEsc = escapePbFilterValue(params.searchQ);
    baseClauses.push(
      `(prn ~ "${qEsc}" || borrower_name ~ "${qEsc}" || property_description ~ "${qEsc}" || bank_branch_station ~ "${qEsc}" || firm_branch_station ~ "${qEsc}" || branch_name ~ "${qEsc}" || status ~ "${qEsc}" || prn_status ~ "${qEsc}" || comments ~ "${qEsc}")`
    );
  }
  const nonLifecycleFilter = baseClauses.join(' && ');
  const fullClauses = [...baseClauses];
  if (params.lifecycleFilter === 'settled') {
    fullClauses.push('file_lifecycle_status = "settled"');
  } else if (params.lifecycleFilter === 'active') {
    fullClauses.push('file_lifecycle_status != "settled"');
  }
  return {
    filter: fullClauses.join(' && '),
    nonLifecycleFilter,
    canUseDirectServerPagination: true,
  };
}

export function invalidateFtbMortgageCache(): void {
  invalidatePbCache(`pb:list:${FTB_MORTGAGES_COLLECTION}`);
  invalidatePbCache(`pb:page:${FTB_MORTGAGES_COLLECTION}`);
  invalidatePbCache('ftb:mortgages:');
  invalidatePbCache('mortgage:summaries:');
  ftbPageSwrMemoryCache.clear();
  lastKnownFtbWatermark = null;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.removeItem(FTB_SWR_SESSION_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export const FtbMortgageService = {
  getCachedFtbPageSnapshot(
    userProfile?: any,
    options?: {
      page?: number;
      pageSize?: number;
      search?: string;
      month?: string;
      year?: string | number;
      dateFrom?: string;
      dateTo?: string;
      mkOffice?: string;
      bankBranch?: string;
      paymentStatusPrn?: string;
      lifecycleStatus?: MortgageLifecycleFilter;
      branchId?: string;
      branchName?: string;
    }
  ): FtbMortgagesPageResult | null {
    const cacheKey = buildFtbPageCacheKey(userProfile, options);
    return getFtbSwrCacheEntry(cacheKey);
  },

  async checkFtbCollectionSync(userProfile?: any): Promise<FtbCollectionSyncInfo> {
    const effectiveUser = getEffectiveUser(userProfile);
    const isBranchScoped = isBranchScopedMortgageViewer(effectiveUser);
    const canReadPbDirectly =
      !isBranchScoped &&
      hasBuiltInMortgageViewAccess(effectiveUser) &&
      Boolean(pb.authStore.isValid && pb.authStore.token);

    if (!canReadPbDirectly || missingFtbCollections.has(FTB_MORTGAGES_COLLECTION)) {
      return {
        ok: false,
        changed: false,
        totalItems: lastKnownFtbWatermark?.totalItems ?? 0,
        latestId: lastKnownFtbWatermark?.latestId ?? '',
        latestUpdated: lastKnownFtbWatermark?.latestUpdated ?? '',
        watermark: lastKnownFtbWatermark?.watermark ?? '',
      };
    }

    try {
      const probe = await safePbGetPage<any>(FTB_MORTGAGES_COLLECTION, 1, 1, {
        sort: '-updated',
        fields: 'id,updated',
        skipCache: true,
        cacheTtlMs: 0,
      });
      if (probe.error || probe.missingCollection) {
        return {
          ok: false,
          changed: false,
          totalItems: lastKnownFtbWatermark?.totalItems ?? 0,
          latestId: lastKnownFtbWatermark?.latestId ?? '',
          latestUpdated: lastKnownFtbWatermark?.latestUpdated ?? '',
          watermark: lastKnownFtbWatermark?.watermark ?? '',
        };
      }
      const top = probe.items[0];
      const latestId = String(top?.id || '');
      const latestUpdated = String(top?.updated || '');
      const watermark = `${probe.totalItems}:${latestId}:${latestUpdated}`;
      const changed = Boolean(lastKnownFtbWatermark && lastKnownFtbWatermark.watermark !== watermark);
      if (changed) {
        invalidateFtbMortgageCache();
      }
      lastKnownFtbWatermark = {
        totalItems: probe.totalItems,
        latestId,
        latestUpdated,
        watermark,
        checkedAt: Date.now(),
      };
      return {
        ok: true,
        changed,
        totalItems: probe.totalItems,
        latestId,
        latestUpdated,
        watermark,
      };
    } catch {
      return {
        ok: false,
        changed: false,
        totalItems: lastKnownFtbWatermark?.totalItems ?? 0,
        latestId: lastKnownFtbWatermark?.latestId ?? '',
        latestUpdated: lastKnownFtbWatermark?.latestUpdated ?? '',
        watermark: lastKnownFtbWatermark?.watermark ?? '',
      };
    }
  },

  async fetchFtbSummaryFacets(
    userProfile?: any,
    options?: { forceRefresh?: boolean }
  ): Promise<{
    totalCount: number;
    totalLoan: number;
    activeCount: number;
    settledCount: number;
    activeTotalLoan: number;
    settledTotalLoan: number;
    availableYears: number[];
    availableMkOffices: string[];
    availableBankBranches: string[];
  }> {
    const effectiveUser = getEffectiveUser(userProfile);
    const activeUserKey = String(effectiveUser?.id || effectiveUser?.email || 'anon').trim().toLowerCase();
    const cacheKey = `ftb:mortgages:facets:${activeUserKey}`;
    return cachedPbRequest(
      cacheKey,
      async () => {
        const pbRes = await safePbGetFullList<any>(FTB_MORTGAGES_COLLECTION, {
          fields: FTB_SUMMARY_FIELDS,
          pageSize: 500,
          maxPages: 100,
          skipCache: options?.forceRefresh,
          cacheTtlMs: 30000,
        });
        if (pbRes.missingCollection) {
          missingFtbCollections.add(FTB_MORTGAGES_COLLECTION);
          return {
            totalCount: 0,
            totalLoan: 0,
            activeCount: 0,
            settledCount: 0,
            activeTotalLoan: 0,
            settledTotalLoan: 0,
            availableYears: [],
            availableMkOffices: [],
            availableBankBranches: readSavedFtbBankBranches(),
          };
        }
        if (pbRes.error || !Array.isArray(pbRes.data)) {
          return {
            totalCount: 0,
            totalLoan: 0,
            activeCount: 0,
            settledCount: 0,
            activeTotalLoan: 0,
            settledTotalLoan: 0,
            availableYears: [],
            availableMkOffices: [],
            availableBankBranches: readSavedFtbBankBranches(),
          };
        }
        const rows = pbRes.data;
        let totalLoan = 0;
        let activeCount = 0;
        let settledCount = 0;
        let activeTotalLoan = 0;
        let settledTotalLoan = 0;
        let latestUpdated = '';
        let latestId = '';
        for (const r of rows) {
          const loan = Number(r?.loan_amount ?? r?.facility_amount ?? 0) || 0;
          totalLoan += loan;
          if (normalizeMortgageLifecycleStatus(r?.file_lifecycle_status) === 'settled') {
            settledCount += 1;
            settledTotalLoan += loan;
          } else {
            activeCount += 1;
            activeTotalLoan += loan;
          }
          const upd = String(r?.updated || '');
          if (upd > latestUpdated) {
            latestUpdated = upd;
            latestId = String(r?.id || '');
          }
        }
        lastKnownFtbWatermark = {
          totalItems: rows.length,
          latestId,
          latestUpdated,
          watermark: `${rows.length}:${latestId}:${latestUpdated}`,
          checkedAt: Date.now(),
        };
        const distinctBranches = rememberFtbBankBranches(extractDistinctBankBranches(rows));
        return {
          totalCount: rows.length,
          totalLoan,
          activeCount,
          settledCount,
          activeTotalLoan,
          settledTotalLoan,
          availableYears: extractAvailableMortgageYears(rows),
          availableMkOffices: extractDistinctMkOffices(rows),
          availableBankBranches: distinctBranches,
        };
      },
      30000,
      options?.forceRefresh
    );
  },

  async fetchFtbMortgages(
    userProfile?: any,
    options?: {
      branchId?: string;
      branchName?: string;
      forceRefresh?: boolean;
      includeMetadata?: boolean;
    }
  ): Promise<FtbMortgageRecord[]> {
    const effectiveUser = getEffectiveUser(userProfile);
    const activeUserKey = String(effectiveUser?.id || effectiveUser?.email || 'anon').trim().toLowerCase();
    const isBranchScoped = isBranchScopedMortgageViewer(effectiveUser);
    const assignedBranch = resolveBranchMeta(
      effectiveUser?.branchId || (effectiveUser as any)?.branch_id,
      effectiveUser?.branchName || (effectiveUser as any)?.branch_name || (effectiveUser as any)?.branch
    );
    const effectiveBranchKey = isBranchScoped ? assignedBranch.id : options?.branchId || 'all';
    const includeMetadata = options?.includeMetadata === true;
    const cacheKey = `ftb:mortgages:all:${activeUserKey}:${isBranchScoped}:${effectiveBranchKey}:${includeMetadata ? 'full' : 'slim'}`;

    return cachedPbRequest(
      cacheKey,
      async () => {
        if (!(await ensureFtbViewAuthorized(effectiveUser))) {
          return [];
        }

        if (options?.forceRefresh) {
          missingFtbCollections.delete(FTB_MORTGAGES_COLLECTION);
          clearCollectionMissing(FTB_MORTGAGES_COLLECTION);
          invalidatePbCache(`pb:list:${FTB_MORTGAGES_COLLECTION}`);
          invalidatePbCache(`pb:page:${FTB_MORTGAGES_COLLECTION}`);
        }

        const buildAuthoritativeList = (rawItems: any[]): FtbMortgageRecord[] => {
          const byId = new Map<string, FtbMortgageRecord>();
          rawItems.forEach((raw) => {
            if (!raw) return;
            const norm = normalizeFtbRecord(raw);
            if (!norm.id) return;
            if (isBranchScoped && !doesMortgageRecordMatchAssignedBranch(norm, effectiveUser)) {
              return;
            }
            byId.set(norm.id, norm);
          });
          return Array.from(byId.values()).sort((a, b) =>
            String(b.created_at || b.created || '').localeCompare(String(a.created_at || a.created || ''))
          );
        };

        // 1. Direct PocketBase read for built-in authorized users (strict source of truth, slim fields by default)
        const canReadPbDirectly =
          !isBranchScoped &&
          hasBuiltInMortgageViewAccess(effectiveUser) &&
          Boolean(pb.authStore.isValid && pb.authStore.token);

        if (canReadPbDirectly && !missingFtbCollections.has(FTB_MORTGAGES_COLLECTION)) {
          try {
            const pbRes = await safePbGetFullList<any>(FTB_MORTGAGES_COLLECTION, {
              sort: '-created',
              fields: includeMetadata ? undefined : FTB_LIST_FIELDS,
              pageSize: 200,
              maxPages: 100,
              skipCache: options?.forceRefresh,
              cacheTtlMs: 20000,
            });
            if (pbRes.missingCollection) {
              missingFtbCollections.add(FTB_MORTGAGES_COLLECTION);
            } else if (!pbRes.error && Array.isArray(pbRes.data)) {
              missingFtbCollections.delete(FTB_MORTGAGES_COLLECTION);
              const results = buildAuthoritativeList(pbRes.data);
              // Reconcile local cache strictly against PocketBase (clears deleted items, including empty list)
              writeLocalFtbMortgages(results);
              return results;
            }
          } catch {
            // Fall through to server endpoint which reconciles via PocketBase superuser token
          }
        }

        // 2. Authoritative server reconciliation (`/api/ftb-mortgages`) for branch-scoped viewers or fallback
        try {
          const authHeaders = await buildFtbAuthHeaders(effectiveUser);
          const qs = new URLSearchParams();
          if (options?.forceRefresh) qs.set('sync', '1');
          if (!includeMetadata) qs.set('includeMetadata', '0');
          const res = await fetch(`${FTB_MORTGAGES_API_BASE}?${qs.toString()}`, { headers: authHeaders });
          const ct = res.headers.get('content-type') || '';
          if (res.ok && ct.includes('application/json')) {
            const json = await res.json();
            if (Array.isArray(json?.data) && json?.pbSynced !== false) {
              const results = buildAuthoritativeList(json.data);
              writeLocalFtbMortgages(results);
              return results;
            }
          }
        } catch {
          // Server unavailable
        }

        // Never resurrect stale/deleted records from browser localStorage
        return [];
      },
      20000,
      options?.forceRefresh
    );
  },

  /**
   * Live, narrow PocketBase lookup for Excel import preview diffing.
   * Always bypasses cache and fetches only minimal identity/status fields
   * (id, borrower_name, property_description, prn, prn_status, updated)
   * so comparing against 10,000+ records stays fast and authoritative.
   */
  async fetchFtbPreviewLookup(userProfile?: any): Promise<FtbPreviewMinimalRecord[]> {
    const effectiveUser = getEffectiveUser(userProfile);
    if (!(await ensureFtbViewAuthorized(effectiveUser))) {
      return [];
    }

    missingFtbCollections.delete(FTB_MORTGAGES_COLLECTION);
    clearCollectionMissing(FTB_MORTGAGES_COLLECTION);

    const projectMinimal = (rawItems: any[]): FtbPreviewMinimalRecord[] => {
      const seen = new Set<string>();
      const out: FtbPreviewMinimalRecord[] = [];
      for (const raw of rawItems) {
        if (!raw) continue;
        const id = String(raw.id || '').trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const prn = normalizeFtbPrnString(raw.prn ?? '');
        out.push({
          id,
          borrower_name: String(raw.borrower_name ?? raw.client_name ?? '').trim(),
          property_description: String(raw.property_description ?? '').trim(),
          prn,
          prn_status: resolveEffectivePrnStatus(
            prn,
            raw.prn_status || raw.PRN_Status || raw.payment_status_prn
          ),
          updated: String(raw.updated || raw.updated_at || ''),
        });
      }
      return out;
    };

    const isBranchScoped = isBranchScopedMortgageViewer(effectiveUser);
    const canReadPbDirectly =
      !isBranchScoped &&
      hasBuiltInMortgageViewAccess(effectiveUser) &&
      Boolean(pb.authStore.isValid && pb.authStore.token);

    if (canReadPbDirectly) {
      try {
        const pbRes = await safePbGetFullList<any>(FTB_MORTGAGES_COLLECTION, {
          fields: FTB_PREVIEW_MINIMAL_FIELDS,
          pageSize: 500,
          maxPages: 100,
          skipCache: true,
          cacheTtlMs: 0,
        });
        if (pbRes.missingCollection) {
          missingFtbCollections.add(FTB_MORTGAGES_COLLECTION);
        } else if (!pbRes.error && Array.isArray(pbRes.data)) {
          return projectMinimal(pbRes.data);
        }
      } catch {
        // Fall through to authoritative server endpoint
      }
    }

    try {
      const authHeaders = await buildFtbAuthHeaders(effectiveUser);
      const res = await fetch(`${FTB_MORTGAGES_API_BASE}?sync=1&includeMetadata=0`, {
        headers: authHeaders,
      });
      const ct = res.headers.get('content-type') || '';
      if (res.ok && ct.includes('application/json')) {
        const json = await res.json();
        if (Array.isArray(json?.data) && json?.pbSynced !== false) {
          return projectMinimal(json.data);
        }
      }
    } catch {
      // Server unavailable
    }

    return [];
  },

  /**
   * Hydrates structured fields (excluding heavy metadata blobs) ONLY for the
   * specific PocketBase record IDs matched during import preview diffing so
   * missing-field merge previews remain 100% accurate without downloading
   * unrelated rows from large collections.
   */
  async fetchFtbRecordsByIds(
    ids: string[],
    userProfile?: any
  ): Promise<Map<string, FtbMortgageRecord>> {
    const result = new Map<string, FtbMortgageRecord>();
    const uniqueIds = Array.from(
      new Set((ids || []).map((id) => String(id || '').trim()).filter(Boolean))
    );
    if (uniqueIds.length === 0) return result;

    const effectiveUser = getEffectiveUser(userProfile);
    if (!(await ensureFtbViewAuthorized(effectiveUser))) {
      return result;
    }

    const isBranchScoped = isBranchScopedMortgageViewer(effectiveUser);
    const canReadPbDirectly =
      !isBranchScoped &&
      hasBuiltInMortgageViewAccess(effectiveUser) &&
      Boolean(pb.authStore.isValid && pb.authStore.token);

    if (canReadPbDirectly && !missingFtbCollections.has(FTB_MORTGAGES_COLLECTION)) {
      try {
        const chunkSize = 40;
        const chunks: string[][] = [];
        for (let i = 0; i < uniqueIds.length; i += chunkSize) {
          chunks.push(uniqueIds.slice(i, i + chunkSize));
        }

        const concurrency = 4;
        for (let c = 0; c < chunks.length; c += concurrency) {
          const wave = chunks.slice(c, c + concurrency);
          const pages = await Promise.all(
            wave.map((batch) =>
              safePbGetPage<any>(FTB_MORTGAGES_COLLECTION, 1, batch.length + 5, {
                filter: batch.map((id) => `id="${escapePbFilterValue(id)}"`).join(' || '),
                fields: FTB_LIST_FIELDS,
                skipCache: true,
                cacheTtlMs: 0,
                strictFilter: true,
              })
            )
          );
          for (const pageRes of pages) {
            if (!pageRes.error && Array.isArray(pageRes.items)) {
              for (const raw of pageRes.items) {
                const norm = normalizeFtbRecord(raw);
                if (norm.id) result.set(norm.id, norm);
              }
            }
          }
        }
        return result;
      } catch {
        // Fall through to server fallback
      }
    }

    try {
      const wanted = new Set(uniqueIds);
      const authHeaders = await buildFtbAuthHeaders(effectiveUser);
      const res = await fetch(`${FTB_MORTGAGES_API_BASE}?sync=1&includeMetadata=0`, {
        headers: authHeaders,
      });
      const ct = res.headers.get('content-type') || '';
      if (res.ok && ct.includes('application/json')) {
        const json = await res.json();
        if (Array.isArray(json?.data) && json?.pbSynced !== false) {
          for (const raw of json.data) {
            const id = String(raw?.id || '').trim();
            if (!id || !wanted.has(id)) continue;
            const norm = normalizeFtbRecord(raw);
            if (norm.id) result.set(norm.id, norm);
          }
        }
      }
    } catch {
      // Server unavailable
    }

    return result;
  },

  async fetchFtbMortgagesPage(
    userProfile?: any,
    options?: {
      page?: number;
      pageSize?: number;
      search?: string;
      month?: string;
      year?: string | number;
      dateFrom?: string;
      dateTo?: string;
      mkOffice?: string;
      bankBranch?: string;
      paymentStatusPrn?: string;
      lifecycleStatus?: MortgageLifecycleFilter;
      branchId?: string;
      branchName?: string;
      forceRefresh?: boolean;
    }
  ): Promise<FtbMortgagesPageResult> {
    const effectiveUser = getEffectiveUser(userProfile);
    const isBranchScoped = isBranchScopedMortgageViewer(effectiveUser);
    const assignedBranch = resolveBranchMeta(
      effectiveUser?.branchId || (effectiveUser as any)?.branch_id,
      effectiveUser?.branchName || (effectiveUser as any)?.branch_name || (effectiveUser as any)?.branch
    );
    const safePage = Math.max(1, Math.floor(Number(options?.page) || 1));
    const safePageSize = Math.max(1, Math.min(100, Math.floor(Number(options?.pageSize) || 25)));
    const searchQ = String(options?.search || '').trim();
    const monthFilter = normalizeCanonicalMonthName(options?.month);
    const yearFilter =
      options?.year !== undefined && options?.year !== null && String(options.year).trim() !== ''
        ? String(options.year).trim()
        : '';
    const dateFromFilter = parseInstructionIsoDate(options?.dateFrom);
    const dateToFilter = parseInstructionIsoDate(options?.dateTo);
    const mkOfficeFilter = isBranchScoped ? '' : String(options?.mkOffice || '').trim();
    const bankBranchFilter = String(options?.bankBranch || '').trim();
    const paymentStatusPrnFilter = String(options?.paymentStatusPrn || '').trim();
    const lifecycleFilter = normalizeMortgageLifecycleFilter(options?.lifecycleStatus, 'all');
    const cacheKey = buildFtbPageCacheKey(userProfile, options);

    return cachedPbRequest(
      cacheKey,
      async () => {
        if (!(await ensureFtbViewAuthorized(effectiveUser))) {
          return {
            data: [],
            count: 0,
            page: safePage,
            pageSize: safePageSize,
            totalLoan: 0,
            activeCount: 0,
            settledCount: 0,
            activeTotalLoan: 0,
            settledTotalLoan: 0,
            allRecordIds: [],
            availableYears: [],
            availableMkOffices: [],
            availableBankBranches: [],
          };
        }

        if (options?.forceRefresh) {
          missingFtbCollections.delete(FTB_MORTGAGES_COLLECTION);
          clearCollectionMissing(FTB_MORTGAGES_COLLECTION);
          invalidatePbCache(`pb:list:${FTB_MORTGAGES_COLLECTION}`);
          invalidatePbCache(`pb:page:${FTB_MORTGAGES_COLLECTION}`);
        }

        const canReadPbDirectly =
          !isBranchScoped &&
          hasBuiltInMortgageViewAccess(effectiveUser) &&
          Boolean(pb.authStore.isValid && pb.authStore.token);

        // 1. Fast Server-Side Paginated PocketBase Query (slim fields, no metadata blob — scales to 10,000+ rows)
        const serverFilterSpec = buildFtbPbServerFilter({
          searchQ,
          monthFilter,
          yearFilter,
          dateFromFilter,
          dateToFilter,
          mkOfficeFilter,
          bankBranchFilter,
          paymentStatusPrnFilter,
          lifecycleFilter,
        });

        let pbDirectFilterFailed = false;
        if (
          canReadPbDirectly &&
          !missingFtbCollections.has(FTB_MORTGAGES_COLLECTION) &&
          serverFilterSpec.canUseDirectServerPagination
        ) {
          try {
            const [pageRes, facets] = await Promise.all([
              safePbGetPage<any>(FTB_MORTGAGES_COLLECTION, safePage, safePageSize, {
                sort: '-created',
                filter: serverFilterSpec.filter || undefined,
                fields: FTB_LIST_FIELDS,
                skipCache: options?.forceRefresh,
                cacheTtlMs: 15000,
                strictFilter: true,
              }),
              this.fetchFtbSummaryFacets(effectiveUser, { forceRefresh: options?.forceRefresh }),
            ]);

            if (pageRes.missingCollection) {
              missingFtbCollections.add(FTB_MORTGAGES_COLLECTION);
            } else if (!pageRes.error) {
              missingFtbCollections.delete(FTB_MORTGAGES_COLLECTION);
              const normalizedPage = pageRes.items
                .map((raw) => normalizeFtbRecord(raw))
                .filter((rec) => Boolean(rec.id));

              let activeCount = facets.activeCount;
              let settledCount = facets.settledCount;
              let activeTotalLoan = facets.activeTotalLoan;
              let settledTotalLoan = facets.settledTotalLoan;
              let totalLoan =
                lifecycleFilter === 'active'
                  ? facets.activeTotalLoan
                  : lifecycleFilter === 'settled'
                    ? facets.settledTotalLoan
                    : facets.totalLoan;

              if (serverFilterSpec.nonLifecycleFilter) {
                const scopedRows = await safePbGetFullList<any>(FTB_MORTGAGES_COLLECTION, {
                  filter: serverFilterSpec.nonLifecycleFilter,
                  fields: 'id,loan_amount,file_lifecycle_status',
                  pageSize: 500,
                  maxPages: 100,
                  skipCache: options?.forceRefresh,
                  cacheTtlMs: 15000,
                });
                if (!scopedRows.error && Array.isArray(scopedRows.data)) {
                  activeCount = 0;
                  settledCount = 0;
                  activeTotalLoan = 0;
                  settledTotalLoan = 0;
                  for (const r of scopedRows.data) {
                    const loan = Number(r?.loan_amount ?? 0) || 0;
                    if (normalizeMortgageLifecycleStatus(r?.file_lifecycle_status) === 'settled') {
                      settledCount += 1;
                      settledTotalLoan += loan;
                    } else {
                      activeCount += 1;
                      activeTotalLoan += loan;
                    }
                  }
                  totalLoan =
                    lifecycleFilter === 'active'
                      ? activeTotalLoan
                      : lifecycleFilter === 'settled'
                        ? settledTotalLoan
                        : activeTotalLoan + settledTotalLoan;
                }
              }

              const result: FtbMortgagesPageResult = {
                data: normalizedPage,
                count: pageRes.totalItems,
                page: safePage,
                pageSize: safePageSize,
                totalLoan,
                activeCount,
                settledCount,
                activeTotalLoan,
                settledTotalLoan,
                allRecordIds: normalizedPage.map((rec) => String(rec.id)),
                availableYears: facets.availableYears,
                availableMkOffices: facets.availableMkOffices,
                availableBankBranches: facets.availableBankBranches,
              };
              setFtbSwrCacheEntry(cacheKey, result);
              return result;
            } else {
              pbDirectFilterFailed = true;
            }
          } catch {
            pbDirectFilterFailed = true;
          }
        }

        // 2. Server-side paginated endpoint fallback (branch-scoped viewers or unmigrated PB lifecycle column fallback)
        if (!canReadPbDirectly || missingFtbCollections.has(FTB_MORTGAGES_COLLECTION) || pbDirectFilterFailed) {
          try {
            const authHeaders = await buildFtbAuthHeaders(effectiveUser);
            const qs = new URLSearchParams({
              page: String(safePage),
              limit: String(safePageSize),
              includeMetadata: '0',
              lifecycle: lifecycleFilter,
            });
            if (options?.forceRefresh) qs.set('sync', '1');
            if (searchQ) qs.set('search', searchQ);
            if (monthFilter) qs.set('month', monthFilter);
            if (yearFilter) qs.set('year', yearFilter);
            if (dateFromFilter) qs.set('dateFrom', dateFromFilter);
            if (dateToFilter) qs.set('dateTo', dateToFilter);
            if (mkOfficeFilter) qs.set('mkOffice', mkOfficeFilter);
            if (bankBranchFilter) qs.set('bankBranch', bankBranchFilter);
            if (paymentStatusPrnFilter) qs.set('paymentStatusPrn', paymentStatusPrnFilter);

            const res = await fetch(`${FTB_MORTGAGES_API_BASE}?${qs.toString()}`, {
              headers: authHeaders,
            });
            const ct = res.headers.get('content-type') || '';
            if (res.ok && ct.includes('application/json')) {
              const json = await res.json();
              if (Array.isArray(json?.data) && json?.pbSynced !== false) {
                const pageRows = json.data
                  .map((raw: any) => normalizeFtbRecord(raw))
                  .filter((rec: FtbMortgageRecord) => Boolean(rec.id));
                const distinctBranches = rememberFtbBankBranches(
                  Array.isArray(json?.summary?.availableBankBranches)
                    ? json.summary.availableBankBranches
                    : extractDistinctBankBranches(pageRows)
                );
                const result: FtbMortgagesPageResult = {
                  data: pageRows,
                  count: Number(json?.total ?? json?.summary?.totalCount ?? pageRows.length) || 0,
                  page: safePage,
                  pageSize: safePageSize,
                  totalLoan: Number(json?.summary?.totalLoan ?? 0) || 0,
                  activeCount:
                    json?.summary?.activeCount !== undefined ? Number(json.summary.activeCount) : undefined,
                  settledCount:
                    json?.summary?.settledCount !== undefined ? Number(json.summary.settledCount) : undefined,
                  activeTotalLoan:
                    json?.summary?.activeTotalLoan !== undefined
                      ? Number(json.summary.activeTotalLoan)
                      : undefined,
                  settledTotalLoan:
                    json?.summary?.settledTotalLoan !== undefined
                      ? Number(json.summary.settledTotalLoan)
                      : undefined,
                  allRecordIds: pageRows.map((rec: FtbMortgageRecord) => String(rec.id)),
                  availableYears: Array.isArray(json?.summary?.availableYears)
                    ? json.summary.availableYears
                    : [],
                  availableMkOffices: isBranchScoped
                    ? [assignedBranch.name]
                    : Array.isArray(json?.summary?.availableMkOffices)
                      ? json.summary.availableMkOffices
                      : [],
                  availableBankBranches: distinctBranches,
                };
                setFtbSwrCacheEntry(cacheKey, result);
                return result;
              }
            }
          } catch {
            // Fall through to slim list below
          }
        }

        // 3. Slim-projected filtered path (for complex alias/PRN-status filters — still excludes heavy metadata!)
        const allRecords = await this.fetchFtbMortgages(userProfile, {
          branchId: options?.branchId,
          branchName: options?.branchName,
          forceRefresh: options?.forceRefresh,
          includeMetadata: false,
        });

        const qLower = searchQ.toLowerCase();
        const preLifecycleFiltered = allRecords.filter((rec) => {
          if (isBranchScoped && !doesMortgageRecordMatchAssignedBranch(rec, effectiveUser)) {
            return false;
          }
          if (
            !matchesMortgagePeriodFilters(rec, {
              month: monthFilter,
              year: yearFilter,
              dateFrom: dateFromFilter,
              dateTo: dateToFilter,
            })
          ) {
            return false;
          }
          if (mkOfficeFilter && !matchesMkOfficeFilter(rec, mkOfficeFilter)) {
            return false;
          }
          if (bankBranchFilter && !matchesBankBranchFilter(rec, bankBranchFilter)) {
            return false;
          }
          if (
            paymentStatusPrnFilter &&
            !matchesPaymentStatusPrnFilter(rec, paymentStatusPrnFilter)
          ) {
            return false;
          }
          if (!qLower) return true;
          const normalizedPrns = splitFtbPrns(rec.prn).join(' ').toLowerCase();
          return (
            String(rec.prn || '').toLowerCase().includes(qLower) ||
            normalizedPrns.includes(qLower) ||
            String(rec.borrower_name || '').toLowerCase().includes(qLower) ||
            String(rec.bank_branch_station || '').toLowerCase().includes(qLower) ||
            String(rec.firm_branch_station || rec.branch_name || '').toLowerCase().includes(qLower) ||
            String(rec.property_description || '').toLowerCase().includes(qLower) ||
            String(rec.status || '').toLowerCase().includes(qLower) ||
            String(extractRecordPrnStatus(rec) || '').toLowerCase().includes(qLower) ||
            String(rec.settlement_ref || '').toLowerCase().includes(qLower) ||
            String(rec.settled_by || '').toLowerCase().includes(qLower) ||
            String(rec.comments || '').toLowerCase().includes(qLower)
          );
        });

        let activeCount = 0;
        let settledCount = 0;
        let activeTotalLoan = 0;
        let settledTotalLoan = 0;
        preLifecycleFiltered.forEach((rec) => {
          const loan = Number(rec.loan_amount ?? rec.facility_amount ?? 0) || 0;
          if (normalizeMortgageLifecycleStatus(rec.file_lifecycle_status) === 'settled') {
            settledCount += 1;
            settledTotalLoan += loan;
          } else {
            activeCount += 1;
            activeTotalLoan += loan;
          }
        });

        const filtered =
          lifecycleFilter === 'all'
            ? preLifecycleFiltered
            : preLifecycleFiltered.filter((rec) => matchesMortgageLifecycleFilter(rec, lifecycleFilter));

        const totalLoan = filtered.reduce(
          (sum, rec) => sum + (Number(rec.loan_amount ?? rec.facility_amount ?? 0) || 0),
          0
        );
        const from = (safePage - 1) * safePageSize;
        const distinctBranches = rememberFtbBankBranches(extractDistinctBankBranches(allRecords));

        const result: FtbMortgagesPageResult = {
          data: filtered.slice(from, from + safePageSize),
          count: filtered.length,
          page: safePage,
          pageSize: safePageSize,
          totalLoan,
          activeCount,
          settledCount,
          activeTotalLoan,
          settledTotalLoan,
          allRecordIds: allRecords.map((rec) => String(rec.id)),
          availableYears: extractAvailableMortgageYears(allRecords),
          availableMkOffices: isBranchScoped
            ? [assignedBranch.name]
            : extractDistinctMkOffices(allRecords),
          availableBankBranches: distinctBranches,
        };
        setFtbSwrCacheEntry(cacheKey, result);
        return result;
      },
      15000,
      options?.forceRefresh
    );
  },

  getKnownBankBranches(): string[] {
    return readSavedFtbBankBranches();
  },

  async fetchKnownBankBranches(userProfile?: any): Promise<string[]> {
    const cached = readSavedFtbBankBranches();
    try {
      const pageRes = await this.fetchFtbMortgagesPage(userProfile, {
        page: 1,
        pageSize: 25,
      });
      return rememberFtbBankBranches([
        ...cached,
        ...(pageRes.availableBankBranches || []),
        ...pageRes.data.map((r) => r.bank_branch_station),
      ]);
    } catch {
      return cached;
    }
  },

  async fetchFtbSummary(
    year: number = new Date().getFullYear(),
    userProfile?: any,
    options?: { branchId?: string; branchName?: string; forceRefresh?: boolean }
  ): Promise<{ bank_name: string; file_count: number; total_loan: number }> {
    const records = await this.fetchFtbMortgages(userProfile, {
      ...options,
      includeMetadata: false,
    });
    const matching = records.filter((rec) => !rec.record_year || Number(rec.record_year) === year);
    const totalLoan = matching.reduce(
      (sum, rec) => sum + (Number(rec.loan_amount ?? rec.facility_amount ?? 0) || 0),
      0
    );
    return {
      bank_name: FTB_BANK_NAME,
      file_count: matching.length,
      total_loan: totalLoan,
    };
  },

  async fetchFtbMortgageById(id: string, userProfile?: any): Promise<FtbMortgageRecord | null> {
    if (!id) return null;
    const effectiveUser = getEffectiveUser(userProfile);
    if (!(await ensureFtbViewAuthorized(effectiveUser))) {
      return null;
    }
    if (isValidPbId(id) && pb.authStore.isValid && pb.authStore.token) {
      try {
        // Full record fetch (includes `metadata`) lazily on Details/Edit open
        const rec = await pb.collection(FTB_MORTGAGES_COLLECTION).getOne(id, { requestKey: null });
        if (rec) {
          missingFtbCollections.delete(FTB_MORTGAGES_COLLECTION);
          clearCollectionMissing(FTB_MORTGAGES_COLLECTION);
          return normalizeFtbRecord(rec);
        }
      } catch (err: any) {
        if (isMissingCollectionError(err)) {
          missingFtbCollections.add(FTB_MORTGAGES_COLLECTION);
        } else if (Number(err?.status) === 404) {
          // Record was deleted in PocketBase: prune caches immediately and return null
          deleteLocalFtbMortgage(id);
          pruneRecordFromFtbSwrCache(id);
          invalidateFtbMortgageCache();
          return null;
        }
      }
    }
    try {
      const authHeaders = await buildFtbAuthHeaders(effectiveUser);
      const res = await fetch(`${FTB_MORTGAGES_API_BASE}/${encodeURIComponent(id)}`, {
        headers: authHeaders,
      });
      if (res.status === 404) {
        deleteLocalFtbMortgage(id);
        pruneRecordFromFtbSwrCache(id);
        invalidateFtbMortgageCache();
        return null;
      }
      const ct = res.headers.get('content-type') || '';
      if (res.ok && ct.includes('application/json')) {
        const json = await res.json();
        if (json?.data) return normalizeFtbRecord(json.data);
      }
    } catch {
      // Fallback unavailable
    }
    return null;
  },

  async checkFtbDuplicate(
    candidate: Record<string, any>,
    userProfile?: any,
    excludeId?: string | null
  ): Promise<MortgageDuplicateMatch | null> {
    // Strict 3-field duplicate rule: short-circuit immediately if any of the 3 required keys is blank/placeholder
    const borrowerNorm = String(candidate?.borrower_name || candidate?.client_name || '').trim();
    const propertyNorm = String(candidate?.property_description || candidate?.description || '').trim();
    const prnTokens = extractNormalizedPrnTokens(candidate?.prn ?? candidate?.PRN ?? '');
    if (!borrowerNorm || !propertyNorm || prnTokens.length === 0) {
      return null;
    }

    const effectiveUser = getEffectiveUser(userProfile);
    const isBranchScoped = isBranchScopedMortgageViewer(effectiveUser);
    const canReadPbDirectly =
      !isBranchScoped &&
      hasBuiltInMortgageViewAccess(effectiveUser) &&
      Boolean(pb.authStore.isValid && pb.authStore.token);

    if (canReadPbDirectly && !missingFtbCollections.has(FTB_MORTGAGES_COLLECTION)) {
      try {
        const prnFilter = prnTokens
          .slice(0, 6)
          .map((token) => `prn ~ "${escapePbFilterValue(token)}"`)
          .join(' || ');
        const narrowRes = await safePbGetPage<any>(FTB_MORTGAGES_COLLECTION, 1, 50, {
          filter: prnFilter,
          fields: FTB_DUPLICATE_FIELDS,
          skipCache: true,
          cacheTtlMs: 0,
          strictFilter: true,
        });
        if (!narrowRes.error && !narrowRes.missingCollection) {
          return findMortgageDuplicate(candidate, narrowRes.items, excludeId);
        }
      } catch {
        // Fall through to slim list check
      }
    }

    let existing: FtbMortgageRecord[] = [];
    try {
      existing = await this.fetchFtbMortgages(effectiveUser, {
        forceRefresh: true,
        includeMetadata: false,
      });
    } catch {
      existing = [];
    }
    return findMortgageDuplicate(candidate, existing, excludeId);
  },

  async insertFtbMortgage(
    payload: Record<string, any>,
    userProfile?: any
  ): Promise<{
    success: boolean;
    data?: FtbMortgageRecord;
    error?: string;
    isDuplicate?: boolean;
    duplicateMatch?: MortgageDuplicateMatch;
    cloudSaved?: boolean;
    localSaved?: boolean;
    cloudError?: string;
  }> {
    const effectiveUser = getEffectiveUser(userProfile);
    if (!canModifyFtbOrOpbMortgages(effectiveUser)) {
      const msg =
        'Permission Denied: Only Super Admin or Esther Jean is permitted to create Finance Trust Bank mortgage records.';
      showCleanMessage(msg, 'warning');
      return { success: false, error: msg };
    }
    const userFirmMeta = resolveBranchMeta(effectiveUser?.branchId, effectiveUser?.branchName);

    const rawBranchId = String(payload?.branch_id || payload?.branchId || '').trim();
    const rawBranchName = String(
      payload?.branch_name || payload?.branchName || payload?.firm_branch_station || ''
    ).trim();
    const targetBranchMeta =
      rawBranchId || rawBranchName
        ? resolveBranchMeta(rawBranchId || undefined, rawBranchName || undefined)
        : userFirmMeta;

    const validation = validateFtbRequiredFields(payload);
    if (validation.errors.length > 0) {
      return { success: false, error: validation.errors.join(' ') };
    }

    const derivedPeriod = derivePeriodFromInstructionDate(
      payload?.date_of_instruction ?? payload?.date_of_instructions ?? payload?.instruction_date,
      payload?.date_of_receipt,
      payload?.month_sheet,
      payload?.record_year
    );

    const canonicalBankBranch = canonicalizeBankBranch(
      payload?.bank_branch_station,
      readSavedFtbBankBranches()
    );

    const prepared: Record<string, any> = {
      ...payload,
      bank_name: FTB_BANK_NAME,
      client_bank_name: FTB_BANK_NAME,
      bank_branch_station: canonicalBankBranch,
      prn: validation.prn,
      borrower_name: validation.borrower_name,
      branch_id: targetBranchMeta.id,
      branch_name: rawBranchName || targetBranchMeta.name,
      firm_branch_station: rawBranchName || targetBranchMeta.name,
      status: normalizeFtbStatus(payload?.status, Boolean(payload?.date_of_return)),
      prn_status: resolveEffectivePrnStatus(
        validation.prn,
        extractExplicitRecordPrnStatus(payload)
      ),
      month_sheet: derivedPeriod.month_sheet,
      record_year: derivedPeriod.record_year || new Date().getFullYear(),
      created_at: payload?.created_at || new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const duplicateMatch = await this.checkFtbDuplicate(prepared, effectiveUser, null);
    if (duplicateMatch) {
      const msg = formatMortgageDuplicateMessage(duplicateMatch, 'Finance Trust Bank (FTB)');
      return {
        success: false,
        isDuplicate: true,
        duplicateMatch,
        error: msg,
      };
    }

    let savedRecord: FtbMortgageRecord | null = null;
    let cloudSaved = false;
    let localSaved = false;
    let cloudError: string | undefined;

    // 1. Direct write to PocketBase `ftb_mortgages`
    const pbRes = await safeFtbPbMutation('create', buildFtbPbPayload(prepared));
    if (pbRes.data?.id) {
      savedRecord = normalizeFtbRecord({ ...prepared, ...pbRes.data });
      cloudSaved = true;
    } else if (pbRes.error) {
      cloudError = pbRes.error.message;
    }

    const stableId =
      savedRecord?.id ||
      String(prepared.id || '') ||
      `ftb-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    const serverBody = normalizeFtbRecord({
      ...prepared,
      ...(savedRecord || {}),
      id: stableId,
    });

    // 2. Persist to `/api/ftb-mortgages` (`firm_database.json` -> `ftb_mortgages` + server PB sync)
    try {
      const authHeaders = await buildFtbAuthHeaders(effectiveUser);
      const res = await fetch(FTB_MORTGAGES_API_BASE, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ ...serverBody, _clientCloudSaved: cloudSaved }),
      });
      const ct = res.headers.get('content-type') || '';
      const json = ct.includes('application/json') ? await res.json().catch(() => null) : null;
      if (res.ok && json?.data) {
        savedRecord =
          json.cloudSaved || !savedRecord ? normalizeFtbRecord(json.data) : savedRecord;
        localSaved = true;
        if (json.cloudSaved) {
          cloudSaved = true;
          cloudError = undefined;
        } else if (json.cloudError && !cloudError) {
          cloudError = json.cloudError;
        }
      } else if (res.status === 400 || res.status === 401 || res.status === 403) {
        return {
          success: false,
          error: json?.error || `Server rejected Finance Trust record (HTTP ${res.status}).`,
        };
      } else if (json?.error && !cloudError) {
        cloudError = json.error;
      }
    } catch {
      // Optional local server unavailable
    }

    if (cloudSaved || localSaved) {
      const finalRec = savedRecord || serverBody;
      upsertLocalFtbMortgage(finalRec);
      if (finalRec.bank_branch_station) {
        rememberFtbBankBranches([finalRec.bank_branch_station]);
      }
      invalidateFtbMortgageCache();
      return {
        success: true,
        data: finalRec,
        cloudSaved,
        localSaved,
        cloudError: cloudSaved ? undefined : cloudError,
      };
    }

    return {
      success: false,
      error: cloudError || 'Failed to save Finance Trust mortgage record.',
    };
  },

  async updateFtbMortgage(
    id: string,
    updates: Record<string, any>,
    userProfile?: any,
    existingRecord?: any
  ): Promise<{
    success: boolean;
    data?: FtbMortgageRecord;
    error?: string;
    isDuplicate?: boolean;
    duplicateMatch?: MortgageDuplicateMatch;
    cloudSaved?: boolean;
    cloudError?: string;
  }> {
    const effectiveUser = getEffectiveUser(userProfile);
    if (!canModifyFtbOrOpbMortgages(effectiveUser)) {
      const msg =
        'View-Only Access: Only Super Admin or Esther Jean is permitted to edit Finance Trust Bank mortgage records.';
      showCleanMessage(msg, 'warning');
      return { success: false, error: msg };
    }
    const cachedRecord =
      existingRecord || readLocalFtbMortgages().find((item) => String(item.id) === String(id));

    const normalizedUpdates = { ...updates };
    // Never allow normal record/payment edits to overwrite settlement lifecycle fields
    delete normalizedUpdates.file_lifecycle_status;
    delete normalizedUpdates.settled_date;
    delete normalizedUpdates.settlement_ref;
    delete normalizedUpdates.settled_by;
    if (normalizedUpdates.metadata && typeof normalizedUpdates.metadata === 'object') {
      const cleanUpdateMeta = { ...normalizedUpdates.metadata };
      delete cleanUpdateMeta.file_lifecycle_status;
      delete cleanUpdateMeta.settled_date;
      delete cleanUpdateMeta.settlement_ref;
      delete cleanUpdateMeta.settled_by;
      delete cleanUpdateMeta.lifecycle_history;
      normalizedUpdates.metadata = cleanUpdateMeta;
    }
    if ('bank_branch_station' in normalizedUpdates) {
      normalizedUpdates.bank_branch_station = canonicalizeBankBranch(
        normalizedUpdates.bank_branch_station,
        readSavedFtbBankBranches()
      );
    }
    const previousPrn = normalizeFtbPrnString(cachedRecord?.prn ?? '');
    if ('prn' in normalizedUpdates) {
      normalizedUpdates.prn = normalizeFtbPrnString(normalizedUpdates.prn);
    }
    const effectiveUpdatedPrn =
      'prn' in normalizedUpdates ? normalizedUpdates.prn : previousPrn;
    if ('prn_status' in normalizedUpdates || 'prn' in normalizedUpdates) {
      const prnJustAdded = !previousPrn && Boolean(effectiveUpdatedPrn);
      const explicitForUpdate =
        'prn_status' in normalizedUpdates
          ? normalizedUpdates.prn_status
          : prnJustAdded
            ? ''
            : extractExplicitRecordPrnStatus(cachedRecord);
      const resolvedStatus = resolveEffectivePrnStatus(
        effectiveUpdatedPrn,
        explicitForUpdate
      );
      normalizedUpdates.prn_status = resolvedStatus;
      normalizedUpdates.payment_status_prn = resolvedStatus;
      normalizedUpdates.PRN_Status = resolvedStatus;
    }

    const mergedMeta = {
      ...parseMetaObj(cachedRecord?.metadata),
      ...parseMetaObj(normalizedUpdates.metadata),
    };
    const merged = normalizeFtbRecord({
      ...(cachedRecord || {}),
      ...normalizedUpdates,
      metadata: mergedMeta,
      id,
      bank_name: FTB_BANK_NAME,
      client_bank_name: FTB_BANK_NAME,
      updated_at: new Date().toISOString(),
    });
    if (merged.bank_branch_station) {
      rememberFtbBankBranches([merged.bank_branch_station]);
    }

    const validation = validateFtbRequiredFields(merged);
    if (validation.errors.length > 0) {
      return { success: false, error: validation.errors.join(' ') };
    }

    const duplicateMatch = await this.checkFtbDuplicate(merged, effectiveUser, id);
    if (duplicateMatch) {
      const msg = formatMortgageDuplicateMessage(duplicateMatch, 'Finance Trust Bank (FTB)');
      return {
        success: false,
        isDuplicate: true,
        duplicateMatch,
        error: msg,
      };
    }

    let updatedRecord: FtbMortgageRecord | null = null;
    let cloudSaved = false;
    let cloudError: string | undefined;

    if (isValidPbId(id)) {
      const pbRes = await safeFtbPbMutation('update', buildFtbPbPayload(merged), id);
      if (pbRes.data?.id) {
        updatedRecord = normalizeFtbRecord({ ...merged, ...pbRes.data });
        cloudSaved = true;
      } else if (pbRes.error) {
        cloudError = pbRes.error.message;
      }
    } else {
      const pbRes = await safeFtbPbMutation('create', buildFtbPbPayload(merged));
      if (pbRes.data?.id) {
        updatedRecord = normalizeFtbRecord({ ...merged, ...pbRes.data });
        cloudSaved = true;
      } else if (pbRes.error) {
        cloudError = pbRes.error.message;
      }
    }

    let localServerSaved = false;
    try {
      const authHeaders = await buildFtbAuthHeaders(effectiveUser);
      const serverSyncPayload = updatedRecord || merged;
      const res = await fetch(`${FTB_MORTGAGES_API_BASE}/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ ...serverSyncPayload, _clientCloudSaved: cloudSaved }),
      });
      const ct = res.headers.get('content-type') || '';
      const json = ct.includes('application/json') ? await res.json().catch(() => null) : null;
      if (res.ok && json?.data) {
        updatedRecord = json.cloudSaved || !updatedRecord ? normalizeFtbRecord(json.data) : updatedRecord;
        localServerSaved = true;
        if (json.cloudSaved) {
          cloudSaved = true;
          cloudError = undefined;
        } else if (json.cloudError && !cloudError) {
          cloudError = json.cloudError;
        }
      } else if (res.status === 404 && cloudSaved) {
        const postRes = await fetch(FTB_MORTGAGES_API_BASE, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ ...serverSyncPayload, _clientCloudSaved: cloudSaved }),
        });
        if (postRes.ok) {
          const postJson = await postRes.json().catch(() => null);
          updatedRecord = updatedRecord || (postJson?.data ? normalizeFtbRecord(postJson.data) : merged);
          localServerSaved = true;
          if (postJson?.cloudSaved) {
            cloudSaved = true;
            cloudError = undefined;
          }
        }
      } else if (json?.error && !cloudSaved) {
        return { success: false, error: json.error };
      }
    } catch {
      // Optional local server unavailable
    }

    const finalRec = updatedRecord || merged;
    if (!cloudSaved && isValidPbId(id) && !localServerSaved) {
      return {
        success: false,
        error: cloudError || 'Failed to update Finance Trust mortgage record.',
      };
    }

    if (finalRec.id && String(finalRec.id) !== String(id)) {
      deleteLocalFtbMortgage(id);
    }
    upsertLocalFtbMortgage(finalRec);
    invalidateFtbMortgageCache();
    return {
      success: true,
      data: finalRec,
      cloudSaved,
      cloudError: cloudSaved ? undefined : cloudError,
    };
  },

  async deleteFtbMortgage(
    id: string,
    userProfile?: any,
    existingRecord?: any
  ): Promise<boolean> {
    const effectiveUser = getEffectiveUser(userProfile);
    if (!canModifyFtbOrOpbMortgages(effectiveUser)) {
      showCleanMessage(
        'View-Only Access: Only Super Admin or Esther Jean is permitted to delete Finance Trust Bank mortgage records.',
        'warning'
      );
      return false;
    }

    if (isValidPbId(id)) {
      try {
        await pb.collection(FTB_MORTGAGES_COLLECTION).delete(id);
        missingFtbCollections.delete(FTB_MORTGAGES_COLLECTION);
        clearCollectionMissing(FTB_MORTGAGES_COLLECTION);
      } catch (err: any) {
        if (isMissingCollectionError(err)) {
          missingFtbCollections.add(FTB_MORTGAGES_COLLECTION);
        }
      }
    }

    deleteLocalFtbMortgage(id);
    invalidateFtbMortgageCache();

    try {
      const authHeaders = await buildFtbAuthHeaders(effectiveUser);
      await fetch(`${FTB_MORTGAGES_API_BASE}/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: authHeaders,
      });
    } catch {
      // ignore offline server delete error
    }
    return true;
  },

  async importFtbMortgages(
    records: any[],
    onProgress?: (msg: string) => void,
    userProfile?: any,
    userPermissions?: any
  ): Promise<{
    success: boolean;
    count: number;
    insertedCount?: number;
    updatedCount?: number;
    updatedRows?: Array<{ rowIndex: number; clientName: string; filledFields: string[] }>;
    totalAttempted?: number;
    skippedDuplicateCount?: number;
    skippedDuplicates?: Array<{ rowIndex: number; clientName: string; reason: string }>;
    error?: string;
    cloudSaved?: boolean;
    cloudSavedCount?: number;
    failedCount?: number;
    failedRows?: Array<{ rowIndex: number; clientName: string; error: string }>;
    cloudError?: string;
  }> {
    const effectiveUser = getEffectiveUser(userProfile);
    if (!canModifyFtbOrOpbMortgages(effectiveUser)) {
      const msg =
        'Permission Denied: Only Super Admin or Esther Jean is permitted to import Finance Trust Bank mortgage records.';
      showCleanMessage(msg, 'warning');
      return { success: false, count: 0, error: msg };
    }
    if (!Array.isArray(records) || records.length === 0) {
      return { success: false, count: 0, error: 'No records provided for Finance Trust import.' };
    }

    const expandedRecords: any[] = [];
    for (let i = 0; i < records.length; i += 1) {
      const raw = records[i] || {};
      const rowIndex = Number(raw._rowIndex || i + 1);
      const rawPrnVal = raw.prn ?? raw.PRN ?? raw.mortgage_no ?? raw.rim_no ?? '';
      const shouldSplit = raw._splitSlashPrns !== false;
      const prnParts = shouldSplit ? splitFtbPrns(rawPrnVal) : [];
      if (shouldSplit && prnParts.length > 1) {
        prnParts.forEach((singlePrn, partIdx) => {
          expandedRecords.push({
            ...raw,
            prn: singlePrn,
            _rowIndex: rowIndex,
            _splitPart: raw._splitPart ?? partIdx + 1,
            _splitTotal: raw._splitTotal ?? prnParts.length,
            _alreadySplitPrn: true,
          });
        });
      } else {
        expandedRecords.push({
          ...raw,
          prn: normalizeFtbPrnString(rawPrnVal),
          _rowIndex: rowIndex,
        });
      }
    }

    const userBranchMeta = resolveBranchMeta(effectiveUser?.branchId, effectiveUser?.branchName);
    let existingRegisterRecords: FtbMortgageRecord[] = [];
    try {
      existingRegisterRecords = await this.fetchFtbMortgages(effectiveUser, { forceRefresh: true });
    } catch {
      existingRegisterRecords = [];
    }
    const duplicateIndex = createMortgageDuplicateIndex(existingRegisterRecords);
    const handledRegisterIds = new Set<string>();
    const skippedDuplicates: Array<{ rowIndex: number; clientName: string; reason: string }> = [];
    const updatedRows: Array<{ rowIndex: number; clientName: string; filledFields: string[] }> = [];

    const batchPayloads: any[] = [];
    let directSavedCount = 0;
    let insertedAttempted = 0;
    let updatedAttempted = 0;
    let firstError: string | undefined;
    const directFailed: Array<{ rowIndex: number; clientName: string; error: string }> = [];

    let directCloudBlockedError: string | undefined;

    for (let i = 0; i < expandedRecords.length; i += 1) {
      const raw = expandedRecords[i] || {};
      const rowIndex = Number(raw._rowIndex || i + 1);
      if (onProgress && i % 10 === 0) {
        onProgress(`Syncing Finance Trust row ${i + 1} of ${expandedRecords.length} to ftb_mortgages...`);
      }
      const resolvedPrn = normalizeFtbPrnString(raw.prn ?? raw.PRN ?? raw.mortgage_no ?? raw.rim_no ?? '');
      const resolvedBorrower = String(raw.borrower_name ?? raw.client_name ?? '').trim();
      const resolvedBranchName = String(
        raw.branch_name || raw.firm_branch_station || userBranchMeta.name
      ).trim();
      const resolvedDateInstruction = String(
        raw.date_of_instruction ?? raw.date_of_instructions ?? raw.instruction_date ?? raw.date_of_receipt ?? ''
      ).trim();
      const derivedRowPeriod = derivePeriodFromInstructionDate(
        resolvedDateInstruction,
        raw.date_of_receipt,
        raw.month_sheet,
        raw.record_year
      );
      const canonicalRowBankBranch = canonicalizeBankBranch(
        raw.bank_branch_station,
        readSavedFtbBankBranches()
      );
      if (canonicalRowBankBranch) {
        rememberFtbBankBranches([canonicalRowBankBranch]);
      }
      const prepared = {
        ...raw,
        bank_name: FTB_BANK_NAME,
        client_bank_name: FTB_BANK_NAME,
        bank_branch_station: canonicalRowBankBranch,
        prn: resolvedPrn,
        borrower_name: resolvedBorrower,
        date_of_instruction: resolvedDateInstruction,
        date_of_receipt: String(raw.date_of_receipt ?? resolvedDateInstruction).trim(),
        branch_id: String(raw.branch_id || userBranchMeta.id).trim(),
        branch_name: resolvedBranchName,
        firm_branch_station: String(raw.firm_branch_station || resolvedBranchName).trim(),
        status: normalizeFtbStatus(raw.status, Boolean(raw.date_of_return)),
        prn_status: resolveEffectivePrnStatus(
          resolvedPrn,
          extractExplicitRecordPrnStatus(raw)
        ),
        month_sheet: derivedRowPeriod.month_sheet,
        record_year: derivedRowPeriod.record_year || new Date().getFullYear(),
      };
      const rowValidation = validateFtbRequiredFields(prepared);
      if (rowValidation.errors.length > 0) {
        const rowValidationError = rowValidation.errors.join(' ');
        if (!firstError) firstError = rowValidationError;
        directFailed.push({
          rowIndex,
          clientName: resolvedBorrower || `Row ${rowIndex}`,
          error: rowValidationError,
        });
        continue;
      }

      const dupMatch = duplicateIndex.findDuplicate(prepared);
      if (dupMatch) {
        if (dupMatch.source === 'upload') {
          skippedDuplicates.push({
            rowIndex,
            clientName: resolvedBorrower || `Row ${rowIndex}`,
            reason: dupMatch.reason,
          });
          continue;
        }

        // Matched an existing record in the register: fill ONLY missing/empty fields, never overwrite populated fields or delete
        const existingRec = dupMatch.matchedRecord as FtbMortgageRecord;
        const existingId = String(existingRec?.id || '').trim();
        if (existingId && handledRegisterIds.has(existingId)) {
          skippedDuplicates.push({
            rowIndex,
            clientName: resolvedBorrower || `Row ${rowIndex}`,
            reason: `Duplicate row in uploaded spreadsheet targeting existing record (${existingRec.borrower_name || resolvedBorrower}).`,
          });
          continue;
        }

        const mergeRes = mergeMissingMortgageFields(existingRec, prepared, { bank: 'ftb' });
        if (!mergeRes.hasUpdates) {
          if (existingId) handledRegisterIds.add(existingId);
          skippedDuplicates.push({
            rowIndex,
            clientName: resolvedBorrower || `Row ${rowIndex}`,
            reason: `${dupMatch.reason} No missing fields to fill.`,
          });
          continue;
        }

        if (existingId) handledRegisterIds.add(existingId);
        const mergedRecord = normalizeFtbRecord({
          ...mergeRes.mergedRecord,
          id: existingId,
          bank_name: FTB_BANK_NAME,
          client_bank_name: FTB_BANK_NAME,
          updated_at: new Date().toISOString(),
        });
        if (mergedRecord.bank_branch_station) {
          rememberFtbBankBranches([mergedRecord.bank_branch_station]);
        }
        duplicateIndex.add(mergedRecord, { source: 'upload', rowNumber: rowIndex });
        updatedAttempted += 1;
        updatedRows.push({
          rowIndex,
          clientName: mergedRecord.borrower_name || resolvedBorrower || `Row ${rowIndex}`,
          filledFields: mergeRes.filledFieldLabels,
        });

        if (directCloudBlockedError) {
          directFailed.push({
            rowIndex,
            clientName: mergedRecord.borrower_name || `Row ${rowIndex}`,
            error: directCloudBlockedError,
          });
          batchPayloads.push({
            ...mergedRecord,
            _clientCloudSaved: false,
            _importAction: 'update',
            _filledFields: mergeRes.filledFieldLabels,
            _rowIndex: rowIndex,
          });
          continue;
        }

        const pbRes = isValidPbId(existingId)
          ? await safeFtbPbMutation('update', buildFtbPbPayload(mergedRecord), existingId)
          : await safeFtbPbMutation('create', buildFtbPbPayload(mergedRecord));
        if (pbRes.data?.id) {
          directSavedCount += 1;
          batchPayloads.push({
            ...normalizeFtbRecord({ ...mergedRecord, ...pbRes.data }),
            _clientCloudSaved: true,
            _importAction: 'update',
            _filledFields: mergeRes.filledFieldLabels,
            _rowIndex: rowIndex,
          });
        } else {
          const errMsg = pbRes.error?.message || 'Failed to update missing fields in ftb_mortgages.';
          if (!firstError) firstError = errMsg;
          if (pbRes.error?.missingCollection || pbRes.error?.superuserRestricted) {
            directCloudBlockedError = errMsg;
          }
          directFailed.push({
            rowIndex,
            clientName: mergedRecord.borrower_name || `Row ${rowIndex}`,
            error: errMsg,
          });
          batchPayloads.push({
            ...mergedRecord,
            _clientCloudSaved: false,
            _importAction: 'update',
            _filledFields: mergeRes.filledFieldLabels,
            _rowIndex: rowIndex,
          });
        }
        continue;
      }

      // Genuinely new record -> insert
      duplicateIndex.add(prepared, { source: 'upload', rowNumber: rowIndex });
      insertedAttempted += 1;
      if (directCloudBlockedError) {
        directFailed.push({
          rowIndex,
          clientName: resolvedBorrower || `Row ${rowIndex}`,
          error: directCloudBlockedError,
        });
        batchPayloads.push({
          ...prepared,
          _clientCloudSaved: false,
          _importAction: 'create',
          _rowIndex: rowIndex,
        });
        continue;
      }
      const pbRes = await safeFtbPbMutation('create', buildFtbPbPayload(prepared));
      if (pbRes.data?.id) {
        directSavedCount += 1;
        batchPayloads.push({
          ...normalizeFtbRecord({ ...prepared, ...pbRes.data }),
          _clientCloudSaved: true,
          _importAction: 'create',
          _rowIndex: rowIndex,
        });
      } else {
        const errMsg = pbRes.error?.message || 'Failed to write row to ftb_mortgages.';
        if (!firstError) firstError = errMsg;
        if (pbRes.error?.missingCollection || pbRes.error?.superuserRestricted) {
          directCloudBlockedError = errMsg;
        }
        directFailed.push({
          rowIndex,
          clientName: resolvedBorrower || `Row ${rowIndex}`,
          error: errMsg,
        });
        batchPayloads.push({
          ...prepared,
          _clientCloudSaved: false,
          _importAction: 'create',
          _rowIndex: rowIndex,
        });
      }
    }

    const clientValidationFailed = directFailed.filter(
      (f) => !batchPayloads.some((bp) => bp._rowIndex === f.rowIndex)
    );

    let serverOk = false;
    let serverSavedCount = 0;
    let serverErrors: Array<{ rowIndex: number; clientName: string; error: string }> = [];
    let persistedRecords: FtbMortgageRecord[] = batchPayloads
      .filter((r) => r._clientCloudSaved)
      .map(
        ({
          _clientCloudSaved,
          _importAction,
          _filledFields,
          _rowIndex,
          _alreadySplitPrn,
          _splitSlashPrns,
          _splitPart,
          _splitTotal,
          _sourceRowNumber,
          _originalPrn,
          ...clean
        }) => normalizeFtbRecord(clean)
      );

    if (batchPayloads.length > 0) {
      if (onProgress) {
        onProgress(`Mirroring ${batchPayloads.length} Finance Trust records to central server...`);
      }

      try {
        const authHeaders = await buildFtbAuthHeaders(effectiveUser);
        const res = await fetch(`${FTB_MORTGAGES_API_BASE}/batch`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ records: batchPayloads }),
        });
        const ct = res.headers.get('content-type') || '';
        const json = ct.includes('application/json') ? await res.json().catch(() => null) : null;
        if (!res.ok) {
          if (res.status === 401 || res.status === 403) {
            return {
              success: false,
              count: 0,
              insertedCount: 0,
              updatedCount: 0,
              totalAttempted: expandedRecords.length,
              error:
                json?.error ||
                'Forbidden: Bulk import requires a Super Admin role or explicit can_import_mortgages permission.',
            };
          }
          if (!firstError) firstError = json?.error || `Server sync failed (HTTP ${res.status})`;
        } else if (json) {
          serverOk = true;
          serverSavedCount = Number(json.pbSavedCount ?? 0);
          if (Array.isArray(json.pbErrors)) {
            serverErrors = json.pbErrors;
            if (!firstError && serverErrors[0]?.error) {
              firstError = serverErrors[0].error;
            }
          }
          if (Array.isArray(json.records)) {
            persistedRecords = json.records.map((r: any) => normalizeFtbRecord(r));
          }
        }
      } catch {
        // ignore offline server notice
      }
    }

    const nonDuplicateAttempted = Math.max(0, expandedRecords.length - skippedDuplicates.length);
    const totalCloudSaved = Math.max(directSavedCount, serverSavedCount);
    const totalEffectiveSaved = totalCloudSaved > 0 ? totalCloudSaved : serverOk ? persistedRecords.length : 0;
    const failedRows = serverOk
      ? [...clientValidationFailed, ...serverErrors]
      : directFailed;
    const failedRowIndexes = new Set(failedRows.map((f) => f.rowIndex));
    const effectiveUpdatedCount = batchPayloads.filter(
      (bp) => bp._importAction === 'update' && (serverOk || bp._clientCloudSaved) && !failedRowIndexes.has(bp._rowIndex)
    ).length;
    const effectiveInsertedCount = batchPayloads.filter(
      (bp) => bp._importAction !== 'update' && (serverOk || bp._clientCloudSaved) && !failedRowIndexes.has(bp._rowIndex)
    ).length;
    const fullySaved =
      nonDuplicateAttempted > 0 &&
      totalCloudSaved >= nonDuplicateAttempted &&
      failedRows.length === 0;

    if (persistedRecords.length > 0) {
      upsertLocalFtbBatch(persistedRecords);
    }
    invalidateFtbMortgageCache();

    if (nonDuplicateAttempted === 0 && skippedDuplicates.length > 0) {
      const msg = `No changes needed: all ${skippedDuplicates.length} row(s) already exist in Finance Trust Bank with no missing fields to fill (or are duplicates within the file).`;
      return {
        success: false,
        count: 0,
        insertedCount: 0,
        updatedCount: 0,
        updatedRows: [],
        totalAttempted: expandedRecords.length,
        skippedDuplicateCount: skippedDuplicates.length,
        skippedDuplicates,
        cloudSaved: false,
        cloudSavedCount: 0,
        failedCount: 0,
        failedRows: [],
        error: msg,
      };
    }

    if (totalEffectiveSaved === 0) {
      const msg = firstError || 'Failed to save Finance Trust records to ftb_mortgages.';
      return {
        success: false,
        count: 0,
        insertedCount: 0,
        updatedCount: 0,
        updatedRows: [],
        totalAttempted: expandedRecords.length,
        skippedDuplicateCount: skippedDuplicates.length,
        skippedDuplicates,
        cloudSaved: false,
        cloudSavedCount: 0,
        failedCount: failedRows.length || nonDuplicateAttempted,
        failedRows,
        cloudError: msg,
        error: msg,
      };
    }

    return {
      success: true,
      count: totalEffectiveSaved,
      insertedCount: Math.min(insertedAttempted, effectiveInsertedCount || (totalEffectiveSaved - effectiveUpdatedCount)),
      updatedCount: Math.min(updatedAttempted, effectiveUpdatedCount),
      updatedRows,
      totalAttempted: expandedRecords.length,
      skippedDuplicateCount: skippedDuplicates.length,
      skippedDuplicates,
      cloudSaved: fullySaved,
      cloudSavedCount: totalCloudSaved,
      failedCount: failedRows.length,
      failedRows,
      cloudError: fullySaved ? undefined : firstError,
    };
  },

  /**
   * Dedicated settlement lifecycle transition (Mark as Settled or Reopen to Active).
   * Strictly decoupled from amount_paid, due_balance, status_of_payment, and payment_history.
   */
  async updateFtbLifecycleStatus(
    id: string,
    action: 'settle' | 'reopen',
    payload: { settled_date?: string; settlement_ref?: string; reason?: string } = {},
    userProfile?: any,
    existingRecord?: FtbMortgageRecord | null
  ): Promise<{
    success: boolean;
    data?: FtbMortgageRecord;
    error?: string;
    cloudSaved?: boolean;
    cloudError?: string;
  }> {
    const effectiveUser = getEffectiveUser(userProfile);
    if (action === 'settle' && !canMarkMortgageSettled(effectiveUser)) {
      const msg =
        'Permission Denied: You are not authorized to mark Finance Trust Bank mortgage files as Settled.';
      showCleanMessage(msg, 'warning');
      return { success: false, error: msg };
    }
    if (action === 'reopen' && !canReopenSettledMortgage(effectiveUser)) {
      const msg =
        'Permission Denied: Only Approvers, Managing Partner, or Super Admin can reopen a Settled mortgage file.';
      showCleanMessage(msg, 'warning');
      return { success: false, error: msg };
    }

    const sanitized = sanitizeSettlementPayload(payload);

    // 1. Primary authoritative server route (handles schema bootstrap, PB write, audit logs, and strict auth)
    try {
      const authHeaders = await buildFtbAuthHeaders(effectiveUser);
      const res = await fetch(`${FTB_MORTGAGES_API_BASE}/${encodeURIComponent(id)}/lifecycle`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          action,
          settled_date: sanitized.settled_date,
          settlement_ref: sanitized.settlement_ref,
          reason: sanitized.reason,
        }),
      });
      const ct = res.headers.get('content-type') || '';
      const json = ct.includes('application/json') ? await res.json().catch(() => null) : null;
      if (res.ok && json?.data) {
        const updated = normalizeFtbRecord(json.data);
        upsertLocalFtbMortgage(updated);
        invalidateFtbMortgageCache();
        return {
          success: true,
          data: updated,
          cloudSaved: Boolean(json.cloudSaved),
          cloudError: json.cloudError,
        };
      }
      if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404) {
        return {
          success: false,
          error: json?.error || `Failed to update settlement status (HTTP ${res.status}).`,
        };
      }
    } catch {
      // Fallback to direct PocketBase update if API server is unreachable
    }

    // 2. Direct PocketBase fallback for authorized PB editors
    const baseRecord =
      (await this.fetchFtbMortgageById(id, effectiveUser)) ||
      existingRecord ||
      readLocalFtbMortgages().find((item) => String(item.id) === String(id));
    if (!baseRecord) {
      return { success: false, error: 'Finance Trust mortgage record not found.' };
    }

    const nowIso = new Date().toISOString();
    const actorLabel = String(
      effectiveUser?.name ||
        (effectiveUser as any)?.full_name ||
        effectiveUser?.email ||
        'Authorized Staff'
    ).trim();
    const prevLifecycle = extractMortgageLifecycleState(baseRecord);
    const nextStatus: MortgageFileLifecycleStatus = action === 'settle' ? 'settled' : 'active';
    const newEvent: MortgageLifecycleEvent = {
      id: createLifecycleEventId(),
      action,
      from_status: prevLifecycle.file_lifecycle_status,
      to_status: nextStatus,
      date: action === 'settle' ? sanitized.settled_date : nowIso.slice(0, 10),
      settlement_ref: action === 'settle' ? sanitized.settlement_ref : prevLifecycle.settlement_ref || '',
      actor_name: actorLabel,
      actor_email: String(effectiveUser?.email || '').trim(),
      actor_role: String(effectiveUser?.roleTitle || effectiveUser?.role || '').trim(),
      reason: sanitized.reason || undefined,
      due_balance_at_action: computeDueBalance(baseRecord.grand_total, baseRecord.amount_paid),
      recorded_at: nowIso,
    };

    const updatedRec = normalizeFtbRecord({
      ...baseRecord,
      file_lifecycle_status: nextStatus,
      settled_date: action === 'settle' ? sanitized.settled_date : '',
      settlement_ref: action === 'settle' ? sanitized.settlement_ref : '',
      settled_by: action === 'settle' ? actorLabel : '',
      metadata: {
        ...parseMetaObj(baseRecord.metadata),
        file_lifecycle_status: nextStatus,
        settled_date: action === 'settle' ? sanitized.settled_date : '',
        settlement_ref: action === 'settle' ? sanitized.settlement_ref : '',
        settled_by: action === 'settle' ? actorLabel : '',
        lifecycle_history: [...prevLifecycle.lifecycle_history, newEvent],
      },
      updated_at: nowIso,
    });

    if (isValidPbId(id)) {
      const pbRes = await safeFtbPbMutation('update', buildFtbPbPayload(updatedRec), id);
      if (pbRes.data?.id) {
        const finalRec = normalizeFtbRecord({
          ...updatedRec,
          ...pbRes.data,
          file_lifecycle_status: nextStatus,
          settled_date: updatedRec.settled_date,
          settlement_ref: updatedRec.settlement_ref,
          settled_by: updatedRec.settled_by,
          metadata: { ...parseMetaObj(pbRes.data?.metadata), ...updatedRec.metadata },
        });
        upsertLocalFtbMortgage(finalRec);
        invalidateFtbMortgageCache();
        return { success: true, data: finalRec, cloudSaved: true };
      }
      return {
        success: false,
        error: pbRes.error?.message || 'Unable to update settlement status in PocketBase.',
      };
    }

    return { success: false, error: 'Unable to update settlement status.' };
  },

  async markFtbMortgageSettled(
    id: string,
    payload: { settled_date?: string; settlement_ref?: string },
    userProfile?: any,
    existingRecord?: FtbMortgageRecord | null
  ) {
    return this.updateFtbLifecycleStatus(id, 'settle', payload, userProfile, existingRecord);
  },

  async reopenFtbMortgageToActive(
    id: string,
    reason?: string,
    userProfile?: any,
    existingRecord?: FtbMortgageRecord | null
  ) {
    return this.updateFtbLifecycleStatus(id, 'reopen', { reason }, userProfile, existingRecord);
  },
};

export default FtbMortgageService;
